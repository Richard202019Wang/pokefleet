import { createDex, addRecent, splitInput, batchMatches } from './quickdex-model.js';
import { artPath } from './pokemon-identity.js';

const artIds = new Set([25, 1, 4, 7, 133, 94, 143, 54, 39, 52, 131, 147, 150, 151, 196, 197, 448, 470, 471, 479]);
const recentKey = 'pokefleet_quickdex_recent_v1';
const format = (id) => '#' + String(id).padStart(3, '0');
const magnifier =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="m16 16 5 5"/></svg>';
function node(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = 'qd-' + cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, fn, cls = '') {
  const b = node('button', cls, label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
async function load() {
  const json = async (url) => {
    const r = await fetch(new URL(url, import.meta.url).href);
    if (!r.ok) throw Error('本地图鉴无法读取，请重试。');
    return r.json();
  };
  const [collection, training, index, art] = await Promise.all([
    json('/core/inventory/catalogs/collection.json'),
    json('/core/inventory/catalogs/training.json'),
    json('./quickdex-index.json'),
    json('/core/inventory/catalogs/pokemon.json').catch(() => []),
  ]);
  return { ...createDex(collection, training, index), art: new Set(art) };
}
function recent() {
  try {
    const ids = JSON.parse(localStorage.getItem(recentKey) || '[]');
    return [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0 && n <= 1025).slice(0, 10);
  } catch {
    return [];
  }
}
function persist(ids) {
  try {
    localStorage.setItem(recentKey, JSON.stringify(ids));
  } catch {}
}
async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {}
  const box = document.getElementById('quickdex-dialog');
  if (!box?.open) return false;
  const previous = document.activeElement;
  const field = node('textarea');
  field.value = value;
  box.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus?.({ preventScroll: true });
  }
}

// A short-lived per-window token guards the hand-off against reload, session
// restore and search URLs. A catalog click can only edit a draft or read stock.
async function handoff(page, view, mon, form, shiny) {
  const nonce = crypto.randomUUID();
  const storageKey = 'pokefleet_quickdex_request_v1';
  sessionStorage.setItem(storageKey, JSON.stringify({ id: mon.id, view, nonce, at: Date.now(), form, shiny }));
  try {
    if (page === 'inventory') {
      const e = new CustomEvent('pokefleet:quickdex', { detail: nonce, cancelable: true });
      if (document.dispatchEvent(e)) throw Error('仓库仍在启动，请稍后重试。');
    } else {
      const target = new URL('/core/inventory/dashboard.html', location.href);
      target.searchParams.set('quickdex', nonce);
      target.hash = view;
      await pfDesktop.call('open', { url: target.href });
    }
  } catch (err) {
    sessionStorage.removeItem(storageKey);
    throw err;
  }
}

