// Resumable read-only player-name job. The parent supplies its existing exclusive
// execution guard, session ownership journal and session operation lock.
export const DAILY_NAMES_KEY='pokefleet_daily_names_job_v1';
export const DAILY_NAME_CACHE='pokefleet_daily_game_names_v1';
const cleanError=e=>String(e?.message??e).replace(/CID \d+/g,'所选账号').slice(0,500);
export function playerGameName(raw){
 if(raw?.success===false)throw Error('游戏名字读取失败');const p=raw?.data??raw;
 const value=p?.name??p?.player_name??p?.playerName??p?.username;
 if(typeof value!=='string'||!value.trim()||value.length>100)throw Error('接口未返回有效游戏名字，未计为读取成功');
 return value.trim();
}
export function createDailyNameReader({storage,api,lock,sessions,owner,credentials,protectedIds,lists,rematchAll,interruptCapture,wake,check,now=Date.now,exclusive}){
 let writes=Promise.resolve(),cacheWrites=Promise.resolve();
 const batchLimit=value=>{const n=Number(value);if(!Number.isInteger(n)||n<1||n>20)throw Error('每批读取账号数请输入 1–20');return n;};
 const saveName=(row,gameName)=>{const task=cacheWrites.catch(()=>{}).then(async()=>{const raw=(await storage.get(DAILY_NAME_CACHE))[DAILY_NAME_CACHE]??{};raw[String(row.cid)]={username:row.username,gameName,readAt:now()};await storage.set({[DAILY_NAME_CACHE]:raw});});cacheWrites=task;return task;};
 const read=async()=>(await storage.get(DAILY_NAMES_KEY))[DAILY_NAMES_KEY]??null;
 const update=fn=>{const task=writes.catch(()=>{}).then(async()=>{const q=await read();const result=await fn(q);if(q){q.updatedAt=now();await storage.set({[DAILY_NAMES_KEY]:q});}return result;});writes=task;return task;};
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
  const c=await credentials(),ids=[...new Set(accountIds.map(Number))],blocked=new Set((await protectedIds()).map(Number)),mains=new Set((await lists()).flatMap(l=>l.mains.map(m=>Number(m.cid))));
  if(ids.some(id=>!c.some(a=>Number(a.id)===id)))throw Error('所选账号已不在当前 LPM，请刷新账号列表');
  const rows=ids.map(cid=>{const a=c.find(a=>Number(a.id)===cid),skip=blocked.has(cid)||a.locked||a.is_locked||mains.has(cid);return {cid,username:a.auth_username||'',label:a.label||a.auth_username||'名称未记录',state:skip||mode==='missing'&&a.playerName?'skipped':'pending',gameName:a.playerName||'',message:skip?'大号／保留账号，不临时上线':mode==='missing'&&a.playerName?'已有游戏名字，保留现有资料':''};});
  if(rows.some(r=>r.state==='pending'&&!r.username))throw Error('所选账号缺少登录账号，无法可靠绑定名字，请刷新 LPM 账号列表');
  const pending=rows.some(r=>r.state==='pending');let created=false;
  try{await acquire();check();await storage.set({[DAILY_NAMES_KEY]:{id:crypto.randomUUID(),listId:id,mode,batchSize,batchNumber:0,rows,state:pending?'running':'done',createdAt:now(),updatedAt:now(),message:pending?'等待读取所选账号游戏名字':'所选范围已有名字；若仍未匹配，请选择全部重新读取'}});created=true;check();await rematchAll();check();if(pending)await wake(1000);else await release();}
  catch(e){if(created)await update(q=>{if(q?.state==='running'){q.state='review';q.message=cleanError(e);}});if(!await sessions.status())await lock.releaseOperation(owner);throw e;}
  return summary();
 },true);}
 async function resume({id,failedOnly=false,batchSize}={}){return exclusive(async()=>{
  const q=await read();if(!q||q.id!==id)throw Error('名字读取任务已变化，请刷新');if(q.state==='running')throw Error('名字仍在读取');await assertIdle();
  const size=batchLimit(batchSize??q.batchSize??20);
  const eligible=q.rows.some(r=>r.state==='failed'||!failedOnly&&['pending','reading'].includes(r.state));if(!eligible)throw Error(failedOnly?'没有失败项目需要重试':'没有剩余项目需要继续');
  try{await acquire();check();await update(q=>{const failedIds=q.rows.filter(r=>r.state==='failed').map(r=>r.cid);for(const r of q.rows)if(r.state==='failed'||!failedOnly&&r.state==='reading'){r.state='pending';r.message='等待重试';}q.batchSize=size;q.retryOnly=failedOnly;q.retryIds=failedOnly?failedIds:null;q.state='running';q.message='继续读取游戏名字';});check();await wake(1000);}
  catch(e){await update(q=>{if(q?.state==='running'){q.state='review';q.message=cleanError(e);}});if(!await sessions.status())await lock.releaseOperation(owner);throw e;}return summary();
 },true);}
 async function pause(){await update(q=>{if(q?.state==='running'){q.state='paused';q.message='已停止开新账号；正在读取的账号完成核对后收回临时会话';}});}
 async function step(){
  if(!await running())return;
  try{await exclusive(async()=>{
   let fatal;try{
    await acquire();const q=await read();if(q?.state!=='running')return;
    const pending=q.rows.filter(r=>r.state==='pending'&&(!q.retryOnly||q.retryIds?.includes(r.cid)));
    if(!pending.length){await update(q=>{q.state=q.rows.some(r=>['pending','reading'].includes(r.state))?'paused':'done';q.message='本次名字读取结束；已自动重新匹配互动与 Lucky 名单';});await rematchAll();return;}
    const c=await credentials(),byId=new Map(c.map(a=>[Number(a.id),a])),blocked=new Set((await protectedIds()).map(Number));check();
    const status=await api.sessionStatus({noAuthRetry:true,timeoutMs:15000});check();
    if(!Array.isArray(status?.sessions)||!Number.isSafeInteger(Number(status.max_sessions))||Number(status.max_sessions)<1)throw Error('登录名额或会话状态读取不完整，未开始下一批');
    let free=Math.max(0,Number(status.max_sessions)-status.sessions.length);const online=new Set(status.sessions.map(s=>Number(s.credential_id))),batch=[];
    for(const r of pending){if(batch.length>=batchLimit(q.batchSize??20))break;if(online.has(r.cid))batch.push(r);else if(free>0){batch.push(r);free--;}}
    if(!batch.length){await update(q=>{q.message='没有空闲登录名额，等待释放后继续下一批；现有在线账号保持不变';});return;}
    await update(q=>{q.batchNumber=(q.batchNumber||0)+1;q.activeBatchIds=batch.map(r=>r.cid);q.message=`第 ${q.batchNumber} 批：同时读取 ${batch.length} 个账号（每批最多 ${q.batchSize??20} 个）`;});
    // A fixed batch: await every read before releasing owned sessions. No
    // replacement account starts while any member is reading or cleaning up.
    const outcomes=await Promise.allSettled(batch.map(async row=>{
     try{
      check();const a=byId.get(row.cid);
      if(!a||String(a.auth_username||'').toLowerCase()!==row.username.toLowerCase())throw Error('账号已移除或登录账号已变化，请重新选择范围');
      if(blocked.has(row.cid)||a.locked||a.is_locked)throw Error('该账号已设为保留账号，未读取');
      await update(q=>Object.assign(q.rows.find(r=>r.cid===row.cid),{state:'reading',message:'本批正在读取游戏名字'}));
      check();await sessions.ensure(row.cid);check();const gameName=playerGameName(await api.getPlayer(row.cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store'}));
      await saveName(row,gameName);
      await update(q=>Object.assign(q.rows.find(r=>r.cid===row.cid),{state:'done',gameName,readAt:now(),message:'游戏名字已保存'}));
     }catch(e){await update(q=>{const r=q.rows.find(r=>r.cid===row.cid);Object.assign(r,{state:q.state==='paused'?'pending':'failed',message:cleanError(e)});});}
    }));
    const failed=outcomes.find(r=>r.status==='rejected');if(failed)throw failed.reason;
    await rematchAll();

   }catch(e){fatal=e;}
   finally{
    try{await update(q=>{if(q?.activeBatchIds?.length)q.message=q.state==='paused'?'已停止，本批读取结束，正在清理临时上线账号':'本批读取结束，正在清理临时上线账号；清理完成后再开始下一批';});}catch(e){fatal??=e;}
    try{await sessions.release();await update(q=>{if(q)q.activeBatchIds=[];});}catch(e){fatal??=e;}
    if(fatal){const held=!!await sessions.status();await update(q=>{if(q&&(q.state==='running'||held)){q.state='review';q.message='读取暂停：'+cleanError(fatal)+'；请处理后继续';}});}
    const q=await read();if(q?.state==='running'){
     if(!q.rows.some(r=>r.state==='pending'&&(!q.retryOnly||q.retryIds?.includes(r.cid))))await update(q=>{q.state=q.rows.some(r=>r.state==='pending')?'paused':'done';q.message='本次名字读取结束；已自动重新匹配互动与 Lucky 名单';});
    }
    if(await running())await wake(1000);else if(!await sessions.status())await lock.releaseOperation(owner);
   }
  },true);}catch(e){await update(q=>{if(q){q.state='review';q.message=cleanError(e);}});if(!await sessions.status())await lock.releaseOperation(owner);}
 }
 async function recover(){await update(q=>{if(q&&['running','review'].includes(q.state)){q.state='paused';q.message='上次名字读取已暂停，点击继续读取；会先核对并清理上次临时会话';for(const r of q.rows)if(r.state==='reading'){r.state='pending';r.message='上次读取中断，等待重新核对';}}});if(!await sessions.status())await lock.releaseOperation(owner);}
 return {read:summary,start,resume,pause,step,recover,running};
}
