import {enrichBackgroundTraits, needsBackgroundIndex} from './picker_background.js';
import {trainingSpeciesCounts} from './collection_training_index.js';
import { captureRankKey } from './inventory_run.js';
import {mergeCollectionRecord} from './collection_data.js';
import { parseFinderQuery, parseDexList } from './inventory_search.js';
import { validateInventoryBackup } from './inventory_backup_format.js';
import { matchesPokemon, effectiveAccountHealth, normalizeInventorySnapshot } from './inventory_normalize.js';
const DB_NAME = 'pokefleet_inventory_v1';
const DB_VERSION = 2;
const BACKUP_HANDLE_KEY = 'backupDirectoryHandle';

const req = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
});

export function openInventoryDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;
      const accounts = db.objectStoreNames.contains('accounts')
        ? tx.objectStore('accounts') : db.createObjectStore('accounts', { keyPath: 'credentialId' });
      if (!accounts.indexNames.contains('capturedAt')) accounts.createIndex('capturedAt', 'capturedAt');
      if (!accounts.indexNames.contains('health')) accounts.createIndex('health', 'health');
      const pokemon = db.objectStoreNames.contains('pokemon')
        ? tx.objectStore('pokemon') : db.createObjectStore('pokemon', { keyPath: 'key' });
      if (!pokemon.indexNames.contains('credentialId')) pokemon.createIndex('credentialId', 'credentialId');
      if (!pokemon.indexNames.contains('speciesId')) pokemon.createIndex('speciesId', 'speciesId');
      if (!pokemon.indexNames.contains('nameKey')) pokemon.createIndex('nameKey', 'nameKey');
      if (!pokemon.indexNames.contains('shiny')) pokemon.createIndex('shiny', 'shiny');
      if (!pokemon.indexNames.contains('locationCardId')) pokemon.createIndex('locationCardId', 'locationCardId');
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function replaceAccountSnapshot(snapshot, { onlyNewer = false, captureRank = null } = {}) {
  if (onlyNewer) validateInventoryBackup(snapshot);
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts','pokemon','meta'], 'readwrite', {durability:'relaxed'});
  const txDone = done(tx), accounts=tx.objectStore('accounts'), mons=tx.objectStore('pokemon'), meta=tx.objectStore('meta');
  const credentialId=String(snapshot.account.credentialId), key='collection:'+credentialId;
  const [prior,previousMons,saved]=await Promise.all([req(accounts.get(credentialId)),req(mons.index('credentialId').getAll(IDBKeyRange.only(credentialId))),req(meta.get(key))]);
  const fullAt=Number(snapshot.account.capturedAt||0),itemAt=Number(snapshot.account.itemsUpdatedAt??fullAt);
  const priorFullAt=Number(prior?.capturedAt||0),priorItemAt=Number(prior?.itemsUpdatedAt??priorFullAt);
  let changed=false, committed=null;
  if(!(onlyNewer&&prior&&priorFullAt>=fullAt&&priorItemAt>=itemAt)){
    changed=true;
    const keepPokemon=prior&&priorFullAt>fullAt;
    const next=keepPokemon?{...prior}:{...snapshot.account,credentialId,items:snapshot.items??{}};
    const itemSource=prior&&priorItemAt>itemAt?prior:{...snapshot.account,items:snapshot.items??{}};
    for(const name of ['items','itemDetails','itemCount','itemCountReliable','maxItemStorage','itemsUpdatedAt','capacityUpdatedAt','rareCandy','rareCandyXl'])next[name]=itemSource[name];
    if (!keepPokemon) next.trainingSpeciesCounts = trainingSpeciesCounts(snapshot.pokemon ?? []);
    next.health=effectiveAccountHealth(next);if(next.collection)next.collection={version:1,attemptedAt:next.collection.attemptedAt,error:next.collection.error,stats:next.collection.stats};accounts.put(next);
    if(!keepPokemon){
      const newKeys=new Set((snapshot.pokemon??[]).map(mon=>mon.key));
      for(const mon of previousMons)if(!newKeys.has(mon.key))mons.delete(mon.key);
      for(const mon of snapshot.pokemon??[])mons.put(mon);
      const previous=saved?.value??null;
      const imported=snapshot.collectionRecord;
      const value=imported?.version===1&&Number(imported.capturedAt)===fullAt&&onlyNewer?imported:
        mergeCollectionRecord(previous,snapshot,prior?{account:prior,pokemon:previousMons,items:prior.items??{}}:null);
      meta.put({key,value});
      if(captureRank){
        const row={...captureRank,candy:next.rareCandy,xl:next.rareCandyXl};
        meta.put({key:captureRankKey(credentialId),value:row});
        committed={...snapshot,account:next,items:next.items,collectionRecord:value};
      }
    }
  }
  await txDone;db.close();
  if(captureRank&&!committed)throw Object.assign(Error('已有更新的仓库快照，重新读取'),{captureRetry:true});
  return captureRank?committed:onlyNewer?changed:snapshot.account;
}

