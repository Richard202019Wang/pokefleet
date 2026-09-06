import assert from 'node:assert/strict';

const autoUrl = process.env.FAKE_INDEXEDDB_AUTO_URL;
if (!autoUrl) throw new Error('FAKE_INDEXEDDB_AUTO_URL is required');
await import(autoUrl);

const {
  replaceAccountSnapshot, getAccountPokemonPage, searchPokemonPage, clearInventoryIndex,
} = await import('../extension/lib/inventory_db.js');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks += 1; };

const pokemon = (credentialId, count, start = 0) => Array.from({ length: count }, (_, index) => ({
  key: `${credentialId}:p${start + index}`,
  credentialId: String(credentialId),
  instanceId: `p${start + index}`,
  speciesId: index % 2 ? 25 : 650,
  name: index % 2 ? 'Pikachu' : 'Chespin',
  nameKey: index % 2 ? 'pikachu' : 'chespin',
  nickname: '', cp: 100 + index, iv: 80, shiny: index % 10 === 0 ? 1 : 0,
  locationCardId: index % 20 === 0 ? '224' : null,
}));

await replaceAccountSnapshot({
  account: { credentialId: '1', label: 'Alpha 1', gameAccount: 'ptc_alpha', playerName: 'Trainer Alpha', capturedAt: 1 },
  pokemon: pokemon('1', 125), items: {},
});
await replaceAccountSnapshot({
  account: { credentialId: '2', label: 'Beta 2', gameAccount: 'ptc_beta', playerName: 'Trainer Beta', capturedAt: 2 },
  pokemon: pokemon('2', 10, 200), items: {},
});

const accountPage2 = await getAccountPokemonPage('1', 2, 60);
eq(accountPage2.total, 125, 'account total');
eq(accountPage2.pages, 3, 'account pages');
eq(accountPage2.page, 2, 'account current page');
eq(accountPage2.pokemon.length, 60, 'account second page size');
eq((await getAccountPokemonPage('1', 3, 60)).pokemon.length, 5, 'account last page remainder');

const alpha = await searchPokemonPage({ query: 'ptc_alpha' }, 1, 60);
eq(alpha.total, 125, 'finder searches game account');
eq(alpha.pages, 3, 'finder account query pages');
eq(alpha.rows.length, 60, 'finder first page size');
eq((await searchPokemonPage({ query: 'ptc_alpha' }, 3, 60)).rows.length, 5, 'finder last page remainder');
eq((await searchPokemonPage({ speciesId: 25 }, 1, 60)).total, 67, 'species index spans accounts');
eq((await searchPokemonPage({ locationCard: true }, 1, 60)).total, 8, 'location card filter');

console.log(`inventory DB pagination: ${checks} assertions passed`);

const excluded = await searchPokemonPage({excludedCredentialIds:['1']},1,60);
eq(excluded.total, 10, 'excluded account removed before pagination total');
eq(excluded.rows.every(row=>row.credentialId==='2'),true,'excluded account has no results');
const allExcluded = await searchPokemonPage({excludedCredentialIds:[1,2]},1,60);
eq(allExcluded.total,0,'multiple numeric account exclusions');
console.log('Account exclusion: 3 assertions passed');

await clearInventoryIndex();
