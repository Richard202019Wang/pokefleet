// Resumable read-only player-name job. The parent supplies its existing exclusive
// execution guard, session ownership journal and session operation lock.
export const DAILY_NAMES_KEY='pokefleet_daily_names_job_v1';
export const DAILY_NAME_CACHE='pokefleet_daily_game_names_v1';
const cleanError=e=>String(e?.message??e).replace(/CID \d+/g,'所选账号').slice(0,500);
export function nameIssue(row){
 if(row.state!=='failed')return '';
 if(/timeout|timed out|超时|AbortError/i.test(row.message||''))return 'timeout';
 if(!row.gameName&&/游戏名|player.?name|codename/i.test(row.message||''))return 'missing';
 return 'other';
}
export function playerGameName(raw){
 if(raw?.success===false)throw Error('游戏名字读取失败');const p=raw?.data??raw;
 const value=p?.name??p?.player_name??p?.playerName??p?.username;
 if(typeof value!=='string'||!value.trim()||value.length>100)throw Error('接口未返回有效游戏名字，未计为读取成功');
 return value.trim();
}
export function createDailyNameReader({storage,api,lock,sessions,owner,credentials,protectedIds,lists,rematchAll,interruptCapture,wake,check,now=Date.now,exclusive}){
 let stepping=false,flushing=false,changes=[];
 const batchLimit=value=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<1)throw Error('并发读取账号数请输入正整数');return n;};
 const read=async()=>(await storage.get(DAILY_NAMES_KEY))[DAILY_NAMES_KEY]??null;

 // Several lanes often complete together. Commit successful names and their
 // queue checkpoints in one write, without serializing a full list per lane.
 function change(edit,withName=false){
  return new Promise((resolve,reject)=>{
   changes.push({edit,withName,resolve,reject});
   if(!flushing){flushing=true;queueMicrotask(flush);}
  });
 }
 async function flush(){
  while(changes.length){
   const batch=changes;changes=[];
   try{
    const keys=[DAILY_NAMES_KEY];if(batch.some(c=>c.withName))keys.push(DAILY_NAME_CACHE);
    const data=await storage.get(keys),job=data[DAILY_NAMES_KEY];
    const ctx={job,names:data[DAILY_NAME_CACHE]??{},rows:null};
    const results=batch.map(c=>c.edit(ctx));
    if(job){
     job.updatedAt=now();const write={[DAILY_NAMES_KEY]:job};
     if(keys.length>1)write[DAILY_NAME_CACHE]=ctx.names;
     await storage.set(write);
    }
    batch.forEach((c,i)=>c.resolve(results[i]));
   }catch(error){for(const c of batch)c.reject(error);}
  }
  flushing=false;
 }
 const update=fn=>change(ctx=>fn(ctx.job));
 function updateRow(id,cid,edit,withName=false){
  return change(ctx=>{
   if(ctx.job?.id!==id)throw Error('名字读取任务已变化');
   ctx.rows??=new Map(ctx.job.rows.map(r=>[r.cid,r]));
   edit(ctx.rows.get(cid),ctx.job,ctx.names);
  },withName);
 }
 const running=async()=>(await read())?.state==='running';
 const summary=async()=>{const q=await read();if(!q)return null;return {...q,total:q.rows.length,done:q.rows.filter(r=>r.state==='done').length,failed:q.rows.filter(r=>r.state==='failed').length,pending:q.rows.filter(r=>['pending','reading'].includes(r.state)).length,skipped:q.rows.filter(r=>r.state==='skipped').length};};
 const assertIdle=async()=>{if((await lists()).some(l=>['starting','running','verify'].includes(l.activeRun?.state)))throw Error('请先结束每日互动轮换与复核，再补全游戏名字');};
 async function acquire(){await lock.acquireOperation({owner,kind:'daily',label:'补全账号游戏名字'});await interruptCapture();await sessions.release();check();}
 async function release(){await sessions.release();if(!await sessions.status())await lock.releaseOperation(owner);}
 async function start({id,accountIds,mode='missing',batchSize=20}){return exclusive(async()=>{
  batchSize=batchLimit(batchSize);
  if(await running())throw Error('游戏名字正在读取，请先停止或等待');await assertIdle();
  if(!(await lists()).some(l=>l.id===id))throw Error('请先检查大号并保存互动名单');
  if(!Array.isArray(accountIds)||!accountIds.length||accountIds.length>20000||accountIds.some(x=>!Number.isSafeInteger(Number(x))||Number(x)<1))throw Error('请明确选择要读取游戏名字的账号');
  if(!['missing','all'].includes(mode))throw Error('请选择有效的读取方式');
  const directory=new Map((await credentials()).map(c=>[Number(c.id),c]));
  const ids=[...new Set(accountIds.map(Number))],blocked=new Set((await protectedIds()).map(Number)),mains=new Set((await lists()).flatMap(l=>l.mains.map(m=>Number(m.cid))));
  if(ids.some(cid=>!directory.has(cid)))throw Error('所选账号已不在当前 LPM，请刷新账号列表');
  const rows=ids.map(cid=>{const a=directory.get(cid),skip=blocked.has(cid)||a.locked||a.is_locked||mains.has(cid);return {cid,username:a.auth_username||'',label:a.label||a.auth_username||'名称未记录',state:skip||mode==='missing'&&a.playerName?'skipped':'pending',gameName:a.playerName||'',message:skip?'大号／保留账号，不临时上线':mode==='missing'&&a.playerName?'已有游戏名字，保留现有资料':''};});
  if(rows.some(r=>r.state==='pending'&&!r.username))throw Error('所选账号缺少登录账号，无法可靠绑定名字，请刷新 LPM 账号列表');
  const pending=rows.some(r=>r.state==='pending');let created=false;
  try{await acquire();check();await storage.set({[DAILY_NAMES_KEY]:{id:crypto.randomUUID(),listId:id,mode,batchSize,activeBatchIds:[],rows,state:pending?'running':'done',createdAt:now(),updatedAt:now(),message:pending?'等待读取所选账号游戏名字':'所选范围已有名字；若仍未匹配，请选择全部重新读取'}});created=true;check();await rematchAll();check();if(pending)await wake(0);else await release();}
  catch(e){if(created)await update(q=>{if(q?.state==='running'){q.state='review';q.message=cleanError(e);}});if(!await sessions.status())await lock.releaseOperation(owner);throw e;}
  return summary();
 },true);}
 async function resume({id,failedOnly=false,batchSize,issue}={}){return exclusive(async()=>{
  const q=await read();if(!q||q.id!==id)throw Error('名字读取任务已变化，请刷新');if(q.state==='running')throw Error('名字仍在读取');await assertIdle();
  const size=batchLimit(batchSize??q.batchSize??20);
  if(issue&&!['timeout','missing','other'].includes(issue))throw Error('未知的重试组');
  if(issue)failedOnly=true;
  const retry=r=>r.state==='failed'&&(!issue||nameIssue(r)===issue);
  const eligible=q.rows.some(r=>retry(r)||!failedOnly&&['pending','reading'].includes(r.state));if(!eligible&&(failedOnly||!await sessions.status()))throw Error(failedOnly?'没有失败项目需要重试':'没有剩余项目需要继续');
  try{await acquire();check();await update(q=>{const failedIds=q.rows.filter(retry).map(r=>r.cid);for(const r of q.rows)if(retry(r)||!failedOnly&&r.state==='reading'){r.state='pending';r.message='等待重试';}q.activeBatchIds=[];for(const r of q.rows)delete r.cleanupError;q.batchSize=size;q.retryOnly=failedOnly;q.retryIds=failedOnly?failedIds:null;q.state='running';q.message='继续读取游戏名字';});check();await wake(0);}
  catch(e){await update(q=>{if(q?.state==='running'){q.state='review';q.message=cleanError(e);}});if(!await sessions.status())await lock.releaseOperation(owner);throw e;}return summary();
 },true);}
 async function pause(){await update(q=>{if(q?.state==='running'){q.state='paused';q.message='已停止开新账号；正在读取的账号完成核对后收回临时会话';}});}
 const eligible=(q,r)=>r.state==='pending'&&(!q.retryOnly||q.retryIds?.includes(r.cid));

 async function runWindow(job){
  const waiting=new Map(job.rows.filter(r=>eligible(job,r)).map(r=>[r.cid,r]));
  const active=new Map(),unclean=new Set(),limit=batchLimit(job.batchSize??20);
  let fatal,signal,completed=0,directory,directoryAt=0;
  async function process(row,account,blocked){
   const {cid}=row;
   try{
    check();
    if(!account||String(account.auth_username||'').toLowerCase()!==row.username.toLowerCase())
     throw Error('账号已移除或登录账号已变化，请重新选择范围');
    if(blocked.has(cid)||account.locked||account.is_locked)throw Error('该账号已设为保留账号，未读取');
    await updateRow(job.id,cid,(r,q)=>{
     if(q.state!=='running')return;
     r.state='reading';r.message='正在上线或读取游戏名字';
     q.activeBatchIds??=[];q.activeBatchIds.push(cid);q.message='有空位即补下一个账号';
    });
    check();await sessions.ensure(cid);check();
    if((await protectedIds()).some(id=>Number(id)===cid))throw Error('该账号已设为保留账号，未读取');
    check();
    const gameName=playerGameName(await api.getPlayer(cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store',beforeSend:check}));
    await updateRow(job.id,cid,(r,q,names)=>{
     const readAt=now();
     names[String(cid)]={username:row.username,gameName,readAt};
     Object.assign(r,{state:'done',gameName,readAt,message:'游戏名字已保存'});
    },true);
   }catch(error){
    await updateRow(job.id,cid,(r,q)=>Object.assign(r,{state:q.state==='paused'||cancelled()?'pending':'failed',message:cleanError(error)}));
   }finally{
    let issue;
    try{await sessions.releaseOne(cid);}
    catch(error){issue=cleanError(error);unclean.add(cid);}
    await updateRow(job.id,cid,(r,q)=>{
     if(issue){r.cleanupError=issue;r.message='临时会话待清理：'+issue;}
     else q.activeBatchIds=(q.activeBatchIds??[]).filter(id=>id!==cid);
    });
   }
  }
  function cancelled(){try{check();return false;}catch{return true;}}
  function launch(row,account,blocked){
   waiting.delete(row.cid);
   const worker=process(row,account,blocked).catch(error=>{fatal??=error;}).finally(()=>{
    active.delete(row.cid);completed++;signal?.();
   });
   active.set(row.cid,worker);
  }
  // Recheck external slot changes occasionally if the user limit has room.
  // Normally the first completed cleanup signals immediately.
  function waitForSlot(poll){
   return new Promise(resolve=>{
    let timer;
    signal=()=>{clearTimeout(timer);signal=null;resolve();};
    if(poll)timer=setTimeout(signal,1500);
   });
  }
  try{
   while(waiting.size&&!fatal&&!cancelled()){
    const before=completed;
    if(active.size+unclean.size<limit){
     if(!directory||now()-directoryAt>=5000){
      directory=new Map((await credentials()).map(c=>[Number(c.id),c]));directoryAt=now();
     }
     const blocked=new Set((await protectedIds()).map(Number));
     const status=await sessions.sessionStatus({noAuthRetry:true,timeoutMs:15000});
     if(!Array.isArray(status?.sessions)||!Number.isSafeInteger(Number(status.max_sessions))||Number(status.max_sessions)<1)
      throw Error('登录名额或会话状态读取不完整，未继续派发');
     if(cancelled()||fatal)break;
     const online=new Set(status.sessions.map(s=>Number(s.credential_id)));
     const occupied=new Set([...online,...active.keys(),...unclean]);
     let free=Math.max(0,Number(status.max_sessions)-occupied.size);
     for(const row of waiting.values()){
      if(active.size+unclean.size>=limit)break;
      if(!online.has(row.cid)){if(!free)continue;free--;}
      launch(row,directory.get(row.cid),blocked);
     }
    }
    if(!active.size||!waiting.size)break;
    if(before===completed)await waitForSlot(active.size+unclean.size<limit);
   }
  }finally{
   await Promise.all(active.values());
  }
  if(fatal)throw fatal;
  if(completed)await rematchAll();
  if(unclean.size)throw Error(unclean.size+' 个账号的临时会话待清理，请在账号明细查看原因');
  await update(q=>{
   if(q?.id!==job.id||q.state!=='running')return;
   if(waiting.size){q.message='没有空闲登录名额，等待释放后继续；现有在线账号保持不变';return;}
   q.state=q.rows.some(r=>r.state==='pending')?'paused':'done';
   q.message='本次名字读取结束；已自动重新匹配互动与 Lucky 名单';
  });
 }

 async function step(stillCurrent=()=>true){
  if(stepping)return;
  stepping=true;
  try{
   if(!await running()||!stillCurrent())return;
   await exclusive(async()=>{
    try{
     await acquire();const job=await read();
     if(job?.state==='running')await runWindow(job);
    }catch(error){
     const held=!!await sessions.status();
     await update(q=>{if(q&&(q.state==='running'||held)){q.state='review';q.message='读取暂停：'+cleanError(error);}});
    }finally{
     if(await running())await wake(1000);
     else if(!await sessions.status())await lock.releaseOperation(owner);
    }
   },true);
  }catch(error){
   if(!stillCurrent())return;
   await update(q=>{if(q?.state==='running'){q.state='review';q.message='读取暂停：'+cleanError(error);}});
   if(!await sessions.status())await lock.releaseOperation(owner);
  }finally{stepping=false;}
 }
 async function cleanupFinished(){
  const prior=await read();
  if(!prior?.activeBatchIds?.length||!['paused','review'].includes(prior.state))return;
  await update(q=>{
   if(q?.id!==prior.id||q.state==='running')return;
   q.activeBatchIds=[];
   for(const row of q.rows){
    if(row.state==='reading')row.state='pending';
    if(row.cleanupError){delete row.cleanupError;row.message='临时会话已清理';}
   }
   q.state=q.rows.some(r=>r.state==='pending')?'paused':'done';
   q.message='临时会话已清理，已保存读取结果';
  });
 }
 async function recover(){await update(q=>{if(q&&['running','paused','review'].includes(q.state)){q.state='paused';q.message='上次名字读取已暂停，点击继续读取；会先核对并清理上次临时会话';for(const r of q.rows)if(r.state==='reading'){r.state='pending';r.message='上次读取中断，等待重新核对';}}});if(!await sessions.status())await lock.releaseOperation(owner);}
 return {read:summary,start,resume,pause,step,recover,running,cleanupFinished};
}

