import {isMaxTrainingPokemon,trainingSelection,rankedTrainingCandidates,trainingGoalReached} from './training_selection.js';
import {resolveEvolvedPokemon,evolutionResponseId} from './training_identity.js';
import {assertPokemonInstance, ONLINE_STATUSES, TASK_TERMINAL_STATUSES} from './api.js';
import {normalizeInventorySnapshot} from './inventory_normalize.js';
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
export function createTraining({api,storage,lock,getPokemon,saveSnapshot=async()=>{},loadCatalog,
  isProtected=async()=>false,interruptCapture=()=>{},emit=()=>{},wake=async()=>{},heartbeat=()=>{},delay=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now()}) {
  let preemptedJob=null;
  let active=false,previewing=false,stopRequested=false,catalogPromise=null,control=Promise.resolve();
  const inventoryIds=new Map(),seeded=new Map();
  const sessions=createTrainingSessions({api,storage,isProtected,delay,now});
  const serial=fn=>{const p=control.then(fn,fn);control=p.catch(()=>{});return p;};
  const read=async key=>(await storage.get(key))[key];
  async function save(job){if(preemptedJob?.id===job.id&&!job.preempted){job.preempted={by:preemptedJob.by,at:preemptedJob.at};log(job,'被预约「'+preemptedJob.by+'」抢断：未完成部分保留记录，不自动续跑');}job.updatedAt=now();if(['done','closed'].includes(job.state))job.finishedAt??=job.updatedAt;await storage.set({[TRAINING_KEY]:job});emit({evt:'trainingProgress',job:publicJob(job)});if(ACTIVE.has(job.state))await wake(job.recovery?Math.max(500,job.recovery.nextAt-now()):30000);}
  function publicJob(job){if(!job)return null;const {catalog,...rest}=job;return rest;}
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
    row.confirmedActions=(row.confirmedActions||0)+1;row.confirmedSpent=addCost(row.confirmedSpent||emptyCost(),action.cost);row.phase=stepName(action)+'已完成';
    let text;
    if(action.kind==='evolve'){row.evolved++;text=`进化完成：${speciesLabel(job.catalog,before.speciesId,before.form)} → ${speciesLabel(job.catalog,current.speciesId,current.form)}`;}
    else if(action.kind==='power')text=`强化完成：Lv.${before.level} → ${current.level} · CP ${before.cp} → ${current.cp}`;
    else if(action.kind==='candy')text=`已补充${action.resource==='xl'?' XL ':''}糖果 ${action.count} 个`;
    else {const field={fast:'moveFast',charged:'moveCharged1',second:'moveCharged2'}[action.slot];text=`${stepName(action)}：${moveLabel(job.catalog,before[field])} → ${moveLabel(job.catalog,current[field])}`;}
    log(job,text,row,'confirmed');
  }
  async function catalog(){return catalogPromise??=(async()=>{const base=await loadCatalog(),saved=await read(CATALOG_KEY);return saved?.pokemon&&saved?.moves?{...base,...saved}:base;})();}
  async function readRetry(fn){for(let n=0;;n++){try{return await fn();}catch(e){if(n>=2||![429,502,503,504].includes(Number(e?.status)))throw e;await delay(Math.min(60000,Math.max(2000*2**n,e.retryAfterMs||0)));if(stopRequested)throw Error('培养已停止');}}}
  async function onlineIdle(cid){
    const sessions=await readRetry(()=>api.sessionStatus({noAuthRetry:true,timeoutMs:15000}));
    if(!Array.isArray(sessions?.sessions))throw readIssue('账号会话读取不完整');
    if(!sessions.sessions.some(s=>String(s.credential_id)===cid&&ONLINE_STATUSES.has(String(s.status).toLowerCase())))throw Object.assign(Error(`CID ${cid} 当前未在线，等待账号恢复`),{code:'TRAINING_OFFLINE'});
    const tasks=await readRetry(()=>api.listTasks({noAuthRetry:true,timeoutMs:15000}));
    if(!Array.isArray(tasks))throw readIssue('任务状态读取不完整，不能确认该账号是否空闲');
    if(tasks.some(t=>String(t.credential_id)===cid&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))) {
      const e=Error(`CID ${cid} 还有 LPM 任务正在运行，等待任务结束`);e.code='TRAINING_BUSY';throw e;
    }
  }
  async function fresh(cid,keys){
    if(await isProtected(cid))throw Error('此账号已设为保留，不执行培养');
    await onlineIdle(cid);
    const [inventory,pokemon]=await Promise.all([readRetry(()=>api.syncInventory(Number(cid),{noAuthRetry:true,timeoutMs:20000})),readRetry(()=>api.syncPokemon(Number(cid),{noAuthRetry:true,timeoutMs:20000}))]);
    const inv=unwrap(inventory),raw=unwrap(pokemon),rawRows=Array.isArray(raw)?raw:raw?.pokemon??raw?.pokemons??raw?.pokemon_box;
    if(!inv||!Array.isArray(inv.items)||!Array.isArray(rawRows))throw readIssue('库存读取不完整，保留原背包并等待重读');
    const player=unwrap(inventory)?.player_level!=null?{level:unwrap(inventory).player_level,stardust:unwrap(inventory).stardust}:
      await readRetry(()=>api.getPlayer(Number(cid),{noAuthRetry:true,timeoutMs:15000}));
    const snapshot=normalizeInventorySnapshot({credential:{id:cid},inventory,pokemon,player,capturedAt:now()});
    // IDs already rounded by JSON parsing cannot be repaired by String(...).
    if(Array.isArray(rawRows)&&rawRows.some(r=>[r.id,r.pokemon_id,r.pokemon_uid].some(id=>typeof id==='number'&&!Number.isSafeInteger(id))))throw Error('LPM 返回的精灵 ID 不是精确字符串，已停止培养');
    await saveSnapshot(snapshot,keys);
    return {snapshot,inventory,player};
  }
  const getRow=(data,key)=>{const r=data.snapshot.pokemon.find(r=>r.key===key);if(!r){const e=Error('此精灵已不在最新库存中');e.code='TRAINING_MISSING';throw e;}assertPokemonInstance(r.instanceId);return r;};
  async function preview({keys,selection,options:input}){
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
          if(!cache.has(cid)){if(options.execution==='rotation')await sessions.ensure(cid);cache.set(cid,await withCandyAccount(cid,()=>fresh(cid,keys)));}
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
  async function start({token}){return serial(async()=>{
    if(previewing||active||await sessions.status())throw Error('请先完成预览或清理培养会话');
    const previous=await read(TRAINING_KEY);if(ACTIVE.has(previous?.state)||previous?.pending)throw Error('已有运行中或待核对的培养请求，请先处理');
    const preview=await read(PREVIEW_KEY);
    if(!preview||preview.token!==token||preview.consumed||now()-preview.createdAt>300000)throw Error('培养预览已失效，请重新读取并预览');
    if(preview.selection){await storage.set({[PREVIEW_KEY]:{...preview,consumed:true}});return ruleJob(preview.selection,preview.options);}
    if(!preview.rows.some(r=>!r.error))throw Error('没有可执行的培养项目');
    const cat=await catalog();if(cat.version!==preview.metadataVersion)throw Error('技能资料已更新，请重新预览');
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options:preview.options,catalog:cat,metadataVersion:cat.version,
      index:0,log:[],pending:null,rows:preview.rows.map(r=>({...r,state:r.error?'skipped':'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false}))};
    await storage.set({[PREVIEW_KEY]:{...preview,consumed:true},[STOP_KEY]:null});stopRequested=false;log(job,'培养计划已加入队列');await save(job);await wake(500);return publicJob(job);
  });}
  async function queue({keys,selection,options:input}){return serial(async()=>{
    if(selection){if(active||previewing||await sessions.status())throw Error('正在处理培养，请稍后');const previous=await read(TRAINING_KEY);if(ACTIVE.has(previous?.state)||previous?.pending)throw Error('已有运行中或待核对的培养请求，请先处理');return ruleJob(selection,input);}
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
  async function ruleJob(input,optionsInput){
    const selection=trainingSelection(input),options=trainingOptions(optionsInput),cat=await catalog();
    if(!hasGoal(options))throw Error('请设置进化、强化或目标技能');
    if(!cat.pokemon?.[selection.speciesId])throw Error('精灵种类不在当前资料中');
    const job={id:crypto.randomUUID(),state:'queued',createdAt:now(),options,catalog:cat,metadataVersion:cat.version,selection,accountIndex:0,completed:{},attempted:{},accountResults:[],index:0,rows:[],log:[],pending:null};
    await storage.set({[STOP_KEY]:null});stopRequested=false;log(job,'按最新背包动态选择：跳过已达标或不适用精灵，自动补选下一只');await save(job);await wake(500);return publicJob(job);
  }
  async function nextCandidate(job){
    const selection=job.selection;
    while(job.accountIndex<selection.accountIds.length&&!stopRequested){
      if(await read(STOP_KEY)===job.id){stopRequested=true;return false;}
      const cid=selection.accountIds[job.accountIndex],completed=job.completed[cid]||0;
      if(selection.policy!=='all'&&completed>=selection.perAccount){job.accountResults.push({credentialId:cid,completed,reason:'已处理指定数量'});job.accountIndex++;continue;}
      try{
        if(job.options.execution==='rotation')await sessions.ensure(cid);
        const data=await withCandyAccount(cid,()=>fresh(cid,[]));
        job.recovery=null;
        const ranked=rankedTrainingCandidates(data.snapshot.pokemon,selection,job.catalog,job.options,data.snapshot.account.level,job.attempted[cid]||[]);
        if(!ranked.length){const reason=completed?'其余精灵已达标或均已尝试':'没有尚需培养的匹配精灵';job.accountResults.push({credentialId:cid,completed,reason});log(job,`CID ${cid}：${reason}，继续下一个账号`);job.accountIndex++;await save(job);continue;}
        // Check known eligibility against this one live snapshot. A shared item
        // shortage must not cause another full inventory read for every specimen.
        const blocked=[],reasons=new Map();let mon;
        for(const candidate of ranked){
          const reason=localCandidateBlock(job.catalog,candidate,trainingResources(data.inventory,data.player,candidate),job.options);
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
        job.rows.push({key:mon.key,credentialId:cid,instanceId:mon.instanceId,name:mon.name,original:mon,deferred:true,sequential:true,state:'queued',spent:emptyCost(),used:{fast:0,charged:0},evolved:0,verified:false});
        seeded.set(mon.key,data);log(job,`CID ${cid}：从最新背包选择 ${mon.name} · ID …${mon.instanceId.slice(-8)}`);await save(job);return true;
      }catch(e){
        if(recoverable(e)||[401,403].includes(Number(e.status))||e.code==='TRAINING_SESSION_REVIEW')throw e;
        job.accountResults.push({credentialId:cid,completed,reason:e.message});log(job,`CID ${cid}：${e.message}，继续下一个账号`);job.accountIndex++;await save(job);
      }
    }
    return false;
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
  async function readAccounts({accountIds,execution='rotation'}){
    if(!Array.isArray(accountIds)||!accountIds.length||accountIds.length>20000||accountIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('账号列表无效');
    if(active||previewing||ACTIVE.has((await read(TRAINING_KEY))?.state)||(await read(TRAINING_KEY))?.pending)throw Error('请在当前培养结束或核对完成后刷新');
    await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'刷新培养库存'});previewing=true;interruptCapture();heartbeat(true);
    try{const accounts=[];await sessions.release();
      for(const id of [...new Set(accountIds.map(String))])try{if(execution==='rotation')await sessions.ensure(id);const data=await withCandyAccount(id,()=>fresh(id,[]));accounts.push({credentialId:id,capturedAt:data.snapshot.capturedAt,count:data.snapshot.pokemon.length});}
      catch(e){if(e.code==='TRAINING_SESSION_REVIEW'||e.transport||[401,403,429].includes(Number(e.status)))throw e;accounts.push({credentialId:id,error:e.message});}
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
          if(options.execution==='rotation')await sessions.ensure(cid);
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
    job.recovery=null;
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
    return action.targetMove?Number(after[field])===action.targetMove:Number(after[field])!==Number(before[field]);
  }
  async function readback(job,row){
    const data=seeded.get(row.key)??await fresh(row.credentialId,[row.key]);seeded.delete(row.key);
    const intent=job.pending?.key===row.key&&job.pending.action.kind==='evolve'?job.pending:null;
    const current=intent?resolveEvolvedPokemon(data.snapshot.pokemon,intent,job.catalog):getRow(data,`${row.credentialId}:${row.instanceId}`);
    assertPokemonInstance(current.instanceId);
    if(intent&&succeeded(intent.action,intent.before,current,null,null,job.catalog)){row.instanceId=current.instanceId;row.aliases=[...new Set([...(row.aliases||[]),row.key,current.key])];}
    inventoryIds.set(row.key,data.snapshot.pokemon.map(r=>String(r.instanceId)));
    row.current=current;row.resources=trainingResources(data.inventory,data.player,current);return {data,current};
  }
  async function submit(job,row,action,before){
    if(job.selection?.nonShinyOnly&&before.shiny!==0&&before.shiny!==false)throw Error('仅培养非闪光精灵：当前精灵不符合筛选，已跳过');
    if(job.selection?.maxOnly&&!isMaxTrainingPokemon(before))throw Error('仅培养极巨化或超极巨化精灵：当前精灵不符合筛选，已跳过');
    // Debit budgets/attempt limits before sending. Retained even for uncertain results.
    row.spent=addCost(row.spent,action.cost);if(action.kind==='tm')row.used[action.key]++;
    const intent={id:crypto.randomUUID(),key:row.key,at:now(),action,before,beforeResources:clone(row.resources),beforeInstanceIds:action.kind==='evolve'?inventoryIds.get(row.key):undefined,phase:'submitting'};job.pending=intent;
    row.phase=stepName(action);log(job,`提交${row.phase}${action.kind==='power'?' → Lv.'+action.level:action.kind==='tm'?'，第 '+row.used[action.key]+' 次':''}`,row,'submitted');
    await save(job);let response,error;
    try{
      if(action.kind==='candy')response=await api.useRareCandy(Number(row.credentialId),before.speciesId,action.count,action.itemId);
      else if(action.kind==='evolve')response=await api.evolvePokemon(Number(row.credentialId),row.instanceId,action.branch);
      else if(action.kind==='power')response=await api.powerUpPokemon(Number(row.credentialId),row.instanceId,action.upgrades,before.cp);
      else response=await api.useTrainingTM(Number(row.credentialId),row.instanceId,action.itemId,{secondSlot:action.slot==='second',targetMove:action.targetMove});
    }catch(e){error=e;}
    intent.resultInstanceId=action.kind==='evolve'?evolutionResponseId(response):null;
    intent.phase='checking';intent.responseStatus=response?.status??null;intent.error=error?.message??null;
    // Persist server acknowledgement before readback; a later read timeout cannot
    // cause this write to be replayed after restarting the application.
    await save(job);
    let current,changed=false;
    const explicitReject=(response?.status&&response.status!=='SUCCESS') || (error&&[400,401,403,404,409,412,422,429].includes(Number(error.status)));
    for(let attempt=0;attempt<4;attempt++){
      if(attempt)await delay([0,500,1000,2000][attempt]);
      try{({current}=await readback(job,row));intent.readError=null;changed=succeeded(action,before,current,intent.beforeResources,row.resources,job.catalog);}catch(e){intent.readError=e.message;}
      if(changed||explicitReject)break;
    }
    if(changed){recordConfirmed(job,row,action,before,current);job.pending=null;await save(job);return {current};}
    if(explicitReject){job.pending=null;row.lastRejected=true;await save(job);throw Error(`LPM 未执行本步：${response?.status||error.message}。已停止此精灵的培养`);}
    const reason=intent.readError||intent.error||'服务端结果与库存尚未一致';
    if(!await retryLater(job,Error(reason),'verify')){job.state='review';log(job,`请求结果待核对：${reason}。本次请求不会重发`);await save(job);}
  }
  async function executeRow(job,row){
    const cat=job.catalog;let confirmed=null;
    await withCandyAccount(row.credentialId,async()=>{
      while(!stopRequested&&job.state==='running'){
        if(await read(STOP_KEY)===job.id){stopRequested=true;break;}
        if(!await lock.renewOperation(TRAINING_OWNER))throw Error('培养操作锁已变化，已停止');
        const {current}=confirmed??await readback(job,row),resources=row.resources;confirmed=null;
        if(row.deferred){
          if(row.sequential){const planned=planPokemon(cat,current,resources,{...job.options,power:'keep',fastTargets:[],chargedTargets:[],secondTargets:[]});Object.assign(row,planned,{key:row.key,options:{...job.options,secondTargets:job.options.secondUnlockedOnly&&!Number(current.moveCharged2)?[]:job.options.secondTargets},deferred:false,verified:true,powerPlanned:false,fingerprint:fingerprint(current)});await save(job);}
          else {const table=job.options.power==='keep'?[]:(await readRetry(()=>api.powerUpPreview(Number(row.credentialId),row.instanceId,current.cp)))?.cost_table;
          const planned=planPokemon(cat,current,resources,job.options,table);
          Object.assign(row,planned,{key:row.key,deferred:false,verified:true,fingerprint:fingerprint(current)});await save(job);}
        }
        if(!row.verified){
          if(fingerprint(current)!==row.fingerprint)throw Error('预览后精灵的等级、形态或技能已变化，请重新预览');
          row.verified=true;await save(job);
        }
        if(stopRequested)break;
        if(row.evolved>=row.path.length&&!evolutionGoalReached(cat,current,job.options)){
          await finishRow(job,row,row.confirmedActions>0||row.evolved>0?'partial':'skipped',`未到目标进化阶段，已停止后续强化和技能${row.reason?'；'+row.reason:''}`);return;
        }
        let action;
        if(row.sequential&&row.evolved>=row.path.length&&!row.powerPlanned){
          row.powerPlanned=true;row.target.level=current.level;
          if(job.options.power!=='keep')try{
            const table=(await readRetry(()=>api.powerUpPreview(Number(row.credentialId),row.instanceId,current.cp)))?.cost_table;
            const power=selectPower(cat,current,candyResources(resources,job.options,row.spent),job.options,table,row.spent);
            if(job.options.power==='level'&&power.level<job.options.targetLevel&&!job.options.partial)throw Error(power.reason||'资源不足以达到指定等级');
            row.target.level=power.level;row.power=power;row.powerFingerprint=fingerprint(current);row.reason=[row.reason,power.reason].filter(Boolean).join('；');
          }catch(e){if(recoverable(e)||[401,403].includes(Number(e.status))){row.powerPlanned=false;throw e;}row.reason=[row.reason,'强化：'+e.message].filter(Boolean).join('；');}
          await save(job);
        }
        if(row.evolved<row.path.length){
          const expected=row.evolved?{speciesId:row.path[row.evolved-1].target_dex_id,form:row.path[row.evolved-1].target_form}:row.original;
          if(current.speciesId!==expected.speciesId || !trainingFormMatches(cat,current.speciesId,current.form,expected.form))throw Error('当前进化阶段与已确认计划不一致，请重新预览');
          const branch=row.path[row.evolved],block=evolutionBlock(cat,current,branch);if(block)throw Error(block);
          const cost=evolutionCost(cat,current,branch),reason=canSpend(cost,candyResources(resources,job.options,row.spent),job.options,row.spent);if(reason)throw Error(reason);
          action={kind:'evolve',branch,cost};
        }else if(job.options.power!=='keep'&&current.level<row.target.level){
          const table=row.sequential&&row.power&&row.power.level===row.target.level&&row.powerFingerprint===fingerprint(current)?null:(await readRetry(()=>api.powerUpPreview(Number(row.credentialId),row.instanceId,current.cp)))?.cost_table;
          const power=table===null?row.power:selectPower(cat,current,candyResources(resources,job.options,row.spent),job.options,table,row.spent,row.target.level);
          if(power.level<row.target.level&&!job.options.partial)throw Error(power.reason||'资源变化，已停止强化');
          if(power.upgrades){const blocked=canSpend(power.cost,candyResources(resources,job.options,row.spent),job.options,row.spent);if(blocked)throw Error(blocked);action={kind:'power',...power};}
          else {row.target.level=current.level;row.reason=[row.reason,power.reason].filter(Boolean).join('；');}
        }
        if(!action){
          if(current.speciesId!==row.target.speciesId || !trainingFormMatches(cat,current.speciesId,current.form,row.target.form))throw Error('精灵形态与确认目标已不一致，请重新预览');
          if(!row.sequential&&((row.options??job.options).fastTargets.length&&!Number(current.moveFast) || (row.options??job.options).chargedTargets.length&&!Number(current.moveCharged1)))throw Error('未读到当前技能，已停止使用学习器');
          if(row.sequential){
            row.skillIssues??={};
            for(const [key,label]of [['fastTargets','Fast'],['chargedTargets','Charge 1'],['secondTargets','Charge 2']]){
              if(row.skillIssues[key])continue;
              try{const field={fastTargets:'moveFast',chargedTargets:'moveCharged1',secondTargets:'moveCharged2'}[key];if(row.options[key].length&&!Number(current[field]))throw Error('未读到当前技能或技能槽未解锁');action=tmStep(cat,current,{...row.options,fastTargets:[],chargedTargets:[],secondTargets:[],[key]:row.options[key]},row.used,resources.items);}catch(e){row.skillIssues[key]=`${label}：${e.message}`;log(job,'技能步骤跳过：'+row.skillIssues[key],row,'warning');}
              if(action)break;
            }
          }else action=tmStep(cat,current,row.options??job.options,row.used,resources.items);
          if(!action){const reason=[row.reason,...Object.values(row.skillIssues||{})].filter(Boolean).join('；');await finishRow(job,row,reason?'partial':'done',reason?`已完成可执行步骤；${reason}`:'目标已达成');return;}
        }
        if(action.kind!=='tm')action=candyConversion(action.cost,resources,job.options,row.spent)||action;
        if(stopRequested)break;
        confirmed=await submit(job,row,action,current);
      }
    });
  }
  async function observePending(job){
    const p=job.pending,row=job.rows[job.index];
    if(!row||row.key!==p.key)throw Error('待核对请求与培养记录不一致，请人工核对');
    try{
      if(job.options.execution==='rotation')await sessions.ensure(row.credentialId);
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
    if(active||previewing)return;active=true;
    let job,owner,locked=false;
    try{
      job=await read(TRAINING_KEY);if(!job||!ACTIVE.has(job.state))return;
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
        try{if(job.options.execution==='rotation')await sessions.ensure(row.credentialId);if(!stopRequested)await executeRow(job,row);}catch(e){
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
    finally{try{if(owner&&locked){const retain=job?.state==='waiting'&&job.recovery&&job.recovery.phase!=='cleanup'&&!stopRequested&&!job.stopRequested;
      if(!retain)try{await sessions.release();}catch(e){if(job&&!await retryLater(job,e,'cleanup')){job.state=job.pending?'review':'paused';job.recovery=null;log(job,'轮换会话待清理：'+e.message);await save(job);}}
      if(!await sessions.status())await lock.releaseOperation(owner);}}finally{heartbeat(false);active=false;}}
  }
  async function stop({preemptName}={}){return serial(async()=>{stopRequested=true;const job=await read(TRAINING_KEY);if(!job)return null;if(preemptName)preemptedJob={id:job.id,by:preemptName,at:now()};await storage.set({[STOP_KEY]:job.id});job.stopRequested=true;job.recovery=null;if(!active&&ACTIVE.has(job.state))job.state=job.pending?'review':'paused';log(job,active?'停止后续操作，正在核对已提交请求':'培养已暂停，值守不会自动重启');await save(job);
    if(!active&&await sessions.status()&&!active){previewing=true;try{await lock.acquireOperation({owner:TRAINING_OWNER,kind:'training',label:'停止培养会话'});try{await sessions.release();}finally{if(!await sessions.status())await lock.releaseOperation(TRAINING_OWNER);}}catch(e){log(job,'已停止培养，会话待清理：'+e.message);await save(job);}finally{previewing=false;}}
    return publicJob(job);});}
  async function reconcile(){return serial(async()=>{
    if(active||previewing)throw Error('仍在处理当前请求，请等待');previewing=true;try{const job=await read(TRAINING_KEY);if(!job?.pending)return publicJob(job);
    const row=job.rows[job.index],owner=TRAINING_OWNER;await lock.acquireOperation({owner,kind:'training',label:'培养结果核对'});interruptCapture();
    try{if(job.options.execution==='rotation')await sessions.ensure(row.credentialId);await withCandyAccount(row.credentialId,async()=>{const p=job.pending;let current;try{({current}=await readback(job,row));}catch(e){p.checkedAt=now();p.readError=e.message;log(job,'已重新核对，仍未找到可唯一对应的结果：'+e.message);await save(job);return;}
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
  return {catalog,preview,start,queue,readAccounts,tick,stop,resume,reconcile,closeReviewed,recover,refreshMetadata,
    status,cleanup,clearRecords,preempt,inFlight:()=>active||previewing,busy:async()=>active||previewing||!!await sessions.status()||!!(await read(TRAINING_KEY))?.pending||ACTIVE.has((await read(TRAINING_KEY))?.state)};
}
