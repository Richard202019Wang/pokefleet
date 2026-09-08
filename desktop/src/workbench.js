import { installLiveDashboard, installWarehouseConsole } from './live-dashboard.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
const tabs = { run:'运行', jobs:'运行', fleet:'方案', presets:'方案', accounts:'账号', import:'账号', inventory:'账号' };
export function installWorkbench() {
  // Move the existing controls, preserving IDs, event handlers and form serialization.
  const form=$('fleet-form'), host=$('tab-fleet'), original=[...form.children];
  const heading=el('div','desktop-page-heading');heading.innerHTML='<div><span class="eyebrow">WORKSPACE / PLANS</span><h1>轮换方案</h1><p>账号 · 编队 · 任务 · 收队</p></div>';
  host.prepend(heading);
  const run=el('section','tab workbench-run');run.id='tab-run';run.hidden=true;
  run.innerHTML='<div class="desktop-page-heading"><div><span class="eyebrow">WORKSPACE / RUN</span><h1>运行中心</h1><p>当前工作组 · 实时进度</p></div><div class="heading-actions"><button id="run-edit" class="btn">编辑方案</button><button id="run-stop" class="btn danger" disabled>停止本组</button></div></div><div id="run-empty" class="run-welcome"><div class="run-welcome-icon" aria-hidden="true">↗</div><h2>准备好下一轮</h2><p>从方案开始，确认账号范围和任务。每个分组的进度都会显示在这里。</p><button id="run-create" class="btn primary solid">前往方案</button></div><div id="run-current"></div><section id="run-recent" class="workbench-card"><h2>已保存的方案</h2><p class="muted">载入到草稿后检查，再决定何时启动。</p><div id="run-recent-list"></div></section>';
  $('view-main').append(run);
  const runTab=el('button','tab-btn','运行');runTab.dataset.tab='run';$('tabs').prepend(runTab);
  $('run-current').append($('fleet-status'));
  const stamp=el('details');stamp.id='fleet-stamp-progress';stamp.hidden=true;stamp.innerHTML='<summary id="fleet-stamp-progress-title">集章进度</summary><div id="fleet-stamp-progress-rows"></div>';$('fleet-status').append(stamp);
  const go=tab=>document.querySelector(`#tabs [data-tab="${tab}"]`)?.click();
  $('run-edit').onclick=$('run-create').onclick=()=>go('fleet');$('run-stop').onclick=()=>$('btn-fleet-stop').click();
  const subnav=el('nav','workbench-subnav');subnav.setAttribute('aria-label','当前工作区页面');$('confirm-bar').before(subnav);
  const updateTabs=name=>{
    document.body.dataset.consoleView=name;
    const entries=tabs[name]==='运行'?[['run','总览'],['jobs','任务与日志']]:tabs[name]==='方案'?[['fleet','轮换方案'],['presets','预设库']]:[['accounts','账号列表'],['import','批量导入'],['inventory','采集概览']];
    subnav.replaceChildren(...entries.map(([key,label])=>{const b=el('button',null,label);b.type='button';b.dataset.workbenchTab=key;b.setAttribute('aria-current',key===name?'page':'false');b.onclick=()=>go(key);return b;}));
    for(const button of document.querySelectorAll('.desktop-navigation [data-console]'))button.toggleAttribute('aria-current',tabs[button.dataset.console]===tabs[name]);
    for(const button of document.querySelectorAll('.desktop-navigation [aria-current]'))button.setAttribute('aria-current','page');
    const title=document.querySelector('.desktop-console-title');if(title)title.textContent=tabs[name]||'运行';
  };
  document.addEventListener('pokefleet:tab',event=>updateTabs(event.detail));
  const sections={}, stepbar=el('nav','plan-steps');stepbar.setAttribute('aria-label','方案设置步骤');
  const workspace=el('div','plan-workspace'), content=el('div','plan-content'), summary=el('aside','plan-summary workbench-card');
  summary.innerHTML='<span class="eyebrow">DRAFT SUMMARY</span><h2>本页概览</h2><dl id="plan-summary-list"></dl><p>修改会保存在草稿中。运行中的批次沿用启动时的配置。</p><button id="plan-summary-check" class="btn primary solid">检查并启动</button>';
  const stepLabels={accounts:['01','账号范围','选哪些账号、每批多少个'],formation:['02','编队与角色','车头、大号互动与独立小号'],tasks:['03','任务与配置','开启任务，安排执行顺序'],finish:['04','结束规则','完成条件、时间上限与异常处理']};
  for(const [key,[num,title,description]] of Object.entries(stepLabels)){
    const button=el('button');button.type='button';button.dataset.planStep=key;button.innerHTML=`<span>${num}</span><b>${title}</b>`;
    stepbar.append(button);const section=el('section','plan-step');section.dataset.planPanel=key;section.id='plan-'+key;section.hidden=key!=='accounts';
    const h=el('div','plan-step-heading');h.append(el('h2',null,title),el('p','muted',description));section.append(h);content.append(section);sections[key]=section;
    button.onclick=()=>{for(const [name,node]of Object.entries(sections))node.hidden=name!==key;for(const b of stepbar.children)b.setAttribute('aria-selected',String(b===button));sessionStorage.setItem('pf-plan-step',key);};button.setAttribute('aria-selected',String(key==='accounts'));
  }
  workspace.append(content,summary);
  const cards={};
  const card=(key,parent,title,description)=>{const box=el('section','workbench-card');box.id=key;box.append(el('h3',null,title));if(description)box.append(el('p','card-description',description));parent.append(box);cards[key]=box;return box;};
  const pool=card('plan-pool',sections.accounts,'账号范围','正序和倒序只改变账号的执行顺序。');
  const batch=card('plan-batch',sections.accounts,'每批数量与会话名额');batch.classList.add('desktop-batch-settings');
  const onboarding=card('plan-onboarding',sections.accounts,'新号初始化');
  const roles=card('plan-roles',sections.formation,'编队模式');
  const anchors=card('plan-anchors',sections.formation,'主大号与副大号','两个角色各自保存任务和配置；与小号方案分别管理。');
  const solo=card('plan-solo',sections.formation,'独立小号');
  const leader=card('plan-leader',sections.formation,'车头独立方案');
  const coord=card('plan-coordinates',sections.formation,'坐标安排');
  const tasks=card('plan-task-card',sections.tasks,'本页任务','开关选择任务，箭头调整实际启动顺序。');
  const search=el('input');search.id='plan-task-search';search.type='search';search.dataset.fleetTransient='1';search.placeholder='查找任务…';search.setAttribute('aria-label','查找任务');tasks.append(search);
  search.oninput=()=>{for(const row of $('fleet-tasks').children)row.classList.toggle('task-search-hidden',!row.textContent.toLowerCase().includes(search.value.toLowerCase().trim()));};
  const source=card('plan-source',sections.tasks,'任务配置来源');
  const stamps=card('plan-stamps',sections.tasks,'集章','领取奖励与盖满站点是两种目标；请按需要选择。');
  const research=card('plan-research',sections.tasks,'研究任务');
  const timing=card('plan-timing',sections.finish,'时间上限与节奏','集章按完成状态运行时，这里的挂机时长是上限。');
  const battle=card('plan-battle',sections.finish,'Raid / Max 收队');timing.before(battle);
  const failure=card('plan-failure',sections.finish,'异常与无人值守');
  const windowCard=card('plan-window',sections.finish,'执行时段');
  let previous=tasks;
  const has=(node,id)=>node.id===id||!!node.querySelector('#'+id);
  for(const node of original){
    if(node.classList.contains('scheme-bar')||node.id==='fleet-symbiosis-box'||node.id==='config-assistant'||node.classList.contains('fleet-actions'))continue;
    let target;
    if(has(node,'fleet-pool-selected-n')||has(node,'fleet-range-from')||has(node,'fleet-lookup-q'))target=pool;
    else if(has(node,'fleet-batch-size'))target=batch;
    else if(has(node,'fleet-soak-min'))target=timing;
    else if(has(node,'fleet-tether')){target=roles;const early=$('fleet-early-exit').closest('label');timing.append(early);}
    else if(has(node,'fleet-battle-controls'))target=battle;
    else if(has(node,'fleet-solo-on')||node.id==='fleet-solo-box')target=solo;
    else if(node.id==='fleet-leader-plan-wrap')target=leader;
    else if(has(node,'fleet-anchor-1')||has(node,'fleet-anchor-hint')||has(node,'fleet-anchor-own')||node.id==='fleet-anchor-task-box')target=anchors;
    else if(has(node,'fleet-onboard')||node.id==='fleet-onboard-hint-row')target=onboarding;
    else if(has(node,'fleet-special-research'))target=research;
    else if(node.id==='fleet-candy-addon'){sections.tasks.append(node);previous=tasks;continue;}
    else if(node.id.startsWith('fleet-stamp-'))target=stamps;
    else if(has(node,'fleet-window-on')||node.id==='fleet-window-box')target=windowCard;
    else if(has(node,'fleet-coord-on')||node.id==='fleet-coord-box')target=coord;
    else if(node.id==='fleet-recovery-settings'||node.querySelector('[name="fleet-onfail"]'))target=failure;
    else if(node.id==='fleet-tasks'||node.classList.contains('fleet-sub'))target=tasks;
    else if(node.querySelector('[name="fleet-cfg-src"]')||node.id==='fleet-preset-rows'||has(node,'fleet-preset-page'))target=source;
    else target=previous;
    target.append(node);previous=target;
  }
  const sym=$('fleet-symbiosis-box'), compact=el('details','fleet-sym-box');compact.id=sym.id;
  const symSummary=el('summary','sym-summary'), enable=$('fleet-sym-enabled').closest('label');
  symSummary.append(el('strong',null,'共生任务页'),el('span','muted','按页顺序执行'),enable);compact.append(symSummary);
  const oldTitle=sym.querySelector('.section-head');oldTitle?.remove();
  compact.append(...sym.childNodes);sym.replaceWith(compact);
  $('fleet-sym-enabled').addEventListener('change',()=>{compact.open=$('fleet-sym-enabled').checked;});
  const actions=form.querySelector('.fleet-actions');
  const footer=el('span','plan-footer-summary');footer.id='plan-footer-summary';actions.prepend(footer);
  form.insertBefore(stepbar,actions);form.insertBefore(workspace,actions);
  // Navigation and actions own real space outside the only scrolling region.
  // No negative sticky offsets and no scroll-under controls.
  const scroll=el('div','plan-scroll');scroll.id='plan-scroll';
  for(const child of [...form.children])if(child!==stepbar&&child!==actions)scroll.append(child);
  form.replaceChildren(stepbar,scroll,actions);
  $('plan-summary-check').onclick=()=>$('btn-fleet-start').click();
  const saved=sessionStorage.getItem('pf-plan-step');stepbar.querySelector(`[data-plan-step="${saved}"]`)?.click();
  const updateSummary=()=>{
    const symEnabled=String($('fleet-sym-enabled').checked);
    if(compact.dataset.enabled!==symEnabled){compact.dataset.enabled=symEnabled;compact.open=symEnabled==='true';}
    const taskNames=[...$('fleet-tasks').querySelectorAll('input:checked')].map(i=>i.closest('label').textContent.trim());
    const selected=n=>$(n)?.selectedOptions?.[0]?.textContent||'—';
    const poolMode=document.querySelector('[name="fleet-pool"]:checked')?.value;
    const data=[['账号',poolMode==='range'?`第 ${$('fleet-range-from').value}–${$('fleet-range-to').value} 个`:poolMode==='selected'?`选中 ${$('fleet-pool-selected-n').textContent} 个`:'全部非保留账号'],['顺序',selected('fleet-account-order')],['每批',`${$('fleet-batch-size').value} 个${$('fleet-auto-size').checked?' · 智能批量':''}`],['编队',$('fleet-tether').checked?'车头带队':'逐号独立'],['任务',taskNames.join(' → ')||'尚未开启'],['运行上限',`${$('fleet-soak-min').value} 分钟`]];
    const signature=JSON.stringify(data);if(summary.dataset.signature!==signature){summary.dataset.signature=signature;$('plan-summary-list').replaceChildren(...data.flatMap(([key,value])=>[el('dt',null,key),el('dd',null,value)]));}
    $('plan-footer-summary').textContent=`${data[0][1]} · ${data[1][1]} · ${taskNames.length} 个通用任务`;
    $('plan-summary-check').disabled=$('btn-fleet-start').disabled;
    $('run-stop').disabled=$('btn-fleet-stop').disabled;
    $('run-empty').hidden=!$('fleet-status').hidden;
    const options=[...$('scheme-select').options].filter(o=>o.value);
    const sig=JSON.stringify(options.map(o=>[o.value,o.textContent]));
    if($('run-recent-list').dataset.signature!==sig){$('run-recent-list').dataset.signature=sig;$('run-recent-list').replaceChildren(...options.slice(0,6).map(o=>{const button=el('button','recent-plan',o.textContent);button.type='button';button.onclick=()=>{go('fleet');$('scheme-select').value=o.value;$('scheme-select').dispatchEvent(new Event('change',{bubbles:true}));$('scheme-load').click();};return button;}));if(!options.length)$('run-recent-list').append(el('p','muted','保存第一份方案后，会出现在这里。'));}
  };
  form.addEventListener('input',updateSummary);form.addEventListener('change',updateSummary);
  setInterval(()=>{if(!document.hidden)updateSummary();},1000);
  updateSummary();updateTabs('run');
  installLiveDashboard();
  return { go };
}

