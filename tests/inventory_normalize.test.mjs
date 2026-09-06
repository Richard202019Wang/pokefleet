import assert from 'node:assert/strict';
import {
  normalizeInventorySnapshot, matchesPokemon, accountStorageState, effectiveAccountHealth,
} from '../PokeFleet/lib/inventory_normalize.js';

let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks += 1; };
const yes = (actual, label) => { assert.ok(actual, label); checks += 1; };

const snapshot = normalizeInventorySnapshot({
  credential: { id: 409, label: 'LPM-409', auth_username: 'ptc_user_409' },
  player: { data: {
    name: 'Mewtwoyuka758', team: 2, level: 41,
    maxPokemonStorage: 500, pokemon_count: 443,
    maxItemStorage: 3500, total_items: 3477,
    banned: false, warn: true, was_suspended: false,
  } },
  pokemon: { data: { pokemon: [
    { id: 'p1', pokemon_id: 650, pokemon_name: 'Chespin', cp: 777,
      individual_attack: 15, individual_defense: 14, individual_stamina: 13,
      shiny: true, costume_id: 4, is_xxl: true,
      location_card: { id: 81, name: 'Osaka 2026', asset_name: 'lc_OsakaEvent2025_01' } },
    { id: 'p2', pokemonId: 150, name: 'Mewtwo', cp: 4200, iv: 100,
      isDynamax: true, locationCardId: '99' },
  ] } },
  inventory: { inventory: { items: {
    candy: { item_id: 1301, count: 42 },
    xl: { itemId: 1302, quantity: 7 },
    ball: { id: 1, amount: 100 },
  } } },
  capturedAt: 123456789,
});

eq(snapshot.account.credentialId, '409', 'credential id');
eq(snapshot.account.label, 'LPM-409', 'label');
eq(snapshot.account.gameAccount, 'ptc_user_409', 'game account');
eq(snapshot.account.playerName, 'Mewtwoyuka758', 'player name');
eq(snapshot.account.team, 2, 'team');
eq(snapshot.account.level, 41, 'level');
eq(snapshot.account.pokemonCount, 443, 'pokemon count');
eq(snapshot.account.maxPokemonStorage, 500, 'pokemon capacity');
eq(snapshot.account.itemCount, 3477, 'item count');
eq(snapshot.account.itemCountReliable, true, 'explicit item count is reliable');
eq(snapshot.account.maxItemStorage, 3500, 'item capacity');
eq(snapshot.account.rareCandy, 42, 'rare candy');
eq(snapshot.account.rareCandyXl, 7, 'rare candy xl');
eq(snapshot.account.health, 'warned', 'health priority');
eq(snapshot.account.pokemonIndexed, 2, 'indexed count');
eq(snapshot.pokemon[0].speciesId, 650, 'species snake case');
eq(snapshot.pokemon[0].iv, 42 / 45 * 100, 'computed iv retains precision for filtering');
eq(snapshot.pokemon[0].shiny, 1, 'shiny');
eq(snapshot.pokemon[0].xxl, 1, 'xxl');
eq(snapshot.pokemon[0].costume, '4', 'costume');
eq(snapshot.pokemon[0].locationCardId, '81', 'nested card id');
eq(snapshot.pokemon[0].locationCardName, 'Osaka 2026', 'nested card name');
eq(snapshot.pokemon[0].locationCardAsset, 'lc_OsakaEvent2025_01', 'nested card asset');
eq(snapshot.pokemon[1].speciesId, 150, 'species camel case');
eq(snapshot.pokemon[1].dynamax, 1, 'dynamax');
eq(snapshot.pokemon[1].locationCardId, '99', 'flat card id');
yes(matchesPokemon(snapshot.pokemon[0], { query: 'ches', shiny: true, minIv: 90 }), 'compound filter match');
eq(matchesPokemon(snapshot.pokemon[0], { minCp: 1000 }), false, 'cp filter');
yes(matchesPokemon(snapshot.pokemon[1], { query: '99', locationCard: true }), 'location card search');
eq(Object.hasOwn(snapshot.pokemon[0], 'raw'), false, 'raw payload is not retained');
eq(accountStorageState({ pokemonCount: 300, maxPokemonStorage: 300 }), 'full', 'full storage state');
eq(accountStorageState({ itemCount: 12238, maxItemStorage: 10700, itemCountReliable: true }), 'overflow', 'reliable overflow storage state');
eq(accountStorageState({ itemCount: 12238, maxItemStorage: 500 }), 'healthy', 'unmarked legacy item total is ignored');
const missingItemTotal = normalizeInventorySnapshot({ credential: { id: 410 }, player: { maxItemStorage: 500 },
  pokemon: { data: [] }, inventory: { data: { items: [{ item_id: 1, count: 12000 }, { item_id: 1301, count: 4 }] } } });
eq(missingItemTotal.account.itemCount, null, 'does not sum mixed Inventory resources into bag usage');
eq(missingItemTotal.account.itemCountReliable, false, 'missing explicit bag count is marked unknown');
eq(missingItemTotal.account.rareCandy, 4, 'Candy balance remains available when bag total is unknown');
eq(effectiveAccountHealth({ health: 'healthy', pokemonCount: 96, maxPokemonStorage: 100 }), 'near-full', 'capacity affects health');
eq(effectiveAccountHealth({ warned: 1, itemCount: 200, maxItemStorage: 100, itemCountReliable: true }), 'warned', 'warning outranks capacity');

console.log(`inventory normalizer: ${checks} assertions passed`);
