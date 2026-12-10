import {playerGameName} from './daily_name_reader.js';
import {TASK_TERMINAL_STATUSES} from './api.js';

export const targetGiftScope='small-open-from-main';
const request={noAuthRetry:true,timeoutMs:20000,cache:'no-store'};
const giftId=value=>typeof value==='string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value)<=18446744073709551615n;

export async function targetGiftPlan(io,list,mainId,selectedIds){
  const senderId=Number(mainId);
  if(!Number.isSafeInteger(senderId) || senderId<1 || !Array.isArray(selectedIds) || !selectedIds.length)throw Error('请选择一个大号和需要开礼物的小号');
  const [accounts,protectedIds,excluded]=await Promise.all([io.credentials(),io.protectedIds(),io.smallExclusions()]);
  const byId=new Map(accounts.map(a=>[Number(a.id),a])),sender=byId.get(senderId);
  if(!sender?.auth_username)throw Error('目标大号已移除或缺少登录名');
  const blocked=new Set([senderId,...list.mains.map(m=>m.cid),...protectedIds,...excluded].map(Number)),rows=[];
  const ids=new Set(selectedIds.map(Number));
  for(const id of ids){
    const a=byId.get(id);
    if(!a?.auth_username || a.locked || a.is_locked || blocked.has(id))continue;
    rows.push({mainId:id,mainName:a.label||a.auth_username,mainUsername:a.auth_username,
      gameName:sender.label||sender.auth_username,state:'pending',open:'待处理',send:'不开启送礼'});
  }
  if(!rows.length)throw Error('所选账号均不可执行，请检查大号、保留号和开礼物排除名单');
  return {scope:targetGiftScope,senderId,senderLogin:sender.auth_username,rows,skipped:ids.size-rows.length};
}

export async function openSelectedGifts(job,io,{sessions,check,friends,act,change,event}){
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
  let cursor=0;
  async function process(index){
    const row=job.rows[index],cid=row.mainId;
    const finish=(state,open)=>change(j=>Object.assign(j.rows[index],{state,open,message:open,gameName:senderName}));
    try{
      const a=accounts.get(cid);
      if(!a || a.auth_username!==row.mainUsername || a.locked || a.is_locked || blocked.has(cid) || busy.has(cid)){
        await finish('skipped','账号已变更、被排除或任务占用');return;
      }
      check();await sessions.ensure(cid);check();await io.lock.renewOperation?.('daily-interaction');
      const found=(await friends(cid)).filter(f=>f.codename.toLowerCase()===senderName.toLowerCase());check();
      if(!found.length){await finish('skipped','好友中没有目标大号');return;}
      if(found.length!==1)throw Error('目标好友身份不唯一');
      const friend=found[0];
      if(friend.has_gift_to_me===false){await finish('skipped','该大号没有待开礼物');return;}
      const gift=friend.gifts_to_me?.find(g=>giftId(g?.giftbox_id));
      if(friend.has_gift_to_me!==true || !gift)throw Error('待开礼物状态或礼物 ID 未确认');
      const target={...row,playerId:friend.player_id};
      await act(job,target,'open',gift.giftbox_id,{player_id:friend.player_id,giftbox_id:gift.giftbox_id,pin_postcard:false});
      await finish('done','请求成功');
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
