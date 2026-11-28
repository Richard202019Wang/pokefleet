import { categorySelection, observedSpecies, speciesModes } from './category-species.js';
import { createPagination } from '../ui/pagination.js';

// Search spellings used by players while keeping the catalog name in results.
const aliases = new Map([[384, ['裂空座', '裂空坐', '烈空座']]]);
export function matchesSpeciesText(dex, name, query) {
  return name.toLowerCase().includes(query) || String(dex).includes(query) ||
    aliases.get(dex)?.some(alias => alias.includes(query));
}

const node = (tag, label) => {
  const n = document.createElement(tag);
  if (label != null) n.textContent = label;
  return n;
};
const button = (label, action) => {
  const b = node('button', label); b.type = 'button'; b.onclick = action; return b;
};

function accountList(label, owners, identity) {
  const details = node('details'), title = node('summary', label + '（' + owners.length + '）'), body = node('div');
  details.append(title, body);
  const pages = Math.ceil(owners.length / 15);
  function show(page) {
    body.replaceChildren();
    for (const row of owners.slice((page - 1) * 15, page * 15)) {
      const c = identity(row.id) ?? {};
      body.append(node('p', (c.label || c.username || 'CID ' + row.id) + ' · CID ' + row.id +
        (row.count != null ? ' · 命中 ' + row.count + ' 只' : ' · 快照未读取或不完整')));
    }
    if (pages > 1) body.prepend(createPagination({ page, pages, total: owners.length, onPage: show }));
  }
  details.ontoggle = () => { if (details.open && !body.children.length) show(1); };
  return details;
}

export function createSpeciesEditor({ rows, index, rule, draft, speciesName, identity, selected, add, saveRule, showBackgrounds=false }) {
  const host = node('div'); host.className = 'vf-species-editor';
  const toolbar = node('div'); toolbar.className = 'vf-species-tools';
  const mode = node('select'); mode.setAttribute('aria-label', '本类物种筛选方式');
  for (const [value, label] of Object.entries(speciesModes)) mode.add(new Option(label, value));
  mode.value = draft.mode;
  const search = node('input'); search.type = 'search'; search.placeholder = '搜索名称或图鉴编号';
  search.setAttribute('aria-label', search.placeholder); search.value = draft.query;
  const evidence = observedSpecies(rows, index);
  for (const dex of draft.ids) if (!evidence.has(dex)) evidence.set(dex, { dex, accounts: 0, quantity: 0 });
  const options = [...evidence.values()].sort((a,b) => b.quantity-a.quantity || a.dex-b.dex);
  const visible = () => {
    const q = search.value.trim().toLowerCase().replace(/^#/, '');
    return options.filter(s => !q || matchesSpeciesText(s.dex,speciesName(s.dex),q));
  };
  const list = node('div'); list.className = 'vf-species-choices';
  const selectVisible = button('全选物种', () => {
    for (const item of visible()) draft.ids.add(item.dex);
    drawChoices(); preview();
  });
  const clear = button('清空勾选', () => { draft.ids.clear(); drawChoices(); preview(); });
  const modeField = node('label', '筛选方式 '); modeField.append(mode);
  toolbar.append(modeField, search, selectVisible, clear);
  const hint = node('small'), result = node('div'), actions = node('div'), accountLists = node('div');
  result.className = 'vf-species-result'; result.setAttribute('aria-live', 'polite');
  actions.className = 'vf-species-actions';
  let additions = [];
  const choose = button('', () => add(additions));
  const save = button('保存到本类规则并重新评分', () => saveRule({
    mode: draft.mode, ids: [...draft.ids].sort((a,b)=>a-b)
  }));
  actions.append(choose, save);
  function drawChoices() {
    const shown = visible();
    list.replaceChildren(); clear.disabled = !draft.ids.size;
    selectVisible.textContent = search.value.trim() ? '全选搜索结果（' + shown.length + ' 种）' : '全选物种（' + shown.length + '）';
    selectVisible.disabled = !shown.length || shown.every(item => draft.ids.has(item.dex));
    for (const item of shown) {
      const label = node('label'), check = node('input'), copy = node('span');
      check.type = 'checkbox'; check.checked = draft.ids.has(item.dex);
      check.setAttribute('aria-label', speciesName(item.dex) + ' #' + item.dex);
      check.onchange = () => {
        if (check.checked) draft.ids.add(item.dex); else draft.ids.delete(item.dex);
        clear.disabled = !draft.ids.size;
        selectVisible.disabled = shown.every(s => draft.ids.has(s.dex));
        preview();
      };
      copy.append(node('strong', speciesName(item.dex)), node('small', item.accounts + ' 个号 · ' + item.quantity + ' 只'));
      label.append(check, copy); list.append(label);
    }
    if (!shown.length) list.append(node('small', '没有匹配的物种'));
  }
  function preview() {
    const scoped = categorySelection(rows, index, draft, rule.min || 1);
    additions = scoped.owners.filter(o => !selected.has(o.id)).map(o => o.id);
    const hasPicks = draft.ids.size > 0;
    hint.textContent = ({
      include: '同时勾选多种，账号命中其中任一种即可。',
      omit: '混持账号仍可凭本类其他精灵入选。',
      strict: '本类命中任一勾选物种就排除整个号。快照不完整且无法判断的账号单列。'
    })[draft.mode] + (showBackgrounds ? ' 物种规则包含该物种的所有背景编号。' : '') + (rule.min > 1 ? ' 本类至少需命中 ' + rule.min + ' 只。' : '');
    result.textContent = hasPicks ? '已勾 ' + draft.ids.size + ' 种 · 符合 ' + scoped.owners.length + ' 个号 · '
      + scoped.quantity + ' 只命中 · 其中 ' + (scoped.owners.length-additions.length) + ' 个已选'
      : '请勾选本次要筛选的物种';
    choose.textContent = '全选符合账号（新增 ' + (hasPicks ? additions.length : 0) + ' 个）';
    choose.disabled = !hasPicks || !additions.length;
    save.disabled = !hasPicks || !saveRule;
    accountLists.replaceChildren();
    if (hasPicks && scoped.owners.length) accountLists.append(accountList('查看符合账号', scoped.owners, identity));
    if (hasPicks && scoped.unknown.length) accountLists.append(accountList('无法确认，未纳入选号', scoped.unknown, identity));
  }
  mode.onchange = () => { draft.mode = mode.value; preview(); };
  search.oninput = () => { draft.query = search.value; drawChoices(); };
  host.append(toolbar, hint, list, result, actions, accountLists);
  drawChoices(); preview(); return host;
}
