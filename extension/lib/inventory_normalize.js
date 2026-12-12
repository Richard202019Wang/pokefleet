import {specimenSize} from './pokemon_size.js';
import {accountSearchKey} from '../lib/account_search.js';
import { extractCollectionData } from './collection_data.js';
import { isLegendary, parseFinderQuery, parseDexList } from './inventory_search.js';
/* PokeFleet v1.11 — LPM inventory payload normalizer.
 * Keep this module free of Chrome/IndexedDB APIs so it can be unit tested.
 */

const POKEMON_KEYS = ['pokemon', 'pokemons', 'pokemon_data', 'pokemonData', 'storage_pokemon', 'inventory_pokemon'];
const POKEMON_COUNT_KEYS = ['pokemon_count', 'pokemonCount', 'currentPokemonStorage'];
const ITEM_KEYS = ['items', 'item', 'item_data', 'itemData', 'inventory_items'];
const ITEM_TOTAL_KEYS = ['total_items','totalItems','item_count','itemCount','current_item_storage','currentItemStorage'];

const first = (obj, keys, fallback = null) => {
  for (const key of keys) {
    const value = obj?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return fallback;
};

const numberOr = (value, fallback = null) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const bool = (value) => value === true || value === 1 || value === '1' || value === 'true';

const capacityRatio = (current, max) => Number(max) > 0 && Number.isFinite(Number(current))
  ? Number(current) / Number(max) : 0;

export function accountStorageState(account = {}, thresholds = {}) {
  const ratios = [
    capacityRatio(account.pokemonCount, account.maxPokemonStorage),
  ];
  // Inventory sync includes resources that do not share the ordinary item-bag
  // capacity. Only compare itemCount with maxItemStorage when the count came
  // from an explicit total supplied by LPM. Older snapshots have no reliability
  // marker and must therefore be treated as unknown instead of "overflow".
  if (account.itemCountReliable === true) {
    ratios.push(capacityRatio(account.itemCount, account.maxItemStorage));
  }
  if (ratios.some((ratio) => ratio > 1)) return 'overflow';
  if (ratios.some((ratio) => ratio >= 1)) return 'full';
  if (ratios[0] * 100 >= (thresholds.pokemon ?? 95)
      || ratios.length > 1 && ratios[1] * 100 >= (thresholds.item ?? 95)) return 'near-full';
  return 'healthy';
}

export function effectiveAccountHealth(account = {}, thresholds = {}) {
  if (account.banned || account.health === 'banned') return 'banned';
  if (account.suspended || account.health === 'suspended') return 'suspended';
  if (account.warned || account.health === 'warned') return 'warned';
  return accountStorageState(account, thresholds);
}

function unwrap(payload, readyLabel) {
  let value = payload;
  for (let i = 0; i <= 4; i += 1) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) break;
    if (readyLabel) requireReady(value, readyLabel);
    if (i === 4) break;
    if (value.data && typeof value.data === 'object') value = value.data;
    else if (value.inventory && typeof value.inventory === 'object') value = value.inventory;
    else break;
  }
  return value ?? {};
}

// Inventory callers check flags on the wire envelope before LpmApi unwraps data.
export const inventoryResponseChecks = {
  getPlayer: payload => unwrap(payload, '玩家资料'),
  syncPokemon: payload => unwrap(payload, '精灵列表'),
  syncInventory: payload => unwrap(payload, '背包道具列表'),
};

