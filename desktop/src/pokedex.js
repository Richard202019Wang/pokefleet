// The sidebar uses the same warehouse buttons as saved views, search links
// and keyboard navigation. Keep a single source of truth for the active view.
import { mascot } from './pokemon-identity.js';

const pokemon = new Map([
  [25, '皮卡丘'],
  [1, '妙蛙种子'],
  [4, '小火龙'],
  [7, '杰尼龟'],
  [133, '伊布'],
  [94, '耿鬼'],
  [143, '卡比兽'],
  [54, '可达鸭'],
  [39, '胖丁'],
  [52, '喵喵'],
  [131, '拉普拉斯'],
  [147, '迷你龙'],
  [150, '超梦'],
  [151, '梦幻'],
  [196, '太阳伊布'],
  [197, '月亮伊布'],
  [448, '路卡利欧'],
  [470, '叶伊布'],
  [471, '冰伊布'],
  [479, '洛托姆'],
]);
const key = 'pokefleet_desktop_mascot_v1';
export const dexLogo =
  '<svg aria-hidden="true" viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" fill="#fff"/><path d="M3 22a19 19 0 0 1 38 0Z" fill="#f33e45"/><g stroke="#242733" fill="none"><circle cx="22" cy="22" r="19.1" stroke-width="3"/><path d="M4 22h36" stroke-width="4"/><circle cx="22" cy="22" r="6.2" fill="#fff" stroke-width="3.3"/></g></svg>';

