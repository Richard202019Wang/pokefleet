// Account IDs come from the data model. Virtual row indices, displayed names,
// and the decorative avatar are not account identities.
import { icon } from './ui-icons.js';
import { createPagination } from '/core/ui/pagination.js';
import { validCids } from '/core/ui/cid-lists.js';
import { safeText } from '/core/lib/run_insights.js';

const listKey = 'pokefleet_cid_lists_v1';
const entries = [
  ['pokemon', '精灵背包', 'ball'],
  ['items', '道具背包', 'window'],
  ['interactions', '互动情况', 'gift'],
  ['runs', '运行记录', 'pulse'],
];
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function button(text, act, glyph) {
  const b = el('button');
  b.type = 'button';
  if (glyph) b.innerHTML = icon(glyph);
  b.append(text);
  b.onclick = act;
  return b;
}
function time(at) {
  const value = new Date(at);
  return at && Number.isFinite(value.getTime()) ? value.toLocaleString('zh-CN', { hour12: false }) : '时间未知';
}
async function send(cmd, args = {}) {
  const r = await chrome.runtime.sendMessage({ cmd, ...args });
  if (!r?.ok) throw Error(r?.error || '无法读取，请稍后重试');
  return r.data;
}

export function contextAccount(target) {
  if (
    !target?.closest ||
    target.closest(
      'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],.pf-account-action',
    )
  )
    return null;
  const row = target.closest('[data-pf-cid],.account-tile[data-cid],.acc-row[data-credential-id]');
  if (!row) return null;
  const raw = row.dataset.pfCid ?? row.dataset.credentialId ?? row.dataset.cid;
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) return null;
  return { cid: Number(raw), row };
}
async function readLists() {
  const rows = (await chrome.storage.local.get(listKey))[listKey] ?? [];
  if (!Array.isArray(rows) || rows.some((x) => typeof x?.name !== 'string' || !Array.isArray(x.ids)))
    throw Error('账号名单格式有误，未更改任何名单。');
  return rows;
}
export async function addToList(cid, name, create) {
  name = name.trim();
  if (!name || name.length > 80) throw Error('请填写 1 至 80 字的名单名称。');
  validCids([cid]);
  const update = async () => {
    const rows = await readLists(),
      matched = rows.filter((x) => x.name === name);
    if (create && matched.length) throw Error('已有同名名单，请选择该名单或更换名称。');
    if (!create && matched.length !== 1) throw Error('所选名单已变更，请重新选择。');
    const selected = matched[0] ?? { name, ids: [] };
    if (selected.ids.some((id) => Number(id) === cid)) return '该账号已在「' + name + '」中。';
    selected.ids = validCids([...selected.ids, cid]);
    if (create) rows.push(selected);
    await chrome.storage.local.set({ [listKey]: rows });
    return '已加入「' + name + '」，共 ' + selected.ids.length + ' 个账号。';
  };
  // Share the same cross-window lock as the existing CID list editor.
  return navigator.locks ? navigator.locks.request(listKey, update) : update();
}

async function liveIdentity(cid) {
  const rows = await send('getSearchDirectory');
  const found = rows.filter((row) => String(row.id) === String(cid));
  if (found.length !== 1) throw Error('当前 LPM 找不到唯一对应的账号，请刷新账号列表。');
  return { label: found[0].label || '', login: found[0].auth_username || '' };
}

function renderList(host, rows, placeholder) {
  const q = el('input'),
    body = el('div', null, 'aa-list'),
    count = el('span'),
    bar = el('div', null, 'aa-filter');
  q.type = 'search';
  q.placeholder = placeholder;
  q.setAttribute('aria-label', placeholder);
  q.autocomplete = 'off';
  const pager = createPagination({ label: '账号记录分页', onPage: draw });
  bar.append(q, count);
  host.append(bar, pager, body);
  let shown = rows;
  function draw(page = 1) {
    const pages = Math.max(1, Math.ceil(shown.length / 40));
    pager.hidden = pages === 1;
    pager.update({ page, pages, total: shown.length });
    count.textContent = shown.length + ' 项';
    body.replaceChildren(
      ...shown.slice((page - 1) * 40, page * 40).map((row) => {
        const line = el('div', null, 'aa-row');
        line.append(el('strong', row.title), el('span', row.state));
        if (row.detail) line.append(el('small', row.detail));
        return line;
      }),
    );
    if (!shown.length) body.append(el('p', q.value ? '无匹配结果。' : '暂无已保存的记录。'));
    body.scrollTop = 0;
  }
  q.oninput = () => {
    const text = q.value.normalize('NFKC').trim().toLowerCase();
    shown = rows.filter((r) =>
      [r.title, r.detail, r.state].join(' ').normalize('NFKC').toLowerCase().includes(text),
    );
    draw();
  };
  draw();
}

