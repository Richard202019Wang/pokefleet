import { capacityCandidates } from './inventory_capacity.js';
import { normalizeCandyConfig, validateCandyConfig, BATCH_CANDY_KEY } from './fleet_candy.js';
const PREVIEW_KEY = 'pokefleet_capacity_candy_preview_v1';
const CONFIG_KEY = 'pokefleet_capacity_candy_config_v1';
export function createCapacityCandy({ storage, getAccounts, api, keep, fleet, lock, restoreToken }) {
  let starting = false;
  return {
    async defaults() {
      const stored = (await storage.get(CONFIG_KEY))[CONFIG_KEY];
      const prior = await fleet.getRawFleet();
      return { config: normalizeCandyConfig(stored ?? prior?.cfg?.candy ?? {}), source: stored ? '上次容量整理规则' : prior?.cfg?.candy ? '最近轮换的 Candy 规则' : '请先设置喂糖果规则' };
    },
    async preview({ ids, filters, config }) {
      if (filters?.kind && filters.kind !== 'item') throw new Error('喂糖果只适用于道具容量整理');
      if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => !Number.isSafeInteger(Number(id)) || Number(id) < 1)) throw new Error('请选择有效的候选账号');
      const candidates = capacityCandidates(await getAccounts(), filters);
      const selected = [...new Set(ids.map(String))].map(id => candidates.find(a => String(a.credentialId) === id));
      if (selected.some(row => !row)) throw new Error('候选容量或名单已变化，请刷新后重新选择');
      if (selected.some(row => row.banned || row.suspended)) throw new Error('名单包含已封禁或暂停的账号，请取消勾选');
      const candy = normalizeCandyConfig({ ...config, enabled: true, preview: false,
        bagThreshold: filters?.thresholdEnabled ? Number(filters.threshold) : 100 });
      validateCandyConfig(candy);
      const preview = { token: crypto.randomUUID(), createdAt: Date.now(), consumed: false, ids: selected.map(a => Number(a.credentialId)),
        accounts: selected.map(a => ({ id: Number(a.credentialId), label:a.label, usage:a.capacity.itemPercent, capturedAt:a.capturedAt, rareCandy:a.rareCandy, rareCandyXl:a.rareCandyXl })), config:candy };
      await storage.set({ [PREVIEW_KEY]: preview, [CONFIG_KEY]: candy });
      return preview;
    },
    async start({ token }) {
      if (starting) throw new Error('正在启动容量整理，请等待');
      starting = true;
      try {
        const p = (await storage.get(PREVIEW_KEY))[PREVIEW_KEY];
        if (!p || p.token !== token || p.consumed || Date.now() - p.createdAt > 300000) throw new Error('名单确认已失效，请重新预览');
        const busy = await lock.currentOperation();
        if (busy) throw new Error(`当前正在执行「${busy.label || '轮换'}」，请结束后再启动容量整理`);
        await restoreToken();
        const credentials = await api.listCredentials();
        const valid = new Set(credentials.map(c => Number(c.id)));
        await keep.refreshFromCredentials(credentials);
        const protectedIds = await keep.protectedIds();
        if (p.ids.some(id => !valid.has(id) || protectedIds.has(id))) throw new Error('所选名单包含已删除或保留账号，请重新选择');
        const status = await api.sessionStatus();
        if (!Array.isArray(status?.sessions) || status.sessions.some(row => !Number.isFinite(Number(row.credential_id)) || typeof row.status !== 'string')) throw new Error('在线状态不完整，请刷新后重试');
        const selected = new Set(p.ids);
        if ((status?.sessions ?? []).some(row => !['offline','disconnected'].includes(String(row.status).toLowerCase())
          && !protectedIds.has(Number(row.credential_id)) && !selected.has(Number(row.credential_id)))) throw new Error('还有名单外的账号在线；请先结束它们的任务并下号，容量整理不会替你中断它们');
        const tasks = await api.listTasks();
        if (!Array.isArray(tasks) || tasks.some(t => selected.has(Number(t.credential_id)) && !['completed','stopped','failed','error','cancelled','canceled'].includes(String(t.status).toLowerCase()))) throw new Error('所选账号还有运行中的任务，请结束后重试');
        await storage.set({ [PREVIEW_KEY]: { ...p, consumed:true } });
        return fleet.startFleet({ capacityCandy:true, poolIds:p.ids, batchSize:1, autoBatchSize:false,
          loops:1, taskTypes:[], tether:false, onboardEnabled:false, specialResearchEnabled:false, coordEnabled:false,
          onBatchFailure:'skip', batchAttempts:1, candy:p.config, battleFinish:{mode:'timer'}, soakMs:60000 });
      } finally { starting=false; }
    },
    async status() {
      const current = await fleet.getRawFleet();
      if (!current?.cfg.capacityCandy) return { active:false, results:[] };
      const journal = (await storage.get(BATCH_CANDY_KEY))[BATCH_CANDY_KEY];
      const results = journal?.runId === current.id ? Object.entries(journal.entries ?? {}).map(([key,value]) => ({ id:Number(key.split(':').at(-1)), ...value })) : [];
      return { active:!['done','error'].includes(current.state) && !(current.state==='stopped' && current.teardownDone===true), state:current.state, message:current.message,
        total:current.cfg.poolIds.length, results };
    },
  };
}
