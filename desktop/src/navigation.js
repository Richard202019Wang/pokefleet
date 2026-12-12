import {installWorkspaceLayout} from './workspace-layout.js';
import {openIndependent,installIndependent,INDEPENDENT_GROUP} from './independent.js';
import {installObservability} from './observability.js';
import './renderer-adapter.js';
import { installReferenceDesign } from './reference-design.js';
import { installWorkspaces } from './workspaces.js';
import { installWorkbench, finishWorkbenchSetup, organizeSettings, organizeWarehouse, compactExplanations } from './workbench.js';
import { bindAppearance } from './appearance.js';
import { installUtilityToolbar } from './utility-toolbar.js';
import { icon } from './ui-icons.js';
import { installLpmPanel } from './lpm-panel.js';

const page = document.body.dataset.desktopPage;
const detachedInventory = new URL(location.href).searchParams.get('detached') === 'inventory';
const icons = {
  console: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  inventory: '<path d="m3 7 9-4 9 4v10l-9 4-9-4Z"/><path d="m3 7 9 4 9-4M12 11v10M7.5 5l9 4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>'
};
icons.plans='<path d="M6 3h12v18H6zM9 7h6M9 11h6M9 15h4"/>';icons.accounts='<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>';
icons.training='<path d="M12 3v18M3 12h18M6 6l12 12M18 6 6 18"/>';
icons.heal='<path d="M8 3h8v5h5v8h-5v5H8v-5H3V8h5z"/>';
icons.purchase='<path d="M3 4h2l2.3 11h11.8l2-8H6"/><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/>';
icons.activities='<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18m-13 4h3"/>';
icons.rename='<path d="M4 20h16M4 16v-4L15 1l4 4L8 16H4zM12 4l4 4"/>';
icons.independent='<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 12-5M18 10v10m-4-4 4 4 4-4"/>';
icons.daily='<rect x="3" y="8" width="18" height="5" rx="1.5"/><path d="M5 13v8h14v-8M12 8v13M12 8H8a3 3 0 1 1 3-3l1 3Zm0 0h4a3 3 0 1 0-3-3l-1 3Z"/>';
icons.console='<path d="M3 12h4l3-8 4 16 3-8h4"/>';
const labels = { console: '运行', plans:'方案', independent:'独立小号', daily:'每日互动', accounts:'账号', rename:'批量改名', inventory: '仓库', training:'精灵培养', purchase:'轮换购买',heal:'轮换回血', activities:'活动资讯', settings: '桌面设置' };
const consoleTabs={console:'run',plans:'fleet',accounts:'accounts'};
const sidebar = document.createElement('aside');
sidebar.className = 'desktop-sidebar';
sidebar.innerHTML = `<div class="desktop-brand"><span class="desktop-brand-mark" aria-hidden="true">P</span><div><strong>PokeFleet</strong><span>DESKTOP</span></div></div>
  <div class="desktop-nav-label">工作空间</div>
  <nav class="desktop-navigation" aria-label="桌面导航">${Object.entries(labels).map(([key, label]) => `<button type="button" data-open="${key}"${consoleTabs[key]?` data-console="${consoleTabs[key]}"`:""}${key === page ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg><span>${label}</span></button>`).join('')}</nav>
  <div class="desktop-sidebar-bottom"><div class="desktop-engine"><i aria-hidden="true"></i><span id="desktop-engine-state">正在连接后台</span></div><p>关闭窗口后继续运行<br>退出请使用应用菜单</p><span id="desktop-version">PokeFleet Desktop</span></div>`;
document.body.prepend(sidebar);
sidebar.querySelector('.desktop-brand-mark').innerHTML=icon('ball');
document.querySelectorAll('[data-open]').forEach(button => button.addEventListener('click', () => {
  if(button.dataset.open==='daily'){
    const daily=document.getElementById('run-daily-interaction');
    if(daily)daily.click();
    else pfDesktop.call('overview.navigate',{activity:'dailyGifts',tab:'run',groupId:new URL(location.href).searchParams.get('group')||'default'}).catch(error=>alert(error.message));
    return;
  }
  if(button.dataset.open==='activities'){if(page!=='activities')pfDesktop.call('open',{url:new URL('/activities.html',location.href).href}).catch(error=>alert(error.message));return;}
  if(button.dataset.open==='independent'){void openIndependent();return;}
  if(['console','plans'].includes(button.dataset.open)&&new URL(location.href).searchParams.get('group')===INDEPENDENT_GROUP){sessionStorage.setItem('pf-desktop-console-tab',button.dataset.open==='plans'?'fleet':'run');pfDesktop.call('groups.select',{id:'default'}).catch(error=>alert(error.message));return;}
  if(button.dataset.open==='rename'){pfDesktop.call('open',{url:new URL('/core/rename/index.html',location.href).href}).catch(error=>{document.querySelector('#desktop-engine-state').textContent=error.message;});return;}
  if(['training','purchase','heal'].includes(button.dataset.open)){
    const view=button.dataset.open;
    if(page==='inventory'){document.querySelector('[data-view='+view+']')?.click();location.hash=view;}
    else pfDesktop.call('open',{url:new URL('/core/inventory/dashboard.html#'+view,location.href).href}).catch(error=>{document.querySelector('#desktop-engine-state').textContent=error.message;});
    return;
  }
  if(button.dataset.open==='inventory'&&page==='inventory'){document.querySelector('[data-view=accounts]')?.click();location.hash='';return;}
  const tab=consoleTabs[button.dataset.open];
  if(tab&&page==='console'){document.querySelector(`#tabs [data-tab="${tab}"]`)?.click();return;}
  if(tab)sessionStorage.setItem('pf-desktop-console-tab',tab);
  if(button.dataset.open==='settings'){
    if(page==='settings'){document.querySelector('[data-settings-tab=general]')?.click();return;}
    sessionStorage.setItem('pf-settings-tab','general');
  }
  if(button.closest('.desktop-navigation')&&button.dataset.open===page)return;
  pfDesktop.open(tab?'console':button.dataset.open).catch(error => { document.querySelector('#desktop-engine-state').textContent = error.message; });
}));
const settingsButton=sidebar.querySelector('[data-open="settings"]');sidebar.querySelector('.desktop-sidebar-bottom').prepend(settingsButton);
settingsButton.classList.add('desktop-settings-link');

if (page === 'console') {
  document.querySelector('#app-title').innerHTML = '<span class="desktop-console-title">控制台</span><span class="desktop-login-title">PokeFleet Desktop</span>';
  document.querySelector('[data-tab="inventory"]').textContent = '仓库概览';
  const login = document.querySelector('#login-form');
  login.querySelector('h2').textContent = '登录你的工作空间';
  login.querySelector('p').textContent = '使用 LivePokemap 站点账号继续';
  const mark = document.createElement('span');
  mark.className = 'desktop-login-mark'; mark.innerHTML = icon('ball'); mark.setAttribute('aria-hidden', 'true'); login.prepend(mark);
  const note = document.createElement('p'); note.className = 'desktop-login-note'; note.textContent = '登录信息加密保存在本机'; login.append(note);
  for (const [id, name] of [['btn-diag', '诊断'], ['btn-notify', '登录与通知']]) {
    const button = document.querySelector('#' + id); button.textContent = name; button.classList.add('desktop-text-action');
  }
  installWorkbench();
  installUtilityToolbar();
}
if(page==='inventory')organizeWarehouse();
if (page === 'inventory' || page === 'console') {
const separate = document.createElement('button');
separate.id = 'desktop-inventory-window'; separate.type = 'button'; separate.className = 'warehouse-window-action';
separate.innerHTML = icon('window');
const separateLabel = document.createElement('span');separateLabel.textContent = detachedInventory ? '返回控制台' : '在新窗口打开';separate.append(separateLabel);
separate.title = detachedInventory ? '打开此 LPM 的控制台，保留本仓库窗口' : '与控制台并排查看；重复点击会回到已打开的仓库';
const windowHeading = document.querySelector(page === 'inventory' ? 'main > .desktop-page-heading' : '#tab-inventory .desktop-page-heading');
const windowActions = windowHeading.querySelector('.heading-actions') || windowHeading;windowActions.append(separate);
separate.addEventListener('click', () => (detachedInventory ? pfDesktop.open('console') : pfDesktop.call('inventory.openWindow')).catch(error => { document.querySelector('#desktop-engine-state').textContent = error.message; }));
}
installWorkspaces(sidebar, page);
if(page==='console'){finishWorkbenchSetup();installIndependent();}
if(page==='settings')organizeSettings();
installReferenceDesign(page);
compactExplanations();
bindAppearance();
installLpmPanel(sidebar,{detached:detachedInventory});
installObservability(sidebar,page);
installWorkspaceLayout(sidebar);

async function refreshDesktopStatus() {
  try {
    const status = await pfDesktop.call('desktop.status'); document.querySelector('#desktop-version').textContent = `Desktop ${status.version}`;
    document.querySelector('#desktop-engine-state').textContent = status.ready ? '后台已就绪' : '后台正在启动'; sidebar.dataset.ready = String(status.ready);
  } catch { document.querySelector('#desktop-engine-state').textContent = '后台暂未连接'; sidebar.dataset.ready = 'false'; }
}
void refreshDesktopStatus(); setInterval(refreshDesktopStatus, 15000);

const updateNotice=document.createElement('button');updateNotice.id='desktop-update-notice';updateNotice.hidden=true;
sidebar.querySelector('.desktop-sidebar-bottom').prepend(updateNotice);
updateNotice.addEventListener('click',()=>{sessionStorage.setItem('pf-settings-tab','update');pfDesktop.open('settings');});
function showUpdateNotice(s){
 updateNotice.hidden=!s.version;
 updateNotice.textContent=s.phase==='downloaded'?(s.manualInstall?'更新已下载 · 打开 DMG':'更新已下载 · 重启安装'):s.phase==='downloading'?`更新下载中 ${Math.floor(s.percent)}%`:`新版本 ${s.version}`;
}
pfDesktop.on.addListener(event=>{if(event.type==='update')showUpdateNotice(event.state);});
pfDesktop.call('update.status').then(showUpdateNotice).catch(()=>{});

// Persist the active section and allow the core's 300 ms form save to finish
// before main navigates this same window. Storage IPC is a final write barrier.
globalThis.pfDesktopBeforeNavigate=async()=>{
 if(page==='console')sessionStorage.setItem('pf-desktop-console-tab',document.querySelector('.tab-btn.active')?.dataset.tab||'run');
 document.activeElement?.blur?.();
 await new Promise(resolve=>setTimeout(resolve,350));
 await chrome.storage.local.get('pokefleet_fleet_form');
};
if(page==='console'){
 const selected=sessionStorage.getItem('pf-desktop-console-tab')||'run';
 if(['run','accounts','inventory','import','presets','jobs','fleet'].includes(selected)){
  const restore=()=>{if(document.querySelector('#view-main')?.hidden===false){document.querySelector(`[data-tab="${selected}"]`)?.click();observer.disconnect();clearTimeout(timer);}};
  const observer=new MutationObserver(restore);observer.observe(document.querySelector('#view-main'),{attributes:true,attributeFilter:['hidden']});
  const timer=setTimeout(()=>observer.disconnect(),30000);restore();
 }
}

if(page==='inventory'){
  const sections=['training','purchase','heal'];
  const syncWarehouseNav=()=>{
    const view=sections.find(key=>document.querySelector('#view-'+key)?.hidden===false)||'inventory';
    const title=document.querySelector('.topbar .subtitle');
    if(title)title.textContent={inventory:'仓库中心',training:'批量精灵培养',purchase:'轮换购买',heal:'轮换回血'}[view];
    for(const key of [...sections,'inventory']){
      const button=sidebar.querySelector('[data-open='+key+']');
      if(key===view)button?.setAttribute('aria-current','page');else button?.removeAttribute('aria-current');
    }
  };
  const observer=new MutationObserver(syncWarehouseNav);
  for(const key of sections)observer.observe(document.querySelector('#view-'+key),{attributes:true,attributeFilter:['hidden']});
  syncWarehouseNav();
}

