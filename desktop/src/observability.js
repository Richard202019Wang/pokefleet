import {syncOverviewRows} from './overview-rows.js';
const node=(tag,cls,text='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
export function duration(ms){if(ms==null||!Number.isFinite(ms))return '—';const sec=Math.max(0,Math.round(ms/1000));return sec<60?sec+' 秒':sec<3600?Math.floor(sec/60)+' 分 '+sec%60+' 秒':Math.floor(sec/3600)+' 小时 '+Math.floor(sec%3600/60)+' 分';}
const clock=at=>at?new Date(at).toLocaleTimeString([],{hour12:false}):'尚无成功读取';
const eta=t=>t?.estimate?duration(t.estimate.lowMs)+'–'+duration(t.estimate.highMs):t?.reason??'开始运行后统计';
function runtimeText(r){return [r.reason,r.since?'此阶段已持续 '+duration(Date.now()-r.since):'',r.nextAt?'下次检查 '+clock(r.nextAt):'',r.lastReadAt?'最近成功读取 '+clock(r.lastReadAt):'尚无成功读取记录'].filter(Boolean).join(' · ');}
export function installObservability(sidebar,page){
 const nav=node('button','overview-nav');nav.type='button';nav.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>全部 LPM 总览</span>';nav.id='desktop-overview';sidebar.querySelector('.desktop-navigation').prepend(nav);
 let dialog,content,feedback,stats,filter,search,last=null,current=null,busy=false,runtimePanel,activityPanel,runtimeKey,profile=null,group=new URL(location.href).searchParams.get('group')??'default';
 pfDesktop.call('desktop.status').then(s=>{profile=s.profile;}).catch(()=>{});
 async function navigate(target){
   try{await pfDesktop.call('overview.navigate',target);if(dialog?.open)dialog.close();}
   catch(e){if(dialog?.open)feedback.textContent=e.message;else if(activityPanel){let error=activityPanel.querySelector('[role=status]');if(!error){error=node('p','overview-reason');error.setAttribute('role','status');activityPanel.prepend(error);}error.textContent=e.message;}}
 }
 function action(label,target){const b=node('button','btn ghost tiny',label),key=JSON.stringify(target);b.type='button';b.dataset.overviewAction=key;b.onclick=()=>void navigate(target);return b;}
 function runningCount(s){return s.groups.filter(g=>!['idle','ended'].includes(g.runtime.kind)).length+(s.activities||[]).filter(a=>a.active&&!s.groups.some(g=>g.runId&&g.runId===a.runId)).length+(s.jobs||[]).filter(j=>['running','waiting'].includes(j.state)).length;}
 function issues(s){return (s.accountReadError?1:0)+(s.errors||0)+(s.warnings||0)+(s.activities||[]).filter(a=>a.attention).length+(s.jobs||[]).filter(j=>['paused','error'].includes(j.state)).length+(s.activityError||!s.ready?1:0)+s.groups.filter(g=>['blocked','cleanup'].includes(g.runtime.kind)).length;}
 function render(){if(!dialog?.open||!last)return;const scroll=content.scrollTop,focused=document.activeElement?.dataset.overviewAction;
 const spaces=last.spaces.filter(s=>(!search.value||[s.name,s.identity,...s.groups.map(g=>g.name),...(s.activities||[]).map(a=>a.label)].join(' ').toLowerCase().includes(search.value.toLowerCase()))
   &&(filter.value!=='issues'||issues(s))&&(filter.value!=='reserved'||s.queue.pending>0)&&(filter.value!=='running'||runningCount(s)));
 const metrics=[
   ['all','LPM 空间',last.spaces.length],
   ['running','正在处理',last.spaces.reduce((n,s)=>n+runningCount(s),0)],
   ['issues','需要处理',last.spaces.reduce((n,s)=>n+issues(s),0)],
   ['reserved','待执行预约',last.spaces.reduce((n,s)=>n+s.queue.pending,0)]
 ];
 for(const [key,label,count] of metrics){
   let button=stats.querySelector('[data-scope="'+key+'"]');
   if(!button){button=node('button','overview-stat');button.type='button';button.dataset.scope=key;button.append(node('strong',''),node('span','',label));stats.append(button);}
   button.firstChild.textContent=String(count);button.setAttribute('aria-pressed',String(filter.value===key));
 }

 syncOverviewRows(content,spaces.length?spaces.map(s=>({key:s.id,data:s.id,draw:()=>node('section','overview-space')})):[{key:'empty',data:null,draw:()=>node('p','feature-empty','没有符合筛选条件的空间')}]);
 for(const s of spaces){
   const section=[...content.children].find(n=>n.dataset.rowKey===s.id);
   const entries=[{key:'head',data:[s.name,s.identity,s.ready,s.accountReadError],draw:()=>{
     const head=node('div','overview-space-head'),title=node('div','');
     title.append(node('h3','',s.name),node('p','',s.identity||'尚未登录'));
     if(s.accountReadError)title.append(node('p','overview-reason',s.accountReadError.startsWith('账号读取失败')?s.accountReadError:'账号读取失败：'+s.accountReadError));
     const badge=node('span','overview-badge',s.ready?'后台就绪':'后台未就绪');badge.dataset.state=s.ready?'ok':'warning';head.append(title,badge);return head;
   }}];
   for(const g of s.groups)entries.push({key:'group:'+g.id,data:[g,s.accountReadError],draw:()=>groupRow(s,g)});
   entries.push(...batchEntries(s),{key:'queue',data:s.queue,draw:()=>queueRow(s.id,s.queue)});
   syncOverviewRows(section,entries);
 }
 content.scrollTop=scroll;
 if(focused&&!document.activeElement?.dataset.overviewAction)[...content.querySelectorAll('button')].find(b=>b.dataset.overviewAction===focused)?.focus({preventScroll:true});
 feedback.textContent='更新于 '+clock(last.at);
 }
 function groupRow(s,g){const row=node('article','overview-group'),top=node('div','overview-group-head'),copy=node('div','');copy.append(node('strong','',g.name),node('span','overview-phase',g.runtime.title));const buttons=node('div','overview-actions');buttons.append(action('查看运行',{profileId:s.id,groupId:g.id,tab:'run'}),action(g.errors?'修正设置':'查看设置',{profileId:s.id,groupId:g.id,tab:'fleet'}));top.append(copy,buttons);row.append(top);if(g.pageName)row.append(node('p','overview-page',`当前第 ${g.pageIndex} / ${g.pageCount} 页 · ${g.pageName}`));row.append(node('p','overview-reason',runtimeText(g.runtime)));if(g.timing){const time=node('div','overview-time');time.append(node('span','',`已耗时 ${duration(g.timing.elapsedMs)}`),node('span','',`已处理 ${g.timing.completed} / ${g.timing.total}`),node('span','',`预计剩余：${eta(g.timing)}`));row.append(time);}
 if(g.issues.length){const list=node('div','overview-issues');for(const issue of g.issues.slice(0,20)){const item=node('div','overview-issue');item.dataset.severity=issue.severity;const text=node('div','');text.append(node('span','check-location',issue.pageName),node('strong','',issue.message),node('p','',issue.fix));item.append(text,action('前往修改',{...issue,tab:'fleet'}));list.append(item);}if(g.issues.length>20)list.append(node('p','',`还有 ${g.issues.length-20} 项，请进入设置查看。`));row.append(list);}else if(g.configured&&s.accountReadError)row.append(node('p','overview-reason','请刷新账号后再核对当前草稿。'));else row.append(node('p','overview-check-ok',g.configured?'已检查保存的草稿，未发现设置错误':'尚未保存草稿；进入方案后开始设置'));return row;}
 function queueRow(id,q){const queue=node('div','overview-queue');queue.append(node('span','',q.paused?'预约已暂停：'+(q.reason||'手动暂停'):q.active?'预约正在执行：'+q.active.name:q.pending?`${q.pending} 项预约 · 下一项「${q.next.name}」${q.next.mode==='after'?'等全部任务结束':new Date(q.next.at).toLocaleString()}`:'暂无等待中的预约'),action('管理预约',{profileId:id,groupId:'default',tab:'fleet',openQueue:true}));return queue;}
 function batchEntries(s){
   const list=s.activities||[],entries=[];
   if(s.activityError)entries.push({key:'error',data:s.activityError,draw:()=>node('p','overview-reason',s.activityError)});
   if(list.length){
     const ids=new Set(list.flatMap(a=>a.sessions.map(o=>o.cid)));
     entries.push({key:'batch-head',data:[s.id,ids.size],draw:()=>{
       const header=node('div','overview-group-head');
       header.append(node('strong','','批次作业 · '+ids.size+' 个关联会话'),action('实时名额去向',{profileId:s.id,groupId:'default',tab:'run',openSlots:true}));
       return header;
     }});
   }
   for(const source of list){
     const timing=source.runId&&s.groups.find(g=>g.runId===source.runId)?.timing;
     const a=timing?{...source,total:timing.total,done:timing.completed}:source;
     entries.push({key:a.kind+':'+a.id,data:a,draw:()=>{
     const row=node('article','overview-group'),head=node('div','overview-group-head');
     head.append(node('strong','',a.label),a.archived?action('查看收队会话',{profileId:s.id,groupId:'default',tab:'run',openSlots:true}):action('查看批次',{profileId:s.id,groupId:a.groupId||'default',tab:'run',activity:a.kind,listId:a.listId}));row.append(head);
     const fields=[a.phase];if(a.total)fields.push('已处理 '+a.done+'/'+a.total+' '+a.unit);
     fields.push('关联会话 '+a.sessions.length,'待核对 '+a.pending,'收队中 '+a.cleaning);
     row.append(node('p','overview-page',fields.join(' · ')));
     if(a.reason)row.append(node('p','overview-reason',a.reason));
     if(a.sessions.length){const detail=node('details','overview-sessions');detail.append(node('summary','','查看账号与会话阶段'));
       detail.ontoggle=()=>{if(!detail.open||detail.children.length>1)return;
         const phases={activating:'上线中',closing:'收队中',online:'在线','in-use':'使用已有会话',checking:'读取或确认会话中'};
         detail.append(node('p','overview-reason',a.sessions.map(o=>'CID '+o.cid+' '+(phases[o.phase]||o.phase)).join('、')));};
       row.append(detail);}
     return row;
   }});}
   for(const j of s.jobs||[])entries.push({key:'job:'+j.id,data:j,draw:()=>{
     const row=node('div','overview-jobs');row.append(node('strong','',j.kind),node('p','',j.done+'/'+j.total+' · '+(j.message||j.state)),action('查看作业',{profileId:s.id,groupId:'default',tab:'jobs'}));return row;
   }});
   return entries;
 }
 let lastRequestAt=-Infinity;
 function isVisible(){return !document.hidden&&(dialog?.open||(page==='console'&&document.querySelector('#tab-run')?.hidden===false));}
 function refreshIfVisible(){if(isVisible()&&performance.now()-lastRequestAt>=2900)void refresh();}
 let queuedScope=null;
 async function refresh(){
   const scope=dialog?.open?'all':'current';
   if(!isVisible())return;
   if(busy){queuedScope=scope;return;}
   busy=true;lastRequestAt=performance.now();
   try{
     const data=await pfDesktop.call('overview.read',{scope});
     if(scope==='all'){last=data;if(dialog?.open)render();current=data.spaces.find(s=>s.id===profile)||current;}
     else current=data.spaces[0];
     if(page==='console'&&!document.querySelector('#tab-run')?.hidden)renderRuntime();
   }catch(e){if(feedback)feedback.textContent='总览读取失败：'+e.message;}
   finally{busy=false;const again=queuedScope;queuedScope=null;if(again&&again!==scope&&isVisible())void refresh();}
 }
 function open(){if(!dialog){dialog=node('dialog','feature-modal overview-dialog');dialog.setAttribute('aria-labelledby','overview-title');const h=node('header','feature-modal-header'),heading=node('div','');const title=node('h2','','全部 LPM 总览');title.id='overview-title';heading.append(title,node('p','','查看运行、预约与设置问题；点击问题直接到对应任务页。'));const close=node('button','feature-close','×');close.type='button';close.ariaLabel='关闭总览';close.onclick=()=>dialog.close();h.append(heading,close);const toolbar=node('div','overview-toolbar');search=node('input','');search.type='search';search.placeholder='搜索 LPM 空间或工作组';search.ariaLabel='搜索空间或工作组';filter=node('select','');filter.ariaLabel='总览筛选';for(const [value,label]of [['all','全部空间'],['issues','需要处理'],['running','正在运行'],['reserved','有待执行预约']]){const o=node('option','',label);o.value=value;filter.append(o);}const reload=node('button','btn ghost','刷新总览');reload.type='button';reload.onclick=refresh;toolbar.append(search,filter,reload);stats=node('div','overview-stats');stats.onclick=e=>{const key=e.target.closest('button[data-scope]')?.dataset.scope;if(key){filter.value=key;render();}};content=node('div','feature-modal-body overview-content');feedback=node('p','feature-status','正在读取…');const foot=node('footer','feature-modal-footer');foot.append(feedback);dialog.append(h,toolbar,stats,content,foot);document.body.append(dialog);search.oninput=filter.onchange=render;dialog.addEventListener('close',()=>{if(isVisible())void refresh();});}dialog.showModal();void refresh();}
 nav.onclick=open;
 pfDesktop.on?.addListener?.(e=>{
   if(e.type!=='overview-activity')return;
   if(e.kind==='rename')document.querySelector('#rename-results-tab')?.click();
   else if(e.kind==='training'){document.querySelector('[data-view=training]')?.click();document.querySelector('[data-training-tab=records]')?.click();}
   else if(e.kind==='heal'){document.querySelector('[data-view=heal]')?.click();}
   else if(e.kind==='purchase'){document.querySelector('[data-view=purchase]')?.click();document.querySelector('[data-shop=results]')?.scrollIntoView({block:'start'});}
 });

 function renderRuntime(){
 if(page!=='console'||!current)return;
 if(!activityPanel){const control=document.querySelector('.run-controlbar');if(!control)return;activityPanel=node('section','runtime-insights');activityPanel.id='runtime-batches';control.after(activityPanel);}
 const entries=batchEntries(current);activityPanel.hidden=!entries.length;syncOverviewRows(activityPanel,entries);
 const g=current.groups.find(item=>item.id===group);
 if(!g){if(runtimePanel)runtimePanel.hidden=true;runtimeKey=null;return;}
 const signature=JSON.stringify([current.id,g]);if(runtimeKey===signature)return;runtimeKey=signature;
 if(!runtimePanel){const control=document.querySelector('.run-controlbar');if(!control)return;runtimePanel=node('section','runtime-insights');runtimePanel.id='runtime-insights';control.after(runtimePanel);}runtimePanel.hidden=!g.runId;if(runtimePanel.hidden)return;const r=g.runtime,t=g.timing;runtimePanel.dataset.state=r.kind;const detailsOpen=runtimePanel.querySelector('details')?.open;runtimePanel.replaceChildren();const head=node('div','runtime-insights-head');head.append(node('strong','',r.title),node('span','',r.since?'此阶段 '+duration(Date.now()-r.since):''));runtimePanel.append(head,node('p','runtime-reason',r.reason));const meta=node('div','runtime-read-times');meta.append(node('span','',`最近成功读取：${clock(r.lastReadAt)}`),node('span','',r.nextAt?'下一次检查：'+clock(r.nextAt):'下一次检查：由当前步骤完成后安排'));runtimePanel.append(meta);
 if(t){const metrics=node('div','runtime-time-metrics');for(const [label,value]of [['总耗时',duration(t.elapsedMs)],['已处理',`${t.completed} / ${t.total}`],['预计剩余',eta(t)]]){const card=node('div','');card.append(node('span','',label),node('strong','',value));metrics.append(card);}runtimePanel.append(metrics);if(t.estimate)runtimePanel.append(node('p','runtime-estimate-note',`预计完成 ${clock(t.estimate.earliestAt)}–${clock(t.estimate.latestAt)} · ${t.basis}，${t.samples} 个样本`));const detail=node('details','runtime-timing-detail');detail.open=!!detailsOpen;detail.append(node('summary','','耗时明细与估算依据'));detail.append(node('p','',t.reason));if(t.averageAccountMs)detail.append(node('p','',`平均每个账号 ${duration(t.averageAccountMs)}（按实际吞吐折算）；每个完成批次／进度样本平均 ${duration(t.averageSampleMs)}`));const list=node('div','phase-time-grid');for(const item of t.phaseMs)list.append(node('span','',`${item.label}：${duration(item.ms)}`));detail.append(list,node('p','',`处于暂停状态 ${duration(t.pausedMs)} · 未观察到状态的区间 ${duration(t.unobservedMs)}。这些区间不作为正常速度样本。`));runtimePanel.append(detail);}}
 const interval=setInterval(refreshIfVisible,3000);
 document.addEventListener('visibilitychange',refreshIfVisible);
 if(page==='console'){
   document.addEventListener('pokefleet:fleet',refreshIfVisible);
   document.addEventListener('pokefleet:tab',refreshIfVisible);
   document.addEventListener('pokefleet:groups',e=>{
     if(e.detail?.current&&group!==e.detail.current){group=e.detail.current;if(isVisible())void refresh();}
   });
   refreshIfVisible();
 }
 window.addEventListener('pagehide',()=>clearInterval(interval),{once:true});
}