export async function getAccounts() {
  const db = await openInventoryDb();
  const tx = db.transaction('accounts', 'readonly');
  const txDone = done(tx);
  const rows = await req(tx.objectStore('accounts').getAll());
  await txDone;
  db.close();
  return rows.sort((a, b) => String(a.label || a.gameAccount)
    .localeCompare(String(b.label || b.gameAccount), 'zh', { numeric: true, sensitivity: 'base' }));
}

export async function getAccountSnapshot(credentialId) {
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon','meta'], 'readonly');
  const txDone = done(tx);
  const collectionReq=tx.objectStore('meta').get('collection:'+String(credentialId));
  const accountReq = tx.objectStore('accounts').get(String(credentialId));
  const pokemonReq = tx.objectStore('pokemon').index('credentialId').getAll(IDBKeyRange.only(String(credentialId)));
  const [account, pokemon, collection] = await Promise.all([req(accountReq), req(pokemonReq),req(collectionReq)]);
  await txDone;
  db.close();
  return account ? { version: account.inventorySchema ?? 1, capturedAt: account.capturedAt, account, pokemon, items: account.items ?? {}, collectionRecord:collection?.value??null } : null;
}

export async function getAccountPokemonPage(credentialId, page = 1, pageSize = 60) {
  const safePage = Math.max(1, Math.trunc(Number(page)) || 1);
  const safeSize = Math.min(200, Math.max(12, Math.trunc(Number(pageSize)) || 60));
  const offset = (safePage - 1) * safeSize;
  const id = String(credentialId);
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon'], 'readonly');
  const txDone = done(tx);
  const accountPromise = req(tx.objectStore('accounts').get(id));
  const index = tx.objectStore('pokemon').index('credentialId');
  const range = IDBKeyRange.only(id);
  const countPromise = req(index.count(range));
  const pokemon = [];
  const pagePromise = new Promise((resolve, reject) => {
    let positioned = offset === 0;
    const cursorReq = index.openCursor(range);
    cursorReq.onerror = () => reject(cursorReq.error);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || pokemon.length >= safeSize) return resolve();
      if (!positioned) {
        positioned = true;
        cursor.advance(offset);
        return;
      }
      pokemon.push(cursor.value);
      cursor.continue();
    };
  });
  const [account, total] = await Promise.all([accountPromise, countPromise, pagePromise]).then(([a, count]) => [a, count]);
  await txDone;
  db.close();
  if (!account) return null;
  return {
    version: 1,
    capturedAt: account.capturedAt,
    account,
    pokemon,
    total,
    page: safePage,
    pageSize: safeSize,
    pages: Math.max(1, Math.ceil(total / safeSize)),
    items: account.items ?? {},
  };
}

export async function searchPokemon(filters = {}, limit = 200) {
  return (await searchPokemonPage(filters, 1, limit)).rows;
}

