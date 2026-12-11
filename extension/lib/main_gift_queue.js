import {playerGameName} from './daily_name_reader.js';
import {TASK_TERMINAL_STATUSES} from './api.js';

const readOptions={cache:'no-store',noAuthRetry:true,timeoutMs:20000};
const key=name=>String(name||'').trim().toLowerCase();
const openGap=800,loginGrace=1000;
const transientResults=new Set(['FAILED','BUSY','SERVER_BUSY','TRY_AGAIN','RATE_LIMITED','TOO_MANY_REQUESTS']);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function indexFriends(rows){
  const byId=new Map(),byName=new Map();
  for(const f of rows){
    byId.set(f.player_id,f);
    const n=key(f.codename);byName.set(n,byName.has(n)?null:f);
  }
  return {byId,byName};
}
function classify(friend){
  if(friend?.interacted_today===true)return 'interacted';
  if(friend?.interacted_today!==false)return 'unknown';
  if(friend.has_gift_from_me===false)return 'empty';
  return friend.has_gift_from_me===true?'pending':'unknown';
}
const explanation={interacted:'大号已确认今日互动',empty:'今日未互动，大号没有待开的礼物',pending:'有待开礼物',unknown:'大号返回的好友状态不完整',identify:'上线时核对游戏名'};
function result(outcome,message=explanation[outcome]){
  return {giftOutcome:outcome,open:message,message,state:['pending','identify'].includes(outcome)?'pending':
    outcome==='interacted'?'done':outcome==='empty'||outcome==='skipped'?'skipped':'review'};
}
function lookup(row,snapshot){
  return row.smallPlayerId?snapshot.byId.get(row.smallPlayerId):snapshot.byName.get(key(row.smallGameName));
}
export async function inspectMainGiftPlan(plan,friends){
  const snapshot=indexFriends(await friends(plan.senderId));
  for(const row of plan.rows){
    const f=lookup(row,snapshot);
    Object.assign(row,result(f?classify(f):'identify'),{mainInteracted:f?.interacted_today??null});
    if(f)row.smallPlayerId=f.player_id;
  }
}

