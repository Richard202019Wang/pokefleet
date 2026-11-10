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
 const localKeys=new Set([key,sessionKey,previewKey,...(rename?[]:[stopKey])]);
 let writes=Promise.resolve(),smartPlans=Promise.resolve(),working=false,starting=false,controlling=0,cancelled=false,workers=new Map(),identity=null;
 const clone=structuredClone,read=async()=>(await storage.get(key))[key];
 const transact=fn=>{const task=writes.then(async()=>{const p=await read();if(!p?.parallel)throw Error('并发批次已变化');const result=await fn(p);project(p);await storage.set({[key]:p,[sessionKey]:p.parallel.lanes.some(l=>l.values[sessionKey])?{parallel:true,owned:p.parallel.lanes.map(l=>l.values[sessionKey]).filter(Boolean)}:null});return result;});writes=task.catch(()=>{});return task;};
 function project(p){
  const jobs=p.parallel.lanes.map(l=>l.values[key]).filter(Boolean),states=jobs.map(j=>j.state),active=states.some(s=>['running','queued','waiting','stopping'].includes(s));
  p.pending=jobs.find(j=>j.pending)?.pending||null;
  p.state=!rename&&p.parallel.stopSignalAt?'paused':p.parallel.initializing?(rename?'running':'queued'):active?'running':states.includes('review')?'review':states.includes('paused')?'paused':p.parallel.lanes.some(l=>l.error)?'paused':'done';
  p.updatedAt=Date.now();p.message=p.parallel.message||`并发上限 ${p.parallel.limit} · ${states.filter(s=>['running','queued','waiting'].includes(s)).length} 个账号处理中 · ${jobs.filter(j=>j.pending).length} 个请求待核对`;
  const owned=new Set(p.parallel.lanes.map(l=>l.values[sessionKey]?.cid).filter(Boolean).map(String));
  for(const cid of Object.keys(p.parallel.activations||{}))if(!owned.has(cid))delete p.parallel.activations[cid];
 }
 function aggregate(p){
  if(!p?.parallel)return p;const jobs=p.parallel.lanes.map(l=>l.values[key]).filter(Boolean),first=jobs[0]||{},result={...first,...p};delete result.parallel;delete result.catalog;delete result.maxReference;
  const order=new Map((p.parallel.accountIds||[]).map((id,i)=>[String(id),i]));
  result.rows=jobs.flatMap(j=>j.rows||[]).sort((a,b)=>(order.get(String(a.credentialId??a.cid))??0)-(order.get(String(b.credentialId??b.cid))??0));if(!rename&&p.parallel.stopSignalAt){result.stopRequested=true;result.pausePending=false;result.stopSettling=!p.parallel.stopFinishedAt;result.message=p.parallel.message||'已暂停，后台正在清理会话；未确认请求不会重发';}
  result.pendingRequests=jobs.filter(j=>j.pending).map(j=>j.pending);
  result.recoveries=jobs.filter(j=>j.recovery).map(j=>({...j.recovery,credentialId:j.rows[j.index]?.credentialId||j.selection?.accountIds[j.accountIndex]}));
  result.concurrentAccounts=p.parallel.limit;result.activeAccounts=(!rename&&p.parallel.stopSignalAt?[]:jobs.filter(j=>['running','queued','waiting'].includes(j.state)).map(j=>rename?j.rows.find(r=>!['success','failed','skipped'].includes(r.status))?.cid:j.rows[j.index]?.credentialId||j.selection?.accountIds[j.accountIndex]).filter(Boolean));
  result.session=p.parallel.lanes.some(l=>l.values[sessionKey])?{parallel:true,phase:p.parallel.lanes.some(l=>l.values[sessionKey]?.phase==='activating')?'activating':'online',owned:p.parallel.lanes.map(l=>l.values[sessionKey]).filter(Boolean)}:null;
  if(rename)result.reviewLanes=jobs.filter(j=>j.state==='review').map(j=>({cid:j.pending?.cid||j.rows?.find(r=>r.status==='checking')?.cid||j.rows?.find(r=>!['success','skipped','failed'].includes(r.status))?.cid||j.rows?.at(-1)?.cid,message:j.message}));
  if(rename)result.events=jobs.flatMap(j=>j.events||[]).sort((a,b)=>b.at-a.at).slice(0,200);
  else {result.log=p.log||[];result.logSequence=p.logSequence||0;result.accountIndex=jobs.reduce((n,j)=>n+(j.accountIndex||0),0);result.index=result.rows.findIndex(r=>!['done','partial','failed','skipped'].includes(r.state));if(result.index<0)result.index=result.rows.length;for(const field of ['accountResults','goalReports','smartDiagnostics'])result[field]=jobs.flatMap(j=>j[field]||[]);for(const field of ['completed','attempted','smartAccounts'])result[field]=Object.assign({},...jobs.map(j=>j[field]||{}));if(first.selection)result.selection={...first.selection,accountIds:p.parallel.accountIds};result.smart=first.smart;result.goals=jobs.find(j=>j.goals?.length)?.goals;}
  return result;
 }
 const base=makeWorker(options);
 function instances(p){
  if(identity!==p.id){workers=new Map();identity=p.id;}
  return p.parallel.lanes.map((lane,i)=>{
   if(!workers.has(i)){
    const virtual={get:async k=>{if(!localKeys.has(k))return storage.get(k);const current=await read(),l=current?.id===p.id?current.parallel?.lanes[i]:null;let value=l?.values[k]??null;if(k===key&&value)value={...value,...(current.parallel.catalog?{catalog:current.parallel.catalog}:{}),...(current.parallel.maxReference?{maxReference:current.parallel.maxReference}:{})};return {[k]:clone(value)};},set:async values=>{
     const shared=Object.fromEntries(Object.entries(values).filter(([k])=>!localKeys.has(k)));if(Object.keys(shared).length)await storage.set(shared);
     if(Object.keys(values).some(k=>localKeys.has(k)))await transact(current=>{
      if(current.id!==p.id)throw Error('并发批次已变化');const l=current.parallel.lanes[i];
      for(const [k,input]of Object.entries(values))if(localKeys.has(k)){
       const value=clone(input);if(k===key&&value){
        if(value.catalog){current.parallel.catalog=value.catalog;delete value.catalog;}if(value.maxReference){current.parallel.maxReference=value.maxReference;delete value.maxReference;}
        if(!rename){for(const entry of value.log||[])if((entry.sequence||0)>(l.logged||0)){current.log??=[];if(!(/^(培养已暂停，值守不会自动重启|应用已重新启动，培养保留在断点)/.test(entry.text)&&current.log.slice(-60).some(e=>e.text===entry.text&&Math.abs(e.at-entry.at)<120000)))current.log.push({...entry,sequence:current.logSequence=(current.logSequence||0)+1});}l.logged=value.logSequence||l.logged;current.log=current.log?.slice(-300);}
       }
       l.values[k]=value;
      }
     });
    },remove:async k=>{if(localKeys.has(k))return virtual.set({[k]:null});return storage.remove(k);}};
    const workerApi=new Proxy(api,{get(target,property){
     if(property!=='activate'){const v=target[property];return typeof v==='function'?v.bind(target):v;}
     return async(cid,...args)=>{
      await transact(async current=>{
       const status=await api.sessionStatus({noAuthRetry:true,timeoutMs:15000});
       if(!Array.isArray(status?.sessions)||!Number.isInteger(Number(status.max_sessions)))throw Object.assign(Error('读不到登录名额，未发送上线请求'),{status:429,code:'TRAINING_BUSY'});
       const occupied=new Set([...status.sessions.map(s=>String(s.credential_id)),...Object.keys(current.parallel.activations||{})]);
       if(!occupied.has(String(cid))&&occupied.size>=Number(status.max_sessions))throw Object.assign(Error('没有空闲的账号登录名额，等待当前账号结束'),{status:429,code:'TRAINING_BUSY'});
       current.parallel.activations??={};current.parallel.activations[String(cid)]=Date.now();
      });
      return api.activate(cid,...args);
     };
    }});
    workers.set(i,makeWorker({...options,api:workerApi,storage:virtual,
     withSmartBudget:async(job,fn)=>{
      const task=smartPlans.then(async()=>{
       const current=await read();if(current?.id!==p.id)throw Error('培养批次已变化');
       const rows=current.parallel.lanes.flatMap(l=>l.values[key]?.rows||[]);
       const committed=Object.fromEntries([['regular',1301],['xl',1302]].map(([type,id])=>[type,rows.filter(r=>r.smartAction?.itemId===id).reduce((n,r)=>n+r.smartAction.count,0)]));
       return fn(committed);
      });smartPlans=task.catch(()=>{});return task;
     },lock:{...lock,acquireOperation:()=>lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')}),releaseOperation:async()=>{}},wake:async ms=>{if(!starting)await options.wake?.(ms);},emit:()=>{},notify:()=>{},heartbeat:()=>{}}));
   }
   return workers.get(i);
  });
 }
 async function publish(){const p=await read();if(!p?.parallel)return p;const view=aggregate(p);if(rename)options.notify?.({evt:'renameUpdated'});else options.emit?.({evt:'trainingProgress',job:view});return view;}
 async function releaseIfIdle(){
  const inFlight=()=>working||starting||controlling>0||[...workers.values()].some(c=>c.inFlight());
  if(inFlight())return false;
  let p=await read();if(!p?.parallel)return rename?base.releaseIdle():false;
  // Old versions can retain a running aggregate after the last successful row.
  // Recompute only after every request has returned; pending writes and owned
  // sessions remain authoritative and must never be discarded to unlock capture.
  await transact(current=>{
   if(inFlight()||current.parallel.initializing)return;
   if(rename)for(const lane of current.parallel.lanes){const job=lane.values[key];
    if(job?.rows?.length&&!job.pending&&!lane.values[sessionKey]&&job.rows.every(r=>['success','failed','skipped'].includes(r.status))){job.state='done';job.message='本批次改名已结束';}
   }
  });
  p=await read();
  if(inFlight()||p.parallel.initializing||(p.pending&&!p.parallel.stopSignalAt)||p.parallel.lanes.some(l=>l.values[sessionKey])||['running','queued','waiting','stopping'].includes(p.state))return false;
  await lock.releaseOperation(owner);return true;
 }
 async function launch(args,draft=null){
  if(starting||working||controlling)throw Error('已有运行中或待核对批次');starting=true;cancelled=false;let acquired=false,created=false;
  try{
   if(await base.busy())throw Error('已有运行中或待核对批次');
   let ids,groups;const requested=parallelCount(args.options||draft?.options);
   if(rename&&duplicateRenameRows(draft.rows).length)throw Error('批次包含重复登录账号，请重新生成预览去重');
   if(rename){ids=draft.rows.filter(r=>r.status==='queued').map(r=>String(r.cid));}
   else if(args.selection){ids=[...new Set(args.selection.accountIds.map(String))];}
   else {const rows=await Promise.all(args.keys.map(options.getPokemon));ids=[...new Set(rows.filter(Boolean).map(r=>String(r.credentialId)))];groups=new Map(ids.map(id=>[id,rows.filter(r=>String(r?.credentialId)===id).map(r=>r.key)]));}
   if(!ids.length)throw Error('没有可执行账号');
   let capacity=requested,freeSlots=null,onlineIds=new Set();
   if(rename||args.options?.execution==='rotation'){
    const s=await api.sessionStatus({noAuthRetry:true,timeoutMs:15000});if(!Array.isArray(s?.sessions)||!Number.isInteger(Number(s.max_sessions)))throw Error('读不到完整会话名额，未启动并发');
    const online=new Set(s.sessions.map(s=>String(s.credential_id)));onlineIds=online;freeSlots=Math.max(0,Number(s.max_sessions)-s.sessions.length);capacity=freeSlots+ids.filter(id=>online.has(id)).length;
    if(capacity<1)throw Error('没有可用登录名额，请先结束占用会话');
    ids.sort((a,b)=>Number(online.has(b))-Number(online.has(a)));
   }
   const count=Math.min(requested,capacity,ids.length),buckets=Array.from({length:count},()=>[]);
   if(freeSlots===null)ids.forEach((id,i)=>buckets[i%count].push(id));
   else{
    const offline=ids.filter(id=>!onlineIds.has(id)),borrowed=ids.filter(id=>onlineIds.has(id));
    const offlineLanes=Math.min(count,freeSlots,offline.length);
    offline.forEach((id,i)=>buckets[i%Math.max(1,offlineLanes)].push(id));
    // Borrowed sessions stay online, so they cannot promise spare slots to a
    // later offline account. Only lanes backed by free slots take that work.
    borrowed.forEach((id,i)=>buckets[(offlineLanes+i)%count].unshift(id));
   }
   await lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')});acquired=true;await options.interruptCapture?.();
   const p={id:crypto.randomUUID(),state:rename?'running':'queued',createdAt:Date.now(),options:args.options||draft.options,pending:null,selection:args.selection||draft?.selection,log:[],parallel:{limit:count,accountIds:rename?draft.rows.map(r=>String(r.cid)):ids,initializing:true,lanes:buckets.map(()=>({values:{}}))}};
   await storage.set({[key]:p,[sessionKey]:null});created=true;const children=instances(p);
   try{
    for(let i=0;i<count;i++){
     if(cancelled)throw Error('已停止启动后续账号');
     if(rename){const rows=draft.rows.filter(r=>buckets[i].includes(String(r.cid))||i===0&&r.status!=='queued'),d={...draft,id:crypto.randomUUID(),rows,options:{...draft.options,concurrency:1}};await transact(v=>{v.parallel.lanes[i].values[previewKey]=d;});await children[i].start({draftId:d.id});}
     else await children[i].queue({...args,options:{...args.options,concurrency:1},...(args.selection?{selection:{...args.selection,accountIds:buckets[i]}}:{keys:buckets[i].flatMap(id=>groups.get(id))})});
    }
    await transact(v=>{v.parallel.initializing=false;});await storage.remove(previewKey);await options.wake?.(1);return publish();
   }catch(e){await Promise.allSettled(children.map(c=>c.stop()));await transact(v=>{v.parallel.initializing=false;v.parallel.message='并发启动未完成：'+e.message;v.parallel.lanes.forEach(l=>{if(!l.values[key])l.error=e.message;});});throw e;}
  }finally{starting=false;if(acquired&&!created)await lock.releaseOperation(owner);await releaseIfIdle();}
 }
 async function control(method,args){
  if(method==='stop')cancelled=true;
  const p=await read();if(!p?.parallel)return base[method](args);
  if(['resume','reconcile','closeReviewed','cleanup'].includes(method)&&(working||starting))throw Error('仍在处理当前请求，请等待');
  if(method==='resume'&&p.parallel.lanes.some(l=>!l.values[key]))throw Error('批次启动未完成，请重新生成预览后开始，已确认成功的账号仍会跳过');
  if(method==='resume'&&rename&&duplicateRenameRows(aggregate(p).rows).length)throw Error('旧批次包含重复登录账号，请结束并归档后重新预览');
  if(method==='resume'&&p.pending)throw Error('请先核对未完成请求');
  const children=instances(p),outcomes=await Promise.allSettled(children.map(async(c,i)=>{
   const job=p.parallel.lanes[i].values[key];if(!job)return;
   if(method==='resume'&&!(rename?job.state==='paused'||job.state==='done'&&job.rows.some(r=>r.status==='failed'):['paused','waiting'].includes(job.state)))return;
   if(method==='reconcile'&&!job.pending&&!(rename&&(p.parallel.lanes[i].values[sessionKey]||job.state==='review')))return;
   if(method==='closeReviewed'&&!job.pending)return;
   if(method==='resume'&&rename&&job.rows.every(r=>['success','skipped'].includes(r.status))){await transact(v=>{v.parallel.lanes[i].values[key].state='done';});return;}
   return c[method](args);
  }));
  await publish();await releaseIfIdle();const errors=outcomes.filter(r=>r.status==='rejected');if(errors.length)throw Error(errors.map(r=>r.reason.message).join('；'));if(method==='resume'&&!rename)await transact(v=>{delete v.parallel.stopSignalAt;delete v.parallel.stopFinishedAt;delete v.parallel.message;});return publish();
 }
 const result={...base,
  status:async()=>{const p=await read();return p?.parallel?aggregate(p):base.status();},
  releaseIdle:releaseIfIdle,
  inFlight:()=>working||starting||controlling>0||base.inFlight()||[...workers.values()].some(c=>c.inFlight()),
  busy:async()=>{const p=await read();return p?.parallel?working||starting||controlling>0||(!!p.pending&&!p.parallel.stopSignalAt)||p.parallel.lanes.some(l=>l.values[sessionKey])||['running','queued','waiting'].includes(p.state):base.busy();},
  start:async args=>{const d=(await storage.get(previewKey))[previewKey];if(!d)return base.start(args);if(rename&&d.nameGeneratorVersion!==RENAME_GENERATOR_VERSION)throw Error('取名规则已更新，请重新生成预览');if(parallelCount(d.options)===1)return base.start(args);if((rename?d.id!==args.draftId:d.token!==args.token)||d.consumed||Date.now()-d.createdAt>300000)throw Error('预览已失效，请重新预览');return launch({selection:d.selection,options:d.options,goals:d.goals,keys:d.rows.filter(r=>!r.error).map(r=>r.key)},d);},
  tick:async()=>{const p=await read();if(!p?.parallel)return base.tick();if(working||starting||controlling||p.parallel.stopSignalAt||!['running','queued','waiting'].includes(p.state))return;working=true;options.heartbeat?.(true);try{await lock.acquireOperation({owner,kind,label:'并发'+(rename?'改名':'培养')});await Promise.all(instances(p).map(async(c,i)=>{try{await c.tick();}catch(e){await transact(v=>{v.parallel.lanes[i].error=e.message;const j=v.parallel.lanes[i].values[key];if(j){j.state=j.pending?'review':'paused';j.message=e.message;}});}}));}finally{working=false;options.heartbeat?.(false);await publish();await releaseIfIdle();const next=await read();if(['running','queued','waiting'].includes(next?.state))await options.wake?.(1000);}},
  recover:async()=>{const p=await read();if(!p?.parallel)return base.recover();
   if(rename&&duplicateRenameRows(aggregate(p).rows).length){await Promise.allSettled(instances(p).map(c=>c.stop()));await transact(v=>{v.parallel.initializing=false;v.parallel.message='旧批次存在重复登录账号，已暂停；请结束并归档后重新预览';});}
   else if(p.parallel.initializing){
    await Promise.allSettled(instances(p).map(c=>c.stop()));
    await transact(v=>{v.parallel.initializing=false;v.parallel.message='批次启动被中断，已暂停；请重新生成预览后开始';v.parallel.lanes.forEach(l=>{if(!l.values[key])l.error='启动中断，请重新预览';});});
   }else if(!rename&&p.parallel.stopSignalAt)await Promise.allSettled(instances(p).map(c=>c.stop()));else await Promise.all(instances(p).map(c=>c.recover()));
   await publish();await releaseIfIdle();
  },
 };
 for(const method of ['stop','resume','reconcile',...(rename?[]:['cleanup','closeReviewed'])])result[method]=async args=>{controlling++;let value;try{value=await control(method,args);}finally{controlling--;await releaseIfIdle();}return (await read())?.parallel?publish():value;};
 if(!rename){result.stop=async args=>{
  cancelled=true;const p=await read();if(!p?.parallel)return base.stop(args);if(p.parallel.stopSignalAt)return publish();
  const children=instances(p),settling=Promise.allSettled(children.map((c,i)=>p.parallel.lanes[i].values[key]?c.stop(args):Promise.resolve()));
  await transact(v=>{v.parallel.stopSignalAt=Date.now();v.parallel.message='已暂停：不再启动新的培养或给糖操作；后台收尾中，未确认请求不会重发';});
  void settling.then(async results=>{await transact(v=>{v.parallel.stopFinishedAt=Date.now();const errors=results.filter(r=>r.status==='rejected');v.parallel.message=errors.length?'已暂停，部分会话仍需后台清理：'+errors.map(r=>r.reason.message).slice(0,3).join('；'):'已暂停，后台停止信号处理完毕；未确认请求已隔离，不会重发';});await publish();await releaseIfIdle();}).catch(()=>{});
  return publish();
 };result.queue=async args=>parallelCount(args.options)>1?launch(args):base.queue(args);result.preempt=async name=>{const p=await read();if(!p?.parallel)return base.preempt(name);const results=await Promise.all(instances(p).map(c=>c.preempt(name)));await publish();await releaseIfIdle();return working||results.some(Boolean);};result.clearRecords=async args=>{const p=await read();if(!p?.parallel)return base.clearRecords(args);if(working||starting||p.pending||p.parallel.lanes.some(l=>l.values[sessionKey])||args.jobId!==p.id||!(['done','closed'].includes(p.state)||p.state==='paused'&&args.endPaused))throw Error('请先停止并核对所有账号、清理会话后再清空');await storage.set({[key]:null,[previewKey]:null,[sessionKey]:null});await lock.releaseOperation(owner);options.emit?.({evt:'trainingProgress',job:null});return null;};}
 for(const method of ['preview','readAccounts','refreshMetadata','previewGoals','previewRules','estimate'])if(base[method])result[method]=async args=>{
  const p=await read();if(starting||working||p?.parallel&&(await result.busy()))throw Error('请先暂停并核对请求、清理并发会话');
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
 return result;
}