export async function searchPokemonPage(filters = {}, page = 1, pageSize = 60, displayAccounts) {
  const parsed = parseFinderQuery(filters.query);
  filters = { ...filters, ...parsed, speciesIds: filters.speciesIds ?? parsed.speciesIds,
    excludedSpeciesIds: parseDexList(filters.excludedSpeciesIds?.join?.(',') ?? filters.excludedSpeciesIds) };
  filters = { ...filters, excludedCredentialIds: new Set(Array.from(filters.excludedCredentialIds ?? [], String)) };
  if (filters.includedCredentialIds != null) filters.includedCredentialIds = new Set(Array.from(filters.includedCredentialIds, String));
  const safePage = Math.max(1, Math.trunc(Number(page)) || 1);
  const safeSize = Math.min(200, Math.max(12, Math.trunc(Number(pageSize)) || 60));
  const offset = (safePage - 1) * safeSize;
  const accounts = displayAccounts ?? await getAccounts();
  const byId = new Map(accounts.map((row) => [String(row.credentialId), row]));
  const db = await openInventoryDb();
  const tx = db.transaction('pokemon', 'readonly');
  const txDone = done(tx);
  const store = tx.objectStore('pokemon');
  const species = Number(filters.speciesId);
  const bySpecies = Number.isFinite(species) && species > 0;
  const byAccount = filters.credentialId != null;
  const selectedAccounts = !byAccount && filters.includedCredentialIds != null
    ? [...filters.includedCredentialIds].filter(id => !filters.excludedCredentialIds.has(id)).sort() : null;
  const selectedSpecies = !byAccount && !selectedAccounts && !bySpecies && filters.speciesIds?.length
    ? [...new Set(filters.speciesIds.map(Number))].filter(id=>Number.isInteger(id)&&id>0).sort((a,b)=>a-b) : null;
  const selectedKeys = selectedAccounts ?? selectedSpecies;
  const source = byAccount || selectedAccounts ? store.index('credentialId') : bySpecies || selectedSpecies ? store.index('speciesId') : store;
  const range = byAccount ? IDBKeyRange.only(String(filters.credentialId)) : bySpecies ? IDBKeyRange.only(species) : null;
  const rows = [];
  let total = 0;const matchedAccounts=new Map();
  await new Promise((resolve, reject) => {
    // Scan only selected account index ranges, without reading all inventories.
    let index = 0;
    const nextRange = () => {
      if (selectedKeys && index >= selectedKeys.length) return resolve();
      const cursorReq = source.openCursor(selectedKeys ? IDBKeyRange.only(selectedKeys[index++]) : range);
      cursorReq.onerror = () => reject(cursorReq.error);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return selectedKeys ? nextRange() : resolve();
        const account = byId.get(String(cursor.value.credentialId)) ?? null;
        const row = { ...cursor.value, account };
        if (matchesPokemon(row, filters)) {
          if (total >= offset && rows.length < safeSize) rows.push(row);
          total += 1;matchedAccounts.set(String(row.credentialId),Number(account?.capturedAt)||null);
        }
        cursor.continue();
      };
    };
    nextRange();
  });
  await txDone;
  db.close();
  return {
    rows,
    snapshotTimes:(()=>{const all=[...matchedAccounts.values()],dates=all.filter(Boolean);return {oldest:dates.length?Math.min(...dates):null,newest:dates.length?Math.max(...dates):null,unknown:all.filter(x=>!x).length};})(),
    total,
    page: safePage,
    pageSize: safeSize,
    pages: Math.max(1, Math.ceil(total / safeSize)),
  };
}

export async function inventoryStats() {
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon'], 'readonly');
  const txDone = done(tx);
  const accountReq = tx.objectStore('accounts').count();
  const pokemonReq = tx.objectStore('pokemon').count();
  const [accounts, pokemon] = await Promise.all([req(accountReq), req(pokemonReq)]);
  await txDone;
  db.close();
  return { accounts, pokemon };
}

export async function getStoredPokemon(key) {
  const db = await openInventoryDb();
  const tx = db.transaction('pokemon', 'readonly');
  const finished = done(tx);
  const row = await req(tx.objectStore('pokemon').get(String(key)));
  await finished; db.close();
  return row ?? null;
}

// An item-only refresh must not pretend the entire Pokémon snapshot is newer.
export async function updateAccountItems(credentialId, items, at = Date.now(), context = null) {
  const fresh = context ? normalizeInventorySnapshot({ credential: { id: credentialId },
    player: context.player, inventory: context.inventory, pokemon: [], capturedAt: at }).account : null;
  const db = await openInventoryDb();
  const tx = db.transaction('accounts', 'readwrite');
  const finished = done(tx);
  const store = tx.objectStore('accounts');
  const request = store.get(String(credentialId));
  request.onsuccess = () => {
    const account = request.result;
    if (!account || Number(account.itemsUpdatedAt || account.capturedAt || 0) > at) return;
    account.items = items; account.itemsUpdatedAt = at;
    account.rareCandy = Number(items['1301'] ?? 0);
    account.rareCandyXl = Number(items['1302'] ?? 0);
    // Never infer total usage from a Candy delta, or pair a fresh count with
    // an old capacity. Missing capacity is shown as unknown until refreshed.
    account.itemCount = fresh?.itemCount ?? null;
    account.itemCountReliable = fresh?.itemCountReliable === true;
    account.maxItemStorage = fresh?.maxItemStorage ?? null;
    account.capacityUpdatedAt = fresh ? at : null;
    if (fresh) account.itemDetails = fresh.itemDetails;
    account.health = effectiveAccountHealth(account);
    store.put(account);
  };
  await finished; db.close();
}