function collectionAt(root, keys, missing = []) {
  if (Array.isArray(root)) return root;
  const seen = new Set();
  const queue = [root];
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    for (const key of keys) {
      const value = node[key];
      if (Array.isArray(value)) return value;
      if (value && typeof value === 'object') {
        const rows = Object.values(value);
        if ((rows.length || missing === null) && rows.every((row) => row && typeof row === 'object')) return rows;
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return missing;
}

function locationCardOf(mon) {
  const display = first(mon, ['pokemon_display', 'pokemonDisplay', 'display', 'display_data', 'displayData'], null);
  const nested = first(mon, ['location_card', 'locationCard', 'location_card_data', 'locationCardData'],
    first(display, ['location_card', 'locationCard', 'location_card_data', 'locationCardData'], null));
  const id = first(mon, ['location_card_id', 'locationCardId', 'location_background_id', 'locationBackgroundId'],
    first(display, ['location_card_id', 'locationCardId', 'location_background_id', 'locationBackgroundId'],
      typeof nested === 'object' ? first(nested, ['id', 'location_card_id', 'locationCardId'], null) : nested));
  const nameKeys = ['location_card_name', 'locationCardName', 'location_background_name', 'locationBackgroundName'];
  const name = first(nested, ['name', 'title', 'label', 'location_name', 'locationName'],
    first(mon, nameKeys, first(display, nameKeys, null)));
  const asset = first(mon, [
    'location_card_asset', 'locationCardAsset', 'location_card_asset_name', 'locationCardAssetName',
    'location_background_asset', 'locationBackgroundAsset', 'location_card_url', 'locationCardUrl',
  ], first(display, [
    'location_card_asset', 'locationCardAsset', 'location_background_asset', 'locationBackgroundAsset',
  ], typeof nested === 'object' ? first(nested, [
    'asset', 'asset_name', 'assetName', 'image', 'image_url', 'imageUrl', 'key', 'template_id', 'templateId',
  ], null) : null));
  return {
    id: id == null ? null : String(id),
    name: name == null ? null : String(name),
    asset: asset == null ? null : String(asset),
  };
}

function speciesIdOf(mon) {
  const direct = first(mon, [
    'pokedex_id', 'pokedexId', 'pokedex_number', 'pokedexNumber',
    'pokemon_number', 'pokemonNumber', 'dex_number', 'dexNumber', 'species_id', 'speciesId',
  ], null);
  const nested = first(mon, ['pokemon', 'species', 'pokemon_data', 'pokemonData'], null);
  const nestedId = nested && typeof nested === 'object'
    ? first(nested, ['pokemon_id', 'pokemonId', 'pokedex_id', 'pokedexId', 'number', 'species_id', 'speciesId', 'id'], null)
    : (typeof nested === 'number' || /^\d+$/.test(String(nested ?? '')) ? nested : null);
  const legacy = numberOr(first(mon, ['pokemon_id', 'pokemonId']), null);
  const numeric = numberOr(direct, numberOr(nestedId, legacy > 0 && legacy < 10000 ? legacy : null));
  if (numeric != null) return numeric;
  const template = String(first(mon, ['template_id', 'templateId', 'pokemon_template_id', 'pokemonTemplateId'], ''));
  const hit = template.match(/(?:^|[_-])(?:V|PM)?0*(\d{1,4})(?:[_-]|$)/i);
  return hit ? numberOr(hit[1], null) : null;
}

export function pokemonInstanceId(mon){
  return first(mon, ['id', 'pokemon_uid', 'pokemonUid', 'unique_id', 'uniqueId', 'pokemon_id_long'],
    mon.pokedex_id != null || mon.pokedexId != null ? first(mon, ['pokemon_id', 'pokemonId']) : null);
}

export function normalizePokemon(mon, credentialId, index) {
  const display=first(mon,['pokemon_display','pokemonDisplay','display'],{});mon={...display,...mon};
  const card = locationCardOf(mon);
  const speciesId = speciesIdOf(mon);
  const instanceId = pokemonInstanceId(mon);
  const atk = numberOr(first(mon, ['individual_attack', 'individualAttack', 'iv_attack', 'attack_iv', 'attack']), null);
  const def = numberOr(first(mon, ['individual_defense', 'individualDefense', 'iv_defense', 'defense_iv', 'defense']), null);
  const sta = numberOr(first(mon, ['individual_stamina', 'individualStamina', 'iv_stamina', 'stamina_iv', 'stamina']), null);
  const iv = numberOr(first(mon, ['iv', 'iv_percent', 'ivPercent', 'percentage']),
    [atk, def, sta].every(Number.isFinite) ? ((atk + def + sta) / 45) * 100 : null);
  const form = first(mon, ['form', 'form_id', 'formId'], null);
  const costume = first(mon, ['costume', 'costume_id', 'costumeId'], null);
  const keySuffix = instanceId ?? `${speciesId ?? 'unknown'}:${form ?? 0}:${costume ?? 0}:${index}`;
  const name = String(first(mon, ['pokemon_name', 'pokemonName', 'name', 'display_name', 'displayName'], speciesId ? `#${speciesId}` : '未知宝可梦'));
  return {
    key: `${credentialId}:${String(keySuffix)}`,
    credentialId: String(credentialId),
    instanceId: instanceId == null ? null : String(instanceId),
    speciesId,
    name,
    nameKey: name.toLocaleLowerCase(),
    nickname: String(first(mon, ['nickname'], '')),
    moveFast: first(mon, ['move_fast','moveFast','move1']),
    moveCharged1: first(mon, ['move_charged_1','moveCharged1','move2']),
    moveCharged2: first(mon, ['move_charged_2','moveCharged2','move3']),
    gender: numberOr(first(mon, ['gender','gender_id']), null),
    tempEvoActive: Number(first(mon,['temporary_evolution_end_ms','temp_evo_finish_ms','tempEvoFinishMs'],0)) > Date.now(),
    breadMoves: (Array.isArray(first(mon,['bread_moves','breadMoves']))?first(mon,['bread_moves','breadMoves']):[]).map(m=>({move:first(m,['move','move_id','moveId']),level:numberOr(first(m,['level','move_level','moveLevel']))})),
    familyId: numberOr(first(mon,['family_id','familyId'])),
    candy: numberOr(first(mon,['candy','candy_count'])),
    candyXl: numberOr(first(mon,['candy_xl','candyXl','xl_candy'])),
    megaEvolvedForms: first(mon,['mega_evolved_forms','megaEvolvedForms'],[]),
    cp: numberOr(first(mon, ['cp', 'combat_power', 'combatPower']), null),
    iv,
    attackIv: atk,
    defenseIv: def,
    staminaIv: sta,
    level: numberOr(first(mon, ['level', 'pokemon_level', 'pokemonLevel']), null),
    shiny: bool(first(mon, ['shiny', 'is_shiny', 'isShiny'], false)) ? 1 : 0,
    lucky: bool(first(mon, ['lucky', 'is_lucky', 'isLucky'], false)) ? 1 : 0,
    buddy: bool(first(mon, ['buddy','is_buddy','isBuddy'], false)) ? 1 : 0,
    favorite: bool(first(mon, ['favorite', 'is_favorite', 'isFavorite'], false)) ? 1 : 0,
    shadow: bool(first(mon, ['shadow', 'is_shadow', 'isShadow'], false)) || Number(mon.alignment) === 1 ? 1 : 0,
    purified: bool(first(mon, ['purified', 'is_purified', 'isPurified'], false)) || Number(mon.alignment) === 2 ? 1 : 0,
    alignment: numberOr(mon.alignment, null),
    pvpGreat: normalizePvp(first(mon, ['pvp_great', 'pvpGreat'])),
    pvpUltra: normalizePvp(first(mon, ['pvp_ultra', 'pvpUltra'])),
    pvpLittle: normalizePvp(first(mon, ['pvp_little', 'pvpLittle'])),
    ...inventoryTraits(mon),
    form: form == null ? null : String(form),
    costume: costume == null ? null : String(costume),
    gender: first(mon, ['gender'], null),
    locationCardId: card.id,
    locationCardName: card.name,
    locationCardAsset: card.asset,
    capturedAt: first(mon, ['captured_at', 'capturedAt', 'creation_time', 'creationTime', 'creation_time_ms', 'creationTimeMs'], null),
  };
}

export function inventoryItemCounts(payload) {
  const root = unwrap(payload);
  const rows = collectionAt(root, ITEM_KEYS);
  const map = {};
  for (const row of rows) {
    const id = numberOr(first(row, ['item_id', 'itemId', 'id']), null);
    if (id == null) continue;
    map[String(id)] = numberOr(first(row, ['count', 'quantity', 'amount']), 0);
  }
  return map;
}

// Store only display metadata, never the full inventory/research response.
export function inventoryItemDetails(payload) {
  return Object.fromEntries(collectionAt(unwrap(payload), ITEM_KEYS).flatMap(row => {
    const id = Number(first(row, ['item_id', 'itemId', 'id']));
    if (!Number.isSafeInteger(id) || id <= 0) return [];
    const name = String(first(row, ['item_name', 'itemName', 'name'], '')).slice(0, 160);
    return [[String(id), { name }]];
  }));
}

function incomplete(reason) {
  throw Object.assign(new Error(reason), {captureRetry:true});
}

function requireReady(root, label) {
  for (const meta of [root, root.pagination]) {
    if (meta && (meta.success === false || meta.ready === false || meta.complete === false ||
        meta.is_ready === false || meta.is_complete === false || meta.partial === true ||
        meta.has_more === true || meta.hasMore === true ||
        ['pending','loading','not_ready','partial','incomplete','error','failed'].includes(meta.status))) {
      incomplete(label+'尚未完整同步');
    }
  }
}

// Only the sync response's own collection is authoritative. Nested quest
// rewards and Pokémon metadata can also contain "items" or "pokemon" lists.
function completeRows(payload, keys, label) {
  let root = payload;
  for (let i = 0; i < 6 && root && typeof root === 'object'; i++) {
    if (Array.isArray(root)) return root;
    requireReady(root, label);
    const rows = first(root, keys);
    if (Array.isArray(rows)) return rows;
    if (rows && typeof rows === 'object' && Object.values(rows).every(r => r && typeof r === 'object')) return Object.values(rows);
    root = root.data ?? root.inventory;
  }
  incomplete('未收到'+label);
}

export function completePokemonRows(payload) { return completeRows(payload, POKEMON_KEYS, '精灵列表'); }

export function completeInventoryItemCounts(payload) {
  const rows = completeRows(payload, ITEM_KEYS, '背包道具列表'), counts = {};
  for (const row of rows) {
    const rawId = first(row, ['item_id','itemId','id']), rawCount = first(row, ['count','quantity','amount']);
    const id = numberOr(rawId), count = numberOr(rawCount);
    if (![rawId,rawCount].every(n => typeof n === 'number' || (typeof n === 'string' && /^\d+$/.test(n))) ||
        !Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(count) || count < 0 || Object.hasOwn(counts,id)) {
      incomplete('背包道具记录不完整或重复');
    }
    counts[id] = count;
  }
  return counts;
}

// In particular, false, [], whitespace and fractional numbers cannot stand in
// for a server-confirmed empty bag. A contradictory positive total wins over
// zero for the purpose of protecting stock from an empty list.
export function inventoryItemTotal(inventory, player) {
  let value = null;
  for (const source of [unwrap(inventory), unwrap(player)]) {
    for (const key of ITEM_TOTAL_KEYS) {
      const raw = source?.[key];
      if (raw == null || raw === '') continue;
      const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
      if (!Number.isSafeInteger(n) || n < 0) return null;
      if (value == null || value === 0) value = n;
    }
  }
  return value;
}

export function normalizeCompleteInventorySnapshot(data) {
  const player = unwrap(data.player, '玩家资料');
  const rawCount = first(player, POKEMON_COUNT_KEYS);
  const count = typeof rawCount === 'string' && /^\d+$/.test(rawCount) ? Number(rawCount) : rawCount;
  if (count != null && (!Number.isSafeInteger(count) || count < 0))
    incomplete('玩家资料中的精灵总数无效，保留上次仓库');
  if (rawCount == null && first(player, ['name','player_name','playerName','username','level','player_level','playerLevel','maxPokemonStorage','max_pokemon_storage']) == null)
    incomplete('玩家资料尚未就绪');
  const mons = completeRows(data.pokemon, POKEMON_KEYS, '精灵列表');
  const items = completeInventoryItemCounts(data.inventory);
  const cid = String(data.credential?.id ?? data.credential?.credential_id ?? data.credential?.credentialId ?? '');
  if(mons.some(m=>!m || typeof m!=='object' || Array.isArray(m)))incomplete('精灵记录不完整');
  const snapshot = normalizeInventorySnapshot(data, mons.map((m,i)=>normalizePokemon(m,cid,i)), items);
  if (snapshot.account.itemCount > 0 && !Object.values(items).some(n=>n>0)) incomplete('背包总数与空道具列表不符');
  if (!mons.length && !Object.values(items).some(n=>n>0) && rawCount==null)
    snapshot.emptyUnconfirmed=true;
  if (!snapshot.account.pokemonComplete || snapshot.pokemon.some(p => !Number.isSafeInteger(p.speciesId) || p.speciesId < 1) ||
      new Set(snapshot.pokemon.map(p => p.key)).size !== mons.length) incomplete('精灵清单不完整，保留上次仓库');
  return snapshot;
}

export function normalizeInventorySnapshot({ credential, player, pokemon, inventory, state, streamState, protocol, readError, capturedAt = Date.now() }, normalizedPokemon = null, normalizedItems = null) {
  const credentialId = String(credential?.id ?? credential?.credential_id ?? credential?.credentialId ?? '');
  if (!credentialId) throw new Error('缺少 credential id');
  const p = unwrap(player);
  const inv = unwrap(inventory);
  const pokemons = normalizedPokemon ?? collectionAt(unwrap(pokemon), POKEMON_KEYS).map((mon, index) => normalizePokemon(mon, credentialId, index));
  const items = normalizedItems ?? inventoryItemCounts(inventory);
  const maxPokemon = numberOr(first(p, ['maxPokemonStorage', 'max_pokemon_storage', 'pokemon_storage_max', 'pokemonStorageMax']),
    numberOr(first(inv, ['maxPokemonStorage', 'max_pokemon_storage']), null));
  const pokemonCount = numberOr(first(p, POKEMON_COUNT_KEYS), pokemons.length);
  const maxItems = numberOr(first(p, ['maxItemStorage', 'max_item_storage', 'item_storage_max', 'itemStorageMax']),
    numberOr(first(inv, ['maxItemStorage', 'max_item_storage']), null));
  const explicitItemCount = inventoryItemTotal(inv, p);
  // Never derive bag usage by summing every Inventory row. That collection can
  // contain currencies/resources which do not consume ordinary bag slots.
  const itemCountReliable = explicitItemCount != null && explicitItemCount >= 0;
  const itemCount = itemCountReliable ? explicitItemCount : null;
  const team = numberOr(first(p, ['team', 'team_id', 'teamId']), 0);
  const banned = bool(first(p, ['banned', 'is_banned', 'isBanned'], false));
  const warned = bool(first(p, ['warn', 'warning', 'warned', 'was_warned'], false));
  const suspended = bool(first(p, ['was_suspended', 'suspended', 'is_suspended', 'isSuspended'], false));
  const account = {
    credentialId,
    collection: extractCollectionData({player,inventory,state,streamState,protocol,readError,capturedAt}),
    pokemonComplete: pokemonCount === pokemons.length,
    lpmIndex: numberOr(first(credential,['lpmIndex','index','ordinal'])),
    label: String(credential?.label ?? ''),
    gameAccount: String(credential?.auth_username ?? credential?.username ?? ''),
    accountStatus: String(credential?.account_status ?? credential?.accountStatus ?? ''),
    isActive: credential?.is_active ?? credential?.isActive ?? null,
    playerName: String(first(p, ['name', 'player_name', 'playerName', 'username'], '')),
    team,
    level: numberOr(first(p, ['level', 'player_level', 'playerLevel']), null),
    pokemonCount,
    maxPokemonStorage: maxPokemon,
    itemCount,
    itemCountReliable,
    maxItemStorage: maxItems,
    itemsUpdatedAt: Number(capturedAt),
    capacityUpdatedAt: Number(capturedAt),
    itemDetails: inventoryItemDetails(inventory),
    rareCandy: Number(items['1301'] ?? 0),
    rareCandyXl: Number(items['1302'] ?? 0),
    health: 'healthy',
    banned: banned ? 1 : 0,
    warned: warned ? 1 : 0,
    suspended: suspended ? 1 : 0,
    capturedAt: Number(capturedAt),
    pokemonIndexed: pokemons.length,
  };
  account.health = effectiveAccountHealth(account);
  account.inventorySchema = 4;
  return { version: 4, capturedAt: Number(capturedAt), account, pokemon: pokemons, items,
    ...(!pokemons.length && first(p,POKEMON_COUNT_KEYS)==null ? {emptyPokemonUnconfirmed:true} : {}) };
}

export function normalizePvp(value) {
  if (!value || typeof value !== 'object' || !Number.isInteger(Number(value.rank)) || Number(value.rank) < 1) return null;
  return { rank: Number(value.rank), speciesId: numberOr(value.pokemon, null), form: numberOr(value.form, null),
    cp: numberOr(value.cp, null), level: numberOr(value.level, null),
    percentage: numberOr(value.percentage, null), capped: bool(value.capped) };
}

export function isPerfectPokemon(row) {
  if ([row.attackIv, row.defenseIv, row.staminaIv].every((n) => n != null && Number.isFinite(Number(n))))
    return [row.attackIv, row.defenseIv, row.staminaIv].every((n) => Number(n) === 15);
  return Number(row.iv) === 100;
}

export const formatIv = (value) => value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '?';

export const hasCostume = (row) => row.costume != null && !['', '0', 'none', 'normal', 'unset', 'costume_unset'].includes(String(row.costume).trim().toLowerCase());

// Verified against LPM's PokeVault UI (2026-09-05), not inferred from species.
export function inventoryTraits(mon) {
  const size = numberOr(first(mon, ['size']), null);
  const breadMode = numberOr(first(mon, ['bread_mode', 'breadMode']), null);
  return {
    size, breadMode,
    sizeKnown: [1,2,3,4,5].includes(size) || (first(mon,['xxl','is_xxl','isXXL']) != null && first(mon,['xxs','is_xxs','isXXS']) != null),
    maxTraitsKnown: breadMode != null || ['dynamax','is_dynamax','isDynamax','gigantamax','gmax','is_gigantamax','isGigantamax','is_gmax'].some(k=>Object.hasOwn(mon,k)),
    dynamax: breadMode != null ? Number(breadMode === 1) : Number(bool(first(mon, ['dynamax', 'is_dynamax', 'isDynamax'], false))),
    gigantamax: breadMode != null ? Number(breadMode === 2 || breadMode === 3) : Number(bool(first(mon, ['gigantamax', 'gmax', 'is_gigantamax', 'isGigantamax', 'is_gmax'], false))),
    eternamax: Number(breadMode === 4),
    xxl: size != null ? Number(size === 5) : Number(bool(first(mon, ['xxl', 'is_xxl', 'isXXL'], false))),
    xxs: size != null ? Number(size === 1) : Number(bool(first(mon, ['xxs', 'is_xxs', 'isXXS'], false))),
  };
}

export function matchesPokemon(row, filters = {}) {
  const included = filters.includedCredentialIds;
  // null means unrestricted; an explicitly enabled empty list matches nothing.
  if (included != null && !(included instanceof Set ? included.has(String(row.credentialId))
    : Array.isArray(included) && included.some(id => String(id) === String(row.credentialId)))) return false;
  const excluded = filters.excludedCredentialIds;
  if ((excluded instanceof Set ? excluded.has(String(row.credentialId))
    : Array.isArray(excluded) && excluded.some(id => String(id) === String(row.credentialId)))) return false;
  const parsed = parseFinderQuery(filters.query);
  const speciesIds = filters.speciesIds ?? parsed.speciesIds;
  if (speciesIds && !speciesIds.includes(Number(row.speciesId))) return false;
  if (parseDexList(filters.excludedSpeciesIds?.join?.(',') ?? filters.excludedSpeciesIds).includes(Number(row.speciesId))) return false;
  if (filters.legendary && !isLegendary(row)) return false;
  const rawQuery = accountSearchKey(parsed.query);
  // Exact shortcuts; other text remains an ordinary name/account search.
  const shortcuts = { 'legendary': { legendary: true }, '传说': { legendary: true }, '傳說': { legendary: true }, 'shadow': { shadow: true }, '暗影': { shadow: true }, '4*': { perfect: true }, '4★': { perfect: true },
    'costume': { costume: true }, '装扮': { costume: true }, '裝扮': { costume: true },
    'gl': { pvpLeague: 'gl' }, 'ul': { pvpLeague: 'ul' }, 'xxl': { xxl: true }, 'xxs': { xxs: true },
    'shiny': { shiny: true }, 'dynamax': { dynamax: true }, 'gigantamax': { gigantamax: true } };
  const shortcut = shortcuts[rawQuery];
  if (shortcut) filters = { ...filters, ...shortcut };
  if (filters.legendary && !isLegendary(row)) return false;
  const q = shortcut ? '' : rawQuery;
  if (q && ![
    row.name, row.nickname, row.speciesId, row.credentialId, row.locationCardName, row.locationCardId,
    row.locationCardAsset, row.account?.label, row.account?.gameAccount, row.account?.playerName,
  ]
    .some((v) => accountSearchKey(v).includes(q))) return false;
  if (filters.minLevel && !(Number(row.level) >= filters.minLevel)) return false;
  if (filters.formKeys && !filters.formKeys.includes(String(row.form ?? '').trim().toUpperCase())) return false;
  if (filters.shiny && !row.shiny) return false;
  if (filters.shadow && !row.shadow) return false;
  if (filters.costume && !hasCostume(row)) return false;
  if (filters.credentialId != null && String(row.credentialId) !== String(filters.credentialId)) return false;
  if (Number(filters.speciesId) > 0 && Number(row.speciesId) !== Number(filters.speciesId)) return false;
  if (filters.perfect && !isPerfectPokemon(row)) return false;
  if (filters.pvpLeague) {
    const selected = filters.pvpLeague === 'gl' ? [row.pvpGreat] : filters.pvpLeague === 'ul' ? [row.pvpUltra]
      : filters.pvpLeague === 'either' ? [row.pvpGreat, row.pvpUltra] : [];
    const limit = Number(filters.pvpMaxRank) > 0 ? Number(filters.pvpMaxRank) : Infinity;
    if (!selected.some((p) => p && p.rank > 0 && p.rank <= limit && (!filters.pvpExcludeCapped || !p.capped))) return false;
  }
  if ((filters.normalMax || filters.dynamax || filters.gigantamax || filters.eternamax) &&
      !(filters.normalMax && row.maxTraitsKnown && !row.dynamax && !row.gigantamax && !row.eternamax || filters.dynamax && row.dynamax && !row.gigantamax || filters.gigantamax && row.gigantamax || filters.eternamax && row.eternamax)) return false;
  if (filters.xxl || filters.xxs) {
    const size = specimenSize(row);
    if (!(filters.xxl && size === 'XXL' || filters.xxs && size === 'XXS')) return false;
  }
  if (filters.locationCard && !row.locationCardId && !row.locationCardName && !row.locationCardAsset) return false;
  if (filters.locationCardId != null && String(filters.locationCardId).trim() !== '') {
    const id = Number(filters.locationCardId);
    if (!Number.isSafeInteger(id) || id <= 0 || Number(row.locationCardId) !== id) return false;
  }
  if (Number.isFinite(Number(filters.minIv)) && filters.minIv !== '' && Number(row.iv ?? -1) < Number(filters.minIv)) return false;
  if (Number.isFinite(Number(filters.minCp)) && filters.minCp !== '' && Number(row.cp ?? -1) < Number(filters.minCp)) return false;
  return true;
}
