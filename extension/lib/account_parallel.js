import {archivedTrainingActivities,parallelActivity} from './batch_overview.js';
import {publicIssue,requeueFailures} from './training_retry.js';
import {createTrainingMeter} from './training_meter.js';
import {createTrainingBudget} from './training_shared_budget.js';
import {createTrainingBatchStore,trainingOverviewHeader} from './training_batch_store.js';
import {trainingCancellation,trainingStopJournal} from './training_stop.js';
import {duplicateRenameRows,archiveRenameBatch} from './rename_recovery.js';
import {RENAME_GENERATOR_VERSION} from './rename_names.js';
// Reuse the proven single-account engines in independent persisted lanes.
// All read/modify/write operations on the envelope are serialized; account IDs
// belong to exactly one lane, and the outer operation lock is released last.
export function parallelCount(options={}){
 const n=Number(options.concurrency??1);if(!Number.isSafeInteger(n)||n<1)throw Error('并发账号数必须为正整数');return n;
}
export function createAccountParallel({kind,makeWorker,options}){
 const {storage,api,lock}=options,rename=kind==='rename',key=rename?'pokefleet_trainer_rename_v1':'pokefleet_training_v1',sessionKey=rename?'pokefleet_rename_session_v1':'pokefleet_training_session_v1',previewKey=rename?'pokefleet_trainer_rename_draft_v1':'pokefleet_training_preview_v1',stopKey='pokefleet_training_stop_v1',owner=rename?'trainer-rename':'training';
 const journal=trainingStopJournal(options);let cancellation=trainingCancellation(),stopPromise=null,cleanupRuns=new Map(),skillQueue=Promise.resolve(),sharedCatalog=null,sharedReference=null;
 let meter=null,cleaning=null,stopping=false;
 const localKeys=new Set([key,sessionKey,previewKey,...(rename?[]:[stopKey])]);
 let writes=Promise.resolve(),smartBudget=createTrainingBudget(),working=false,starting=false,controlling=0,cancelled=false,workers=new Map(),identity=null;
 const batchStore=rename?null:createTrainingBatchStore(storage,key);
 const clone=structuredClone,read=batchStore?batchStore.read:async()=>(await storage.get(key))[key];
 const writeBatch=(p,extra,dirty)=>batchStore?batchStore.save(p,extra,dirty):storage.set({[key]:p,...extra});
 const ordered=fn=>{const task=writes.then(fn);writes=task.catch(()=>{});return task;};
 const replaceBatch=(p,extra,check)=>ordered(async()=>{check?.();await writeBatch(p,extra);laneRead=null;});
 const clearBatch=(extra,expectedId,archive=false)=>ordered(async()=>{
  const current=await read();
  if(current?.id!==expectedId)throw Error('培养记录已变化，请刷新运行记录');
  if(archive)await journal.archive(current);
  if(batchStore)await batchStore.clear(extra);else await storage.set({[key]:null,...extra});
  laneRead=null;
 });
 let pendingCheckpoint=null,laneRead=null;
 const transact=(fn,optional=false,dirty=null,expectedId=null)=>{
  pendingCheckpoint=null;
  const task=writes.then(async()=>{
   const saved=await read();
   if(expectedId!==null && saved?.id!==expectedId)return;
   if(!saved?.parallel){if(optional||(!rename&&cancelled))return;throw Error('并发批次已变化');}
   const p=batchStore?batchStore.draft(saved,dirty):saved,result=await fn(p);
   project(p);
   const owned=p.parallel.lanes.map(l=>l.values[sessionKey]).filter(Boolean);
   await writeBatch(p,{[sessionKey]:owned.length?{parallel:true,owned}:null},dirty);
   if(!rename && meter && p.id===identity && !p.stoppedAt){
    for(const i of dirty || p.parallel.lanes.keys()){
     const before=saved.parallel.lanes[i]?.values[key],after=p.parallel.lanes[i]?.values[key];
     if(before && after?.id===before.id)meter.complete((after.accountIndex||0)-(before.accountIndex||0));
    }
   }
   laneRead=null;
   return result;
  });
  writes=task.catch(()=>{});return task;
 };
 // Collect concurrent lane checkpoints into one durable transaction. All callers
 // wait for storage.set before continuing, including before a remote debit.
 function checkpoint(apply,laneIndex){
  if(rename)return transact(apply);
  if(!pendingCheckpoint){
   const group={updates:[],lanes:new Set()};
   group.saved=transact(current=>{
    if(pendingCheckpoint===group)pendingCheckpoint=null;
    for(const update of group.updates)update(current);
   },true,group.lanes).finally(()=>{if(pendingCheckpoint===group)pendingCheckpoint=null;});
   pendingCheckpoint=group;
  }
  pendingCheckpoint.lanes.add(laneIndex);pendingCheckpoint.updates.push(apply);
  return pendingCheckpoint.saved;
 }
 function readLanes(){
  if(!laneRead){
   const task=read().finally(()=>{if(laneRead===task)laneRead=null;});
   laneRead=task;
  }
  return laneRead;
 }
 function project(p){
  const jobs=p.parallel.lanes.map(l=>l.values[key]).filter(Boolean),states=jobs.map(j=>j.state),active=states.some(s=>['running','queued','waiting','stopping'].includes(s));
  p.pending=jobs.find(j=>j.pending)?.pending||null;
  if(!rename&&p.stoppedAt){p.state='stopped';p.updatedAt=Date.now();p.message=p.cleanup?.finishedAt?'批次已停止并释放；异常账号见收队明细':'已停止新操作，正在自动收队';return;}
  p.state=p.parallel.initializing?(rename?'running':'queued'):active?'running':states.includes('review')?'review':states.includes('paused')?'paused':p.parallel.lanes.some(l=>l.error)?'paused':'done';
  if(!rename&&states.includes('paused')&&!active&&p.parallel.lanes.some(l=>l.values[sessionKey])&&strandedWork(p.parallel).size)p.state='waiting';
  p.updatedAt=Date.now();p.message=p.parallel.message||`并发上限 ${p.parallel.limit} · ${states.filter(s=>['running','queued','waiting'].includes(s)).length} 个账号处理中 · ${jobs.filter(j=>j.pending).length} 个请求待核对`;
  const owned=new Set(p.parallel.lanes.map(l=>l.values[sessionKey]?.cid).filter(Boolean).map(String));
  for(const cid of Object.keys(p.parallel.activations||{}))if(!owned.has(cid))delete p.parallel.activations[cid];
 }
 function aggregate(p){
  if(!p?.parallel)return p;const jobs=p.parallel.lanes.map(l=>l.values[key]).filter(Boolean),first=jobs[0]||{},result={...first,...p};delete result.parallel;delete result.catalog;delete result.maxReference;
  const order=new Map((p.parallel.accountIds||[]).map((id,i)=>[String(id),i]));
  result.rows=jobs.flatMap(j=>j.rows||[]).sort((a,b)=>(order.get(String(a.credentialId??a.cid))??0)-(order.get(String(b.credentialId??b.cid))??0));
  if(!rename)result.accountIssues=jobs.flatMap(j=>{
   if(!j.accountIssues?.length)return [];
   const spent=new Set(j.rows.filter(r=>r.confirmedActions||r.evolved||r.smartDone).map(r=>String(r.credentialId)));
   return j.accountIssues.map(issue=>({...publicIssue(issue),retryable:issue.retryable&&!spent.has(issue.cid)}));
  });
  result.pendingRequests=jobs.filter(j=>j.pending).map(j=>j.pending);
  result.recoveries=jobs.filter(j=>j.recovery).map(j=>({...j.recovery,credentialId:j.recovery.cid||j.rows[j.index]?.credentialId||j.selection?.accountIds[j.accountIndex]}));
  if(!rename){
   const known=new Set(result.recoveries.map(r=>String(r.credentialId??r.cid)));
   for(const job of jobs)for(const d of job.readDeferrals||[]){
    if(!known.has(d.cid)){result.recoveries.push({...d,credentialId:d.cid});known.add(d.cid);}
   }
  }
  result.concurrentAccounts=p.parallel.awaitCapacity?0:p.parallel.limit;result.activeAccounts=p.parallel.awaitCapacity?[]:jobs.filter(j=>['running','queued','waiting'].includes(j.state)).map(j=>rename?j.rows.find(r=>!['success','failed','skipped'].includes(r.status))?.cid:j.rows[j.index]?.credentialId||j.selection?.accountIds[j.accountIndex]).filter(Boolean);
  result.session=p.parallel.lanes.some(l=>l.values[sessionKey])?{parallel:true,phase:p.parallel.lanes.some(l=>l.values[sessionKey]?.phase==='activating')?'activating':'online',owned:p.parallel.lanes.map(l=>l.values[sessionKey]).filter(Boolean)}:null;
  if(rename)result.reviewLanes=jobs.filter(j=>j.state==='review').map(j=>({cid:j.pending?.cid||j.rows?.find(r=>r.status==='checking')?.cid||j.rows?.find(r=>!['success','skipped','failed'].includes(r.status))?.cid||j.rows?.at(-1)?.cid,message:j.message}));
  if(rename)result.events=jobs.flatMap(j=>j.events||[]).sort((a,b)=>b.at-a.at).slice(0,200);
  else {result.log=p.log||[];result.logSequence=p.logSequence||0;result.accountIndex=jobs.reduce((n,j)=>n+(j.accountIndex||0),0);result.index=result.rows.findIndex(r=>!['done','partial','failed','skipped'].includes(r.state));if(result.index<0)result.index=result.rows.length;for(const field of ['accountResults','goalReports','smartDiagnostics'])result[field]=jobs.flatMap(j=>j[field]||[]);for(const field of ['completed','attempted','smartAccounts'])result[field]=Object.assign({},...jobs.map(j=>j[field]||{}));if(first.selection)result.selection={...first.selection,accountIds:p.parallel.accountIds};result.smart=first.smart;result.goals=jobs.find(j=>j.goals?.length)?.goals;}
  if(!rename&&p.stoppedAt){result.state='stopped';result.stopRequested=true;result.pausePending=false;result.activeAccounts=[];result.recovery=null;result.recoveries=[];}
  if(!rename && identity===p.id && meter) result.performance=meter.snapshot(p.parallel.lanes,key,sessionKey,!!p.stoppedAt);
  return result;
 }
 let currentReference=null;
 const rateWindows=new Map(),sharedReads=new Map();
 async function withinRateWindow(method,run,cid=null){
  const accountKey=method+'@'+cid,endpoint=rateWindows.get(method)||0,account=rateWindows.get(accountKey)||0;
  const until=Math.max(endpoint,account);
  if(until>Date.now())throw Object.assign(Error('LPM 限流冷却，本次请求尚未发送'),{status:429,trainingNotSent:true,retryAfterMs:until-Date.now(),rateLimitScope:account>endpoint?'credential':'endpoint'});
  rateWindows.delete(method);rateWindows.delete(accountKey);
  try{return await run();}catch(e){
   if(Number(e?.status)===429){
    const k=e.rateLimitScope==='credential'&&cid!=null?accountKey:method;
    rateWindows.set(k,Math.max(rateWindows.get(k)||0,Date.now()+Math.max(1500,e.retryAfterMs||0)));
   }
   throw e;
  }
 }
 const sharedRead=(name,args)=>{if(sharedReads.has(name))return sharedReads.get(name);const task=Promise.resolve().then(()=>withinRateWindow(name,()=>api[name](...args))).finally(()=>{if(sharedReads.get(name)===task)sharedReads.delete(name);});sharedReads.set(name,task);return task;};
 const base=makeWorker(options);
 function instances(p){
  if(identity!==p.id){workers=new Map();identity=p.id;currentReference=null;smartBudget=createTrainingBudget();meter=rename?null:createTrainingMeter(options.now??Date.now);}
  return p.parallel.lanes.map((lane,i)=>{
   if(!workers.has(i)){
    const virtual={get:async k=>{if(!localKeys.has(k))return storage.get(k);const current=await readLanes(),l=current?.id===p.id?current.parallel?.lanes[i]:null;let value=l?.values[k]??null;if(k===key&&value){if(!rename&&!sharedCatalog){const shared=(await storage.get('pokefleet_training_shared_v1')).pokefleet_training_shared_v1;sharedCatalog=current.parallel.catalog||shared?.catalog;sharedReference=current.parallel.maxReference||shared?.maxReference;}return {[k]:{...clone(value),...(sharedCatalog||current.parallel.catalog?{catalog:sharedCatalog||current.parallel.catalog}:{}),...(sharedReference||current.parallel.maxReference?{maxReference:sharedReference||current.parallel.maxReference}:{})}};}return {[k]:clone(value)};},set:async values=>{
     if(!rename&&values[key]?.catalog&&(values[key].catalog!==sharedCatalog||values[key].maxReference!==sharedReference)){sharedCatalog=values[key].catalog;sharedReference=values[key].maxReference;await storage.set({pokefleet_training_shared_v1:{catalog:sharedCatalog,maxReference:sharedReference}});}
     const shared=Object.fromEntries(Object.entries(values).filter(([k])=>!localKeys.has(k)));if(Object.keys(shared).length)await storage.set(shared);
     if(Object.keys(values).some(k=>localKeys.has(k)))await checkpoint(current=>{
      if(current.id!==p.id){if(!rename)return;throw Error('并发批次已变化');}const l=current.parallel.lanes[i];
      for(const [k,input]of Object.entries(values))if(localKeys.has(k)){
       const value=clone(!rename&&k===key&&input?{...input,catalog:undefined,maxReference:undefined}:input);if(k===key&&value){
        if(value.catalog){current.parallel.catalog=value.catalog;delete value.catalog;}if(value.maxReference){current.parallel.maxReference=value.maxReference;delete value.maxReference;}
        if(!rename&&!cancelled&&!current.stoppedAt){for(const entry of value.log||[])if((entry.sequence||0)>(l.logged||0)){current.log??=[];current.log.push({...entry,sequence:current.logSequence=(current.logSequence||0)+1});}l.logged=value.logSequence||l.logged;current.log=current.log?.slice(-300);}
       }
       if(!rename&&current.stoppedAt&&k===key&&value){value.state='stopped';value.stopRequested=true;value.recovery=null;}
       if(!rename&&current.stoppedAt&&k===sessionKey)continue;
       if(!rename&&k===key&&value?.smart){
        const rows=value.rows||[];
        if(!l.reserved||l.reserved.rows>rows.length)l.reserved={regular:0,xl:0,rows:0};
        for(let i=l.reserved.rows;i<rows.length;i++){
         const a=rows[i].smartAction;if(a)l.reserved[a.itemId===1302?'xl':'regular']+=a.count;
        }
        l.reserved.rows=rows.length;
       }
       l.values[k]=value;
      }
     },i);
    },remove:async k=>{if(localKeys.has(k))return virtual.set({[k]:null});return storage.remove(k);}};
    const token=cancellation, workerMeter=meter;
    const workerApi=new Proxy(api,{get(target,property){
     const fn=target[property];if(typeof fn!=='function')return fn;
     if(rename&&property!=='activate')return fn.bind(target);
     return async(...args)=>{
      if(!rename)token.check();
      if(property==='activate'){
       const status=await (rename?api.sessionStatus({noAuthRetry:true,timeoutMs:15000}):token.run(()=>sharedRead('sessionStatus',[{noAuthRetry:true,timeoutMs:15000,signal:token.signal}])));
       await transact(current=>{
        if(!rename)token.check();
        if(!Array.isArray(status?.sessions)||!Number.isInteger(Number(status.max_sessions)))throw Object.assign(Error('读不到登录名额，未发送上线请求'),{code:'TRAINING_BUSY'});
        const cid=String(args[0]),occupied=new Set([...status.sessions.map(s=>String(s.credential_id)),...Object.keys(current.parallel.activations||{})]);
        if(!occupied.has(cid)&&occupied.size>=Number(status.max_sessions))throw Object.assign(Error('没有空闲登录名额'),{code:'TRAINING_BUSY'});
        current.parallel.activations??={};current.parallel.activations[cid]=Date.now();
       },false,new Set());
      }
      if(rename)return fn.apply(target,args);
      token.check();
      const optionIndex={activate:1,deactivate:1,sessionStatus:0,listTasks:0,syncInventory:1,syncPokemon:1,getPlayer:1,useRareCandy:4,powerUpPokemon:4,evolvePokemon:3,useTrainingTM:3,changeTrainingForm:5,powerUpPreview:3}[property];
      if(optionIndex!=null)args[optionIndex]={...args[optionIndex],signal:token.signal,beforeSend:()=>token.check()};
      const invoke=()=>withinRateWindow(property,()=>workerMeter.observe(property,args[0],()=>fn.apply(target,args)),args[0]);
      if(property==='useTrainingTM'&&p.options.skillParallel===false){const task=skillQueue.then(()=>token.run(invoke));skillQueue=task.catch(()=>{});return task;}
      return token.run(()=>['sessionStatus','listTasks'].includes(property)?sharedRead(property,args):invoke());
     };
    }});
    workers.set(i,makeWorker({...options,coordinated:!rename,api:workerApi,storage:virtual,
     ...(!rename?{getSharedCatalog:()=>base.catalog(),loadMaxReference:()=>currentReference??=(options.loadMaxReference().catch(e=>{currentReference=null;throw e;}))}:{}),
     claimAccount:async job=>{
      if(!p.parallel.pool)return false;
      let next=null;
      await checkpoint(current=>{
       token.check();
       if(current.id!==p.id||current.stoppedAt)return;
       const lane=current.parallel.lanes[i],saved=lane.values[key],pool=current.parallel.pool;
       if(!saved||saved.id!==job.id||saved.pending||saved.selection.accountIds.length!==job.accountIndex)return;
       next=pool[0];
       if(next!=null){
        current.parallel.pool=pool.slice(1);
        lane.values[key]={...saved,selection:{...saved.selection,accountIds:[...saved.selection.accountIds,next]}};
       }
      },i);
      if(next==null)return false;
      job.selection.accountIds.push(next);
      return true;
     },
     withSmartBudget:async(job,plan,commit)=>{
      token.check();
      // Synchronous view of the most recent durable revisions includes every
      // completed save. Other lanes need not wait for this account's disk I/O.
      const current=batchStore.current();
      if(current?.id!==p.id||current.stoppedAt)throw Error('培养批次已变化');
      return smartBudget(current.parallel.lanes,i,key,plan,commit,job.smart);
     },lock:{...lock,acquireOperation:()=>{if(!rename)token.check();return lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')});},releaseOperation:async()=>{}},wake:async ms=>{if(!starting)await options.wake?.(ms);},emit:()=>{},notify:()=>{},heartbeat:()=>{}}));
   }
   return workers.get(i);
  });
 }
 async function publish(){const p=await read();if(!p?.parallel)return p;const view=aggregate(p);if(rename)options.notify?.({evt:'renameUpdated'});else options.emit?.({evt:'trainingProgress',job:view});return view;}
 async function releaseIfIdle(){
  const inFlight=()=>working||starting||controlling>0||[...workers.values()].some(c=>c.inFlight());
  const stopped=await read();if(!rename&&stopped?.stoppedAt){await lock.releaseOperation(owner);return true;}
  if(inFlight())return false;
  let p=await read();if(!p?.parallel)return rename?base.releaseIdle():false;
  // Old versions can retain a running aggregate after the last successful row.
  // Recompute only after every request has returned; pending writes and owned
  // sessions remain authoritative and must never be discarded to unlock capture.
  if(rename){
   await transact(current=>{
    if(inFlight()||current.parallel.initializing)return;
    for(const lane of current.parallel.lanes){const job=lane.values[key];
     if(job?.rows?.length&&!job.pending&&!lane.values[sessionKey]&&job.rows.every(r=>['success','failed','skipped'].includes(r.status))){job.state='done';job.message='本批次改名已结束';}
    }
   });
  }else if(!p.parallel.initializing){
   const check=batchStore.draft(p,new Set());
   project(check);
   if(check.state!==p.state||check.pending?.id!==p.pending?.id||Boolean(check.pending)!==Boolean(p.pending)){
    await transact(()=>{},false,new Set());
   }
  }
  p=await read();
  if(!p?.parallel||inFlight()||p.parallel.initializing||p.pending||p.parallel.lanes.some(l=>l.values[sessionKey])||['running','queued','waiting','stopping'].includes(p.state))return false;
  await lock.releaseOperation(owner);return true;
 }
 async function launch(args,draft=null){
  if(starting||working||controlling||cleaning||stopping)throw Error('已有运行中或待核对批次');starting=true;cancelled=false;if(!rename){cancellation=trainingCancellation();stopPromise=null;skillQueue=Promise.resolve();}let acquired=false,created=false;
  try{
   const previous=await read();
   if(!previous?.stoppedAt||rename){if(await base.busy())throw Error('已有运行中或待核对批次');}
   if(!rename&&(previous?.stoppedAt||previous?.parallel?.lanes.some(l=>l.values[key]?.accountIssues?.length))){
    await ordered(async()=>{const current=await read();if(current?.id===previous.id)await journal.archive(current);});
   }
   let ids,groups,excluded=[];const requested=parallelCount(args.options||draft?.options);
   if(rename&&duplicateRenameRows(draft.rows).length)throw Error('批次包含重复登录账号，请重新生成预览去重');
   if(rename){ids=draft.rows.filter(r=>r.status==='queued').map(r=>String(r.cid));}
   else if(args.selection){ids=[...new Set(args.selection.accountIds.map(String))];}
   else {
    groups=new Map();
    for(const row of await Promise.all(args.keys.map(options.getPokemon))){
     if(!row)continue;
     const cid=String(row.credentialId);
     if(!groups.has(cid))groups.set(cid,[]);
     groups.get(cid).push(row.key);
    }
    ids=[...groups.keys()];
   }
   if(!rename)await journal.guard('/api/session/activate','POST',{credential_ids:ids});
   if(!ids.length)throw Error('没有可执行账号');
   let capacity=requested,freeSlots=null,onlineIds=new Set();
   if(rename||args.options?.execution==='rotation'){
    const s=await (rename?api.sessionStatus({noAuthRetry:true,timeoutMs:15000}):cancellation.run(()=>api.sessionStatus({noAuthRetry:true,timeoutMs:15000})));if(!Array.isArray(s?.sessions)||!Number.isInteger(Number(s.max_sessions)))throw Error('读不到完整会话名额，未启动并发');
    const online=new Set(s.sessions.map(s=>String(s.credential_id)));onlineIds=online;freeSlots=Math.max(0,Number(s.max_sessions)-s.sessions.length);capacity=freeSlots+ids.filter(id=>online.has(id)).length;
    if(capacity<1&&(rename||!args.selection))throw Error('没有可用登录名额，请先结束占用会话');
    ids.sort((a,b)=>Number(online.has(b))-Number(online.has(a)));
   }
   const count=Math.max(1,Math.min(requested,capacity,ids.length)),buckets=Array.from({length:count},()=>[]);
   if(freeSlots===null)ids.forEach((id,i)=>buckets[i%count].push(id));
   else{
    const offline=ids.filter(id=>!onlineIds.has(id)),borrowed=ids.filter(id=>onlineIds.has(id));
    const offlineLanes=Math.min(count,freeSlots,offline.length);
    offline.forEach((id,i)=>buckets[i%Math.max(1,offlineLanes)].push(id));
    // Borrowed sessions stay online, so they cannot promise spare slots to a
    // later offline account. Only lanes backed by free slots take that work.
    borrowed.forEach((id,i)=>buckets[(offlineLanes+i)%count].unshift(id));
   }
   let pool=null;
   if(!rename&&args.selection){
    // Each worker owns its first CID. All other CIDs live in a durable FIFO.
    // Prefer already-online accounts; admissions still check live capacity.
    pool=ids.slice(count);
    for(let i=0;i<count;i++)buckets[i]=[ids[i]];
   }
   if(!rename)cancellation.check();
   await lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')});acquired=true;if(!rename)await options.interruptCapture?.();
   const p={id:crypto.randomUUID(),state:rename?'running':'queued',createdAt:Date.now(),options:args.options||draft.options,pending:null,selection:args.selection||draft?.selection,log:[],parallel:{excluded,...(pool?{pool,requested,awaitCapacity:capacity===0}:{}),limit:count,accountIds:rename?draft.rows.map(r=>String(r.cid)):ids,initializing:true,lanes:buckets.map(()=>({values:{}}))}};
   if(rename){
    // Validate all identities once, then reserve the complete set of prefixes
    // and persist every lane or none. A rejected lane must not consume names.
    const laneById=new Map();
    buckets.forEach((bucket,i)=>bucket.forEach(id=>laneById.set(id,i)));
    await base.startParallel(draft.id,q=>{
     const lanes=p.parallel.lanes;
     for(const lane of lanes)lane.values[key]={...q,id:crypto.randomUUID(),rows:[],options:{...q.options,concurrency:1}};
     for(const row of q.rows)lanes[laneById.get(String(row.cid))??0].values[key].rows.push(row);
     p.parallel.initializing=false;project(p);return p;
    },()=>{if(cancelled)throw Error('已停止启动后续账号');});
    created=true;laneRead=null;await options.wake?.(1);return publish();
   }
   cancellation.check();await replaceBatch(p,{[sessionKey]:null},()=>cancellation.check());created=true;const children=instances(p);
   try{
     const prepared=await Promise.allSettled(children.map((child,i)=>{
      cancellation.check();
      return child.queue({...args,options:{...args.options,concurrency:1},...(args.selection?{selection:{...args.selection,accountIds:buckets[i]}}:{keys:buckets[i].flatMap(id=>groups.get(id))})});
     }));
     const failure=prepared.find(r=>r.status==='rejected');
     if(failure)throw failure.reason;
     cancellation.check();
    await transact(v=>{
     const par=v.parallel;
     if(par.pool?.length&&par.limit<requested){
      const template=clone(par.lanes[0].values[key]);
      template.selection.accountIds=[];par.template=template;
     }
     par.initializing=false;
    });await storage.remove(previewKey);await options.wake?.(1);return publish();
   }catch(e){await Promise.allSettled(children.map(c=>c.stop()));await transact(v=>{v.parallel.initializing=false;v.parallel.message='并发启动未完成：'+e.message;v.parallel.lanes.forEach(l=>{if(!l.values[key])l.error=e.message;});});throw e;}
  }finally{starting=false;if(acquired&&!created)await lock.releaseOperation(owner);await releaseIfIdle();}
 }
 // Expand only while unused capacity could help. Normal full-capacity batches
 // never poll the server for extra seats. A new lane is created atomically with
 // its first CID, before any network work can start.
 let lastCapacityCheck=0;
 async function grow(p){
  const par=p.parallel;
  if(!par.awaitCapacity&&(!par.template||!par.pool?.length||par.limit>=par.requested))return p;
  if(!par.awaitCapacity&&Date.now()-lastCapacityCheck<4000)return p;
  lastCapacityCheck=Date.now();
  const status=await cancellation.run(()=>sharedRead('sessionStatus',[{noAuthRetry:true,timeoutMs:15000,signal:cancellation.signal}]));
  if(!Array.isArray(status?.sessions)||!Number.isSafeInteger(Number(status.max_sessions)))return p;
  const ids=new Set([...par.pool,...par.lanes.flatMap(l=>{
   const j=l.values[key];return j?.selection?.accountIds.slice(j.accountIndex)||[];
  })]);
  const online=status.sessions.filter(s=>ids.has(String(s.credential_id))).length;
  const slots=Math.min(par.requested,Math.max(0,Number(status.max_sessions)-status.sessions.length)+online);
  if(slots<=0||!par.awaitCapacity&&slots<=par.limit)return p;
  await transact(current=>{
   cancellation.check();if(current.id!==p.id||current.stoppedAt)return;
   const next=current.parallel;next.awaitCapacity=false;
   while(next.pool.length&&next.lanes.length<slots&&next.template){
    const cid=next.pool.shift(),job=clone(next.template);job.id=crypto.randomUUID();job.selection.accountIds=[cid];
    for(const g of job.goals||[])g.selection.accountIds=[cid];
    next.lanes.push({values:{[key]:job}});
   }
   next.limit=next.lanes.length;
   if(!next.pool.length||next.limit>=next.requested)delete next.template;
  });
  return read();
 }
 function strandedWork(par,readyBy=Infinity){
  const candidates=new Map();
  par.lanes.forEach((lane,index)=>{
   const job=lane.values[key],owned=lane.values[sessionKey];
   if(job?.state!=='paused'||!owned||!job.accountIssues?.some(i=>i.outcome==='session'&&!i.resolvedAt))return;
   // An account already started or carrying an intent stays with its owner.
   const cids=job.selection?job.selection.accountIds.slice(job.accountIndex):
     job.rows.slice(job.index).map(r=>r.credentialId);
   // Read-only deferrals are removed from selection.accountIds while they wait.
   for(const ticket of job.readDeferrals||[])if(ticket.nextAt<=readyBy)cids.push(ticket.cid);
   for(const id of cids){
    const cid=String(id);
    if(cid===String(owned.cid)||job.pending&&String(job.pending.before?.credentialId)===cid)continue;
    if(job.rows.some(r=>String(r.credentialId)===cid&&(r.confirmedActions||r.spent?.dust||r.confirmedSpent||!['queued','running'].includes(r.state))))continue;
    candidates.set(cid,index);
   }
  });
  for(const cid of par.pool||[])candidates.set(String(cid),null);
  return candidates;
 }
 async function replaceUnavailable(p){
  const par=p.parallel;
  if(rename||!par.lanes.some(l=>l.values[sessionKey]&&l.values[key]?.state==='paused'&&l.values[key]?.accountIssues?.some(x=>x.outcome==='session'&&!x.resolvedAt)))return p;
  const available=par.lanes.filter(l=>['running','queued','waiting'].includes(l.values[key]?.state)).length;
  const now=(options.now??Date.now)();
  if(available>=par.limit||now-lastReplacement<1750)return p;
  const candidates=strandedWork(par,now);if(!candidates.size)return p;
  lastReplacement=now;
  const status=await cancellation.run(()=>sharedRead('sessionStatus',[{noAuthRetry:true,timeoutMs:10000,signal:cancellation.signal}]));
  if(!Array.isArray(status?.sessions)||!Number.isSafeInteger(Number(status.max_sessions)))return p;
  const online=new Set(status.sessions.map(s=>String(s.credential_id)));
  let spare=Math.max(0,Number(status.max_sessions)-online.size);
  const take=[];
  for(const cid of candidates.keys()){
   if(!online.has(cid)){if(spare<=0)continue;spare--;}
   take.push(cid);if(take.length>=par.limit-available)break;
  }
  if(!take.length)return p;
  await transact(current=>{
   cancellation.check();if(current.id!==p.id||current.stoppedAt)return;
   const next=current.parallel,actual=strandedWork(next,now);
   for(const cid of take){
    if(!actual.has(cid))continue;
    const source=actual.get(cid);
    const parent=(source==null?next.lanes.find(l=>l.values[key]?.state==='paused'):next.lanes[source])?.values[key];
    if(!parent)continue;
    const job={...parent,id:crypto.randomUUID(),state:'queued',index:0,accountIndex:0,
     attempted:{},completed:{},accountResults:[],accountIssues:[],rows:[],goalReports:[],smartDiagnostics:[],smartAccounts:{},
     pending:null,readDeferrals:[],recovery:null,retryCounter:null,finishedAt:null,log:[],logSequence:0};
    if(parent.selection)job.selection={...parent.selection,accountIds:[cid]};
    if(parent.goals)job.goals=parent.goals.map(g=>({...g,selection:{...g.selection,accountIds:[cid]}}));
    if(source!=null){
      const ticket=parent.readDeferrals?.find(d=>String(d.cid)===cid);
      if(ticket){
       job.retryCounter=ticket;
       parent.readDeferrals=parent.readDeferrals.filter(d=>String(d.cid)!==cid);
      }
      const moving=parent.rows.slice(parent.index).filter(r=>String(r.credentialId)===cid);
      job.rows=moving.map(r=>({...r,state:'queued'}));
      if(moving.length)parent.rows=parent.rows.filter(r=>!moving.includes(r));
      if(parent.selection)parent.selection={...parent.selection,accountIds:parent.selection.accountIds.filter((c,i)=>i<parent.accountIndex||String(c)!==cid)};
      if(parent.smartAccounts?.[cid]){job.smartAccounts[cid]=parent.smartAccounts[cid];delete parent.smartAccounts[cid];}
    }else next.pool=next.pool.filter(id=>String(id)!==cid);
    next.lanes.push({values:{[key]:job}});
   }
  });
  return read();
 }
 let lastReplacement=0;
 async function control(method,args){
  if(method==='stop')cancelled=true;
  const p=await read();
  if(args?.jobId && args.jobId!==p?.id)throw Error('培养批次已变化，请刷新运行记录');
  if(!p?.parallel)return base[method](args);
  if(['resume','reconcile','closeReviewed','cleanup'].includes(method)&&(working||starting))throw Error('仍在处理当前请求，请等待');
  if(method==='resume'&&p.parallel.lanes.some(l=>!l.values[key]))throw Error('批次启动未完成，请重新生成预览后开始，已确认成功的账号仍会跳过');
  if(method==='resume'&&rename&&duplicateRenameRows(aggregate(p).rows).length)throw Error('旧批次包含重复登录账号，请结束并归档后重新预览');
  if(method==='resume'&&p.pending)throw Error('请先核对未完成请求');
  const children=instances(p),outcomes=await Promise.allSettled(children.map(async(c,i)=>{
   const job=p.parallel.lanes[i].values[key];if(!job)return;
   if(method==='resume'&&!(rename?job.state==='paused'||job.state==='done'&&job.rows.some(r=>r.status==='failed'):['paused','waiting'].includes(job.state)))return;
   if(method==='cleanup'&&!p.parallel.lanes[i].values[sessionKey])return;
   if(method==='reconcile'&&!job.pending&&!(rename&&(p.parallel.lanes[i].values[sessionKey]||job.state==='review')))return;
   if(method==='closeReviewed'&&!job.pending)return;
   if(method==='resume'&&rename&&job.rows.every(r=>['success','skipped'].includes(r.status))){await transact(v=>{v.parallel.lanes[i].values[key].state='done';});return;}
   return c[method](args);
  }));
  if(method==='cleanup'&&!rename){
   const rows=outcomes.flatMap((outcome,i)=>{
    const session=p.parallel.lanes[i].values[sessionKey];if(!session)return [];
    return [{cid:String(session.cid),state:outcome.status==='fulfilled'?'released':'failed',...(outcome.status==='rejected'?{error:outcome.reason.message}:{})}];
   });
   await transact(v=>{if(!v.stoppedAt)v.sessionCleanup={rows,updatedAt:Date.now()};},true,new Set(),p.id);
   return publish();
  }
  await publish();await releaseIfIdle();const errors=outcomes.filter(r=>r.status==='rejected');if(errors.length)throw Error(errors.map(r=>r.reason.message).join('；'));return publish();
 }
 const result={...base,
  async overview(){
   const data=await storage.get([key,sessionKey]);
   const head=data[key],cached=batchStore?.current();
   const job=rename?head:cached?.id&&cached.id===head?.id?cached:await trainingOverviewHeader(storage,key,head);
   const current=parallelActivity(kind,job,data[sessionKey]);
   if(rename)return current;
   return [current,...archivedTrainingActivities(await journal.unfinished(),job?.id)].filter(Boolean);
  },
  status:async(known)=>{const p=await read();if(!p?.parallel)return base.status();
   if(!rename&&known?.id===p.id&&known.updatedAt===p.updatedAt&&known.state===p.state&&known.cleanupAt===(p.cleanup?.updatedAt??null)){
    return {unchanged:true,id:p.id,performance:identity===p.id?meter?.snapshot(p.parallel.lanes,key,sessionKey,!!p.stoppedAt):null};
   }
   return aggregate(p);},
  releaseIdle:releaseIfIdle,
  inFlight:()=>!rename&&cancellation.signal.aborted?false:working||starting||controlling>0||base.inFlight()||[...workers.values()].some(c=>c.inFlight()),
  busy:async()=>{const p=await read();if(!rename&&p?.stoppedAt)return false;return p?.parallel?working||starting||controlling>0||!!p.pending||p.parallel.lanes.some(l=>l.values[sessionKey])||['running','queued','waiting'].includes(p.state):base.busy();},
  start:async args=>{const d=(await storage.get(previewKey))[previewKey];if(!d)return base.start(args);if(rename&&d.nameGeneratorVersion!==RENAME_GENERATOR_VERSION)throw Error('取名规则已更新，请重新生成预览');if(rename&&parallelCount(d.options)===1)return base.start(args);if((rename?d.id!==args.draftId:d.token!==args.token)||d.consumed||Date.now()-d.createdAt>300000)throw Error('预览已失效，请重新预览');return launch({selection:d.selection,options:d.options,goals:d.goals,keys:d.rows.filter(r=>!r.error).map(r=>r.key)},d);},
  tick:async()=>{
   let p=await read();if(!p?.parallel)return base.tick();if(working||starting||controlling||cleaning||!['running','queued','waiting'].includes(p.state))return;
   working=true;options.heartbeat?.(true);let timer,pumping=false;const active=new Set(),tasks=new Set(),children=instances(p);
   const run=(c,i)=>{
    if(active.has(i)||(!rename&&active.size>=p.parallel.limit))return;active.add(i);
    const task=(async()=>{try{await c.tick();}catch(e){await transact(v=>{if(v.id!==p.id)return;v.parallel.lanes[i].error=e.message;const j=v.parallel.lanes[i].values[key];if(j){j.state=v.stoppedAt?'stopped':j.pending?'review':'paused';j.message=e.message;}},true);}})().finally(()=>{active.delete(i);tasks.delete(task);});tasks.add(task);
   };
   const pump=async()=>{if(pumping||cancelled||active.size===children.length&&(!p.parallel.template||Date.now()-lastCapacityCheck<4000))return;pumping=true;try{
    let current=await read();if(current?.id!==p.id||current.stoppedAt)return;
    if(!rename){current=await replaceUnavailable(await grow(current));if(current?.id!==p.id||current.stoppedAt||current.parallel.awaitCapacity)return;p=current;children.splice(0,children.length,...instances(current));}
    children.forEach((c,i)=>{const j=current.parallel.lanes[i].values[key];if(j&&['running','queued','waiting'].includes(j.state)&&(!j.recovery||j.recovery.nextAt<=Date.now()))run(c,i);});
   }finally{pumping=false;}};
   try{
    await lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')});
    // A long-running lane must not prevent another lane's due retry from running.
    if(!rename){p=await replaceUnavailable(await grow(p));if(!p||p.stoppedAt||p.parallel.awaitCapacity)return;children.splice(0,children.length,...instances(p));}
    children.forEach((c,i)=>{const j=p.parallel.lanes[i].values[key];if(j&&['running','waiting','queued'].includes(j.state)&&(!j.recovery||j.recovery.nextAt<=Date.now()))run(c,i);});timer=setInterval(()=>{void pump().catch(()=>{});},500);
    while(tasks.size)await Promise.race([...tasks]);
   }finally{clearInterval(timer);working=false;options.heartbeat?.(false);await publish();await releaseIfIdle();const next=await read();if(['running','queued','waiting'].includes(next?.state))await options.wake?.(1000);}
  },
  recover:async()=>{const p=await read();
   if(!rename)for(const archived of await journal.unfinished())if(archived.id!==p?.id)void finishStop(archived);
   if(!rename&&p?.stoppedAt){cancellation.cancel();await lock.releaseOperation(owner);if(!p.cleanup?.finishedAt)return stopTraining();return publish();}if(!p?.parallel)return base.recover();
   if(rename&&duplicateRenameRows(aggregate(p).rows).length){await Promise.allSettled(instances(p).map(c=>c.stop()));await transact(v=>{v.parallel.initializing=false;v.parallel.message='旧批次存在重复登录账号，已暂停；请结束并归档后重新预览';});}
   else if(p.parallel.initializing){
    await Promise.allSettled(instances(p).map(c=>c.stop()));
    await transact(v=>{v.parallel.initializing=false;v.parallel.message='批次启动被中断，已暂停；请重新生成预览后开始';v.parallel.lanes.forEach(l=>{if(!l.values[key])l.error='启动中断，请重新预览';});});
   }else await Promise.all(instances(p).map(c=>c.recover()));
   await publish();await releaseIfIdle();
  },
 };
 for(const method of ['stop','resume','reconcile',...(rename?[]:['cleanup','closeReviewed'])])result[method]=async args=>{controlling++;let value;try{value=await control(method,args);}finally{controlling--;await releaseIfIdle();}return (await read())?.parallel?publish():value;};
 if(!rename){result.queue=async args=>launch(args);result.preempt=async name=>{const p=await read();if(!p?.parallel)return base.preempt(name);const results=await Promise.all(instances(p).map(c=>c.preempt(name)));await publish();await releaseIfIdle();return working||results.some(Boolean);};}
 for(const method of ['preview','readAccounts','refreshMetadata','previewGoals','previewRules','estimate'])if(base[method])result[method]=async args=>{
  const p=await read();if((starting||working)&&!p?.stoppedAt||p?.parallel&&(await result.busy()))throw Error('请先暂停并核对请求、清理并发会话');
  return base[method](args);
 };
 if(rename)result.archive=async args=>{
  if(controlling||starting)throw Error('正在处理改名操作，请稍后再结束批次');
  controlling++;cancelled=true;
  try{
   await control('stop');if(working||base.inFlight()||[...workers.values()].some(c=>c.inFlight()))throw Error('请求尚未结束，请稍后再归档');
   await lock.acquireOperation({owner,kind,label:'改名已暂停，正在结束批次'});
   const p=await read(),journal=(await storage.get(sessionKey))[sessionKey],owned=journal?.owned??(journal?[journal]:[]);
   if(owned.some(s=>s.phase==='activating'&&(!args?.acknowledgeOffline||Date.now()-Number(s.at||Date.now())<60000)))throw Error('有上线结果尚未确认，请至少等待一分钟，并在 LPM 确认离线后再结束批次');
   const children=p?.parallel?instances(p):p?[base]:[];
   const cleanup=await Promise.allSettled(children.map(c=>c.cleanupForArchive(args)));
   const errors=cleanup.filter(r=>r.status==='rejected');if(errors.length)throw Error(errors.map(r=>r.reason.message).join('；'));
   const raw=await read(),view=await result.status();return await archiveRenameBatch({storage,api,lock,raw,view,acknowledgeOffline:args?.acknowledgeOffline===true});
  }finally{controlling--;await releaseIfIdle();options.notify?.({evt:'renameUpdated'});}
 };

 async function finishStop(p){
  if(cleanupRuns.has(p.id))return cleanupRuns.get(p.id);
  let reportAt=0,preserved=[];
  const progress=async(rows,done,error)=>{
   const updatedAt=Date.now();
   if(!done && reportAt && updatedAt-reportAt<250)return;
   reportAt=updatedAt;
   const cleanup={rows:[...preserved,...clone(rows)],updatedAt,...done?{finishedAt:updatedAt}:{},...error?{error:error.message}:{}};
   await transact(v=>{v.cleanup=cleanup;},true,new Set(),p.id);
   if(done)await journal.finishArchived(p.id,cleanup);
   if((await read())?.id===p.id)await publish();
  };
  const cleanupWork=(async()=>{
   const risks=await journal.risks();
   const all=p.stoppedSessions||await journal.capture(p,sessionKey,key);
   const owned=all.filter(s=>risks[String(s.cid)]?.jobId===p.id&&risks[String(s.cid)].session);
   const retrying=new Set(owned.map(s=>String(s.cid)));
   const previous=new Map((p.cleanup?.rows||[]).map(row=>[String(row.cid),row]));
   for(const session of all){
    const cid=String(session.cid);
    if(retrying.has(cid))continue;
    const row=previous.get(cid);
    if(row&&['offline','released'].includes(row.state)){preserved.push(row);continue;}
    const risk=risks[cid];
    const offline=risk?.jobId===p.id && risk.offlineAt && !risk.releasedAt;
    preserved.push({cid,state:offline?'offline':'released',at:Date.now()});
   }
   await journal.cleanup(owned,progress,p.id);
  })().catch(e=>progress([],true,e)).finally(()=>{cleanupRuns.delete(p.id);});
  cleanupRuns.set(p.id,cleanupWork);return cleanupWork;
 }
 function cancelParallelNow(){
  // Kill dispatch synchronously, including all lanes, before any persisted cleanup.
  cancelled=true;cancellation.cancel();sharedReads.clear();for(const worker of workers.values())worker.cancelNow?.();base.cancelNow?.();
 }
 function stopTraining(args){
  if(args?.jobId){
   const stopExpected=p=>starting||p?.id!==args.jobId
    ?Promise.reject(Error('培养批次已变化，请刷新运行记录')):stopTraining();
   const current=batchStore.current();
   return current?stopExpected(current):read().then(stopExpected);
  }
  cancelParallelNow();
  if(stopPromise)return stopPromise;
  stopping=true;const fence=journal.fence();
  stopPromise=(async()=>{
   let p=await read();if(!p){await lock.releaseOperation(owner);return null;}
   if(!p.parallel){const session=(await storage.get(sessionKey))[sessionKey];p={...p,parallel:{limit:1,accountIds:p.selection?.accountIds||[],lanes:[{values:{[key]:clone(p),[sessionKey]:session}}]}};await replaceBatch(p,{});}
   await transact(v=>{if(v.stoppedAt)return;v.stoppedAt=Date.now();v.stopRequested=true;v.parallel.initializing=false;v.cleanup={rows:[],updatedAt:v.stoppedAt};v.log??=[];v.log.push({at:v.stoppedAt,sequence:v.logSequence=(v.logSequence||0)+1,text:'停止信号已生效；已停止新操作，正在自动收队'});});
   p=await read();const owned=await journal.capture(p,sessionKey,key,fence);await transact(v=>{v.stoppedSessions??=owned;for(const lane of v.parallel.lanes)lane.values[sessionKey]=null;});p=await read();await lock.releaseOperation(owner);void finishStop(p);return publish();
  })().catch(error=>{stopPromise=null;throw error;}).finally(()=>{stopping=false;});return stopPromise;
 }
 if(!rename){
  result.inspectIssue=async({jobId,id}={})=>{
   const p=await read();if(!p?.parallel||p.id!==jobId||p.stoppedAt)throw Error('批次已变化，请刷新');
   const lane=p.parallel.lanes.findIndex(l=>l.values[key]?.accountIssues?.some(i=>i.id===id));
   if(lane<0)throw Error('找不到这条记录');
   const child=instances(p)[lane];if(child.inFlight())throw Error('该账号正在执行，请稍后再查');
   controlling++;try{await child.inspectIssue({id});return await publish();}finally{controlling--;await releaseIfIdle();}
  };
  result.retryFailures=async({jobId,cids}={})=>{
   if(!Array.isArray(cids)||!cids.length)throw Error('请选择本批可重跑的失败账号');
   const allowed=new Set(cids.map(String));
   let count=0;controlling++;
   try{
    if(working||starting||controlling!==1)throw Error('请在本次处理结束后重跑失败账号');
    await transact(batch=>{
     if(batch.id!==jobId||batch.stoppedAt||batch.pending||!['done','paused'].includes(batch.state))throw Error('批次状态已变化，请刷新后重试');
     for(const lane of batch.parallel.lanes){
      const job=lane.values[key];if(!job||lane.values[sessionKey])continue;
      count+=requeueFailures(job,allowed,Date.now());
     }
     if(!count)throw Error('没有可安全重跑的失败账号。结果未知、已产生消耗或仍在冷却的账号单独保留。');
     batch.log??=[];batch.log.push({at:Date.now(),sequence:batch.logSequence=(batch.logSequence||0)+1,text:'仅重新排队 '+count+' 个失败账号，沿用原计划和剩余预算'});
    });
    await options.wake?.(1);return publish();
   }finally{controlling--;}
  };
  result.stop=stopTraining;
  result.cancelNow=cancelParallelNow;
  result.guard=journal.guard;
  result.cleanup=async(args={})=>{
   if(controlling||cleaning)throw Error('正在处理培养操作');
   const request={};cleaning=request;
   try{
    let p=await read();
    if(args.jobId && args.jobId!==p?.id)throw Error('培养批次已变化，请刷新运行记录');
    // Give legacy batches the same ID-scoped checkpoint/abort protection.
    if(p?.id&&!p.parallel&&!p.stoppedAt){
     const session=(await storage.get(sessionKey))[sessionKey];
     p={...p,parallel:{limit:1,accountIds:p.selection?.accountIds||[],lanes:[{values:{[key]:clone(p),[sessionKey]:session}}]}};
     await replaceBatch(p,{},()=>{if(cleaning!==request||controlling||stopping)throw Error('本次清理已结束');});
    }
    if(cleaning!==request||controlling||stopping)throw Error('本次清理已结束');
    if(!p?.stoppedAt)return await control('cleanup',{...args,jobId:p?.id});
    void finishStop(p);return publish();
   }finally{if(cleaning===request)cleaning=null;await releaseIfIdle();}
  };
  result.resume=async args=>{
   if(controlling||cleaning)throw Error('正在处理培养操作');
   controlling++;
   try{const p=await read();if(p?.stoppedAt)throw Error('本批次已停止并结束，请从设置建立新批次');return await control('resume',args);}
   finally{controlling--;await releaseIfIdle();}
  };
  result.preempt=async()=>{await stopTraining();return false;};
  let clearing=null;
  result.clearRecords=(args={})=>{
   if(clearing && clearing.id===args.jobId)return clearing.task;
   if(controlling||starting)return Promise.reject(Error('正在处理培养操作，请稍后重试'));
   controlling++;
   const task=(async()=>{
    const p=await read();
    if(!p||p.id!==args.jobId)throw Error('培养记录已更新，请刷新运行记录');
    const endingPaused=p.state==='paused'&&args.endPaused===true;
    const terminal=['done','closed'].includes(p.state);
    if(!p.stoppedAt&&!terminal&&!endingPaused)throw Error('请先停止培养，再结束本批');
    // A paused run can own sessions or debit intents just like an active run.
    // Capture them durably before removing the visible record; network cleanup
    // continues under the original batch ID.
    cleaning=null;
    const sessions=p.parallel?p.parallel.lanes.some(l=>l.values[sessionKey]):!!(await storage.get(sessionKey))[sessionKey];
    const issues=(p.parallel?.lanes.map(l=>l.values[key])||[p]).some(job=>job?.accountIssues?.length);
    if((!p.stoppedAt&&(endingPaused||sessions||p.pending))||(p.stoppedAt&&!p.stoppedSessions))await stopTraining();
    await clearBatch({[sessionKey]:null,[previewKey]:null},p.id,!!(p.stoppedAt||endingPaused||sessions||p.pending||issues));
    await lock.releaseOperation(owner);
    options.emit?.({evt:'trainingProgress',job:null});
    return null;
   })().finally(()=>{controlling--;clearing=null;});
   clearing={id:args.jobId,task};return task;
  };
 }
 return result;
}