export async function clearInventoryIndex() {
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon','meta'], 'readwrite');
  const txDone = done(tx);
  tx.objectStore('accounts').clear();
  tx.objectStore('pokemon').clear();
  const cursor=tx.objectStore('meta').openCursor();cursor.onsuccess=()=>{const c=cursor.result;if(c){if(String(c.key).startsWith('collection:')||String(c.key).startsWith('audit:'))c.delete();c.continue();}};
  await txDone;
  db.close();
}

// Training reads the complete live inventory. Replace this account's index so
// removed IDs disappear and newly evolved IDs become selectable immediately.
export async function applyTrainingSnapshot(snapshot,keys,delta=null) {
  const db=await openInventoryDb(),tx=db.transaction(['accounts','pokemon'],'readwrite'),finished=done(tx);
  const accounts=tx.objectStore('accounts'),mons=tx.objectStore('pokemon'),cid=String(snapshot.account.credentialId);
  const previous=await req(accounts.get(cid));
  if(Number(previous?.capturedAt||0)>Number(snapshot.capturedAt||0)){await finished;db.close();return;}
  const next={...previous,...snapshot.account,credentialId:cid,items:snapshot.items,itemsUpdatedAt:snapshot.capturedAt,trainingUpdatedAt:snapshot.capturedAt};
  for(const k of ['label','gameAccount','playerName'])if(!next[k]&&previous?.[k])next[k]=previous[k];
  if(previous?.collection)next.collection=previous.collection;
  if(previous)for(const k of ['banned','suspended','warned','accountStatus','isActive','health','lpmIndex']){
    if(previous[k]!=null)next[k]=previous[k];
  }
  for(const k of ['level','team','maxPokemonStorage','maxItemStorage','stardust'])if(next[k]==null&&previous?.[k]!=null)next[k]=previous[k];
  const baseMatches = previous && delta && previous.trainingUpdatedAt===delta.baseAt && previous.capturedAt===delta.baseAt;
  if(baseMatches && delta.itemsOnly){
    if(previous.trainingSpeciesCounts)next.trainingSpeciesCounts=previous.trainingSpeciesCounts;
    else delete next.trainingSpeciesCounts;
    accounts.put(next);await finished;db.close();return;
  }
  const changed=baseMatches && snapshot.pokemon.find(row=>row.key===delta.newKey);
  if(changed){
    if(previous.trainingSpeciesCounts){
      const counts={...previous.trainingSpeciesCounts};
      const keysToReplace=[...new Set([delta.oldKey,delta.newKey].filter(Boolean))];
      const previousRows=await Promise.all(keysToReplace.map(key=>req(mons.get(key))));
      for(const old of previousRows){
        if(!old || !(old.dynamax||old.gigantamax))continue;
        if(counts[old.speciesId]>1)counts[old.speciesId]--;else delete counts[old.speciesId];
      }
      if(changed.dynamax||changed.gigantamax)counts[changed.speciesId]=(counts[changed.speciesId]||0)+1;
      next.trainingSpeciesCounts=counts;
    }else next.trainingSpeciesCounts=trainingSpeciesCounts(snapshot.pokemon);
    if(delta.oldKey && delta.oldKey!==delta.newKey)mons.delete(delta.oldKey);
    mons.put({...changed,trainingUpdatedAt:snapshot.capturedAt});
  }else{
    next.trainingSpeciesCounts=trainingSpeciesCounts(snapshot.pokemon);
    const oldKeys=await req(mons.index('credentialId').getAllKeys(IDBKeyRange.only(cid)));
    const stale=new Set(oldKeys);
    for(const row of snapshot.pokemon){
      stale.delete(row.key);
      mons.put({...row,trainingUpdatedAt:snapshot.capturedAt});
    }
    for(const key of stale)mons.delete(key);
  }
  accounts.put(next);await finished;db.close();
}

// Upgrade only the requested legacy summaries against the live account and
// Pokémon stores in one transaction, ordered with captures and imports.
export async function ensureTrainingSummaries(ids) {
  if (!ids.length) return [];
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts','pokemon'], 'readwrite'), finished = done(tx);
  const accounts = tx.objectStore('accounts'), index = tx.objectStore('pokemon').index('credentialId');
  try {
    const rows = await Promise.all(ids.map(async rawId => {
      const id = String(rawId), account = await req(accounts.get(id));
      if (!account) return { id, stamp:null, counts:{} };
      if (!account.trainingSpeciesCounts) {
        const pokemon = await req(index.getAll(IDBKeyRange.only(id)));
        account.trainingSpeciesCounts = trainingSpeciesCounts(pokemon);
        accounts.put(account);
      }
      return { id, stamp:account.capturedAt, counts:account.trainingSpeciesCounts };
    }));
    await finished;
    return rows;
  } finally { db.close(); }
}

