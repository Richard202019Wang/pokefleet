import {playerGameName} from './daily_name_reader.js';
import {TASK_TERMINAL_STATUSES} from './api.js';

export const targetGiftScope='small-open-from-main';
const request={noAuthRetry:true,timeoutMs:20000,cache:'no-store'};
const giftId=value=>typeof value==='string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value)<=18446744073709551615n;

// Check the original box, even if the friend has since sent a different one.
function originalBox(friend, box) {
  if (!friend) return 'unknown';
  const items = friend.gifts_to_me;
  if (Array.isArray(items) && items.some(g => g?.giftbox_id === box)) return 'present';
  if (friend.has_gift_to_me === false) return 'gone';
  if (friend.has_gift_to_me === true && Array.isArray(items) && items.length &&
      items.every(g => giftId(g?.giftbox_id))) return 'gone';
  return 'unknown';
}

export function giftCategory(row) {
  if (row.giftOutcome) return row.giftOutcome;
  if (row.state === 'done') return 'accepted';
  if (row.state === 'skipped') return 'skipped';
  if (row.state === 'review' || row.state === 'pending-result') return 'unknown';
  return 'pending';
}
export function needsGiftCheck(row){
  return ['accepted','gone','remaining','unknown'].includes(giftCategory(row)) ||
    (row.state==='running'&&!!row.giftId);
}
export const giftLabels = {interacted:'已互动', identify:'待认号', opened:'确认已开', accepted:'成功回执待核实', gone:'原礼物已消失，回执未确认',
  remaining:'原礼物仍在', empty:'没有待开礼物', skipped:'跳过', rejected:'开礼被拒绝', unknown:'待核对', pending:'待处理'};

export async function targetGiftPlan(io,list,mainId,selectedIds){
  const senderId=Number(mainId);
  if(!Number.isSafeInteger(senderId) || senderId<1 || !Array.isArray(selectedIds) || !selectedIds.length)throw Error('请选择一个大号和需要开礼物的小号');
  const [accounts,protectedIds,excluded]=await Promise.all([io.credentials(),io.protectedIds(),io.smallExclusions()]);
  const byId=new Map(accounts.map(a=>[Number(a.id),a])),sender=byId.get(senderId);
  if(!sender?.auth_username)throw Error('目标大号已移除或缺少登录名');
  const blocked=new Set([senderId,...list.mains.map(m=>m.cid),...protectedIds,...excluded].map(Number)),rows=[];
  const names=new Map();
  for(const a of accounts){const n=String(a.playerName||'').trim().toLowerCase();if(n)names.set(n,(names.get(n)||0)+1);}
  const ids=new Set(selectedIds.map(Number));
  for(const id of ids){
    const a=byId.get(id);
    if(!a?.auth_username || a.locked || a.is_locked || blocked.has(id))continue;
    rows.push({mainId:id,mainName:a.label||a.auth_username,mainUsername:a.auth_username,
      smallGameName:names.get(String(a.playerName||'').trim().toLowerCase())===1?a.playerName:'',gameName:sender.label||sender.auth_username,state:'pending',open:'待处理',send:'不开启送礼'});
  }
  if(!rows.length)throw Error('所选账号均不可执行，请检查大号、保留号和开礼物排除名单');
  return {scope:targetGiftScope,senderId,senderLogin:sender.auth_username,rows,skipped:ids.size-rows.length};
}

