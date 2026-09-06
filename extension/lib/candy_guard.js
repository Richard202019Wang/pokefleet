// Shared by manual inventory actions and the batch add-on (one service worker).
const busy = new Set();
export const CANDY_INTENT_PREFIX = 'pokefleet_candy_intent_v1:';
export async function withCandyAccount(id, action) {
  const cid = String(id);
  if (!/^\d+$/.test(cid) || !Number.isSafeInteger(Number(cid)) || Number(cid) <= 0) throw new Error('账号 CID 无效');
  if (busy.has(cid)) throw new Error('该账号正在读取或使用 Candy，请等待结果');
  busy.add(cid);
  try { return await action(cid); } finally { busy.delete(cid); }
}
