import { ONLINE_STATUSES } from './api.js';
import { inventoryItemCounts } from './inventory_normalize.js';
import { getStoredPokemon, updateAccountItems } from './inventory_db.js';
import { withCandyAccount, CANDY_INTENT_PREFIX } from './candy_guard.js';

const PREFIX = CANDY_INTENT_PREFIX;
const EXPIRES_MS = 5 * 60_000;

export function createInventoryActions({ api, storage, getPokemon = getStoredPokemon,
  saveItems = updateAccountItems, onSuccess = async () => {} }) {
  const exclusive = withCandyAccount;
  async function online(cid) {
    const status = await api.sessionStatus();
    if (!(status?.sessions ?? []).some((s) => String(s.credential_id) === cid && ONLINE_STATUSES.has(String(s.status).toLowerCase())))
      throw new Error('该账号当前未在线；仓库快照可以离线查看，使用 Candy 需先正常上号');
  }
  async function inventory(cid, itemId) {
    const inventory = await api.syncInventory(Number(cid));
    const items = inventoryItemCounts(inventory);
    const player = api.getPlayer ? await api.getPlayer(Number(cid)) : {};
    await saveItems(cid, items, Date.now(), { inventory, player });
    return Number(items[String(itemId)] ?? 0);
  }
  return {
    acknowledge: ({ credentialId, token }) => exclusive(credentialId, async cid => {
      const key = PREFIX + cid;
      const intent = (await storage.get(key))[key];
      if (!intent || intent.token !== token || intent.state !== 'ready' || !intent.needsReview)
        throw new Error('请先读取最新余额，再确认已人工核对');
      if (Date.now() - intent.createdAt > EXPIRES_MS) throw new Error('余额确认已过期，请重新读取');
      await storage.set({ [key]: { ...intent, state: 'reviewed', needsReview: false, reviewedAt: Date.now() } });
      return { state: 'reviewed', message: '已确认人工核对，未消耗 Candy。之后的新轮换允许自动使用；本次已跳过的账号不会补扣。' };
    }),
    prepare: ({ credentialId, pokemonKey, itemId = 1301 }) => exclusive(credentialId, async (cid) => {
      if (![1301, 1302].includes(itemId)) throw new Error('请选择普通或 XL Rare Candy');
      const row = await getPokemon(pokemonKey);
      if (!row || String(row.credentialId) !== cid) throw new Error('该精灵不在这个账号的最新仓库中，请重新查找');
      if (!Number.isInteger(row.speciesId) || row.speciesId <= 0 || row.speciesId > 9999) throw new Error('精灵图鉴编号不完整，无法兑换糖果');
      await online(cid);
      const available = await inventory(cid, itemId);
      const key = PREFIX + cid;
      const previous = (await storage.get(key))[key];
      const needsReview = !!previous && (previous.needsReview || ['submitting', 'unknown'].includes(previous.state));
      const reviewContext = needsReview ? (previous.reviewContext ?? { itemId: previous.itemId, before: previous.before, count: previous.count }) : null;
      if (reviewContext && itemId !== reviewContext.itemId) throw new Error(`上次结果未知的是${reviewContext.itemId === 1302 ? 'XL' : '普通'} Rare Candy，请先切到该类型读取余额并核对`);
      const warning = needsReview
        ? `上一次请求结果不确定（提交前余额 ${reviewContext?.before ?? '?'}，拟使用 ${reviewContext?.count ?? '?'}）；本次已重新读取余额。请人工核对，可用下方按钮解除自动用糖锁。` : '';
      const intent = { token: crypto.randomUUID(), credentialId: cid, pokemonKey: row.key,
        speciesId: row.speciesId, name: row.name, itemId, available, createdAt: Date.now(), state: 'ready', needsReview, reviewContext };
      await storage.set({ [key]: intent });
      return { ...intent, warning };
    }),
    use: ({ credentialId, token, count }) => exclusive(credentialId, async (cid) => {
      const key = PREFIX + cid;
      const intent = (await storage.get(key))[key];
      if (!intent || intent.token !== token) throw new Error('请先读取当前 Candy 余额，再确认使用');
      if (intent.state !== 'ready') return intent.result ?? { state: 'unknown', message: '此确认请求已提交，结果尚不确定；请读取余额核对，不会重复扣糖。' };
      if (Date.now() - intent.createdAt > EXPIRES_MS) throw new Error('余额确认已过期，请重新读取');
      const amount = Number(count);
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > intent.available) throw new Error('数量必须是正整数，且不能超过当前可用 Candy');
      await online(cid);
      const before = await inventory(cid, intent.itemId);
      if (amount > before) throw new Error(`余额已变化，当前只有 ${before} 个 Rare Candy，请重新读取`);
      // Persist before sending. A double click, lost response or worker restart must
      // never replay an uncertain resource-consuming request with this token.
      await storage.set({ [key]: { ...intent, state: 'submitting', needsReview: false, count: amount, before } });
      let result;
      try {
        const response = await api.useRareCandy(Number(cid), intent.speciesId, amount, intent.itemId);
        if (response?.status === 'SUCCESS' || response?.success === true && !response?.status) {
          result = { state: 'success', message: `已使用 ${amount} 个 ${intent.itemId === 1302 ? 'XL Rare Candy' : '普通 Rare Candy'}，为 ${intent.name || '#' + intent.speciesId} 兑换同种类${intent.itemId === 1302 ? ' XL ' : ''}糖果。` };
        } else if (response?.status && response.status !== 'SUCCESS') {
          result = { state: 'rejected', message: `服务端未完成兑换：${response.status}` };
        } else result = { state: 'unknown', message: '未收到明确成功结果，请核对余额；不会自动重复使用。' };
      } catch (error) {
        const rejected = Number(error?.status) >= 400 && Number(error?.status) < 500 && Number(error?.status) !== 408;
        const raid = /raid.*progress/i.test(error?.message ?? '');
        result = { state: rejected ? 'rejected' : 'unknown', message: raid
          ? '该账号正在打团，LPM 暂不允许使用 Candy。请在团战结束后重新读取余额并确认。'
          : rejected ? `服务端拒绝使用：${error?.message ?? error}`
            : `请求结果不确定：${error?.message ?? error}。请核对余额；不会自动重试扣糖。` };
      }
      try { result.available = await inventory(cid, intent.itemId); }
      catch { result.refreshPending = true; result.message += ' 当前余额读取失败，稍后点击读取余额。'; }
      await storage.set({ [key]: { ...intent, state: result.state, needsReview: result.state === 'unknown', count: amount, before, result } });
      if (result.state === 'success') await onSuccess(Number(cid)).catch(() => {});
      return result;
    }),
  };
}