export async function runMainGiftQueue(job,io,{sessions,check,friends,act,change,records}){
  const main=job.senderId,accounts=new Map((await io.credentials()).map(c=>[Number(c.id),c]));
  if(accounts.get(main)?.auth_username!==job.senderLogin)throw Error('大号登录账号已变更，请重新预览');
  await sessions.ensure(main);check();
  const [sender,initial,tasks,status,protectedIds,excluded]=await Promise.all([
    io.api.getPlayer(main,readOptions),friends(main),io.api.listTasks(),sessions.sessionStatus(readOptions),io.protectedIds(),io.smallExclusions()]);
  const senderName=playerGameName(sender);
  let snapshot=indexFriends(initial);
  const busy=new Set(tasks.filter(t=>!TASK_TERMINAL_STATUSES.has(key(t.status))).map(t=>Number(t.credential_id)));
  const blocked=new Set([...protectedIds,...excluded,main].map(Number));
  const journal=new Map(records.filter(r=>r.kind==='open').map(r=>[[r.mainId,r.playerId,r.giftId].join('|'),r]));
  const online=new Set(status.sessions.map(s=>Number(s.credential_id)));
  const free=Number(status.max_sessions)-status.sessions.length;
  if(!Number.isSafeInteger(free))throw Error('无法确认可用名额');
  const todo=[],unsettled=new Set(),dirty=new Set(),queue=new Set();
  const rows=job.rows;
  function put(i,patch){Object.assign(rows[i],patch);dirty.add(i);}
  async function flush(){
    if(!dirty.size)return;
    const patches=[...dirty].map(i=>[i,{...rows[i]}]);dirty.clear();
    await change(j=>{for(const [i,r] of patches)j.rows[i]=r;});
  }
  function reconcile(i,f){
    const row=rows[i],done=f?.interacted_today===true;
    put(i,{mainInteracted:f?.interacted_today??null});
    if(!row.receipt&&!row.giftId){
      const state=classify(f);
      if(state==='interacted'||state==='empty'){
        put(i,{...result(state),dayDone:done});unsettled.delete(i);
      }else{
        put(i,result('unknown','两侧好友状态尚未一致，等待大号复核'));unsettled.add(i);
      }
      return;
    }
    const opened=row.confirmedOpen===true||row.receipt==='confirmed'&&f?.has_gift_from_me===false;
    const message=done?(opened&&row.firstIssue?'重试后已开，今日已互动 · 首次 '+row.firstIssue:'大号已确认今日互动'):opened?'已确认开礼，今日互动待更新':
      row.receipt==='rejected'?row.writeIssue||'开礼被拒绝':row.writeIssue||'已提交，等待大号确认';
    const outcome=done?'interacted':row.receipt==='rejected'?'rejected':'unknown';
    put(i,{...result(outcome,message),confirmedOpen:opened,dayDone:done});
    if(done||outcome==='rejected')unsettled.delete(i);else unsettled.add(i);
  }
  for(const [i,row] of rows.entries()){
    const a=accounts.get(row.mainId);
    if(!row.giftId&&a&&row.smallGameName&&a.playerName&&key(row.smallGameName)!==key(a.playerName)){
      row.smallGameName='';delete row.smallPlayerId;
    }
    if(!a||a.auth_username!==row.mainUsername||a.locked||a.is_locked||blocked.has(row.mainId)){
      put(i,result('skipped','账号已变更或已排除'));continue;
    }
    const f=lookup(row,snapshot);
    if(row.giftId){
      const write=journal.get([row.mainId,row.playerId,row.giftId].join('|'));
      const receipt=write?.state||row.receipt;
      if(receipt==='rejected'&&!row.confirmedOpen){
        // Re-enter the normal preflight. It checks today's interaction and
        // reads the recipient's current gift ID before submitting anything.
        put(i,{receipt:null,giftId:null,playerId:null,writeIssue:null});
      }else if(receipt){
        row.receipt=receipt;reconcile(i,f);continue;
      }
      // No journal entry means the durable write intent was never created.
    }
    const outcome=f?classify(f):'identify';
    put(i,{...result(outcome),dayDone:outcome==='interacted',mainInteracted:f?.interacted_today??null,gameName:senderName});
    if(!job.verifyOnly&&(outcome==='pending'||outcome==='identify'))todo.push(i);
  }
  await flush();check();
  await change(j=>{j.message=job.verifyOnly?'正在读取大号互动状态':'并发查号，逐个开礼并复核大号互动状态';});
  // Keep workers dispatching while a single reader verifies completed writes.
  // Writes arriving during a read are queued for the NEXT fresh snapshot.
  let pump=null,pumpError=null;
  async function drain(){
    while(queue.size){
      await (io.verifyDelay||wait)(120);
      const batch=[...queue];queue.clear();
      try{
        check();snapshot=indexFriends(await friends(main));
        for(const i of batch)reconcile(i,lookup(rows[i],snapshot));
      }catch(e){for(const i of batch){put(i,{...result('unknown','等待大号复核 · '+e.message),mainInteracted:null});unsettled.add(i);}}
      await flush();
    }
  }
  function schedule(i){
    queue.add(i);
    if(!pump)pump=drain().catch(e=>{pumpError=e;}).finally(()=>{pump=null;});
  }
  // Login and read lanes stay parallel. Hold the sender's single write lane
  // until the response arrives, including any backoff and fresh preflight.
  let lane=Promise.resolve(),readyAt=0;
  async function pause(ms){
    check();
    if(io.giftDelay)await io.giftDelay(ms);
    else {
      const end=performance.now()+ms;
      while(performance.now()<end){check();await wait(Math.min(200,Math.ceil(end-performance.now())));}
    }
    check();
  }
  async function submit(i,target,box){
    const row=rows[i],cid=row.mainId;
    for(let attempt=0;attempt<2;attempt++){
      check();
      const remaining=readyAt-performance.now();
      if(remaining>0)await pause(remaining);
      if(attempt){
        const fresh=lookup(row,indexFriends(await friends(main)));check();
        if(classify(fresh)!=='pending'){
          if(classify(fresh)==='empty')put(i,{...result('empty'),dayDone:false,mainInteracted:false});
          else reconcile(i,fresh);
          return;
        }
        const matches=(await friends(cid)).filter(r=>key(r.codename)===key(senderName));check();
        const current=matches[0];
        if(matches.length!==1||current.player_id!==target.player_id||current.interacted_today!==false||
          current.has_gift_to_me!==true||!current.gifts_to_me?.some(g=>g?.giftbox_id===box)){
          put(i,{writeIssue:row.firstIssue+' · 两侧状态已变化，未重试'});schedule(i);return;
        }
      }
      const latestFriend=lookup(row,snapshot),latest=classify(latestFriend);
      if(latest!=='pending'){put(i,{...result(latest),dayDone:latest==='interacted',mainInteracted:latestFriend?.interacted_today??null});return;}
      put(i,{playerId:target.player_id,giftId:box,state:'running',open:attempt?'复核通过，重试开礼':'正在开礼'});
      await flush();check();
      await io.lock.renewOperation?.('daily-interaction');
      try{
        await act(job,row,'open',box,{player_id:target.player_id,giftbox_id:box,pin_postcard:false});
        readyAt=performance.now()+openGap;
        put(i,{receipt:'confirmed',writeIssue:null});
      }catch(e){
        if(e.requestNotSent){put(i,result('pending','尚未派发，继续本批时重新检查'));return;}
        const transient=e.definite&&(e.status===429||transientResults.has(e.giftResult));
        const gap=transient?Math.max(3000,Number(e.retryAfterMs)||0):openGap;
        readyAt=performance.now()+gap;
        put(i,{receipt:e.priorReceipt||(e.definite?'rejected':'unknown'),writeIssue:e.message});
        if(transient&&!attempt){
          put(i,{firstIssue:e.message,open:e.message+' · 等待复核后重试一次'});
          await flush();continue;
        }
        if(attempt)put(i,{writeIssue:row.firstIssue+' · 重试结果 '+e.message});
      }
      schedule(i);return;
    }
  }
  async function process(i){
    check();const row=rows[i],cid=row.mainId;
    let f=lookup(row,snapshot);
    if(f&&['interacted','empty'].includes(classify(f))){put(i,{...result(classify(f)),dayDone:f.interacted_today,mainInteracted:f.interacted_today});return;}
    if(busy.has(cid)){put(i,result('skipped','小号已有任务运行'));return;}
    if(free<=0&&!online.has(cid)){throw Error('大号已在线，当前没有小号空位。释放名额后可继续');}
    try{
      await sessions.ensure(cid);check();
      if(!f){
        const name=playerGameName(await io.api.getPlayer(cid,readOptions));
        f=snapshot.byName.get(key(name));
      }
      if(!f){put(i,result('skipped','大号好友中没有匹配的小号'));return;}
      put(i,{smallPlayerId:f.player_id,smallGameName:f.codename,mainInteracted:f.interacted_today??null});
      if(classify(f)!=='pending'){put(i,{...result(classify(f)),dayDone:f.interacted_today===true});return;}
      if(!online.has(cid))await pause(loginGrace);
      const matches=(await friends(cid)).filter(r=>key(r.codename)===key(senderName));check();
      if(matches.length!==1){put(i,result('unknown','小号侧无法唯一确认大号好友'));return;}
      const target=matches[0];
      if(target.interacted_today===true){schedule(i);return;}
      if(target.has_gift_to_me===false){schedule(i);return;}
      if(target.interacted_today!==false){put(i,result('unknown','小号侧今日互动状态不明确，未开礼'));return;}
      const box=target.gifts_to_me?.find(g=>typeof g?.giftbox_id==='string'&&/^[1-9]\d{0,19}$/.test(g.giftbox_id)&&BigInt(g.giftbox_id)<=18446744073709551615n)?.giftbox_id;
      if(!box||target.has_gift_to_me!==true){put(i,result('unknown','小号侧未读到完整礼物编号'));return;}
      put(i,{state:'running',open:'已查到礼物，排队开礼',firstIssue:null});
      const turn=lane.then(()=>submit(i,target,box));
      lane=turn.catch(()=>{});
      await turn;
    }catch(e){put(i,result('unknown',e.message));}
    finally{await sessions.releaseOne(cid);}
  }
  const borrowed=todo.filter(i=>online.has(rows[i].mainId));
  const offline=todo.filter(i=>!online.has(rows[i].mainId));
  let nextBorrowed=0,nextOffline=0;
  const limit=Math.min(job.concurrency,todo.length,Math.max(0,free)+borrowed.length);
  const workers=Array.from({length:limit},async(_,lane)=>{
    while(true){
      check();
      if(lane<free&&nextOffline<offline.length)await process(offline[nextOffline++]);
      else if(nextBorrowed<borrowed.length)await process(borrowed[nextBorrowed++]);
      else return;
    }
  });
  try{
    const settled=await Promise.allSettled(workers);
    if(pump)await pump;
    if(queue.size)await drain();
    if(pumpError)throw pumpError;
    const failed=settled.find(r=>r.status==='rejected');if(failed)throw failed.reason;
    check();
    if(unsettled.size){
      await (io.verifyDelay||wait)(1200);check();
      snapshot=indexFriends(await friends(main));for(const i of [...unsettled])reconcile(i,lookup(rows[i],snapshot));
    }
    if(nextOffline<offline.length)throw Error('当前没有小号空位，释放名额后可继续本批');
  }finally{await flush();}
}
