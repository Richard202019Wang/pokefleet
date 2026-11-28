// The first six fields are the original scoring tuple. Only positive background
// tuples carry a seventh field with [game ID or null, specimen count] pairs.
export function needsBackgroundIndex(traits) {
  return traits?.some(trait => trait[3] && !Array.isArray(trait[6])) ?? false;
}

export function addBackgroundCounts(counts, trait) {
  const add = (key, quantity) => counts.set(key, (counts.get(key) ?? 0) + quantity);
  if (!trait[3]) return add('none', trait[5]);
  if (!Array.isArray(trait[6])) return add('legacy', trait[5]);
  for (const [id, quantity] of trait[6]) add(id === null ? 'unknown' : 'id:' + id, quantity);
}

// Preserve the ranking's order, scoring evidence and counts. A different box
// from the same CID must never supply background IDs for this report.
export function enrichBackgroundTraits(original, indexed) {
  if (!Array.isArray(original) || !Array.isArray(indexed) || original.length !== indexed.length) return null;
  const key = trait => trait.slice(0, 5).join('|');
  const source = new Map(indexed.map(trait => [key(trait), trait]));
  const merged = [];
  for (const trait of original) {
    const id = key(trait), entry = source.get(id);
    if (!entry || entry[5] !== trait[5]) return null;
    source.delete(id);
    if (trait[3] && !Array.isArray(trait[6])) {
      if (!Array.isArray(entry[6])) return null;
      merged.push([...trait.slice(0, 6), entry[6]]);
    } else merged.push(trait);
  }
  return merged;
}
