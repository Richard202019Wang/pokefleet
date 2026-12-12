import {enrichBackgroundTraits, needsBackgroundIndex} from './picker_background.js';
import {trainingSpeciesCounts} from './collection_training_index.js';
import { captureRankKey, INVENTORY_RUN_KEY } from './inventory_run.js';
import {mergeCollectionRecord} from './collection_data.js';
import { parseFinderQuery, parseDexList } from './inventory_search.js';
import { validateInventoryBackup } from './inventory_backup_format.js';
import { matchesPokemon, effectiveAccountHealth, normalizeInventorySnapshot } from './inventory_normalize.js';
const DB_NAME = 'pokefleet_inventory_v1';
const DB_VERSION = 2;
const BACKUP_HANDLE_KEY = 'backupDirectoryHandle';
export const INVENTORY_CLEAR_KEY = 'warehouse-index-cleared';
const ACCOUNT_REVISION = 'warehouse-account-revision';
const LATEST_ITEMS = 'warehouse-latest-items-at';
const accountNameOrder = new Intl.Collator('zh', {numeric:true, sensitivity:'base'});

// A single key lets open warehouse windows detect committed changes without
// copying and sorting every account during each status poll.
function markAccountsChanged(tx) {
  tx.objectStore('meta').put({key:ACCOUNT_REVISION, value:crypto.randomUUID()});
}

export const getAccountRevision = () => getMeta(ACCOUNT_REVISION);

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

// Later callers can share the IndexedDB connection of overlapping snapshot
// writes. Each account still owns a separate transaction and atomic receipt.
let snapshotConnection;
function acquireSnapshotConnection() {
  if (!snapshotConnection) {
    const connection = {writers:0};
    connection.ready = openInventoryDb().then(db => {
      connection.db = db;
      db.onversionchange = db.onclose = () => {
        if (snapshotConnection === connection) snapshotConnection = null;
        db.close();
      };
      return db;
    });
    snapshotConnection = connection;
  }
  snapshotConnection.writers++;
  return snapshotConnection;
}

export async function replaceAccountSnapshot(snapshot, { onlyNewer = false, captureRank = null, captureStartedAt = null } = {}) {
  if (onlyNewer) validateInventoryBackup(snapshot);
  const connection = acquireSnapshotConnection();
  try {
    const db = await connection.ready;
    const tx = db.transaction(['accounts','pokemon','meta'], 'readwrite', {durability:'relaxed'});
    const txDone = done(tx);
    try {
      return await storeSnapshot(tx, txDone, snapshot, onlyNewer, captureRank, captureStartedAt);
    } catch (error) {
      // Synchronous DataCloneError or malformed input must roll back earlier
      // writes. An intentional rejection after committing already closed tx.
      try { tx.abort(); } catch { /* already committed or aborted */ }
      await txDone.catch(() => {});
      throw error;
    }
  } finally {
    if (--connection.writers === 0) {
      if (snapshotConnection === connection) snapshotConnection = null;
      connection.db?.close();
    }
  }
}

// A partial refresh can observe one account counter without observing the other.
function latestResourceStats(current, incoming) {
  const stats={...current};
  for (const key of ['stardust','experience']) {
    const fresh=incoming?.[key], old=stats[key];
    if (fresh?.value!=null && (!old || Number(fresh.at??0)>=Number(old.at??0))) stats[key]=fresh;
  }
  return stats;
}

const bagFields=['items','itemDetails','itemCount','itemCountReliable','maxItemStorage','itemsUpdatedAt','capacityUpdatedAt','rareCandy','rareCandyXl'];
const unreadBag={items:{},itemDetails:{},itemsUpdatedAt:0,capacityUpdatedAt:null,itemCount:null,itemCountReliable:false,maxItemStorage:null,rareCandy:null,rareCandyXl:null};
function copyBag(to,from){
  for(const key of bagFields)to[key]=from[key];
  // Legacy nonempty snapshots stored both times in capturedAt. If new Pokémon
  // were saved alone, keep the old time rather than dating the bag as fresh.
  if (from.itemsUpdatedAt == null && from.capturedAt && hasPositiveItems(from))
    to.itemsUpdatedAt = from.capturedAt;
}
const hasPositiveItems = row => row?.itemCount > 0 || row?.rareCandy > 0 || row?.rareCandyXl > 0 ||
  Object.values(row?.items ?? {}).some(n => n > 0);

// Read only the one account summary on a suspect empty response. Never load
// its Pokémon, and never keep an IDB transaction open across network I/O.
export async function accountHadItems(credentialId) {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction('accounts','readonly');
    return hasPositiveItems(await req(tx.objectStore('accounts').get(String(credentialId))));
  } finally { db.close(); }
}

