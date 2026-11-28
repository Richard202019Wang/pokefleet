// Counts live on the account row so paging does not reopen every Pokémon box.
export function trainingSpeciesCounts(pokemon) {
  const counts = {};
  for (const mon of pokemon) {
    if (mon.dynamax || mon.gigantamax) counts[mon.speciesId] = (counts[mon.speciesId] || 0) + 1;
  }
  return counts;
}

export function trainingPage(accounts, countsFor, accountMatches, speciesMatches, requested, size = 60) {
  const matches = [], speciesCache = new Map();
  let total = 0;
  for (const account of accounts) {
    const counts = countsFor(account);
    if (!counts) continue;
    const all = accountMatches(account);
    let count = 0;
    for (const [id, quantity] of Object.entries(counts)) {
      if (!all && !speciesCache.has(id)) speciesCache.set(id, speciesMatches(Number(id)));
      if (all || speciesCache.get(id)) count += quantity;
    }
    if (count) matches.push({ account, all, start:total, count });
    total += count;
  }
  const pages = Math.max(1, Math.ceil(total / size)), page = Math.min(Math.max(1, requested), pages);
  const start = (page - 1) * size, end = start + size;
  return { total, pages, page, groups: matches.filter(g => g.start < end && g.start + g.count > start)
    .map(g => ({ account:g.account, all:g.all, from:Math.max(0, start-g.start), to:Math.min(g.count, end-g.start) })) };
}
