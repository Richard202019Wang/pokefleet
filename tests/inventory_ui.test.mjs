import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pokemonArtUrls, artworkCandidates, resolveLocationCard } from '../extension/inventory/assets.js';

let checks = 0;
const yes = (value, label) => { assert.ok(value, label); checks += 1; };
const eq = (value, expected, label) => { assert.deepEqual(value, expected, label); checks += 1; };

const catalog = {source:{base:'https://icons.pogomap.fr/wwm-uicons'},keys:new Set(['25_c1_s','25_s','25'])};
const candidates = artworkCandidates({ speciesId: 25, costume: 1, shiny: 1 }, [catalog]);
yes(candidates[0].url.endsWith('/25_c1_s.png'), 'exact shiny costume art first');
yes(candidates.some((c) => c.url.endsWith('/25.png') && c.missing.includes('闪光')), 'fallback labels mismatched variant');
yes(candidates.some((c) => c.url.includes('PokeAPI/sprites') && c.url.endsWith('/25.png')), 'PokeAPI fallback');
eq(pokemonArtUrls({ speciesId: null }), [], 'missing species has no fake image');

const assets = [
  { name: 'lc_GoFest2026_chicago.png', url: 'chicago.png' },
  { name: 'lc_OsakaEvent2025_01.png', url: 'osaka.png' },
];
eq(resolveLocationCard({ locationCardId: 2026 }, assets), null, 'numeric LPM id never guesses a card');
eq(resolveLocationCard({ locationCardAsset: 'lc_OsakaEvent2025_01' }, assets), 'osaka.png', 'exact asset key resolves');
eq(resolveLocationCard({ locationCardName: 'Go Fest 2026 Chicago' }, assets), 'chicago.png', 'meaningful card name resolves');

const html = fs.readFileSync(new URL('../extension/inventory/dashboard.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../extension/inventory/dashboard.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../extension/inventory/dashboard.css', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));

const ids = [...js.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]);
for (const id of new Set(ids)) yes(html.includes(`id="${id}"`), `dashboard id exists: ${id}`);
yes(!html.includes('persist-request'), 'misleading persist control removed');
yes(!js.includes('requestPersistentStorage'), 'persist request code removed');
yes(js.includes('searchPokemonPage') && html.includes('finder-next'), 'finder pagination wired');
yes(js.includes('getAccountPokemonPage') && css.includes('.dialog-pager'), 'account pagination wired');
yes(css.includes('.app-dialog { position:fixed'), 'dialog is viewport fixed');
yes(css.includes('--chip-text:#253653'), 'light chip text uses explicit dark color');
yes(manifest.permissions.includes('unlimitedStorage'), 'extension has unlimitedStorage');
yes(/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(manifest.version), 'valid extension version');
yes(!js.includes('import('), 'dashboard has no runtime dynamic import');

console.log(`inventory UI/assets: ${checks} assertions passed`);
