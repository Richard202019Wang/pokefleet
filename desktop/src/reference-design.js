import {avatar,mascot} from './pokemon-identity.js';
import {installGuidedPlan} from './guided-plan.js';
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const event=(name,detail)=>document.dispatchEvent(new CustomEvent(name,{detail}));
function decorateHeading(host,species){host?.querySelector('.desktop-page-heading')?.append(mascot(species));}
function installAccounts(){
  const host=$('tab-accounts'),stats=node('div','account-metrics');
  stats.innerHTML='<div><span>账号总数</span><strong data-count="total">—</strong></div><div><span>在线</span><strong data-count="online">—</strong></div><div><span>保留账号</span><strong data-count="kept">—</strong></div><div><span>账号异常</span><strong data-count="abnormal">—</strong></div>';
  host.querySelector('.desktop-page-heading').after(stats);
  const layout=node('div','accounts-workspace'),list=node('section','accounts-list-panel'),side=node('aside','account-inspector');
  layout.append(list,side);stats.after(layout);
  for(const child of [...host.children])if(child!==layout&&child!==stats&&!child.classList.contains('desktop-page-heading')&&child.id!=='focus-bar')list.append(child);
  const filters=node('nav','account-status-filters');filters.setAttribute('aria-label','账号状态筛选');
  for(const [value,label]of [['all','全部'],['online','在线'],['offline','离线'],['abnormal','异常'],['kept','保留号']]){
    const b=node('button',null,label);b.type='button';b.dataset.accountFilter=value;b.setAttribute('aria-pressed',String(value==='all'));
    b.onclick=()=>{for(const x of filters.children)x.setAttribute('aria-pressed',String(x===b));event('pokefleet:account-filter',value);};filters.append(b);
  }
  const filterBar=node('div','account-filter-bar');
  const batchToggle=node('button','btn account-ops-toggle','批量操作');
  batchToggle.type='button';
  batchToggle.setAttribute('aria-expanded','false');
  batchToggle.setAttribute('aria-controls','account-batch-controls');
  batchToggle.onclick=()=>batchToggle.setAttribute('aria-expanded',String(batchToggle.getAttribute('aria-expanded')!=='true'));
  filterBar.append(filters,batchToggle);
  const ops=list.querySelector('.ops'),batch=node('div','account-batch-controls');
  batch.id='account-batch-controls';
  ops.before(filterBar,batch);
  batch.append(ops,$('dispatch-panel'));
  const controls=node('div','account-list-controls');
  const viewport=list.querySelector('#vlist');
  while(list.firstElementChild!==viewport) controls.append(list.firstElementChild);
  list.prepend(controls);
  side.setAttribute('aria-label','账号详情');
  side.innerHTML='<div class="inspector-empty"><h3>账号详情</h3><p>点击账号右侧的详情按钮，查看会话与保留状态。</p></div>';
  side.prepend(mascot(25,'inspector-mascot'));
  const back=node('button','btn inspector-dismiss','← 返回账号列表');
  back.type='button';
  let trigger;
  function closeInspector(){
    side.classList.remove('inspector-visible');
    const target=trigger?.isConnected && trigger.getClientRects().length ? trigger : $('search');
    target.focus({preventScroll:true});
  }
  back.onclick=closeInspector;
  side.prepend(back);
  document.addEventListener('pokefleet:inspect-open',()=>{
    trigger=document.activeElement;
    side.classList.add('inspector-visible');
    if(back.getClientRects().length) back.focus({preventScroll:true});
  });
  host.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !e.defaultPrevented && back.getClientRects().length){
      e.preventDefault();
      closeInspector();
    }
  });
  document.addEventListener('pokefleet:accounts',e=>{
    const d=e.detail;for(const n of stats.querySelectorAll('[data-count]'))n.textContent=d[n.dataset.count]??'—';
    const c=d.inspected;if(!c)return;
    const signature=JSON.stringify(c);if(side.dataset.signature===signature)return;side.dataset.signature=signature;
    for(const child of [...side.children]) if(child!==back) child.remove();
    const title=node('div','inspector-title');title.append(avatar(c.id),node('div',null));title.lastChild.append(node('strong',null,c.username||c.label),node('span','muted',`#${c.index} · ${c.online?'在线':'离线'}`));side.append(title);
    const dl=node('dl','inspector-fields');for(const [k,v]of [['LPM 保存名称',c.label],['游戏账号',c.username],['会话状态',c.session||'未连接'],['账号状态',c.status||'未返回异常'],['冷却',c.cooldown||'无冷却记录'],['保留账号',c.kept?'已保留':'未保留'],['主大号',c.focused?'当前主大号':'未设为主大号']])dl.append(node('dt',null,k),node('dd',null,v||'—'));side.append(dl);
    const actions=node('div','inspector-actions');for(const [action,label]of [['focus','设为主大号'],['keep',c.kept?'管理保留状态':'保留此账号']]){const b=node('button','btn',label);b.type='button';b.onclick=()=>event('pokefleet:account-action',{id:c.id,action});actions.append(b);}side.append(actions,node('p','muted','容量与精灵详情请在仓库中查看。'));
  });
}
function installImport(){
  const host=$('tab-import'),steps=node('nav','import-steps');steps.setAttribute('aria-label','导入步骤');
  for(const [i,t]of ['输入账号','检查内容','导入结果'].entries()){const b=node('button',null);b.type='button';b.dataset.importStep=String(i);b.append(node('span',null,String(i+1)),node('strong',null,t));steps.append(b);}
  host.querySelector('.desktop-page-heading').after(steps);
  const result=node('section','import-result panel');result.id='import-result';result.hidden=true;
  result.innerHTML='<div class="result-heading"><h2>导入结果</h2><button type="button" class="btn" id="import-open-jobs">查看任务与失败明细</button></div><div class="import-result-counts"><span>成功 <b id="import-ok">0</b></span><span>失败 <b id="import-failed">0</b></span><span>待处理 <b id="import-pending">0</b></span></div><p id="import-result-message">尚未启动导入</p><progress id="import-job-progress" max="100" value="0"></progress><p id="import-job-count" class="muted"></p><button type="button" class="btn danger" id="import-job-stop" hidden>停止导入</button><button type="button" class="btn" id="import-job-resume" hidden>续跑</button>';
  host.append(result);let job=null;
  const choose=i=>{host.dataset.importStage=String(i);for(const b of steps.children)b.setAttribute('aria-current',Number(b.dataset.importStep)===i?'step':'false');result.hidden=i!==2;host.querySelector('.import-grid').hidden=i===2;host.querySelector('.import-execution').hidden=i===2;};
  steps.querySelectorAll('button').forEach(b=>b.onclick=()=>choose(Number(b.dataset.importStep)));choose(0);
  const toolbar=node('div','import-stage-actions'),next=node('button','btn primary solid','检查内容 →');next.type='button';next.onclick=()=>choose(1);toolbar.append(next);document.querySelector('.import-left').append(toolbar);
  const back=node('button','btn','← 修改输入');back.type='button';back.onclick=()=>choose(0);document.querySelector('.import-right').append(back);
  $('import-open-jobs').onclick=()=>document.querySelector('#tabs [data-tab="jobs"]').click();
  const control=async(cmd,b)=>{if(!job)return;b.disabled=true;try{const r=await chrome.runtime.sendMessage({cmd,jobId:job.id});if(!r.ok)throw Error(r.error);}catch(e){$('import-result-message').textContent=e.message;}finally{b.disabled=false;}};
  $('import-job-stop').onclick=e=>control('stopJob',e.currentTarget);$('import-job-resume').onclick=e=>control('resumeJob',e.currentTarget);
  document.addEventListener('pokefleet:import-created',()=>choose(2));
  document.addEventListener('pokefleet:import-progress',e=>{
    job=e.detail;if(!job)return;const running=['running','waiting','queued','pending'].includes(job.state);
    $('import-ok').textContent=job.ok??0;$('import-failed').textContent=job.failed??0;$('import-pending').textContent=Math.max(0,(job.total??0)-(job.done??0));
    $('import-result-message').textContent=job.message||({done:'导入已完成',stopped:'导入已停止',error:'导入出现异常'}[job.state]||'正在导入');
    $('import-job-progress').value=job.total?Math.min(100,(job.done??0)/job.total*100):0;$('import-job-count').textContent=`已处理 ${job.done??0} / ${job.total??0} · ${job.id}`;
    $('import-job-stop').hidden=!running;$('import-job-resume').hidden=!['stopped','error'].includes(job.state);
  });
}
function installPlans(){installGuidedPlan();}

