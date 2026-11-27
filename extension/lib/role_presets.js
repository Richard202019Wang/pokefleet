import { serializePresetMutation } from './preset_mutations.js';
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
export async function readRolePreset(ref, selectedTasks) {
  if (ref?.startsWith('page:')) {
    const page = await presets.readPresetPage(ref.slice(5));
    if (!page) throw new Error('引用的预设配置页已删除，请重新选择');
    if (!Array.isArray(selectedTasks) || !selectedTasks.length) throw new Error('配置页只提供参数，请先手动勾选该角色要执行的任务');
    const entries = Object.values(page.presets ?? {}), configs = {};
    for (const task of selectedTasks) {
      if (!TASK_TYPES.includes(task)) throw new Error(`暂不支持任务 ${task}，请取消该任务`);
      const matches = entries.filter(p => p.taskType === task);
      if (!matches.length) throw new Error(`「${page.name}」缺少任务 ${task} 的预设`);
      if (matches.length > 1) throw new Error(`「${page.name}」的任务 ${task} 包含多个预设，请在本页逐项指定`);
      configs[task] = matches[0].config;
    }
    return { ...validatePlan({ taskTypes: selectedTasks, bundleConfigs: configs }), name: page.name };

  }
  const found = (await listRolePresets()).find(p => 'role:' + p.id === ref);
  if (!found) throw new Error('引用的角色预设已删除，请重新选择');
  return { ...validatePlan(found), name: found.name };
}
export function saveRolePreset({ id, name, plan, presetPageId = '' }) {
  return serializePresetMutation(async () => {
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
}

// Resolve all references before a run starts, then persist the frozen configs.
// Resuming a checkpoint never reloads a changed shared preset mid-run.
export async function resolveRolePresets(raw, cache = new Map()) {
  const cfg = structuredClone(raw ?? {});
  if(cfg.pinnedRolePlans===true)return cfg;
  const read = async (ref, tasks) => {
    const key = ref.startsWith('page:') ? JSON.stringify([ref, tasks]) : ref;
    if (!cache.has(key)) cache.set(key, await readRolePreset(ref, tasks));
    return structuredClone(cache.get(key));
  };
  for (const plan of cfg.anchorPlans ?? []) {
    if (plan.rolePresetRef) Object.assign(plan, await read(plan.rolePresetRef, plan.taskTypes));
  }
  if (cfg.soloEnabled && cfg.soloRolePresetRef) {
    const plan = await read(cfg.soloRolePresetRef, cfg.soloTaskTypes);
    Object.assign(cfg, { soloTaskTypes: plan.taskTypes, soloConfigSource: 'bundle', soloBundleConfigs: plan.bundleConfigs, soloPresetIds: {}, soloPresetName: plan.name });
  }
  return cfg;
}
