// Identity is per recipient in one-sender mode, per friendship in multi-sender
// mode. The immutable preview token scopes either key to one set of accounts.
export function giftRowKey(row, mainBatch) {
  if (!Number.isSafeInteger(row.mainId) || row.mainId < 1) return null;
  if (!mainBatch) return String(row.mainId);
  if (typeof row.playerId !== 'string' || !row.playerId) return null;
  return JSON.stringify([row.mainId, row.playerId]);
}

export function giftScopeIndexes(job, keys) {
  if (keys === undefined) return null; // Original whole-batch command
  const main = job.scope === 'all-pending-friends';
  if ((!main && !job.interactionFirst) || !Array.isArray(keys) || !keys.length || keys.length > job.rows.length)
    throw Error('请选择本批需要处理的账号');
  const selected = new Set(keys);
  if (selected.has(null) || selected.size !== keys.length) throw Error('所选账号无效或重复');
  const indexes = new Set(), seen = new Set();
  for (const [index, row] of job.rows.entries()) {
    const key = giftRowKey(row, main);
    if (!selected.has(key)) continue;
    if (seen.has(key)) throw Error('账号或好友关系重复，请重新预览');
    seen.add(key); indexes.add(index);
  }
  if (seen.size !== selected.size) throw Error('选择包含本批以外的账号，请刷新后重选');
  return indexes;
}
