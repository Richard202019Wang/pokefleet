import {canRetryMissed,inspectMainGiftPlan,runMainGiftQueue} from './main_gift_queue.js';
import {openSelectedGifts,targetGiftPlan,targetGiftScope,needsGiftCheck} from './daily_target_gifts.js';
import {createDailyNameSessions} from './daily_name_sessions.js';
import {TASK_TERMINAL_STATUSES} from './api.js';
export const DAILY_GIFTS='pokefleet_daily_gifts_v1',GIFT_JOURNAL='pokefleet_daily_gift_writes_v1';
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
 const read=async()=>(await io.storage.get(DAILY_GIFTS))[DAILY_GIFTS]||null;
 const save=value=>io.storage.set({[DAILY_GIFTS]:value});
 // Archive only when replacing a job. Rechecks and retries update the live record.
 async function history(){
  const current=await withRejectionReasons(await read());
  const older=(await io.storage.get(giftArchive))[giftArchive]||[];
  if(!current?.interactionFirst)return older;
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
  const records=(await io.storage.get(GIFT_JOURNAL))[GIFT_JOURNAL]||{};
  for(const row of masked){
   const entry=records[[row.mainId,row.playerId,'open',row.giftId].join('|')];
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
  const count=Number(concurrency);if(!Number.isSafeInteger(count)||count<1)throw Error('大号并发请填正整数');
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
 async function recheck({token,resume=false,retryMissed=false}){
  retryMissed=retryMissed===true;
  if(retryMissed)resume=true;
  io.assertStart?.();
  if(starting||running||clearing)throw Error('请等待当前任务收尾');
  starting=true;const ticket=++generation;let locked=false,queued=false;
  try{
    await io.allow();const job=await read();
    if(!token||job?.token!==token||job.scope!==targetGiftScope||(retryMissed&&!job.rows.some(canRetryMissed))||['running','verifying'].includes(job.state)||(resume?(!job.interactionFirst||!['paused','review','done'].includes(job.state)):!job.rows.some(needsGiftCheck)))
      throw Error('记录已变化或没有待核对账号，请刷新');
    await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'复核指定大号礼物'});locked=true;
    if(ticket!==generation)throw Error('复核已取消');
    await change(j=>{j.originalEnd??=j.finishedAt||j.updatedAt;j.verifyOnly=!resume;j.retryMissed=retryMissed;j.state='running';j.message=resume?'正在刷新大号状态，继续本批':'正在只读复核未确认账号';});
    queued=true;cancel=false;await io.wake(100);
  }finally{starting=false;if(locked&&!queued)await io.lock.releaseOperation('daily-interaction');}
 }
 let journalWrites=Promise.resolve();
 const journal=fn=>{const p=journalWrites.catch(()=>{}).then(async()=>{const rows=(await io.storage.get(GIFT_JOURNAL))[GIFT_JOURNAL]||{};const result=fn(rows);await io.storage.set({[GIFT_JOURNAL]:rows});return result;});journalWrites=p;return p;};
 async function act(job,row,kind,giftId,body,{pace,previous}={}){
  const key=[row.mainId,row.playerId,kind,giftId].join('|');
  try{check();await io.allow();check();}catch(e){throw Object.assign(e,{requestNotSent:true});}
  let replaced;
  const old=await journal(rows=>{
    const current=rows[key];
    // Only an explicit manual retry may reclaim an uncertain receipt.
    // Match the snapshot so a concurrent or newer claim can never be stolen.
    const manual=job.retryMissed&&previous&&current&&previous.state===current.state&&
      previous.at===current.at&&['unknown','pending','confirmed'].includes(current.state)&&!row.confirmedOpen;
    const retry=job.interactionFirst===true&&!job.verifyOnly&&kind==='open'&&(current?.state==='rejected'||manual);
    if(current&&!retry)return current;
    replaced=current;
    rows[key]={state:'pending',at:Date.now(),mainId:row.mainId,playerId:row.playerId,kind,giftId};
  });
  if(old)throw Object.assign(Error(job.interactionFirst?'上次开礼结果待确认，可复核后补开':'同一礼物已有操作记录（'+old.state+'），请重新核对，不重复提交'),{priorReceipt:old.state});
  const restore=()=>journal(rows=>{if(replaced)rows[key]=replaced;else delete rows[key];});
  try{check();await pace?.();check();}catch(e){await restore();throw Object.assign(e,{requestNotSent:true});}
  try{const result=kind==='open'?await io.api.openGift(row.mainId,body,{beforeSend:()=>{try{check();}catch(e){throw Object.assign(e,{requestNotSent:true});}}}):await io.api.sendGift(row.mainId,body);
   if(result?.result!=='SUCCESS'){
    const code=result?.result;
    const definite=!!code&&(!job.interactionFirst||typeof code==='string'&&!/UNKNOWN|TIMEOUT|PENDING|IN_PROGRESS/i.test(code));
    throw Object.assign(Error('LPM 返回：'+(code||'结果未确认')),{definite,giftResult:code});
   }
   await journal(rows=>{rows[key].state='confirmed';});return '请求成功';}
  catch(e){if(e.requestNotSent){await restore();throw e;}
   if(job.interactionFirst&&e.status===429){
    e.definite=true;e.message='LPM 限流（HTTP 429） '+e.message;
   }
   await journal(rows=>{rows[key].state=e.definite?'rejected':'unknown';rows[key].message=e.message;});throw e;}
 }
 async function tick(){const ticket=generation,job=await read();if(ticket!==generation||running||job?.state!=='running')return;running=true;cancel=false;
  try{await io.allow();await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'大号补开送礼物'});await io.interruptCapture();await sessions.release();check();
   if(job.scope===targetGiftScope){
     const records=job.verifyOnly||job.interactionFirst?Object.values((await io.storage.get(GIFT_JOURNAL))[GIFT_JOURNAL]||{}):[];
     await (job.interactionFirst?runMainGiftQueue:openSelectedGifts)(job,io,{sessions,check,friends,act,change,event,records});
     await change(j=>{j.state=cancel?'paused':'done';j.message=cancel?'已暂停':(job.verifyOnly?'只读复核结束，可按结果查看账号':'指定大号开礼物结束，可按结果查看账号');});return;
   }
   const credentials=await io.credentials(),ids=[...new Set(job.rows.map(r=>r.mainId))];let cursor=0;
   // Serialize login checks so parallel mains cannot all claim the same slot.
   let logins=Promise.resolve();const login=cid=>{const p=logins.catch(()=>{}).then(()=>{check();return sessions.ensure(cid);});logins=p;return p;};
   await Promise.all(Array.from({length:Math.min(job.concurrency,ids.length)},async()=>{while(cursor<ids.length&&!cancel){const cid=ids[cursor++],targets=job.rows.filter(r=>r.mainId===cid);
    try{
     const account=credentials.find(c=>Number(c.id)===cid);if(!account)throw Error('大号已不在当前账号列表');const loginName=String(account.auth_username||'').trim().toLowerCase();if(!loginName||credentials.filter(c=>String(c.auth_username||'').trim().toLowerCase()===loginName).length!==1)throw Error('大号登录账号缺失或在 LPM 重复，请先核对账号记录');
     const tasks=await io.api.listTasks();if(!Array.isArray(tasks)||tasks.some(t=>Number(t.credential_id)===cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))throw Error('大号仍有任务运行或任务状态不完整，请结束后再补礼物');
     await event('login','正在登录／确认大号在线',targets[0]);await login(cid);check();
     for(const target of targets){check();await io.lock.renewOperation?.('daily-interaction');const idx=job.rows.indexOf(target),set=u=>change(j=>Object.assign(j.rows[idx],u));
      await set({state:'running'});await event('check','正在读取好友互动状态',target);
      try{const found=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       if(!found)throw Error('好友列表中未找到目标，未执行');
       if(found.interacted_today===true){await set({state:'done',open:'跳过',send:'跳过',message:'已互动，无需补跑'});await event('skip','已互动，跳过开送',target);continue;}
       if(found.interacted_today!==false)throw Error('今日互动状态未明确，未执行');
       let open='无待开礼物',send='当前不能送礼';
       if(found.has_gift_to_me===true){const gift=found.gifts_to_me?.find(g=>uint64(g.giftbox_id));if(!gift)open='待开礼物 ID 未读取，跳过';else{try{await event('open','正在打开礼物',target);open=await act(job,target,'open',gift.giftbox_id,{player_id:target.playerId,giftbox_id:gift.giftbox_id,pin_postcard:job.pinPostcard});}catch(e){open=e.message;}}}
       await set({open});await event('open-result','开礼物：'+open,target,open==='请求成功'||open==='无待开礼物'?'info':'warning');check();
       // A successful open may complete today's interaction; the reviewed
       // target still gets a gift when eligible, as requested by the user.
       await event('send-check','正在检查是否可以送礼',target);const fresh=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       if(fresh?.can_send_gift===true){const giftId=outgoingGifts(await io.api.syncInventory(cid,{noAuthRetry:true,timeoutMs:20000}))[0];check();if(!giftId)send='未读取到可送礼物，跳过';else{try{await event('send','正在送礼物',target);send=await act(job,target,'send',giftId,{player_id:target.playerId,giftbox_id:giftId,sticker_ids:[]});}catch(e){send=e.message;}}}
       await set({send});await event('send-result','送礼物：'+send,target,send==='请求成功'||send==='当前不能送礼'?'info':'warning');check();await event('verify','正在复核今日互动',target);const verified=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       await set({state:verified?.interacted_today===true?'done':verified?.interacted_today===false?'pending-result':'review',message:verified?.interacted_today===true?'已确认今日互动':verified?.interacted_today===false?'复核仍未互动':'互动结果待检查',verifiedAt:Date.now()});await event('result',verified?.interacted_today===true?'已确认今日互动':verified?.interacted_today===false?'复核仍未互动':'互动结果待检查',target,verified?.interacted_today===true?'info':'warning');
      }catch(e){await set({state:'review',message:e.message});await event('error',e.message,target,'error');}
     }
    }catch(e){await event('error',e.message,targets[0],'error');await change(j=>{for(const r of j.rows)if(r.mainId===cid&&['pending','running'].includes(r.state))Object.assign(r,{state:'review',message:e.message});});}
    finally{try{await event('cleanup','正在清理大号临时会话',targets[0]);await sessions.releaseOne(cid);await event('finished',cancel?'已停止，临时会话已清理':'本大号处理结束',targets[0]);}catch(e){await change(j=>{j.cleanupError=e.message;});await event('error','临时会话清理失败：'+e.message,targets[0],'error');}}
   }}));
   await change(j=>{j.state=cancel?'paused':'verifying';j.message=cancel?'已暂停，未处理项保留':'正在复核互动并清理临时会话';});
   if(!cancel){await event('verifying','正在重新读取互动名单并收尾');await io.refreshList(job.listId,credentials);}
  }catch(e){await event('error',e.message,null,'error');await change(j=>{j.state=cancel?'paused':'review';j.message=e.message;});}
  finally{try{await sessions.release();await change(j=>{delete j.cleanupError;if(j.state==='verifying'){j.state='done';j.message='大号补开送礼物完成；结果以重新读取的互动状态为准';}});}catch(e){await change(j=>{j.state='review';j.cleanupError=e.message;});await event('error','临时会话清理失败：'+e.message,null,'error');}await change(j=>{j.finishedAt=Date.now();});await event('finished',(await read())?.message||'任务结束');running=false;if(!await sessions.status())await io.lock.releaseOperation('daily-interaction');}
 }
 return {read,status,history,clearRecord,prepare,start,recheck,tick,inFlight:()=>running,busy,
  stop:async()=>{generation++;cancel=true;preview=null;await change(j=>{if(['running','verifying'].includes(j.state)){j.state='paused';j.message='已请求暂停；等待在途操作结束后清理临时会话';}});await event('stopping','已请求停止，等待在途操作结束并清理会话');if(!running){await sessions.release();}},
  recover:async()=>{await change(j=>{if(['running','verifying'].includes(j.state)){j.state='review';j.message='上次补礼物被中断，请先清理读取会话并重新核对；不会自动重发礼物';for(const r of j.rows)if(r.state==='running')r.state='review';}});}};
}

