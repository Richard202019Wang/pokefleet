import {withRequestDeadline} from './request_deadline.js';
import {TASK_TERMINAL_STATUSES} from './api.js';
export const TRAINING_RISK_KEY='pokefleet_training_quarantine_v1';
export const TRAINING_HISTORY_KEY='pokefleet_training_history_v1';
const CLEANUP_KEY='pokefleet_training_background_cleanup_v1';
const stopError=()=>Object.assign(Error('本批培养已停止'),{code:'TRAINING_CANCELLED'});
export function trainingCancellation(){
 const abort=new AbortController();
 return {signal:abort.signal,cancel(){if(!abort.signal.aborted)abort.abort(stopError());},check(){if(abort.signal.aborted)throw stopError();},
 async run(work){this.check();return withRequestDeadline(()=>{this.check();return work();},{signal:abort.signal,timeoutMs:30000,label:'培养请求'});}};
}
// One durable per-CID journal, not a global lock. Never discard uncertain debits.
export function trainingStopJournal({storage,api,isProtected=async()=>false,timeoutMs=12000}){
 let writes=Promise.resolve(),guardSequence=0;const lastGuard=new Map(),generations=new Map(),released=new Set(),lastUse=new Map(),owners=new Map();
 const read=async k=>(await storage.get(k))[k];
 const update=fn=>{const p=writes.then(async()=>{const state=await read(TRAINING_RISK_KEY)||{};await fn(state);await storage.set({[TRAINING_RISK_KEY]:state});});writes=p.catch(()=>{});return p;};
 let archiveWrites=Promise.resolve();
 const editArchive=fn=>{const next=archiveWrites.then(fn);archiveWrites=next.catch(()=>{});return next;};
 const unfinished=async()=>Object.values(await read(CLEANUP_KEY)||{});
 function archive(job){
  if(!job)return;
  return editArchive(async()=>{
   const history=await read(TRAINING_HISTORY_KEY)||{},pending=await read(CLEANUP_KEY)||{};
   const previous=history[job.id]?.cleanup;
   const cleanup=previous?.finishedAt&&!job.cleanup?.finishedAt?previous:job.cleanup;
   history[job.id]={...job,cleanup};
   if(job.stoppedSessions?.length&&!cleanup?.finishedAt)
    pending[job.id]={id:job.id,stoppedSessions:job.stoppedSessions,cleanup};
   else delete pending[job.id];
   await storage.set({[TRAINING_HISTORY_KEY]:history,[CLEANUP_KEY]:pending});
  });
 }
 function finishArchived(id,cleanup){
  return editArchive(async()=>{
   const pending=await read(CLEANUP_KEY)||{};
   if(!pending[id])return;
   const history=await read(TRAINING_HISTORY_KEY)||{};
   if(history[id])history[id]={...history[id],cleanup};
   delete pending[id];
   await storage.set({[TRAINING_HISTORY_KEY]:history,[CLEANUP_KEY]:pending});
  });
 }
 async function capture(job,sessionKey,key,stopFence){
  const lanes=job.parallel?.lanes||[{values:{[key]:job,[sessionKey]:job.session}}];
  const owned=[];
  await update(risks=>{
   for(const lane of lanes){
    const worker=lane.values[key],session=lane.values[sessionKey],pending=worker?.pending;
    if(session)owned.push(session);
    const intents=new Map();
    for(const debit of [pending,pending?.companion]){
     if(!debit||debit.rejected||debit.phase==='not-sent')continue;
     const cid=String(debit.before?.credentialId??worker.rows?.find(r=>r.key===debit.key)?.credentialId??session?.cid??'');
     if(cid)intents.set(cid,[...(intents.get(cid)||[]),debit]);
    }
    const ids=new Set(intents.keys());if(session)ids.add(String(session.cid));
    for(const cid of ids){
     owners.set(cid,job.id);
     const old=risks[cid]||{cid,intents:[]};
     const reusedAt=Math.max(lastUse.get(cid)||0,old.releasedAt||0);
     const retired=reusedAt>Number(job.stoppedAt||0)||(stopFence!=null && (lastGuard.get(cid)||0)>stopFence);
     if(old.jobId!==job.id){
      generations.set(cid,(generations.get(cid)||0)+1);
      if(!retired)released.delete(cid);
     }
     for(const debit of intents.get(cid)||[])
      if(!old.intents.some(i=>i.id===debit.id))old.intents.push({...debit,jobId:job.id,outcome:'unknown'});
     const ownsSession=session&&cid===String(session.cid);
     risks[cid]={...old,jobId:job.id,session:!retired&&(!!ownsSession||old.session),activationUnknown:!retired&&(ownsSession&&session.phase==='activating'||old.activationUnknown),...retired?{releasedAt:reusedAt}:{},updatedAt:Date.now()};
    }
   }
  });
  return [...new Map(owned.map(s=>[String(s.cid),s])).values()];
 }
 async function cleanup(owned,onProgress,jobId){
  const rows=owned.map(s=>({cid:String(s.cid),generation:generations.get(String(s.cid))||0,state:'pending',at:Date.now()}));await onProgress(rows,false);
  // Every CID in this stop belongs to the same LPM workspace. Coalesce
  // concurrent task/session list reads while keeping individual writes guarded.
  let taskRead,sessionRead;
  const opts={noAuthRetry:true,timeoutMs};
  const tasks=()=>taskRead??=api.listTasks(opts).finally(()=>{taskRead=null;});
  const sessions=()=>sessionRead??=api.sessionStatus(opts).finally(()=>{sessionRead=null;});
  await Promise.all(rows.map(async row=>{
   const check=()=>{if(released.has(row.cid)||(generations.get(row.cid)||0)!==row.generation||(jobId&&owners.has(row.cid)&&owners.get(row.cid)!==jobId))throw Object.assign(Error('账号已交由新任务使用，旧培养不再执行下线'),{code:'TRAINING_RELEASED'});};
   const expires=Date.now()+timeoutMs*4;const step=fn=>{check();const left=expires-Date.now();if(left<=0)throw Error('账号下线清理已超时');return withRequestDeadline(fn,{timeoutMs:Math.min(timeoutMs,left),label:'CID '+row.cid+' 下线清理'});};
   try{
    if(await step(()=>isProtected(row.cid)))throw Error('账号已设为保留，未自动下线');
    const opts={noAuthRetry:true,timeoutMs,beforeSend:check};
    // Same stop-task / untether / deactivate sequence as fleet teardown.
    let list=[];try{list=await step(tasks);if(!Array.isArray(list))list=[];}catch{}
    for(const t of list.filter(t=>String(t.credential_id)===row.cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))await step(()=>api.stopTask(t.id,opts));
    const state=await step(sessions);if(!Array.isArray(state?.sessions))throw Error('会话列表不完整');
    const session=state.sessions.find(s=>String(s.credential_id)===row.cid);
    if(session?.tethered_to!=null||session?.leader_credential_id!=null)await step(()=>api.untether(Number(row.cid),opts));
    let error;try{await step(()=>api.deactivate(Number(row.cid),opts));}catch(e){error=e;}
    const after=await step(()=>api.sessionStatus(opts));if(!Array.isArray(after?.sessions))throw Error('下线结果读取不完整');
    if(after.sessions.some(s=>String(s.credential_id)===row.cid&&!['offline','disconnected','inactive'].includes(String(s.status).toLowerCase())))throw error||Error('账号仍在线');
    check();row.state='offline';await update(risks=>{check();const r=risks[row.cid];if(!r||jobId&&r.jobId!==jobId)return;if(session)r.activationUnknown=false;if(r.activationUnknown){row.state='failed';row.error='当前未见在线会话，但停止前的上线请求结果未知；不阻止账号重新使用，可重试下线';r.session=true;}else{r.session=false;r.offlineAt=Date.now();}if(!r.intents.length&&!r.activationUnknown)delete risks[row.cid];});
   }catch(e){row.state=e.code==='TRAINING_RELEASED'?'released':'failed';row.error=e.message;}
   row.at=Date.now();await onProgress(rows,false);
  }));await onProgress(rows,true);return rows;
 }
 async function guard(path,method,body,cid){
  if(/^(GET|HEAD)$/i.test(method)||/^\/api\/session\/(deactivate|untether)$/.test(path)||/\/tasks\/[^/]+\/stop$/.test(path))return;
  const ids=[cid,body?.credential_id,body?.leader_credential_id,...(body?.credential_ids||[])].filter(x=>x!=null).map(String);
  if(!ids.length)return;
  // Historical consumption records are audit data, never account-wide locks.
  for(const id of ids){lastGuard.set(id,++guardSequence);released.add(id);lastUse.set(id,Date.now());generations.set(id,(generations.get(id)||0)+1);}
  const risks=await read(TRAINING_RISK_KEY)||{};
  if(ids.some(id=>risks[id]?.session||risks[id]?.activationUnknown))await update(state=>{for(const id of ids)if(state[id])Object.assign(state[id],{session:false,activationUnknown:false,releasedAt:Date.now()});});

 }
 return {capture,cleanup,archive,finishArchived,unfinished,guard,fence:()=>guardSequence,risks:async()=>await read(TRAINING_RISK_KEY)||{}};
}