export async function openSelectedGifts(job,io,{sessions,check,friends,act,change,event,records=[]}){
  const accounts=new Map((await io.credentials()).map(a=>[Number(a.id),a]));
  if(accounts.get(job.senderId)?.auth_username!==job.senderLogin)throw Error('目标大号已变更，请重新选择');
  let senderName;
  try{
    check();await sessions.ensure(job.senderId);check();
    senderName=playerGameName(await io.api.getPlayer(job.senderId,request));
  }finally{await sessions.releaseOne(job.senderId);}
  const tasks=await io.api.listTasks();
  if(!Array.isArray(tasks))throw Error('无法确认运行中的任务');
  const busy=new Set(tasks.filter(t=>!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())).map(t=>Number(t.credential_id)));
  const blocked=new Set([...(await io.protectedIds()),...(await io.smallExclusions())].map(Number));
  const status=await sessions.sessionStatus(request);
  const free=Math.max(1,Number(status.max_sessions)-status.sessions.length);
  if(!Number.isSafeInteger(free))throw Error('未读到有效的在线名额');
  const bySmall=new Map();
  if(job.verifyOnly){
    for(const intent of records){
      if(intent.kind!=='open'||intent.at<job.startedAt||intent.at>job.originalEnd)continue;
      const key=Number(intent.mainId);
      if(!bySmall.has(key))bySmall.set(key,[]);
      bySmall.get(key).push(intent);
    }
  }
  let cursor=0;
  async function process(index){
    const row=job.rows[index],cid=row.mainId;
    if(job.verifyOnly && !needsGiftCheck(row))return;
    const finish=async(state,open,giftOutcome='unknown')=>{
      await change(j=>Object.assign(j.rows[index],{state,open,message:open,giftOutcome,gameName:senderName}));
      await event('gift-result',open,{...row,gameName:senderName},['opened','empty'].includes(giftOutcome)?'info':'warning');
    };
    try{
      const a=accounts.get(cid);
      if(!a || a.auth_username!==row.mainUsername || a.locked || a.is_locked || blocked.has(cid) || busy.has(cid)){
        await finish('skipped','账号已变更、被排除或任务占用',job.verifyOnly?'unknown':'skipped');return;
      }
      check();await sessions.ensure(cid);check();await io.lock.renewOperation?.('daily-interaction');
      const found=(await friends(cid)).filter(f=>job.verifyOnly&&row.playerId?f.player_id===row.playerId:f.codename.toLowerCase()===senderName.toLowerCase());check();
      if(!found.length){await finish('skipped','好友中没有目标大号',job.verifyOnly?'unknown':'skipped');return;}
      if(found.length!==1)throw Error('目标好友身份不唯一');
      const friend=found[0];
      if(job.verifyOnly){
        const candidates=(bySmall.get(cid)||[]).filter(r=>r.playerId===friend.player_id&&(!row.giftId||r.giftId===row.giftId));
        const intent=candidates.length===1?candidates[0]:null;
        const box=row.giftId||intent?.giftId;
        if(!box){await finish('review',friend.has_gift_to_me===false?'目前无待开礼物，旧记录缺少可对应的礼物编号':'旧记录缺少可对应的礼物编号');return;}
        const observed=originalBox(friend,box);
        if(observed==='gone'&&intent?.state==='confirmed'){await finish('done','原操作有成功回执，复核确认原礼物已消失','opened');return;}
        if(observed==='gone'){await finish('review','原礼物已消失，原操作缺少成功回执','gone');return;}
        if(observed==='present'){await finish('review','复核时原礼物仍在','remaining');return;}
        await finish('review','未读到原礼物的完整状态',intent?.state==='confirmed'?'accepted':'unknown');return;
      }
      if(friend.has_gift_to_me===false){await finish('skipped','该大号没有待开礼物','empty');return;}
      const gift=friend.gifts_to_me?.find(g=>giftId(g?.giftbox_id));
      if(friend.has_gift_to_me!==true || !gift)throw Error('待开礼物状态或礼物 ID 未确认');
      const target={...row,playerId:friend.player_id};
      const box=gift.giftbox_id;
      await change(j=>Object.assign(j.rows[index],{state:'running',playerId:friend.player_id,giftId:box,open:'正在开礼',gameName:senderName}));
      let accepted=false,issue='';
      try {
        await act(job,target,'open',box,{player_id:friend.player_id,giftbox_id:box,pin_postcard:false});
        accepted=true;
      } catch(error) {
        if(error.definite){await finish('review',error.message,'rejected');return;}
        issue=error.message;
      }
      // Read only, including after a lost POST response. Allow one delayed read
      // for eventual consistency while this account still owns its session.
      let observed='unknown';
      for(let attempt=0;attempt<2;attempt++){
        if(attempt)await (io.verifyDelay || (ms=>new Promise(resolve=>setTimeout(resolve,ms))))(1200);
        try {
          check();
          const exact=(await friends(cid)).find(f=>f.player_id===friend.player_id);
          observed=originalBox(exact,box);
        } catch(error){issue=error.message;observed='unknown';}
        if(observed==='gone')break;
      }
      if(accepted && observed==='gone'){await finish('done','LPM 已确认成功，原礼物已消失','opened');return;}
      if(observed==='gone'){await finish('review','原礼物已消失，未取得本次开礼成功回执 · '+issue,'gone');return;}
      if(observed==='present'){await finish('review',(accepted?'收到成功回执，复核时原礼物仍在':'复核时原礼物仍在 · '+issue),'remaining');return;}
      await finish('review',(accepted?'收到成功回执，礼物状态待核实':'开礼结果待核对')+(issue?' · '+issue:''),accepted?'accepted':'unknown');
    }catch(e){await finish('review',e.message);}
    finally{await sessions.releaseOne(cid);}
  }
  const workers=Array.from({length:Math.min(job.concurrency,job.rows.length,free)},async()=>{
    while(cursor<job.rows.length){check();await process(cursor++);}
  });
  const errors=(await Promise.allSettled(workers)).filter(r=>r.status==='rejected');
  if(errors.length)throw errors[0].reason;
  await event('finished','指定大号的礼物已处理');
}

// Interaction status and the result of an individual write are independent.
// A later interaction is not evidence that a timed-out send succeeded.
export function mainGiftUncertain(row) {
  return ['openReceipt','sendReceipt'].some(k => ['pending','unknown'].includes(row[k]));
}
export function mainGiftRejected(row) {
  return row.openReceipt==='rejected' || row.sendReceipt==='rejected';
}
export function mainGiftRetryable(row) {
  if (row.state==='done' || row.interactedToday===true || !row.actorLogin) return false;
  return row.openReceipt==='rejected' && giftId(row.openGiftId)
    || row.sendReceipt==='rejected' && giftId(row.sendGiftId);
}
export function mainGiftNeedsCheck(row) {
  return mainGiftUncertain(row) || mainGiftRejected(row) || ['review','pending-result'].includes(row.state);
}
