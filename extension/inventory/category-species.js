const modes = new Set(['include', 'omit', 'strict']);
export const speciesModes = {
  include: '只选这些精灵',
  omit: '忽略这些精灵',
  strict: '排除持有这些精灵的账号'
};

// Saved rules store plain IDs so they survive preset export and reloading.
export function readSpeciesRule(rule) {
  if (rule == null) return null;
  if (!modes.has(rule.mode) || !Array.isArray(rule.ids) ||
      !rule.ids.length || rule.ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw Error('类别物种规则无效，请清除此类别的物种限制后重选');
  }
  if(rule.variants!==undefined && (rule.mode!=='include'||!Array.isArray(rule.variants)||!rule.variants.length||
    rule.variants.some(key=>typeof key!=='string'||!/^\d+\/id:\d+$/.test(key)||!rule.ids.includes(Number(key.split('/')[0]))))) throw Error('本类背景编号规则无效');
  return { mode: rule.mode, ids: new Set(rule.ids), ...(rule.variants?{variants:new Set(rule.variants)}:{}) };
}

// The caller supplies only evidence for this category (form, rarity, shiny,
// background etc.). An ordinary Articuno never vetoes a Galarian-bird match.
export function matchCategorySpecies(evidence, filter, complete, minimum) {
  if (filter?.mode === 'strict' && filter.ids.size) {
    for (const dex of evidence.keys()) {
      if (filter.ids.has(dex)) return { state: 'excluded' };
    }
    if (!complete) return { state: 'unknown' };
  }
  const entries = filter && filter.mode !== 'strict' ? new Map() : evidence;
  let count = 0;
  for (const [dex, qty] of evidence) {
    if (entries !== evidence) {
      if ((filter.mode === 'include') !== filter.ids.has(dex)) continue;
      entries.set(dex, qty);
    }
    count += qty;
  }
  return count >= minimum ? { state: 'match', entries, count } : { state: 'miss' };
}

function rowEvidence(row, index) {
  return row.categoryEvidence?.[index] ?? row.categorySpecies?.[index] ?? new Map();
}

export function observedSpecies(rows, index) {
  const species = new Map();
  for (const row of rows) {
    if (!row) continue;
    for (const [dex, qty] of rowEvidence(row, index)) {
      const item = species.get(dex) ?? { dex, accounts: 0, quantity: 0 };
      item.accounts++; item.quantity += qty; species.set(dex, item);
    }
  }
  return species;
}

export function categorySelection(rows, index, filter, minimum = 1) {
  const owners = [], unknown = [];
  let quantity = 0;
  for (const row of rows) {
    if (!row) continue;
    const hit = matchCategorySpecies(rowEvidence(row,index), filter, row.complete === true, minimum);
    if (hit.state === 'unknown') unknown.push({ id: row.id });
    if (hit.state !== 'match') continue;
    owners.push({ id: row.id, count: hit.count });
    quantity += hit.count;
  }
  return { owners, unknown, quantity };
}