// Repeat the empty-transition check inside the write transaction. Another
// capture may have committed a nonempty bag while a reread was in flight.
function emptyBagWarning(previous, account, items) {
  if (Object.values(items ?? {}).some(n => n > 0)) return null;
  if (account?.itemCount > 0) return '道具总数与空清单不符';
  if (account?.itemCountReliable === true && account.itemCount === 0) return null;
  return hasPositiveItems(previous) ? '空清单缺少可信的道具总数，已保留上次道具快照' : null;
}

// Keep the latest item timestamp in the existing v2 metadata store. An index
// version bump would make rolling back the desktop app impossible.
function noteItemTime(tx, account) {
  const at = Number(account.itemsUpdatedAt ?? account.capturedAt);
  if (!Number.isFinite(at) || at <= 0) return;
  const meta = tx.objectStore('meta');
  const cursor = meta.get(LATEST_ITEMS);
  cursor.onsuccess = () => {
    if (!(cursor.result?.value >= at)) meta.put({key:LATEST_ITEMS,value:at});
  };
}

export async function retainStockAfterRead(credential,startedAt,reason,bag,itemError){
  const cid=String(credential.id);
  const bagAccount=bag && normalizeInventorySnapshot({credential,player:bag.player,inventory:bag.inventory,pokemon:[],capturedAt:startedAt},[],bag.counts).account;
  const db=await openInventoryDb();
  try{
    const tx=db.transaction(['accounts','meta'],'readwrite'),finished=done(tx),store=tx.objectStore('accounts');
    const [prior,clear]=await Promise.all([req(store.get(cid)),req(tx.objectStore('meta').get(INVENTORY_CLEAR_KEY))]);
    if(clear?.value>=startedAt){await finished;return;}
    const next=prior??{credentialId:cid,label:credential.label,gameAccount:credential.auth_username,
      capturedAt:0,pokemonCount:null,pokemonComplete:false,pokemonIndexed:0,inventorySchema:4,...unreadBag};
    if(startedAt>=(next.stockAttemptAt??next.stockReadStartedAt??next.capturedAt)){
      next.stockAttemptAt=startedAt;next.stockWarning=reason;
    }
    if(startedAt>=(next.itemsUpdatedAt??next.capturedAt)){
      const warning = itemError || (bagAccount && emptyBagWarning(next,bagAccount,bag.counts));
      if(warning)next.itemWarning=warning;
      else if(bagAccount){copyBag(next,{...bagAccount,items:bag.counts});delete next.itemWarning;}
    }
    noteItemTime(tx,next);
    next.health=effectiveAccountHealth(next);store.put(next);markAccountsChanged(tx);
    await finished;
    return Boolean(prior?.capturedAt);
  }finally{db.close();}
}

