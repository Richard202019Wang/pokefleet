import {createDailyNameSessions} from './daily_name_sessions.js';
import {TASK_TERMINAL_STATUSES} from './api.js';
export const DAILY_GIFTS='pokefleet_daily_gifts_v1',GIFT_JOURNAL='pokefleet_daily_gift_writes_v1';
const uint64=s=>typeof s==='string'&&/^[1-9]\d{0,19}$/.test(s)&&BigInt(s)<=18446744073709551615n;
// Only IDs explicitly labelled giftbox_id in a fresh own inventory are usable.
export function outgoingGifts(raw){const ids=new Set();function walk(x,depth=0){if(!x||typeof x!=='object'||depth>12)return;if(uint64(x.giftbox_id))ids.add(x.giftbox_id);for(const v of Object.values(x))if(v&&typeof v==='object')walk(v,depth+1);}walk(raw);return [...ids];}
export function createDailyGifts(io){
 let running=false,starting=false,cancel=false,generation=0,writes=Promise.resolve(),preview=null;
 const read=async()=>(await io.storage.get(DAILY_GIFTS))[DAILY_GIFTS]||null;
 const save=value=>io.storage.set({[DAILY_GIFTS]:value});
 const change=fn=>{const task=writes.catch(()=>{}).then(async()=>{const j=await read();if(!j)return;fn(j);await save(j);return j;});writes=task;return task;};
 const check=()=>{if(cancel)throw Error('大号补开送礼物已暂停');};
 const sessions=createDailyNameSessions({api:io.api,storage:io.storage,legacy:{status:async()=>null,release:async()=>{}},isProtected:async cid=>(await io.protectedIds()).map(Number).includes(Number(cid)),check,sessionIO:io.sessionIO,sessionKey:'pokefleet_daily_gift_sessions_v1',activityLabel:'大号补开送礼物'});
 async function friends(cid){const raw=await io.api.getFriends(cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store'});io.parse(raw);return raw?.data?.friends??raw.friends;}
 async function prepare({id,mainIds,selectedIds,concurrency=3,pinPostcard=false}){
  await io.allow();if(running||(await read())?.state==='running')throw Error('大号补开送礼物正在运行');
  const list=await io.get(id);if(['starting','running','verify'].includes(list.activeRun?.state))throw Error('请先等小号轮换结束并完成复核');
  const count=Number(concurrency);if(!Number.isInteger(count)||count<1||count>20)throw Error('大号并发请填 1–20');
  if(!Array.isArray(mainIds)||!mainIds.length||!Array.isArray(selectedIds)||!selectedIds.length)throw Error('请选择大号，并勾选需要补互动的小号');
  const wanted=new Set(selectedIds.map(Number)),mains=list.mains.filter(m=>mainIds.map(Number).includes(m.cid));
  if(mains.length!==new Set(mainIds.map(Number)).size||mains.some(m=>m.status!=='ready'))throw Error('所选大号尚未检查或读取失败');
  const rows=mains.flatMap(m=>m.rows.filter(r=>wanted.has(r.cid)&&r.interaction==='pending'&&r.match==='matched'&&!r.excluded&&!r.absent).map(r=>({mainId:m.cid,mainName:m.playerName||m.label,mainUsername:m.username||'',smallId:r.cid,gameName:r.codename,username:r.username,playerId:r.playerId,state:'pending',open:'未处理',send:'未处理'})));
  if(!rows.length)throw Error('所选范围没有已匹配的未互动好友');
  preview={token:crypto.randomUUID(),listId:id,rows,concurrency:count,pinPostcard:pinPostcard===true,at:Date.now()};return structuredClone(preview);
 }
 async function start({token}){if(starting)throw Error('大号补礼物正在启动');starting=true;const ticket=++generation;try{await io.allow();if(ticket!==generation)throw Error('启动已取消');if(running||(await read())?.state==='running')throw Error('大号补开送礼物正在运行');if(!preview||preview.token!==token||Date.now()-preview.at>120000)throw Error('预览过期，请重新预览');
  const list=await io.get(preview.listId);if(['starting','running','verify'].includes(list.activeRun?.state))throw Error('小号轮换尚未结束');
  // Persist the reviewed scope before any account or game mutation.
  await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'大号补开送礼物'});
  if(ticket!==generation)throw Error('启动已取消');
  await save({...preview,state:'running',startedAt:Date.now(),message:'已保存名单，准备重新核对大号好友'});preview=null;if(ticket!==generation){await change(j=>{j.state='paused';j.message='启动已取消';});await io.lock.releaseOperation('daily-interaction');return read();}cancel=false;await io.wake(100);return read();}finally{if(ticket!==generation)await io.lock.releaseOperation('daily-interaction');starting=false;}
 }
 let journalWrites=Promise.resolve();
 const journal=fn=>{const p=journalWrites.catch(()=>{}).then(async()=>{const rows=(await io.storage.get(GIFT_JOURNAL))[GIFT_JOURNAL]||{};const result=fn(rows);await io.storage.set({[GIFT_JOURNAL]:rows});return result;});journalWrites=p;return p;};
 async function act(job,row,kind,giftId,body){
  const key=[row.mainId,row.playerId,kind,giftId].join('|');
  const old=await journal(rows=>rows[key]);if(old)throw Error('同一礼物已有操作记录（'+old.state+'），请重新核对，不重复提交');
  check();await io.allow();await journal(rows=>{rows[key]={state:'pending',at:Date.now(),mainId:row.mainId,playerId:row.playerId,kind,giftId};});
  check();
  try{const result=kind==='open'?await io.api.openGift(row.mainId,body):await io.api.sendGift(row.mainId,body);if(result?.result!=='SUCCESS')throw Object.assign(Error('LPM 返回：'+(result?.result||'结果未确认')),{definite:!!result?.result});await journal(rows=>{rows[key].state='confirmed';});return '请求成功';}
  catch(e){await journal(rows=>{rows[key].state=e.definite?'rejected':'unknown';rows[key].message=e.message;});throw e;}
 }
 async function tick(){const job=await read();if(running||job?.state!=='running')return;running=true;cancel=false;
  try{await io.allow();await io.lock.acquireOperation({owner:'daily-interaction',kind:'daily',label:'大号补开送礼物'});await io.interruptCapture();await sessions.release();check();
   const credentials=await io.credentials(),ids=[...new Set(job.rows.map(r=>r.mainId))];let cursor=0;
   // Serialize login checks so parallel mains cannot all claim the same slot.
   let logins=Promise.resolve();const login=cid=>{const p=logins.catch(()=>{}).then(()=>{check();return sessions.ensure(cid);});logins=p;return p;};
   await Promise.all(Array.from({length:Math.min(job.concurrency,ids.length)},async()=>{while(cursor<ids.length&&!cancel){const cid=ids[cursor++],targets=job.rows.filter(r=>r.mainId===cid);
    try{
     const account=credentials.find(c=>Number(c.id)===cid);if(!account)throw Error('大号已不在当前账号列表');const loginName=String(account.auth_username||'').trim().toLowerCase();if(!loginName||credentials.filter(c=>String(c.auth_username||'').trim().toLowerCase()===loginName).length!==1)throw Error('大号登录账号缺失或在 LPM 重复，请先核对账号记录');
     const tasks=await io.api.listTasks();if(!Array.isArray(tasks)||tasks.some(t=>Number(t.credential_id)===cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))throw Error('大号仍有任务运行或任务状态不完整，请结束后再补礼物');
     await login(cid);check();
     for(const target of targets){check();await io.lock.renewOperation?.('daily-interaction');const idx=job.rows.indexOf(target),set=u=>change(j=>Object.assign(j.rows[idx],u));
      await set({state:'running'});
      try{const found=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       if(!found)throw Error('好友列表中未找到目标，未执行');
       if(found.interacted_today===true){await set({state:'done',open:'跳过',send:'跳过',message:'已互动，无需补跑'});continue;}
       if(found.interacted_today!==false)throw Error('今日互动状态未明确，未执行');
       let open='无待开礼物',send='当前不能送礼';
       if(found.has_gift_to_me===true){const gift=found.gifts_to_me?.find(g=>uint64(g.giftbox_id));if(!gift)open='待开礼物 ID 未读取，跳过';else{try{open=await act(job,target,'open',gift.giftbox_id,{player_id:target.playerId,giftbox_id:gift.giftbox_id,pin_postcard:job.pinPostcard});}catch(e){open=e.message;}}}
       await set({open});check();
       // A successful open may complete today's interaction; the reviewed
       // target still gets a gift when eligible, as requested by the user.
       const fresh=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       if(fresh?.can_send_gift===true){const giftId=outgoingGifts(await io.api.syncInventory(cid,{noAuthRetry:true,timeoutMs:20000}))[0];check();if(!giftId)send='未读取到可送礼物，跳过';else{try{send=await act(job,target,'send',giftId,{player_id:target.playerId,giftbox_id:giftId,sticker_ids:[]});}catch(e){send=e.message;}}}
       await set({send});check();const verified=(await friends(cid)).find(f=>f.player_id===target.playerId);check();
       await set({state:verified?.interacted_today===true?'done':verified?.interacted_today===false?'pending-result':'review',message:verified?.interacted_today===true?'已确认今日互动':verified?.interacted_today===false?'复核仍未互动':'互动结果待检查',verifiedAt:Date.now()});
      }catch(e){await set({state:'review',message:e.message});}
     }
    }catch(e){await change(j=>{for(const r of j.rows)if(r.mainId===cid&&['pending','running'].includes(r.state))Object.assign(r,{state:'review',message:e.message});});}
    finally{try{await sessions.releaseOne(cid);}catch(e){await change(j=>{j.cleanupError=e.message;});}}
   }}));
   await change(j=>{j.state=cancel?'paused':'verifying';j.message=cancel?'已暂停，未处理项保留':'正在复核互动并清理临时会话';j.finishedAt=Date.now();});
   if(!cancel)await io.refreshList(job.listId,credentials);
  }catch(e){await change(j=>{j.state='review';j.message=e.message;});}
  finally{try{await sessions.release();await change(j=>{delete j.cleanupError;if(j.state==='verifying'){j.state='done';j.message='大号补开送礼物完成；结果以重新读取的互动状态为准';}});}catch(e){await change(j=>{j.state='review';j.cleanupError=e.message;});}running=false;if(!await sessions.status())await io.lock.releaseOperation('daily-interaction');}
 }
 return {read,prepare,start,tick,inFlight:()=>running,busy:async()=>starting||running||(await read())?.state==='running'||!!await sessions.status(),
  stop:async()=>{generation++;cancel=true;preview=null;await change(j=>{if(['running','verifying'].includes(j.state)){j.state='paused';j.message='已请求暂停；等待在途操作结束后清理临时会话';}});if(!running){await sessions.release();}},
  recover:async()=>{await change(j=>{if(['running','verifying'].includes(j.state)){j.state='review';j.message='上次补礼物被中断，请先清理读取会话并重新核对；不会自动重发礼物';for(const r of j.rows)if(r.state==='running')r.state='review';}});}};
}