function installSettings(){
  const appearance=$('appearance-settings');if(!appearance)return;
  const previews=node('div','theme-preview-grid');
  for(const [mode,title,description]of [['light','日间模式','明亮、清晰的工作台'],['dark','夜间模式','适合夜间与长时间使用'],['system','跟随系统','随设备外观自动切换']]){
    const b=node('button','theme-preview');b.type='button';b.dataset.themeMode=mode;b.innerHTML='<span class="theme-mini"><i></i><span><b></b><em></em><em></em><em></em></span></span>';b.append(node('strong',null,title),node('small',null,description));
    b.onclick=()=>{const picker=$('appearance-mode');picker.value=mode;picker.dispatchEvent(new Event('change',{bubbles:true}));};previews.append(b);
  }
  appearance.querySelector('p').after(previews);
  const prefs=node('div','interface-preferences');prefs.innerHTML='<div><h3>界面密度</h3><div class="density-choices"><button type="button" data-density="comfortable">标准</button><button type="button" data-density="compact">紧凑</button></div></div><label><input type="checkbox" id="interface-reduce-motion"> 减少界面过渡动画</label>';
  appearance.append(prefs);const updatePrefs=()=>{for(const b of prefs.querySelectorAll('[data-density]'))b.setAttribute('aria-pressed',String(b.dataset.density===document.documentElement.dataset.density));$('interface-reduce-motion').checked=document.documentElement.dataset.motion==='reduce';};
  for(const b of prefs.querySelectorAll('[data-density]'))b.onclick=()=>pfAppearance.preferences({density:b.dataset.density});$('interface-reduce-motion').onchange=()=>pfAppearance.preferences({motion:$('interface-reduce-motion').checked?'reduce':'normal'});document.addEventListener('pokefleet:interface',updatePrefs);updatePrefs();const sync=()=>{for(const b of previews.children)b.setAttribute('aria-pressed',String(b.dataset.themeMode===document.documentElement.dataset.appearance));};document.addEventListener('pokefleet:appearance',sync);sync();
}
function installCapacity(){
  const host=$('view-capacity');if(!host)return;
  const configure=()=>{
    if(!$('capacity-kind')||host.dataset.referenceLayout)return;host.dataset.referenceLayout='true';
    const tabs=node('nav','capacity-kind-tabs');tabs.setAttribute('aria-label','容量类型');
    for(const [kind,label,species]of [['pokemon','精灵仓库',25],['item','道具背包',7]]){const b=node('button',null);b.type='button';b.dataset.capacityKind=kind;b.append(mascot(species,'capacity-tab-art'),node('span',null,label));b.onclick=()=>{$('capacity-kind').value=kind;$('capacity-kind').dispatchEvent(new Event('change'));};tabs.append(b);}
    host.querySelector('.capacity-header').after(tabs);
    const layout=node('div','capacity-workspace'),left=node('section','capacity-list-panel'),right=node('aside','capacity-rule-panel');layout.append(left,right);tabs.after(layout);
    const resultPanel=$('capacity-results').closest('.panel');
    for(const child of [...host.children]){
      if([layout,tabs,resultPanel].includes(child)||child.classList.contains('capacity-header'))continue;
      if(child.contains($('capacity-kind'))){child.classList.add('capacity-mode-select');right.append(child);}
      else if(child.classList.contains('capacity-rules')||child.classList.contains('capacity-cleanup')||child.classList.contains('capacity-actions')||child.id==='capacity-message')right.append(child);else left.append(child);
    }
    const summary=node('div','capacity-selected-summary');summary.innerHTML='<h3>待处理 <strong id="capacity-selected-count">0</strong> 个账号</h3><div id="capacity-selected-preview"></div>';
    right.prepend(summary);const help=node('div','capacity-helper');help.append(mascot(7),node('p',null,'先选择账号，再确认本次清理规则。只处理你确认的名单。'));left.append(help);
    const sync=()=>{const kind=$('capacity-kind').value;for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.capacityKind===kind));$('capacity-selected-count').textContent=$('capacity-count').textContent.match(/已选\s*(\d+)/)?.[1]||0;
      const checked=[...$('capacity-rows').querySelectorAll('tr')].filter(r=>r.querySelector('input')?.checked);$('capacity-selected-preview').replaceChildren(...checked.slice(0,3).map(r=>node('p',null,r.querySelector('td:nth-child(2)')?.textContent)));};
    new MutationObserver(sync).observe($('capacity-count'),{childList:true,subtree:true,characterData:true});$('capacity-kind').addEventListener('change',sync);sync();
  };
  configure();if(!host.dataset.referenceLayout){const observer=new MutationObserver(()=>{configure();if(host.dataset.referenceLayout)observer.disconnect();});observer.observe(host,{childList:true});}
}
export function installReferenceDesign(page){
  document.body.classList.add('reference-design');
  if(page==='console'){
    for(const [id,species]of [['run',479],['accounts',25],['import',479],['fleet',133],['presets',151],['jobs',479],['inventory',1]])decorateHeading($('tab-'+id),species);
    installAccounts();installImport();installPlans();
  }
  if(page==='settings'){decorateHeading(document.querySelector('main'),479);installSettings();}
  if(page==='inventory'){
    decorateHeading(document.querySelector('main'),7);installCapacity();document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!document.querySelector('dialog:modal'))document.querySelector('#account-dialog.split-account-dialog[open]')?.close();});
    const names={'item-finder':['道具查找','按道具名称、编号和数量筛选账号。'],heal:['轮换回血','检查完整精灵背包，按需使用复活和治疗道具。'],purchase:['轮换购买','选择账号，用各自的金币购买道具背包扩容。'],training:['批量精灵培养','选择账号与精灵，统一设置进化、强化和目标技能。'],collection:['图鉴与统计','历史图鉴与实际持有，按账号核对。'],accounts:['账号与容量','查库存、看容量，按需要整理道具和备份。'],finder:['精灵查找','从已采集库存中查找目标精灵。'],capacity:['道具与精灵整理','按容量筛选账号，使用保存的规则独立执行。'],backup:['采集与备份','查看采集进度，管理仓库快照与备份。'],scores:['找有价值的号','按收藏指标评分，比较账号并管理名单。'],rosters:['属性战力缺口','按账号查看属性缺口并选择培养目标。']};
    for(const b of document.querySelectorAll('main>nav [data-view]'))b.addEventListener('click',()=>{document.body.dataset.warehouseView=b.dataset.view;const copy=names[b.dataset.view]??names.accounts;const h=document.querySelector('main>.desktop-page-heading');h.querySelector('h1').textContent=copy[0];h.querySelector('p').textContent=copy[1];});
  }
}
