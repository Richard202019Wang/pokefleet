import { capacityCandidates } from './inventory_capacity.js';
import { normalizeInventorySnapshot } from './inventory_normalize.js';
import { replaceAccountSnapshot } from './inventory_db.js';

const PREVIEW_KEY = 'pokefleet_capacity_cleanup_preview_v1';
export const CLEANUP_SETTINGS_KEY = 'pokefleet_capacity_cleanup_settings_v1';
export const cleanupTask = kind => ({ pokemon: 'box_cleanup', item: 'item_cleanup' }[kind]);

// Always re-read the actual account before allowing a cleanup task to be sent.
export async function readCleanupCapacity(api, credential, filters, save = replaceAccountSnapshot) {
  const player = await api.getPlayer(credential.id);
  const pokemon = await api.syncPokemon(credential.id);
  const inventory = await api.syncInventory(credential.id);
  const snapshot = normalizeInventorySnapshot({ credential, player, pokemon, inventory });
  await save(snapshot);
  const row = snapshot.account;
  const matches = capacityCandidates([row], filters).length > 0;
  const blocked = row.banned || row.suspended || ['banned', 'suspended'].includes(row.health);
  return { allowed: matches && !blocked, reason: blocked ? '账号已封禁或暂停' : matches ? '实时容量达到阈值' : '实时容量未达到阈值或容量未知，跳过清理' };
}

export function createCapacityCleanup({ storage, getAccounts, api, keep, fleet, lock, restoreToken, presets }) {
  let starting = false;
  return {
    async defaults() { return (await storage.get(CLEANUP_SETTINGS_KEY))[CLEANUP_SETTINGS_KEY] ?? {}; },
    async preview({ ids, filters, presetId, presetPageId = '', timeoutMinutes = 10 }) {
      const taskType = cleanupTask(filters?.kind);
      if (!taskType) throw new Error('请选择精灵清理或道具清理');
      if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => !Number.isSafeInteger(Number(id)) || Number(id) < 1)) throw new Error('请选择有效的候选账号');
      const candidates = capacityCandidates(await getAccounts(), filters);
      const selected = [...new Set(ids.map(String))].map(id => candidates.find(a => String(a.credentialId) === id));
      if (selected.some(a => !a || a.banned || a.suspended || ['banned', 'suspended'].includes(a.health))) throw new Error('候选名单已变化或包含封禁／暂停账号，请重新选择');
      const page = presetPageId ? await presets.readPresetPage(presetPageId) : null;
      if (presetPageId && !page) throw new Error('保存的预设配置页不存在，请重新选择');
      const map = page ? page.presets : await presets.listPresetsMap();
      const preset = map?.[presetId];
      if (!preset || preset.taskType !== taskType || !preset.config || typeof preset.config !== 'object' || Array.isArray(preset.config)) throw new Error('请选择对应清理任务的有效预设，不会使用服务端默认配置');
      const minutes = Number(timeoutMinutes);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) throw new Error('每号清理上限必须为 1–120 分钟');
      const p = { token: crypto.randomUUID(), createdAt: Date.now(), consumed: false,
        ids: selected.map(a => Number(a.credentialId)), filters: structuredClone(filters), taskType,
        presetName: preset.name, config: structuredClone(preset.config), timeoutMinutes: minutes,
        accounts: selected.map(a => ({ id: Number(a.credentialId), label: a.label, usage: a.capacity[filters.kind + 'Percent'] })) };
      const prior = await this.defaults();
      await storage.set({ [PREVIEW_KEY]: p, [CLEANUP_SETTINGS_KEY]: { ...prior, [filters.kind]: { presetId, presetPageId, timeoutMinutes: minutes } } });
      return p;
    },
    async start({ token }) {
      if (starting) throw new Error('正在启动清理，请等待');
      starting = true;
      try {
        const p = (await storage.get(PREVIEW_KEY))[PREVIEW_KEY];
        if (!p || p.token !== token || p.consumed || Date.now() - p.createdAt > 300000) throw new Error('确认已失效，请重新预览');
        const busy = await lock.currentOperation();
        if (busy) throw new Error(`当前正在执行「${busy.label || '轮换'}」，请结束后再单独清理`);
        await restoreToken();
        const credentials = await api.listCredentials();
        await keep.refreshFromCredentials(credentials);
        const protectedIds = await keep.protectedIds(), valid = new Set(credentials.map(c => Number(c.id)));
        if (p.ids.some(id => !valid.has(id) || protectedIds.has(id))) throw new Error('所选名单包含已删除或保留账号，请重新选择');
        const status = await api.sessionStatus(), selected = new Set(p.ids);
        if (!Array.isArray(status?.sessions) || status.sessions.some(s => !Number.isSafeInteger(Number(s.credential_id)) || typeof s.status !== 'string')) throw new Error('在线状态不完整，请刷新后重试');
        if (status.sessions.some(s => !['offline', 'disconnected'].includes(s.status.toLowerCase()) && !protectedIds.has(Number(s.credential_id)) && !selected.has(Number(s.credential_id)))) throw new Error('还有名单外账号在线，请先结束它们的任务并下号');
        const tasks = await api.listTasks();
        if (!Array.isArray(tasks) || tasks.some(t => selected.has(Number(t.credential_id)) && !['completed','stopped','failed','error','cancelled','canceled'].includes(String(t.status).toLowerCase()))) throw new Error('所选账号还有运行中的任务，请结束后重试');
        await storage.set({ [PREVIEW_KEY]: { ...p, consumed: true } });
        return fleet.startFleet({ capacityCleanup: { filters: p.filters, presetName: p.presetName },
          poolIds: p.ids, batchSize: 1, autoBatchSize: false, loops: 1, taskTypes: [p.taskType],
          configSource: 'bundle', bundleConfigs: { [p.taskType]: p.config },
          tether: false, onboardEnabled: false, specialResearchEnabled: false, coordEnabled: false,
          candy: { enabled: false }, onBatchFailure: 'skip', batchAttempts: 1, taskAttempts: 1,
          earlyExit: true, battleFinish: { mode: 'timer' }, soakMs: p.timeoutMinutes * 60000 });
      } finally { starting = false; }
    },
    async status() {
      const f = await fleet.getRawFleet();
      if (!f?.cfg.capacityCleanup) return { active: false, results: [] };
      return { active: !['done', 'error'].includes(f.state) && !(f.state === 'stopped' && f.teardownDone),
        state: f.state, message: f.message, total: f.cfg.poolIds.length,
        results: Object.entries(f.capacityResults ?? {}).map(([id, result]) => ({ id: Number(id), ...result,
          ...(f.state === 'stopped' && result.state === 'running' ? { state:'unknown', reason:'已手动停止，清理结果需核对' } : {}) })) };
    },
  };
}
