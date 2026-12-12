import { createPagination } from '../ui/pagination.js';

function button(label, action, primary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn tiny' + (primary ? ' primary' : '');
  b.textContent = label;
  b.onclick = action;
  return b;
}

// Keep only the latest result in the current window. Show IDs for duplicate
// labels and keep the retry targets independent of later selection changes.
export function renderAssignmentResult({target, title, result, credentials, onRetry}) {
  document.getElementById('assignment-result')?.remove();
  const box = document.createElement('section');
  box.id = 'assignment-result';
  box.setAttribute('aria-label', '按号分配结果');
  target.before(box);
  const heading = document.createElement('div');
  heading.className = 'assignment-actions';
  const label = document.createElement('strong');
  label.textContent = title;
  heading.append(label);
  const count = result.failed.length + result.notAttempted.length;
  if (count) heading.append(button('只重试未完成的 ' + count + ' 个账号', e => onRetry(e.currentTarget), true));
  heading.append(button('关闭', () => box.remove()));
  box.append(heading);
  if (result.error) {
    const warning = document.createElement('p');
    warning.className = 'err-text';
    warning.textContent = result.error;
    box.append(warning);
  }
  const labels = {succeeded:'成功',failed:'失败',notAttempted:'未尝试'};
  let filter = result.failed.length ? 'failed' : result.notAttempted.length ? 'notAttempted' : 'succeeded';
  const tabs = document.createElement('div');
  tabs.className = 'assignment-actions';
  const list = document.createElement('div');
  list.className = 'assignment-list';
  const names = new Map(credentials.map(c => [c.id, [c.label,c.auth_username].filter(Boolean).join(' · ')]));
  const pageSize = 50;
  const pages = createPagination({label:'分配结果分页',idPrefix:'assignment-result',buttonClass:'btn tiny',onPage:render});
  function render(page) {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.group === filter));
    const ids = result[filter];
    pages.hidden = ids.length <= pageSize;
    pages.update({page,pages:Math.ceil(ids.length/pageSize)});
    list.replaceChildren();
    for (const id of ids.slice((page-1)*pageSize, page*pageSize)) {
      const row = document.createElement('div');
      row.textContent = ['CID ' + id, names.get(id), result.reasons?.[id]].filter(Boolean).join(' · ');
      list.append(row);
    }
    list.scrollTop = 0;
  }
  for (const [key, name] of Object.entries(labels)) {
    const b = button(name + ' ' + result[key].length, () => {filter = key; render(1);});
    b.dataset.group = key;
    b.disabled = !result[key].length;
    tabs.append(b);
  }
  box.append(tabs, pages, list);
  render(1);
  box.scrollIntoView?.({block:'nearest'});
}