async function storeSnapshot(tx, txDone, snapshot, onlyNewer, captureRank, captureStartedAt) {
  const accounts=tx.objectStore('accounts'), mons=tx.objectStore('pokemon'), meta=tx.objectStore('meta');
  const credentialId=String(snapshot.account.credentialId), key='collection:'+credentialId;
  const [prior,previousMons,saved,cleared]=await Promise.all([req(accounts.get(credentialId)),req(mons.index('credentialId').getAll(IDBKeyRange.only(credentialId))),
    req(meta.get(key)),captureStartedAt==null?null:req(meta.get(INVENTORY_CLEAR_KEY))]);
  if(cleared && captureStartedAt!=null && captureStartedAt <= cleared.value){
    await txDone;
    throw Object.assign(Error('读取期间本地仓库已清空，本次结果未保存'),{captureRetry:captureStartedAt===cleared.value});
  }
  const fullAt=Number(snapshot.account.capturedAt||0),itemAt=Number(snapshot.account.itemsUpdatedAt??fullAt);
  const priorFullAt=Number(prior?.capturedAt||0),priorItemAt=Number(prior?.itemsUpdatedAt??priorFullAt);
  if(captureStartedAt!=null && (!snapshot.stockVerified || snapshot.account.pokemonComplete!==true)){
    await txDone;throw Object.assign(Error('精灵清单完整性尚未核实'),{captureRetry:true});
  }
  if(captureStartedAt!=null && prior?.stockReadStartedAt>captureStartedAt){
    await txDone;throw Object.assign(Error('已有更新的精灵读取，保留最新库存'),{captureRetry:true});
  }
  let changed=false, committed=null;
  if(!(onlyNewer&&prior&&priorFullAt>=fullAt&&priorItemAt>=itemAt)){
    changed=true;
    const keepPokemon=prior&&priorFullAt>fullAt;
    const next=keepPokemon?{...prior}:{...snapshot.account,credentialId,items:snapshot.items??{}};
    const itemError = snapshot.itemReadError || (captureStartedAt != null &&
      emptyBagWarning(prior,snapshot.account,snapshot.items));
    const itemSource=itemError || prior && priorItemAt>itemAt ? prior??unreadBag : {...snapshot.account,items:snapshot.items??{}};
    copyBag(next,itemSource);
    if(itemError && priorItemAt<=itemAt)next.itemWarning=itemError;
    else if(itemSource.itemWarning)next.itemWarning=itemSource.itemWarning;
    else delete next.itemWarning;
    if(prior?.stockWarning && prior.stockAttemptAt>(captureStartedAt??fullAt)){
      next.stockWarning=prior.stockWarning;next.stockAttemptAt=prior.stockAttemptAt;
    }
    if (!keepPokemon) next.trainingSpeciesCounts = trainingSpeciesCounts(snapshot.pokemon ?? []);
    next.health=effectiveAccountHealth(next);if(next.collection)next.collection={version:1,attemptedAt:next.collection.attemptedAt,error:next.collection.error,stats:next.collection.stats};
    markAccountsChanged(tx);
    if(!keepPokemon){
      const newKeys=new Set((snapshot.pokemon??[]).map(mon=>mon.key));
      for(const mon of previousMons)if(!newKeys.has(mon.key))mons.delete(mon.key);
      for(const mon of snapshot.pokemon??[])mons.put(mon);
      const previous=saved?.value??null;
      const imported=snapshot.collectionRecord;
      const value=imported?.version===1&&Number(imported.capturedAt)===fullAt&&onlyNewer?imported:
        mergeCollectionRecord(previous,{...snapshot,items:next.items},prior?.capturedAt?{account:prior,pokemon:previousMons,items:prior.items??{}}:null);
      const stats=latestResourceStats(next.collection?.stats,prior?.collection?.stats);
      next.collection={...next.collection,stats:latestResourceStats(stats,value.data?.stats)};
      next.resourceStatsIndexed=true;
      meta.put({key,value});
      if(captureRank){
        const row={...captureRank,candy:next.rareCandy,xl:next.rareCandyXl};
        meta.put({key:captureRankKey(credentialId),value:row});
        committed={...snapshot,account:next,items:next.items,collectionRecord:value};
        delete committed.itemReadError;
      }
    }
    noteItemTime(tx,next);
    accounts.put(next);
  }
  await txDone;
  if(captureRank&&!committed)throw Object.assign(Error('已有更新的仓库快照，重新读取'),{captureRetry:true});
  return captureRank?committed:onlyNewer?changed:snapshot.account;
}

async function readAccounts(withRevision) {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction(withRevision ? ['accounts','meta'] : 'accounts', 'readonly');
    const [rows, marker] = await Promise.all([
      req(tx.objectStore('accounts').getAll()),
      withRevision ? req(tx.objectStore('meta').get(ACCOUNT_REVISION)) : null,
      done(tx),
    ]);
    rows.sort((a,b) => accountNameOrder.compare(String(a.label || a.gameAccount),String(b.label || b.gameAccount)));
    return {rows, revision:marker?.value ?? null};
  } finally { db.close(); }
}
export const getAccountsWithRevision = () => readAccounts(true);
export const getAccounts = async () => (await readAccounts(false)).rows;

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
    matchedAccountIds:[...matchedAccounts.keys()],
    snapshotTimes:(()=>{const all=[...matchedAccounts.values()],dates=all.filter(Boolean);return {oldest:dates.length?Math.min(...dates):null,newest:dates.length?Math.max(...dates):null,unknown:all.filter(x=>!x).length};})(),
    total,
    page: safePage,
    pageSize: safeSize,
    pages: Math.max(1, Math.ceil(total / safeSize)),
  };
}

export async function inventoryStats() {
  const db = await openInventoryDb();
  try {
    const tx = db.transaction(['accounts','pokemon','meta'],'readonly');
    const store = tx.objectStore('accounts');
    const [accounts,pokemon,latest,items] = await Promise.all([
      req(store.count()),req(tx.objectStore('pokemon').count()),
      req(store.index('capturedAt').openKeyCursor(null,'prev')),
      req(tx.objectStore('meta').get(LATEST_ITEMS)),done(tx),
    ]);
    return {accounts,pokemon,lastPokemonAt:latest?.key??0,lastItemsAt:items?.value??0};
  } finally { db.close(); }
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
  const tx = db.transaction(['accounts','meta'], 'readwrite');
  const finished = done(tx);
  const store = tx.objectStore('accounts');
  const request = store.get(String(credentialId));
  request.onsuccess = () => {
    const account = request.result;
    if (!account || Number(account.itemsUpdatedAt || account.capturedAt || 0) > at) return;
    const warning = emptyBagWarning(account,fresh,items);
    if (warning) {
      account.itemWarning = warning;
      store.put(account);
      markAccountsChanged(tx);
      return;
    }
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
    delete account.itemWarning;
    account.health = effectiveAccountHealth(account);
    noteItemTime(tx,account);
    store.put(account);
    markAccountsChanged(tx);
  };
  await finished; db.close();
}

