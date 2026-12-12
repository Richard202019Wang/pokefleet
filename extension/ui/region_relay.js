import {createPagination} from './pagination.js';
import {createRelaySimpleEditor} from './relay_simple_editor.js';
import {computerZone} from '../lib/relay_time.js';
const node=(tag,text,cls='')=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;e.className=cls;return e;};
const field=(title,e)=>{e.setAttribute('aria-label',title);const l=node('label',null,'roster-field');l.append(node('span',title),e);return l;};
const input=(value='',type='text')=>{const e=node('input');e.type=type;e.value=value;return e;};
const select=items=>{const e=node('select');for(const [v,t]of items)e.append(new Option(t,v));return e;};
async function call(cmd,args={}){const r=await chrome.runtime.sendMessage({cmd,...args});if(!r?.ok)throw Error(r?.error||'后台无响应');return r.data;}
const states={off:'未启用',waiting:'等待时段',running:'接力运行中',starting:'正在启动',finishing:'保护收尾中',paused:'已暂停',reservation:'预约接管中',review:'需要检查'};
const stamp=t=>new Date(t).toLocaleString();
export function openRegionRelay({groupId='default'}={}){
 const dialog=node('dialog',null,'roster-dialog relay-dialog'),host=node('div',null,'roster-center'),close=node('button','关闭','btn roster-close');close.onclick=()=>{if(canLeave())dialog.close();};dialog.append(close,host);document.body.append(dialog);
 const draftKey='pokefleet_relay_simple_draft_v1:'+groupId;let hydrated=false,draftWrites=Promise.resolve();
 let plans=[],schemes=[],accounts=new Map(),id='',busy=false,dirty=false,timer,slotEditors=[];
 let schedulePage=1,view='edit',polling=false,refreshVersion=0,optionsKey='',draftTimer=null;
 const status=node('p','正在读取方案…','roster-status');status.setAttribute('role','status');
 const say=t=>{status.textContent=t;status.dataset.error='false';};
 const button=(title,fn,cls='')=>{const b=node('button',title,'btn '+cls);b.type='button';b.onclick=async()=>{if(busy)return;busy=true;b.disabled=true;try{await fn();}catch(e){status.textContent=e.message;status.dataset.error='true';}finally{busy=false;b.disabled=false;updateActions();}};return b;};
 const saved=select([['','新建地区接力']]),summary=node('section',null,'relay-overview'),editor=node('details',null,'relay-editor');editor.open=true;editor.append(node('summary','时间表与方案设置'));
 const name=input('地区接力'),basis=select([['local','地区当地时间'],['computer','本机时间（与预约一致）']]),scheme=select([['','请选择已保存方案']]),group=select([['default','默认组']]),clockNote=node('p',null,'muted');
 const editMode=select([['simple','简易设置'],['advanced','高级时间表（原方式）']]),simpleEditor=createRelaySimpleEditor({onChange:markChanged});
 function canLeave(){
  return !dirty||editMode.value!=='advanced'||window.confirm('高级时间表有未保存的修改，离开后将丢失。确定放弃修改？');
 }
 dialog.addEventListener('cancel',event=>{if(!canLeave())event.preventDefault();});
 const basic=node('div',null,'roster-grid');basic.append(field('接力名称',name),field('运行工作组',group),field('默认运行方案',scheme),field('设置方式',editMode));editor.append(basic,clockNote,node('p','沿用方案里的账号、任务、并发、车头和收尾保护。仅启用接力时使用此时间表，空白时段收队等待。','muted'));
 const advancedSchedule=node('section');advancedSchedule.append(field('时间填写方式',basis),clockNote);const slots=node('div',null,'relay-slots');advancedSchedule.append(slots);editor.append(simpleEditor.host,advancedSchedule);const showMode=()=>{simpleEditor.host.hidden=editMode.value!=='simple';advancedSchedule.hidden=editMode.value!=='advanced';};editMode.onchange=showMode;
 const advanced=node('details');advanced.append(node('summary','进度与交接设置'));
 const before=input(0,'number');before.min=0;before.max=1440;before.step=0.1;const after=select([['wait','本轮跑完后等待，不重复'],['repeat','本轮跑完后开始下一轮']]),resume=input('','checkbox');
 const ag=node('div',null,'roster-grid');ag.append(field('提前停止开新批次（分钟）',before),field('本轮账号全部处理后',after),field('预约结束后自动继续接力',resume));advanced.append(ag,node('p','默认被预约接管后保持暂停。手动停止始终需要手动继续。保存修改会重置这份接力的账号进度；只暂停／继续则保留。','muted'));
 const add=button('＋ 添加地区时段',()=>{addSlot({});markChanged();});advancedSchedule.append(add);editor.append(advanced);
 const actions=node('div',null,'relay-footer');
 const saveNote=node('p','保存现有时间表会重置账号进度并清空交接记录。保留原进度请使用“启用／继续”。','muted');
 editor.append(saveNote);
 async function savePlan(activate=false){const p={id:id||undefined,name:name.value,defaultSchemeId:scheme.value,timeBasis:basis.value,groupId:group.value,...(editMode.value==='simple'?{simple:simpleEditor.read()}:{slots:slotEditors.map(e=>e.read())}),stopBeforeMs:Number(before.value)*60000,afterComplete:after.value,resumeAfterReservation:resume.checked};const r=await call('relaySave',{plan:p});id=r.id;dirty=false;clearTimeout(draftTimer);await draftWrites;await chrome.storage.local.remove(draftKey);if(activate){try{await call('relayControl',{id,action:'start'});}catch(e){await refresh();switchView('overview');throw Error('时间表已保存，启用失败：'+e.message);}}await refresh();switchView('overview');dialog.scrollTop=0;say(activate?'已保存并启用，将按预览时间运行；空档自动暂停。':'已保存，尚未启用。核对时间表后点击“启用／继续”。');}
 const save=button('保存时间表',()=>savePlan()),saveEnable=button('保存并启用',()=>savePlan(true),'primary');
 const enable=button('启用／继续',async()=>{if(!id||dirty)throw Error('请先保存时间表');await call('relayControl',{id,action:'start'});await refresh();say('地区接力已启用，只有有效时段才会启动。');},'primary');
 const stop=button('停止接力并收队',async()=>{if(!id)throw Error('请选择接力');await call('relayControl',{id,action:'stop'});await refresh();say('已停止接力，正在确认收队；不会到下一时段自行启动。');});
 const more=node('details',null,'relay-more');more.append(node('summary','更多操作'),button('从第一账号重开一轮',async()=>{if(!id)throw Error('请选择接力');await call('relayControl',{id,action:'start',reset:true});await refresh();say('已新开一轮。');}),button('删除时间表',async()=>{if(!id)throw Error('请选择接力');await call('relayControl',{id,action:'delete'});id='';await refresh();load(null);say('已删除。');}));const footerState=node('span',null,'relay-footer-state');actions.append(footerState,save,saveEnable,enable,stop,more);
 const tabs=node('nav',null,'workflow-tabs');tabs.setAttribute('aria-label','地区接力视图');
 const overviewTab=button('运行概览',()=>switchView('overview')),editTab=button('编排时间表',()=>switchView('edit'));
 tabs.append(overviewTab,editTab);
 function switchView(next){view=next;editor.hidden=next!=='edit';editor.open=true;summary.hidden=next!=='overview';overviewTab.setAttribute('aria-pressed',String(!summary.hidden));editTab.setAttribute('aria-pressed',String(!editor.hidden));render();}
 const planPicker=node('div',null,'workflow-scope relay-picker');planPicker.append(field('已保存的地区接力',saved));
 host.append(node('h2','地区接力'),tabs,planPicker,status,summary,editor,actions);
 const zones=node('datalist');zones.id='relay-zone-options';for(const z of ['Asia/Tokyo','Asia/Shanghai','Asia/Taipei','Asia/Hong_Kong','Asia/Seoul','Asia/Singapore','Asia/Kolkata','Asia/Dubai','Europe/London','Europe/Paris','Europe/Berlin','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Toronto','America/Vancouver','America/Sao_Paulo','Pacific/Honolulu','Pacific/Auckland','Australia/Sydney','UTC'])zones.append(new Option(z,z));host.append(zones);
 function explain(){clockNote.textContent=basis.value==='computer'?`下方所有开始／结束时间按本机时区 ${computerZone()} 解释，与预约一致；地区时区用于显示当地时间。`:'每一段按其地区时区解释时间；概览同时换算成本机时间。跨午夜请将结束时间设为次日较早的时刻。';}basis.onchange=explain;
 function addSlot(raw){
  const data={id:raw.id||crypto.randomUUID(),...raw},card=node('details',null,'roster-attribute relay-slot');card.open=!slotEditors.length;const heading=node('summary','新地区时段'),grid=node('div',null,'roster-grid');
  const title=input(raw.name||''),zone=input(raw.timeZone||computerZone()),coords=input(raw.coordinates?raw.coordinates.lat+', '+raw.coordinates.lon:''),mode=select([['weekly','每周重复'],['once','指定日期']]),start=input(raw.start||'09:00','time'),end=input(raw.end||'12:00','time'),date=input(raw.date||'','date'),endDate=input(raw.endDate||'','date'),preset=select([['','沿用默认方案'],...schemes.map(s=>[s.id,s.name])]),progress=select([['continue','接着本轮账号'],['new','此时段新开一轮']]);
  zone.setAttribute('list',zones.id);zone.placeholder='例如 Asia/Tokyo';coords.placeholder='纬度, 经度；留空沿用原配置';mode.value=raw.mode||'weekly';preset.value=raw.schemeId||'';progress.value=raw.progress||'continue';
  grid.append(field('地区名称',title),field('地区时区',zone),field('地区坐标（可选）',coords),field('时段重复方式',mode),field('开始时间',start),field('结束时间',end),field('本时段运行方案',preset),field('账号进度',progress));
  const dates=node('div',null,'roster-grid');dates.append(field('开始日期',date),field('结束日期（可选）',endDate));
  const days=node('div',null,'roster-actions'),dayInputs=[];for(const [i,t]of ['日','一','二','三','四','五','六'].entries()){const c=input('','checkbox');c.checked=(raw.weekdays??[0,1,2,3,4,5,6]).includes(i);dayInputs.push(c);days.append(field('周'+t,c));}
  const update=()=>{heading.textContent=`${title.value||'未命名地区'} · ${start.value}–${end.value} · ${mode.value==='once'?date.value||'待选日期':'每周重复'}`;dates.hidden=mode.value!=='once';days.hidden=mode.value==='once';};for(const e of [title,start,end,mode,date])e.addEventListener('change',update);
  const controls=node('div',null,'roster-actions'),entry={node:card,read:()=>{let coordinates=null;if(coords.value.trim()){const pair=coords.value.trim().split(/[,，\s]+/);if(pair.length!==2||pair.some(v=>!v.trim()||!Number.isFinite(Number(v))))throw Error('「'+title.value+'」坐标请填写纬度, 经度');coordinates={lat:Number(pair[0]),lon:Number(pair[1])};}return {...data,name:title.value,timeZone:zone.value.trim(),coordinates,mode:mode.value,start:start.value,end:end.value,date:date.value,endDate:endDate.value,weekdays:dayInputs.flatMap((c,i)=>c.checked?[i]:[]),schemeId:preset.value,progress:progress.value};}};
  const move=n=>{const index=slotEditors.indexOf(entry),to=index+n;if(to<0||to>=slotEditors.length)return;[slotEditors[index],slotEditors[to]]=[slotEditors[to],slotEditors[index]];slots.replaceChildren(...slotEditors.map(e=>e.node));markChanged();};controls.append(button('上移',()=>move(-1)),button('下移',()=>move(1)),button('删除此时段',()=>{slotEditors=slotEditors.filter(e=>e!==entry);card.remove();markChanged();}));
  card.append(heading,grid,dates,days,node('p','重叠时优先使用排在上面的时段。换方案若要每个账号重新做新任务，请选“新开一轮”。无坐标字段的任务沿用原配置。','muted'),controls);slotEditors.push(entry);slots.append(card);update();
 }
 function markChanged(){dirty=true;updateActions();clearTimeout(draftTimer);draftTimer=setTimeout(persistDraft,200);}
 const track=e=>{if(!simpleEditor.host.contains(e.target))markChanged();};
 editor.addEventListener('input',track);editor.addEventListener('change',track);
 function persistDraft(){if(!hydrated||!dirty||editMode.value!=='simple')return;const draft={id,name:name.value,scheme:scheme.value,group:group.value,before:before.value,after:after.value,resume:resume.checked,simple:simpleEditor.raw()};draftWrites=draftWrites.catch(()=>{}).then(()=>chrome.storage.local.set({[draftKey]:draft}));draftWrites.catch(e=>{status.textContent='草稿保存失败：'+e.message;status.dataset.error='true';});}
 function load(p){editMode.value=p&&!p.simple?'advanced':'simple';simpleEditor.set(p?.simple);showMode();dirty=false;id=p?.id||'';saved.value=id;name.value=p?.name||'地区接力';scheme.value=p?.defaultSchemeId||'';basis.value=p?.timeBasis||'local';group.value=p?.groupId||groupId;before.value=(p?.stopBeforeMs??0)/60000;after.value=p?.afterComplete||'wait';resume.checked=!!p?.resumeAfterReservation;slots.replaceChildren();slotEditors=[];for(const s of p?.slots??[{}])addSlot(s);explain();switchView(p?'overview':'edit');}
 function updateActions(){
  const p=plans.find(row=>row.id===id),live=!!(p?.enabled||p?.active),editing=view==='edit';
  editor.inert=live;saveNote.hidden=!p||live;
  enable.hidden=editing||live||!p;stop.hidden=!live;more.hidden=!p;save.hidden=saveEnable.hidden=!editing||live;
  enable.disabled=busy||!p||live||dirty;stop.disabled=busy||!live;save.disabled=saveEnable.disabled=busy||live;
  footerState.textContent=editing&&p&&!live?(dirty?'有未保存的修改 · ':'')+'保存会重置进度和交接记录':live?(states[p.status]||'接力已启用'):dirty?'有未保存的修改':p?'时间表已保存':'新时间表';
 }
 function render(){
  updateActions();
  if(view!=='overview')return;
  const p=plans.find(row=>row.id===id);
  if(summary.dataset.plan!==id)schedulePage=1;
  const historyOpen=summary.dataset.plan===id&&summary.querySelector('details')?.open;summary.dataset.plan=id;
  summary.replaceChildren();
  if(!p){summary.append(node('p','还没有选中已保存的接力时间表。','workflow-empty'),button('编排新时间表',()=>switchView('edit')));return;}
  summary.append(node('h3',states[p.status]||p.status),node('p',p.message),node('p',`方案：${p.schemeName} · 账号 ${p.accountCount} 个 · 第 ${p.progress?.round??1} 轮已处理 ${p.progress?.processed??0} 次${p.progress?.complete?' · 本轮已结束':''}`));
  const remain=p.progress?.remaining;if(remain?.length){const names=remain.slice(0,5).map(id=>{const a=accounts.get(String(id));return a?.auth_username||a?.label||'名称未找到';});summary.append(node('p','接下来：'+names.join('、')+(remain.length>5?'…':''),'muted'));}
  if(p.clock.next)summary.append(node('p','下一时段：'+p.clock.next.name+' · 本机 '+stamp(p.clock.next.startAt)));
  const table=node('table',null,'relay-table'),thead=node('thead'),tr=node('tr');
  for(const t of ['地区','本机时间','地区当地时间','账号进度'])tr.append(node('th',t));
  thead.append(tr);
  const body=node('tbody'),scroll=node('div',null,'relay-table-scroll'),windows=p.clock.windows;
  const pages=Math.max(1,Math.ceil(windows.length/12));
  const nav=createPagination({label:'地区接力时段分页',onPage:showSchedule});
  function showSchedule(page){
    schedulePage=Math.min(page,pages);body.replaceChildren();
    for(const w of windows.slice((schedulePage-1)*12,schedulePage*12)){
      const row=node('tr'),fmt=t=>new Date(t).toLocaleString(undefined,{timeZone:w.slot.timeZone});
      for(const t of [w.name,stamp(w.startAt)+' → '+stamp(w.endAt),fmt(w.startAt)+' → '+fmt(w.endAt),w.slot.progress==='new'?'新开一轮':'接着本轮'])row.append(node('td',t));
      body.append(row);
    }
    nav.update({page:schedulePage,pages,total:windows.length});
  }
  table.append(thead,body);scroll.append(table);showSchedule(schedulePage);
  if(windows.length){
    summary.append(node('p','当前及后续时段 · 共 '+windows.length+' 条'+(p.simple?'':' · 每周重复时段预览至 8 天后'),'muted'));
    if(pages>1)summary.append(nav);
    summary.append(scroll);
  }else summary.append(node('p','当前没有后续时段。','workflow-empty'));
  for(const w of p.clock.warnings)summary.append(node('p',w));
  if(p.history?.length){const history=node('details');history.open=!!historyOpen;history.append(node('summary','最近交接记录'));for(const h of p.history.slice(0,10))history.append(node('p',`${stamp(h.at)} · ${h.name} · ${h.reason} · 已处理 ${h.processed} · 未完成 ${h.unfinished} · 本页剩余 ${h.remaining}`));summary.append(history);}
 }
 async function refresh(){
  const seq=++refreshVersion,next=await call('relayLists');if(seq!==refreshVersion)return;
  plans=next;const labels=plans.map(p=>[p.id,p.name+' · '+(states[p.status]||p.status)]),key=JSON.stringify(labels);
  if(key!==optionsKey){saved.replaceChildren(new Option('新建地区接力',''),...labels.map(([value,label])=>new Option(label,value)));optionsKey=key;}
  saved.value=id;render();
 }
 saved.onchange=()=>{if(!canLeave()){saved.value=id;return;}clearTimeout(draftTimer);load(plans.find(p=>p.id===saved.value));};
 dialog.onclose=()=>{clearTimeout(draftTimer);persistDraft();clearInterval(timer);dialog.remove();};dialog.showModal();
 void(async()=>{schemes=(await call('listSchemes')).filter(s=>s.runnable);scheme.replaceChildren(new Option('请选择已保存方案',''),...schemes.map(s=>new Option(s.name,s.id)));const g=await call('listFleetGroups');for(const row of Array.isArray(g)?g:g.groups??[])if(row.id!=='default')group.append(new Option(row.name,row.id));accounts=new Map((await call('dailyAccounts')).credentials.map(a=>[String(a.id),a]));await refresh();const draft=(await chrome.storage.local.get(draftKey))[draftKey];const active=plans.find(p=>p.enabled||p.active);load(active||plans.find(p=>p.id===draft?.id)||plans[0]||null);if(draft&&!active&&(!draft.id||plans.some(p=>p.id===draft.id))){load(plans.find(p=>p.id===draft.id)||null);name.value=draft.name;scheme.value=draft.scheme;group.value=draft.group;before.value=draft.before;after.value=draft.after;resume.checked=draft.resume;editMode.value='simple';simpleEditor.set(draft.simple);showMode();dirty=true;switchView('edit');}hydrated=true;say('先设置时间表并保存，需要时再启用。收尾保护沿用所选方案。');if(dialog.isConnected)timer=setInterval(()=>{if(busy||polling||document.hidden)return;polling=true;void refresh().catch(e=>{status.textContent='暂未更新运行概览：'+e.message;status.dataset.error='true';}).finally(()=>{polling=false;});},5000);})().catch(e=>{status.textContent=e.message;status.dataset.error='true';});return dialog;
}
