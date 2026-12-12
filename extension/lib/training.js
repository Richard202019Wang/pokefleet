import {SHEET_LIMITS} from './training_limits.js';
import {readPokemonPages,stockIsVerified} from './inventory_pages.js';
import {formPlan,formRule,currentForm} from './training_form.js';
import {autoEvolveOptions,autoEvolutionCandidates,autoEvolveProtected,buddyPokemonId} from './auto_evolve.js';
import {smartCandyOptions,planSmartCandy} from './smart_candy.js';
import {candyAmount,normalizeCandyConfig,validateCandyConfig} from './fleet_candy.js';
import {normalizeTrainingGoals,allocateGoalSlots,assignGoalCandidates,describeGoalSlot,goalDescription,evolutionRequirement,requestedGoalLevel,maxTypeMatches} from './training_goals.js';
import {isMaxTrainingPokemon,trainingSelection,rankedTrainingCandidates,trainingGoalReached} from './training_selection.js';
import {resolveEvolvedPokemon,evolutionResponseId} from './training_identity.js';
import {assertPokemonInstance, ONLINE_STATUSES, TASK_TERMINAL_STATUSES} from './api.js';
import {normalizeInventorySnapshot,normalizePokemon,completeInventoryItemCounts} from './inventory_normalize.js';
import {createTrainingSessions,TRAINING_OWNER} from './training_sessions.js';
import {TRAINING_RISK_KEY} from './training_stop.js';
import {nextRetry,retryLimit,unknownKey,sameDebit,issueFor} from './training_retry.js';
import {withCandyAccount} from './candy_guard.js';
import {speciesLabel,moveLabel,evolutionGoalReached,trainingFormMatches,trainingOptions,planPokemon,candyResources,candyConversion,selectPower,tmStep,evolutionBlock,evolutionCost,canSpend,addCost,subtractCost} from './training_plan.js';

import {evolutionOnly,evolutionReceipt,indistinguishableEvolution,pairResult} from './training_evolution_pair.js';