export async function clearInventoryIndex() {
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon','meta'], 'readwrite');
  const finished = done(tx), meta = tx.objectStore('meta');
  try {
    const run = (await req(meta.get(INVENTORY_RUN_KEY)))?.value;
    // The stream restores session ownership from this journal and its receipts.
    if (run && !['stopped','done'].includes(run.state)) {
      await finished;
      throw Error('批量采集尚未结束，请先停止本次采集并等待收队，再清空仓库');
    }
    tx.objectStore('accounts').clear();
    tx.objectStore('pokemon').clear();
    for (const prefix of ['collection:','collection-diagnostic:','audit:','warehouse-empty-check:',captureRankKey('')]) {
      meta.delete(IDBKeyRange.bound(prefix,prefix+'\uffff'));
    }
    for (const key of [INVENTORY_RUN_KEY,'cultivation-picker-index-v1','warehouse-rank-published',LATEST_ITEMS]) meta.delete(key);
    const clearedAt = Date.now();
    meta.put({key:INVENTORY_CLEAR_KEY,value:clearedAt});
    markAccountsChanged(tx);
    await finished;
    return clearedAt;
  } finally { db.close(); }
}

// Training reads the complete live inventory. Replace this account's index so
// removed IDs disappear and newly evolved IDs become selectable immediately.
export async function applyTrainingSnapshot(snapshot,keys,delta=null) {
  const db=await openInventoryDb(),tx=db.transaction(['accounts','pokemon','meta'],'readwrite'),finished=done(tx);
  const accounts=tx.objectStore('accounts'),mons=tx.objectStore('pokemon'),cid=String(snapshot.account.credentialId);
  const previous=await req(accounts.get(cid));
  if(Number(previous?.capturedAt||0)>Number(snapshot.capturedAt||0)){await finished;db.close();return;}
  const matchesBase=previous && delta && previous.trainingUpdatedAt===delta.baseAt && previous.capturedAt===delta.baseAt;
  // Receipts can patch their verified base, but a partial training read must
  // never replace a warehouse or turn an old box into a newly captured one.
  if(!snapshot.stockVerified && !(matchesBase && (delta.itemsOnly || snapshot.pokemon.some(p=>p.key===delta.newKey)))){
    await finished;db.close();return;
  }
  markAccountsChanged(tx);
  const next={...previous,...snapshot.account,credentialId:cid,items:snapshot.items,itemsUpdatedAt:snapshot.capturedAt,trainingUpdatedAt:snapshot.capturedAt};
  if(snapshot.stockVerified && previous?.stockAttemptAt<=(snapshot.account.stockReadStartedAt??snapshot.capturedAt))delete next.stockWarning;
  const warning = !matchesBase && emptyBagWarning(previous,snapshot.account,snapshot.items);
  if(previous?.itemsUpdatedAt>snapshot.capturedAt)copyBag(next,previous);
  else if (warning) {
    copyBag(next,previous??unreadBag);
    next.itemWarning = warning;
  } else delete next.itemWarning;
  noteItemTime(tx,next);
  for(const k of ['label','gameAccount','playerName'])if(!next[k]&&previous?.[k])next[k]=previous[k];
  if(previous?.collection)next.collection={...previous.collection,
    stats:latestResourceStats(previous.collection.stats,snapshot.account.collection?.stats)};
  if(previous)for(const k of ['banned','suspended','warned','accountStatus','isActive','health','lpmIndex']){
    if(previous[k]!=null)next[k]=previous[k];
  }
  for(const k of ['level','team','maxPokemonStorage','maxItemStorage','stardust'])if(next[k]==null&&previous?.[k]!=null)next[k]=previous[k];
  const baseMatches = matchesBase;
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

export async function restoreFromDirectory(root,consume=replaceAccountSnapshot) {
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
      const changed = await consume(parsed, { onlyNewer: true });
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
export async function savePickerScan(scanned,startedAt,clearEpoch) {
  const db=await openInventoryDb();
  try{
    const tx=db.transaction('meta','readwrite'),finished=done(tx),store=tx.objectStore('meta');
    const key='cultivation-picker-index-v1';
    const [prior,cleared]=await Promise.all([req(store.get(key)),req(store.get(INVENTORY_CLEAR_KEY))]);
    const current=prior?.value;
    if(clearEpoch===undefined ? cleared && startedAt<=cleared.value : clearEpoch!==(cleared?.value??null)){await finished;return current??null;}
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