async function renderBags(host, cid, view) {
  const db = await import('/core/lib/inventory_db.js');
  const isItems = view === 'items';
  const snap = await (isItems ? db.getAccountPokemonPage(cid, 1, 12) : db.getAccountSnapshot(cid));
  if (!snap || String(snap.account?.credentialId) !== String(cid))
    throw Error('还没有此账号的仓库快照。请在仓库中心采集后再查看。');
  const a = snap.account;
  const at = isItems ? (a.itemsUpdatedAt ?? a.capturedAt) : snap.capturedAt;
  const note = isItems ? a.itemWarning : a.stockWarning;
  const summary = [a.label, a.gameAccount, '最近同步 ' + time(at)].filter(Boolean);
  if (isItems) {
    const { itemRows, bagUsage } = await import('/core/inventory/items.js');
    const rows = itemRows(snap.items, a.itemDetails).map((item) => ({
      title: item.name,
      state: '× ' + item.count,
      detail: ['#' + item.id, item.english].filter(Boolean).join(' · '),
    }));
    host.append(el('p', [...summary, bagUsage(a)].join(' · ')));
    if (note || !at) host.append(el('p', '道具待确认 · ' + (note || '尚无道具采集时间'), 'aa-warning'));
    renderList(host, rows, '搜索道具名称或 ID');
  } else {
    host.append(el('p', [...summary, snap.pokemon.length + ' 只'].join(' · ')));
    if (note || !at || a.pokemonComplete === false)
      host.append(el('p', '精灵待确认 · ' + (note || '快照可能不完整'), 'aa-warning'));
    const rows = snap.pokemon.map((p) => ({
      title: [p.shiny ? '闪光' : '', p.shadow ? '暗影' : '', p.nickname || p.name || '未知精灵']
        .filter(Boolean)
        .join(' '),
      state: 'CP ' + (p.cp ?? '—'),
      detail: [
        p.speciesId && '#' + p.speciesId,
        p.nickname && p.name,
        p.form && '形态 ' + p.form,
        p.level != null && 'Lv. ' + p.level,
        p.iv != null && Number.isFinite(Number(p.iv)) && 'IV ' + Number(p.iv).toFixed(2) + '%',
      ]
        .filter(Boolean)
        .join(' · '),
    }));
    renderList(host, rows, '搜索精灵名称、昵称、编号或形态');
  }
}
async function renderActivity(host, cid, view) {
  const { rows, truncated } = await send('getAccountActivity', { cid, view });
  host.append(
    el(
      'p',
      view === 'runs'
        ? '当前 LPM 各工作组已保存的轮换记录。'
        : '仅显示已保存的好友检查和开礼结果，以记录时间为准。',
    ),
  );
  if (truncated) host.append(el('p', '部分历史记录已超出保留范围，此处最多显示最近 500 项。', 'aa-warning'));
  renderList(
    host,
    rows.map((r) => ({ ...r, detail: [time(r.at), r.detail].filter(Boolean).join(' · ') })),
    '搜索记录或结果',
  );
}

