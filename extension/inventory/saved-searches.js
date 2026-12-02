const KEY = 'pokefleet-inventory-saved-searches-v1';
const commonFields = ['query','excluded-dex','iv','cp','legendary','shiny','shadow','costume','perfect','dynamax','gmax','emax','xxl','xxs','card','card-id','pvp','pvp-rank'];
export function installSavedSearches(root, prefix, run) {
  const fields=prefix==='finder'?[...commonFields,'view','level-min','min-copies','form-key','normal-max']:commonFields;
  const el = name => root.querySelector(`#${prefix}-${name}`);
  const status = message => { el('search-status').textContent = message; };
  const read = () => {
    const value = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(value)) throw new Error('保存的搜索数据格式异常');
    return value.filter(item => typeof item.name === 'string' && item.values && typeof item.values === 'object');
  };
  const refresh = () => {
    const selected = el('saved').value;
    el('saved').replaceChildren(new Option('选择常用搜索', ''));
    for (const item of read()) el('saved').append(new Option(item.name, item.name));
    el('saved').value = selected;
  };
  const action = fn => () => { try { fn(); } catch (error) { status(`操作失败：${error.message}`); } };
  el('saved').addEventListener('focus', action(refresh));
  el('save').addEventListener('click', action(() => {
    const name = el('save-name').value.trim();
    if (!name) return status('请先填写常用搜索名称。');
    const values = Object.fromEntries(fields.map(key => [key, el(key).type === 'checkbox' ? el(key).checked : el(key).value]));
    const items = read();
    const previous = items.findIndex(item => item.name === name);
    if (previous >= 0 && !confirm(`覆盖常用搜索「${name}」？`)) return;
    if (previous >= 0) items[previous] = {name,values}; else items.push({name,values});
    localStorage.setItem(KEY, JSON.stringify(items)); refresh(); el('saved').value = name;
    status('已保存筛选条件；账号范围沿用当前页面。');
  }));
  el('load').addEventListener('click', action(() => {
    const item = read().find(item => item.name === el('saved').value);
    if (!item) return status('请先选择常用搜索。');
    for (const key of fields) {
      if (el(key).type === 'checkbox') el(key).checked = item.values[key] === true;
      else el(key).value = String(item.values[key] ?? (key==='view'?'individual':''));
    }
    el('save-name').value = item.name; root.dispatchEvent?.(new Event('filters-loaded')); status('已载入条件。'); void run();
  }));
  el('delete').addEventListener('click', action(() => {
    const name = el('saved').value;
    if (!name) return status('请先选择常用搜索。');
    if (!confirm(`删除常用搜索「${name}」？`)) return;
    localStorage.setItem(KEY, JSON.stringify(read().filter(item => item.name !== name)));
    refresh(); status('已删除。');
  }));
  for (const key of ['query','excluded-dex']) el(key).addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text');
    if (text?.includes('\n') || text?.includes('\r')) {
      event.preventDefault();
      el(key).setRangeText(text.replace(/[\r\n]+/g, ','), el(key).selectionStart, el(key).selectionEnd, 'end');
    }
  });
  action(refresh)();
}
