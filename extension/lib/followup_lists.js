import {safeText} from './run_insights.js';
export const FOLLOWUP_KEY='pokefleet_followup_lists_v1';
export const FOLLOWUP_CATEGORIES={unfinished:'未完成／异常',unknown:'状态待确认',pending:'尚未执行',skipped:'正常结束／跳过'};
export const followupRowKey=r=>`${r.outerLoop??1}:${r.page??1}:${r.loop??1}:${r.cid}`;
export function followupCategory(r){
 if(['done','ended','protected','active'].includes(r.outcome))return null;
 if(['unknown','unconfirmed','unrecorded','processed'].includes(r.outcome))return 'unknown';
 if(r.outcome==='pending')return 'pending';
 if(['resource','skipped'].includes(r.outcome))return 'skipped';
 return 'unfinished';
}
export function createFollowupList(report,{name,categories=['unfinished','unknown','pending'],cids=null,outcome='',groupId='default',plan=null},now=Date.now()){
 if(!report||!['done','stopped','error'].includes(report.state))throw Error('请等本轮结束或停止后再提取名单');
 const chosen=cids==null?null:new Set(cids.map(Number));
 const rows=report.rows.filter(r=>categories.includes(followupCategory(r))&&(!outcome||r.outcome===outcome)&&(!chosen||chosen.has(Number(r.cid))));
 if(!rows.length)throw Error('所选分类没有待补跑账号');
 const events=report.diagnostic?.events??[];
 const items=rows.map(r=>{const last=events.filter(e=>followupRowKey(e)===followupRowKey(r)).at(-1);return {key:followupRowKey(r),cid:Number(r.cid),ordinal:r.ordinal??null,label:safeText(r.label),page:r.page??1,loop:r.loop??1,outerLoop:r.outerLoop??1,pageName:safeText(r.pageName),status:'pending',originalOutcome:r.outcome,originalReason:safeText(r.reason),outcome:r.outcome,reason:safeText(r.reason),lastStage:last?.stage??r.lastStage??null,lastActivity:last?.activity??r.lastActivity??null,lastProgressAt:last?.lastProgressAt??r.lastProgressAt??null,lastReadAt:last?.at??r.lastReadAt??null,countProgress:r.countProgress??null,attempts:[]};});
 return {id:crypto.randomUUID(),name:String(name||'未完成账号 '+new Date(now).toLocaleString()).trim().slice(0,100),sourceRunId:report.runId,groupId,createdAt:now,updatedAt:now,omittedRows:report.omittedRows??0,plan,items};
}
export function followupSummary(list){const pending=list.items.filter(x=>x.status!=='done');return {id:list.id,name:list.name,sourceRunId:list.sourceRunId,groupId:list.groupId,createdAt:list.createdAt,updatedAt:list.updatedAt,totalAccounts:new Set(list.items.map(i=>i.cid)).size,pendingAccounts:new Set(pending.map(i=>i.cid)).size,pendingItems:pending.length,doneItems:list.items.length-pending.length,replayAvailable:!!list.plan,omittedRows:list.omittedRows};}
export function buildFollowupRun(list,selectedIds=null){
 if(!list?.plan)throw Error('此旧运行未保存任务配置；可复制编号或载入轮换选号后重新设置任务');
 const selected=selectedIds==null?null:new Set(selectedIds.map(Number));
 const pending=list.items.filter(i=>i.status!=='done'&&(!selected||selected.has(i.cid)));
 if(!pending.length)throw Error('没有待补跑账号');
 const scopes=new Map();for(const item of pending){const key=`${item.outerLoop}:${item.page}:${item.loop}`;if(!scopes.has(key))scopes.set(key,[]);scopes.get(key).push(item);}
 const maps=[],pages=[];
 for(const items of scopes.values()){
  const item=items[0],source=list.plan.pages[item.page-1];if(!source)throw Error('原任务页配置缺失，无法补跑');
  const cfg=structuredClone(source.cfg);cfg.poolIds=[...new Set(items.map(i=>i.cid))];cfg.loops=1;cfg.accountOrder='forward';delete cfg.accountSelection;delete cfg.dynamicPowerListId;
  // Missing accounts must never fall back to the engine's empty = all convention.
  cfg.strictPoolIds=true;
  pages.push({id:crypto.randomUUID(),name:`补跑 · ${source.name} · 原第 ${item.outerLoop}/${item.loop} 轮`,cfg});
  for(const i of items)maps.push({page:pages.length,cid:i.cid,itemKey:i.key});
 }
 return {symbiosis:{enabled:true,loops:1,pages},_followup:{listId:list.id,maps}};
}
export function applyFollowupReport(list,report,link,now=Date.now()){
 if(!link||link.listId!==list.id||!['done','stopped','error'].includes(report?.state))return false;
 let changed=false;
 for(const map of link.maps??[]){const item=list.items.find(i=>i.key===map.itemKey);if(!item)continue;
  const row=report.rows.find(r=>r.page===map.page&&r.cid===map.cid&&(r.loop??1)===1&&(r.outerLoop??1)===1);if(!row)continue;
  const done=['done','ended'].includes(row.outcome)&&row.offlineConfirmed!==false&&!row.retryQueued;
  const attempt={runId:report.runId,outcome:row.outcome,reason:safeText(row.reason),at:row.at??report.endedAt??now,confirmed:done};
  const prior=item.attempts.find(a=>a.runId===report.runId);
  if(prior&&JSON.stringify(prior)===JSON.stringify(attempt))continue;
  item.attempts=[...item.attempts.filter(a=>a.runId!==report.runId),attempt].slice(-30);
  if(done){item.status='done';item.completedAt=attempt.at;item.completedRunId=report.runId;}
  else if(item.completedRunId===report.runId){item.status='pending';delete item.completedAt;delete item.completedRunId;}
  if(item.status!=='done'){item.outcome=row.outcome;item.reason=safeText(row.reason);}
  changed=true;
 }
 if(changed)list.updatedAt=now;return changed;
}
let queue=Promise.resolve();
export function updateFollowupLists(storage,mutate){
 const task=queue.catch(()=>{}).then(async()=>{const lists=(await storage.get(FOLLOWUP_KEY))[FOLLOWUP_KEY]??[];const result=await mutate(lists);await storage.set({[FOLLOWUP_KEY]:lists});return result;});queue=task;return task;
}
export function syncFollowupReport(storage,report,link){if(!link)return;return updateFollowupLists(storage,lists=>{const list=lists.find(l=>l.id===link.listId);if(list)applyFollowupReport(list,report,link);});}