function sheet(cid, title) {
  const d = el('dialog', null, 'pf-account-action aa-sheet');
  d.setAttribute('aria-label', title);
  const top = el('div', null, 'aa-top');
  top.append(
    el('strong', title + ' · CID ' + cid),
    button('关闭', () => d.close()),
  );
  const host = el('div', null, 'aa-content');
  d.append(top, host);
  document.body.append(d);
  d.onclose = () => d.remove();
  d.showModal();
  return { d, host };
}
function inspect(cid, view) {
  const { d, host } = sheet(cid, '账号详情');
  const tabs = el('div', null, 'aa-tabs');
  host.before(tabs);
  function choose(name) {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(name === b.dataset.tab));
    const section = el('div', null, 'aa-page'),
      busy = el('p', '正在读取…');
    busy.setAttribute('role', 'status');
    host.replaceChildren(busy, section);
    // A slow tab read only touches its own section even after a tab change.
    const read = ['items', 'pokemon'].includes(name) ? renderBags : renderActivity;
    void read(section, cid, name)
      .then(() => busy.remove())
      .catch((error) => (busy.textContent = safeText(error.message)));
  }
  for (const [name, text] of entries) {
    const b = button(text, () => choose(name));
    b.dataset.tab = name;
    tabs.append(b);
  }
  choose(view);
}
function chooseList(cid) {
  const { d, host } = sheet(cid, '加入账号名单');
  const form = el('div', null, 'aa-add'),
    choices = el('select'),
    name = el('input'),
    status = el('p', '读取名单中…');
  status.setAttribute('role', 'status');
  choices.setAttribute('aria-label', '选择名单');
  name.placeholder = '填写新名单名称';
  name.maxLength = 80;
  name.setAttribute('aria-label', '新名单名称');
  const refresh = async () => {
    const rows = await readLists();
    choices.replaceChildren(
      ...rows.map((x) => new Option(x.name + ' · ' + x.ids.length + ' 个账号', x.name)),
      new Option('新建名单', ''),
    );
    choices.value = rows[0]?.name || '';
    choices.onchange();
  };
  choices.onchange = () => {
    name.hidden = !!choices.value;
    status.textContent = choices.value ? '仅添加此账号，保留名单内已有账号。' : '新建名单并加入此账号。';
  };
  const done = button('确认加入', async () => {
    const selected = choices.value,
      proposed = selected || name.value;
    done.disabled = choices.disabled = name.disabled = true;
    status.textContent = '正在核对账号…';
    try {
      await liveIdentity(cid);
      if (!d.open) return;
      const message = await addToList(cid, proposed, !selected);
      await refresh();
      choices.value = proposed.trim();
      choices.onchange();
      status.textContent = message;
    } catch (e) {
      status.textContent = safeText(e.message);
    } finally {
      done.disabled = choices.disabled = name.disabled = false;
    }
  });
  done.disabled = true;
  name.hidden = true;
  form.append(choices, name, done);
  host.append(form, status);
  void refresh()
    .then(() => {
      done.disabled = false;
    })
    .catch((e) => (status.textContent = safeText(e.message)));
}
function menuAt(event, { cid, row }) {
  const d = el('dialog', null, 'pf-account-action aa-menu');
  d.setAttribute('aria-label', '账号快捷操作');
  const info = el('div', 'CID ' + cid, 'aa-info');
  info.setAttribute('role', 'status');
  d.append(info);
  const launch = (fn) => () => {
    d.close();
    fn();
  };
  for (const [name, text, glyph] of entries)
    d.append(
      button(
        '查看' + text,
        launch(() => inspect(cid, name)),
        glyph,
      ),
    );
  d.append(
    button(
      '加入账号名单',
      launch(() => chooseList(cid)),
      'user',
    ),
  );
  const copy = async (onlyID) => {
    try {
      let text = String(cid);
      if (!onlyID) {
        const { label, login } = await liveIdentity(cid);
        if (!d.open) return;
        text = [label, login, 'CID ' + cid].filter(Boolean).join(' · ');
      }
      await navigator.clipboard.writeText(text);
      info.textContent = onlyID ? '已复制 CID' : '已复制名称、登录名和 CID';
      setTimeout(() => d.close(), 850);
    } catch (e) {
      info.textContent = safeText(e.message);
    }
  };
  d.append(
    button('复制账号信息', () => copy(false), 'window'),
    button('复制 CID', () => copy(true), 'window'),
  );
  document.body.append(d);
  d.onclose = () => d.remove();
  d.onclick = (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  };
  d.onkeydown = (e) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const bs = [...d.querySelectorAll('button')],
      i = bs.indexOf(document.activeElement);
    bs[
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? bs.length - 1
          : (i + (e.key === 'ArrowUp' ? -1 : 1) + bs.length) % bs.length
    ].focus();
  };
  d.showModal();
  const r = row.getBoundingClientRect(),
    x = event.clientX || r.left,
    y = event.clientY || r.bottom;
  d.style.left = Math.max(6, Math.min(x, innerWidth - d.offsetWidth - 6)) + 'px';
  d.style.top = Math.max(6, Math.min(y, innerHeight - d.offsetHeight - 6)) + 'px';
}
export function installAccountActions() {
  if (document.getElementById('pf-actions-styles')) return;
  const css = el('link');
  css.id = 'pf-actions-styles';
  css.rel = 'stylesheet';
  css.href = new URL('./account-actions.css', import.meta.url).href;
  document.head.append(css);
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const context = contextAccount(e.target);
    if (!context) return;
    e.preventDefault();
    menuAt(e, context);
  });
}
