import {FOLLOWUP_CATEGORIES,followupCategory} from '../lib/followup_lists.js';
import {outcomeLabels} from '../lib/run_insights.js';
import {createPagination} from './pagination.js';

const pageSize=25;
const stages={battle:'战斗中',catching:'抓捕中',settled:'已结束',unknown:'未知',running:'运行中',protect:'保护等待',stopping:'收队中',connecting:'登录中',dispatching:'启动任务中',initializing:'初始化中'};
const states={running:'运行中',done:'已结束',stopped:'已停止',error:'运行出错'};
const stamp=t=>t?new Date(t).toLocaleString():'未知';
function element(tag,text,cls=''){const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;}
function options(select,values){select.replaceChildren(...values.map(([v,t])=>new Option(t,v)));}
function select(values=[]){const el=element('select');options(el,values);return el;}
function field(label,control){control.setAttribute('aria-label',label);const el=element('label',null,'roster-field');el.append(element('span',label),control);return el;}
function groupRows(rows){
 const groups=new Map();
 for(const row of rows){const cid=String(row.cid);if(!groups.has(cid))groups.set(cid,[]);groups.get(cid).push(row);}
 return groups;
}
async function call(cmd,args={}){
 const res=await chrome.runtime.sendMessage({cmd,...args});if(!res?.ok)throw Error(res?.error||'后台无响应');return res.data;
}
export function createFollowupWorkspace(host,{groupId='default',runId=null,focus=null,onSelect=null}={}){
 host.classList.add('followup-workspace');
 const dialog=host.closest('dialog');dialog?.classList.add('followup-dialog');
 const status=element('p','正在读取运行记录…','roster-status');status.setAttribute('role','status');
 const say=(text,error=false)=>{status.textContent=text;status.dataset.error=String(error);};
 let busy=false,directory=new Map(),lists=[],reports=[],current=null,pending=new Map(),allItems=new Map(),selected=new Set();
 let source=new Map(),sourceEntries=[],chosen=new Set(),sourcePage=1,listPage=1,reportVersion=0,listVersion=0;
 const button=(text,fn,cls='')=>{
  const b=element('button',text,'btn '+cls);b.type='button';
  b.onclick=async()=>{if(busy)return;busy=true;syncActions();try{await fn();}catch(e){say(e.message,true);}finally{busy=false;syncActions();}};
  return b;
 };
 const tabs=element('nav',null,'workflow-tabs');tabs.setAttribute('aria-label','补跑视图');
 const extract=element('section'),saved=element('section');const first=button('从运行记录提取',()=>show('source')),second=button('已保存的补跑名单',()=>show('saved'));
 tabs.append(first,second);
 function show(next){extract.hidden=next!=='source';saved.hidden=next!=='saved';first.setAttribute('aria-pressed',String(!extract.hidden));second.setAttribute('aria-pressed',String(!saved.hidden));syncActions();}
 host.append(element('h2','未完成与补跑'),tabs,status,extract,saved);

 const groups=select([['default','默认组']]),runs=select(),name=element('input');name.value='未完成账号';
 const sourceControls=element('div',null,'roster-grid workflow-scope');
 sourceControls.append(field('工作组',groups),field('运行记录',runs),button('刷新运行记录',()=>loadReports(true)));
 const filters=element('div',null,'workflow-filters'),checks=new Map();
 for(const [key,label] of Object.entries(FOLLOWUP_CATEGORIES)){const input=element('input');input.type='checkbox';input.checked=key!=='skipped';checks.set(key,input);const chip=field(label,input);chip.classList.add('workflow-check');filters.append(chip);}
 const reason=select([['','全部停止原因'],...Object.entries(outcomeLabels).filter(([k])=>!['done','ended','protected','active'].includes(k))]);
 const reasonField=field('按停止原因筛选',reason);reasonField.classList.add('workflow-reason');filters.append(reasonField);
 // A task-hub shortcut is scoped to one failed account and one report.
 // Never substitute the newest run if the requested one has been pruned.
 if(focus){
  groups.disabled=runs.disabled=reason.disabled=true;reason.value=focus.outcome;
  checks.forEach((input,key)=>{input.checked=key==='unfinished';input.disabled=true;});
 }
 const sourceTitle=element('h3','可提取账号'),sourceChoices=element('div',null,'workflow-list'),sourceMeta=element('small'),sourceSummary=element('strong'),sourceNote=element('span',null,'muted');
 const sourceSelect=button('全选匹配账号',()=>{chosen=new Set(source.keys());drawSource();}),sourceClear=button('取消勾选',()=>{chosen.clear();drawSource();});
 const sourceBar=element('div',null,'workflow-selection');sourceBar.append(sourceMeta,sourceSelect,sourceClear);
 const sourcePager=createPagination({label:'提取账号分页',onPage:p=>{sourcePage=p;drawSource();}});
 const saveList=button('保存勾选账号为补跑名单',async()=>{
  const item=await call('rosterCreateFollowup',{groupId:groups.value,runId:runs.value,name:name.value,categories:categories(),outcome:reason.value,cids:[...chosen]});
  await refreshLists();list.value=item.id;await loadList();show('saved');say('已保存 '+item.pendingAccounts+' 个账号。');
 },'primary');
 const sourceFooter=element('div',null,'workflow-footer'),sourceCount=element('div');sourceCount.append(sourceSummary,sourceNote);sourceFooter.append(sourceCount,field('保存名称',name),saveList);
 extract.append(sourceControls,sourceTitle,filters,sourceBar,sourceChoices,sourcePager,sourceFooter);
 const categories=()=>[...checks].filter(([,input])=>input.checked).map(([key])=>key);
 function labelFor(cid,fallback){
  const account=directory.get(String(cid)),label=account?.label||fallback,username=account?.gameAccount;
  return label&&label!==String(cid)?label+(username&&username!==label?'（'+username+'）':''):username||'名称未记录';
 }
 function buildSource(){
  const report=reports.find(r=>r.runId===runs.value),cats=categories();
  const eligible=r=>!focus||(runs.value===runId&&groups.value===groupId&&r.cid===focus.cid&&
   r.outcome===focus.outcome&&!r.retryQueued&&r.offlineConfirmed===true);
  source=groupRows((report?.rows||[]).filter(r=>eligible(r)&&cats.includes(followupCategory(r))&&(!reason.value||r.outcome===reason.value)));
  sourceEntries=[...source];chosen=new Set(source.keys());sourcePage=1;drawSource();
 }
 function drawSource(){
  sourceChoices.replaceChildren();
  const report=reports.find(r=>r.runId===runs.value);
  for(const [cid,rows] of sourceEntries.slice((sourcePage-1)*pageSize,sourcePage*pageSize)){
   const r=rows[0],label=element('label',null,'workflow-record'),cb=element('input'),content=element('span');
   label.dataset.pfCid=cid;
   cb.type='checkbox';cb.checked=chosen.has(cid);cb.onchange=()=>{if(cb.checked)chosen.add(cid);else chosen.delete(cid);syncActions();};
   const reasons=[...new Set(rows.map(r=>r.reason).filter(Boolean))];
   content.append(element('strong',(r.ordinal?'#'+r.ordinal+' · ':'')+labelFor(cid,r.label)),element('small',reasons.join('；')||'停止原因未记录'));
   label.append(cb,content,element('span',[...new Set(rows.map(r=>outcomeLabels[r.outcome]||r.outcome))].join('、'),'workflow-outcome'));sourceChoices.append(label);
  }
  if(!source.size)sourceChoices.append(element('p',report?'当前条件下没有待提取账号。':'此工作组尚无运行记录。','workflow-empty'));
  sourceMeta.textContent=source.size+' 个匹配账号'+(report?.omittedRows?' · 另有 '+report.omittedRows+' 条历史明细未保留':'');
  sourcePager.hidden=source.size<=pageSize;sourcePager.update({page:sourcePage,pages:Math.ceil(source.size/pageSize),total:source.size});syncActions();
 }
 async function loadReports(preserve=false){
  const seq=++reportVersion,prev=preserve?runs.value:null;
  reports=[];options(runs,[['','正在读取…']]);buildSource();
  const v=await call('getRunReports',{groupId:groups.value});if(seq!==reportVersion)return;
  reports=[v.current,...(v.history||[]).filter(r=>r.runId!==v.current?.runId)].filter(Boolean);
  options(runs,reports.length?reports.map(r=>[r.runId,stamp(r.startedAt)+' · '+(states[r.state]||r.state)]):[['','暂无记录']]);
  const target=[prev,runId].find(id=>reports.some(r=>r.runId===id));if(target)runs.value=target;
  if(focus&&!target)options(runs,[['','原运行记录已失效']]);
  buildSource();
  if(focus){
   say(source.size?'已定位原运行记录，请核对账号和停止原因后保存补跑名单。':'原记录已失效或状态有变化，请重新核对。',!source.size);return;
  }
  say(reports.length?'已读取 '+reports.length+' 条运行记录。':'尚无运行记录。已有的补跑名单可在另一页签查看。');
 }
 groups.onchange=()=>loadReports().catch(e=>say(e.message,true));runs.onchange=reason.onchange=buildSource;checks.forEach(cb=>cb.onchange=buildSource);

 const list=select(),filter=select([['pending','仅待补跑'],['done','已补跑完成'],['all','全部记录']]);
 const listControls=element('div',null,'roster-grid workflow-scope');listControls.append(field('名单',list),field('显示',filter),button('更新补跑结果',async()=>{await refreshLists();await loadList(true);say('名单已更新。');}));
 const stats=element('p',null,'workflow-stats'),warn=element('p',null,'muted'),items=element('div',null,'workflow-list'),listSummary=element('strong');
 const allPending=button('选中全部待补跑',()=>{selected=new Set(pending.keys());drawList();}),none=button('取消勾选',()=>{selected.clear();drawList();}),listBar=element('div',null,'workflow-selection');
 listBar.append(stats,allPending,none);
 const listPager=createPagination({label:'补跑账号分页',onPage:p=>{listPage=p;drawList();}});
 function drawList(){
  items.replaceChildren();stats.textContent=current?`原名单 ${current.totalAccounts} 个账号 · 剩余 ${current.pendingAccounts} 个账号 / ${current.pendingItems} 项 · 已确认完成 ${current.doneItems} 项`:'';
  warn.hidden=!current||current.replayAvailable;warn.textContent='这份旧记录缺少任务配置。可载入轮换选号，重新选择任务。';
  const grouped=filter.value==='all'?allItems:filter.value==='pending'?pending:groupRows((current?.items||[]).filter(i=>i.status==='done')),count=grouped.size,pages=Math.max(1,Math.ceil(count/pageSize));listPage=Math.min(listPage,pages);
  for(const [cid,rows] of [...grouped].slice((listPage-1)*pageSize,listPage*pageSize)){
   const first=rows[0],card=element('article',null,'workflow-item'),head=element('label',null,'workflow-record'),cb=element('input');cb.type='checkbox';cb.checked=selected.has(cid);cb.disabled=!pending.has(cid);
   card.dataset.pfCid=cid;
   cb.onchange=()=>{if(cb.checked)selected.add(cid);else selected.delete(cid);syncActions();};
   const text=element('span');text.append(element('strong',(first.ordinal?'#'+first.ordinal+' · ':'')+labelFor(cid,first.label)),element('small',[first.reason||'停止原因未记录',stages[first.lastActivity]||stages[first.lastStage]].filter(Boolean).join(' · ')));
   head.append(cb,text,element('span',rows.length+' 项','workflow-outcome'));card.append(head);
   const detail=element('details');detail.append(element('summary','任务与补跑历史'));
   for(const i of rows){
    const block=element('div',null,'roster-type-row');
    block.append(element('strong',`${i.pageName||'任务页'} · 外轮 ${i.outerLoop} / 页内轮 ${i.loop} · ${i.status==='done'?'补跑已确认完成':outcomeLabels[i.outcome]||i.outcome}`),element('span','停止原因：'+(i.reason||'未记录')),element('small',`最后阶段：${stages[i.lastActivity]||stages[i.lastStage]||i.lastStage||'未知'} · 有效进展：${stamp(i.lastProgressAt)} · 最后读取：${stamp(i.lastReadAt)}`));
    if(i.originalReason&&i.originalReason!==i.reason)block.append(element('small','首次停止原因：'+i.originalReason));
    for(const a of i.attempts||[])block.append(element('small',stamp(a.at)+' · '+(outcomeLabels[a.outcome]||a.outcome)+' · '+(a.reason||'')));
    detail.append(block);
   }
   card.append(detail);items.append(card);
  }
  if(!count)items.append(element('p',current?'当前筛选下没有任务项。':lists.length?'选择一份名单，查看待补跑账号。':'还没有已保存的补跑名单。先从运行记录提取账号。','workflow-empty'));
  listPager.hidden=count<=pageSize;listPager.update({page:listPage,pages,total:count});syncActions();
 }
 async function loadList(preserve=false){
  const seq=++listVersion,id=list.value,previous=preserve&&current?.id===id?new Set(selected):null;
  current=null;pending=new Map();allItems=new Map();selected=new Set();listPage=1;drawList();
  if(!id)return;
  const info=await call('rosterFollowupDetail',{id});if(seq!==listVersion||id!==list.value)return;
  current=info;allItems=groupRows(info.items);pending=groupRows(info.items.filter(i=>i.status!=='done'));
  selected=new Set([...pending.keys()].filter(id=>!previous||previous.has(id)));drawList();
 }
 list.onchange=()=>loadList().catch(e=>say(e.message,true));filter.onchange=()=>{listPage=1;drawList();};
 const more=element('div',null,'workflow-more');
 more.append(button('复制待补跑账号',async()=>{
  if(!selected.size)throw Error('请勾选待补跑账号');
  const names=[...selected].map(cid=>directory.get(cid)?.gameAccount||directory.get(cid)?.label||pending.get(cid)?.[0].label);
  if(names.some(n=>!n))throw Error('部分账号缺少名称，请先刷新账号列表');await navigator.clipboard.writeText(names.join('\n'));say('已复制 '+names.length+' 个账号名称。');
 }),button('导出名单和历史',()=>{
  if(!current)throw Error('请选择名单');
  const data={name:current.name,pendingAccounts:current.pendingAccounts,items:current.items.map(({cid,key,...i})=>({...i,label:labelFor(cid,i.label)}))};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=element('a');a.href=url;a.download='PokeFleet-补跑名单.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
 }),button('删除此补跑名单',async()=>{
  if(!current)throw Error('请选择名单');
  if(!confirm('删除补跑名单「'+current.name+'」及其补跑历史？该操作无法撤销。'))return;
  await call('rosterRemove',{kind:'followup',id:current.id});await refreshLists();await loadList();say('已删除补跑名单。');
 }));
 const transfer=button('载入轮换选号',async()=>{
  const ids=[...selected].map(Number);
  if(onSelect)await onSelect(ids);else await chrome.storage.local.set({pokefleet_roster_selection:ids});
  say('已将 '+ids.length+' 个账号带入轮换选号。');
 });
 const replay=button('预览并启动补跑',async()=>{
  const args={id:current.id,cids:[...selected].map(Number)},v=await call('rosterFollowupPreview',args);
  const d=element('dialog',null,'roster-dialog followup-confirm'),body=element('div',null,'roster-center'),feedback=element('p');feedback.setAttribute('role','status');
  body.append(element('h2','确认本次补跑'),element('p',`${v.accounts} 个账号 / ${v.items} 项。每页只运行仍未完成的账号。预设与服务端配置会在启动时读取。`));
  for(const p of v.pages)body.append(element('p',`${p.name} · 账号 ${p.ids.map(id=>labelFor(id,allItems.get(String(id))?.[0].label)).join('、')} · 任务 ${p.taskTypes.join('、')||'专用作业'} · 大号 ${p.anchors?.map(id=>labelFor(id)).join('、')||'无'}`));
  const back=element('button','返回','btn'),start=element('button','开始补跑','btn primary');
  back.onclick=()=>d.close();start.onclick=async()=>{if(start.disabled)return;start.disabled=true;back.disabled=true;try{await call('rosterFollowupStart',args);d.close();say('补跑已启动。确认成功的任务项会自动移出待办。');}catch(e){feedback.textContent=e.message;}finally{start.disabled=false;back.disabled=false;}};
  body.append(feedback,back,start);d.append(body);document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 },'primary');
 const listFooter=element('div',null,'workflow-footer');listFooter.append(listSummary,transfer,replay);saved.append(listControls,listBar,warn,items,listPager,more,listFooter);
 function syncActions(){
  const report=reports.find(r=>r.runId===runs.value),ended=['done','stopped','error'].includes(report?.state);
  saveList.disabled=busy||!chosen.size||!ended;sourceSelect.disabled=busy||chosen.size===source.size;sourceClear.disabled=busy||!chosen.size;
  sourceSummary.textContent='已选 '+chosen.size+' 个账号';sourceNote.textContent=report&&!ended?'本轮结束或停止后可保存名单。':'保存后可预览原任务并补跑。';
  replay.disabled=busy||!current?.replayAvailable||!selected.size;transfer.disabled=busy||!selected.size;allPending.disabled=busy||selected.size===pending.size;none.disabled=busy||!selected.size;
  listSummary.textContent='已选 '+selected.size+' 个待补跑账号';
 }
 async function refreshLists(){
  const data=await call('rosterLists'),id=list.value;directory=new Map((data.accounts||[]).map(a=>[String(a.credentialId),a]));lists=data.followup||[];
  options(list,[['','选择已保存的补跑名单'],...lists.map(l=>[l.id,l.name+' · 剩余 '+l.pendingAccounts+'/'+l.totalAccounts+' 个号'])]);
  list.value=lists.some(l=>l.id===id)?id:'';second.textContent='已保存的补跑名单（'+lists.length+'）';
 }
 show('source');
 const ready=(async()=>{
  const [,g]=await Promise.all([refreshLists(),call('listFleetGroups')]);for(const row of Array.isArray(g)?g:g.groups||[])if(row.id!=='default')groups.append(new Option(row.name,row.id));
  if([...groups.options].some(o=>o.value===groupId))groups.value=groupId;
  await loadReports();drawList();
 })();ready.catch(e=>say(e.message,true));return {ready,refresh:refreshLists};
}
