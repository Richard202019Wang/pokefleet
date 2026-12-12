// One compact snapshot per visible LPM. Fetch per-account exceptions only
// while the user is looking at them. Navigation never executes an operation.
function element(tag,text='',cls=''){
 const node=document.createElement(tag);
 if(text!=='')node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
function button(text,action,cls=''){
 const b=element('button',text,cls);
 b.type='button';b.onclick=action;return b;
}
const clock=t=>t?new Date(t).toLocaleTimeString('zh-CN',{hour12:false}):'—';
const sum=(rows,key)=>rows.reduce((n,r)=>n+(Number(r[key])||0),0);
const jobNames={waiting:'等待中',running:'运行中',paused:'暂停',error:'出错',done:'已完成',stopped:'已停止'};
const progress=r=>r.total?'已处理 '+r.done+'/'+r.total+(r.unit?' '+r.unit:''):'';
function activityName(a){
 return a.kind==='dailyGifts'?'每日互动 · 开礼与送礼':a.label;
}
export function summarizeHub(data){
 const {fleets=[],jobs=[],activities=[],issues=[],warnings=[]}=data;
 const activeIds=new Set(fleets.map(f=>f.runId).filter(Boolean));
 const tasks=[...fleets,...jobs,...activities.filter(a=>!activeIds.has(a.runId))].filter(r=>r.active);
 const closing=new Set(Array.isArray(data.closing)?data.closing:[]);
 const rows=[...issues];
 for(const a of activities){
  for(const s of a.sessions||[])if(s.phase==='closing')closing.add(s.cid);
  // A failed or pending batch may not yet have any per-account result.
  if((a.pending||['error','review','paused','verify'].includes(a.state))&&
    !issues.some(r=>r.kind===a.kind&&(!a.listId||!r.listId||a.listId===r.listId))){
   rows.push({kind:a.kind,cid:null,listId:a.listId,groupId:a.groupId,source:activityName(a),
    category:a.state==='error'?'执行异常':'结果待确认',reason:a.reason||a.phase});
  }
 }
 return {tasks,rows,closing:[...closing],warnings:[...warnings,data.activityError].filter(Boolean),
  failed:sum(fleets,'failed')+sum(jobs,'failed'),waiting:sum(fleets,'waiting'),resumed:sum(fleets,'resumed')};
}
function filteredOptions(select,rows,key,title){
 const value=select.value,counts=new Map();
 for(const row of rows)counts.set(row[key],(counts.get(row[key])||0)+1);
 const option=(v,label)=>{const op=element('option',label);op.value=v;return op;};
 select.replaceChildren(option('',title),...[...counts].sort((a,b)=>b[1]-a[1]).map(([v,n])=>option(v,v+' · '+n)));
 if(counts.has(value))select.value=value;
 select.setAttribute('aria-label',title);
}
function download(rows,at){
 const errors=rows.map(r=>({任务:r.source,原因分类:r.category,CID:r.cid??'',账号:r.label||'',说明:r.reason}));
 const blob=new Blob([JSON.stringify({快照时间:new Date(at).toISOString(),异常:errors},null,2)],{type:'application/json;charset=utf-8'});
 const link=element('a');
 link.href=URL.createObjectURL(blob);link.download='PokeFleet-异常汇总-'+at+'.json';link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),5000);
}