function addMascot(sidebar) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'dex-partner';
  button.setAttribute('aria-haspopup', 'dialog');
  button.title = '更换侧栏宝可梦';
  button.innerHTML =
    '<svg class="dex-stamp" viewBox="0 0 100 100" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="5"><circle r="44" cx="50" cy="50"/><circle r="14" cx="50" cy="50"/><path d="M6 50h30m28 0h30"/></svg><span><strong></strong> <small></small></span>';
  let selected;
  const render = (id) => {
    selected = pokemon.has(id) ? id : 25;
    button.querySelector('img')?.remove();
    button.prepend(mascot(selected, 'dex-art'));
    button.querySelector('strong').textContent = pokemon.get(selected);
    button.querySelector('small').textContent = 'No. ' + String(selected).padStart(4, '0');
    button.setAttribute('aria-label', '更换侧栏宝可梦，当前为' + pokemon.get(selected));
  };
  try {
    render(Number(localStorage.getItem(key)));
  } catch {
    render(25);
  }
  window.addEventListener('storage', (e) => {
    if (e.key === key) render(Number(e.newValue));
  });
  button.addEventListener('click', () => {
    const d = document.createElement('dialog');
    d.id = 'dex-partner-dialog';
    d.setAttribute('aria-labelledby', 'dex-partner-title');
    d.innerHTML =
      '<div><h2 id="dex-partner-title">更换侧栏宝可梦</h2><button class="btn ghost" type="button">关闭</button></div><section></section>';
    d.querySelector('button').onclick = () => d.close();
    for (const [id, name] of pokemon) {
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.append(mascot(id, 'dex-art'), name);
      pick.setAttribute('aria-pressed', String(selected === id));
      pick.onclick = () => {
        render(id);
        try {
          localStorage.setItem(key, String(id));
        } catch {
          button.title = '更换侧栏宝可梦（本次选择仅当前窗口有效）';
        }
        d.close();
      };
      d.querySelector('section').append(pick);
    }
    d.addEventListener(
      'close',
      () => {
        d.remove();
        button.focus({ preventScroll: true });
      },
      { once: true },
    );
    document.body.append(d);
    d.showModal();
  });
  sidebar.querySelector('.desktop-space-picker').before(button);
}
const extraIcons = {
  finder: '<circle cx="12" cy="12" r="9.7"/><circle cx="12" cy="12" r="3.2"/><path d="M2.5 12H8m8 0h5.5"/>',
  'item-finder':
    '<path d="M5 21a2 2 0 0 1-2-2v-8a7 7 0 0 1 7-7h4a7 7 0 0 1 7 7v8a2 2 0 0 1-2 2zM9 4v-.5A1.5 1.5 0 0 1 10.5 2h3A1.5 1.5 0 0 1 15 3.5V4M7 21v-6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v6M10.5 8.5h3M7 16h10"/>',
  collection: '<path d="M12 6Q7 3 2 4v15q6-1 10 2 4-3 10-2V4q-5-1-10 2v15"/>',
  capacity: '<path d="M4 4h16v5H4zM4 14h16v6H4zM8 6.5h.1M8 17h.1"/>',
  backup: '<path d="M5 16a4 4 0 010-8 7 7 0 0113-1 5 5 0 010 10M12 21V10m-4 4 4-4 4 4"/>',
  scores: '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>',
  rosters: '<path d="M4 3v18h17M8 16v-4m5 4V5m5 11V9"/>',
};
const labels = {
  finder: '精灵查找',
  'item-finder': '道具查找',
  collection: '图鉴与统计',
  capacity: '容量整理',
  backup: '采集与备份',
  scores: '账号价值',
  rosters: '属性战力缺口',
};
export function installPokedex(sidebar, page) {
  addMascot(sidebar);
  // The main navigation must remain usable if one auxiliary panel fails.
  const mount = (module, method) =>
    module
      .then((m) => m[method](sidebar, page))
      .catch((error) => {
        console.error(method, error);
        const notice = document.createElement('small');
        notice.setAttribute('role', 'alert');
        notice.textContent =
          { installQuickDex: '图鉴速查', installTaskHub: '任务状态', installAccountActions: '账号菜单' }[
            method
          ] + '加载失败，请重新打开窗口';
        sidebar.append(notice);
      });
  mount(import('./quickdex.js'), 'installQuickDex');
  mount(import('./task-hub.js'), 'installTaskHub');
  mount(import('./account-actions.js'), 'installAccountActions');
  const nav = sidebar.querySelector('.desktop-navigation');
  nav.tabIndex = 0;
  // macOS hides native scrollbars until the wheel moves. The empty space
  // and the partner below the links should also scroll the navigation.
  sidebar.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || !e.deltaY || nav.contains(e.target) || e.target.closest('select,input,textarea'))
        return;
      if (nav.scrollHeight <= nav.clientHeight) return;
      const was = nav.scrollTop;
      nav.scrollTop += e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? nav.clientHeight : 1);
      if (was !== nav.scrollTop) e.preventDefault();
    },
    { passive: false },
  );
  const inWarehouse = page === 'inventory';
  const main = document.querySelector('main');
  const nativeTabs = main?.querySelector(':scope > nav.warehouse-page-nav');
  const inventory = nav.querySelector('[data-open=inventory]');
  inventory.querySelector('span').textContent = inWarehouse ? '账号与容量' : '仓库中心';
  const section = (name, before) => {
    const el = document.createElement('div');
    el.className = 'dex-section';
    el.textContent = name;
    before.before(el);
  };
  // Keep the most used tools above the fold in a docked window.
  if (inWarehouse) {
    for (const k of ['accounts', 'rename'])
      nav.querySelector('[data-open=activities]').before(nav.querySelector('[data-open=' + k + ']'));
  }
  section('工作台', nav.firstElementChild);
  section('仓库', inventory);
  const training = nav.querySelector('[data-open=training]');
  const mapping = new Map([['accounts', inventory]]);
  for (const [view, label] of Object.entries(labels)) {
    if (!inWarehouse && !['finder', 'item-finder'].includes(view)) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.warehouse = view;
    b.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' + extraIcons[view] + '</svg><span>' + label + '</span>';
    b.addEventListener('click', () => {
      if (inWarehouse) {
        nativeTabs.querySelector('[data-view="' + view + '"]')?.click();
      } else {
        const url = new URL('/core/inventory/dashboard.html#' + view, location.href);
        pfDesktop.call('open', { url: url.href }).catch((err) => {
          sidebar.querySelector('#desktop-engine-state').textContent = err.message;
        });
      }
    });
    training.before(b);
    mapping.set(view, b);
  }
  section('工具', training);
  if (nativeTabs && inWarehouse) {
    for (const k of ['training', 'purchase', 'heal'])
      mapping.set(k, nav.querySelector('[data-open=' + k + ']'));
    const tabs = [...nativeTabs.querySelectorAll('button.nav[data-view]')];
    // Going from a deeply scrolled list to a different tool always brings
    // its controls into view. Restoring an existing view still keeps its depth.
    nav.addEventListener(
      'click',
      (e) => {
        const b = e.target.closest('button');
        const target =
          b?.dataset.warehouse || (b?.dataset.open === 'inventory' ? 'accounts' : b?.dataset.open);
        if (mapping.has(target)) main.scrollTop = 0;
      },
      true,
    );
    // A newly added destination must stay accessible even before it gets an icon.
    if (tabs.length && tabs.every((t) => mapping.has(t.dataset.view))) nativeTabs.hidden = true;
    function sync() {
      const active = tabs.find((t) => t.classList.contains('active'));
      if (!active) return;
      const view = active.dataset.view;
      document.body.dataset.warehouseView = view;
      for (const [target, b] of mapping) {
        if (target === view) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
      const title = document.querySelector('.topbar .subtitle');
      if (title)
        title.textContent =
          { training: '精灵培养', purchase: '轮换购买', heal: '轮换回血' }[view] || '仓库中心';
    }
    new MutationObserver(sync).observe(nativeTabs, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true,
    });
    sync();
  }
  function revealSelection() {
    const current = nav.querySelector('[aria-current=page]');
    if (!current || !nav.clientHeight) return;
    const item = current.getBoundingClientRect(),
      port = nav.getBoundingClientRect();
    if (item.top < port.top || item.bottom > port.bottom)
      nav.scrollTop += item.top - port.top - (port.height - item.height) / 2;
  }
  new MutationObserver(revealSelection).observe(nav, {
    attributes: true,
    attributeFilter: ['aria-current'],
    subtree: true,
  });
  requestAnimationFrame(revealSelection);
}
