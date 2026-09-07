import { validateInventoryBackup } from './inventory_backup_format.js';
import { matchesPokemon, effectiveAccountHealth } from './inventory_normalize.js';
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

export async function replaceAccountSnapshot(snapshot, { onlyNewer = false } = {}) {
  if (onlyNewer) validateInventoryBackup(snapshot);
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon'], 'readwrite', { durability: 'relaxed' });
  const txDone = done(tx);
  const accounts = tx.objectStore('accounts');
  const mons = tx.objectStore('pokemon');
  const credentialId = String(snapshot.account.credentialId);
  let changed = false;
  const previous = accounts.get(credentialId);
  previous.onsuccess = () => {
  if (onlyNewer && previous.result && Number(previous.result.capturedAt) >= Number(snapshot.account.capturedAt)) return;
  changed = true;
  accounts.put({ ...snapshot.account, credentialId, items: snapshot.items ?? {} });
  const cursorReq = mons.index('credentialId').openKeyCursor(IDBKeyRange.only(credentialId));
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (cursor) {
      mons.delete(cursor.primaryKey);
      cursor.continue();
      return;
    }
    for (const row of snapshot.pokemon ?? []) mons.put(row);
  };
  };
  await txDone;
  db.close();
  return onlyNewer ? changed : snapshot.account;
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
  const tx = db.transaction(['accounts', 'pokemon'], 'readonly');
  const txDone = done(tx);
  const accountReq = tx.objectStore('accounts').get(String(credentialId));
  const pokemonReq = tx.objectStore('pokemon').index('credentialId').getAll(IDBKeyRange.only(String(credentialId)));
  const [account, pokemon] = await Promise.all([req(accountReq), req(pokemonReq)]);
  await txDone;
  db.close();
  return account ? { version: account.inventorySchema ?? 1, capturedAt: account.capturedAt, account, pokemon, items: account.items ?? {} } : null;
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

export async function searchPokemonPage(filters = {}, page = 1, pageSize = 60) {
  filters = { ...filters, excludedCredentialIds: new Set(Array.from(filters.excludedCredentialIds ?? [], String)) };
  if (filters.includedCredentialIds != null) filters.includedCredentialIds = new Set(Array.from(filters.includedCredentialIds, String));
  const safePage = Math.max(1, Math.trunc(Number(page)) || 1);
  const safeSize = Math.min(200, Math.max(12, Math.trunc(Number(pageSize)) || 60));
  const offset = (safePage - 1) * safeSize;
  const accounts = await getAccounts();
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
  const source = byAccount || selectedAccounts ? store.index('credentialId') : bySpecies ? store.index('speciesId') : store;
  const range = byAccount ? IDBKeyRange.only(String(filters.credentialId)) : bySpecies ? IDBKeyRange.only(species) : null;
  const rows = [];
  let total = 0;
  await new Promise((resolve, reject) => {
    // Scan only selected account index ranges, without reading all inventories.
    let index = 0;
    const nextRange = () => {
      if (selectedAccounts && index >= selectedAccounts.length) return resolve();
      const cursorReq = source.openCursor(selectedAccounts ? IDBKeyRange.only(selectedAccounts[index++]) : range);
      cursorReq.onerror = () => reject(cursorReq.error);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return selectedAccounts ? nextRange() : resolve();
        const account = byId.get(String(cursor.value.credentialId)) ?? null;
        const row = { ...cursor.value, account };
        if (matchesPokemon(row, filters)) {
          if (total >= offset && rows.length < safeSize) rows.push(row);
          total += 1;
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
export async function updateAccountItems(credentialId, items, at = Date.now()) {
  const db = await openInventoryDb();
  const tx = db.transaction('accounts', 'readwrite');
  const finished = done(tx);
  const store = tx.objectStore('accounts');
  const request = store.get(String(credentialId));
  request.onsuccess = () => {
    const account = request.result;
    if (!account || Number(account.itemsUpdatedAt || 0) > at) return;
    account.items = items; account.itemsUpdatedAt = at;
    const oldCandyTotal = Number(account.rareCandy ?? 0) + Number(account.rareCandyXl ?? 0);
    const newCandyTotal = Number(items['1301'] ?? 0) + Number(items['1302'] ?? 0);
    account.rareCandy = Number(items['1301'] ?? 0);
    account.rareCandyXl = Number(items['1302'] ?? 0);
    // A Candy-only refresh cannot reconstruct total bag usage from all Inventory
    // rows. If a previous full snapshot supplied a reliable total, adjust only
    // the known Candy delta until the next complete capture refreshes it.
    if (account.itemCountReliable === true && Number.isFinite(Number(account.itemCount))) {
      account.itemCount = Math.max(0, Number(account.itemCount) + newCandyTotal - oldCandyTotal);
    } else {
      account.itemCount = null;
      account.itemCountReliable = false;
    }
    account.health = effectiveAccountHealth(account);
    store.put(account);
  };
  await finished; db.close();
}

export async function clearInventoryIndex() {
  const db = await openInventoryDb();
  const tx = db.transaction(['accounts', 'pokemon'], 'readwrite');
  const txDone = done(tx);
  tx.objectStore('accounts').clear();
  tx.objectStore('pokemon').clear();
  await txDone;
  db.close();
}

async function setMeta(key, value) {
  const db = await openInventoryDb();
  const tx = db.transaction('meta', 'readwrite');
  const txDone = done(tx);
  tx.objectStore('meta').put({ key, value });
  await txDone;
  db.close();
}

async function getMeta(key) {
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
