import {autoEvolveOptions,autoEvolutionCandidates,autoEvolveProtected,buddyPokemonId} from './auto_evolve.js';
import {smartCandyOptions,planSmartCandy} from './smart_candy.js';
import {candyAmount,normalizeCandyConfig,validateCandyConfig} from './fleet_candy.js';
import {normalizeTrainingGoals,allocateGoalSlots,assignGoalCandidates,describeGoalSlot,goalDescription,evolutionRequirement,requestedGoalLevel,maxTypeMatches} from './training_goals.js';
import {isMaxTrainingPokemon,trainingSelection,rankedTrainingCandidates,trainingGoalReached} from './training_selection.js';
import {resolveEvolvedPokemon,evolutionResponseId} from './training_identity.js';
import {assertPokemonInstance, ONLINE_STATUSES, TASK_TERMINAL_STATUSES} from './api.js';
import {normalizeInventorySnapshot,normalizePokemon} from './inventory_normalize.js';
import {createTrainingSessions,TRAINING_OWNER} from './training_sessions.js';
import {withCandyAccount} from './candy_guard.js';
import {speciesLabel,moveLabel,evolutionGoalReached,trainingFormMatches,trainingOptions,planPokemon,candyResources,candyConversion,selectPower,tmStep,evolutionBlock,evolutionCost,canSpend,addCost,subtractCost} from './training_plan.js';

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
  getSharedCatalog,claimAccount=async()=>false,withSmartBudget=async(job,fn)=>fn(Object.fromEntries([['regular',1301],['xl',1302]].map(([type,id])=>[type,job.rows.filter(r=>r.smartAction?.itemId===id).reduce((n,r)=>n+r.smartAction.count,0)]))),
  isProtected=async()=>false,interruptCapture=()=>{},emit=()=>{},wake=async()=>{},heartbeat=()=>{},delay=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now()}) {
  let preemptedJob=null,hardCancelled=false;
  let active=false,previewing=false,stopRequested=false,catalogPromise=null,control=Promise.resolve();
  const inventoryIds=new Map(),seeded=new Map();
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
  const sessions=createTrainingSessions({api,storage,isProtected,delay,now});
  const serial=fn=>{const p=control.then(fn,fn);control=p.catch(()=>{});return p;};
  const read=async key=>(await storage.get(key))[key];
  async function save(job){if(stopRequested&&active){job.stopRequested=true;job.recovery=null;}if(preemptedJob?.id===job.id&&!job.preempted){job.preempted={by:preemptedJob.by,at:preemptedJob.at};log(job,'被预约「'+preemptedJob.by+'」抢断：未完成部分保留记录，不自动续跑');}job.updatedAt=now();if(['done','closed'].includes(job.state))job.finishedAt??=job.updatedAt;await storage.set({[TRAINING_KEY]:job});emit({evt:'trainingProgress',job:publicJob(job)});if(ACTIVE.has(job.state))await wake(job.recovery?Math.max(500,job.recovery.nextAt-now()):30000);}
  function publicJob(job){if(!job)return null;const {catalog,maxReference,...rest}=job;
    const stopping=!!(stopRequested||job.stopRequested)&&active;
    return {...rest,pausePending:stopping,...(stopping?{stopRequested:true,message:job.pending?'暂停已收到：不再提交新步骤；正在等待已提交请求返回并核对结果，请勿重复点击。':'暂停已收到：不再开始新步骤；正在等待当前读取／上下线请求结束并清理培养会话。'}:{})};}
  const readIssue=message=>Object.assign(Error(message),{code:'TRAINING_READ_STATE'});
  const recoverable=e=>!!e?.transport||e?.name==='TimeoutError'||Number(e?.status)===429||Number(e?.status)>=500||['TRAINING_READ_STATE','TRAINING_SESSION_PENDING','TRAINING_OFFLINE','TRAINING_BUSY'].includes(e?.code);
  async function retryLater(job,error,phase='read'){
    if(!job.options?.unattended||stopRequested||job.stopRequested||await read(STOP_KEY)===job.id)return false;
    if(phase!=='verify'&&!recoverable(error))return false;
    const attempt=(job.recovery?.attempt||0)+1,ms=Math.min(60000,5000*2**Math.min(attempt-1,4));
    job.recovery={attempt,nextAt:now()+ms,phase,reason:error?.message||String(error)};job.state='waiting';delete job.finishedAt;
    log(job,`值守恢复：${job.recovery.reason}；${ms/1000} 秒后第 ${attempt} 次${phase==='verify'?'核对结果（不重发消耗请求）':phase==='cleanup'?'清理会话':'重试读取'}`);
    await save(job);return true;
  }
  function log(job,text,row=null,kind='info'){
    job.logSequence=(job.logSequence??job.log?.length??0)+1;
    const entry={at:now(),sequence:job.logSequence,text:row?`CID ${row.credentialId} · ${row.name||row.key}：${text}`:text,kind,rowKey:row?.key};
    (job.log??=[]).push(entry);if(job.log.length>300)job.log.shift();job.message=entry.text;
    if(row){(row.events??=[]).push({...entry,text});if(row.events.length>100)row.events.shift();}
  }
  const stepName=action=>action.kind==='evolve'?'进化':action.kind==='power'?'强化':action.kind==='candy'?'补充糖果':({fast:'Fast 技能',charged:'Charge 1 技能',second:'Charge 2 技能'}[action.slot]||'技能');
  function recordConfirmed(job,row,action,before,current){
    job.recovery=null;
    if(row.smartAction&&action.kind==='candy')row.smartDone=true;
    if(action.kind==='power'&&row.powerRemainingCost){for(const key of ['dust','candy','xl'])row.powerRemainingCost[key]=Math.max(0,row.powerRemainingCost[key]-(action.cost[key]||0));}
    row.confirmedActions=(row.confirmedActions||0)+1;row.confirmedSpent=addCost(row.confirmedSpent||emptyCost(),action.cost);row.phase=stepName(action)+'已完成';
    let text;
    if(action.kind==='evolve'){row.evolved++;text=`进化完成：${speciesLabel(job.catalog,before.speciesId,before.form)} → ${speciesLabel(job.catalog,current.speciesId,current.form)}`;}
    else if(action.kind==='power')text=`强化完成：Lv.${before.level} → ${current.level} · CP ${before.cp} → ${current.cp}`;
    else if(action.kind==='candy')text=`已补充${action.resource==='xl'?' XL ':''}糖果 ${action.count} 个`;
    else {const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];text=`${stepName(action)}：${moveLabel(job.catalog,before[field])} → ${moveLabel(job.catalog,current[field])}`;}
    log(job,text,row,'confirmed');
  }
  async function catalog(){if(getSharedCatalog)return getSharedCatalog();return catalogPromise??=(async()=>{const base=await loadCatalog(),saved=await read(CATALOG_KEY);return saved?.pokemon&&saved?.moves?{...base,...saved}:base;})();}
  async function readRetry(fn){for(let n=0;;n++){try{return await fn();}catch(e){if(n>=2||![429,502,503,504].includes(Number(e?.status)))throw e;for(let left=Math.min(60000,Math.max(2000*2**n,e.retryAfterMs||0));left>0&&!stopRequested;left-=200)await delay(Math.min(200,left));if(stopRequested)throw Error('培养已停止');}}}
  let lastOnline=null;
  async function ensureOnline(cid){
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
    const [inventory,pokemon]=await Promise.all([readRetry(()=>api.syncInventory(Number(cid),{noAuthRetry:true,timeoutMs:20000})),readRetry(()=>api.syncPokemon(Number(cid),{noAuthRetry:true,timeoutMs:20000}))]);
    const inv=unwrap(inventory),raw=unwrap(pokemon),rawRows=Array.isArray(raw)?raw:raw?.pokemon??raw?.pokemons??raw?.pokemon_box;
    if(!inv||!Array.isArray(inv.items)||!Array.isArray(rawRows))throw readIssue('库存读取不完整，保留原背包并等待重读');
    const player=inv.player_level!=null||!needsPlayer?{level:inv.player_level,stardust:inv.stardust}:
      await readRetry(()=>api.getPlayer(Number(cid),{noAuthRetry:true,timeoutMs:15000}));
    const snapshot=normalizeInventorySnapshot({credential:{id:cid},inventory,pokemon,player,capturedAt:now()});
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
  const hasGoal=o=>o.evolve!=='keep'||o.power!=='keep'||o.fastTargets.length||o.chargedTargets.length||o.secondTargets.length;
  async function ruleJob(input,optionsInput,goalInputs,smart){
    const selection=trainingSelection(input),options=trainingOptions(input.autoEvolve?autoEvolveOptions(optionsInput):optionsInput),cat=await catalog();
    if(selection.autoEvolve){selection.policy='iv';selection.perAccount=1;smart=null;goalInputs=null;}
    if(!smart&&!goalInputs&&!hasGoal(options))throw Error('请设置进化、强化或目标技能');
    if(!cat.pokemon?.[selection.speciesId])throw Error('精灵种类不在当前资料中');
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options,catalog:cat,metadataVersion:cat.version,selection,accountIndex:0,completed:{},attempted:{},accountResults:[],index:0,rows:[],log:[],pending:null};
    if(smart){job.smart=normalizeCandyConfig({...smart,...smart.smart?.batch?Object.fromEntries(['regular','xl'].map(t=>[t,{...smart[t],budget:smart[t]?.budget??1000000}])):{},strategy:'smart',enabled:true,preview:false});if(smart.smart?.batch)for(const t of ['regular','xl'])if(smart[t]?.budget==null)job.smart[t].budget=Number.MAX_SAFE_INTEGER;validateCandyConfig(job.smart);job.smart.smart=smartCandyOptions(smart.smart);if(smart.smart?.batch?.goals?.length)normalizeTrainingGoals(smart.smart.batch.goals,selection,options,cat,60);job.maxReference=smart.smart?.batch?null:await loadMaxReference();job.smartAccounts={};job.goalReports=[];}
    if(goalInputs){job.goals=normalizeTrainingGoals(goalInputs,selection,options,cat,60);job.goalReports=[];}
    await storage.set({[STOP_KEY]:null});stopRequested=false;log(job,'按最新背包动态选择：跳过已达标或不适用精灵，自动补选下一只');await save(job);await wake(500);return publicJob(job);
  }
  async function ensureCandidateSession(job,cid){
    if(job.options.execution!=='rotation')return;
    if(cacheValid(cid))return;
    await ensureOnline(cid);
  }
  async function nextCandidate(job){
    do {
      if(await nextAssignedCandidate(job))return true;
      if(stopRequested||job.state!=='running'||job.pending||job.accountIndex<job.selection.accountIds.length)return false;
      await flushCandy();
    }while(!stopRequested&&await claimAccount(job));
    return false;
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
        if(selection.autoEvolve)log(job,`CID ${cid}：自动进化 · 耗糖 ${mon.autoCandy} · IV ${mon.iv??'?'} · CP ${mon.cp??'?'}`);
        seeded.set(mon.key,data);log(job,`CID ${cid}：从最新背包选择 ${mon.name} · ID …${mon.instanceId.slice(-8)}`);await save(job);return true;
      }catch(e){
        if(recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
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
        const prepare=async committed=>{
        const amounts=Object.fromEntries(['regular','xl'].map((type,i)=>[type,candyAmount(Number(data.snapshot.items[1301+i]||0),job.smart[type],job.smart[type].budget)]));
        // Budget is reserved by persisted rows, including uncertain submissions.
        for(const [type,itemId]of [['regular',1301],['xl',1302]])amounts[type]=Math.min(amounts[type],Math.max(0,job.smart[type].budget-committed[type]));
        const plan=planSmartCandy({catalog:job.catalog,reference:job.maxReference,rows:data.snapshot.pokemon,inventory:data.inventory,config:{...job.smart.smart,clearTypes:['regular','xl'].filter(t=>job.smart[t].enabled&&job.smart[t].mode==='all')},amounts,limits:Object.fromEntries(['regular','xl'].map(t=>[t,{...job.smart[t],budget:Math.max(0,job.smart[t].budget-committed[t])}]))});
        const goals=plan.explicitGoals||plan.candidates.map(c=>({candidateKeys:[c.mon.key],selection:{...job.selection,speciesId:c.mon.speciesId,form:c.mon.form,policy:'attack',perAccount:1,nonShinyOnly:job.smart.smart.nonShiny,maxOnly:true,preferAdvanced:true},quantity:1,maxType:c.kind,options:{...job.options,evolve:'target',targetDex:c.target.dex,targetForm:c.target.form,power:'level',targetLevel:job.smart.smart.targetLevel,partial:true,useRareCandy:false,useRareXL:false,allowCandy:true,allowXL:true,fastTargets:c.fastTargets,chargedTargets:[],secondTargets:[],secondUnlockedOnly:true}}));
        const grouped=new Map();for(const g of plan.explicitGoals?[]:goals){const k=JSON.stringify([g.selection.speciesId,g.selection.form,g.options.targetDex,g.options.targetForm,g.maxType,g.options.fastTargets]);if(grouped.has(k)){grouped.get(k).selection.perAccount++;grouped.get(k).candidateKeys.push(...g.candidateKeys);}else grouped.set(k,g);}
        if(plan.explicitGoals){grouped.clear();plan.explicitGoals.forEach((g,i)=>grouped.set(i,g));}
        job.smartAccounts[cid]={prepared:true,referenceVersion:plan.referenceVersion,typeOrder:plan.typeOrder,actions:plan.actions,goals:[...grouped.values()],skipped:plan.skipped,diagnostics:plan.diagnostics};
        for(const a of plan.actions){const mon=data.snapshot.pokemon.find(r=>r.speciesId===a.speciesId&&r.familyId===a.familyId&&(!a.instanceId||r.instanceId===a.instanceId)&&(a.reserve||(r.dynamax===1||r.gigantamax===1)&&(!job.smart.smart.nonShiny||r.shiny===0)));if(!mon)continue;
          job.rows.push({key:mon.key+':candy:'+crypto.randomUUID(),credentialId:cid,instanceId:mon.instanceId,name:a.name,original:mon,smartAction:a,smartDone:false,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,goalSelection:a.selection||{maxOnly:!a.reserve,nonShinyOnly:!a.reserve&&job.smart.smart.nonShiny},goalMaxType:a.maxType||'any'});
        }
        log(job,`CID ${cid}：智能分配 ${plan.actions.reduce((n,a)=>n+a.count,0)} 个彩色糖果，共 ${plan.actions.length} 项；属性顺序 ${plan.priorityLabel}；资料 ${plan.referenceVersion}${plan.skipped.length?'；'+plan.skipped.join('；'):''}`);
        for(const t of ['regular','xl']){const ds=plan.diagnostics.allocations.filter(a=>a.type===t);log(job,`CID ${cid} · ${t==='xl'?'XL':'普通'}分配：`+(ds.map(a=>`${a.name}：已有 ${a.owned??'?'}，需 ${a.need}，缺 ${a.gap??'?'}，分配 ${a.count}（${a.reason}）`).join('；')||'无培养候选')+`；未分配 ${plan.diagnostics.remaining[t]}`);}
        await save(job);
        };
        if(['regular','xl'].some(t=>job.smart[t].enabled&&job.smart[t].budget<Number.MAX_SAFE_INTEGER))await withSmartBudget(job,prepare);
        else await prepare({regular:0,xl:0});
        if(job.index<job.rows.length)return true;
      }
      if(job.smart.smart.continueTraining&&job.smartAccounts[cid].goals.length){
        job.goals=normalizeTrainingGoals(job.smartAccounts[cid].goals,job.selection,job.options,job.catalog,60);
        if(await nextGoalCandidate(job,cid))return true;
      }else{const saved=job.smartAccounts[cid];job.accountResults.push({credentialId:cid,completed:job.rows.filter(r=>r.credentialId===cid&&r.smartDone).length,outcome:(!!job.smart.smart.batch&&saved.skipped.length>0)||job.rows.some(r=>r.credentialId===cid&&r.state!=='done')||Object.values(saved.diagnostics?.remaining||{}).some(n=>n>0)||['regular','xl'].some(t=>job.smart[t].enabled&&job.smart[t].mode==='all'&&saved.diagnostics?.stockAfterPlan?.[t]>0)?'partial':'done',reason:'糖果分配已结束；'+(saved.skipped.join('；')||'具体数量与去向见分配明细')});job.accountIndex++;await save(job);}
      }catch(e){if(recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;job.accountResults.push({credentialId:cid,completed:0,outcome:'skipped',reason:e.message});log(job,`CID ${cid}：智能分配跳过：${e.message}`);job.accountIndex++;await save(job);}
    }
    return false;
  }
  function goalReport(job,cid,data,allocation,complete=false){
    const history=job.rows.filter(r=>String(r.credentialId)===cid),used=new Set(allocation.used),playerLevel=data.snapshot.account.level;
    const slots=allocation.slots.map(slot=>{
      let mon=slot.mon,record=slot.record;
      if(!mon){mon=allocation.lists.get(slot.goal.id).find(r=>!used.has(r.key));if(mon)used.add(mon.key);}
      if(mon&&!record)record=history.find(r=>r.goalSlot===slot.id&&(r.current?.key===mon.key||r.key===mon.key));
      return describeGoalSlot(job.catalog,slot,mon,mon?trainingResources(data.inventory,data.player,mon):{},playerLevel,record);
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
          seeded.set(mon.key,data);log(job,`CID ${cid}：补足目标 ${slot.goal.id} 第 ${slot.ordinal} 只，从最新背包选择 ${mon.name} · ID …${mon.instanceId.slice(-8)}`);await save(job);return true;
        }
        const report=goalReport(job,cid,data,allocation,true),reason=`目标达标 ${report.attained} / ${report.target}；${report.missing?'未达标 '+report.missing+' 只，详见目标缺口报告':'本账号全部目标已满足'}`;
        job.accountResults.push({credentialId:cid,completed:job.completed[cid]||0,attained:report.attained,target:report.target,outcome:report.missing?'partial':'done',reason});log(job,`CID ${cid}：${reason}，继续下一个账号`);job.accountIndex++;await save(job);
      }catch(e){
        if(recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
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
    if(planned.path.length||options.power!=='keep')return '';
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
    }else if(action.kind==='evolve' && exactId && String(id)===intent.resultInstanceId &&
      (same || !snapshot.pokemon.some(p=>p.instanceId===String(id))) &&
      Number(receipt?.speciesId)===action.branch.target_dex_id && receipt.form!=null &&
      Number(receipt.cp)>0 && Number(receipt.moveFast)>0 && Number(receipt.moveCharged1)>0 &&
      (!before.moveCharged2 || Number(receipt.moveCharged2)>0)){
      patch={...result,id:String(id),pokemon_id:String(id),pokedex_id:receipt.speciesId,form:receipt.form,cp:receipt.cp,move_fast:receipt.moveFast,move_charged_1:receipt.moveCharged1,move_charged_2:receipt.moveCharged2??0,level:receipt.level??before.level};
    }
    let rows;
    if(patch){
      rows=rawRows.slice();
      rows[index]={...rawRows[index],...patch};
    }else{
      const box=unwrap(await api.syncPokemon(Number(cid),{noAuthRetry:true,timeoutMs:20000}));
      rows=Array.isArray(box)?box:box?.pokemon??box?.pokemons??box?.pokemon_box;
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
  async function submit(job,row,action,before){
    if(stopRequested)throw Error('培养已暂停，未提交新步骤');
    if(await isProtected(String(row.credentialId)))throw Error('账号已设为保留，已停止本号培养');
    const selection=row.goalSelection||job.selection;
    if(selection?.shinyOnly&&Number(before.shiny)!==1)throw Error('只培养闪光精灵，已跳过');
    if(selection?.nonShinyOnly&&before.shiny!==0&&before.shiny!==false)throw Error('仅培养非闪光精灵：当前精灵不符合筛选，已跳过');
    if(selection?.maxOnly&&!isMaxTrainingPokemon(before))throw Error('仅培养极巨化或超极巨化精灵：当前精灵不符合筛选，已跳过');
    if((row.goalSlot||row.smartAction?.selection)&&!maxTypeMatches(before,row.goalMaxType))throw Error('当前精灵已不符合目标极巨化类型，停止培养');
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
      else if(action.kind==='evolve')response=await api.evolvePokemon(Number(row.credentialId),row.instanceId,action.branch);
      else if(action.kind==='power')response=await api.powerUpPokemon(Number(row.credentialId),row.instanceId,action.upgrades,before.cp);
      else response=await api.useTrainingTM(Number(row.credentialId),row.instanceId,action.itemId,{secondSlot:action.slot==='second',targetMove:action.targetMove});
    }catch(e){error=e;}
    intent.resultInstanceId=action.kind==='evolve'?evolutionResponseId(response):null;
    intent.phase='responded';intent.responseStatus=response?.status??null;intent.error=error?.message??null;
    // Persist server acknowledgement before readback; a later read timeout cannot
    // cause this write to be replayed after restarting the application.
    await save(job);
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
    if(!error && response?.status==='SUCCESS' && !stopRequested){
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
    if(explicitReject){job.pending=null;row.lastRejected=true;row.fallbackRejectionAllowed=![401,403,429].includes(Number(error?.status));await save(job);throw Error(`LPM 未执行本步：${response?.status||error.message}。已停止此精灵的培养`);}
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
          if(!action){const reason=[row.reason,...Object.values(row.skillIssues||{})].filter(Boolean).join('；');await finishRow(job,row,reason?'partial':'done',reason?`已完成可执行步骤；${reason}`:'目标已达成');return;}
        }
        if(action.kind!=='tm')action=candyConversion(action.cost,resources,options,row.spent)||action;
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
      if(job.pending&&!job.options.unattended){job.state='review';log(job,'发现未核对的请求，已暂停；不会自动重发');await save(job);return;}
      owner=TRAINING_OWNER;
      try{await lock.acquireOperation({owner,kind:'training',label:'精灵培养'});locked=true;}catch(e){job.state='waiting';log(job,e.message);await save(job);await wake(10000);return;}
      if(job.recovery?.phase==='cleanup'){await sessions.release();job.recovery=null;}
      interruptCapture();heartbeat(true);stopRequested=!!job.stopRequested||await read(STOP_KEY)===job.id;job.state='running';await save(job);
      if(job.pending&&!stopRequested){await observePending(job);if(job.pending)return;}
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
          if(job.pending){if(!await retryLater(job,e,'verify')){job.state='review';log(job,'请求未核对，已暂停：'+e.message);await save(job);}break;}
          if(await retryLater(job,e))break;
          if(e.code==='TRAINING_SESSION_REVIEW'){job.state='paused';log(job,e.message);await save(job);break;}
          if(e.code==='TRAINING_BUSY'){job.state='waiting';log(job,e.message);await save(job);await wake(15000);break;}
          if([401,403].includes(Number(e.status)) || recoverable(e)){
            job.state='paused';log(job,'读取失败，保留断点：'+e.message);await save(job);break;
          }
          await finishRow(job,row,row.deferred?'skipped':'failed',e.message);
        }
      }
      if(stopRequested){job.state=job.pending?'review':'paused';job.stopRequested=true;job.recovery=null;log(job,job.pending?'已停止自动恢复，保留待核对请求':'已停止后续操作；已发出的请求已完成核对');}
      else if(job.state==='running'&&!job.pending&&job.index>=job.rows.length&&(!job.selection||job.accountIndex>=job.selection.accountIds.length)){job.recovery=null;job.state='done';log(job,'培养队列已结束');}
      await save(job);
    }catch(e){if(job&&!await retryLater(job,e,job.pending&&recoverable(e)?'verify':job.recovery?.phase==='cleanup'?'cleanup':'read')){job.state=job.pending?'review':e.code==='TRAINING_BUSY'?'waiting':'paused';job.recovery=null;log(job,e.message);await save(job);if(job.state==='waiting')await wake(15000);}}
    finally{try{if(owner&&locked){try{await flushCandy();}catch(e){if(job)log(job,'仓库摘要保存失败：'+e.message);}const retain=job?.state==='waiting'&&job.recovery&&job.recovery.phase!=='cleanup'&&!stopRequested&&!job.stopRequested;
      if(!retain)try{await sessions.release();}catch(e){if(job&&!await retryLater(job,e,'cleanup')){job.state=job.pending?'review':'paused';job.recovery=null;log(job,'轮换会话待清理：'+e.message);await save(job);}}
      if(!await sessions.status())await lock.releaseOperation(owner);}}finally{heartbeat(false);active=false;needsPlayer=true;if(job)emit({evt:'trainingProgress',job:publicJob(job)});}}
  }
  async function stop({preemptName}={}){stopRequested=true;return serial(async()=>{const job=await read(TRAINING_KEY);if(!job)return null;if(preemptName)preemptedJob={id:job.id,by:preemptName,at:now()};await storage.set({[STOP_KEY]:job.id});job.stopRequested=true;job.recovery=null;if(!active&&ACTIVE.has(job.state))job.state=job.pending?'review':'paused';log(job,active?'停止后续操作，正在核对已提交请求':'培养已暂停，值守不会自动重启');await save(job);
    if(!active&&await sessions.status()&&!active){previewing=true;try{await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'停止培养会话'});try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}catch(e){log(job,'已停止培养，会话待清理：'+e.message);await save(job);}finally{previewing=false;}}
    return publicJob(job);});}
  async function reconcile(){return serial(async()=>{
    if(active||previewing)throw Error('仍在处理当前请求，请等待');previewing=true;try{const job=await read(TRAINING_KEY);if(!job?.pending)return publicJob(job);
    const row=job.rows[job.index],owner=TRAINING_OWNER;await lock.acquireOperation({owner,kind:'training',label:'培养结果核对'});interruptCapture();
    try{if(job.options.execution==='rotation')await ensureOnline(row.credentialId);await withCandyAccount(row.credentialId,async()=>{const p=job.pending;let current;try{({current}=await readback(job,row));}catch(e){p.checkedAt=now();p.readError=e.message;log(job,'已重新核对，仍未找到可唯一对应的结果：'+e.message);await save(job);return;}
      if(succeeded(p.action,p.before,current,p.beforeResources,row.resources,job.catalog)){recordConfirmed(job,row,p.action,p.before,current);job.pending=null;job.state='paused';log(job,'已核对到本步结果，可继续剩余计划');}
      else {p.checkedAt=now();p.current=current;log(job,'已读取最新库存，仍无法证明本次请求结果。请在 LPM 核对后结束此计划，再建立新预览');}
      await save(job);});return publicJob(job);
    }finally{try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(owner);}}
    }finally{previewing=false;}
  });}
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
  async function recover(){if(active)return;const job=await read(TRAINING_KEY);if(!job||!ACTIVE.has(job.state))return;if(!await retryLater(job,readIssue('应用已重新启动，从保存的断点恢复'),job.pending?'verify':'read')){job.state=job.pending?'review':'paused';job.recovery=null;log(job,'应用已重新启动，培养保留在断点；核对后可继续');await save(job);}if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}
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
    status,cleanup,clearRecords,preempt,cancelNow:()=>{stopRequested=true;hardCancelled=true;recentInventory=null;},inFlight:()=>active||previewing,busy:async()=>active||previewing||!!await sessions.status()||!!(await read(TRAINING_KEY))?.pending||ACTIVE.has((await read(TRAINING_KEY))?.state)};
}