export function finishWorkbenchSetup(){
  const groups=$('desktop-groups');if(groups){const fold=el('details','run-group-management');fold.id='run-group-management';fold.append(el('summary',null,'管理车头分组与固定名额'),groups);$('run-current').after(fold);}
}

export function organizeSettings(){
  const main=document.querySelector('main'),grid=document.querySelector('.settings-grid');if(!grid)return;
  const navigation=el('nav','settings-tabs');navigation.setAttribute('aria-label','桌面设置分类');grid.before(navigation);
  const categories={general:['外观与运行',[]],spaces:['LPM 账号',[]],backup:['备份与恢复',[]],update:['软件更新',[]]};
  for(const section of grid.children){const title=section.querySelector('h2')?.textContent||'';const key=section.id==='software-update'?'update':section.id==='lpm-spaces'?'spaces':/备份|迁移|Drive/.test(title)?'backup':'general';categories[key][1].push(section);}
  const appearance=el('section');appearance.id='appearance-settings';appearance.innerHTML='<h2>外观</h2><p>选择明亮、深色，或跟随系统。控制台和独立仓库窗口会一起切换。</p><label for="appearance-mode">显示模式</label><select id="appearance-mode"><option value="system">跟随系统</option><option value="light">明亮</option><option value="dark">深色</option></select>';
  grid.prepend(appearance);categories.general[1].unshift(appearance);
  const select=key=>{for(const [name,[,nodes]]of Object.entries(categories))for(const node of nodes)node.hidden=name!==key;for(const button of navigation.children)button.setAttribute('aria-current',button.dataset.settingsTab===key?'page':'false');sessionStorage.setItem('pf-settings-tab',key);main.scrollTop=0;};
  for(const [key,[label]]of Object.entries(categories)){const button=el('button',null,label);button.type='button';button.dataset.settingsTab=key;button.onclick=()=>select(key);navigation.append(button);}
  select(sessionStorage.getItem('pf-settings-tab')||'general');
}

