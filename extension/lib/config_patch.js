export const CONFIG_PATCH_KIND = 'pokefleet-config-patch';
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const forbidden = /^(?:__proto__|prototype|constructor|password|passwd|access_token|refresh_token|client_secret|authorization|token)$/i;
export function assertConfigData(value, depth = 0) {
  if (depth > 25) throw new Error('配置嵌套过深');
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.test(key)) throw new Error(`配置资料不接受字段 ${key}`);
    assertConfigData(item, depth + 1);
  }
}
export async function configFingerprint(snapshot) {
  const stable = value => Array.isArray(value) ? value.map(stable) : plain(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
  const data = new TextEncoder().encode(JSON.stringify(stable(snapshot)));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(n => n.toString(16).padStart(2, '0')).join('');
}
export function previewConfigPatch(patch, { current, fields, base, accountIds = [] }) {
  assertConfigData(patch);
  if (!plain(patch) || patch.kind !== CONFIG_PATCH_KIND || patch.version !== 1 || !plain(patch.changes)) throw new Error('请选择配置助手生成的修改文件（pokefleet-config-patch v1）');
  if (patch.base !== base) throw new Error('当前配置与生成文件时不同，请重新导出配置资料后生成，避免覆盖后来的修改');
  const next = structuredClone(current), changes = [], ids = new Set(accountIds.map(String));
  for (const [key, value] of Object.entries(patch.changes)) {
    const field = fields[key];
    if (!field) throw new Error(`不支持修改 ${key}`);
    if (field.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${field.label} 必须是开启或关闭`);
    if (field.type === 'string' && typeof value !== 'string') throw new Error(`${field.label} 必须是文本`);
    if (field.type === 'number') {
      if (typeof value !== 'string' && typeof value !== 'number' || value === '' || !Number.isFinite(Number(value))) throw new Error(`${field.label} 必须是有效数字`);
      const n = Number(value);
      if (field.min != null && n < field.min || field.max != null && n > field.max || field.integer && !Number.isInteger(n)) throw new Error(`${field.label} 超出允许范围`);
    }
    if (field.type === 'array' && (!Array.isArray(value) || new Set(value).size !== value.length)) throw new Error(`${field.label} 必须是不重复的列表`);
    if (field.type === 'object' && !plain(value)) throw new Error(`${field.label} 必须是配置对象`);
    if (field.shape) {
      const checkTasks = list => { if (!Array.isArray(list) || new Set(list).size !== list.length || list.some(t => !field.taskOptions.includes(t))) throw new Error(`${field.label} 含有无效或重复任务`); };
      const checkConfigs = map => { if (!plain(map) || Object.entries(map).some(([t,c]) => !field.taskOptions.includes(t) || !plain(c))) throw new Error(`${field.label} 含有未知任务或无效配置`); };
      if (field.shape.startsWith('slot')) {
        if (Object.keys(value).some(slot => !['primary','secondary'].includes(slot))) throw new Error(`${field.label} 角色只能是主大号或副大号`);
        for (const row of Object.values(value)) (field.shape === 'slotTasks' ? checkTasks : checkConfigs)(row);
      } else checkConfigs(value);
    }
    if (field.options) {
      const chosen = Array.isArray(value) ? value : [value];
      if (chosen.some(item => !field.options.map(o => String(o.value)).includes(String(item)))) throw new Error(`${field.label} 含有不存在的选项，请重新导出最新资料`);
    }
    if (key === '_selectedIds' && value.some(id => !ids.has(String(id)))) throw new Error('所选账号中存在当前 LPM 没有的账号');
    next[key] = field.type === 'number' ? String(value) : structuredClone(value);
    if (field.radioGroup && value === true) {
      for (const [other, spec] of Object.entries(fields)) if (other !== key && spec.radioGroup === field.radioGroup) {
        if (patch.changes[other] === true) throw new Error(`${field.label} 的互斥选项不能同时开启`);
        next[other] = false;
      }
    }
  }
  for (const [key, value] of Object.entries(next)) if (JSON.stringify(value) !== JSON.stringify(current[key])) {
    changes.push({ key, label: fields[key]?.label || key, before: current[key], after: value });
  }
  if (!changes.length) throw new Error('此文件没有需要修改的设置');
  return { snapshot: next, changes };
}
