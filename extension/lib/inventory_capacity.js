const count = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
export function capacityHealth(account, now = Date.now()) {
  const ratio = (used, max, reliable = true) => reliable && count(used) && count(max) && Number(max) > 0 ? Number(used) / Number(max) * 100 : null;
  const pokemonPercent = ratio(account.pokemonCount, account.maxPokemonStorage);
  const itemPercent = ratio(account.itemCount, account.maxItemStorage, account.itemCountReliable === true);
  return { pokemonPercent, itemPercent, pokemonFull: pokemonPercent !== null && pokemonPercent >= 100,
    itemFull: itemPercent !== null && itemPercent >= 100,
    stale: !count(account.capturedAt) || now - Number(account.capturedAt) > 24 * 60 * 60 * 1000 };
}
export function capacityCandidates(accounts, { full = true, thresholdEnabled = true, threshold = 95 } = {}) {
  if (!Number.isFinite(Number(threshold)) || Number(threshold) < 1 || Number(threshold) > 100) throw new Error('容量比例必须为 1–100%');
  return accounts.map(account => ({ ...account, capacity: capacityHealth(account) }))
    .filter(row => full && row.capacity.itemFull || thresholdEnabled && row.capacity.itemPercent !== null && row.capacity.itemPercent >= Number(threshold))
    .sort((a,b) => b.capacity.itemPercent - a.capacity.itemPercent || String(a.label).localeCompare(String(b.label)));
}
