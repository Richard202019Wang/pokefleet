// Validate a complete account backup before touching any database records.
export function validateInventoryBackup(snapshot) {
  const a = snapshot?.account;
  if (!a || !/^\d+$/.test(String(a.credentialId)) || !Array.isArray(snapshot.pokemon))
    throw new Error('不是完整的 PokeFleet 账号快照');
  const pending=a.capturedAt===0 && a.pokemonComplete===false && a.pokemonIndexed===0 && !snapshot.pokemon.length && typeof a.stockWarning==='string';
  if (!pending && (!(Number(a.capturedAt) > 0) || !Number.isFinite(Number(a.capturedAt))))
    throw new Error('快照缺少有效采集时间');
  if (a.pokemonIndexed != null && Number(a.pokemonIndexed) !== snapshot.pokemon.length)
    throw new Error('快照不完整：精灵数量与索引数量不符');
  const keys = new Set();
  for (const mon of snapshot.pokemon) {
    if (!mon || String(mon.credentialId) !== String(a.credentialId) ||
        typeof mon.key !== 'string' || !mon.key.startsWith(`${a.credentialId}:`) || keys.has(mon.key))
      throw new Error('快照包含重复精灵或不属于该账号的记录');
    keys.add(mon.key);
  }
  if (snapshot.version != null && ![1, 2, 3, 4].includes(snapshot.version)) throw new Error('不支持的快照版本');
  return snapshot;
}