export async function getMetaValues(keys) {
  const db = await openInventoryDb(), tx = db.transaction('meta', 'readonly'), finished = done(tx);
  try {
    const store = tx.objectStore('meta');
    const rows = await Promise.all(keys.map(key => req(store.get(key))));
    await finished;
    return rows.map(row => row?.value ?? null);
  } finally { db.close(); }
}

export async function setMeta(key, value) {
  const db = await openInventoryDb();
  const tx = db.transaction('meta', 'readwrite');
  const txDone = done(tx);
  tx.objectStore('meta').put({ key, value });
  await txDone;
  db.close();
}

export async function getMeta(key) {
  const db = await openInventoryDb();
  const tx = db.transaction('meta', 'readonly');
  const txDone = done(tx);
  const row = await req(tx.objectStore('meta').get(key));
  await txDone;
  db.close();
  return row?.value ?? null;
}

export const setBackupDirectory = (handle) => setMeta(BACKUP_HANDLE_KEY, handle);
export const getBackupDirectory = () => getMeta(BACKUP_HANDLE_KEY);

async function permitted(handle, write = false, request = false) {
  if (!handle) return false;
  const options = { mode: write ? 'readwrite' : 'read' };
  if ((await handle.queryPermission(options)) === 'granted') return true;
  return request && (await handle.requestPermission(options)) === 'granted';
}

export async function backupSnapshot(snapshot, { requestPermission = false } = {}) {
  if (globalThis.pfDesktop?.call) return globalThis.pfDesktop.call('backup.snapshot', snapshot);
  const root = await getBackupDirectory();
  if (!(await permitted(root, true, requestPermission))) return false;
  const folder = await root.getDirectoryHandle('PokeFleetBackup', { create: true });
  const accounts = await folder.getDirectoryHandle('accounts', { create: true });
  const file = await accounts.getFileHandle(`${snapshot.account.credentialId}.json`, { create: true });
  const writer = await file.createWritable();
  await writer.write(JSON.stringify(snapshot));
  await writer.close();
  return true;
}

export async function backupAll({ requestPermission = false } = {}) {
  const rows = await getAccounts();
  let saved = 0;
  for (const row of rows) {
    const snapshot = await getAccountSnapshot(row.credentialId);
    if (snapshot && await backupSnapshot(snapshot, { requestPermission })) saved += 1;
  }
  return saved;
}

export async function restoreFromDirectory(root) {
  let accountsDir;
  try { accountsDir = await root.getDirectoryHandle('accounts'); }
  catch {
    try {
      const folder = await root.getDirectoryHandle('PokeFleetBackup');
      accountsDir = await folder.getDirectoryHandle('accounts');
    } catch { accountsDir = root; }
  }
  const result = { restored: 0, skipped: 0, failed: 0 };
  for await (const [, handle] of accountsDir.entries()) {
    if (handle.kind !== 'file' || !handle.name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(await (await handle.getFile()).text());
      const changed = await replaceAccountSnapshot(parsed, { onlyNewer: true });
      result[changed ? 'restored' : 'skipped']++;
    } catch { result.failed++; }
  }
  return result;
}

export const getCollectionRecord=id=>getMeta('collection:'+String(id));
export async function getCollectionRecords(){
 const db=await openInventoryDb(),tx=db.transaction('meta','readonly'),finished=done(tx);
 const rows=await req(tx.objectStore('meta').getAll(IDBKeyRange.bound('collection:','collection:\uffff')));await finished;db.close();
 return Object.fromEntries(rows.map(r=>[r.key.slice(11),r.value]));
}
export async function getAuditRecords(){
 const db=await openInventoryDb(),tx=db.transaction('meta','readonly'),finished=done(tx);
 const rows=await req(tx.objectStore('meta').getAll(IDBKeyRange.bound('audit:','audit:\uffff')));await finished;db.close();
 return rows.map(r=>r.value).sort((a,b)=>b.at-a.at);
}
export async function saveAuditRecord(key,value){
 const db=await openInventoryDb(),tx=db.transaction('meta','readwrite'),finished=done(tx),store=tx.objectStore('meta');
 const all=await req(store.getAll(IDBKeyRange.bound('audit:','audit:\uffff')));
 store.put({key:'audit:'+key,value});
 const same=all.filter(r=>r.value.credentialId===value.credentialId&&r.key!=='audit:'+key).sort((a,b)=>b.value.at-a.value.at);
 for(const r of same.slice(29))store.delete(r.key);await finished;db.close();
}

