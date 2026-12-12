import {accountSearchKey} from '../lib/account_search.js';
import {friendshipFields} from './friendship_levels.js';
import {createDailyGifts} from './daily_gifts.js';
import {createDailyNameSessions} from './daily_name_sessions.js';
import {createDailyNameReader,DAILY_NAME_CACHE} from './daily_name_reader.js';
import {dailyCredentials,matchDailyIdentity,dailyMatchDiagnosis} from './daily_identity.js';
import {createTrainingSessions} from './training_sessions.js';
import {resolvePowerAccountNames} from './power_roster.js';
export const DAILY_KEY='pokefleet_daily_interaction_v1',DAILY_SESSION='pokefleet_daily_session_v1',DAILY_ALARM='pokefleet_daily_interaction';
export const DAILY_SMALL_EXCLUSIONS='pokefleet_daily_small_open_exclusions_v1';
const OWNER='daily-interaction',terminal=f=>f?.state==='done'||f?.state==='stopped'&&f.teardownDone===true;
const uniq=xs=>[...new Set(xs.map(Number))],name=c=>c?.label||c?.auth_username||'名称未记录';
let writes=Promise.resolve();
export function updateDaily(storage,fn){const task=writes.catch(()=>{}).then(async()=>{const lists=(await storage.get(DAILY_KEY))[DAILY_KEY]??[];const result=await fn(lists);await storage.set({[DAILY_KEY]:lists});return result;});writes=task;return task;}
export function dailyFriends(raw){
 if(raw?.success===false)throw Error('好友读取失败');const data=raw?.data??raw;
 if(!Array.isArray(data?.friends)||data.has_more===true||data.hasMore===true||data.next_cursor||data.nextCursor||Number(data.total??data.total_count??data.friends.length)>data.friends.length)throw Error('好友列表不完整，请刷新后重试');
 if(data.friends.some(f=>!f||typeof f.player_id!=='string'||!f.player_id||typeof f.codename!=='string'||!f.codename.trim()))throw Error('好友身份字段缺失');
 const seen=new Set();for(const f of data.friends){if(seen.has(f.player_id))throw Error('好友记录重复，暂不生成名单');seen.add(f.player_id);}
 return data.friends.map(f=>({...friendshipFields(f),playerId:f.player_id,codename:f.codename,isLucky:typeof f.is_lucky==='boolean'?f.is_lucky:null,interaction:f.interacted_today===true?'done':f.interacted_today===false?'pending':'unknown',giftFromMain:typeof f.has_gift_from_me==='boolean'?f.has_gift_from_me:null,giftToMain:typeof f.has_gift_to_me==='boolean'?f.has_gift_to_me:null}));
}
export function matchDailyFriends(friends,credentials,{protectedIds=[],mainIds=[],bindings={}}={}){
 const blocked=new Set([...protectedIds,...mainIds].map(Number));
 const allowed=credentials.filter(c=>!blocked.has(Number(c.id)));
 return friends.map(f=>{const matches=matchDailyIdentity(f.codename,credentials),binding=bindings[f.playerId];
  const manual=matches.length>1&&binding?.codename===f.codename?matches.find(c=>Number(c.id)===binding.cid&&c.auth_username===binding.username):null;
  const c=matches.length===1?matches[0]:manual;return {...f,...dailyMatchDiagnosis(f.codename,allowed,c?[c]:matches),cid:c?Number(c.id):null,label:c?name(c):f.codename,username:c?.auth_username||'',nameSource:manual?'人工核对':c?.nameSource||'账号名称',manualBinding:!!manual,match:c?'matched':matches.length?'ambiguous':'unmatched',excluded:c?blocked.has(Number(c.id)):false};});
}
// The batch stores the small account as mainId and the sending Winner as senderId.
export function pendingBattleAccounts(friends,directory,winner,blocked,batch=null){
 const unavailable=new Set([...blocked.map(Number),Number(winner)]);
 const accounts=new Map(directory.map(c=>[Number(c.id),c]));
 const rows=matchDailyFriends(friends,directory,{protectedIds:blocked,mainIds:[winner]});
 const candidates=[];
 let unresolved=0;
 if(batch){
  const byFriend=new Map(rows.map(r=>[r.playerId,r]));
  const byAccount=new Map(rows.filter(r=>r.cid!=null).map(r=>[r.cid,r]));
  for(const item of batch.rows){
   const c=accounts.get(Number(item.mainId));
   if(!c||c.auth_username!==item.mainUsername||unavailable.has(Number(c.id))||c.locked||c.is_locked)continue;
   const row=item.smallPlayerId?byFriend.get(item.smallPlayerId):byAccount.get(Number(c.id));
   if(!row||row.interaction==='unknown'||row.cid!=null&&row.cid!==Number(c.id)){unresolved++;continue;}
   if(row.interaction==='pending')candidates.push({cid:Number(c.id),name:row.codename,label:c.label||c.auth_username});
  }
 }else{
  for(const row of rows){
   if(row.interaction==='done'||row.excluded)continue;
   const c=accounts.get(row.cid);
   if(!c||row.interaction==='unknown'){unresolved++;continue;}
   if(!c.locked&&!c.is_locked)candidates.push({cid:row.cid,name:row.codename,label:c.label||c.auth_username});
  }
 }
 return {rows:[...new Map(candidates.map(r=>[r.cid,r])).values()],unresolved};
}
// Lucky is the current friendship flag, never the cumulative lucky trade count.
export function dailyLuckyRows(list,query=''){
 const q=accountSearchKey(query);
 return (list?.mains??[]).flatMap(m=>m.status==='ready'?m.rows.filter(r=>r.isLucky===true&&!r.absent&&accountSearchKey(`${r.codename} ${r.username} ${r.label}`).includes(q)).map(r=>({mainName:m.playerName||m.label,mainUsername:m.username||'',gameName:r.codename,username:r.username||'',lpmName:r.label,match:r.match,excluded:!!r.excluded,capturedAt:m.capturedAt})):[]);
}
export function dailyPending(list,selected=null){const wanted=selected==null?null:new Set(selected.map(Number));return uniq((list?.mains??[]).flatMap(m=>m.status==='ready'?m.rows.filter(r=>r.interaction==='pending'&&r.match==='matched'&&!r.excluded&&!r.smallOpenExcluded&&(!wanted||wanted.has(r.cid))).map(r=>r.cid):[]));}
export async function syncDailyRun(storage,fleet){if(!fleet.daily||!terminal(fleet))return;await updateDaily(storage,lists=>{const l=lists.find(l=>l.id===fleet.daily.listId);if(l?.activeRun?.token===fleet.daily.token&&['starting','running'].includes(l.activeRun.state)){l.activeRun={...l.activeRun,runId:fleet.id,state:'verify',endedAt:Date.now()};l.message='轮换已结束，等待重新核对大号互动';}});}
export function createDailyInteraction({api,storage,lock,protectedIds,readPreset,startFleet,getFleet,wake=async()=>{},interruptCapture=async()=>{},allow=async()=>{},now=Date.now,sessionIO={},heartbeat=()=>{},getAccountNames=async()=>[]}){
 let clearing=false,working=false,cancel=false,drafts=new Map(),stopping=null,stopEpoch=0;
 const legacySessions=createTrainingSessions({api,storage,isProtected:async id=>(await protectedIds()).map(Number).includes(Number(id)),sessionKey:DAILY_SESSION,activityLabel:'每日互动读取',...sessionIO});
 const nameSessions=createDailyNameSessions({api,storage,legacy:legacySessions,check:()=>check(),isProtected:async id=>(await protectedIds()).map(Number).includes(Number(id)),sessionIO});
 const sessions={ensure:legacySessions.ensure,release:nameSessions.release,status:nameSessions.status};
 const smallExclusions=async()=>{const v=(await storage.get(DAILY_SMALL_EXCLUSIONS))[DAILY_SMALL_EXCLUSIONS];return Array.isArray(v)?uniq(v).filter(id=>Number.isSafeInteger(id)&&id>0):[];};
 const lists=async()=>{const blocked=new Set(await smallExclusions()),rows=(await storage.get(DAILY_KEY))[DAILY_KEY]??[];return rows.map(l=>({...l,mains:l.mains.map(m=>({...m,rows:m.rows.map(r=>({...r,smallOpenExcluded:blocked.has(Number(r.cid))}))}))}));};
 async function setSmallExclusions({accountIds}){return exclusive(async()=>{
  if(!Array.isArray(accountIds)||accountIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('排除名单格式无效');
  if((await lists()).some(l=>['starting','running','verify'].includes(l.activeRun?.state)))throw Error('请先结束每日互动小号轮换和复核，再修改排除名单');
  const ids=uniq(accountIds),c=await credentials();if(ids.some(id=>!c.some(a=>Number(a.id)===id)))throw Error('部分账号已不在 LPM，请刷新账号列表');
  await storage.set({[DAILY_SMALL_EXCLUSIONS]:ids});drafts.clear();return ids;
 });}
 const get=async id=>{const l=(await lists()).find(l=>l.id===id);if(!l)throw Error('每日互动名单不存在');return l;};
 const change=(id,fn)=>updateDaily(storage,ls=>{const l=ls.find(l=>l.id===id);if(!l)throw Error('名单不存在');return fn(l);});
 const exclusive=async(fn,names=false,giftWork=false)=>{if(stopping||working||clearing)throw Error('每日互动正在处理或停止，请稍候');working=true;cancel=false;heartbeat(true);try{await allow();if(!giftWork&&await gifts.busy())throw Error('大号补开送礼物正在处理，请先停止并清理');if(!names&&await nameReader.running())throw Error('正在补全游戏名字，请先停止或等待');check();return await fn();}finally{working=false;heartbeat(false);}};
 const check=()=>{if(cancel)throw Error('已停止本次读取，未读取的状态保留待检查');};
 async function scanList(id,credentials){
  await lock.acquireOperation({owner:OWNER,kind:'daily',label:'读取每日互动'});
  let error;
  try{
   await interruptCapture();await sessions.release();check();const l=await get(id),blocked=await protectedIds();
   await change(id,l=>{l.state='reading';l.message='正在逐个读取大号的好友状态';l.mains=l.mains.map(m=>({...m,status:'reading',rows:m.rows.map(r=>({...r,interaction:'unknown'})),error:''}));});
   for(const main of l.mains){check();await lock.renewOperation?.(OWNER);let result;
    try{if(!credentials.some(c=>Number(c.id)===main.cid))throw Error('大号不在当前账号列表');await sessions.ensure(main.cid);check();const response=await api.getFriends(main.cid,{noAuthRetry:true,timeoutMs:20000,cache:'no-store'});check();const rows=matchDailyFriends(dailyFriends(response),credentials,{protectedIds:blocked,mainIds:l.mains.map(m=>m.cid),bindings:l.friendBindings});const present=new Set(rows.map(r=>r.playerId));for(const old of main.rows)if(!present.has(old.playerId))rows.push({...old,isLucky:null,interaction:'unknown',absent:true});result={...main,label:name(credentials.find(c=>Number(c.id)===main.cid)),playerName:credentials.find(c=>Number(c.id)===main.cid)?.playerName||'',username:credentials.find(c=>Number(c.id)===main.cid)?.auth_username||'',rows,status:'ready',capturedAt:now(),error:''};}
    catch(e){result={...main,status:'error',error:String(e.message).replace(/CID \d+/g,'所选账号'),rows:main.rows.map(r=>({...r,interaction:'unknown'}))};}
    await change(id,l=>{l.mains=l.mains.map(m=>m.cid===main.cid?result:m);l.updatedAt=now();l.message='已检查大号：'+main.label;});
    await sessions.release();check();
   }
  }catch(e){error=e;}
  finally{try{await sessions.release();}catch(e){error??=e;}if(!await sessions.status())await lock.releaseOperation(OWNER);
   await change(id,l=>{l.state=error?'review':'ready';l.message=error?String(error.message).replace(/CID \d+/g,'所选账号'):'检查完成；当天状态以 LPM 返回为准';l.updatedAt=now();for(const m of l.mains)if(m.status==='reading'){m.status='error';m.error='本次未完成读取';}});
  }
  if(error)throw error;return get(id);
 }
 async function credentials(){const c=await api.listCredentials({timeoutMs:20000});if(!Array.isArray(c))throw Error('账号列表读取失败');const raw=await storage.get(['pokefleet_profile_rows','pokefleet_trainer_rename_history_v1',DAILY_NAME_CACHE]);return dailyCredentials(c,{nameCache:raw[DAILY_NAME_CACHE],profiles:raw.pokefleet_profile_rows,history:raw.pokefleet_trainer_rename_history_v1,accounts:await getAccountNames()});}
 async function battlePending(winner,scope){
  await allow();
  const batch=scope==='batch'?await gifts.read():null;
  if(scope==='batch'&&(!batch?.interactionFirst||Number(batch.senderId)!==winner))
    throw Error('没有这位大号的上批开礼记录，可点「全部未互动好友」。');
  const [directory,blocked,response]=await Promise.all([credentials(),protectedIds(),
    api.getFriends(winner,{noAuthRetry:true,cache:'no-store',timeoutMs:20000})]);
  const main=directory.find(c=>Number(c.id)===winner);
  if(!main||batch&&main.auth_username!==batch.senderLogin)throw Error('大号账号已变化，请重新核对。');
  return {...pendingBattleAccounts(dailyFriends(response),directory,winner,blocked,batch),winner,winnerName:main.label||main.auth_username};
 }
 async function rematchAll(onlyId=null){const c=await credentials(),blocked=await protectedIds();await updateDaily(storage,ls=>{for(const l of ls){if(onlyId&&l.id!==onlyId)continue;if(['starting','running','verify'].includes(l.activeRun?.state)){if(onlyId)throw Error('名单正在运行，请结束后刷新对应关系');continue;}const mains=l.mains.map(m=>m.cid);for(const m of l.mains){const a=c.find(a=>Number(a.id)===m.cid);m.playerName=a?.playerName||m.playerName||'';m.username=a?.auth_username||m.username||'';m.rows=matchDailyFriends(m.rows,c,{protectedIds:blocked,mainIds:mains,bindings:l.friendBindings});}l.message='账号对应关系已刷新；互动与 Lucky 状态仍以原读取时间为准';}});}
 async function bindFriend({id,playerId,codename,cid}){return exclusive(async()=>{
   const directory=await credentials(),protectedSet=new Set((await protectedIds()).map(Number));
   await change(id,l=>{
     if(['starting','running','verify'].includes(l.activeRun?.state))throw Error('请等当前互动任务结束后再修改匹配');
     if(cid==null){
       if(l.friendBindings?.[playerId]?.codename!==codename)throw Error('人工对应记录已变化');
       delete l.friendBindings[playerId];
       for(const m of l.mains)m.rows=matchDailyFriends(m.rows,directory,{protectedIds:[...protectedSet],mainIds:l.mains.map(x=>x.cid),bindings:l.friendBindings});
       return;
     }
     if(!l.mains.some(m=>m.status==='ready'&&m.rows.some(r=>!r.absent&&r.playerId===playerId&&r.codename===codename&&r.match==='ambiguous')))throw Error('好友状态已变化，请刷新');
     const candidates=matchDailyIdentity(codename,directory),c=candidates.find(c=>Number(c.id)===Number(cid));
     if(candidates.length<2||!c||protectedSet.has(Number(cid))||l.mains.some(m=>m.cid===Number(cid)))throw Error('该号已不在可选候选中');
     l.friendBindings={...l.friendBindings,[playerId]:{codename,cid:Number(cid),username:c.auth_username}};
     for(const m of l.mains)m.rows=matchDailyFriends(m.rows,directory,{protectedIds:[...protectedSet],mainIds:l.mains.map(x=>x.cid),bindings:l.friendBindings});
   });return get(id);
 });}
 async function rematch({id}){return exclusive(async()=>{await get(id);await rematchAll(id);return get(id);});}
 // A row-level recovery must not start sessions for other main accounts.
 const updateGiftTargets=(id,targets)=>change(id,list=>{
  const byMain=new Map();
  for(const r of targets){
   if(!byMain.has(r.mainId))byMain.set(r.mainId,new Map());
   byMain.get(r.mainId).set(r.playerId,r);
  }
  for(const m of list.mains){
   const checked=byMain.get(m.cid);
   if(!checked)continue;
   for(const friend of m.rows){
    const current=checked.get(friend.playerId);
    if(current&&!friend.absent&&typeof current.interactedToday==='boolean'){
     friend.interaction=current.interactedToday?'done':'pending';
     friend.verifiedAt=current.verifiedAt;
    }
   }
  }
 });
 const gifts=createDailyGifts({api,updateGiftTargets,smallExclusions,storage,lock,protectedIds,sessionIO,allow,assertStart:()=>{if(stopping||clearing)throw Error('正在停止或清理记录，请稍候');},wake,interruptCapture,get,credentials,parse:dailyFriends,refreshList:scanList});
 const nameReader=createDailyNameReader({storage,api,lock,sessions:nameSessions,owner:OWNER,credentials,protectedIds,lists,rematchAll,interruptCapture,wake,check,now,exclusive});
 async function scan({id,mainNames,name:label}){return exclusive(async()=>{
  const c=await credentials();let l;
  if(id){l=await get(id);if(['starting','running'].includes(l.activeRun?.state))throw Error('本名单正在轮换，结束后会自动复核');}
  else{if(!Array.isArray(mainNames)||!mainNames.length)throw Error('请选择至少一个大号');const ids=resolvePowerAccountNames(mainNames,c.map(a=>({...a,credentialId:a.id,gameAccount:a.playerName}))).map(Number);l={id:crypto.randomUUID(),name:String(label||'每日互动').trim().slice(0,100),createdAt:now(),updatedAt:now(),state:'ready',mains:ids.map(cid=>({cid,label:name(c.find(a=>Number(a.id)===cid)),rows:[],status:'unknown'})),history:[]};await updateDaily(storage,ls=>{if(ls.length>=100)throw Error('最多保存 100 份每日互动名单');ls.unshift(l);});}
  return scanList(l.id,c);
 });}
 async function build(l,options,selected,c){
  if(l.mains.some(m=>m.status!=='ready'))throw Error('有大号读取失败或尚未检查，请重新读取后启动');
  const eligible=new Set(dailyPending(l)),ids=uniq(selected??[...eligible]);if(!ids.length||ids.some(id=>!eligible.has(id)))throw Error('所选账号状态已变化，请重新检查并选择未互动账号');
  if(ids.some(id=>!c.some(a=>Number(a.id)===id)))throw Error('部分小号不在当前账号列表');
  const blocked=new Set((await protectedIds()).map(Number));if(ids.some(id=>blocked.has(id)))throw Error('所选小号包含保留账号，请重新生成名单');
  const batchSize=Number(options.batchSize),minutes=Number(options.minutes);if(!Number.isInteger(batchSize)||batchSize<1||batchSize>100||!Number.isFinite(minutes)||minutes<0.1||minutes>1440)throw Error('并发请填 1–100，每批上限请填 0.1–1440 分钟');
  const preset=await readPreset(options.preset);if(preset.taskType!=='friend_manager')throw Error('请选择好友送礼／开礼物类型的预设');
  const cfg={poolIds:ids,strictPoolIds:true,accountOrder:'forward',batchSize,autoBatchSize:false,tether:options.tether===true,activateConcurrency:Math.min(batchSize,5),taskTypes:['friend_manager'],configSource:'bundle',bundleConfigs:{friend_manager:structuredClone(preset.config)},soakMs:Math.round(minutes*60000),earlyExit:true,loops:1,refill:{enabled:false},anchorIds:[],candy:{enabled:false},inventoryCapture:false};

  return {cfg,ids,preset:{name:preset.name,config:preset.config},leader:null};
 }
 async function preview({id,options,selectedIds}){return exclusive(async()=>{const l=await get(id);if(['starting','running'].includes(l.activeRun?.state))throw Error('已有本名单轮换在运行');const c=await credentials();await scanList(id,c);check();const current=await get(id),chosen=selectedIds==null?null:selectedIds.filter(cid=>dailyPending(current).includes(Number(cid))),built=await build(current,options,chosen,c);const token=crypto.randomUUID();drafts.clear();drafts.set(token,{id,options:structuredClone(options),...built,createdAt:now()});return {token,count:built.ids.length,accounts:built.ids.map(id=>({label:name(c.find(a=>Number(a.id)===id)),username:c.find(a=>Number(a.id)===id)?.auth_username})),preset:built.preset,leader:built.leader,tether:built.cfg.tether,batchSize:built.cfg.batchSize,minutes:options.minutes,list:current};});}
 async function start({token}){return exclusive(async()=>{
  const draft=drafts.get(token);if(!draft||now()-draft.createdAt>120000)throw Error('预览已过期，请重新预览');drafts.delete(token);const l=await get(draft.id);if(['starting','running'].includes(l.activeRun?.state))throw Error('本名单已有运行');
  const c=await credentials();await scanList(l.id,c);check();const fresh=await get(l.id),built=await build(fresh,draft.options,draft.ids,c);
  if(JSON.stringify(built.cfg)!==JSON.stringify(draft.cfg))throw Error('预设或名单已变化，请重新预览');
  const groupId=draft.options.groupId||'default';const current=await getFleet(groupId);if(current&&!terminal(current))throw Error('该工作组尚未结束并收队，请先停止或等待');
  const link={listId:l.id,token},activeRun={token,groupId,state:'starting',startedAt:now(),ids:built.ids};await change(l.id,l=>{l.activeRun=activeRun;l.message='正在启动未互动小号轮换';});
  try{const result=await startFleet({groupId,cfg:{...built.cfg,_daily:link}});if(result.queuedRestart)throw Error('工作组仍在清理，请完成后重新预览');await change(l.id,l=>{if(l.activeRun?.token===token){l.activeRun.runId=result.fleetId;if(l.activeRun.state==='starting')l.activeRun.state='running';l.message='小号并发轮换中；结束后重新核对大号互动';}});await wake(10000);return result;}
  catch(e){const f=await getFleet(groupId).catch(()=>null);await change(l.id,l=>{if(f?.daily?.token===token)l.activeRun={...activeRun,runId:f.id,state:'running'};else l.activeRun={...activeRun,state:'failed',error:e.message};l.message=e.message;});await wake(10000);throw e;}
 });}
 async function tick(){
  const epoch=stopEpoch;
  const current=()=>!stopping&&epoch===stopEpoch;
  if(!current())return;
  if(clearing){await wake(1000);return;}
  if(!working){
   const gift=await gifts.read();
   if(!current())return;
   if(gift?.state==='running'){await exclusive(()=>gifts.tick(),false,true);return;}
  }
  if(working){await wake(1000);return;}
  const namesRunning=await nameReader.running();
  if(!current())return;
  if(namesRunning){await nameReader.step(current);return;}
  try{await allow();const all=await lists();for(const list of all){if(!current())return;if(!['starting','running','verify'].includes(list.activeRun?.state))continue;
   const f=await getFleet(list.activeRun.groupId);if(!current())return;if(f?.daily?.token===list.activeRun.token){await syncDailyRun(storage,f);if(!terminal(f))continue;}else if(list.activeRun.state!=='verify'){await change(list.id,l=>{l.activeRun.state='review';l.message='原运行未找到，请手动重新检查互动，不推断完成';});continue;}
   const latest=await get(list.id);if(latest.activeRun.state!=='verify'||await lock.currentOperation())continue;
   if(!current())return;
   await exclusive(async()=>{try{const c=await credentials();await scanList(list.id,c);const verified=await get(list.id);await change(list.id,l=>{l.history=[{...l.activeRun,state:'verified',verifiedAt:now(),pending:dailyPending(verified).length,readErrors:l.mains.filter(m=>m.status!=='ready').map(m=>m.label)},...l.history].slice(0,30);l.activeRun.state='verified';l.message='轮换后互动状态已复核；未互动和待检查项继续保留';});}catch(e){await change(list.id,l=>{l.activeRun.state='review';l.message='自动复核未完成：'+e.message+'；请重新检查';});}});
  }}catch{}finally{if((await lists()).some(l=>['starting','running','verify'].includes(l.activeRun?.state)))await wake(10000);}}
 function stop({pause=false}={}){
  cancel=true;drafts.clear();
  if(!stopping){stopping={};stopEpoch++;}
  const flight=stopping;
  // A simultaneous emergency stop may also request that saved runs stay paused.
  if(pause&&!flight.pauseRuns)flight.pauseRuns=updateDaily(storage,ls=>{
   for(const l of ls)if(['starting','running','verify'].includes(l.activeRun?.state)){
    l.activeRun.state='review';l.message='已暂停自动复核，请手动重新检查互动';
   }
  }).catch(error=>{flight.pauseError=error;});
  if(!flight.promise)flight.promise=(async()=>{
   try{
    const results=await Promise.allSettled([nameReader.pause(),gifts.stop()]);
    const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
    if(working)return {stopping:true};
    if(await sessions.status()){
     await lock.acquireOperation({owner:OWNER,kind:'daily',label:'清理互动读取会话'});
     try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(OWNER);}
    }
    if(!await sessions.status()){await nameReader.cleanupFinished();await lock.releaseOperation(OWNER);}
    return {stopped:true};
   }finally{
    if(flight.pauseRuns)await flight.pauseRuns;
    stopping=null;
    if(flight.pauseError)throw flight.pauseError;
   }
  })();
  return flight.promise;
 }
 async function recover(){await gifts.recover();await nameReader.recover();await updateDaily(storage,ls=>{for(const l of ls)if(l.state==='reading'){l.state='review';l.message='上次读取被中断，请重新检查';for(const m of l.mains)if(m.status==='reading'){m.status='error';m.rows=m.rows.map(r=>({...r,interaction:'unknown'}));}}});await wake(1000);}
 async function clearFinished(){
  if(stopping||clearing)throw Error('正在清理记录，请稍候');
  if(working&&!gifts.inFlight())throw Error('正在读取或收尾，请稍候再清空记录');
  clearing=true;
  try{
   const gift=await gifts.read(),giftBusy=await gifts.busy(),names=await nameReader.read();
   const keep=new Set();if(giftBusy&&gift?.listId)keep.add(gift.listId);
   if(names?.listId&&['running','paused'].includes(names.state))keep.add(names.listId);
   if(!gifts.inFlight()&&await sessions.status())throw Error('临时读取会话尚未清理，请先停止读取并清理会话');
   let removed=0,retained=0;
   await updateDaily(storage,ls=>{for(let i=ls.length-1;i>=0;i--){const l=ls[i];if(keep.has(l.id)||l.state==='reading'||['starting','running','verify'].includes(l.activeRun?.state)){retained++;continue;}ls.splice(i,1);removed++;}});
   const giftsCleared=giftBusy?false:await gifts.clearRecord();drafts.clear();
   return {removed,retained,giftsCleared};
  }finally{clearing=false;}
 }
 return {battlePending,clearFinished,smallExclusions,setSmallExclusions,lists,get,scan,rematch,bindFriend,nameReader,gifts,accounts:async()=>{await allow();return {credentials:(await credentials()).map(({id,label,auth_username,playerName,nameSource,nameReadAt})=>({id,label,auth_username,playerName,nameSource,nameReadAt}))};},preview,start,tick,stop,recover,busy:async()=>!!stopping||clearing||working||await gifts.busy()||await nameReader.running()||!!await sessions.status(),inFlight:()=>!!stopping||working||gifts.inFlight(),remove:async({id})=>{if(stopping||clearing||working||await gifts.busy()||await nameReader.running())throw Error('正在读取，请停止或完成后删除名单');await updateDaily(storage,ls=>{const i=ls.findIndex(l=>l.id===id);if(i<0)return;if(['starting','running','verify'].includes(ls[i].activeRun?.state))throw Error('请先完成轮换和复核');ls.splice(i,1);});}};
}
