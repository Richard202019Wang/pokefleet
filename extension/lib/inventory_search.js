// National Dex species classification (all forms inherit the species category).
// https://bulbapedia.bulbagarden.net/wiki/Legendary_Pok%C3%A9mon
const legendary = new Set([144,145,146,150,243,244,245,249,250,377,378,379,380,381,382,383,384,480,481,482,483,484,485,486,487,488,638,639,640,641,642,643,644,645,646,716,717,718,772,773,785,786,787,788,789,790,791,792,800,888,889,890,891,892,894,895,896,897,898,905,1001,1002,1003,1004,1007,1008,1014,1015,1016,1017,1024]);
export const isLegendary = row => legendary.has(Number(row.speciesId));
const ultraBeasts = new Set([793,794,795,796,797,798,799,803,804,805,806]);
export function matchesRarityPool(pool, row) {
  if (pool === 'legendary') return isLegendary(row);
  const beast = ultraBeasts.has(Number(row.speciesId));
  if (pool === 'ultra') return beast;
  return pool !== 'legendaryOrUltra' || beast || isLegendary(row);
}
export function parseDexList(value) {
  const tokens = String(value ?? '').trim().split(/[\s,，;；]+/).filter(Boolean);
  if (tokens.some(token => !/^#?[1-9]\d*$/.test(token) || !Number.isSafeInteger(Number(token.replace(/^#/, '')))))
    throw new Error('编号请用正整数，并用逗号、空格或换行分隔，例如 150,384,487。');
  return [...new Set(tokens.map(token => Number(token.replace(/^#/, ''))))];
}
export function parseFinderQuery(value) {
  const query = String(value ?? '').trim();
  // Preserve legacy plain single-number account/name search.
  if (/^#\d+$/.test(query) || /^[#\d\s,，;；]+$/.test(query) && /[\s,，;；]/.test(query))
    return {query:'', speciesIds:parseDexList(query)};
  return {query};
}
