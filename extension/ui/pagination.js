// One-based page navigation shared by warehouse, account lists and desktop views.
export function createPagination({page = 1, pages = 1, total, onPage, className = '', label = '分页', buttonClass = 'ghost', idPrefix = ''} = {}) {
  if (!document.getElementById('pf-pagination-styles')) {
    const style = document.createElement('link');
    style.id = 'pf-pagination-styles'; style.rel = 'stylesheet';
    style.href = new URL('./pagination.css', import.meta.url).href;
    document.head.append(style);
  }
  const make = (tag, cls, text) => {
    const e = document.createElement(tag); e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const root = make('nav', `pf-pagination ${className}`.trim());
  root.setAttribute('aria-label', label);
  const controls = make('div', 'pf-page-buttons');
  const first = make('button', buttonClass, '首页'), prev = make('button', buttonClass, '上一页');
  const next = make('button', buttonClass, '下一页'), last = make('button', buttonClass, '末页');
  const info = make('span', 'pf-page-info'); info.setAttribute('aria-live', 'polite');
  const jump = make('div', 'pf-page-jump'), field = make('label', 'pf-page-label', '跳至');
  const input = make('input', 'pf-page-input');
  input.type = 'text'; input.inputMode = 'numeric'; input.autocomplete = 'off';
  input.setAttribute('aria-label', `${label}：目标页码`);
  const go = make('button', buttonClass, '跳转');
  const error = make('span', 'pf-page-error'); error.setAttribute('role', 'status'); error.hidden = true;
  const buttons = [first, prev, next, last, go];
  buttons.forEach(b => { b.type = 'button'; });
  if (idPrefix) for (const [key, e] of Object.entries({first, prev, next, last, page:info, input, go})) e.id = `${idPrefix}-${key}`;
  field.append(input, document.createTextNode('页')); jump.append(field, go);
  controls.append(first, prev, info, next, last); root.append(controls, jump, error);
  let current = 1, count = 1, items, busy = false;
  const states = () => {
    first.disabled = prev.disabled = busy || current <= 1;
    next.disabled = last.disabled = busy || current >= count;
    go.disabled = input.disabled = busy || count <= 1;
    root.setAttribute('aria-busy', String(busy));
  };
  const update = (value = {}) => {
    const old = current;
    count = Math.max(1, Math.trunc(Number(value.pages ?? count)) || 1);
    current = Math.max(1, Math.min(count, Math.trunc(Number(value.page ?? current)) || 1));
    if ('total' in value) items = value.total;
    info.textContent = `第 ${current.toLocaleString()} / ${count.toLocaleString()} 页${items == null ? '' : ` · ${Number(items).toLocaleString()} 项`}`;
    if (document.activeElement !== input || old !== current) input.value = String(current);
    input.title = `输入 1–${count} 的整数页码，按 Enter 跳转`;
    states();
  };
  const clearError = () => { error.hidden = true; error.textContent = ''; input.removeAttribute('aria-invalid'); };
  const navigate = async value => {
    if (busy) return;
    clearError();
    const raw = String(value).normalize('NFKC').trim();
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      error.textContent = '请输入整数页码'; error.hidden = false; input.setAttribute('aria-invalid', 'true');
      input.focus({preventScroll:true}); return;
    }
    const target = Math.max(1, Math.min(count, Number(raw)));
    input.value = String(target);
    if (target === current) return;
    busy = true; states();
    try { await onPage(target); }
    catch (e) { error.textContent = `跳页失败：${e?.message ?? e}`; error.hidden = false; }
    finally { busy = false; states(); }
  };
  first.onclick = () => navigate(1); prev.onclick = () => navigate(current - 1);
  next.onclick = () => navigate(current + 1); last.onclick = () => navigate(count);
  go.onclick = () => navigate(input.value);
  input.addEventListener('input', clearError);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void navigate(input.value); } });
  update({page, pages, total});
  root.update = update;
  return root;
}
