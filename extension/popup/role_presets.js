import { TASK_TYPES } from '../lib/api.js';
import { askName } from './dialogs.js';
import { installRolePresetPreviews } from './role_preset_preview.js';

// A selected reference is saved by the existing form/symbiosis snapshot system.
// Role presets deliberately contain no account IDs, slot counts or run timers.
export function installRolePresetControls({ send, collectLocal, getTaskTypes, applyLocal, save, taskLabel, toast }) {
  const $ = id => document.getElementById(id), slots = ['primary', 'secondary', 'solo'];
  let saved = [], pages = [], sequence = 0;
  const select = slot => $('fleet-role-' + slot + '-preset');
  const previews = installRolePresetPreviews({ send, collectLocal, getTaskTypes, taskLabel });
  function render(slot, desired = select(slot).value) {
    const sel = select(slot);
    sel.replaceChildren(new Option('本页单独设置', ''));
    for (const p of saved) sel.append(new Option('角色预设 · ' + p.name, 'role:' + p.id));
    for (const p of pages) sel.append(new Option('已保存配置页 · ' + p.name, 'page:' + p.id));
    if (desired && ![...sel.options].some(o => o.value === desired)) sel.append(new Option('预设尚未载入或已删除', desired));
    sel.value = desired;
    const local = $('fleet-role-' + slot + '-local'), isPage = desired.startsWith('page:');
    local.hidden = !!desired && !isPage;local.classList.toggle('role-page-source', isPage);
    $('fleet-role-' + slot + '-edit').textContent = isPage ? '刷新配置' : '载入编辑';
    const hint = $('fleet-role-' + slot + '-hint');
    try {
      const p = selection(slot);
      hint.textContent = p ? `引用「${p.name}」：${p.taskTypes.map(taskLabel).join(' → ')}。共生各页可复用；修改预设后下次启动统一生效。` : '设置一次后可保存任务、顺序和配置。账号与人数仍由各页指定。';
      if (isPage) {
        const page = pages.find(p => 'page:' + p.id === desired), tasks = getTaskTypes(slot);
        hint.textContent = `已引用「${page.name}」：保存与启动自动使用所选配置，无需再点载入；修改预设后下次启动生效。只为手动勾选的任务提供参数，不改变任务顺序。当前已选：${tasks.map(taskLabel).join(' → ')}。`;
      }
    } catch (e) { hint.textContent = e.message; }
    $('fleet-role-' + slot + '-edit').hidden = !desired;
    $('fleet-role-' + slot + '-save').hidden = !!desired;
    const editing = select(slot).dataset.editing;
    $('fleet-role-' + slot + '-update').hidden = !!desired || !editing;
    previews.update(slot);
  }
  function selection(slot) {
    const ref = select(slot).value;
    if (!ref) return null;
    const p = ref.startsWith('role:') ? saved.find(p => 'role:' + p.id === ref) : pages.find(p => 'page:' + p.id === ref);
    if (!p) throw Error('引用的预设尚未载入或已删除，请刷新预设列表');
    const taskTypes = ref.startsWith('page:') ? getTaskTypes(slot) : p.taskTypes;
    if (!taskTypes.length) throw Error('请先手动勾选该角色要执行的任务');
    if (new Set(taskTypes).size !== taskTypes.length) throw Error('该配置页有同任务的多个候选，请先逐项选择，再保存为角色预设');
    return { name: p.name, rolePresetRef: ref, taskTypes, configSource: 'bundle', presetIds: {},
      bundleConfigs: structuredClone(p.bundleConfigs ?? Object.fromEntries(taskTypes.map(t => [t, {}]))) };
  }
  async function refresh() {
    const seq = ++sequence;
    const responses = await Promise.all([send({ cmd: 'listRolePresets' }), send({ cmd: 'listPresetPages' })]);
    if (seq !== sequence) return;
    for (const r of responses) if (!r.ok) throw Error(r.error);
    [saved, pages] = responses.map(r => r.data);
    for (const slot of slots) render(slot);
  }
  for (const slot of slots) {
    const local=$('fleet-role-' + slot + '-local'), clear=document.createElement('button');
    clear.type='button';clear.className='btn tiny role-clear-tasks';clear.textContent='清空任务选择';
    clear.onclick=()=>{for(const cb of local.querySelectorAll('.task-grid input[type=checkbox]'))cb.checked=false;local.dispatchEvent(new Event('change',{bubbles:true}));save();};local.prepend(clear);
    $('fleet-role-' + slot + '-local').addEventListener('change', () => { if (select(slot).value.startsWith('page:')) render(slot); });
    select(slot).onchange = () => { delete select(slot).dataset.editing; render(slot); save(); };
    $('fleet-role-' + slot + '-refresh').onclick = () => refresh().catch(e => toast(e.message));
    $('fleet-role-' + slot + '-edit').onclick = async () => {
      try {
        const ref = select(slot).value;
        if (ref.startsWith('page:')) { await refresh(); selection(slot); save(); toast('已刷新配置列表；所选配置在下次启动自动生效，任务顺序不变'); return; }
        const r = await send({ cmd: 'readRolePreset', ref });
        if (!r.ok) throw Error(r.error);
        if (select(slot).value !== ref) return;
        select(slot).value = ''; select(slot).dataset.editing = ref.startsWith('role:') ? ref.slice(5) : '';
        applyLocal(slot, r.data); render(slot); save();
      } catch (e) { toast(e.message); }
    };
    for (const action of ['save', 'update']) $('fleet-role-' + slot + '-' + action).onclick = async () => {
      try {
        const local = collectLocal(slot), id = action === 'update' ? select(slot).dataset.editing : undefined;
        const name = await askName(id ? '更新共享角色预设（下次启动生效）' : '保存角色预设', saved.find(p => p.id === id)?.name ?? '');
        if (name === null) return;
        const r = await send({ cmd: 'saveRolePreset', id, name, ...local });
        if (!r.ok) throw Error(r.error);
        await refresh(); render(slot, 'role:' + r.data.id); delete select(slot).dataset.editing;
        save(); toast('角色预设已保存，共生各页可直接选择');
      } catch (e) { toast(e.message); }
    };
  }
  void refresh().catch(e => toast(e.message));
  return { selection, refresh, restore(snapshot) {
    for (const slot of slots) {
      delete select(slot).dataset.editing;
      const fallback = slot === 'solo' ? snapshot?._resolvedCfg?.soloRolePresetRef : snapshot?._resolvedCfg?.anchorPlans?.find(p => p.slot === slot)?.rolePresetRef;
      render(slot, snapshot?.['fleet-role-' + slot + '-preset'] ?? fallback ?? '');
    }
  } };
}
