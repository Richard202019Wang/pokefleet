import { catchConfigSummary } from '../lib/catch_config_summary.js';

const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
};

function describeConfig(type, config) {
  if (config == null) return '未提供本地配置';
  const parts = [];
  const areas = Array.isArray(config.areas) ? config.areas : config.area ? [config.area] : [];
  for (const area of areas) {
    if (area.center_lat != null && area.center_lon != null) parts.push(`坐标：${area.label || ''} ${area.center_lat}, ${area.center_lon}${area.radius_km != null ? ` · 半径 ${area.radius_km} km` : ''}`);
  }
  if (type === 'raider' || type === 'max_battler') parts.push(catchConfigSummary(config));
  else parts.push(Object.keys(config).length ? '已读取所选任务配置，可查看全部参数' : '空配置，未提供自定义参数');
  return parts.join('\n');
}

function showConfig(role, row, taskLabel) {
  const dialog = make('dialog', 'pf-dialog plan-preset-preview role-config-dialog');
  dialog.append(make('h2', '', `${role} · ${taskLabel(row.type)}`));
  dialog.append(make('p', '', `${row.source} · 当前选择的完整配置（只读，下次启动使用）`));
  dialog.append(make('p', 'role-config-summary', describeConfig(row.type, row.config)));
  dialog.append(make('pre', 'preset-json', JSON.stringify(row.config, null, 2)));
  const close = make('button', 'btn', '关闭');close.type = 'button';
  close.onclick = () => dialog.close();dialog.addEventListener('close', () => dialog.remove());
  dialog.append(close);document.body.append(dialog);dialog.showModal();
}

// Reads the same referenced plan / task preset as startup. Local bundles are
// copied for display; previews never load a page into the editor or write data.
export function installRolePresetPreviews({ send, collectLocal, getTaskTypes, taskLabel }) {
  const roles = { primary: '主大号', secondary: '副大号', solo: '独立小号' };
  const panels = {}, generations = {}, timers = {};
  const request = async args => {
    const r = await send(args);
    if (!r.ok) throw Error(r.error);
    return r.data;
  };
  for (const slot of Object.keys(roles)) {
    const panel = make('section', 'role-config-preview');panel.id = `fleet-role-${slot}-preview`;
    panel.setAttribute('aria-label', `${roles[slot]}预设内容`);
    document.getElementById(`fleet-role-${slot}-hint`).after(panel);panels[slot] = panel;
  }
  async function render(slot, generation) {
    const panel = panels[slot], current = () => generation === generations[slot];
    try {
      const ref = document.getElementById(`fleet-role-${slot}-preset`).value;
      let rows;
      if (ref) {
        const p = await request({ cmd: 'readRolePreset', ref, taskTypes: getTaskTypes(slot) });
        rows = p.taskTypes.map(type => ({ type, source: p.name, config: p.bundleConfigs[type] }));
      } else {
        const { plan, presetPageId } = collectLocal(slot);
        if (!plan.taskTypes.length) throw Error('请先选择要执行的任务');
        rows = await Promise.all(plan.taskTypes.map(async type => {
          if (plan.configSource === 'bundle') {
            if (plan.bundleConfigs?.[type] == null) return { type, error: '本页 Bundle 缺少该任务配置' };
            return { type, source: '本页 Bundle', config: structuredClone(plan.bundleConfigs[type]) };
          }
          if (plan.configSource === 'preset') {
            try {
              const p = await request({ cmd: 'readTaskPreset', pageId: presetPageId, presetId: plan.presetIds?.[type], taskType: type });
              if (p.config == null) throw Error('所选预设缺少配置');
              return { type, source: `${p.pageName} · ${p.name}`, config: p.config };
            } catch (e) { return { type, error: e.message }; }
          }
          return { type, notice: plan.configSource === 'assigned' ? '按账号分配：每个账号的预设可能不同，请在预设分配中核对' : '使用 LPM 服务端配置：本页没有指定本地预设' };
        }));
      }
      if (!current()) return;
      panel.replaceChildren(make('div', 'role-config-caption', '当前选择 · 下次启动使用'));
      for (const [index, row] of rows.entries()) {
        const card = make('div', 'role-config-card');card.dataset.taskType = row.type;
        const head = make('div', 'role-config-heading');head.append(make('strong', '', `${index + 1}. ${taskLabel(row.type)}`));card.append(head);
        if (row.error || row.notice) card.append(make('p', row.error ? 'warn' : 'muted', row.error ? '读取失败：' + row.error : row.notice));
        else {
          card.append(make('div', 'role-config-source', row.source));
          card.append(make('p', 'role-config-summary', describeConfig(row.type, row.config)));
          const button = make('button', 'btn tiny role-config-view', '查看预设');button.type = 'button';
          button.onclick = () => showConfig(roles[slot], row, taskLabel);head.append(button);
        }
        panel.append(card);
      }
    } catch (e) {
      if (current()) panel.replaceChildren(make('p', 'warn', '预设内容：' + e.message));
    }
  }
  const update = slot => {
    const generation = generations[slot] = (generations[slot] || 0) + 1;
    clearTimeout(timers[slot]);
    // Clear obsolete buttons immediately: never open a previous page's JSON.
    panels[slot].replaceChildren(make('p', 'muted', '正在读取当前选择的预设…'));
    for (const dialog of document.querySelectorAll('.role-config-dialog')) dialog.close();
    timers[slot] = setTimeout(() => void render(slot, generation), 100);
  };
  const updateAll = () => Object.keys(roles).forEach(update);
  document.getElementById('tab-fleet').addEventListener('change', updateAll);
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && ['pokefleet_presets', 'pokefleet_preset_pages_v1', 'pokefleet_role_presets_v1', 'pokefleet_assignments'].some(key => key in changes)) updateAll();
  });
  document.addEventListener('pokefleet:refresh', event => {
    if (event.detail?.state === 'success') updateAll();
  });
  return { update, updateAll };
}