export const TRAINING_KEY='pokefleet_training_v1';
export const TRAINING_ALARM='pokefleet_training';
const PREVIEW_KEY='pokefleet_training_preview_v1', CATALOG_KEY='pokefleet_training_catalog_v1',STOP_KEY='pokefleet_training_stop_v1';
const ACTIVE=new Set(['queued','running','waiting']);
const emptyCost=()=>({dust:0,candy:0,xl:0,items:{}});
const fingerprint=r=>JSON.stringify([r.instanceId,r.speciesId,r.form||0,r.cp,r.level,r.moveFast,r.moveCharged1,r.moveCharged2]);
const unwrap=x=>x?.data??x;
const clone=x=>structuredClone(x);
export function trainingResources(inventory,player,row) {
  const inv=unwrap(inventory),p=unwrap(player); const candies=inv?.candy??inv?.candies;
  const family=Array.isArray(candies)?candies.find(c=>Number(c.family_id??c.familyId)===Number(row.familyId)):null;
  const number=x=>x!==null&&x!==undefined&&Number.isFinite(Number(x))?Number(x):null;
  const items={};for(const item of inv?.items??[])items[Number(item.item_id??item.id)]=Number(item.count??0);
  return {dust:number(inv?.stardust??p?.stardust),candy:number(family?.candy),xl:number(family?.xl_candy??family?.candy_xl),
    playerLevel:number(inv?.player_level??p?.level??p?.player_level),items};
}
export function createTraining({api,storage,lock,getPokemon,saveSnapshot=async()=>{},loadCatalog,loadMaxReference,
  coordinated=false,getSharedCatalog,claimAccount=async()=>false,withSmartBudget=async(job,plan,commit)=>commit(plan(Object.fromEntries([['regular',1301],['xl',1302]].map(([type,id])=>[type,job.rows.filter(r=>r.smartAction?.itemId===id).reduce((n,r)=>n+r.smartAction.count,0)])))),
  isProtected=async()=>false,interruptCapture=()=>{},emit=()=>{},wake=async()=>{},heartbeat=()=>{},delay=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now()}) {
  let preemptedJob=null,hardCancelled=false;
  let active=false,previewing=false,stopRequested=false,catalogPromise=null,control=Promise.resolve();
  const inventoryIds=new Map(),seeded=new Map(),partners=new WeakMap();
  let recentInventory=null,needsPlayer=true;
  const cacheValid=(cid)=>recentInventory?.cid===String(cid)&&now()-recentInventory.at<30000;
  async function flushCandy(){
    const cached=recentInventory;
    if(!cached?.dirty)return;
    const d=cached.data;
    const snapshot=normalizeInventorySnapshot({credential:{id:cached.cid},inventory:d.inventory,pokemon:d.rawRows,player:d.player,capturedAt:now()},d.snapshot.pokemon);
    await saveSnapshot(snapshot,[],{itemsOnly:true,baseAt:d.snapshot.capturedAt});
    d.snapshot=snapshot;cached.dirty=false;
  }
  const sessions=createTrainingSessions({api,storage,isProtected,delay,now,pollAttempts:4,pollInterval:1000});
  const serial=fn=>{const p=control.then(fn,fn);control=p.catch(()=>{});return p;};
  const read=async key=>(await storage.get(key))[key];
  async function save(job){if(stopRequested&&active){job.stopRequested=true;job.recovery=null;}if(preemptedJob?.id===job.id&&!job.preempted){job.preempted={by:preemptedJob.by,at:preemptedJob.at};log(job,'被预约「'+preemptedJob.by+'」抢断：未完成部分保留记录，不自动续跑');}job.updatedAt=now();if(['done','closed'].includes(job.state))job.finishedAt??=job.updatedAt;await storage.set({[TRAINING_KEY]:job});emit({evt:'trainingProgress',job:publicJob(job)});if(ACTIVE.has(job.state))await wake(job.recovery?Math.max(500,job.recovery.nextAt-now()):30000);}
  function publicJob(job){if(!job)return null;const {catalog,maxReference,...rest}=job;
    const stopping=!!(stopRequested||job.stopRequested)&&active;
    return {...rest,pausePending:stopping,...(stopping?{stopRequested:true,message:job.pending?'暂停已收到：不再提交新步骤；正在等待已提交请求返回并核对结果，请勿重复点击。':'暂停已收到：不再开始新步骤；正在等待当前读取／上下线请求结束并清理培养会话。'}:{})};}
  const readIssue=message=>Object.assign(Error(message),{code:'TRAINING_READ_STATE'});
  const recoverable=e=>!!e?.transport||e?.name==='TimeoutError'||Number(e?.status)===429||Number(e?.status)>=500||['TRAINING_READ_STATE','TRAINING_SESSION_PENDING','TRAINING_OFFLINE','TRAINING_BUSY'].includes(e?.code);
  const currentCid=job=>String(job.pending?.before?.credentialId??job.rows[job.index]?.credentialId??job.selection?.accountIds[job.accountIndex]??'');
  const unknownByCid=new Map();
  async function assertSubmissionAllowed(cid,before,action){
    cid=String(cid);
    let entries=unknownByCid.get(cid);
    if(!entries){const stopped=(await read(TRAINING_RISK_KEY))?.[cid]?.intents||[];entries=[...stopped,...(await read(unknownKey(cid))||[])];unknownByCid.clear();unknownByCid.set(cid,entries);}
    if(entries.some(entry=>sameDebit(entry,before,action)))throw Object.assign(Error('这个目标有上次结果未知的相同消耗，本次跳过，未重新提交'),{code:'TRAINING_UNCERTAIN_PREVIOUS'});
  }
  async function parkAccount(job,error,phase,cid=currentCid(job)){
    if(stopRequested||job.stopRequested)return false;
    if([401,403].includes(Number(error.status))&&error.authScope!=='credential'&&
       (Number(error.status)===401||!error.credentialId)){
      job.state=job.pending?'review':'paused';job.recovery=null;
      log(job,'LPM 登录或权限被拒绝，请恢复空间登录后继续：'+error.message);await save(job);return true;
    }
    if(!cid)return false;
    if(!coordinated&&job.pending){
      job.state='review';job.recovery=null;log(job,'本号结果未知，保留请求供只读核对：'+error.message);await save(job);return true;
    }
    const issue=issueFor(job,cid,phase,error,now());
    if(!job.selection&&!job.rows.some(row=>String(row.credentialId)===cid))return false;
    job.accountIssues??=[];
    if(issue.intent){
      const entries=await read(unknownKey(cid))||[];
      for(const intent of [issue.intent,issue.intent.companion].filter(p=>p&&!p.rejected&&p.phase!=='not-sent')){
        if(!entries.some(i=>i.id===intent.id))entries.push({id:intent.id,action:intent.action,before:intent.before,jobId:job.id,at:intent.at});
      }
      await storage.set({[unknownKey(cid)]:entries});unknownByCid.set(cid,entries);
    }
    job.accountIssues.push(issue);
    const first=job.index;
    while(job.index<job.rows.length&&String(job.rows[job.index].credentialId)===cid){
      const row=job.rows[job.index++];
      row.state=issue.outcome==='unknown'&&(row.key===issue.intent?.key||row.key===issue.intent?.companion?.key&&!issue.intent.companion.rejected)?'unknown':row.confirmedActions?'partial':job.index===first+1?'failed':'skipped';
      row.reason=issue.reason;row.message=issue.reason;row.finishedAt=now();row.phase=issue.outcome==='unknown'?'结果未知':'本号结束';
      seeded.delete(row.key);inventoryIds.delete(row.key);
    }
    if(job.selection&&String(job.selection.accountIds[job.accountIndex])===cid)job.accountIndex++;
    job.accountResults??=[];job.accountResults.push({credentialId:cid,completed:job.completed?.[cid]||0,outcome:issue.outcome,reason:issue.reason});
    job.pending=null;job.recovery=null;job.retryCounter=null;job.state='queued';
    log(job,`CID ${cid} · ${issue.reason} · ${issue.outcome==='unknown'?'结果未知，已保留原请求，不再重发':'本号结束'}，其余账号继续`,null,'warning');
    await save(job);return true;
  }
  async function retryLater(job,error,phase='read'){
    if(!job.options?.unattended&&!error.trainingNotSent||stopRequested||job.stopRequested||await read(STOP_KEY)===job.id)return false;
    if(phase!=='verify'&&!recoverable(error))return false;
    const cid=String(error.cleanupCid||currentCid(job)),previous=job.retryCounter;
    const attempt=previous?.cid===cid&&previous.phase===phase?previous.attempt:job.recovery?.phase===phase?job.recovery.attempt||0:0;
    const serviceWait=Number(error.status)===429&&error.retryAfterMs>10000;
    const nextAt=serviceWait&&attempt<retryLimit?now()+error.retryAfterMs:nextRetry(error,attempt,now(),cid);
    if(nextAt==null)return false;
    const owned=coordinated&&phase==='read'?await sessions.status():null;
    const opening=owned?.phase==='activating'&&String(owned.cid)===cid;
    job.retryCounter={cid,phase,attempt:attempt+1};
    job.recovery={...job.retryCounter,nextAt,status:Number(error.status)||null,reason:error?.message||String(error),releaseSlot:serviceWait&&!opening&&!job.pending&&phase!=='cleanup'};
    // Before selection, the CID owns no debit or candidate. Let this lane process
    // other accounts and return when the failed CID is due. A shared rate window
    // remains visible as a wait instead of consuming an entire list of failures.
    // A dispatched login may appear in the next session snapshot. Its owner must
    // observe it instead of dropping the CID and immediately trying to log it out.
    if(coordinated&&!opening&&(Number(error.status)!==429||error.rateLimitScope==='credential')&&phase==='read'&&job.selection&&
      job.index>=job.rows.length&&String(job.selection.accountIds[job.accountIndex])===cid&&
      !job.smartAccounts?.[cid]&&!job.attempted?.[cid]?.length&&!job.rows.some(r=>String(r.credentialId)===cid)){
      job.readDeferrals??=[];job.readDeferrals.push({...job.recovery,cid});
      job.selection.accountIds.splice(job.accountIndex,1);
      job.recovery=null;job.retryCounter=null;job.state='queued';
      log(job,`CID ${cid} · ${error.message} · 已让出位置；${Math.ceil((nextAt-now())/1000)} 秒后可重读 ${attempt+1}/${retryLimit}`);
      await save(job);return true;
    }
    job.state='waiting';delete job.finishedAt;
    log(job,`CID ${cid} · ${job.recovery.reason} · ${phase==='verify'?'只读核对（不重发消耗）':phase==='cleanup'?'收队':'重新读取'} ${attempt+1}/${retryLimit}，${Math.ceil((nextAt-now())/1000)} 秒后`);
    await save(job);return true;
  }
  function log(job,text,row=null,kind='info'){
    job.logSequence=(job.logSequence??job.log?.length??0)+1;
    const entry={at:now(),sequence:job.logSequence,text:row?`CID ${row.credentialId} · ${row.name||row.key}：${text}`:text,kind,rowKey:row?.key};
    (job.log??=[]).push(entry);if(job.log.length>300)job.log.shift();job.message=entry.text;
    if(row){(row.events??=[]).push({...entry,text});if(row.events.length>100)row.events.shift();}
  }
  const stepName=action=>action.kind==='form'?'改变形态':action.kind==='evolve'?'进化':action.kind==='power'?'强化':action.kind==='candy'?'补充糖果':({fast:'Fast 技能',charged:'Charge 1 技能',second:'Charge 2 技能'}[action.slot]||'技能');
  function recordConfirmed(job,row,action,before,current){
    job.recovery=null;job.retryCounter=null;
    if(row.smartAction&&action.kind==='candy')row.smartDone=true;
    if(action.kind==='power'&&row.powerRemainingCost){for(const key of ['dust','candy','xl'])row.powerRemainingCost[key]=Math.max(0,row.powerRemainingCost[key]-(action.cost[key]||0));}
    row.confirmedActions=(row.confirmedActions||0)+1;row.confirmedSpent=addCost(row.confirmedSpent||emptyCost(),action.cost);row.phase=stepName(action)+'已完成';
    let text;
    if(action.kind==='form'){
      row.formConfirmed=action.target;row.formPartnerId=action.partnerId;
      text='已变为'+formRule(action.target,current.speciesId).label+(action.partnerId?' · 伙伴 '+action.partnerId:'');
    }else if(action.kind==='evolve'){row.evolved++;text=`进化完成：${speciesLabel(job.catalog,before.speciesId,before.form)} → ${speciesLabel(job.catalog,current.speciesId,current.form)}`;}
    else if(action.kind==='power')text=`强化完成：Lv.${before.level} → ${current.level} · CP ${before.cp} → ${current.cp}`;
    else if(action.kind==='candy')text=`已补充${action.resource==='xl'?' XL ':''}糖果 ${action.count} 个`;
    else {const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];text=`${stepName(action)}：${moveLabel(job.catalog,before[field])} → ${moveLabel(job.catalog,current[field])}`;}
    log(job,text,row,'confirmed');
  }
  async function catalog(){if(getSharedCatalog)return getSharedCatalog();return catalogPromise??=(async()=>{const base=await loadCatalog(),saved=await read(CATALOG_KEY);return saved?.pokemon&&saved?.moves?{...base,...saved}:base;})();}
  // Batch retries are scheduled once by the worker; nested sleeps used to
  // multiply 429 timeouts and keep a lane occupied.
  const readRetry=fn=>fn();
  const readBox=cid=>readPokemonPages(pagePath=>api.syncPokemon(Number(cid),{pagePath,wireEnvelope:true,noAuthRetry:true,timeoutMs:20000}),cid);
  async function handleCleanupBlock(job,error,cid){
    if(stopRequested||job.stopRequested)return;
    cid=String(cid);error.cleanupCid=cid;
    if(await retryLater(job,error,'cleanup'))return;
    job.accountIssues??=[];
    if(!job.accountIssues.some(i=>i.cid===cid&&i.outcome==='session'&&!i.resolvedAt)){
      job.accountIssues.push({...issueFor(job,cid,'cleanup',error,now()),outcome:'session',intent:undefined,retryable:false});
    }
    job.state='paused';job.recovery=null;
    log(job,`CID ${cid} 下线未确认：${error.message}。该号保留原会话，其他可用名额继续，可单独重试收队`);await save(job);
  }
  let lastOnline=null;
  async function ensureOnline(cid){
    const previous=await sessions.status();
    if(previous&&String(previous.cid)!==String(cid)){
      try{await sessions.release();}catch(error){error.cleanupCid=String(previous.cid);throw error;}
    }
    await sessions.ensure(cid);
    lastOnline={cid:String(cid),at:now()};
  }
  async function onlineIdle(cid){
    const checked=lastOnline?.cid===String(cid)&&now()-lastOnline.at<1000;
    lastOnline=null;
    if(!checked){
    const sessions=await readRetry(()=>api.sessionStatus({noAuthRetry:true,timeoutMs:15000}));
    if(!Array.isArray(sessions?.sessions))throw readIssue('账号会话读取不完整');
    if(!sessions.sessions.some(s=>String(s.credential_id)===cid&&ONLINE_STATUSES.has(String(s.status).toLowerCase())))throw Object.assign(Error(`CID ${cid} 当前未在线，等待账号恢复`),{code:'TRAINING_OFFLINE'});
    }
    const tasks=await readRetry(()=>api.listTasks({noAuthRetry:true,timeoutMs:15000}));
    if(!Array.isArray(tasks))throw readIssue('任务状态读取不完整，不能确认该账号是否空闲');
    if(tasks.some(t=>String(t.credential_id)===cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))) {
      const e=Error(`CID ${cid} 还有 LPM 任务正在运行，等待任务结束`);e.code='TRAINING_BUSY';throw e;
    }
  }
  async function fresh(cid,keys,reuse=false){
    if(await isProtected(cid))throw Error('此账号已设为保留，不执行培养');
    if(reuse&&cacheValid(cid))return recentInventory.data;
    await flushCandy();
    recentInventory=null;
    await onlineIdle(cid);
    const stockReadStartedAt=now();
    const [inventory,pokemon]=await Promise.all([readRetry(()=>api.syncInventory(Number(cid),{noAuthRetry:true,timeoutMs:20000})),readRetry(()=>readBox(cid))]);
    const inv=unwrap(inventory),raw=unwrap(pokemon),rawRows=Array.isArray(raw)?raw:raw?.pokemon??raw?.pokemons??raw?.pokemon_box;
    if(!inv||!Array.isArray(inv.items)||!Array.isArray(rawRows))throw readIssue('库存读取不完整，保留原背包并等待重读');
    const player=inv.player_level!=null||!needsPlayer?{level:inv.player_level,stardust:inv.stardust}:
      await readRetry(()=>api.getPlayer(Number(cid),{noAuthRetry:true,timeoutMs:15000}));
    let counts;
    try{counts=completeInventoryItemCounts(inventory);}catch(e){throw readIssue(e.message);}
    const snapshot=normalizeInventorySnapshot({credential:{id:cid},inventory,pokemon,player,capturedAt:now()},null,counts);
    snapshot.stockVerified=stockIsVerified(snapshot,pokemon,player);
    snapshot.account.stockReadStartedAt=stockReadStartedAt;
    // IDs already rounded by JSON parsing cannot be repaired by String(...).
    if(Array.isArray(rawRows)&&rawRows.some(r=>[r.id,r.pokemon_id,r.pokemon_uid].some(id=>typeof id==='number'&&!Number.isSafeInteger(id))))throw Error('LPM 返回的精灵 ID 不是精确字符串，已停止培养');
    await saveSnapshot(snapshot,keys);
    const data={snapshot,inventory,player,rawRows};recentInventory={cid:String(cid),at:now(),data};return data;
  }
  const getRow=(data,key)=>{const r=data.snapshot.pokemon.find(r=>r.key===key);if(!r){const e=Error('此精灵已不在最新库存中');e.code='TRAINING_MISSING';throw e;}assertPokemonInstance(r.instanceId);return r;};
  async function preview({keys,selection,options:input,goals}){
    if(goals)return previewGoals({selection,options:input,goals});
    if(selection)return previewRules({selection,options:input});
    if(!Array.isArray(keys)||!keys.length||keys.length>100)throw Error('每次请选择 1–100 只精灵');
    keys=[...new Set(keys)];const options=trainingOptions(input);
    if((await read(TRAINING_KEY))?.pending||ACTIVE.has((await read(TRAINING_KEY))?.state))throw Error('已有培养队列，请先完成或停止后再建立新计划');
    if(active||previewing)throw Error('正在处理培养，请稍后');
    const owner=TRAINING_OWNER;
    await lock.acquireOperation({owner,kind:'training',label:'培养预览'});previewing=true;interruptCapture();heartbeat(true);
    try{
      await sessions.release();
      const cat=await catalog(),rows=[],cache=new Map(),budgets=new Map();
      const storedRows=await Promise.all(keys.map(getPokemon));
      const accountOrder=[...new Set(storedRows.filter(Boolean).map(r=>String(r.credentialId)))];
      keys.sort((a,b)=>accountOrder.indexOf(String(storedRows.find(r=>r?.key===a)?.credentialId))-accountOrder.indexOf(String(storedRows.find(r=>r?.key===b)?.credentialId)));
      for(const key of keys){
        const stored=await getPokemon(key);if(!stored){rows.push({key,error:'仓库中已找不到此精灵'});continue;}
        const cid=String(stored.credentialId);
        try{
          if(!cache.has(cid)){if(options.execution==='rotation')await ensureOnline(cid);cache.set(cid,await withCandyAccount(cid,()=>fresh(cid,keys)));}
          const data=cache.get(cid),row=getRow(data,key);let resources=trainingResources(data.inventory,data.player,row);
          // Earlier selections reserve the same account's dust/items and family candy.
          const prior=budgets.get(cid)??{dust:0,items:{},families:{}};
          resources=subtractCost(resources,{dust:prior.dust,candy:prior.families[row.familyId]?.candy||0,xl:prior.families[row.familyId]?.xl||0,items:prior.items});
          const table=options.power==='keep'?[]:(await readRetry(()=>api.powerUpPreview(Number(cid),row.instanceId,row.cp)))?.cost_table;
          const planned=planPokemon(cat,row,resources,options,table);planned.fingerprint=fingerprint(row);planned.familyId=row.familyId;planned.label=stored.account?.label||cid;
          const reservation=addCost(planned.cost,{...emptyCost(),items:planned.tmReservations});
          reservation.candy-=planned.conversions?.candy||0;reservation.xl-=planned.conversions?.xl||0;
          prior.dust+=reservation.dust;prior.items=addCost({items:prior.items},reservation).items;
          prior.families[row.familyId]=addCost(prior.families[row.familyId]??emptyCost(),{...reservation,dust:0,items:{}});budgets.set(cid,prior);
          rows.push(planned);
        }catch(e){const session=await sessions.status();if(e.code==='TRAINING_SESSION_REVIEW'||session&&session.phase!=='online')throw e;rows.push({key,credentialId:cid,name:stored.name,error:e.message});}
      }
      const result={token:crypto.randomUUID(),createdAt:now(),options,rows,metadataVersion:cat.version};
      await storage.set({[PREVIEW_KEY]:result});return result;
    }finally{try{await sessions.release();}finally{previewing=false;heartbeat(false);if(!await sessions.status())await lock.releaseOperation(owner);}}
  }
  async function start({token}){return serial(async()=>{recentInventory=null;
    if(previewing||active||await sessions.status())throw Error('请先完成预览或清理培养会话');
    const previous=await read(TRAINING_KEY);if(ACTIVE.has(previous?.state)||previous?.pending)throw Error('已有运行中或待核对的培养请求，请先处理');
    const preview=await read(PREVIEW_KEY);
    if(!preview||preview.token!==token||preview.consumed||now()-preview.createdAt>300000)throw Error('培养预览已失效，请重新读取并预览');
    if(preview.selection){await storage.set({[PREVIEW_KEY]:{...preview,consumed:true}});return ruleJob(preview.selection,preview.options,preview.goals);}
    if(!preview.rows.some(r=>!r.error))throw Error('没有可执行的培养项目');
    const cat=await catalog();if(cat.version!==preview.metadataVersion)throw Error('技能资料已更新，请重新预览');
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options:preview.options,catalog:cat,metadataVersion:cat.version,
      index:0,log:[],pending:null,rows:preview.rows.map(r=>({...r,state:r.error?'skipped':'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false}))};
    await storage.set({[PREVIEW_KEY]:{...preview,consumed:true},[STOP_KEY]:null});stopRequested=false;log(job,'培养计划已加入队列');await save(job);await wake(500);return publicJob(job);
  });}
  async function queue({keys,selection,options:input,goals,smart}){return serial(async()=>{recentInventory=null;
    if(selection){if(active||previewing||await sessions.status())throw Error('正在处理培养，请稍后');const previous=await read(TRAINING_KEY);if(ACTIVE.has(previous?.state)||previous?.pending)throw Error('已有运行中或待核对的培养请求，请先处理');return ruleJob(selection,input,goals,smart);}
    if(!Array.isArray(keys)||!keys.length||keys.length>100)throw Error('每次请选择 1–100 只精灵');
    if(active||previewing||await sessions.status())throw Error('正在处理培养或清理会话，请稍后');
    const previous=await read(TRAINING_KEY);if(ACTIVE.has(previous?.state)||previous?.pending)throw Error('已有运行中或待核对的培养请求，请先处理');
    const options=trainingOptions(input),cat=await catalog(),rows=[];
    for(const key of [...new Set(keys)]){const row=await getPokemon(key);if(!row)throw Error('仓库中已找不到所选精灵，请重新选择');assertPokemonInstance(row.instanceId);
      rows.push({key,credentialId:String(row.credentialId),instanceId:row.instanceId,name:row.name,original:row,deferred:true,sequential:true,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false});}
    const order=[...new Set(rows.map(r=>r.credentialId))];rows.sort((a,b)=>order.indexOf(a.credentialId)-order.indexOf(b.credentialId));
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options,catalog:cat,metadataVersion:cat.version,index:0,log:[],pending:null,rows};
    await storage.set({[STOP_KEY]:null});stopRequested=false;log(job,'已开始培养队列；每个账号上线后核对资源并立即培养');await save(job);await wake(500);return publicJob(job);
  });}
  const hasGoal=o=>!!o.changeForm||o.evolve!=='keep'||o.power!=='keep'||o.fastTargets.length||o.chargedTargets.length||o.secondTargets.length;
  async function ruleJob(input,optionsInput,goalInputs,smart){
    const selection=trainingSelection(input),options=trainingOptions(input.autoEvolve?autoEvolveOptions(optionsInput):optionsInput),cat=await catalog();
    if(selection.autoEvolve){selection.policy='iv';selection.perAccount=1;smart=null;goalInputs=null;}
    if(!smart&&!goalInputs&&!hasGoal(options))throw Error('请设置进化、强化或目标技能');
    if(!cat.pokemon?.[selection.speciesId])throw Error('精灵种类不在当前资料中');
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options,catalog:cat,metadataVersion:cat.version,selection,accountIndex:0,completed:{},attempted:{},accountResults:[],index:0,rows:[],log:[],pending:null};
    if(smart){job.smart=normalizeCandyConfig({...smart,...smart.smart?.batch?Object.fromEntries(['regular','xl'].map(t=>[t,{...smart[t],budget:smart[t]?.budget??1000000}])):{},strategy:'smart',enabled:true,preview:false});if(smart.smart?.batch)for(const t of ['regular','xl'])if(smart[t]?.budget==null)job.smart[t].budget=Number.MAX_SAFE_INTEGER;validateCandyConfig(job.smart);job.smart.smart=smartCandyOptions(smart.smart);if(smart.smart?.batch?.goals?.length)normalizeTrainingGoals(smart.smart.batch.goals,selection,options,cat,SHEET_LIMITS.goals);job.maxReference=smart.smart?.batch?null:await loadMaxReference();job.smartAccounts={};job.goalReports=[];}
    if(goalInputs){job.goals=normalizeTrainingGoals(goalInputs,selection,options,cat,SHEET_LIMITS.goals);job.goalReports=[];}
    await storage.set({[STOP_KEY]:null});stopRequested=false;log(job,'按最新背包动态选择：跳过已达标或不适用精灵，自动补选下一只');await save(job);await wake(500);return publicJob(job);
  }
  async function ensureCandidateSession(job,cid){
    if(job.options.execution!=='rotation')return;
    if(cacheValid(cid))return;
    await ensureOnline(cid);
  }
  async function nextCandidate(job){
    for(;;){
      if(await nextAssignedCandidate(job))return true;
      if(stopRequested||job.state!=='running'||job.pending||job.accountIndex<job.selection.accountIds.length)return false;
      await flushCandy();
      const deferrals=job.readDeferrals||[],due=deferrals.findIndex(d=>d.nextAt<=now());
      if(due>=0){
        const [ticket]=deferrals.splice(due,1);
        job.selection.accountIds.push(ticket.cid);job.retryCounter=ticket;
        await save(job);continue;
      }
      if(await claimAccount(job))continue;
      if(deferrals.length){
        const first=deferrals.reduce((a,b)=>a.nextAt<=b.nextAt?a:b);
        job.state='waiting';job.recovery={...first,phase:'queue'};await save(job);
      }
      return false;
    }
  }
  async function nextAssignedCandidate(job){
    if(job.smart)return nextSmartCandidate(job);
    if(job.goals)return nextGoalCandidate(job);
    const selection=job.selection;
    while(job.accountIndex<selection.accountIds.length&&!stopRequested){
      if(await read(STOP_KEY)===job.id){stopRequested=true;return false;}
      const cid=selection.accountIds[job.accountIndex],completed=job.completed[cid]||0;
      if(selection.policy!=='all'&&completed>=selection.perAccount){job.accountResults.push({credentialId:cid,completed,reason:'已处理指定数量'});job.accountIndex++;continue;}
      try{
        await ensureCandidateSession(job,cid);
        const data=await withCandyAccount(cid,()=>fresh(cid,[],true));
        job.recovery=null;
        const buddyId=selection.autoEvolve?(buddyPokemonId(data.player)??buddyPokemonId(data.inventory)??buddyPokemonId(await readRetry(()=>api.getPlayer(Number(cid))))):null;
        const ranked=selection.autoEvolve?autoEvolutionCandidates(data.snapshot.pokemon,job.catalog,m=>trainingResources(data.inventory,data.player,m),job.options,job.attempted[cid]||[],buddyId??buddyPokemonId(data.inventory)):rankedTrainingCandidates(data.snapshot.pokemon,selection,job.catalog,job.options,data.snapshot.account.level,job.attempted[cid]||[]);
        if(!ranked.length){const reason=selection.autoEvolve?'无符合保护条件且糖果足够的可进化精灵':completed?'其余精灵已达标或均已尝试':'没有尚需培养的匹配精灵';job.accountResults.push({credentialId:cid,completed,reason});log(job,`CID ${cid}：${reason}，继续下一个账号`);job.accountIndex++;await save(job);continue;}
        // Check known eligibility against this one live snapshot. A shared item
        // shortage must not cause another full inventory read for every specimen.
        const blocked=[],reasons=new Map();let mon;
        for(const candidate of ranked){
          const reason=localCandidateBlock(job.catalog,candidate,trainingResources(data.inventory,data.player,candidate),candidate.autoPlanOptions||job.options);
          if(!reason){mon=candidate;break;}
          blocked.push(candidate.key);reasons.set(reason,(reasons.get(reason)||0)+1);
        }
        const summary=[...reasons].slice(0,3).map(([reason,count])=>`${reason}（${count} 只）`).join('；')+(reasons.size>3?'；另有其他不适用条件':'');
        if(blocked.length)job.attempted[cid]=[...new Set([...(job.attempted[cid]||[]),...blocked])];
        if(!mon){
          const reason=`${completed?'跳过本账号剩余培养':'跳过账号'}：${summary}`;
          job.accountResults.push({credentialId:cid,completed,outcome:completed?'partial':'skipped',skippedCandidates:blocked.length,reason});
          log(job,`CID ${cid}：${reason}，继续下一个账号`,null,'skipped');job.accountIndex++;await save(job);continue;
        }
        if(blocked.length)log(job,`CID ${cid}：已一次排除 ${blocked.length} 只不适用精灵；${summary}，继续可执行候选`,null,'skipped');
        assertPokemonInstance(mon.instanceId);
        job.rows.push({autoEvolve:selection.autoEvolve,planOptions:mon.autoPlanOptions,key:mon.key,credentialId:cid,instanceId:mon.instanceId,name:mon.name,original:mon,deferred:true,sequential:true,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false});
        if(!selection.autoEvolve && evolutionOnly(job.options) && (selection.policy==='all'||completed+1<selection.perAccount)){
          const next=ranked[ranked.indexOf(mon)+1];
          if(next)partners.set(job.rows.at(-1),{key:next.key,credentialId:cid,instanceId:next.instanceId,name:next.name,original:next,deferred:true,sequential:true,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false});
        }
        if(selection.autoEvolve)log(job,`CID ${cid}：自动进化 · 耗糖 ${mon.autoCandy} · IV ${mon.iv??'?'} · CP ${mon.cp??'?'}`);
        seeded.set(mon.key,data);log(job,`CID ${cid}：从最新背包选择 ${mon.name} · ID …${mon.instanceId.slice(-8)}`);await save(job);return true;
      }catch(e){
        if(e.cleanupCid||recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
        job.accountResults.push({credentialId:cid,completed,reason:e.message});log(job,`CID ${cid}：${e.message}，继续下一个账号`);job.accountIndex++;await save(job);
      }
    }
    return false;
  }
  async function nextSmartCandidate(job){
    while(job.accountIndex<job.selection.accountIds.length&&!stopRequested){
      const cid=job.selection.accountIds[job.accountIndex];
      if(await read(STOP_KEY)===job.id){stopRequested=true;return false;}
      try{
      if(!job.smartAccounts[cid]){
        if(job.options.execution==='rotation')await ensureOnline(cid);
        const data=await withCandyAccount(cid,()=>fresh(cid,[]));
        const propose=committed=>{
        const amounts=Object.fromEntries(['regular','xl'].map((type,i)=>[type,candyAmount(Number(data.snapshot.items[1301+i]||0),job.smart[type],job.smart[type].budget)]));
        // Budget is reserved by persisted rows, including uncertain submissions.
        for(const [type,itemId]of [['regular',1301],['xl',1302]])amounts[type]=Math.min(amounts[type],Math.max(0,job.smart[type].budget-committed[type]));
        return planSmartCandy({catalog:job.catalog,reference:job.maxReference,rows:data.snapshot.pokemon,inventory:data.inventory,config:{...job.smart.smart,clearTypes:['regular','xl'].filter(t=>job.smart[t].enabled&&job.smart[t].mode==='all')},amounts,limits:Object.fromEntries(['regular','xl'].map(t=>[t,{...job.smart[t],budget:Math.max(0,job.smart[t].budget-committed[t])}]))});
        };
        const prepare=async plan=>{
        const initialRows=job.rows.length;
        const goals=plan.explicitGoals||plan.candidates.map(c=>({candidateKeys:[c.mon.key],selection:{...job.selection,speciesId:c.mon.speciesId,form:c.mon.form,policy:'attack',perAccount:1,nonShinyOnly:job.smart.smart.nonShiny,maxOnly:true,preferAdvanced:true},quantity:1,maxType:c.kind,options:{...job.options,evolve:'target',targetDex:c.target.dex,targetForm:c.target.form,power:'level',targetLevel:job.smart.smart.targetLevel,partial:true,useRareCandy:false,useRareXL:false,allowCandy:true,allowXL:true,fastTargets:c.fastTargets,chargedTargets:[],secondTargets:[],secondUnlockedOnly:true}}));
        const grouped=new Map();for(const g of plan.explicitGoals?[]:goals){const k=JSON.stringify([g.selection.speciesId,g.selection.form,g.options.targetDex,g.options.targetForm,g.maxType,g.options.fastTargets]);if(grouped.has(k)){grouped.get(k).selection.perAccount++;grouped.get(k).candidateKeys.push(...g.candidateKeys);}else grouped.set(k,g);}
        if(plan.explicitGoals){grouped.clear();plan.explicitGoals.forEach((g,i)=>grouped.set(i,g));}
        job.smartAccounts[cid]={prepared:true,referenceVersion:plan.referenceVersion,typeOrder:plan.typeOrder,actions:plan.actions,goals:[...grouped.values()],skipped:plan.skipped,diagnostics:plan.diagnostics};
        for(const a of plan.actions){const mon=data.snapshot.pokemon.find(r=>r.speciesId===a.speciesId&&r.familyId===a.familyId&&(!a.instanceId||r.instanceId===a.instanceId)&&(a.reserve||(r.dynamax===1||r.gigantamax===1)&&(!job.smart.smart.nonShiny||r.shiny===0)));if(!mon)continue;
          job.rows.push({key:mon.key+':candy:'+crypto.randomUUID(),credentialId:cid,instanceId:mon.instanceId,name:a.name,original:mon,smartAction:a,smartDone:false,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,goalSelection:a.selection||{maxOnly:!a.reserve,nonShinyOnly:!a.reserve&&job.smart.smart.nonShiny},goalMaxType:a.maxType||'any'});
        }
        log(job,`CID ${cid}：智能分配 ${plan.actions.reduce((n,a)=>n+a.count,0)} 个彩色糖果，共 ${plan.actions.length} 项；属性顺序 ${plan.priorityLabel}；资料 ${plan.referenceVersion}${plan.skipped.length?'；'+plan.skipped.join('；'):''}`);
        for(const t of ['regular','xl']){const ds=plan.diagnostics.allocations.filter(a=>a.type===t);log(job,`CID ${cid} · ${t==='xl'?'XL':'普通'}分配：`+(ds.map(a=>`${a.name}：已有 ${a.owned??'?'}，需 ${a.need}，缺 ${a.gap??'?'}，分配 ${a.count}（${a.reason}）`).join('；')||'无培养候选')+`；未分配 ${plan.diagnostics.remaining[t]}`);}
        try{await save(job);}
        catch(error){
          job.rows.length=initialRows;delete job.smartAccounts[cid];
          throw Object.assign(error,{code:'TRAINING_READ_STATE'});
        }
        };
        if(['regular','xl'].some(t=>job.smart[t].enabled&&job.smart[t].budget<Number.MAX_SAFE_INTEGER))await withSmartBudget(job,propose,prepare);
        else await prepare(propose({regular:0,xl:0}));
        if(job.index<job.rows.length)return true;
      }
      if(job.smart.smart.continueTraining&&job.smartAccounts[cid].goals.length){
        job.goals=normalizeTrainingGoals(job.smartAccounts[cid].goals,job.selection,job.options,job.catalog,SHEET_LIMITS.goals);
        if(await nextGoalCandidate(job,cid))return true;
      }else{const saved=job.smartAccounts[cid];job.accountResults.push({credentialId:cid,completed:job.rows.filter(r=>r.credentialId===cid&&r.smartDone).length,outcome:(!!job.smart.smart.batch&&saved.skipped.length>0)||job.rows.some(r=>r.credentialId===cid&&r.state!=='done')||Object.values(saved.diagnostics?.remaining||{}).some(n=>n>0)||['regular','xl'].some(t=>job.smart[t].enabled&&job.smart[t].mode==='all'&&saved.diagnostics?.stockAfterPlan?.[t]>0)?'partial':'done',reason:'糖果分配已结束；'+(saved.skipped.join('；')||'具体数量与去向见分配明细')});job.accountIndex++;await save(job);}
      }catch(e){if(e.cleanupCid||recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;job.accountResults.push({credentialId:cid,completed:0,outcome:'skipped',reason:e.message});log(job,`CID ${cid}：智能分配跳过：${e.message}`);job.accountIndex++;await save(job);}
    }
    return false;
  }
  function goalReport(job,cid,data,allocation,complete=false){
    const history=job.rows.filter(r=>String(r.credentialId)===cid),used=new Set(allocation.used),playerLevel=data.snapshot.account.level;
    const plannedPartners=new Set(history.map(r=>r.formPartnerId).filter(Boolean));
    const slots=allocation.slots.map(slot=>{
      let mon=slot.mon,record=slot.record;
      if(!mon){mon=allocation.lists.get(slot.goal.id).find(r=>!used.has(r.key));if(mon)used.add(mon.key);}
      if(mon&&!record)record=history.find(r=>r.goalSlot===slot.id&&(r.current?.key===mon.key||r.key===mon.key));
      const report=describeGoalSlot(job.catalog,slot,mon,mon?trainingResources(data.inventory,data.player,mon):{},playerLevel,record);
      if(mon&&slot.goal.options.changeForm&&!record?.formConfirmed){
        const plan=formPlan(mon,data.snapshot.pokemon,slot.goal.options,plannedPartners);
        if(plan.partner){plannedPartners.add(plan.partner.instanceId);report.reasons.push({kind:'form',text:'融合伙伴：'+plan.partner.name+' · CP '+plan.partner.cp+' · '+plan.partner.instanceId});}
        if(plan.reason)report.reasons.push({kind:'form',text:plan.reason});
      }
      return report;
    });
    const target=slots.length,attained=slots.filter(s=>s.attained).length;
    const requiredItems={};for(const slot of slots){if(slot.evolutionReached||!slot.current)continue;const goal=job.goals.find(g=>g.id===slot.goalId),mon=data.snapshot.pokemon.find(r=>r.key===slot.current.key);const requirement=evolutionRequirement(job.catalog,mon,goal.options,trainingResources(data.inventory,data.player,mon));for(const [id,n]of Object.entries(requirement.cost.items))requiredItems[id]=(requiredItems[id]||0)+n;}
    const items=unwrap(data.inventory).items,materialSummary=Object.entries(requiredItems).map(([id,required])=>{const available=Number(items.find(i=>Number(i.item_id??i.id)===Number(id))?.count)||0;return {itemId:Number(id),required,available,missing:Math.max(0,required-available)};});
    const report={credentialId:cid,capturedAt:data.snapshot.capturedAt,complete,target,attained,missing:target-attained,materialSummary,slots,goals:job.goals.map(g=>({id:g.id,label:goalDescription(job.catalog,g),quantity:g.quantity,attained:slots.filter(s=>s.goalId===g.id&&s.attained).length}))};
    job.goalReports??=[];const index=job.goalReports.findIndex(r=>r.credentialId===cid);if(index<0)job.goalReports.push(report);else job.goalReports[index]=report;
    return report;
  }
  async function nextGoalCandidate(job,onlyCid=null){
    while(job.accountIndex<job.selection.accountIds.length&&!stopRequested){
      if(await read(STOP_KEY)===job.id){stopRequested=true;return false;}
      const cid=job.selection.accountIds[job.accountIndex];
      if(onlyCid&&cid!==onlyCid)return false;
      try{
        await ensureCandidateSession(job,cid);
        const data=await withCandyAccount(cid,()=>fresh(cid,[],true));job.recovery=null;
        if(job.goals.some(g=>g.options.power!=='keep')&&(!Number.isFinite(data.snapshot.account.level)||data.snapshot.account.level<1))throw readIssue('未读到训练师等级，保留目标并等待重新读取');
        const history=job.rows.filter(r=>String(r.credentialId)===cid),allocation=allocateGoalSlots(job.catalog,data.snapshot.pokemon,job.goals,data.snapshot.account.level,history);
        goalReport(job,cid,data,allocation);
        const open=allocation.slots.filter(slot=>!slot.mon).sort((a,b)=>job.goals.findIndex(g=>g.id===a.goal.id)-job.goals.findIndex(g=>g.id===b.goal.id)||a.ordinal-b.ordinal),eligible=new Map(),byGoal=new Map();
        for(const slot of open){
          if(!byGoal.has(slot.goal.id)){
            const attempted=new Set(history.filter(r=>r.goalId===slot.goal.id).flatMap(r=>[r.key,r.current?.key,...r.aliases||[]]));
            const candidates=allocation.lists.get(slot.goal.id).filter(r=>!allocation.used.has(r.key)&&!attempted.has(r.key)&&!(slot.goal.options.countExisting===false&&trainingGoalReached(job.catalog,r,slot.goal.options,data.snapshot.account.level)));
            byGoal.set(slot.goal.id,candidates.filter(candidate=>!localCandidateBlock(job.catalog,candidate,trainingResources(data.inventory,data.player,candidate),slot.goal.options)));
          }
          eligible.set(slot.id,byGoal.get(slot.goal.id));
        }
        const assignments=assignGoalCandidates(open,eligible);
        if(!history.length){for(const g of job.goals){const available=allocation.lists.get(g.id)?.length||0;if(available<g.quantity)log(job,`CID ${cid}：目标 ${g.quantity} 只，符合条件 ${available} 只；按现有数量尽可能培养，缺少 ${g.quantity-available} 只，不放宽筛选`);}}

        for(const slot of open){
          const mon=assignments.get(slot.id);if(!mon)continue;
          assertPokemonInstance(mon.instanceId);
          job.rows.push({key:mon.key,credentialId:cid,instanceId:mon.instanceId,name:mon.name,original:mon,goalSlot:slot.id,goalId:slot.goal.id,goalSelection:slot.goal.selection,goalMaxType:slot.goal.maxType,planOptions:slot.goal.options,deferred:true,sequential:true,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false});
          const nextSlot=open[open.indexOf(slot)+1], next=nextSlot&&assignments.get(nextSlot.id);
          if(next && nextSlot.goal===slot.goal && evolutionOnly(slot.goal.options)){
            const first=job.rows.at(-1);
            partners.set(first,{...first,key:next.key,instanceId:next.instanceId,name:next.name,original:next,goalSlot:nextSlot.id,spent:emptyCost(),used:{fast:0,charged:0}});
          }
          seeded.set(mon.key,data);log(job,`CID ${cid}：补足目标 ${slot.goal.id} 第 ${slot.ordinal} 只，从最新背包选择 ${mon.name} · ID …${mon.instanceId.slice(-8)}`);await save(job);return true;
        }
        const report=goalReport(job,cid,data,allocation,true),reason=`目标达标 ${report.attained} / ${report.target}；${report.missing?'未达标 '+report.missing+' 只，详见目标缺口报告':'本账号全部目标已满足'}`;
        job.accountResults.push({credentialId:cid,completed:job.completed[cid]||0,attained:report.attained,target:report.target,outcome:report.missing?'partial':'done',reason});log(job,`CID ${cid}：${reason}，继续下一个账号`);job.accountIndex++;await save(job);
      }catch(e){
        if(e.cleanupCid||recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
        job.goalReports??=[];job.goalReports=job.goalReports.filter(r=>r.credentialId!==cid);job.goalReports.push({credentialId:cid,complete:true,unknown:true,error:e.message,target:job.goals.reduce((n,g)=>n+g.quantity,0),slots:[]});
        job.accountResults.push({credentialId:cid,completed:job.completed[cid]||0,outcome:'skipped',reason:e.message});log(job,`CID ${cid}：无法核对目标：${e.message}，继续下一个账号`);job.accountIndex++;await save(job);
      }
    }
    return false;
  }
  async function previewGoals({selection:input,options:optionsInput,goals:inputs}){
    const selection=trainingSelection(input),options=trainingOptions(optionsInput),cat=await catalog(),goals=normalizeTrainingGoals(inputs,selection,options,cat);
    if(active||previewing||ACTIVE.has((await read(TRAINING_KEY))?.state)||(await read(TRAINING_KEY))?.pending)throw Error('已有运行中或待核对的培养请求');
    await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'读取目标缺口'});previewing=true;interruptCapture();heartbeat(true);
    try{
      await sessions.release();const reportJob={catalog:cat,goals,rows:[],goalReports:[]};
      for(const cid of selection.accountIds){
        if(options.execution==='rotation')await ensureOnline(cid);
        const data=await withCandyAccount(cid,()=>fresh(cid,[]));if(goals.some(g=>g.options.power!=='keep')&&(!Number.isFinite(data.snapshot.account.level)||data.snapshot.account.level<1))throw readIssue('未读到训练师等级，无法核对目标');const allocation=allocateGoalSlots(cat,data.snapshot.pokemon,goals,data.snapshot.account.level);
        goalReport(reportJob,cid,data,allocation);
      }
      const result={token:crypto.randomUUID(),createdAt:now(),selection,options,goals,goalReports:reportJob.goalReports,rows:[],metadataVersion:cat.version};await storage.set({[PREVIEW_KEY]:result});return result;
    }finally{try{await sessions.release();}finally{previewing=false;heartbeat(false);if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}
  }
  function localCandidateBlock(cat,mon,resources,options){
    let planned;
    try{planned=planPokemon(cat,mon,resources,{...options,power:'keep',fastTargets:[],chargedTargets:[],secondTargets:[]});}catch(e){return e.message;}
    if(!planned.evolutionComplete&&!planned.path.length)return planned.reason;
    // Evolution and power remain ahead of skill checks. Missing TMs or an
    // invalid final-form skill must never block otherwise executable training.
    if(options.changeForm||planned.path.length||options.power!=='keep')return '';
    const reasons=[planned.reason].filter(Boolean);
    for(const key of ['fastTargets','chargedTargets','secondTargets']){
      if(key==='secondTargets'&&options.secondUnlockedOnly&&!Number(mon.moveCharged2))continue;
      try{if(tmStep(cat,mon,{...options,fastTargets:[],chargedTargets:[],secondTargets:[],[key]:options[key]},{fast:0,charged:0},resources.items))return '';}
      catch(e){reasons.push(e.message);}
    }
    return reasons.join('；')||'没有可执行的培养步骤';
  }
  const cancelledReads=new Set();
  function cancelRead({id}){
    if(typeof id==='string'&&id.length<=80){cancelledReads.add(id);if(cancelledReads.size>100)cancelledReads.delete(cancelledReads.values().next().value);}
  }
  async function readAccounts({accountIds,id,execution='rotation'}){
    if(!Array.isArray(accountIds)||!accountIds.length||accountIds.length>20000||accountIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('账号列表无效');
    if(active||previewing||ACTIVE.has((await read(TRAINING_KEY))?.state)||(await read(TRAINING_KEY))?.pending)throw Error('请在当前培养结束或核对完成后刷新');
    await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'刷新培养库存'});previewing=true;interruptCapture();heartbeat(true);
    try{const accounts=[];await sessions.release();
      for(const cid of new Set(accountIds.map(String))){
        if(cancelledReads.has(id))break;
        try{if(execution==='rotation')await ensureOnline(cid);if(cancelledReads.has(id))break;
          const data=await withCandyAccount(cid,()=>fresh(cid,[]));accounts.push({credentialId:cid,capturedAt:data.snapshot.capturedAt,count:data.snapshot.pokemon.length});
        }catch(e){if(e.code==='TRAINING_SESSION_REVIEW'||e.transport||[401,403,429].includes(Number(e.status)))throw e;accounts.push({credentialId:cid,error:e.message});}
      }
      cancelledReads.delete(id);
      return {accounts};
    }finally{try{await sessions.release();}finally{previewing=false;heartbeat(false);if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}
  }
  async function previewRules({selection:input,options:optionsInput}){
    const selection=trainingSelection(input),options=trainingOptions(optionsInput);
    if(active||previewing||ACTIVE.has((await read(TRAINING_KEY))?.state)||(await read(TRAINING_KEY))?.pending)throw Error('已有运行中或待核对的培养请求');
    if(!hasGoal(options))throw Error('请先设置培养目标');
    await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'培养费用参考'});previewing=true;interruptCapture();heartbeat(true);
    try{const cat=await catalog(),rows=[];await sessions.release();
      for(const cid of selection.accountIds){
        try{
          if(options.execution==='rotation')await ensureOnline(cid);
          const data=await withCandyAccount(cid,()=>fresh(cid,[])),ranked=rankedTrainingCandidates(data.snapshot.pokemon,selection,cat,options,data.snapshot.account.level);
          let accepted=0,prior={dust:0,items:{},families:{}};
          for(const mon of ranked){
            if(selection.policy!=='all'&&accepted>=selection.perAccount)break;
            try{
              let resources=trainingResources(data.inventory,data.player,mon);
              resources=subtractCost(resources,{dust:prior.dust,candy:prior.families[mon.familyId]?.candy||0,xl:prior.families[mon.familyId]?.xl||0,items:prior.items});
              let planned=planPokemon(cat,mon,resources,{...options,power:'keep',fastTargets:[],chargedTargets:[],secondTargets:[]});
              planned.options={...options,secondTargets:options.secondUnlockedOnly&&!Number(mon.moveCharged2)?[]:options.secondTargets};planned.warnings=[];
              if(!planned.evolutionComplete)planned.warnings.push('未到目标进化阶段，不执行强化和技能');
              if(options.power!=='keep'&&planned.evolutionComplete){
                if(planned.path.length){planned.powerPending=true;planned.warnings.push('先进化，再按进化后的 CP 读取强化费用；下方费用暂不包含强化');}
                else try{const table=(await readRetry(()=>api.powerUpPreview(Number(cid),mon.instanceId,mon.cp)))?.cost_table;const powered=planPokemon(cat,mon,resources,{...options,fastTargets:[],chargedTargets:[],secondTargets:[]},table);planned={...powered,options:planned.options,warnings:[]};}
                catch(e){if(e.transport||e.name==='TimeoutError'||[401,403,429].includes(Number(e.status)))throw e;planned.warnings.push('强化步骤：'+e.message);}
              }
              planned.warnings.push('技能在进化、强化后按实际形态校验；不适用的技能单独跳过');
              const reservation=structuredClone(planned.cost);reservation.candy-=planned.conversions?.candy||0;reservation.xl-=planned.conversions?.xl||0;
              prior.dust+=reservation.dust;prior.items=addCost({items:prior.items},reservation).items;prior.families[mon.familyId]=addCost(prior.families[mon.familyId]||emptyCost(),{...reservation,dust:0,items:{}});
              rows.push(planned);accepted++;
            }catch(e){if(e.transport||[401,403,429].includes(Number(e.status)))throw e;rows.push({key:mon.key,credentialId:cid,name:mon.name,error:e.message});}
          }
          if(!ranked.length)rows.push({key:cid,credentialId:cid,name:'账号 '+cid,error:'没有尚需培养的匹配精灵'});
        }catch(e){if(e.code==='TRAINING_SESSION_REVIEW'||e.transport||[401,403,429].includes(Number(e.status)))throw e;rows.push({key:cid,credentialId:cid,error:e.message});}
      }
      const result={token:crypto.randomUUID(),createdAt:now(),selection,options,rows,metadataVersion:cat.version};await storage.set({[PREVIEW_KEY]:result});return result;
    }finally{try{await sessions.release();}finally{previewing=false;heartbeat(false);if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}
  }
  async function finishRow(job,row,state,message){
    inventoryIds.delete(row.key);
    job.recovery=null;
    if(row.goalSlot)row.goalOccupied=!!row.confirmedActions||!row.lastRejected&&evolutionGoalReached(job.catalog,row.current||row.original,row.planOptions)&&['done','partial'].includes(state);
    if(job.selection){const cid=String(row.credentialId),attempts=job.attempted[cid]??=[];for(const key of [row.key,...(row.aliases||[]),row.current?.key])if(key&&!attempts.includes(key))attempts.push(key);
      if(row.confirmedActions>0||row.evolved>0)job.completed[cid]=(job.completed[cid]||0)+1;}
    row.state=state;row.message=message;row.finishedAt=now();row.phase='已结束';log(job,message,row,state==='done'?'success':state==='skipped'?'skipped':'warning');job.index++;await save(job);}
  function succeeded(action,before,after,beforeResources,afterResources,cat=null){
    if(action.kind==='form')return String(before.instanceId)===String(after.instanceId)&&before.speciesId===after.speciesId&&
      (Number(after.form)===action.target || (Number(after.form)===0&&after.form!=null&&currentForm(after)===action.target));
    if(action.kind==='candy')return fingerprint(before)===fingerprint(after)&&beforeResources&&afterResources&&
      afterResources[action.resource]===beforeResources[action.resource]+action.count&&
      (afterResources.items[action.itemId]??0)===(beforeResources.items[action.itemId]??0)-action.count;
    if(action.kind==='evolve')return after.speciesId===action.branch.target_dex_id&&trainingFormMatches(cat,after.speciesId,after.form,action.branch.target_form);
    if(action.kind==='power')return after.level===action.level;
    const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];
    if(['moveFast','moveCharged1','moveCharged2'].some(k=>k!==field&&Number(before[k]||0)!==Number(after[k]||0)))return false;
    const consumed=Number(beforeResources?.items?.[action.itemId])-Number(afterResources?.items?.[action.itemId])===1;
    return Number(after[field])>0&&(consumed||(action.targetMove?Number(after[field])===action.targetMove:Number(after[field])!==Number(before[field])));
  }
  async function readback(job,row){
    const data=seeded.get(row.key)??await fresh(row.credentialId,[row.key],!job.pending);seeded.delete(row.key);
    const intent=job.pending?.key===row.key&&job.pending.action.kind==='evolve'?job.pending:null;
    const current=intent?resolveEvolvedPokemon(data.snapshot.pokemon,intent,job.catalog):getRow(data,`${row.credentialId}:${row.instanceId}`);
    assertPokemonInstance(current.instanceId);
    if(intent&&succeeded(intent.action,intent.before,current,null,null,job.catalog)){row.instanceId=current.instanceId;row.aliases=[...new Set([...(row.aliases||[]),row.key,current.key])];}
    inventoryIds.set(row.key,data.snapshot.pokemon.map(r=>String(r.instanceId)));
    row.current=current;row.resources=trainingResources(data.inventory,data.player,current);return {data,current};
  }
  // Use the acknowledged debit and observed Pokémon state together. An incomplete
  // or stale response falls back to a box read, then to normal reconciliation.
  async function acknowledgedStep(job,row,intent,response,cache){
    const {action,before}=intent;
    const cid=String(row.credentialId);
    if(!cache || cache.cid!==cid || await isProtected(cid))return null;
    const {snapshot,inventory,player,rawRows}=cache.data;
    const index=snapshot.pokemon.findIndex(p=>p.instanceId===before.instanceId);
    if(index<0 || !rawRows)return null;
    const body=unwrap(response), result=body.evolved_pokemon??body.evolvedPokemon??body.upgraded_pokemon??body.updated_pokemon??body.pokemon;
    const receipt=result&&normalizePokemon(result,cid,0);
    const id=result?.id??result?.pokemon_uid??result?.pokemonUid??result?.pokemon_id??result?.pokemonId;
    const exactId=typeof id==='string'||Number.isSafeInteger(id);
    const same=exactId&&String(id)===before.instanceId;
    let patch;
    if(action.kind==='power' && same && Number(receipt?.level)===action.level && Number(receipt.cp)>0){
      patch={level:Number(receipt.level),cp:Number(receipt.cp)};
    }else if(action.kind==='tm' && same){
      const slot={fast:'move_fast',charged:'move_charged_1',second:'move_charged_2'}[action.slot];
      const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];
      if(Number(receipt[field])>0)patch={[slot]:Number(receipt[field])};
    }else if(action.kind==='evolve'){
      patch=evolutionReceipt(response,cid,intent,snapshot);
    }
    let rows, liveBox;
    if(patch){
      rows=rawRows.slice();
      rows[index]={...rawRows[index],...patch};
    }else{
      liveBox=await readBox(cid);rows=liveBox.pokemon;
    }
    if(!Array.isArray(rows)||rows.some(p=>[p.id,p.pokemon_id,p.pokemon_uid].some(id=>typeof id==='number'&&!Number.isSafeInteger(id))))return null;
    const nextInventory=clone(inventory), inv=unwrap(nextInventory);
    const remaining=subtractCost(row.resources,action.cost);
    const family=(inv.candy??inv.candies??[]).find(c=>Number(c.family_id??c.familyId)===Number(before.familyId));
    for(const [resource,field] of [['candy','candy'],['xl',family?.xl_candy!=null?'xl_candy':'candy_xl']]){
      if(!action.cost[resource])continue;
      if(!family||!(remaining[resource]>=0)||remaining[resource]==null)return null;
      family[field]=remaining[resource];
    }
    if(action.cost.dust){
      if(!Number.isFinite(remaining.dust)||remaining.dust<0)return null;
      inv.stardust=remaining.dust;
    }
    for(const key of Object.keys(action.cost.items??{})){
      const item=inv.items.find(i=>Number(i.item_id??i.id)===Number(key));
      if(!item||!(remaining.items[key]>=0))return null;
      item.count=remaining.items[key];
    }
    let normalized=null;
    if(patch){
      normalized=snapshot.pokemon.slice();
      normalized[index]=normalizePokemon(rows[index],cid,index);
    }
    const next=normalizeInventorySnapshot({credential:{id:cid},inventory:nextInventory,pokemon:rows,player,capturedAt:now()},normalized);
    next.stockVerified=patch?false:stockIsVerified(next,liveBox,player);
    const current=action.kind==='evolve'?resolveEvolvedPokemon(next.pokemon,intent,job.catalog):getRow({snapshot:next},before.key);
    const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];
    if(action.kind==='tm' && Number(current[field])===Number(before[field]))return null;
    if(!succeeded(action,before,current,row.resources,remaining,job.catalog))return null;
    await saveSnapshot(next,[row.key],patch ? {baseAt:snapshot.capturedAt,oldKey:before.key,newKey:current.key} : null);
    recentInventory={cid,at:now(),data:{snapshot:next,inventory:nextInventory,rawRows:rows,player}};
    inventoryIds.set(row.key,next.pokemon.map(p=>String(p.instanceId)));
    row.resources=trainingResources(nextInventory,player,current);
    row.current=current;
    if(action.kind==='evolve'){
      row.instanceId=current.instanceId;
      row.aliases=[...new Set([...(row.aliases||[]),row.key,current.key])];
    }
    return current;
  }
  function preparePartner(job,row,intent,data) {
    if(!evolutionOnly(row.planOptions||job.options)||row.path?.length!==1||row.autoEvolve||row.smartAction)return;
    const other=job.rows[job.index+1]||partners.get(row);
    if(!other || !other.deferred || !other.sequential || other.state!=='queued' || other.smartAction || other.autoEvolve ||
       String(other.credentialId)!==String(row.credentialId) || other.key===row.key)return;
    const options=other.planOptions||job.options;
    if(!evolutionOnly(options))return;
    const before=getRow(data,other.key);
    if(before.familyId!==intent.before.familyId || fingerprint(before)!==fingerprint(other.original))return;
    const simpleCost=c=>!c.dust&&!c.xl&&!Object.values(c.items||{}).some(Boolean);
    if(!simpleCost(intent.action.cost))return;
    if(intent.resultInstanceId && intent.resultInstanceId!==intent.before.instanceId &&
       data.snapshot.pokemon.some(mon=>mon.instanceId===intent.resultInstanceId))return;
    if(!intent.resultInstanceId && indistinguishableEvolution(before,intent.before))return;
    // The second target must be affordable after reserving the first debit.
    const resources=subtractCost(trainingResources(data.inventory,data.player,before),intent.action.cost);
    const plan=planPokemon(job.catalog,before,resources,options);
    if(plan.path.length!==1 || plan.reason || !simpleCost(plan.cost) || canSpend(plan.cost,resources,options,other.spent))return;
    const branch=plan.path[0];
    if(branch.target_dex_id!==intent.action.branch.target_dex_id || branch.target_form!==intent.action.branch.target_form)return;
    return {other,before,resources,plan,action:{kind:'evolve',branch,cost:evolutionCost(job.catalog,before,branch)}};
  }
  async function readPairBox(cid,cache,first,second){
    const box=await readBox(cid);
    const rawRows=box.pokemon;
    if(!Array.isArray(rawRows)||rawRows.some(p=>[p.id,p.pokemon_id,p.pokemon_uid].some(id=>typeof id==='number'&&!Number.isSafeInteger(id))))throw readIssue('两只进化的精灵盒数据不完整');
    const inventory=clone(cache.inventory), inv=unwrap(inventory);
    const family=(inv.candy??inv.candies??[]).find(c=>Number(c.family_id??c.familyId)===first.before.familyId);
    const debit=first.action.cost.candy+(second.rejected?0:second.action.cost.candy);
    if(debit>0){if(!family||!(family.candy>=debit))throw readIssue('这两只精灵的同族糖果余额需要重新读取');family.candy-=debit;}
    const snapshot=normalizeInventorySnapshot({credential:{id:cid},inventory,pokemon:rawRows,player:cache.player,capturedAt:now()});
    snapshot.stockVerified=stockIsVerified(snapshot,box,cache.player);
    return {inventory,rawRows,snapshot,player:cache.player};
  }
  async function confirmPair(job,data) {
    const first=job.pending,second=first.companion,rows=job.rows.slice(job.index,job.index+2);
    if(rows.length!==2 || rows[0].key!==first.key || rows[1].key!==second.key)throw Error('双只进化记录与保存的目标不一致');
    const one=pairResult(data.snapshot.pokemon,first,job.catalog);
    let two=null;
    if(!second.rejected){
      try{two=pairResult(data.snapshot.pokemon,second,job.catalog);}
      catch(error){
        // Having proved the first debit, keep only its unresolved neighbour in
        // the journal. It must never match the first result after an ID change.
        const row=rows[0];
        second.beforeInstanceIds=[...new Set([...second.beforeInstanceIds,one.instanceId])];
        row.current=one;row.instanceId=one.instanceId;row.aliases=[...new Set([...(row.aliases||[]),row.key,one.key])];
        recordConfirmed(job,row,first.action,first.before,one);
        job.pending=second;recentInventory=null;
        await finishRow(job,row,'done','第一只进化已确认；第二只单独核对');
        throw readIssue('第二只进化结果待确认：'+(second.error||error.message));
      }
    }
    if(two&&one.instanceId===two.instanceId)throw readIssue('两次进化暂时无法对应两只不同的精灵');
    const cid=String(rows[0].credentialId);
    await saveSnapshot(data.snapshot,rows.map(r=>r.key));
    for(const [i,current] of [one,two].entries()){
      const row=rows[i],intent=i?second:first;
      if(!current){row.pairRejection=intent.error||intent.responseStatus;continue;}
      row.current=current;row.instanceId=current.instanceId;row.aliases=[...new Set([...(row.aliases||[]),row.key,current.key])];
      row.resources=trainingResources(data.inventory,data.player,current);
      recordConfirmed(job,row,intent.action,intent.before,current);
    }
    recentInventory={cid,at:now(),data};
    job.pending=null;job.recovery=null;
    log(job,'两只精灵已共用一次结果读取',rows[0]);
    await save(job);
    return {current:one};
  }
  async function tryPair(job,row,first,response,cache){
    if(!cache || cache.cid!==String(row.credentialId) || now()-cache.at>=30000 || evolutionReceipt(response,cache.cid,first,cache.data.snapshot))return;
    // Selection hints are optional. A candidate no longer eligible for a pair
    // goes through the ordinary single-row path and retains its usual reasons.
    let partner;
    try{partner=preparePartner(job,row,first,cache.data);}catch{return;}
    if(!partner)return;
    const {other,before,resources,plan,action}=partner;
    const selection=other.goalSelection||job.selection;
    if(selection?.shinyOnly && Number(before.shiny)!==1 || selection?.nonShinyOnly&&before.shiny!==0&&before.shiny!==false ||
       selection?.maxOnly&&!isMaxTrainingPokemon(before) || other.goalSlot&&!maxTypeMatches(before,other.goalMaxType))return;
    if(await isProtected(cache.cid) || stopRequested || hardCancelled || await read(STOP_KEY)===job.id)return;
    try{await assertSubmissionAllowed(cache.cid,before,action);}catch(e){if(e.code==='TRAINING_UNCERTAIN_PREVIOUS')return;throw e;}
    if(stopRequested||hardCancelled)return;
    Object.assign(other,plan,{key:other.key,spent:addCost(other.spent,action.cost),verified:true,deferred:false,
      resources,powerPlanned:true,options:other.planOptions||job.options,startedAt:now()});
    if(!job.rows[job.index+1])job.rows.push(other);
    const second={id:crypto.randomUUID(),key:other.key,at:now(),action,before,beforeResources:resources,
      beforeInstanceIds:first.beforeInstanceIds,phase:'submitting'};
    first.companion=second;
    log(job,'提交独立的第二只进化，两只共用结果读取',other,'submitted');
    await save(job);
    if(stopRequested||hardCancelled){second.rejected=true;second.phase='not-sent';second.error='停止信号生效，未发送第二只进化';await save(job);return true;}
    let answer,error;
    try{answer=await api.evolvePokemon(Number(cache.cid),before.instanceId,action.branch);}catch(e){error=e;}
    second.resultInstanceId=evolutionResponseId(answer);second.responseStatus=answer?.status??null;
    second.phase='responded';second.error=error?.message??null;
    second.rejected=Boolean(answer?.status && answer.status!=='SUCCESS' || [400,403,404,422].includes(Number(error?.status)));
    await save(job);
    if(stopRequested||hardCancelled)return true;
    const data=await readPairBox(cache.cid,cache.data,first,second);
    return confirmPair(job,data);
  }
  async function submit(job,row,action,before){
    if(stopRequested)throw Error('培养已暂停，未提交新步骤');
    if(await isProtected(String(row.credentialId)))throw Error('账号已设为保留，已停止本号培养');
    const selection=row.goalSelection||job.selection;
    if(selection?.shinyOnly&&Number(before.shiny)!==1)throw Error('只培养闪光精灵，已跳过');
    if(selection?.nonShinyOnly&&before.shiny!==0&&before.shiny!==false)throw Error('仅培养非闪光精灵：当前精灵不符合筛选，已跳过');
    if(selection?.maxOnly&&!isMaxTrainingPokemon(before))throw Error('仅培养极巨化或超极巨化精灵：当前精灵不符合筛选，已跳过');
    if((row.goalSlot||row.smartAction?.selection)&&!maxTypeMatches(before,row.goalMaxType))throw Error('当前精灵已不符合目标极巨化类型，停止培养');
    await assertSubmissionAllowed(row.credentialId,before,action);
    // Debit budgets/attempt limits before sending. Retained even for uncertain results.
    const previousSpent=clone(row.spent);
    row.spent=addCost(row.spent,action.cost);if(action.kind==='tm')row.used[action.key]++;
    const intent={id:crypto.randomUUID(),key:row.key,at:now(),action,before,beforeResources:clone(row.resources),beforeInstanceIds:action.kind==='evolve'?inventoryIds.get(row.key):undefined,phase:'submitting'};job.pending=intent;
    row.phase=stepName(action);log(job,`提交${row.phase}${action.kind==='power'?' → Lv.'+action.level:action.kind==='tm'?'，第 '+row.used[action.key]+' 次':''}`,row,'submitted');
    const previousInventory=cacheValid(row.credentialId)?recentInventory:null;
    await save(job);let response,error;recentInventory=null;seeded.delete(row.key);
    if(stopRequested){row.spent=previousSpent;if(action.kind==='tm')row.used[action.key]--;job.pending=null;await save(job);throw Error('培养已暂停，未提交新步骤');}
    try{
      if(action.kind==='candy')response=await api.useRareCandy(Number(row.credentialId),before.speciesId,action.count,action.itemId);
      else if(action.kind==='form')response=await api.changeTrainingForm(Number(row.credentialId),before.speciesId,row.instanceId,action.target,action.partnerId);
      else if(action.kind==='evolve')response=await api.evolvePokemon(Number(row.credentialId),row.instanceId,action.branch);
      else if(action.kind==='power')response=await api.powerUpPokemon(Number(row.credentialId),row.instanceId,action.upgrades,before.cp);
      else response=await api.useTrainingTM(Number(row.credentialId),row.instanceId,action.itemId,{secondSlot:action.slot==='second',targetMove:action.targetMove});
    }catch(e){error=e;}
    if(action.kind==='form'&&typeof response?.result==='string')response={...response,status:response.result};
    intent.resultInstanceId=action.kind==='evolve'?evolutionResponseId(response):null;
    intent.phase='responded';intent.responseStatus=response?.status??null;intent.error=error?.message??null;
    // Persist server acknowledgement before readback; a later read timeout cannot
    // cause this write to be replayed after restarting the application.
    await save(job);
    if(!hardCancelled && error && [400,401,403,404,409,412,422,429].includes(Number(error.status))){
      row.spent=previousSpent;if(action.kind==='tm')row.used[action.key]--;
      job.pending=null;row.lastRejected=true;row.fallbackRejectionAllowed=![401,403,429].includes(Number(error.status));
      await save(job);throw error;
    }
    if(hardCancelled){intent.phase='unknown';await save(job);return;}
    // A positive candy acknowledgement is sufficient to proceed to power-up.
    // No inferred success for timeouts, missing status, evolution or random TMs.
    if(!error&&response?.status==='SUCCESS'&&action.kind==='candy'){
      if(Number.isFinite(row.resources[action.resource]))row.resources[action.resource]+=action.count;
      row.resources.items[action.itemId]-=action.count;
      if(previousInventory?.cid===String(row.credentialId)){
        const data=previousInventory.data,inv=unwrap(data.inventory),family=(inv.candy??inv.candies??[]).find(c=>Number(c.family_id??c.familyId)===Number(before.familyId));
        const item=inv.items.find(i=>Number(i.item_id??i.id)===action.itemId);
        if(item&&family&&Number.isFinite(row.resources[action.resource])){const field=action.resource==='candy'?'candy':family?.xl_candy!=null?'xl_candy':'candy_xl';family[field]=row.resources[action.resource];item.count=row.resources.items[action.itemId];recentInventory={...previousInventory,at:now(),dirty:true};}
      }
      row.current=before;recordConfirmed(job,row,action,before,before);job.pending=null;row.confirmation='服务端明确成功';await save(job);return {current:before};
    }
    if(!error && response?.status==='SUCCESS' && !stopRequested && action.kind==='evolve'){
      const paired=await tryPair(job,row,intent,response,previousInventory);
      if(paired)return paired===true?null:paired;
    }
    if(action.kind!=='form' && !error && response?.status==='SUCCESS' && !stopRequested){
      let observed;
      const boxAttempts=action.kind==='evolve'&&!job.options.unattended?3:1;
      for(let i=0;i<boxAttempts&&!stopRequested&&!observed;i++){
        if(i)await delay(i*400);
        try{observed=await acknowledgedStep(job,row,intent,response,previousInventory);}
        catch(e){intent.readError=e.message;if(e.transport||e.status)break;}
      }
      if(observed){
        recordConfirmed(job,row,action,before,observed);job.pending=null;await save(job);
        return {current:observed};
      }
    }
    // After a positive evolution response a delayed box update is the only
    // missing evidence. Defer further reads through the existing retry policy.
    if(action.kind==='evolve' && !error && response?.status==='SUCCESS' && previousInventory && !stopRequested && job.options.unattended){
      if(await retryLater(job,Error(intent.readError||'等待进化形态同步'),'verify'))return;
    }
    intent.phase='checking';await save(job);
    let current,changed=false;
    const explicitReject=(response?.status&&response.status!=='SUCCESS') || (error&&[400,401,403,404,409,412,422,429].includes(Number(error.status)));
    // One immediate observation. Delayed propagation uses the persisted read-only recovery.
    if(!hardCancelled){
      try{({current}=await readback(job,row));intent.readError=null;changed=succeeded(action,before,current,intent.beforeResources,row.resources,job.catalog);}catch(e){intent.readError=e.message;}
    }
    if(changed){recordConfirmed(job,row,action,before,current);job.pending=null;await save(job);return {current};}
    if(explicitReject){job.pending=null;row.lastRejected=true;row.spent=previousSpent;if(action.kind==='tm')row.used[action.key]--;row.fallbackRejectionAllowed=![401,403,429].includes(Number(error?.status));await save(job);throw Error(`LPM 未执行本步：${response?.status||error.message}。已停止此精灵的培养`);}
    const reason=intent.readError||intent.error||'服务端结果与库存尚未一致';
    if(!await retryLater(job,Error(reason),'verify')){job.state='review';log(job,`请求结果待核对：${reason}。本次请求不会重发`);await save(job);}
  }
  async function advanceCandyFallback(job,row,reason){
    const a=row.smartAction;if(job.pending||row.smartDone||!a?.reserve)return false;
    const index=(a.fallbackIndex||0)+1,next=a.fallbacks?.[index];if(!next)return false;
    log(job,`清糖兜底 ${a.name} 不可用：${reason}；继续 ${next.name}`,row,'warning');
    Object.assign(a,next,{fallbackIndex:index,reason:`清糖兜底 · ${next.name} · 前序对象不可用，顺位接收 ${a.count} 个`});
    row.instanceId=next.instanceId;row.name=next.name;row.original={...row.original,key:next.key,instanceId:next.instanceId,speciesId:next.speciesId,familyId:next.familyId,name:next.name};row.current=null;row.resources=null;row.lastRejected=false;
    await save(job);return true;
  }
  async function executeRow(job,row){
    if(row.pairRejection){await finishRow(job,row,'failed','LPM 拒绝第二只进化：'+row.pairRejection);return;}
    const cat=job.catalog,options=row.planOptions||job.options;let confirmed=null;
    let lastPreview=null;
    async function powerTable(mon){
      const key=fingerprint(mon);
      if(lastPreview?.key===key)return lastPreview.table;
      const table=(await readRetry(()=>api.powerUpPreview(Number(row.credentialId),row.instanceId,mon.cp)))?.cost_table;
      if(Array.isArray(table)&&table.length)lastPreview={key,table};
      return table;
    }
    await withCandyAccount(row.credentialId,async()=>{
      while(!stopRequested&&job.state==='running'){
        if(await read(STOP_KEY)===job.id){stopRequested=true;break;}
        if(!await lock.renewOperation(TRAINING_OWNER))throw Error('培养操作锁已变化，已停止');
        let current;try{({current}=confirmed??await readback(job,row));}catch(e){if(e.code==='TRAINING_MISSING'&&await advanceCandyFallback(job,row,e.message))continue;throw e;}const resources=row.resources;confirmed=null;
        if(row.smartAction){
          if(row.smartDone){await finishRow(job,row,'done',`${row.smartAction.itemId===1302?'XL':'普通'}彩糖 ${row.smartAction.count} → ${row.smartAction.name}；${row.smartAction.reason}`);return;}
          const a=row.smartAction,type=a.itemId===1302?'xl':'regular',limit=job.smart[type];
          if(current.familyId!==a.familyId||!(resources.items[a.itemId]>=a.count)||(limit.mode!=='all'&&resources.items[a.itemId]-a.count<Math.max(limit.reserve||0,a.minReserve||0)))throw Error('糖果余额或家族已变化，跳过此项，不重复补发');
          try{row.lastRejected=false;confirmed=await submit(job,row,{kind:'candy',resource:type==='xl'?'xl':'candy',itemId:a.itemId,count:a.count,cost:{...emptyCost(),items:{[a.itemId]:a.count}}},current);}catch(e){if(row.lastRejected&&row.fallbackRejectionAllowed&&await advanceCandyFallback(job,row,e.message))continue;throw e;}continue;
        }
        if(row.formConfirmed){await finishRow(job,row,'done','培养完毕，最终形态已核对');return;}
        if(row.autoEvolve&&row.evolved===0&&autoEvolveProtected(current,cat,buddyPokemonId(await readRetry(()=>api.getPlayer(Number(row.credentialId))))))throw Error('精灵保护状态已变化，取消自动进化');
        if(row.deferred){
          if(row.sequential){const planned=planPokemon(cat,current,resources,{...options,power:'keep',fastTargets:[],chargedTargets:[],secondTargets:[]});Object.assign(row,planned,{key:row.key,options:{...options,secondTargets:options.secondUnlockedOnly&&!Number(current.moveCharged2)?[]:options.secondTargets},deferred:false,verified:true,powerPlanned:false,fingerprint:fingerprint(current)});}
          else {const table=options.power==='keep'?[]:await powerTable(current);
          const planned=planPokemon(cat,current,resources,options,table);
          Object.assign(row,planned,{key:row.key,deferred:false,verified:true,fingerprint:fingerprint(current)});}
        }
        if(!row.verified){
          if(fingerprint(current)!==row.fingerprint)throw Error('预览后精灵的等级、形态或技能已变化，请重新预览');
          row.verified=true;
        }
        if(stopRequested)break;
        if(row.evolved>=row.path.length&&!evolutionGoalReached(cat,current,options)){
          await finishRow(job,row,row.confirmedActions>0||row.evolved>0?'partial':'skipped',`未到目标进化阶段，已停止后续强化和技能${row.reason?'；'+row.reason:''}`);return;
        }
        let action;
        if(row.sequential&&row.evolved>=row.path.length&&!row.powerPlanned){
          row.powerPlanned=true;row.target.level=current.level;
          if(options.power!=='keep')try{
            const table=await powerTable(current);
            const power=selectPower(cat,current,candyResources(resources,options,row.spent),options,table,row.spent);
            if(options.power==='level'&&power.level<options.targetLevel&&!options.partial)throw Error(power.reason||'资源不足以达到指定等级');
            if(row.goalSlot){const requested=requestedGoalLevel(cat,options,resources.playerLevel),entry=table?.find(e=>Number(e.number_of_upgrades)===(requested-current.level)*2);if(entry)row.powerRemainingCost={dust:Number(entry.total_stardust_cost),candy:Number(entry.total_candy_cost),xl:Number(entry.total_xl_candy_cost||0),items:{}};}
            row.target.level=power.level;row.power=power;row.powerFingerprint=fingerprint(current);row.reason=[row.reason,power.reason].filter(Boolean).join('；');
          }catch(e){if(recoverable(e)||[401,403].includes(Number(e.status))){row.powerPlanned=false;throw e;}row.reason=[row.reason,'强化：'+e.message].filter(Boolean).join('；');}
        }
        if(row.evolved<row.path.length){
          const expected=row.evolved?{speciesId:row.path[row.evolved-1].target_dex_id,form:row.path[row.evolved-1].target_form}:row.original;
          if(current.speciesId!==expected.speciesId || !trainingFormMatches(cat,current.speciesId,current.form,expected.form))throw Error('当前进化阶段与已确认计划不一致，请重新预览');
          const branch=row.path[row.evolved],block=evolutionBlock(cat,current,branch);if(block)throw Error(block);
          const cost=evolutionCost(cat,current,branch),reason=canSpend(cost,candyResources(resources,options,row.spent),options,row.spent);if(reason)throw Error(reason);
          action={kind:'evolve',branch,cost};
        }else if(options.power!=='keep'&&current.level<row.target.level){
          const table=row.sequential&&row.power&&row.power.level===row.target.level&&row.powerFingerprint===fingerprint(current)?null:await powerTable(current);
          const power=table===null?row.power:selectPower(cat,current,candyResources(resources,options,row.spent),options,table,row.spent,row.target.level);
          if(power.level<row.target.level&&!options.partial)throw Error(power.reason||'资源变化，已停止强化');
          if(power.upgrades){const blocked=canSpend(power.cost,candyResources(resources,options,row.spent),options,row.spent);if(blocked)throw Error(blocked);action={kind:'power',...power};}
          else {row.target.level=current.level;row.reason=[row.reason,power.reason].filter(Boolean).join('；');}
        }
        if(!action){
          if(current.speciesId!==row.target.speciesId || !trainingFormMatches(cat,current.speciesId,current.form,row.target.form))throw Error('精灵形态与确认目标已不一致，请重新预览');
          if(!row.sequential&&((row.options??options).fastTargets.length&&!Number(current.moveFast) || (row.options??options).chargedTargets.length&&!Number(current.moveCharged1)))throw Error('未读到当前技能，已停止使用学习器');
          if(row.sequential){
            row.skillIssues??={};
            for(const [key,label]of [['fastTargets','Fast'],['chargedTargets','Charge 1'],['secondTargets','Charge 2']]){
              if(row.skillIssues[key])continue;
              try{const field={fastTargets:'moveFast',chargedTargets:'moveCharged1',secondTargets:'moveCharged2'}[key];if(row.options[key].length&&!Number(current[field]))throw Error('未读到当前技能或技能槽未解锁');action=tmStep(cat,current,{...row.options,fastTargets:[],chargedTargets:[],secondTargets:[],[key]:row.options[key]},row.used,resources.items);}catch(e){row.skillIssues[key]=`${label}：${e.message}`;log(job,'技能步骤跳过：'+row.skillIssues[key],row,'warning');}
              if(action)break;
            }
          }else action=tmStep(cat,current,row.options??options,row.used,resources.items);
          if(!action && options.changeForm && !row.reason && !Object.keys(row.skillIssues||{}).length && currentForm(current)!==options.changeForm){
            // Refresh only for a form write. Bind both instances from this account's same box.
            const candyFailed=job.rows.some(prior=>prior.smartAction&&prior.credentialId===row.credentialId&&
              prior.original?.familyId===current.familyId&&!prior.smartDone&&prior.state!=='done');
            if(candyFailed){await finishRow(job,row,'partial','本号先前给糖未完成，已跳过改变形态');return;}
            const live=await fresh(row.credentialId,[row.key]);
            const subject=getRow(live,current.key);
            const baseline=currentForm(current)==null?{...current,form:subject.form}:current;
            if(fingerprint(subject)!==fingerprint(baseline))throw Error('精灵在执行前发生变化，已停止改变形态');
            if(currentForm(subject)===options.changeForm){await finishRow(job,row,'done','最新库存已确认目标形态');return;}
            const used=new Set(job.rows.filter(r=>r.credentialId===row.credentialId&&r.formPartnerId).map(r=>r.formPartnerId));
            const planned=formPlan(subject,live.snapshot.pokemon,options,used);
            if(planned.reason){row.formIssue=planned.reason;await finishRow(job,row,row.confirmedActions?'partial':'skipped',planned.reason);return;}
            const cost=emptyCost(),rule=formRule(options.changeForm,current.speciesId);
            if(rule.partner||[2576,2578].includes(rule.target)){
              cost.candy=30;
              const balances=trainingResources(live.inventory,live.player,subject);
              const blocked=canSpend(cost,balances,options,row.spent);
              const partnerCandy=planned.partner?trainingResources(live.inventory,live.player,planned.partner).candy:null;
              if(blocked || planned.partner&&partnerCandy!=null&&partnerCandy<30){
                row.formIssue=balances.candy!=null&&balances.candy<30?'本体同族糖不足：需要 30，现有 '+balances.candy:blocked||(rule.partnerName+'同族糖不足：需要 30，现有 '+partnerCandy);
                await finishRow(job,row,row.confirmedActions?'partial':'skipped','跳过改变形态：'+row.formIssue);return;
              }
            }
            action={...planned.action,cost};
          }
          if(!action){const reason=[row.reason,...Object.values(row.skillIssues||{})].filter(Boolean).join('；');await finishRow(job,row,reason?'partial':'done',reason?`已完成可执行步骤；${reason}`:'目标已达成');return;}
        }
        if(action.kind!=='tm'&&action.kind!=='form')action=candyConversion(action.cost,resources,options,row.spent)||action;
        if(stopRequested)break;
        confirmed=await submit(job,row,action,current);
      }
    });
  }
  async function observePending(job){
    const p=job.pending,row=job.rows[job.index];
    if(!row||row.key!==p.key)throw Error('待核对请求与培养记录不一致，请人工核对');
    try{
      if(job.options.execution==='rotation')await ensureOnline(row.credentialId);
      await withCandyAccount(row.credentialId,async()=>{
        if(p.companion){
          await confirmPair(job,await fresh(row.credentialId,[row.key,p.companion.key]));
          job.state='running';await save(job);return;
        }
        const {current}=await readback(job,row);p.checkedAt=now();p.current=current;
        if(succeeded(p.action,p.before,current,p.beforeResources,row.resources,job.catalog)){
          recordConfirmed(job,row,p.action,p.before,current);job.pending=null;job.state='running';log(job,'值守已核对本步结果，继续剩余培养');await save(job);
        }else if(!await retryLater(job,Error('库存尚未能确认本次请求结果'),'verify')){job.state='review';await save(job);}
      });
    }catch(e){
      if([401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
      p.checkedAt=now();p.readError=e.message;
      if(!await retryLater(job,e,'verify')){job.state='review';log(job,'请求结果仍待核对：'+e.message);await save(job);}
    }
  }
  async function tick(){
    if(active||previewing)return;active=true;recentInventory=null;
    let job,owner,locked=false;
    try{
      job=await read(TRAINING_KEY);if(!job||!ACTIVE.has(job.state))return;
      needsPlayer=job.selection?.autoEvolve||job.options.power!=='keep'||(job.goals||job.smart?.smart?.batch?.goals||[]).some(g=>g.options.power!=='keep')||!!(job.smart&&!job.smart.smart.batch);
      if(job.recovery&&now()<job.recovery.nextAt){await wake(Math.max(500,job.recovery.nextAt-now()));return;}
      if(job.pending&&!job.options.unattended){await parkAccount(job,Error(job.pending.error||job.pending.readError||'上一次提交结果未确认，未开启自动读取'),'verify');return;}
      owner=TRAINING_OWNER;
      try{await lock.acquireOperation({owner,kind:'training',label:'精灵培养'});locked=true;}catch(e){job.state='waiting';log(job,e.message);await save(job);await wake(10000);return;}
      if(job.recovery?.phase==='cleanup'){
        try{await sessions.release();}catch(e){await handleCleanupBlock(job,e,(await sessions.status())?.cid||job.recovery.cid);return;}
        job.recovery=null;job.retryCounter=null;
      }
      interruptCapture();heartbeat(true);stopRequested=!!job.stopRequested||await read(STOP_KEY)===job.id;job.state='running';await save(job);
      if(job.pending&&!stopRequested){await observePending(job);if(job.pending){if(job.state==='review')await parkAccount(job,Error(job.pending.readError||job.pending.error||'只读核对后结果仍不确定'),'verify');return;}}
      for(;!stopRequested&&job.state==='running';){
        if(job.index>=job.rows.length){if(!job.selection||!await nextCandidate(job))break;}
        const row=job.rows[job.index];if(row.state==='skipped'){job.index++;continue;}
        row.state='running';row.startedAt??=now();row.phase='读取最新背包';await save(job);
        try{
          const justSelected=recentInventory?.cid===String(row.credentialId)&&
            cacheValid(row.credentialId);
          if(job.options.execution==='rotation'&&!justSelected)await ensureOnline(row.credentialId);
          if(!stopRequested)await executeRow(job,row);
        }catch(e){
          if(stopRequested||job.stopRequested)break;
          if(e.cleanupCid){await handleCleanupBlock(job,e,e.cleanupCid);break;}
          const phase=job.pending?'verify':'read';
          if(await retryLater(job,e,phase))break;
          if(job.pending||recoverable(e)||e.code==='TRAINING_SESSION_REVIEW'||e.code==='TRAINING_UNCERTAIN_PREVIOUS'||[401,403].includes(Number(e.status))) {
            await parkAccount(job,e,phase);break;
          }
          if(row.lastRejected){
            job.accountIssues??=[];job.accountIssues.push(issueFor(job,String(row.credentialId),'read',e,now()));
          }
          await finishRow(job,row,row.deferred?'skipped':'failed',e.message);
        }
      }
      if(job.state==='review'&&job.pending&&!stopRequested)await parkAccount(job,Error(job.pending.readError||job.pending.error||'只读核对后结果仍不确定'),'verify');
      if(stopRequested){job.state=job.pending?'review':'paused';job.stopRequested=true;job.recovery=null;log(job,job.pending?'已停止自动恢复，保留待核对请求':'已停止后续操作；已发出的请求已完成核对');}
      else if(job.state==='running'&&!job.pending&&job.index>=job.rows.length&&(!job.selection||job.accountIndex>=job.selection.accountIds.length)){job.recovery=null;job.state='done';log(job,'培养队列已结束');}
      await save(job);
    }catch(e){
      if(job&&!stopRequested&&!job.stopRequested){
        if(e.cleanupCid){await handleCleanupBlock(job,e,e.cleanupCid);return;}
        const phase=job.pending?'verify':job.recovery?.phase==='cleanup'?'cleanup':'read';
        if(!await retryLater(job,e,phase)&&!await parkAccount(job,e,phase)){
          job.state=job.pending?'review':'paused';job.recovery=null;log(job,e.message);await save(job);
        }
      }
    }
    finally{try{if(owner&&locked){
      try{await flushCandy();}catch(e){if(job)log(job,'仓库摘要保存失败：'+e.message);}
      const retain=(!stopRequested&&!job.stopRequested)&&(job?.state==='waiting'&&job.recovery&&!job.recovery.releaseSlot||job?.state==='paused'&&job.accountIssues?.some(i=>i.outcome==='session'&&!i.resolvedAt));
      if(!retain)try{await sessions.release();}catch(e){
        if(job&&!stopRequested&&!job.stopRequested){
          const owned=await sessions.status();
          if(owned)await handleCleanupBlock(job,e,owned.cid);
        }
      }
      if(!await sessions.status())await lock.releaseOperation(owner);}}finally{heartbeat(false);active=false;needsPlayer=true;if(job)emit({evt:'trainingProgress',job:publicJob(job)});}}
  }
  async function stop({preemptName}={}){stopRequested=true;return serial(async()=>{const job=await read(TRAINING_KEY);if(!job)return null;if(preemptName)preemptedJob={id:job.id,by:preemptName,at:now()};await storage.set({[STOP_KEY]:job.id});job.stopRequested=true;job.recovery=null;if(!active&&ACTIVE.has(job.state))job.state=job.pending?'review':'paused';log(job,active?'停止后续操作，正在核对已提交请求':'培养已暂停，值守不会自动重启');await save(job);
    if(!active&&await sessions.status()&&!active){previewing=true;try{await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'停止培养会话'});try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}catch(e){log(job,'已停止培养，会话待清理：'+e.message);await save(job);}finally{previewing=false;}}
    return publicJob(job);});}
  async function reconcile(){return serial(async()=>{
    if(active||previewing)throw Error('仍在处理当前请求，请等待');previewing=true;try{const job=await read(TRAINING_KEY);if(!job?.pending)return publicJob(job);
    const row=job.rows[job.index],owner=TRAINING_OWNER;await lock.acquireOperation({owner,kind:'training',label:'培养结果核对'});interruptCapture();
    try{if(job.options.execution==='rotation')await ensureOnline(row.credentialId);await withCandyAccount(row.credentialId,async()=>{const p=job.pending;if(p.companion){
      try{await confirmPair(job,await fresh(row.credentialId,[row.key,p.companion.key]));job.state='paused';}
      catch(e){p.checkedAt=now();p.readError=e.message;log(job,'两只进化仍未能完整对应：'+e.message);}
      await save(job);return;
    }let current;try{({current}=await readback(job,row));}catch(e){p.checkedAt=now();p.readError=e.message;log(job,'已重新核对，仍未找到可唯一对应的结果：'+e.message);await save(job);return;}
      if(succeeded(p.action,p.before,current,p.beforeResources,row.resources,job.catalog)){recordConfirmed(job,row,p.action,p.before,current);job.pending=null;job.state='paused';log(job,'已核对到本步结果，可继续剩余计划');}
      else {p.checkedAt=now();p.current=current;log(job,'已读取最新库存，仍无法证明本次请求结果。请在 LPM 核对后结束此计划，再建立新预览');}
      await save(job);});return publicJob(job);
    }finally{try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(owner);}}
    }finally{previewing=false;}
  });}
  async function inspectIssue({id}={}){
    return serial(async()=>{
      if(active||previewing)throw Error('本账号仍在运行，请稍后再查');
      const job=await read(TRAINING_KEY),issue=job?.accountIssues?.find(i=>i.id===id);
      if(!issue||issue.resolvedAt)return;
      previewing=true;
      let held=false;
      try{
        await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'重查培养记录'});held=true;
        if(issue.outcome==='session'){
          await sessions.release();
          if(await sessions.status())throw Error('仍未确认下线');
          issue.resolvedAt=now();if(job.state==='paused'&&!job.stopRequested){job.state='queued';await wake(1);}
        }else if(issue.outcome==='unknown'&&issue.intent){
          const pending=[issue.intent,issue.intent.companion].filter(i=>i&&!i.rejected&&i.phase!=='not-sent');
          if(job.options.execution==='rotation')await ensureOnline(issue.cid);
          await withCandyAccount(issue.cid,async()=>{
            const data=await fresh(issue.cid,pending.map(i=>i.key)),results=[],ids=new Set();
            for(const intent of pending){
              const row=job.rows.find(r=>r.key===intent.key);
              if(!row)throw Error('缺少原精灵记录，保留未知结果');
              const mon=intent.action.kind==='evolve'?pairResult(data.snapshot.pokemon,intent,job.catalog):getRow(data,intent.before.key);
              const resources=trainingResources(data.inventory,data.player,mon);
              if(ids.has(mon.instanceId)||!succeeded(intent.action,intent.before,mon,intent.beforeResources,resources,job.catalog))throw Error('库存仍不足以证明原操作，未发送消耗请求');
              results.push({row,intent,mon,resources});ids.add(mon.instanceId);
            }
            for(const {row,intent,mon,resources} of results){
              recordConfirmed(job,row,intent.action,intent.before,mon);row.current=mon;row.resources=resources;
              row.state='partial';row.message='已确认这一笔消耗；未追加执行其他步骤';row.phase='核对完成';
            }
            issue.resolvedAt=now();
            // Persist the proof before releasing the historical same-debit guard.
            await save(job);
            const resolvedIds=new Set(pending.map(i=>i.id)),kept=(await read(unknownKey(issue.cid))||[]).filter(i=>!resolvedIds.has(i.id));
            await storage.set({[unknownKey(issue.cid)]:kept});unknownByCid.delete(issue.cid);
          });
        }
        issue.lastCheckedAt=now();delete issue.checkError;
      }catch(e){issue.lastCheckedAt=now();issue.checkError=e.message;}
      finally{
        if(held)try{await sessions.release();}catch(e){
          issue.checkError=e.message;const owned=await sessions.status();
          if(owned&&!job.accountIssues.some(i=>i.cid===String(owned.cid)&&i.outcome==='session'&&!i.resolvedAt)){
            const sessionIssue=issueFor(job,String(owned.cid),'cleanup',e,now());job.accountIssues.push(sessionIssue);
          }
        }
        try{await save(job);if(held&&!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}finally{previewing=false;}
      }
    });
  }
  async function preempt(name){
    const current=await status();if(!current&&!await sessions.status())return false;
    if(!current?.stopRequested)await stop({preemptName:name});
    if(active||previewing)return true;
    return serial(async()=>{
      const job=await read(TRAINING_KEY);
      if(job&&!job.preempted){job.preempted={by:name,at:now()};job.stopRequested=true;job.recovery=null;log(job,'被预约「'+name+'」抢断：未完成部分保留记录，不自动续跑');await save(job);}
      // Unknown debit remains a blocker. Only explicit manual reconciliation can
      // resolve ambiguity; the reservation must never replay the spending step.
      if(job?.pending)return true;
      if(await sessions.status()){
        previewing=true;try{await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'预约接手前清理培养会话'});try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}finally{previewing=false;}
      }
      return !!await sessions.status();
    });
  }
  async function resume(){return serial(async()=>{const job=await read(TRAINING_KEY);if(!job||!['paused','waiting'].includes(job.state)||job.pending)throw Error('请先核对未完成请求');await storage.set({[STOP_KEY]:null});job.stopRequested=false;job.recovery=null;job.state='queued';stopRequested=false;log(job,'继续剩余培养计划，执行前会读取当前资源');await save(job);await wake(500);return publicJob(job);});}
  async function closeReviewed({acknowledge=false}={}){return serial(async()=>{const job=await read(TRAINING_KEY);if(active||previewing||!job||!['review','waiting'].includes(job.state)||!job.pending?.checkedAt||!acknowledge)throw Error('请先重新读取并人工核对结果');previewing=true;try{job.state='closed';job.recovery=null;job.closedIntent=job.pending;job.pending=null;log(job,'已人工核对并结束本计划；不会继续或重发');await save(job);return publicJob(job);}finally{previewing=false;}});}
  async function recover(){if(active)return;const job=await read(TRAINING_KEY);if(!job||!ACTIVE.has(job.state))return;if(job.recovery?.nextAt>now()){await wake(job.recovery.nextAt-now());return;}if(!await retryLater(job,readIssue('应用已重新启动，从保存的断点恢复'),job.pending?'verify':'read')){job.state=job.pending?'review':'paused';job.recovery=null;log(job,'应用已重新启动，培养保留在断点；核对后可继续');await save(job);}if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}
  async function refreshMetadata(){
    if(ACTIVE.has((await read(TRAINING_KEY))?.state))throw Error('请在培养结束后更新资料');
    const base=await catalog(),data=await api.trainingMetadata();
    if(Object.keys(data?.pokemon??{}).length<500||Object.keys(data?.moves??{}).length<100||!data.evolution_branches)throw Error('资料响应不完整，继续使用原有版本');
    for(const [id,m] of Object.entries(data.moves))Object.assign(m,{nameEn:m.name,nameZh:base.moves[id]?.nameZh||''});
    for(const [id,p] of Object.entries(data.pokemon))p.nameZh=base.pokemon[id]?.nameZh||'';
    const next={version:new Date(now()).toISOString(),pokemon:data.pokemon,moves:data.moves,branches:data.evolution_branches,fetchedAt:new Date(now()).toISOString()};
    await storage.set({[CATALOG_KEY]:next});catalogPromise=Promise.resolve({...base,...next});return {version:next.version};
  }
  async function cleanup(args={}){return serial(async()=>{if(active||previewing)throw Error('仍在处理培养请求，请等待');previewing=true;try{await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'培养会话清理'});try{await sessions.release(args);}finally{if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}return status();}finally{previewing=false;}});}
  async function clearRecords({jobId,endPaused=false}={}){return serial(async()=>{
    if(active||previewing)throw Error('培养仍在处理，暂时不能清空；可使用“只看后续记录”');
    const job=await read(TRAINING_KEY);
    if(job&&job.id!==jobId)throw Error('记录已更新，请刷新后重试');
    if(job?.pending)throw Error('还有待核对的消耗请求，请先核对结果，不能清空');
    if(await sessions.status())throw Error('培养会话尚未清理，请先清理会话');
    if(job&&!['done','closed'].includes(job.state)&&!(job.state==='paused'&&endPaused===true))throw Error('请先停止培养，再结束暂停计划并清空记录');
    if(active||previewing)throw Error('培养仍在处理，请稍后再清空');
    await storage.set({[TRAINING_KEY]:null,[PREVIEW_KEY]:null,[STOP_KEY]:null});seeded.clear();inventoryIds.clear();emit({evt:'trainingProgress',job:null});return null;
  });}
  async function status(){const job=publicJob(await read(TRAINING_KEY)),session=await sessions.status();return job?{...job,session}:session?{state:'paused',rows:[],createdAt:session.at,session,message:'培养会话待清理',log:[]}:null;}
  return {catalog,preview,start,queue,readAccounts,cancelRead,tick,stop,resume,reconcile,closeReviewed,recover,refreshMetadata,
    status,inspectIssue,cleanup,clearRecords,preempt,cancelNow:()=>{stopRequested=true;hardCancelled=true;recentInventory=null;},inFlight:()=>active||previewing,busy:async()=>active||previewing||!!await sessions.status()||!!(await read(TRAINING_KEY))?.pending||ACTIVE.has((await read(TRAINING_KEY))?.state)};
}


