// UICONS source and keys verified in the user's 2026-09-05 LPM recording.
const CACHE = 'pokefleet_art_catalogs_v4';
const SOURCES = [
  { id: 'wwm', base: 'https://icons.pogomap.fr/wwm-uicons' },
  { id: 'lpm', base: 'https://play.livepokemap.com/assets/UICONS_OS_128' },
];
let pokemonCatalogs = [];
let status = { checkedAt: 0, errors: [] };
let flight, forced;
let allSourcesChecked = false;
export const artworkStatus = () => status;
export function loadLocationCardAssets({ force = false } = {}) {
  if (forced) return forced;
  if (force) {
    // A manual check must reach every source even when a cached lookup is in flight.
    const check = flight ? flight.then(
      result => allSourcesChecked ? result : loadCatalogs(true),
      () => loadCatalogs(true),
    ) : loadCatalogs(true);
    forced = check.finally(() => { forced = null; });
    return forced;
  }
  flight ??= loadCatalogs(false).finally(() => { flight = null; });
  return flight;
}
async function loadCatalogs(force) {
  const saved = (await chrome.storage.local.get(CACHE))[CACHE] ?? {};
  const errors = [];
  let checked = 0;
  const catalogs = await Promise.all(SOURCES.flatMap((source) => ['pokemon', 'background'].map(async (category) => {
    const key = `${source.id}/${category}`;
    let cache = saved[key];
    if (!force && cache?.at > Date.now() - 86400000) return { source, category, ...cache };
    checked++;
    try {
      const res = await fetch(`${source.base}/${category}/index.json`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      if (!Array.isArray(raw) || !raw.length || !raw.every((s) => typeof s === 'string')) throw new Error('无效素材索引');
      const names = raw.filter((s) => category === 'background' ? /^\d+\.png$/.test(s) : /^\d+(?:_[a-z]\d*|_s)*\.png$/.test(s));
      if (!names.length) throw new Error('素材索引没有可识别文件');
      cache = { names, at: Date.now() }; saved[key] = cache;
    } catch (error) {
      errors.push(`${source.id}/${category} ${error.message}`);
      if (!cache && source.id === 'wwm') {
        try { const res = await fetch(new URL(`./catalogs/${category}.json`, import.meta.url).href); cache = { names: await res.json(), at: 0 }; }
        catch { /* no guessed variants */ }
      }
    }
    return { source, category, names: cache?.names ?? [], at: cache?.at ?? 0 };
  })));
  await chrome.storage.local.set({ [CACHE]: saved });
  allSourcesChecked = checked === catalogs.length;
  pokemonCatalogs = catalogs.filter((c) => c.category === 'pokemon').map((c) => ({ ...c, keys: new Set(c.names.map((s) => s.slice(0, -4))) }));
  status = { checkedAt: Date.now(), errors };
  return catalogs.filter((c) => c.category === 'background').flatMap((c) => c.names
    .map((name) => ({ name, id: name.slice(0, -4), source: c.source.id, url: `${c.source.base}/background/${name}` })));
}
const validId = (v) => Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
export function artworkCandidates(row, catalogs = pokemonCatalogs) {
  const species = validId(row?.speciesId);
  if (!species || species >= 10000) return [];
  const alignment = validId(row.alignment) ?? (row.shadow ? 1 : row.purified ? 2 : null);
  const options = [
    ['f', validId(row.form), 16], ['c', validId(row.costume), 64],
    ['g', validId(row.gender), 2], ['a', alignment, 4],
    ['s', row.shiny ? true : null, 32],
  ].filter(([, value]) => value);
  const labels = { f:'形态', c:'装扮', g:'性别', a:({1:'暗影',2:'净化'})[alignment] ?? '阵营', s:'闪光' };
  const candidates = [];
  for (let mask = 0; mask < 2 ** options.length; mask++) {
    let key = String(species), score = 0;
    const kept = new Set();
    options.forEach(([tag, value, weight], bit) => { if (mask & (1 << bit)) { key += tag === 's' ? '_s' : `_${tag}${value}`; score += weight; kept.add(tag); } });
    const missing = options.filter(([tag]) => !kept.has(tag)).map(([tag]) => labels[tag]);
    catalogs.forEach((catalog, sourceIndex) => {
      if (catalog.keys.has(key)) candidates.push({ url: `${catalog.source.base}/pokemon/${key}.png`, score, sourceIndex, missing });
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.sourceIndex - b.sourceIndex);
  candidates.splice(6);
  const base = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';
  const missing = options.filter(([tag]) => tag !== 's').map(([tag]) => labels[tag]);
  candidates.push({ url: `${base}/other/official-artwork/${row.shiny ? 'shiny/' : ''}${species}.png`, missing },
    { url: `${base}/${row.shiny ? 'shiny/' : ''}${species}.png`, missing });
  return [...new Map(candidates.map((c) => [c.url, c])).values()];
}
export function pokemonArtUrls(rowOrSpecies) {
  const row = typeof rowOrSpecies === 'object' && rowOrSpecies ? rowOrSpecies : { speciesId: rowOrSpecies };
  return artworkCandidates(row).map((c) => c.url);
}
export const pokemonArtUrl = (id) => pokemonArtUrls(id)[0] ?? '';
const assetKey = (v) => String(v ?? '').split(/[\\/]/).pop().replace(/\.[a-z0-9]+$/i, '').replace(/^lc_/i, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function locationCardUrls(row, assets) {
  const urls = assets.filter((a) => ['wwm', 'lpm'].includes(a.source) && a.id === String(row.locationCardId)).map((a) => a.url);
  const direct = String(row.locationCardAsset ?? '').trim();
  if (/^https:\/\//i.test(direct)) urls.unshift(direct);
  const keys = [assetKey(direct), assetKey(row.locationCardName)].filter((k) => k && !/^\d+$/.test(k));
  urls.push(...assets.filter((a) => keys.includes(assetKey(a.name))).map((a) => a.url));
  return [...new Set(urls)];
}
export const resolveLocationCard = (row, assets) => locationCardUrls(row, assets)[0] ?? null;
