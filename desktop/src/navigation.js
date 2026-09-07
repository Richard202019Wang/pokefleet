import './renderer-adapter.js';
import { installWorkspaces } from './workspaces.js';

const page = document.body.dataset.desktopPage;
const detachedInventory = new URL(location.href).searchParams.get('detached') === 'inventory';
const icons = {
  console: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  inventory: '<path d="m3 7 9-4 9 4v10l-9 4-9-4Z"/><path d="m3 7 9 4 9-4M12 11v10M7.5 5l9 4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>'
};
const labels = { console: '控制台', inventory: '仓库中心', settings: '桌面设置' };
const sidebar = document.createElement('aside');
sidebar.className = 'desktop-sidebar';
sidebar.innerHTML = `<div class="desktop-brand"><span class="desktop-brand-mark" aria-hidden="true">P</span><div><strong>PokeFleet</strong><span>DESKTOP</span></div></div>
  <div class="desktop-nav-label">工作空间</div>
  <nav class="desktop-navigation" aria-label="桌面导航">${Object.entries(labels).map(([key, label]) => `<button type="button" data-open="${key}"${key === page ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg><span>${label}</span></button>`).join('')}</nav>
  <div class="desktop-sidebar-bottom"><div class="desktop-engine"><i aria-hidden="true"></i><span id="desktop-engine-state">正在连接后台</span></div><p>关闭窗口后继续运行<br>退出请使用应用菜单</p><span id="desktop-version">PokeFleet Desktop</span></div>`;
document.body.prepend(sidebar);
document.querySelectorAll('[data-open]').forEach(button => button.addEventListener('click', () => {
  if (button.closest('.desktop-navigation') && button.dataset.open === page) return;
  pfDesktop.open(button.dataset.open).catch(error => { document.querySelector('#desktop-engine-state').textContent = error.message; });
}));

if (page === 'console') {
  document.querySelector('#app-title').innerHTML = '<span class="desktop-console-title">控制台</span><span class="desktop-login-title">PokeFleet Desktop</span>';
  document.querySelector('[data-tab="inventory"]').textContent = '仓库概览';
  const login = document.querySelector('#login-form');
  login.querySelector('h2').textContent = '登录你的工作空间';
  login.querySelector('p').textContent = '使用 LivePokemap 站点账号继续';
  const mark = document.createElement('span');
  mark.className = 'desktop-login-mark'; mark.textContent = 'P'; mark.setAttribute('aria-hidden', 'true'); login.prepend(mark);
  const note = document.createElement('p'); note.className = 'desktop-login-note'; note.textContent = '登录信息加密保存在本机'; login.append(note);
  for (const [id, name] of [['btn-diag', '诊断'], ['btn-notify', '登录与通知']]) {
    const button = document.querySelector('#' + id); button.textContent = name; button.classList.add('desktop-text-action');
  }
  // Preserve all original controls inside fleet-form for persistence and run locks.
  const form = document.querySelector('#fleet-form'), battle = document.querySelector('#fleet-battle-controls'), rows = [];
  for (let next = document.querySelector('#fleet-symbiosis-box').nextElementSibling; next && next !== battle; next = next.nextElementSibling) rows.push(next);
  const group = document.createElement('section'); group.className = 'desktop-form-section desktop-batch-settings';
  const title = document.createElement('h3'); title.textContent = '批次与节奏'; group.append(title); form.insertBefore(group, rows[0]); rows.forEach(row => group.append(row));
  rows[0].classList.add('desktop-batch-row'); rows[1].classList.add('desktop-timing-row');
  battle.classList.add('desktop-form-section');
  const battleTitle = document.createElement('h3'); battleTitle.textContent = '战斗与收队'; battle.prepend(battleTitle);
  const heading = document.createElement('div'); heading.className = 'desktop-page-heading'; heading.innerHTML = '<h1>轮换工作台</h1><p>管理方案、批次节奏与战斗收队规则</p>'; document.querySelector('#tab-fleet').prepend(heading);
}
if (page === 'settings') {
  const got = await chrome.storage.local.get('pokefleet_theme');
  document.documentElement.dataset.theme = got.pokefleet_theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.querySelector('#desktop-theme').addEventListener('click', async () => {
    const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = theme; await chrome.storage.local.set({ pokefleet_theme: theme });
  });
}
const separate = document.createElement('button');
separate.id = 'desktop-inventory-window'; separate.type = 'button'; separate.className = 'desktop-separate-window';
separate.textContent = detachedInventory ? '返回控制台' : '独立打开仓库 ↗';
separate.title = detachedInventory ? '打开此 LPM 的控制台，保留本仓库窗口' : '与控制台并排查看；重复点击会回到已打开的仓库';
sidebar.querySelector('.desktop-navigation').after(separate);
separate.addEventListener('click', () => (detachedInventory ? pfDesktop.open('console') : pfDesktop.call('inventory.openWindow')).catch(error => { document.querySelector('#desktop-engine-state').textContent = error.message; }));
installWorkspaces(sidebar, page);

async function refreshDesktopStatus() {
  try {
    const status = await pfDesktop.call('desktop.status'); document.querySelector('#desktop-version').textContent = `Desktop ${status.version}`;
    document.querySelector('#desktop-engine-state').textContent = status.ready ? '后台已就绪' : '后台正在启动'; sidebar.dataset.ready = String(status.ready);
  } catch { document.querySelector('#desktop-engine-state').textContent = '后台暂未连接'; sidebar.dataset.ready = 'false'; }
}
void refreshDesktopStatus(); setInterval(refreshDesktopStatus, 15000);

const updateNotice=document.createElement('button');updateNotice.id='desktop-update-notice';updateNotice.hidden=true;
sidebar.querySelector('.desktop-sidebar-bottom').prepend(updateNotice);
updateNotice.addEventListener('click',()=>pfDesktop.open('settings'));
function showUpdateNotice(s){
 updateNotice.hidden=!s.version;
 updateNotice.textContent=s.phase==='downloaded'?(s.manualInstall?'更新已下载 · 打开 DMG':'更新已下载 · 重启安装'):s.phase==='downloading'?`更新下载中 ${Math.floor(s.percent)}%`:`新版本 ${s.version}`;
}
pfDesktop.on.addListener(event=>{if(event.type==='update')showUpdateNotice(event.state);});
pfDesktop.call('update.status').then(showUpdateNotice).catch(()=>{});

// Persist the active section and allow the core's 300 ms form save to finish
// before main navigates this same window. Storage IPC is a final write barrier.
globalThis.pfDesktopBeforeNavigate=async()=>{
 if(page==='console')sessionStorage.setItem('pf-desktop-console-tab',document.querySelector('.tab-btn.active')?.dataset.tab||'accounts');
 document.activeElement?.blur?.();
 await new Promise(resolve=>setTimeout(resolve,350));
 await chrome.storage.local.get('pokefleet_fleet_form');
};
if(page==='console'){
 const selected=sessionStorage.getItem('pf-desktop-console-tab');
 if(['accounts','inventory','import','presets','jobs','fleet'].includes(selected)){
  const restore=()=>{if(document.querySelector('#view-main')?.hidden===false){document.querySelector(`[data-tab="${selected}"]`)?.click();observer.disconnect();clearTimeout(timer);}};
  const observer=new MutationObserver(restore);observer.observe(document.querySelector('#view-main'),{attributes:true,attributeFilter:['hidden']});
  const timer=setTimeout(()=>observer.disconnect(),30000);restore();
 }
}
