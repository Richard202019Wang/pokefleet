import {withRequestDeadline} from './request_deadline.js';
import {TASK_TERMINAL_STATUSES} from './api.js';
export const TRAINING_RISK_KEY='pokefleet_training_quarantine_v1';
export const TRAINING_HISTORY_KEY='pokefleet_training_history_v1';
const stopError=()=>Object.assign(Error('本批培养已停止'),{code:'TRAINING_CANCELLED'});
export function trainingCancellation(){
 const abort=new AbortController();
 return {signal:abort.signal,cancel(){if(!abort.signal.aborted)abort.abort(stopError());},check(){if(abort.signal.aborted)throw stopError();},
 async run(work){this.check();return withRequestDeadline(()=>{this.check();return work();},{signal:abort.signal,timeoutMs:30000,label:'培养请求'});}};
}
// One durable per-CID journal, not a global lock. Never discard uncertain debits.
export function trainingStopJournal({storage,api,isProtected=async()=>false,timeoutMs=12000}){
 let writes=Promise.resolve();const generations=new Map(),released=new Set(),lastUse=new Map();
 const read=async k=>(await storage.get(k))[k];
 const update=fn=>{const p=writes.then(async()=>{const state=await read(TRAINING_RISK_KEY)||{};await fn(state);await storage.set({[TRAINING_RISK_KEY]:state});});writes=p.catch(()=>{});return p;};
 async function archive(job){if(!job)return;const history=await read(TRAINING_HISTORY_KEY)||{};history[job.id]=job;await storage.set({[TRAINING_HISTORY_KEY]:history});}
 async function capture(job,sessionKey,key){
  const lanes=job.parallel?.lanes||[{values:{[key]:job,[sessionKey]:job.session}}];
  const owned=[];
  await update(risks=>{for(const lane of lanes){const j=lane.values[key],s=lane.values[sessionKey],p=j?.pending;
   if(s)owned.push(s);
   const cid=String(s?.cid||p?.before?.credentialId||j?.rows?.find(r=>r.key===p?.key)?.credentialId||'');if(!cid)continue;
   const old=risks[cid]||{cid,intents:[]};
   if(old.jobId!==job.id){generations.set(cid,(generations.get(cid)||0)+1);if(!lastUse.has(cid)||Number(job.stoppedAt)>lastUse.get(cid))released.delete(cid);}
   for(const debit of [p,p?.companion])if(debit&&!debit.rejected&&!old.intents.some(i=>i.id===debit.id))old.intents.push({...debit,jobId:job.id,outcome:'unknown'});
   const reusedAt=Math.max(lastUse.get(cid)||0,old.releasedAt||0),retired=reusedAt>Number(job.stoppedAt||0);
   risks[cid]={...old,jobId:job.id,session:retired?false:!!s||old.session,activationUnknown:retired?false:s?.phase==='activating'||old.activationUnknown,...retired?{releasedAt:reusedAt}:{},updatedAt:Date.now()};
  }});return [...new Map(owned.map(s=>[String(s.cid),s])).values()];
 }
 async function cleanup(owned,onProgress){
  const rows=owned.map(s=>({cid:String(s.cid),generation:generations.get(String(s.cid))||0,state:'pending',at:Date.now()}));await onProgress(rows,false);
  await Promise.all(rows.map(async row=>{
   const check=()=>{if(released.has(row.cid)||(generations.get(row.cid)||0)!==row.generation)throw Object.assign(Error('账号已交由新任务使用，旧培养不再执行下线'),{code:'TRAINING_RELEASED'});};
   const expires=Date.now()+timeoutMs*4;const step=fn=>{check();const left=expires-Date.now();if(left<=0)throw Error('账号下线清理已超时');return withRequestDeadline(fn,{timeoutMs:Math.min(timeoutMs,left),label:'CID '+row.cid+' 下线清理'});};
   try{
    if(await step(()=>isProtected(row.cid)))throw Error('账号已设为保留，未自动下线');
    const opts={noAuthRetry:true,timeoutMs,beforeSend:check};
    // Same stop-task / untether / deactivate sequence as fleet teardown.
    let tasks=[];try{tasks=await step(()=>api.listTasks(opts));if(!Array.isArray(tasks))tasks=[];}catch{}
    for(const t of tasks.filter(t=>String(t.credential_id)===row.cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))await step(()=>api.stopTask(t.id,opts));
    const state=await step(()=>api.sessionStatus(opts));if(!Array.isArray(state?.sessions))throw Error('会话列表不完整');
    const session=state.sessions.find(s=>String(s.credential_id)===row.cid);
    if(session?.tethered_to!=null||session?.leader_credential_id!=null)await step(()=>api.untether(Number(row.cid),opts));
    let error;try{await step(()=>api.deactivate(Number(row.cid),opts));}catch(e){error=e;}
    const after=await step(()=>api.sessionStatus(opts));if(!Array.isArray(after?.sessions))throw Error('下线结果读取不完整');
    if(after.sessions.some(s=>String(s.credential_id)===row.cid&&!['offline','disconnected','inactive'].includes(String(s.status).toLowerCase())))throw error||Error('账号仍在线');
    check();row.state='offline';await update(risks=>{check();const r=risks[row.cid];if(!r)return;if(session)r.activationUnknown=false;if(r.activationUnknown){row.state='failed';row.error='当前未见在线会话，但停止前的上线请求结果未知；不阻止账号重新使用，可重试下线';r.session=true;}else{r.session=false;r.offlineAt=Date.now();}if(!r.intents.length&&!r.activationUnknown)delete risks[row.cid];});
   }catch(e){row.state=e.code==='TRAINING_RELEASED'?'released':'failed';row.error=e.message;}
   row.at=Date.now();await onProgress(rows,false);
  }));await onProgress(rows,true);return rows;
 }
 async function guard(path,method,body,cid){
  if(/^(GET|HEAD)$/i.test(method)||/^\/api\/session\/(deactivate|untether)$/.test(path)||/\/tasks\/[^/]+\/stop$/.test(path))return;
  const ids=[cid,body?.credential_id,body?.leader_credential_id,...(body?.credential_ids||[])].filter(x=>x!=null).map(String);
  if(!ids.length)return;
  // Historical consumption records are audit data, never account-wide locks.
  for(const id of ids){released.add(id);lastUse.set(id,Date.now());generations.set(id,(generations.get(id)||0)+1);}
  const risks=await read(TRAINING_RISK_KEY)||{};
  if(ids.some(id=>risks[id]?.session||risks[id]?.activationUnknown))await update(state=>{for(const id of ids)if(state[id])Object.assign(state[id],{session:false,activationUnknown:false,releasedAt:Date.now()});});

 }
 return {capture,cleanup,archive,guard,risks:async()=>await read(TRAINING_RISK_KEY)||{}};
}