export function organizeWarehouse(){
  const main=document.querySelector('main');
  const heading=el('div','desktop-page-heading');heading.innerHTML='<div><span class="eyebrow">WORKSPACE / INVENTORY</span><h1>仓库中心</h1><p>查库存、看容量，按需要整理道具和备份。</p></div>';
  main.prepend(heading);
  installWarehouseConsole();
  for(const [view,label]of [['accounts','账号与容量'],['finder','精灵查找'],['capacity','道具整理'],['backup','备份与存储']])document.querySelector(`[data-view="${view}"]`).textContent=label;
  const filters=document.querySelector('.finder-filters');
  if(filters){
    const primary=el('div','finder-primary'),advanced=el('details','finder-advanced');advanced.append(el('summary',null,'更多筛选 · 属性、形态与 PvP'));const rows=el('div','finder-filter-grid');advanced.append(rows);
    for(const node of [...filters.children])if(['finder-query','finder-run'].includes(node.id))primary.append(node);else rows.append(node);
    filters.append(primary,advanced);
  }
  for(const button of document.querySelectorAll('main > nav .nav'))button.addEventListener('click',()=>sessionStorage.setItem('pf-warehouse-view',button.dataset.view));
  // Core listeners are installed after this module; restore once they are ready.
  addEventListener('load',()=>document.querySelector(`main > nav [data-view="${sessionStorage.getItem('pf-warehouse-view')||'accounts'}"]`)?.click());
}

// Move static, lengthy help behind disclosures; live messages and confirmations stay visible.
export function compactExplanations(root=document){
  for(const box of root.querySelectorAll('.workbench-card,.settings-grid>section,.desktop-inventory .panel')){
    const paragraphs=[...box.querySelectorAll(':scope > p')].filter(p=>!p.id&&!p.querySelector('input,button,a,select')&&p.textContent.length>65);
    if(!paragraphs.length)continue;
    const detail=el('details','control-help');detail.append(el('summary',null,'使用说明'));box.append(detail);paragraphs.forEach(p=>detail.append(p));
  }
}