// Read only box data for the requested legacy CIDs. No directory or LPM calls.
export async function getPickerBackgroundBoxes(rows) {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction(['accounts', 'pokemon'], 'readonly'), finished = done(tx);
    const accounts = tx.objectStore('accounts'), pokemon = tx.objectStore('pokemon').index('credentialId');
    const boxes = await Promise.all(rows.map(async ({id, stamp}) => {
      const account = await req(accounts.get(id));
      if (!stamp || account?.capturedAt !== stamp) return null;
      return {id, stamp, pokemon: await req(pokemon.getAll(IDBKeyRange.only(id)))};
    }));
    await finished;
    return boxes.filter(Boolean);
  } finally { db.close(); }
}

export async function mergePickerBackgroundIds(updates) {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction('meta', 'readwrite'), finished = done(tx), store = tx.objectStore('meta');
    const key = 'cultivation-picker-index-v1', current = (await req(store.get(key)))?.value;
    let report = current, updated = 0;
    if (updates.length && current?.rows) {
      const byId = new Map(updates.map(update => [update.id, update]));
      const rows = current.rows.map(row => {
        const update = byId.get(row.id);
        if (!update || update.stamp !== row.stamp || !needsBackgroundIndex(row.traits)) return row;
        const traits = enrichBackgroundTraits(row.traits, update.traits);
        if (!traits) return row;
        updated++;
        return {...row, traits};
      });
      if (updated) {
        report = {...current, rows};
        store.put({key, value: report});
      }
    }
    await finished;
    return {report, updated};
  } finally { db.close(); }
}

function retainBackgroundIds(row, previous) {
  if (!previous || previous.stamp !== row.stamp || !needsBackgroundIndex(row.traits) || needsBackgroundIndex(previous.traits)) return row;
  const traits = enrichBackgroundTraits(row.traits, previous.traits);
  return traits ? {...row, traits} : row;
}

// Publish only fully committed samples. Accounts outside the run keep their previous ranking data.
export async function publishCaptureRanking(runId) {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction('meta', 'readwrite'), finished = done(tx), store = tx.objectStore('meta');
    const key = 'cultivation-picker-index-v1', prefix = captureRankKey('');
    const [old, samples] = await Promise.all([req(store.get(key)), req(store.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff')))]);
    const rows = new Map((old?.value?.rows ?? []).map(row => [String(row.id),row]));
    for (const {value} of samples) {
      const previous = rows.get(value.id);
      if (value.runId !== runId || previous?.stamp > value.stamp) continue;
      rows.set(value.id, retainBackgroundIds(value, previous));
    }
    const at=Date.now();
    store.put({key,value:{...old?.value,rows:[...rows.values()],at,inventoryRunId:runId}});
    store.put({key:'warehouse-rank-published',value:{runId,at}});
    await finished;
  } finally { db.close(); }
}

// A manual rescore may overlap a finishing capture. Keep snapshots committed after the scan started.
export async function savePickerScan(scanned,startedAt) {
  const db=await openInventoryDb();
  try{
    const tx=db.transaction('meta','readwrite'),finished=done(tx),store=tx.objectStore('meta');
    const key='cultivation-picker-index-v1',current=(await req(store.get(key)))?.value;
    let result=scanned;
    // Another tab may have just filled background IDs from a matching box.
    if(current?.rows && scanned.rows.some(row=>needsBackgroundIndex(row.traits))){
      const previous=new Map(current.rows.map(row=>[row.id,row]));
      result={...scanned,rows:scanned.rows.map(row=>retainBackgroundIds(row,previous.get(row.id)))};
    }
    if(current?.inventoryRunId&&current.at>=startedAt){
      const byId=new Map(result.rows.map(row=>[row.id,row]));
      for(const row of current.rows){
        if(row.runId===current.inventoryRunId && (!byId.has(row.id)||byId.get(row.id).stamp<row.stamp))byId.set(row.id,row);
      }
      result={...scanned,inventoryRunId:current.inventoryRunId,rows:[...byId.values()]};
    }
    store.put({key,value:result});await finished;return result;
  }finally{db.close();}
}
