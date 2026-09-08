import { TASK_TYPES } from './api.js';
import * as presets from './presets.js';

export const ROLE_PRESETS_KEY = 'pokefleet_role_presets_v1';
export async function listRolePresets() {
  return Object.values((await chrome.storage.local.get(ROLE_PRESETS_KEY))[ROLE_PRESETS_KEY] ?? {});
}
function validatePlan(plan) {
  const tasks = plan?.taskTypes;
  if (!Array.isArray(tasks) || !tasks.length || new Set(tasks).size !== tasks.length || tasks.some(t => !TASK_TYPES.includes(t))) throw new Error('角色预设必须包含有效且不重复的任务');
  const configs = {};
  for (const task of tasks) {
    const config = plan.bundleConfigs?.[task];
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`任务 ${task} 缺少明确配置，请先选择预设或导入 Bundle`);
    configs[task] = structuredClone(config);
  }
  return { taskTypes: [...tasks], configSource: 'bundle', presetIds: {}, bundleConfigs: configs };
}
export async function readRolePreset(ref) {
  if (ref?.startsWith('page:')) {
    const page = await presets.readPresetPage(ref.slice(5));
    if (!page) throw new Error('引用的预设配置页已删除，请重新选择');
    const entries = Object.values(page.presets ?? {}), tasks = entries.map(p => p.taskType);
    if (new Set(tasks).size !== tasks.length) throw new Error(`「${page.name}」包含同任务的多个预设，请先在本页指定各项，再保存为角色预设`);
    return { ...validatePlan({ taskTypes: tasks, bundleConfigs: Object.fromEntries(entries.map(p => [p.taskType, p.config])) }), name: page.name };
  }
  const found = (await listRolePresets()).find(p => 'role:' + p.id === ref);
  if (!found) throw new Error('引用的角色预设已删除，请重新选择');
  return { ...validatePlan(found), name: found.name };
}
let serial = Promise.resolve();
export function saveRolePreset({ id, name, plan, presetPageId = '' }) {
  const run = serial.then(async () => {
    name = String(name ?? '').trim();
    if (!name || name.length > 80) throw new Error('请输入 1–80 字的预设名称');
    if (plan?.configSource === 'preset') {
      const configs = {};
      const page = presetPageId ? await presets.readPresetPage(presetPageId) : null;
      if (presetPageId && !page) throw new Error('预设配置页不存在');
      const map = page ? page.presets : await presets.listPresetsMap();
      for (const task of plan.taskTypes ?? []) {
        const p = map[plan.presetIds?.[task]];
        if (!p || p.taskType !== task) throw new Error(`任务 ${task} 未选择有效预设`);
        configs[task] = p.config;
      }
      plan = { ...plan, bundleConfigs: configs };
    } else if (plan?.configSource !== 'bundle') throw new Error('请先选择明确的任务预设或导入 Bundle，再保存整套角色预设');
    const clean = validatePlan(plan);
    const all = Object.fromEntries((await listRolePresets()).map(p => [p.id, p]));
    if (id && !all[id]) throw new Error('角色预设已删除，请另存为');
    id ||= crypto.randomUUID();
    const saved = { id, name, ...clean, updatedAt: Date.now() };
    all[id] = saved;
    await chrome.storage.local.set({ [ROLE_PRESETS_KEY]: all });
    return saved;
  });
  serial = run.catch(() => {});
  return run;
}

// Resolve all references before a run starts, then persist the frozen configs.
// Resuming a checkpoint never reloads a changed shared preset mid-run.
export async function resolveRolePresets(raw, cache = new Map()) {
  const cfg = structuredClone(raw ?? {});
  const read = async ref => {
    if (!cache.has(ref)) cache.set(ref, await readRolePreset(ref));
    return structuredClone(cache.get(ref));
  };
  for (const plan of cfg.anchorPlans ?? []) {
    if (plan.rolePresetRef) Object.assign(plan, await read(plan.rolePresetRef));
  }
  if (cfg.soloEnabled && cfg.soloRolePresetRef) {
    const plan = await read(cfg.soloRolePresetRef);
    Object.assign(cfg, { soloTaskTypes: plan.taskTypes, soloConfigSource: 'bundle', soloBundleConfigs: plan.bundleConfigs, soloPresetIds: {}, soloPresetName: plan.name });
  }
  return cfg;
}
