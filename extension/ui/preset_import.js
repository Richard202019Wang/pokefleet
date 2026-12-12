import {TASK_LABELS} from '../lib/api.js';

// V8 sometimes reports a token and a snippet without an offset. In that case
// skip complete tokens so quoted keys and values do not confuse the location.
export function jsonErrorPosition(raw, error) {
  const offset = /\bposition (\d+)/.exec(error.message);
  let pos = Number(offset?.[1]);
  if (!offset) {
    const token = /\s+|"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?|[{}[\]:,]/y;
    let previous = '';
    pos = 0;
    while (pos < raw.length) {
      const match = token.exec(raw);
      if (!match) break;
      const value = match[0].trim();
      if (value && /^(?:,|]|\})$/.test(value) &&
          (previous === ':' || previous === ',' || (value === ',' && previous === '['))) break;
      if (value) previous = value;
      pos = token.lastIndex;
    }
  }
  const lines = raw.slice(0, pos).split(/\r\n?|\n/);
  return {line:lines.length,column:lines.at(-1).length+1,offset:pos};
}

export function highlightJsonError(field, error) {
  const {line, column, offset} = jsonErrorPosition(field.value, error);
  field.focus();
  field.setSelectionRange(offset, Math.min(offset + 1, field.value.length));
  const lineHeight = Number.parseFloat(field.ownerDocument.defaultView.getComputedStyle(field).lineHeight);
  if (Number.isFinite(lineHeight)) field.scrollTop = Math.max(0, (line-1)*lineHeight - field.clientHeight/2);
  return 'JSON 格式错误，请检查第 ' + line + ' 行第 ' + column + ' 列附近的引号、逗号和括号';
}

export async function reviewBundle({send, field, json}) {
  const raw = field.value;
  const response = await send({cmd:'previewPresetBundle', json});
  if (!response.ok) throw Error(response.error);
  const {changes, skipped, fingerprint} = response.data;
  if (!changes.length) return {imported:0, skipped};
  if (field.value !== raw) throw Error('导入内容已变更，请重新预览');
  const count = state => changes.filter(row => row.state === state).length;
  const duplicates = changes.filter(row => row.duplicate).length;
  const confirmed = await new Promise(resolve => {
    if (!document.getElementById('bundle-review-style')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.id = 'bundle-review-style';
      link.href = new URL('./preset_import.css', import.meta.url).href;
      document.head.append(link);
    }
    const dialog = document.createElement('dialog');
    dialog.id = 'bundle-review';
    dialog.className = 'pf-dialog';
    dialog.setAttribute('aria-labelledby', 'bundle-review-heading');
    dialog.innerHTML = '<h2 id="bundle-review-heading">确认导入预设</h2><p></p><div class="bundle-review-rows"></div><div class="dialog-actions"><button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-apply>确认导入</button></div>';
    dialog.querySelector('p').textContent = '新增 ' + count('new') + ' · 变更 ' + count('changed')
      + ' · 内容相同 ' + count('same') + ' · 同名 ' + duplicates
      + (duplicates ? '。只有同名、同来源、同任务的预设会更新。' : '');
    const list = dialog.querySelector('.bundle-review-rows');
    const add = (label, value) => {
      const row = document.createElement('div'), tag = document.createElement('strong');
      tag.textContent = label;
      row.append(tag, document.createTextNode(value));
      list.append(row);
    };
    for (const row of changes) {
      const status = row.state === 'changed' ? '覆盖' : row.state === 'same' ? '相同' : row.duplicate ? '同名新增' : '新增';
      const task = TASK_LABELS[row.taskType] ?? row.taskType;
      add(status, row.name === task ? task : row.name + ' · ' + task);
    }
    for (const name of skipped) add('不支持', name);
    const finish = ok => {dialog.close();dialog.remove();resolve(ok);};
    dialog.querySelector('[data-apply]').onclick = () => finish(true);
    dialog.querySelector('[data-cancel]').onclick = () => finish(false);
    dialog.oncancel = e => {e.preventDefault(); finish(false);};
    document.body.append(dialog);
    dialog.showModal();
  });
  if (!confirmed) return null;
  if (field.value !== raw) throw Error('导入内容已变更，请重新预览');
  const result = await send({cmd:'importBundle', json, fingerprint});
  if (!result.ok) throw Error(result.error);
  return result.data;
}
