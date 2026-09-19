const count = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
export const CAPACITY_SETTINGS_KEY = 'pokefleet_capacity_settings_v1';
export function capacityThreshold(value = 95) {
  if (!count(value) || Number(value) < 1 || Number(value) > 100) throw new Error('容量比例必须为 1–100%');
  return Number(value);
}
export function capacitySettings(value = {}) {
  return { pokemon: capacityThreshold(value.pokemon ?? 95), item: capacityThreshold(value.item ?? 95) };
}
export function capacityHealth(account, now = Date.now()) {
  const ratio = (used, max, reliable = true) => reliable && count(used) && count(max) && Number(max) > 0 ? Number(used) / Number(max) * 100 : null;
  const pokemonPercent = ratio(account.pokemonCount, account.maxPokemonStorage);
  const itemPercent = ratio(account.itemCount, account.maxItemStorage, account.itemCountReliable === true);
  return { pokemonPercent, itemPercent, pokemonFull: pokemonPercent !== null && pokemonPercent >= 100,
    itemFull: itemPercent !== null && itemPercent >= 100,
    itemStale: !count(account.capacityUpdatedAt ?? account.capturedAt) || now - Number(account.capacityUpdatedAt ?? account.capturedAt) > 24 * 60 * 60 * 1000,
    stale: !count(account.capturedAt) || now - Number(account.capturedAt) > 24 * 60 * 60 * 1000 };
}
export function capacityCandidates(accounts, { kind = 'item', full = true, thresholdEnabled = true, threshold = 95 } = {}) {
  if (!['pokemon', 'item'].includes(kind)) throw new Error('请选择精灵或道具容量');
  threshold = capacityThreshold(threshold);
  const percent = kind + 'Percent', limit = kind + 'Full';
  return accounts.map(account => ({ ...account, capacity: capacityHealth(account) }))
    .filter(row => full && row.capacity[limit] || thresholdEnabled && row.capacity[percent] !== null && row.capacity[percent] >= threshold)
    .sort((a,b) => b.capacity[percent] - a.capacity[percent] || String(a.label).localeCompare(String(b.label)));
}