export function installQuickDex(sidebar, page) {
  if (sidebar.querySelector('#quickdex-open')) return;
  const style = node('link');
  style.rel = 'stylesheet';
  style.href = new URL('./quickdex.css', import.meta.url).href;
  document.head.append(style);
  const trigger = button('', open);
  trigger.id = 'quickdex-open';
  trigger.setAttribute('aria-haspopup', 'dialog');
  const shortcut = /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  trigger.title = '图鉴速查 · ' + shortcut;
  trigger.innerHTML = magnifier + '<span>图鉴速查</span><kbd>' + shortcut + '</kbd>';
  sidebar.querySelector('.desktop-brand').after(trigger);
  const box = node('dialog');
  box.id = 'quickdex-dialog';
  box.setAttribute('aria-labelledby', 'qd-title');
  box.innerHTML =
    '<div class="qd-top"><h2 id="qd-title">图鉴速查</h2><span>本地资料 · 1,025 种</span><button type="button" class="qd-close">关闭</button></div>' +
    '<div class="qd-body"><div class="qd-input">' +
    magnifier +
    '<input type="text" aria-label="查询宝可梦" placeholder="输入编号、中文、英文或拼音" autocomplete="off" spellcheck="false" maxlength="16000" autofocus><button class="qd-clear" type="button" hidden>清空</button></div>' +
    '<div class="qd-hints"><span>试一试</span></div><div role="status" class="qd-notice" hidden></div><div class="qd-detail"></div><div class="qd-caption"></div><div class="qd-results" role="group" aria-label="图鉴查询结果"></div></div>' +
    '<div class="qd-keyboard"><span>↑ ↓ 选择　Enter 复制编号　Esc 关闭</span><span>支持逗号分隔或粘贴多行</span></div>';
  const get = (key) => box.querySelector('.qd-' + key),
    input = box.querySelector('input'),
    list = get('results'),
    hero = get('detail'),
    heading = get('caption'),
    status = get('notice');
  let cache,
    dex,
    timer,
    artTimer,
    noticeTimer,
    rows = [],
    pos = 0,
    working = false,
    prior;
  const keep = (mon) => persist(addRecent(recent(), mon.id));
  function tell(text) {
    clearTimeout(noticeTimer);
    status.textContent = text;
    status.hidden = !text;
    if (text)
      noticeTimer = setTimeout(() => {
        status.hidden = true;
      }, 3200);
  }
  async function open() {
    if (!box.open) {
      prior = document.activeElement;
      document.body.append(box);
      box.showModal();
      tell('');
    }
    input.focus();
    input.select();
    if (!dex) {
      hero.textContent = '正在读取本地图鉴…';
      try {
        cache ??= load();
        dex = await cache;
      } catch (e) {
        cache = null;
        hero.replaceChildren(node('span', '', e.message), button('重试', open));
        return;
      }
    }
    if (box.open) render();
  }
  box.onclose = () => {
    if (box.open) return;
    clearTimeout(timer);
    clearTimeout(artTimer);
    clearTimeout(noticeTimer);
    box.remove();
    prior?.focus?.({ preventScroll: true });
  };
  get('close').onclick = () => box.close();
  get('clear').onclick = () => set('');
  function set(s) {
    input.value = s;
    render();
    input.focus();
    input.select();
  }
  for (const [label, text] of [['849'], ['超梦'], ['Rayquaza'], ['pkq'], ['批量转换', '超梦, Rayquaza, 849']])
    get('hints').append(button(label, () => set(text || label)));
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== 'k'
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void open();
    },
    true,
  );
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.stopPropagation();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (!rows.length) {
      if (e.key === 'Enter') hero.querySelector('.qd-batch .qd-primary')?.click();
      return;
    }
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      select((pos + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % rows.length, true);
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void copyValue(String(rows[pos].id), rows[pos]);
      input.select();
    }
  });
  input.addEventListener('input', render);
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!/[\t\n\r]/.test(text)) return;
    e.preventDefault();
    if (text.length > 16000) {
      tell('粘贴内容超过 16,000 个字符，请分批。');
      return;
    }
    input.setRangeText(text.trim().replace(/[\r\n\t]+/g, ','), input.selectionStart, input.selectionEnd, 'end');
    render();
  });
  async function copyValue(value, mon) {
    if (mon) keep(mon);
    if (await copy(value)) tell('已复制 ' + (value.length > 36 ? value.slice(0, 36) + '…' : value));
    else tell('未能写入剪贴板，请手动选择文字复制。');
  }
  function copies(host, items, disabled = false) {
    for (const [label, name, join] of [
      ['编号', 'id', ','],
      ['中文', 'zh', '\n'],
      ['英文', 'en', '\n'],
    ]) {
      const b = button(
        '复制' + label,
        () => copyValue(items.map((mon) => mon[name]).join(join), items.length === 1 ? items[0] : null),
        name === 'id' ? 'primary' : 'copy',
      );
      b.disabled = disabled;
      host.append(b);
    }
  }
  function batch(tokens) {
    const matches = batchMatches(tokens, dex);
    const ready = matches.flatMap((r) => (r.mon ? [r.mon] : [])),
      incomplete = ready.length !== matches.length;
    const line = node('div', 'batch'),
      actions = node('div', 'actions');
    line.append(node('strong', '', '已匹配 ' + ready.length + ' / ' + matches.length + ' 项'), actions);
    copies(actions, ready, incomplete);
    hero.append(
      line,
      node('p', 'note', incomplete ? '请先修改未匹配的项目，避免遗漏。' : '按粘贴顺序复制，保留重复项。'),
    );
    for (const { input: key, mon, error } of matches) {
      const r = node('div', mon ? 'found' : 'missing');
      r.append(node('span', '', key), node('span', '', mon ? [format(mon.id), mon.zh, mon.en].join('　') : error));
      list.append(r);
    }
  }

  function render() {
    tell('');
    clearTimeout(timer);
    clearTimeout(artTimer);
    if (!dex) return;
    get('body').scrollTop = 0;
    hero.replaceChildren();
    list.replaceChildren();
    heading.replaceChildren();
    list.scrollTop = 0;
    get('clear').hidden = !input.value;
    rows = [];
    pos = 0;
    const tokens = splitInput(input.value);
    if (tokens.length > 1) {
      batch(tokens);
      return;
    }
    const raw = tokens[0] || input.value.trim();
    const ids = recent(),
      latest = !raw && ids.length > 0;
    rows = raw
      ? dex.search(raw)
      : (latest ? ids : [25, 150, 849, 384, 133]).map((n) => dex.byId.get(n)).filter(Boolean);
    if (!rows.length) {
      hero.append(node('p', 'empty', '没有匹配结果，请输入部分名称或 1 到 1025 的编号。'));
      return;
    }
    if (rows.length > 1 || latest) {
      heading.append(node('span', '', raw ? '匹配 ' + rows.length + ' 种' : latest ? '最近查看' : '快捷查询'));
      if (latest)
        heading.append(
          button('清除记录', () => {
            persist([]);
            set('');
          }),
        );
      for (const [i, mon] of rows.entries()) {
        const b = button(
          '',
          () => {
            select(i, false);
            keep(mon);
            input.focus({ preventScroll: true });
            input.select();
          },
          'row',
        );
        b.append(
          node('span', '', format(mon.id)),
          node('strong', '', mon.zh),
          node('span', '', mon.en),
          node('span', '', mon.types.join(' · ')),
        );
        list.append(b);
      }
    }
    select(0, false);
    if (raw && dex.search(raw, true).length === 1) timer = setTimeout(() => keep(rows[0]), 650);
  }
  function select(i, reveal) {
    clearTimeout(timer);
    clearTimeout(artTimer);
    list.children[pos]?.setAttribute('aria-pressed', 'false');
    pos = i;
    list.children[i]?.setAttribute('aria-pressed', 'true');
    if (reveal) list.children[i]?.scrollIntoView({ block: 'nearest' });
    const mon = rows[i],
      intro = node('div', 'intro'),
      img = node('div', 'portrait'),
      info = node('div', 'name'),
      actions = node('div', 'actions');
    hero.replaceChildren(intro);
    intro.append(img, info, actions);
    const typeList = node('div', 'types');
    info.append(typeList, node('h3', '', mon.zh), node('div', 'en', mon.en));
    copies(actions, [mon]);
    let form = null,
      shiny = false;
    const controls = node('div', 'controls'),
      choices = node('div', 'choices');
    const normal = button('常规', () => {
        shiny = false;
        draw();
      }),
      sparkle = button('闪光', () => {
        shiny = true;
        draw();
      });
    choices.append(normal, sparkle);
    if (mon.forms.length > 1) {
      const selectForm = node('select');
      selectForm.setAttribute('aria-label', '查看形态');
      selectForm.append(new Option('全部形态', ''));
      for (const f of mon.forms) selectForm.append(new Option(f.name + ' · ' + f.id, String(f.id)));
      selectForm.onchange = () => {
        form = mon.forms.find((f) => f.id === +selectForm.value) || null;
        draw();
      };
      choices.append(selectForm);
    }
    const links = node('div', 'actions');
    for (const [view, label] of [
      ['finder', '查仓库'],
      ['training', '加入培养清单'],
    ]) {
      const action = button(
        label,
        async () => {
          if (working) return;
          if ([...document.querySelectorAll('dialog[open]')].some((d) => d !== box)) {
            tell('请先关闭当前编辑或确认窗口，再跳转仓库。');
            return;
          }
          keep(mon);
          working = true;
          action.disabled = true;
          try {
            await handoff(page, view, mon, form?.id ?? null, shiny);
            box.close();
          } catch (e) {
            tell(e.message);
          } finally {
            action.disabled = false;
            working = false;
          }
        },
        'jump',
      );
      action.dataset.dexTo = view;
      action.title = view === 'training' ? '追加为草稿，不自动开始培养' : '按现有账号范围和排除名单查询持有情况';
      links.append(action);
    }
    controls.append(choices, links);
    const stages = node('div', 'stages');
    hero.append(controls, stages);
    function relatives(text, ids) {
      if (!ids.length) return;
      const row = node('div', 'evolution');
      row.append(node('span', '', text));
      for (const id of ids) {
        const d = dex.byId.get(id);
        row.append(
          button(d.zh + ' ' + format(id), () => {
            keep(mon);
            set(String(id));
            keep(d);
          }),
        );
      }
      stages.append(row);
    }
    function draw() {
      stages.replaceChildren();
      relatives('进化前', mon.parents);
      relatives('进化方向', form ? form.children : mon.children);
      normal.setAttribute('aria-pressed', String(!shiny));
      sparkle.setAttribute('aria-pressed', String(shiny));
      typeList.replaceChildren(
        node('strong', '', format(mon.id)),
        ...(form?.types || mon.types).map((type) => node('span', '', type)),
      );
      const fallback = node('span', 'fallback', '加载图片…');
      img.replaceChildren(fallback);
      clearTimeout(artTimer);
      const base = !form || form.id === mon.defaultForm;
      const urls = [];
      if (base && !shiny && artIds.has(mon.id)) urls.push(artPath(mon.id));
      const suffix = shiny ? '_s.png' : '.png';
      const key = mon.id + (form ? '_f' + form.id : '') + suffix;
      for (const k of new Set([key, ...(base ? [mon.id + suffix] : [])])) {
        if (dex.art.has(k)) urls.push('https://icons.pogomap.fr/wwm-uicons/pokemon/' + k);
      }
      if (base && (!form || form.name === '普通'))
        urls.push(
          'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/' +
            (shiny ? 'shiny/' : '') +
            mon.id +
            '.png',
        );
      function next() {
        if (!img.contains(fallback) || !box.open) return;
        if (!urls.length) {
          fallback.textContent = '暂无对应图片';
          return;
        }
        const photo = node('img');
        photo.alt = mon.zh + ' ' + (form?.name || '') + (shiny ? ' 闪光' : '');
        photo.referrerPolicy = 'no-referrer';
        photo.onload = () => {
          if (img.contains(fallback)) img.replaceChildren(photo);
        };
        photo.onerror = next;
        photo.src = urls.shift();
      }
      // A keyboard scan should not make a request for every passing result.
      artTimer = setTimeout(next, artIds.has(mon.id) && base && !shiny ? 0 : 220);
    }
    draw();
  }
}
