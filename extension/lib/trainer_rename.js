import {renameIdentity,RENAME_UNRESOLVED,duplicateRenameRows} from './rename_recovery.js';
import {ONLINE_STATUSES,TASK_TERMINAL_STATUSES} from './api.js';
import {selectRotationAccounts} from './account_selection.js';
import {createTrainingSessions} from './training_sessions.js';
import {randomRenamePrefix,randomRenameLength,randomFullRenameLength,interleaveRename,renameLetterKey,MANUAL_RENAME_CONFIRMATIONS,RENAME_GENERATOR_VERSION,RENAME_MAX_LENGTH,createRenameNames} from './rename_names.js';
export const RENAME_KEY='pokefleet_trainer_rename_v1',RENAME_DRAFT='pokefleet_trainer_rename_draft_v1',RENAME_ALARM='pokefleet_trainer_rename';
export const RENAME_HISTORY='pokefleet_trainer_rename_history_v1';
const OWNER='trainer-rename',SESSION_KEY='pokefleet_rename_session_v1';
const confirmed=entry=>['success','user-confirmed'].includes(entry?.source);
const protectedMessage=entry=>entry?.source==='user-confirmed'?'用户已确认手动改名完成，排除，不再次修改':'已有成功改名记录，跳过，不再次修改';
const terminal=new Set(['success','skipped','failed']);
const nameOf=p=>String(p?.name??p?.codename??'').trim();
export const accountSuffix=username=>String(username||'').match(/(\d+)$/)?.[1]||'';
export function renameOutcome(value){
 const code=String(value?.status??value?.code??'').toUpperCase();
 if(code==='SUCCESS')return 'success';
 // Narrow explicit codes only. Unknown upstream errors must not consume another name.
 if(['CODENAME_NOT_AVAILABLE','CODENAME_UNAVAILABLE','NAME_NOT_AVAILABLE','NAME_UNAVAILABLE','NAME_TAKEN','CODENAME_TAKEN'].includes(code))return 'unavailable';
 if(['INVALID_CODENAME','INVALID_NAME','CODENAME_INVALID','CODENAME_NOT_VALID'].includes(code))return 'invalid';
 if(['NO_REMAINING_CHANGES','CODENAME_CHANGE_LIMIT_REACHED','NAME_CHANGE_LIMIT_REACHED','CHANGE_NOT_ALLOWED','CODENAME_CHANGE_NOT_ALLOWED'].includes(code))return 'denied';
 return 'unknown';
}
export function buildRenameRows(credentials,{attempts=10,prefixes='',nameMode='numbered',nameLayout='interleaved',letterStyle='feature',featureSource=''}={},knownNames=[],generate=randomRenamePrefix){
 attempts=Number(attempts);if(!Number.isInteger(attempts)||attempts<1||attempts>20)throw Error('每个账号候选名字数请输入 1–20');
 if(!['numbered','random'].includes(nameMode))throw Error('取名模式无效，请重新选择');
 const fullyRandom=nameMode==='random';
 const supplied=String(fullyRandom?'':prefixes).split(/[\s,，]+/).filter(Boolean);
 if(supplied.some(p=>!/^[A-Za-z]{3,12}$/.test(p)))throw Error('自定义前缀请用 3–12 位英文字母，每行一个');
 if(new Set(supplied.map(p=>p.toLowerCase())).size!==supplied.length)throw Error('自定义前缀有重复，请换成不同前缀');
 const used=new Set(knownNames.map(renameLetterKey));let pos=0;
 if(!fullyRandom&&(!['interleaved','suffix'].includes(nameLayout)||!['feature','random'].includes(letterStyle)))throw Error('取名方式无效，请重新选择');
 return credentials.map(c=>{
  const username=String(c.auth_username||''),suffix=accountSuffix(username),row={cid:Number(c.id),username,label:String(c.label||''),suffix,ordinal:c.ordinal,candidates:[],attempt:0,status:'queued',message:''};
  if(!fullyRandom&&(!suffix||suffix.length>RENAME_MAX_LENGTH-3))return {...row,status:'skipped',message:!suffix?'登录账号没有末尾数字，未自动改名':'数字尾号太长，无法在 12 位内保留尾号和至少 3 位前缀'};
  const feature=!fullyRandom&&letterStyle==='feature'?(featureSource||String(c.label||'').replace(/[^a-z]/gi,'')||username.replace(/[^a-z]/gi,'')):'';
  let previousLength=null;
  for(let n=0;n<attempts;n++){
   let prefix;
   if(supplied.length){while(pos<supplied.length&&!prefix){const p=supplied[pos++];if(p.length+suffix.length<=RENAME_MAX_LENGTH&&!used.has(p.toLowerCase()))prefix=p;}if(!prefix)break;}
   else {for(let trial=0;trial<1000&&!prefix;trial++){const p=generate(fullyRandom?randomFullRenameLength(previousLength):randomRenameLength(suffix.length,previousLength),n+trial,feature);if(!used.has(p.toLowerCase()))prefix=p;}}
   if(!prefix)break;previousLength=prefix.length;used.add(prefix.toLowerCase());row.candidates.push(fullyRandom?prefix:nameLayout==='interleaved'?interleaveRename(prefix,suffix):prefix+suffix);
  }
  if(!row.candidates.length){row.status='skipped';row.message='没有足够的可用前缀（全名最多 12 位），请补充前缀后重新预览';}
  return row;
 });
}
export function createTrainerRename({api,storage,lock,isProtected=async()=>false,saveName=async()=>{},interruptCapture=async()=>{},wake=async()=>{},notify=()=>{},now=Date.now,sessionIO={},nameRegistry=createRenameNames(storage),historySerial=fn=>fn()}){
 let chain=Promise.resolve(),running=false,stopRequested=false;
 const serial=fn=>{const r=chain.then(fn);chain=r.catch(()=>{});return r;};
 const read=async key=>(await storage.get(key))[key]??null;
 const status=()=>read(RENAME_KEY);
 const save=async q=>{q.updatedAt=now();await storage.set({[RENAME_KEY]:q});notify({evt:'renameUpdated'});};
 const sessions=createTrainingSessions({api,storage,isProtected,sessionKey:SESSION_KEY,activityLabel:'改名',...sessionIO});
 const busy=async()=>{const q=await status();return running||!!q?.pending||!!await sessions.status()||['running','stopping','review'].includes(q?.state);};
 const acquire=()=>lock.acquireOperation({owner:OWNER,kind:'rename',label:'批量改名'});
 function event(q,row,message){row.message=message;q.message=`CID ${row.cid}：${message}`;q.events.unshift({at:now(),cid:row.cid,message});q.events=q.events.slice(0,200);}
 async function ready(cid){
  if(await isProtected(cid))throw Error('保留账号已跳过');
  await sessions.ensure(cid);
  const [state,tasks]=await Promise.all([api.sessionStatus({noAuthRetry:true,timeoutMs:15000}),api.listTasks({noAuthRetry:true,timeoutMs:15000})]);
  if(!Array.isArray(state?.sessions)||!Array.isArray(tasks))throw Error('会话或任务状态读取不完整');
  const s=state.sessions.find(s=>Number(s.credential_id)===Number(cid));
  if(!s||!ONLINE_STATUSES.has(String(s.status).toLowerCase()))throw Error('账号尚未确认在线');
  if(s.tethered_to||s.leader_credential_id||tasks.some(t=>Number(t.credential_id)===Number(cid)&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))throw Error('账号正在编队或执行任务，未改名');
 }
 async function renamedHistory(addition,credentials=[]){return historySerial(async()=>{
  const history=(await read(RENAME_HISTORY))||{};const previous=await status();
  // Only verified successes may create durable success evidence. Old skip rows
  // must never recreate a false protection entry after it has been removed.
  for(const row of previous?.rows||[])if(row.status==='success')history[String(row.cid)]={username:row.username,beforeName:row.beforeName||null,currentName:row.currentName||null,source:'success',at:row.renamedAt||previous.updatedAt||now()};
  for(const [cid,entry] of Object.entries(history))if(!confirmed(entry))delete history[cid];
  for(const row of [...(previous?.rows||[]),...credentials]){const match=MANUAL_RENAME_CONFIRMATIONS.find(m=>m.cid===Number(row.cid??row.id)&&m.username===(row.username??row.auth_username));if(match)history[String(match.cid)]={...match};}
  if(addition)history[String(addition.cid)]=addition.entry;
  await storage.set({[RENAME_HISTORY]:history});return history;
 });}
 async function repairSkipped(q,{retryFailed=false}={}){
  const history=await renamedHistory();
  let protectedChanged=false;
  for(const row of q.rows){const old=history[String(row.cid)];if(q.pending?.cid!==row.cid&&old?.source==='user-confirmed'&&old.username===row.username&&!(row.status==='skipped'&&row.renameEvidence==='user-confirmed')){
   row.status='skipped';row.previouslyRenamed=true;row.renameEvidence='user-confirmed';row.beforeName=old.beforeName;row.currentName=old.currentName;event(q,row,protectedMessage(old));protectedChanged=true;
  }}
  const migrate=q.renamePolicyVersion!==54;
  const migrateNames=retryFailed&&!q.options?.prefixes&&q.nameGeneratorVersion!==RENAME_GENERATOR_VERSION;
  const repaired=q.rows.filter(row=>q.pending?.cid!==row.cid&&!(confirmed(history[String(row.cid)])&&history[String(row.cid)]?.username===row.username)&&((row.status==='skipped'&&row.previouslyRenamed&&['name-different','name-rule'].includes(row.renameEvidence))||(row.status==='failed'&&(retryFailed||migrate))||(migrateNames&&row.status==='queued')));
  q.renamePolicyVersion=54;
  if(retryFailed)q.nameGeneratorVersion=RENAME_GENERATOR_VERSION;
  if(!repaired.length){if(migrate||protectedChanged)await save(q);return false;}
  const historyNames=await renamedHistory();const names=[...Object.values((await storage.get('pokefleet_profile_rows')).pokefleet_profile_rows||{}),...Object.values(historyNames).map(h=>h.currentName),...await nameRegistry.known()];
  const reserved=q.rows.flatMap(r=>[...(r.candidates||[]),r.currentName||'']);
  // Parallel lanes must check and reserve new prefixes in one shared transaction.
  const generated=await historySerial(async()=>{
   const known=await nameRegistry.known();
   const rows=buildRenameRows(repaired.filter(r=>r.status==='failed'||!r.candidates?.length||(migrateNames&&r.status==='queued')).map(r=>({id:r.cid,auth_username:r.username,label:r.label,ordinal:r.ordinal})),q.options,[...names,...reserved,...known]);
   await nameRegistry.reserve(rows.flatMap(r=>r.candidates));return new Map(rows.map(r=>[r.cid,r]));
  });
  for(const row of repaired){
   const fresh=generated.get(row.cid);if(fresh){row.candidates=fresh.candidates;row.attempt=0;}
   delete row.previouslyRenamed;delete row.renameEvidence;
   row.status=row.candidates[row.attempt]?'queued':'skipped';
   event(q,row,row.status==='queued'?'没有成功改名记录，已恢复待处理；继续后上线核对并改名':'已清除误判保护；候选前缀不足，请补充前缀后重新预览');
  }
  q.state=q.pending?'review':'paused';q.message=`已恢复 ${repaired.length} 个未成功账号；点击继续改名。已成功账号不会重复修改`;await save(q);return true;
 }
 async function complete(q,row,current){
  row.beforeName??=q.pending?.before??null;await saveName(row.cid,current);row.renamedAt=now();await renamedHistory({cid:row.cid,entry:{username:row.username,beforeName:row.beforeName,currentName:current,source:'success',at:row.renamedAt}});await nameRegistry.reserve([current]);row.currentName=current;row.status='success';q.pending=null;event(q,row,`改名成功：${current}`);await save(q);
 }
 async function settle(q){
  try{await sessions.release();}catch(e){q.state='review';q.message='改名会话清理待核对：'+e.message;await save(q);return false;}
  if(!q.pending){if(q.rows.every(row=>terminal.has(row.status))){q.state='done';q.message='本批次改名已结束';await save(q);}await lock.releaseOperation(OWNER);}return true;
 }
 async function preview({selection,options,credentials:loadedCredentials,protectedIds:loadedProtectedIds}){return serial(async()=>{
  if(await busy())throw Error('已有改名批次运行或待核对，请先处理当前批次');
  const credentials=loadedCredentials??await api.listCredentials({timeoutMs:20000}),protectedIds=loadedProtectedIds?[...loadedProtectedIds]:[];
  if(!loadedProtectedIds)for(const c of credentials)if(await isProtected(c.id))protectedIds.push(Number(c.id));
  const selected=selectRotationAccounts(selection,credentials,protectedIds);
  await renamedHistory(null,selected);
  const historyNames=await renamedHistory();const names=[...Object.values((await storage.get('pokefleet_profile_rows')).pokefleet_profile_rows||{}),...Object.values(historyNames).map(h=>h.currentName),...await nameRegistry.known()];
  const history=await renamedHistory();
  const unresolved=(await read(RENAME_UNRESOLVED))||{},byLogin=new Map(Object.values(history).filter(confirmed).map(h=>[renameIdentity(h.username),h])),seen=new Map(),duplicates=new Map();
  for(const c of selected){const identity=renameIdentity(c.auth_username);if(identity&&seen.has(identity))duplicates.set(Number(c.id),seen.get(identity));else if(identity)seen.set(identity,Number(c.id));}
  const protectedEntry=c=>byLogin.get(renameIdentity(c.auth_username))||null;
  const fresh=new Map(buildRenameRows(selected.filter(c=>!protectedEntry(c)&&!duplicates.has(Number(c.id))&&!unresolved[renameIdentity(c.auth_username)]&&!unresolved['cid:'+c.id]),options,names).map(r=>[r.cid,r]));
  const rows=selected.map(c=>{const duplicateOf=duplicates.get(Number(c.id)),held=unresolved[renameIdentity(c.auth_username)]||unresolved['cid:'+c.id];if(held||duplicateOf)return {cid:Number(c.id),username:c.auth_username,label:String(c.label||''),ordinal:c.ordinal,candidates:[],attempt:0,status:'skipped',duplicateOf,message:held?'历史批次结果未确认，已隔离，不能自动再次改名':'同一登录账号重复记录，已合并执行；保留记录 '+duplicateOf};const old=protectedEntry(c);if(!old)return fresh.get(Number(c.id));return {cid:Number(c.id),username:c.auth_username,label:String(c.label||''),ordinal:c.ordinal,suffix:accountSuffix(c.auth_username),candidates:[],attempt:0,status:'skipped',previouslyRenamed:true,renameEvidence:old.source,beforeName:old.beforeName,currentName:old.currentName,message:protectedMessage(old)};});
  const draft={renamePolicyVersion:54,nameGeneratorVersion:RENAME_GENERATOR_VERSION,id:crypto.randomUUID(),createdAt:now(),selection,options,rows};
  await storage.set({[RENAME_DRAFT]:draft});return draft;
 });}
 async function cancelPreview({draftId}){return serial(async()=>{
  if(!draftId||(await read(RENAME_DRAFT))?.id!==draftId)return false;
  await storage.remove(RENAME_DRAFT);return true;
 });}
 async function confirmDraft(draftId,buildBatch,check){
  if(await busy())throw Error('已有改名批次运行或待核对');
  const draft=await read(RENAME_DRAFT);
  if(!draft||draft.id!==draftId||draft.nameGeneratorVersion!==RENAME_GENERATOR_VERSION)throw Error('预览已失效，请重新预览');
  if(duplicateRenameRows(draft.rows).length)throw Error('批次包含重复登录账号，请重新生成预览去重');
  if(!draft.rows.some(r=>r.status==='queued'))throw Error('没有可改名账号');
  const latest=await api.listCredentials(),map=new Map(latest.map(c=>[Number(c.id),c]));
  if(draft.rows.some(r=>map.get(r.cid)?.auth_username!==r.username))throw Error('账号列表或登录名已变化，请重新预览');
  const q={...draft,state:'running',startedAt:now(),updatedAt:now(),pending:null,events:[],message:'改名批次已开始'};
  const batch=buildBatch?buildBatch(q):q;
  const names=draft.rows.filter(r=>r.status==='queued').flatMap(r=>r.candidates);
  const profiles=new Set(Object.values((await read('pokefleet_profile_rows'))||{}).map(renameLetterKey));
  if(names.some(n=>profiles.has(renameLetterKey(n))))throw Error('候选名字与最新账号资料冲突，请重新预览');
  await nameRegistry.commit(names,{[RENAME_KEY]:batch,[RENAME_DRAFT]:null,[SESSION_KEY]:null},async()=>{
   if((await read(RENAME_DRAFT))?.id!==draftId)throw Error('预览已失效，请重新预览');
   check?.();
   await interruptCapture();
   check?.();
  });
  return batch;
 }
 const startParallel=(draftId,buildBatch,check)=>serial(()=>confirmDraft(draftId,buildBatch,check));
 async function start({draftId}){return serial(async()=>{
  if(await busy())throw Error('已有改名批次运行或待核对');
  await acquire();let committed=false;
  try{
   stopRequested=false;
   const q=await confirmDraft(draftId,null,()=>{
    if(stopRequested)throw Error('已取消改名启动');
   });
   committed=true;
   notify({evt:'renameUpdated'});await wake(1);return q;
  }catch(e){if(!committed)await lock.releaseOperation(OWNER);throw e;}
 });}
 async function tick(){return serial(async()=>{
  const q=await status();if(!q||q.state!=='running')return;running=true;
  // A safety wake survives worker termination while a request is in flight.
  await wake(60000);
  try{
   await acquire();
   if(q.pending){q.state='review';q.message='上次改名结果待核对，不会再次提交';await save(q);return;}
   if(stopRequested){q.state='paused';q.message='已暂停改名，可继续剩余账号';await save(q);await settle(q);return;}
   const row=q.rows.find(r=>!terminal.has(r.status));
   if(!row){q.state='done';q.message='本批次改名已结束';await save(q);await settle(q);return;}
   const history=await renamedHistory(),old=Object.values(history).find(h=>confirmed(h)&&renameIdentity(h.username)===renameIdentity(row.username));
   if(confirmed(old)&&renameIdentity(old.username)===renameIdentity(row.username)){
    row.status='skipped';row.previouslyRenamed=true;row.renameEvidence=old.source;row.beforeName??=old.beforeName;row.currentName=old.currentName;event(q,row,protectedMessage(old));await save(q);await wake(1000);return;
   }
   const held=(await read(RENAME_UNRESOLVED))||{};if(held[renameIdentity(row.username)]||held['cid:'+row.cid]){row.status='skipped';event(q,row,'历史结果未确认，已隔离，不再次改名');await save(q);await wake(1000);return;}

   try{await ready(row.cid);}catch(e){
    if(e.code==='TRAINING_BUSY'){q.state='paused';q.message=e.message;await save(q);return;}
    if(await sessions.status()){q.state='review';q.message=e.message;await save(q);return;}
    row.status='skipped';event(q,row,e.message);await save(q);await wake(1000);return;
   }
   const player=await api.getPlayer(row.cid,{noAuthRetry:true,timeoutMs:15000});
   const before=nameOf(player);if(!before)throw Error('读不到当前游戏名字，未提交改名');row.currentName=before;
   if(!row.candidates.includes(before))row.beforeName??=before;
   if(row.candidates.includes(before)){await complete(q,row,before);await sessions.release();if(q.rows.every(row=>terminal.has(row.status)))await settle(q);await wake(1000);return;}
   if(stopRequested){q.state='paused';q.message='已暂停改名，可继续剩余账号';await save(q);await settle(q);return;}
   const candidate=row.candidates[row.attempt];
   if(!candidate){row.status='failed';event(q,row,'候选名字均不可用，已跳过');await save(q);await sessions.release();await wake(1000);return;}
   q.pending={cid:row.cid,candidate,before,at:now()};row.status='checking';event(q,row,`尝试 ${row.attempt+1}/${row.candidates.length}：${candidate}`);await save(q);
   let outcome,result;
   try{result=await api.claimCodename(row.cid,candidate);outcome=renameOutcome(result);}catch(e){result={code:e.code,httpStatus:e.status,message:e.message};outcome=renameOutcome(result);}
   row.lastResponse={at:now(),candidate,outcome,status:String(result?.status??'').slice(0,100),code:String(result?.code??'').slice(0,100),httpStatus:result?.httpStatus??null,message:String(result?.message??'').slice(0,600)};
   const detail=[row.lastResponse.status,row.lastResponse.code,row.lastResponse.httpStatus?'HTTP '+row.lastResponse.httpStatus:'',row.lastResponse.message].filter(Boolean).join(' · ')||'无明确返回码';
   if(outcome==='unavailable'||outcome==='invalid'||outcome==='denied'){
    if(outcome!=='denied')await nameRegistry.reject(candidate,{at:now(),kind:outcome,code:row.lastResponse.status||row.lastResponse.code});
    q.pending=null;row.attempt++;row.status=outcome==='denied'||row.attempt>=row.candidates.length?'failed':'queued';
    event(q,row,outcome==='denied'?'账号不能继续改名：'+detail:`名字 ${candidate} ${outcome==='invalid'?'被判定无效':'被拒绝使用'} · ${detail}${row.status==='queued'?'；换另一组结构的候选':'；候选已用完'}`);await save(q);
   }else{
    let current='';try{current=nameOf(await api.getPlayer(row.cid,{noAuthRetry:true,timeoutMs:15000}));}catch{}
    if(current===candidate)await complete(q,row,current);
    else {q.state='review';event(q,row,`改名结果待核对：${detail}；不会自动换名重发`);await save(q);return;}
   }
   if(terminal.has(row.status)){await sessions.release();if(q.rows.every(row=>terminal.has(row.status)))await settle(q);}
   await wake(1500);
  }catch(e){q.state='review';q.message=e.message;await save(q);}
  finally{running=false;}
 });}
 async function stop(){stopRequested=true;return serial(async()=>{
  const q=await status();if(!q)return null;
  if(q.pending){q.state='review';q.message='已暂停后续改名，当前请求仍需核对';await save(q);return q;}
  q.state=q.state==='done'?'done':'paused';q.message='已暂停改名，可继续剩余账号';await save(q);await settle(q);return q;
 });}
 async function reconcile({acknowledgeUnchanged=false}={}){return serial(async()=>{
  const q=await status();if(!q)return null;await acquire();
  if(q.pending){
   const p=q.pending,row=q.rows.find(r=>r.cid===p.cid);
   await sessions.ensure(p.cid);
   const current=nameOf(await api.getPlayer(p.cid,{noAuthRetry:true,timeoutMs:15000}));
   if(current===p.candidate)await complete(q,row,current);
   else if(acknowledgeUnchanged&&current===p.before&&now()-p.at>=60000){row.currentName=current;row.status='skipped';q.pending=null;event(q,row,'已手动确认未改名，跳过此号');await saveName(row.cid,current);await save(q);}
   else {row.message=`当前名字：${current||'未知'}；目标 ${p.candidate} 未核实，请核对或结束并归档`;q.message=`CID ${p.cid} 当前名字：${current||'未知'}；目标 ${p.candidate} 尚未核实，继续保留待核对`;await save(q);return q;}
  }
  q.state='paused';q.message='核对完成，可继续剩余账号';await save(q);await settle(q);return q;
 });}
 async function resume(){return serial(async()=>{
  const q=await status();if(!q)throw Error('没有可继续的批次');
  if(duplicateRenameRows(q.rows).length)throw Error('旧批次包含重复登录账号，请结束并归档后重新预览');
  if(q.pending||await sessions.status())throw Error('请先核对请求并清理改名会话');
  await repairSkipped(q,{retryFailed:true});if(!q.rows.some(r=>!terminal.has(r.status)))throw Error('没有可继续的账号；如需重试跳过项，请重新生成预览');
  const latest=await api.listCredentials(),identities=new Map(latest.map(c=>[Number(c.id),c.auth_username]));
  if(q.rows.some(r=>!terminal.has(r.status)&&identities.get(r.cid)!==r.username))throw Error('账号列表或登录名已变化，请重新预览');
  await acquire();await interruptCapture();stopRequested=false;q.state='running';q.message='继续剩余账号';await save(q);await wake(1);return q;
 });}
 async function recover(){return serial(async()=>{
  const q=await status();if(!q)return;
  const repaired=await repairSkipped(q);
  if(duplicateRenameRows(q.rows).length&&!q.pending&&!await sessions.status()){q.state='paused';q.message='旧批次存在重复登录账号，已暂停；请结束并归档后重新预览';await save(q);await lock.releaseOperation(OWNER);return;}
  if(q.pending||await sessions.status()){await acquire();q.state='review';q.message='恢复改名批次，请先核对上次结果';await save(q);}
  else if(repaired){await lock.releaseOperation(OWNER);}
  else if(q.state==='running'&&q.nameGeneratorVersion!==RENAME_GENERATOR_VERSION&&!q.options?.prefixes){q.state='paused';q.message='取名规则已更新，点击继续将为未成功账号生成短候选；成功记录保留';await save(q);await lock.releaseOperation(OWNER);}
  else if(q.state==='running'){await acquire();await wake(1000);}
 });}
 async function releaseIdle(){return serial(async()=>{
  const q=await status();if(running||q?.pending||await sessions.status())return false;
  if(q?.rows?.length&&q.rows.every(row=>terminal.has(row.status))){q.state='done';q.message='本批次改名已结束';await save(q);}
  if(['running','stopping','review'].includes(q?.state))return false;
  await lock.releaseOperation(OWNER);return true;
 });}
 return {preview,cancelPreview,start,startParallel,tick,stop,reconcile,resume,recover,status,busy,releaseIdle,cleanupForArchive:args=>serial(()=>sessions.release({acknowledge:args?.acknowledgeOffline===true})),inFlight:()=>running};
}
