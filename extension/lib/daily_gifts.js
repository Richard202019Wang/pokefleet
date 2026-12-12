import {giftScopeIndexes} from './gift_scope.js';
import {canRetryMissed,inspectMainGiftPlan,runMainGiftQueue} from './main_gift_queue.js';
import {openSelectedGifts,targetGiftPlan,targetGiftScope,needsGiftCheck,mainGiftNeedsCheck,mainGiftRetryable} from './daily_target_gifts.js';
import {createDailyNameSessions} from './daily_name_sessions.js';
import {TASK_TERMINAL_STATUSES} from './api.js';
import {createGiftJournal,ambiguousGiftResult} from './daily_gift_journal.js';
export {GIFT_JOURNAL} from './daily_gift_journal.js';
export const DAILY_GIFTS='pokefleet_daily_gifts_v1';
const uint64=s=>typeof s==='string'&&/^[1-9]\d{0,19}$/.test(s)&&BigInt(s)<=18446744073709551615n;
// Only IDs explicitly labelled giftbox_id in a fresh own inventory are usable.
export function outgoingGifts(raw){const ids=new Set();function walk(x,depth=0){if(!x||typeof x!=='object'||depth>12)return;if(uint64(x.giftbox_id))ids.add(x.giftbox_id);for(const v of Object.values(x))if(v&&typeof v==='object')walk(v,depth+1);}walk(raw);return [...ids];}
const giftArchive='pokefleet_main_gift_archive_v1';
function giftRecord(job){
 return {
  token:job.token,startedAt:job.startedAt,state:job.state,senderId:job.senderId,
  senderLogin:job.senderLogin,concurrency:job.concurrency,skipped:job.skipped,
  rows:job.rows.map(({mainId,mainName,mainUsername,giftOutcome,dayDone,confirmedOpen,message,open})=>
    ({mainId,mainName,mainUsername,giftOutcome,dayDone,confirmedOpen,message:message||open}))
 };
}
export function createDailyGifts(io){
 let clearing=false,running=false,starting=false,cancel=false,generation=0,writes=Promise.resolve(),preview=null;
 const journal=createGiftJournal(io.storage);
 const read=async()=>(await io.storage.get(DAILY_GIFTS))[DAILY_GIFTS]||null;
 const save=value=>io.storage.set({[DAILY_GIFTS]:value});
 // Archive only when replacing a job. Rechecks and retries update the live record.
 async function history(){
  const current=await withRejectionReasons(await read());
  const older=(await io.storage.get(giftArchive))[giftArchive]||[];
  if(!current?.interactionFirst)return older.slice(0,10);
  return [giftRecord(current),...older.filter(r=>r.token!==current.token)].slice(0,10);
 }
 async function replaceJob(next){
  const records=await history();
  await io.storage.set({[DAILY_GIFTS]:next,[giftArchive]:records.slice(0,next?.interactionFirst?9:10)});
 }
 const change=fn=>{const task=writes.catch(()=>{}).then(async()=>{const j=await read();if(!j)return;fn(j);j.updatedAt=Date.now();await save(j);return j;});writes=task;return task;};
 const event=async(stage,message,row=null,level='info')=>change(j=>{
  const at=Date.now(),entry={at,stage,message,level,mainName:row?.mainName||'',mainUsername:row?.mainUsername||'',friendName:row?.gameName||''};
  j.logs??=[];j.logs.push(entry);if(j.logs.length>1000){j.logsDropped=(j.logsDropped||0)+j.logs.length-1000;j.logs.splice(0,j.logs.length-1000);}
  if(row){j.mainProgress??={};j.mainProgress[row.mainId]={...entry};}
 });
 const busy=async()=>clearing||starting||running||['running','verifying'].includes((await read())?.state)||!!await sessions.status();
 async function clearRecord(){if(clearing||starting||running)return false;clearing=true;try{await writes;if(['running','verifying'].includes((await read())?.state)||await sessions.status())return false;preview=null;const old=await read();await replaceJob(null);return !!old;}finally{clearing=false;}}
 async function withRejectionReasons(j){
  if(!j?.interactionFirst)return j;
  const masked=j.rows.filter(r=>r.receipt==='rejected'&&r.message?.includes('同一礼物已有操作记录'));
  if(!masked.length)return j;
  const records=await journal.lookup(masked.map(row=>[row.mainId,row.playerId,'open',row.giftId].join('|')));
  for(const row of masked){
   const entry=records.get([row.mainId,row.playerId,'open',row.giftId].join('|'));
   if(entry?.state==='rejected'&&entry.message)row.message=row.open=row.writeIssue=entry.message;
  }
  return j;
 }
 async function status(){const j=await withRejectionReasons(await read());return j?{...j,inFlight:running||starting,cleanupPending:!!await sessions.status()}:null;}
 const check=()=>{if(cancel)throw Error('大号补开送礼物已暂停');};
 const sessions=createDailyNameSessions({api:io.api,storage:io.storage,legacy:{status:async()=>null,release:async()=>{}},isProtected:async cid=>(await io.protectedIds()).map(Number).includes(Number(cid)),check,sessionIO:io.sessionIO,sessionKey:'pokefleet_daily_gift_sessions_v1',activityLabel:'大号补开送礼物'});
 async function friends(cid){const raw=await io.api.getFriends(cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store'});io.parse(raw);return raw?.data?.friends??raw.friends;}
 async function prepare({id,mainIds,scope,mainId,selectedIds,interactionFirst=false,concurrency=3,pinPostcard=false}){
  io.assertStart?.();if(clearing)throw Error('正在清理记录，请稍候');await io.allow();if(running||(await read())?.state==='running')throw Error('大号补开送礼物正在运行');
  const list=scope===targetGiftScope&&!id?{mains:[]}:await io.get(id);if(['starting','running','verify'].includes(list.activeRun?.state))throw Error('请先等小号轮换结束并完成复核');
  const count=Number(concurrency);if(!Number.isSafeInteger(count)||count<1)throw Error('并发数请填正整数');
  if(scope===targetGiftScope){
    const plan=await targetGiftPlan(io,list,mainId,selectedIds);
    if(interactionFirst===true){
      if(starting||running||clearing)throw Error('礼物任务正在处理');
      starting=true;const ticket=++generation;cancel=false;let locked=false;
      try{
        await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'检查大号礼物'});locked=true;
        if(ticket!==generation)throw Error('检查已停止');
        await sessions.ensure(plan.senderId);check();
        await inspectMainGiftPlan(plan,friends);check();plan.interactionFirst=true;
      }finally{
        try{if(locked){await sessions.releaseOne(plan.senderId);if(!await sessions.status())await io.lock.releaseOperation('daily-interaction');}}finally{starting=false;}
      }
    }
    preview={...plan,token:crypto.randomUUID(),listId:id,concurrency:count,at:Date.now()};return structuredClone(preview);
  }
  if(scope!=null)throw Error('无法识别的开礼物模式');
  if(!Array.isArray(mainIds)||!mainIds.length)throw Error('请选择需要补互动的大号');
  const mains=list.mains.filter(m=>mainIds.map(Number).includes(m.cid));
  if(mains.length!==new Set(mainIds.map(Number)).size||mains.some(m=>m.status!=='ready'))throw Error('所选大号尚未检查或读取失败');
  const rows=mains.flatMap(m=>m.rows.filter(r=>r.interaction==='pending'&&!r.absent&&typeof r.playerId==='string'&&r.playerId.length>0).map(r=>({mainId:m.cid,mainName:m.playerName||m.label,mainUsername:m.username||'',smallId:r.cid??null,gameName:r.codename,username:r.match==='matched'?r.username||'':'',match:r.match||'unmatched',playerId:r.playerId,state:'pending',open:'未处理',send:'未处理'})));
  if(!rows.length)throw Error('所选大号没有已确认的未互动好友，请重新检查互动状态');
  preview={token:crypto.randomUUID(),listId:id,scope:'all-pending-friends',rows,concurrency:count,pinPostcard:pinPostcard===true,at:Date.now()};return structuredClone(preview);
 }
 async function start({token}){io.assertStart?.();if(clearing)throw Error('正在清理记录，请稍候');if(starting)throw Error('大号补礼物正在启动');starting=true;const ticket=++generation;try{await io.allow();if(ticket!==generation)throw Error('启动已取消');if(running||(await read())?.state==='running')throw Error('大号补开送礼物正在运行');if(!preview||preview.token!==token||Date.now()-preview.at>120000)throw Error('预览过期，请重新预览');
  const list=preview.scope===targetGiftScope&&!preview.listId?{}:await io.get(preview.listId);if(['starting','running','verify'].includes(list.activeRun?.state))throw Error('小号轮换尚未结束');
  // Persist the reviewed scope before any account or game mutation.
  await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'大号补开送礼物'});
  if(ticket!==generation)throw Error('启动已取消');
  await replaceJob({...preview,state:'running',startedAt:Date.now(),updatedAt:Date.now(),logs:[],mainProgress:{},message:'已保存名单，准备重新核对大号好友'});await event('queued','任务已启动，等待处理');preview=null;if(ticket!==generation){await change(j=>{j.state='paused';j.message='启动已取消';});await io.lock.releaseOperation('daily-interaction');return read();}cancel=false;await io.wake(100);return read();}finally{if(ticket!==generation)await io.lock.releaseOperation('daily-interaction');starting=false;}
 }
 async function recheck({token,resume=false,retryMissed=false,targetKeys}){
  retryMissed=retryMissed===true;
  if(retryMissed)resume=true;
  io.assertStart?.();
  if(starting||running||clearing)throw Error('请等待当前任务收尾');
  starting=true;const ticket=++generation;let locked=false,queued=false;
  try{
    await io.allow();const job=await read();
    if(!token||job?.token!==token||!['paused','review','done'].includes(job.state))
      throw Error('记录已变化，请刷新');
    const mainBatch=job.scope==='all-pending-friends';
    // Save the exact submitted scope before the worker wakes. Never interpret
    // an empty, stale or malformed subset as the entire batch.
    const indexes=giftScopeIndexes(job,targetKeys);
    const scope=indexes?[...indexes].map(i=>job.rows[i]):job.rows;
    const eligible=mainBatch
      ? (retryMissed?scope.some(mainGiftRetryable):!resume&&scope.some(mainGiftNeedsCheck))
      : job.scope===targetGiftScope&&(!retryMissed||scope.some(canRetryMissed))&&
          (job.interactionFirst||!resume&&scope.some(needsGiftCheck));
    if(!eligible)throw Error('没有符合条件的账号，请刷新');
    if(mainBatch && retryMissed){
      const list=await io.get(job.listId);
      if(!list || ['starting','running','verify'].includes(list.activeRun?.state))throw Error('原名单不可用或正在轮换，请重新检查');
    }
    await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:mainBatch?'复核大号开送礼物':'复核指定大号礼物'});locked=true;
    if(ticket!==generation)throw Error('复核已取消');
    await change(j=>{
      if(j.token!==token||j.updatedAt!==job.updatedAt)throw Error('记录已变化，请刷新后重选');
      if(indexes)j.targetKeys=[...targetKeys];else delete j.targetKeys;
      j.originalEnd??=j.finishedAt||j.updatedAt;j.verifyOnly=!resume;j.retryMissed=retryMissed;j.state='running';
      j.message=(resume?'正在刷新好友状态':'正在只读复核')+(indexes?' · 指定 '+indexes.size+' 项':' · 整批');
    });
    queued=true;cancel=false;await io.wake(100);
  }finally{starting=false;if(locked&&!queued)await io.lock.releaseOperation('daily-interaction');}
 }
 async function act(job,row,kind,giftId,body,{pace,previous}={}){
  const key=[row.mainId,row.playerId,kind,giftId].join('|');
  try{check();await io.allow();check();}catch(e){throw Object.assign(e,{requestNotSent:true});}
  const claim=crypto.randomUUID();
  let claimed=false;
  const replaced=await journal.update(key,(current,at)=>{
    // Only the explicit small-account recovery action may reclaim an
    // unconfirmed receipt, after checking both sides and the same box.
    const manual=job.retryMissed&&job.interactionFirst&&previous&&current&&previous.state===current.state&&
      previous.at===current.at&&previous.claim===current.claim&&['unknown','pending','confirmed'].includes(current.state)&&!row.confirmedOpen;
    const retry=!job.verifyOnly&&(current?.state==='rejected'&&(job.interactionFirst||job.scope==='all-pending-friends')||manual);
    if(current&&!retry)return current;
    claimed=true;
    return {state:'pending',at,claim,mainId:row.mainId,playerId:row.playerId,kind,giftId};
  });
  if(!claimed)throw Object.assign(Error(replaced.state==='confirmed'?'已有成功回执，未重复提交':'上次请求结果待核对，未重复提交'),{priorReceipt:replaced.state});
  const finish=patch=>journal.update(key,current=>{
    if(current?.claim!==claim)throw Error('礼物记录已变化，请重新核对');
    return patch?{...current,...patch}:replaced;
  });
  const beforeSend=()=>{try{check();}catch(e){throw Object.assign(e,{requestNotSent:true});}};
  try{check();await pace?.();check();}catch(e){await finish(null);throw Object.assign(e,{requestNotSent:true});}
  try{
   const result=kind==='open'?await io.api.openGift(row.mainId,body,{beforeSend}):await io.api.sendGift(row.mainId,body,{beforeSend});
   if(result?.result!=='SUCCESS'){
    const code=result?.result;
    const definite=typeof code==='string'&&!!code.trim()&&!ambiguousGiftResult(code);
    throw Object.assign(Error('LPM 返回：'+(code||'结果未确认')),{definite,giftResult:code});
   }
  }catch(e){
   if(e.requestNotSent){await finish(null);throw e;}
   if(e.code==='GAME_ERROR'&&e.status===400&&!e.transport&&!ambiguousGiftResult(e.message))e.definite=true;
   if(e.status===429){
    e.definite=true;e.message='LPM 限流（HTTP 429） '+e.message;
   }
   await finish({state:e.definite?'rejected':'unknown',message:e.message});throw e;
  }
  await finish({state:'confirmed'});return '请求成功';
 }
 async function handleMainFriend(job,target,index,loginName,usedGifts,uncertainSends){
  const cid=target.mainId,friendId=target.playerId;
  const set=patch=>change(j=>Object.assign(j.rows[index],patch));
  const readFriend=async()=>{
    const friend=(await friends(cid)).find(f=>f.player_id===friendId);check();
    if(!friend)throw Error('好友列表中未找到目标，未执行');
    if(typeof friend.interacted_today!=='boolean')throw Error('今日互动状态未明确，未执行');
    return friend;
  };
  const verify=async friend=>{
    const done=friend.interacted_today;
    const message=done?'已确认今日互动':'复核仍未互动';
    await set({state:done?'done':'pending-result',interactedToday:done,message,verifiedAt:Date.now()});
    await event('result',message,target,done?'info':'warning');
  };
  async function write(kind,box,body){
    const action=kind==='open'?'开礼物':'送礼物';
    const idKey=kind+'GiftId',receiptKey=kind+'Receipt';
    await event(kind,'正在'+action,target);
    await set({[idKey]:box,[receiptKey]:'pending',[kind]:'正在'+action});
    let result,receipt;
    try{
      result=await act(job,target,kind,box,{player_id:friendId,giftbox_id:box,...body});
      receipt='confirmed';
    }catch(error){
      receipt=error.priorReceipt||(error.requestNotSent?target[receiptKey]||'unsent':error.definite?'rejected':'unknown');
      result=(receipt==='rejected'?'明确失败 · ':['pending','unknown'].includes(receipt)?'待核对 · ':'')+error.message;
    }
    if(kind==='send' && !['unsent','rejected'].includes(receipt)){
      usedGifts.set(cid+'|'+box,friendId);
      if(receipt!=='confirmed')uncertainSends.add(cid+'|'+friendId);
    }
    await set({[receiptKey]:receipt,[kind]:result});
    await event(kind+'-result',action+'：'+result,target,receipt==='confirmed'?'info':'warning');
    check();
  }
  const retry=job.retryMissed===true;
  if(target.actorLogin&&target.actorLogin!==loginName)throw Error('大号登录名已变更，未继续');
  await set({state:'running',actorLogin:loginName});await event('check','正在读取好友互动状态',target);
  const found=await readFriend();
  if(job.verifyOnly){await verify(found);return;}
  if(found.interacted_today){
    if(!retry)await set({open:'跳过',send:'跳过'});
    await verify(found);return;
  }
  if(!retry||target.openReceipt==='rejected'){
    const gifts=Array.isArray(found.gifts_to_me)?found.gifts_to_me:[];
    const gift=found.has_gift_to_me===true&&gifts.find(g=>uint64(g?.giftbox_id)&&(!retry||g.giftbox_id===target.openGiftId));
    if(gift)await write('open',gift.giftbox_id,{pin_postcard:job.pinPostcard});
    else if(retry)await set({open:'原礼物已变化，未补开，请重新预览',openReceipt:'changed'});
    else await set({open:found.has_gift_to_me===false?'无待开礼物':'待开礼物状态或编号未确认，已跳过'});
  }
  // During an initial run both actions were reviewed. A recovery action only
  // retries explicitly rejected requests and stops once interaction is done.
  if(!retry||target.sendReceipt==='rejected'){
    await event('send-check','正在检查是否可以送礼',target);
    const fresh=await readFriend();
    if(retry&&fresh.interacted_today){await verify(fresh);return;}
    if(fresh.can_send_gift===true){
      const inventory=await io.api.syncInventory(cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store'});check();
      const box=outgoingGifts(inventory).find(id=>(!retry||target.sendGiftId===id)&&!usedGifts.has(cid+'|'+id));
      if(uncertainSends.has(cid+'|'+friendId))await set({send:'上次送礼结果待核对，未重复提交',sendReceipt:'unknown'});
      else if(box)await write('send',box,{sticker_ids:[]});
      else if(retry)await set({send:'原礼物编号已变化或已使用，请重新预览',sendReceipt:'changed'});
      else await set({send:'未读取到可送礼物，跳过'});
    }else await set({send:'当前不能送礼'});
  }
  await event('verify','正在复核今日互动',target);await verify(await readFriend());
 }
 async function tick(){const ticket=generation,job=await read();if(ticket!==generation||running||job?.state!=='running')return;running=true;cancel=false;let indexes;
  try{await io.allow();await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'大号补开送礼物'});await io.interruptCapture();await sessions.release();check();
   indexes=giftScopeIndexes(job,job.targetKeys);
   if(job.scope===targetGiftScope){
     const records=job.verifyOnly||job.interactionFirst?[...(await journal.snapshot()).values()]:[];
     await (job.interactionFirst?runMainGiftQueue:openSelectedGifts)(job,io,{sessions,check,friends,act,change,event,records,indexes});
     await change(j=>{
       j.state=cancel?'paused':'done';
       const pending=indexes&&j.rows.some((r,i)=>!indexes.has(i)&&['pending','running'].includes(r.state));
       if(!cancel&&pending)j.state='paused';
       const action=job.verifyOnly?'只读复核':job.retryMissed?'复核并补开':'小号开礼';
       j.message=(cancel?'已暂停':action+'结束')+(indexes?' · 指定 '+indexes.size+' 项':'')+
         (pending?' · 本批还有未处理账号':'');
     });return;
   }
   const credentials=await io.credentials(),byMain=new Map(),usedGifts=new Map(),uncertainSends=new Set(),touched=[];
   for(const receipt of (await journal.snapshot()).values()){
     if(receipt.kind!=='send'||receipt.state==='rejected')continue;
     usedGifts.set(receipt.mainId+'|'+receipt.giftId,receipt.playerId);
     // A missing send response can leave a stale friend list but a different
     // first box in inventory. Never send a second box during this period.
     if(receipt.state!=='confirmed'&&(!receipt.at||Date.now()-receipt.at<86400000))
       uncertainSends.add(receipt.mainId+'|'+receipt.playerId);
   }
   for(const [index,target] of job.rows.entries()){
     if(indexes&&!indexes.has(index))continue;
     if(job.verifyOnly&&!mainGiftNeedsCheck(target)||job.retryMissed&&!mainGiftRetryable(target))continue;
     if(!byMain.has(target.mainId))byMain.set(target.mainId,[]);
     byMain.get(target.mainId).push({index,target});
   }
   const ids=[...byMain.keys()];let cursor=0;
   // Serialize login checks so parallel mains cannot all claim the same slot.
   let logins=Promise.resolve();const login=cid=>{const p=logins.catch(()=>{}).then(()=>{check();return sessions.ensure(cid);});logins=p;return p;};
   await Promise.all(Array.from({length:Math.min(job.concurrency,ids.length)},async()=>{while(cursor<ids.length&&!cancel){const cid=ids[cursor++],targets=byMain.get(cid),first=targets[0].target;
    try{
     const account=credentials.find(c=>Number(c.id)===cid);if(!account||account.locked||account.is_locked)throw Error('大号已移除或被锁定');const loginName=String(account.auth_username||'').trim().toLowerCase();if(!loginName||credentials.filter(c=>String(c.auth_username||'').trim().toLowerCase()===loginName).length!==1)throw Error('大号登录账号缺失或在 LPM 重复，请先核对账号记录');
     const tasks=await io.api.listTasks();if(!Array.isArray(tasks)||tasks.some(t=>Number(t.credential_id)===cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))throw Error('大号仍有任务运行或任务状态不完整，请结束后再补礼物');
     await event('login','正在登录／确认大号在线',first);await login(cid);check();
     for(const {target,index} of targets){
      check();await io.lock.renewOperation?.('daily-interaction');
      try{await handleMainFriend(job,target,index,loginName,usedGifts,uncertainSends);touched.push(index);}
      catch(e){
       await change(j=>Object.assign(j.rows[index],{state:'review',message:e.message}));
       await event('error',e.message,target,'error');
      }
     }
    }catch(e){
      await event('error',e.message,first,'error');
      await change(j=>{for(const {index} of targets){
        const r=j.rows[index];
        if(['pending','running'].includes(r.state)||job.retryMissed||job.verifyOnly)Object.assign(r,{state:'review',message:e.message});
      }});
    }
    finally{try{await event('cleanup','正在清理大号临时会话',first);await sessions.releaseOne(cid);await event('finished',cancel?'已停止，临时会话已清理':'本大号处理结束',first);}catch(e){await change(j=>{j.cleanupError=e.message;});await event('error','临时会话清理失败：'+e.message,first,'error');}}
   }}));
   await change(j=>{j.state=cancel?'paused':'verifying';j.message=cancel?'已暂停，未处理项保留':'正在复核互动并清理临时会话';});
   if(!cancel&&indexes&&touched.length){
     const latest=await read();
     await io.updateGiftTargets?.(job.listId,touched.map(i=>latest.rows[i]));
   }else if(!cancel&&!job.verifyOnly&&!indexes){
     await event('verifying','正在重新读取互动名单并收尾');await io.refreshList(job.listId,credentials);
   }
  }catch(e){await event('error',e.message,null,'error');await change(j=>{j.state=cancel?'paused':'review';j.message=e.message;});}
  finally{try{await sessions.release();await change(j=>{delete j.cleanupError;if(j.state==='verifying'){j.state='done';j.message=(job.verifyOnly?'只读复核完成，未提交礼物操作':'大号开送礼物结束，互动状态已单独核对')+(indexes?' · 指定 '+indexes.size+' 项':'');}});}catch(e){await change(j=>{j.state='review';j.cleanupError=e.message;});await event('error','临时会话清理失败：'+e.message,null,'error');}await change(j=>{j.finishedAt=Date.now();});await event('finished',(await read())?.message||'任务结束');running=false;if(!await sessions.status())await io.lock.releaseOperation('daily-interaction');}
 }
 return {read,status,history,clearRecord,prepare,start,recheck,tick,inFlight:()=>running,busy,
  stop:async()=>{generation++;cancel=true;preview=null;await change(j=>{if(['running','verifying'].includes(j.state)){j.state='paused';j.message='已请求暂停；等待在途操作结束后清理临时会话';}});await event('stopping','已请求停止，等待在途操作结束并清理会话');if(!running){await sessions.release();}},
  recover:async()=>{await change(j=>{if(['running','verifying'].includes(j.state)){j.state='review';j.message='上次补礼物被中断，请先清理读取会话并重新核对；不会自动重发礼物';for(const r of j.rows)if(r.state==='running')r.state='review';}});}};
}