export function installTaskHub(sidebar,page){
 if(!window.pfDesktop||document.getElementById('task-hub-bar'))return;
 const css=element('link');css.rel='stylesheet';css.href=new URL('./task-hub.css',import.meta.url).href;document.head.append(css);
 const groupId=new URL(location.href).searchParams.get('group')||'default';
 const footer=page==='console'?document.getElementById('statusbar'):null;
 const bar=element('div');bar.id='task-hub-bar';bar.setAttribute('role','group');bar.setAttribute('aria-label','当前 LPM 任务');
 bar.addEventListener('click',e=>e.stopPropagation()); // The original footer opens batch jobs.
 const slots=button('在线 —',()=>navigate({tab:'run',openSlots:true}),'hub-slots');
 const running=button('任务',()=>open('tasks'));
 const pending=button('',()=>navigate({tab:'run',openSlots:true}),'hub-alert');
 const deferred=button('',()=>open('tasks'));
 const errors=button('异常汇总',()=>open('issues'),'hub-exceptions');
 pending.hidden=deferred.hidden=true;
 bar.append(slots,running,pending,deferred,errors);
 // A full-window LPM uses a native child view and makes the rest of the
 // workspace inert. Put the strip in its own layout there too.
 function dock(){
  const panel=document.body.dataset.lpmMode==='full'&&document.getElementById('desktop-lpm-panel');
  const owner=panel||footer||document.body;
  if(bar.parentNode===owner)return;
  if(bar.dataset.lpmInert){bar.inert=false;delete bar.dataset.lpmInert;}
  if(owner===footer)owner.prepend(bar);else owner.append(bar);
 }
 dock();
 const dockObserver=new window.MutationObserver(dock);
 dockObserver.observe(document.body,{attributes:true,attributeFilter:['data-lpm-mode']});

 const dialog=element('dialog','','task-hub-dialog');dialog.setAttribute('aria-labelledby','task-hub-heading');
 const title=element('h2','当前 LPM 任务');title.id='task-hub-heading';
 const head=element('div','','hub-head'),time=element('span','','hub-time');
 const refresh=button('刷新',()=>load(true)),close=button('关闭',()=>dialog.close());
 head.append(title,time,refresh,close);
 const tabs=element('div','','hub-tabs');
 const tasksTab=button('当前任务',()=>switchTab('tasks')),issuesTab=button('异常汇总',()=>switchTab('issues'));
 tabs.append(tasksTab,issuesTab);
 const note=element('div','','hub-note');note.setAttribute('role','status');
 const filters=element('div','','hub-filters'),source=element('select'),category=element('select'),search=element('input');
 search.type='search';search.placeholder='账号、CID 或说明';search.setAttribute('aria-label',search.placeholder);
 const save=button('导出筛选结果',()=>download(filtered,snapshot.at));
 filters.append(source,category,search,save);
 const list=element('div','','hub-list'),foot=element('div','','hub-foot');
 const prev=button('上一页',()=>{index--;drawRows();}),next=button('下一页',()=>{index++;drawRows();}),count=element('span');
 foot.append(count,prev,next);
 dialog.append(head,tabs,note,filters,list,foot);document.body.append(dialog);
 let mode='tasks',snapshot=null,model=null,filtered=[],index=0,timer,request=0,detailed=false;
 const pageSize=30;
 function paint(){
  const cap=snapshot?.capacity,m=model;
  slots.textContent=cap?'在线 '+cap.online+'/'+cap.max+' · 可用 '+cap.free:'在线 —';
  slots.title=(cap?'名额更新于 '+clock(cap.at)+'，可用数已扣除保留与预留':'名额暂不可用')+'，点击查看名额去向';
  const active=m?.tasks||[],single=active.length===1?active[0]:null;
  const groups=(snapshot?.fleets||[]).filter(r=>r.active&&r.total);
  const summary=single?.total?single.done+'/'+single.total:groups.length?'轮换 '+sum(groups,'done')+'/'+sum(groups,'total'):'';
  running.textContent=m?'运行 '+active.length+(summary?' · '+summary:''):'任务 —';
  running.title=active.map(a=>(a.name||activityName(a))+' '+progress(a)).slice(0,10).join('\n')||'查看当前 LPM 的各组任务';
  pending.hidden=!m?.closing.length;pending.textContent='待释放 '+(m?.closing.length||0);
  deferred.hidden=!m?.waiting&&!m?.resumed;
  deferred.textContent='顺延 '+(m?.waiting||0)+' · 已补上 '+(m?.resumed||0);
  errors.textContent='异常汇总'+(m?.failed?' · 失败 '+m.failed:'');
  errors.title='失败数统计最近各组轮换与批量作业。点击按原因查看各模块异常。';
  errors.classList.toggle('hub-alert',!!m?.failed);
 }
 async function navigate(target){
  try{
   if(document.body.dataset.lpmMode==='full')document.getElementById('lpm-close')?.click();
   await window.pfDesktop.call('overview.navigate',{groupId,...target});
   if(dialog.open)dialog.close();
  }catch(e){
   if(!dialog.open)open('tasks');
   note.textContent='无法打开任务。'+e.message;
  }
 }
 function target(r){
  const to={groupId:r.groupId||groupId,tab:r.kind==='jobs'?'jobs':'run'};
  if(r.kind&&r.kind!=='jobs'&&r.kind!=='fleet'){
   to.activity=r.kind;to.listId=r.listId;to.giftFilter=r.giftFilter;
  }
  return to;
 }
 function line(r,heading,subtitle,extra){
  const article=element('article','','hub-row'),copy=element('div','','hub-copy'),actions=element('div','','hub-actions');
  if(r.cid)article.dataset.pfCid=String(r.cid);
  copy.append(element('strong',heading));
  if(subtitle)copy.append(element('span',subtitle));
  if(extra)copy.append(element('small',extra));
  const to=target(r);
  actions.append(button(r.giftFilter?'核对开礼':'查看任务',()=>navigate(to)));
  if(r.kind==='fleet'&&r.replay&&r.cid&&r.runId){
   const retry=button('补跑名单',()=>navigate({...to,followupRunId:r.runId,cid:r.cid,outcome:r.code}),'hub-primary');
   retry.title='核对该账号的原运行记录，保存名单并预览后再决定是否补跑';
   actions.append(retry);
  }
  article.append(copy,actions);return article;
 }
 function drawTasks(){
  const {fleets=[],jobs=[],activities=[]}=snapshot;
  const cap=snapshot.capacity;
  const capacity=element('div','','hub-summary');
  capacity.append(element('strong',cap?'在线 '+cap.online+' / '+cap.max+'　可用 '+cap.free:'在线名额暂不可用'),
   button('待释放 '+model.closing.length+' · 名额去向',()=>navigate({tab:'run',openSlots:true})));
  list.replaceChildren(capacity);
  const rows=[...fleets.map(r=>({...r,kind:'fleet'})),...activities,...jobs.map(r=>({...r,kind:'jobs',state:jobNames[r.state]||r.state}))];
  rows.sort((a,b)=>Number(b.active)-Number(a.active));
  for(const r of rows){
   const ids=(r.waitingIds||[]).join('、');
   const detail=[progress(r),r.failed?'失败 '+r.failed:'',r.pending?'待核对 '+r.pending:'',
    r.waiting||r.resumed?'顺延 '+r.waiting+' · 已补上 '+r.resumed:'',ids?'等待 CID '+ids+(r.waiting>20?'…':''):''].filter(Boolean);
   list.append(line(r,(r.name||activityName(r))+'　'+(r.phase||r.state),detail.join(' · '),r.reason));
  }
  if(!rows.length)list.append(element('p','当前没有运行中的任务。','hub-empty'));
 }
 function drawRows(){
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
  index=Math.min(Math.max(0,index),pages-1);
  list.replaceChildren();
  for(const r of filtered.slice(index*pageSize,(index+1)*pageSize)){
   const title=[r.category,r.label,r.cid?'CID '+r.cid:''].filter(Boolean).join(' · ');
   list.append(line(r,title,r.source,r.reason));
  }
  if(!filtered.length)list.append(element('p',model.rows.length?'没有符合条件的异常。':'当前可读的任务记录中没有异常。','hub-empty'));
  count.textContent='共 '+filtered.length+' 条 · '+(index+1)+' / '+pages+' 页';
  prev.disabled=index===0;next.disabled=index===pages-1;save.disabled=!filtered.length;
  list.scrollTop=0;
 }
 function filter(){
  const q=search.value.trim().toLowerCase();
  filtered=model.rows.filter(r=>(!category.value||r.category===category.value)&&(!source.value||r.source===source.value)&&
   (!q||[r.label,r.cid,r.reason].join(' ').toLowerCase().includes(q)));
  index=0;drawRows();
 }
 category.onchange=source.onchange=search.oninput=filter;
 function draw(){
  const issues=mode==='issues';
  tasksTab.setAttribute('aria-pressed',String(!issues));issuesTab.setAttribute('aria-pressed',String(issues));
  time.textContent=snapshot?'更新于 '+clock(snapshot.at):'';
  filters.hidden=foot.hidden=!issues||!detailed;
  list.replaceChildren();
  if(!detailed)return;
  note.textContent=model.warnings.join(' ');
  if(issues){
   filteredOptions(source,model.rows,'source','全部任务');filteredOptions(category,model.rows,'category','全部原因');
   filter();
  }else drawTasks();
  list.scrollTop=0;
 }
 function open(tab){
  const first=!dialog.open;
  mode=tab;
  if(first){
   detailed=false;clearTimeout(timer);
   source.value=category.value=search.value='';
   dialog.showModal();
  }
  draw();
  if(first)load(false);
 }
 function schedule(){
  clearTimeout(timer);
  if(!document.hidden&&!dialog.open)timer=setTimeout(()=>load(false),15000);
 }
 async function load(force){
  clearTimeout(timer);
  if(document.hidden&&!dialog.open)return;
  const seq=++request,visible=dialog.open;
  const details=visible&&mode==='issues';
  if(visible){
   note.textContent='正在读取当前 LPM 任务…';refresh.disabled=true;
   detailed=false;draw();
  }
  try{
   const data=await window.pfDesktop.call('overview.taskHub',{details,force});
   if(seq!==request)return;
   snapshot=data;model=summarizeHub(data);paint();
   if(visible&&dialog.open){detailed=true;draw();}
  }catch(e){
   if(seq!==request)return;
   model=snapshot=null;paint();
   if(dialog.open){draw();note.textContent='任务状态读取失败，请刷新。'+e.message;}
  }finally{
   if(seq===request){refresh.disabled=false;schedule();}
  }
 }
 function switchTab(next){
  if(next===mode)return;
  mode=next;load(false);
 }
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  request++;detailed=false;filtered=[];model=null;snapshot=null;list.replaceChildren();schedule();
 });
 document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(!document.hidden&&!dialog.open)load(false);
 });
 window.addEventListener('pagehide',()=>{clearTimeout(timer);dockObserver.disconnect();request++;});
 load(false);
}
