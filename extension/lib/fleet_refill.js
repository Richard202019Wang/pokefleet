import {winnerProblem,releaseSparringWinner,sparringBaseline,pollSparring} from './sparring.js';
import {allowedElapsed} from './windows.js';
import {relayClosed,relayNoAdmission} from './relay_runtime.js';
import { evaluateBattleBatch, BATTLE_TYPES } from './battle_finish.js';
import { initializeRefillAccount } from './fleet_onboard.js';
import { admissionLeases, avoidanceMessage, liveWinnerIds, updateAvoidance } from './fleet_avoidance.js';
const number = (v,lo,hi,fallback) => Number.isFinite(Number(v)) ? Math.max(lo,Math.min(hi,Number(v))) : fallback;
export function normalizeRefill(raw={}) {
  raw=raw??{};
  return {...(raw.sparringWinner?{sparringWinner:Number(raw.sparringWinner),releasePair:raw.releasePair===true}:{}),primaryType:String(raw.primaryType ?? ''), independent:raw.independent===true, targetBattles:Number(raw.targetBattles)||0, startPoint:String(raw.startPoint??'').trim(), pollMs:number(raw.pollMs,100,300000,15000),confirmMs:number(raw.confirmMs,100,60000,3000),enabled:raw.enabled===true, concurrency:Math.floor(number(raw.concurrency,1,Number.MAX_SAFE_INTEGER,20)),
    maxMs:number(raw.maxMs,6000,86400000,900000), idleMs:number(raw.idleMs,6000,86400000,300000),
    onboardMs:number(raw.onboardMs,6000,600000,180000),
    protectMs:number(raw.protectMs,0,3600000,300000), protectAction:raw.protectAction==='pause'?'pause':'force',
    retries:Math.floor(number(raw.retries,0,5,1)),
    retryStartup:Math.floor(number(raw.retryStartup,0,5,raw.retries??1)),
    retryTimeout:Math.floor(number(raw.retryTimeout,0,5,0)),
    retryIdle:Math.floor(number(raw.retryIdle,0,5,0)), gapMs:number(raw.gapMs,0,300000,0),
    completion:['finished','wins'].includes(raw.completion)?raw.completion:'task'};
}
const serviceTasks = new Set(['researcher','item_cleanup','box_cleanup','friend_manager','buddy_manager','adventure_effect','incubator','nursery','mega_rotator']);
export function refillPrimaryType(cfg) {
  return cfg.refill?.primaryType || cfg.taskTypes?.find(type => BATTLE_TYPES.has(type)) || cfg.taskTypes?.find(type => type !== 'nursery') || cfg.taskTypes?.[0];
}
export function validateRefill(cfg) {
  if(!cfg.refill?.enabled)return;
  if(cfg.refill.independent){
    if(!cfg.refill.sparringWinner&&cfg.configSource!=='preset')throw Error('独立小号轮换：请在任务与预设中选择已保存预设');
    if(!Number.isSafeInteger(cfg.refill.targetBattles)||cfg.refill.targetBattles<0)throw Error('换号场次必须是非负整数');
    if(cfg.refill.startPoint){const a=cfg.refill.startPoint.split(/[,，]/).map(x=>x.trim());const [lat,lon]=a.map(Number);if(a.length!==2||a.some(x=>!x)||!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)throw Error('起点请填写有效纬度,经度');}
  }
  if(cfg.tether||cfg.anchorIds?.length||cfg.anchorPlans?.length||cfg.soloEnabled||cfg.leaderPlanEnabled)
    throw Error('单号补位只用于独立账号，请关闭车头、主副大号互动及独立小号角色配置');
  const primary = refillPrimaryType(cfg);
  if (!cfg.taskTypes?.includes(primary) || !(BATTLE_TYPES.has(primary) || serviceTasks.has(primary) || primary==='sparring'&&cfg.refill.sparringWinner))
    throw Error('请勾选用于换号的主任务，或更换主任务；可同时勾选多个附加任务');
  if(!serviceTasks.has(primary)&&primary!=='raider'&&cfg.refill.completion!=='task')throw Error('Max 补位使用任务完成状态，不使用 Raid 胜负场次');
  if(cfg.candy?.enabled||cfg.coordEnabled||cfg.specialResearchEnabled||cfg.inventoryOnly||cfg.capacityCandy||cfg.capacityCleanup)
    throw Error('单号补位支持新号初始化后独立战斗；坐标、研究、糖果或仓库整理请放到其他共生页');
}
export function validateRefillTarget(cfg,config,cid='') {
  if(!cfg.refill?.enabled||serviceTasks.has(refillPrimaryType(cfg))||cfg.refill.completion==='task')return;
  const target=config?.max_raids;
  if(typeof target==='number'&&Number.isSafeInteger(target)&&target>0)return;
  const reason=config==null?'当前配置来源未提供场次目标':target===0?'max_raids 为 0（无场次上限）':'max_raids 缺失或不是正整数';
  const error=Error(`${cid?`账号 ID ${cid}：`:''}${reason}。场次补位请在“任务与配置”选择已设置 max_raids 的预设；不限制场次请改选“任务结束／没票／没粒子”，并设置单号运行上限。`);
  error.refillConfiguration=true;throw error;
}
export function createRefill(cfg,now=Date.now()) {
  const already=new Set(cfg.sparringAlready||[]);
  const results=Object.fromEntries([...already].map(cid=>[cid,{cid,outcome:'already',at:now,reason:'开始前已互动'}]));
  return {pending:cfg.poolIds.filter(cid=>!already.has(cid)),retry:[],active:{},results,attempts:{},nextAdmission:now,startedAt:now,polledAt:0,readFailures:0,rotation:0,admissions:0};
}
// Dedicated Stop also confirms cleanup. Preserve jobs whose completion was
// already verified before Stop, even when their final polling tick never ran.
export function settleRefillAfterStop(fleet,now=Date.now()) {
  if(!fleet.refill)return fleet;
  const next=structuredClone(fleet),r=next.refill;
  for(const job of Object.values(r.active))if(job.outcome==='done'){
    r.results[job.cid]={cid:job.cid,outcome:'done',reason:job.outcomeReason??job.reason,at:now,attempt:job.attempt};
    delete r.active[job.cid];next.stats.accountsRun++;
    next.skippedIds=(next.skippedIds??[]).filter(cid=>cid!==job.cid);
  }
  return next;
}
export const refillKey=fleet=>[fleet.id,fleet.batchNo,fleet.loop,fleet.symbiosis?.outerLoop??0,fleet.symbiosis?.pageIndex??0].join(':');
export function refillSummary(r) {
  if(!r)return null;
  const jobs=Object.values(r.active),results=Object.values(r.results);
  return {running:jobs.length,pending:r.pending.length+r.retry.length,completed:results.filter(x=>x.outcome==='done').length,
    failed:results.filter(x=>!['done','protected','already','not-friends'].includes(x.outcome)).length,processed:results.length,
    paused:jobs.filter(x=>x.stage==='paused').length,slots:r.limit??0,awaitingPage:!!r.awaitingPage,
    admissionsPaused:!!r.admissionsPaused,
    queue:[...r.pending.map(cid=>({cid,kind:'pending',attempt:(r.attempts[cid]??0)+1})),...r.retry.map(cid=>({cid,kind:'retry',attempt:(r.attempts[cid]??0)+1,reason:r.results[cid]?.reason??''}))],
    recent:results.sort((a,b)=>(b.at??0)-(a.at??0)||b.cid-a.cid).slice(0,20),checkedAt:r.polledAt,rows:jobs.map(j=>({cid:j.cid,stage:j.stage,reason:j.reason||'',
      particles:j.row?.particles,
      state:j.stage==='paused'?'error':j.stage==='stopping'?'stopping':j.stage==='running'||j.stage==='protect'?(['battle','catching'].includes(j.row?.activity)?j.row.activity:j.row?.state||'unknown'):j.stage==='initializing'?'initializing':j.stage==='connecting'?'connecting':'dispatching',
      timerWindow:j.stage==='running'?r.timerWindow:null,clockUpdatedAt:j.clockUpdatedAt??j.startedAt,online:!!j.online,startedAt:j.startedAt??null,lastProgressAt:j.progressAt??null,deadline:j.stage==='initializing'?j.onboardDeadline:j.protectUntil??j.deadline??null,
      checkedAt:j.checkedAt??null,countProgress:j.row?.countProgress??j.displayCounts??null,attempt:j.attempt,activity:j.row?.activity,protectUntil:j.protectUntil??null,runDeadline:j.deadline??null,retryKind:j.retryKind,cleanupTries:j.cleanupTries??0}))};
}
const terminal = task=>['completed','complete','done','finished','success','succeeded','failed','error','stopped','cancelled','canceled','aborted','expired'].includes(String(task.status).toLowerCase());
const liveFor=(tasks,cid)=>tasks.filter(t=>Number(t.credential_id)===Number(cid)&&!terminal(t));
// This exact LPM response is an idempotent stop, not a failed logout.
const alreadyStopped=error=>![401,403].includes(error?.status)&&/^task not found or already completed[.!]?$/i.test(String(error?.message??'').trim());
export const retryKind = result => result.retryKind || ({startup_failed:'startup',timeout:'timeout',idle:'idle'}[result.outcome] || 'failure');
export const retryLimit = (cfg,kind) => ({startup:cfg.retryStartup??cfg.retries??1,timeout:cfg.retryTimeout??0,idle:cfg.retryIdle??0,failure:cfg.retries??1}[kind]??0);
const outcome=(job,name,reason,now)=>Object.assign(job,{stage:'stopping',outcome:name,outcomeReason:reason,reason,stopAt:now,nextAt:now,cleanupTries:0});
// Stable meaningful evidence only: changing waiting/countdown text never resets idle time.
export function observeRefillJob(job,tasks,cfg,now,readError='') {
  if(readError){job.readOutageSince??=now;}else if(job.readOutageSince!=null){job.progressAt=(job.progressAt??job.startedAt)+Math.max(0,now-job.readOutageSince);delete job.readOutageSince;job.idleSuspect=null;}
  if (serviceTasks.has(refillPrimaryType(cfg))) {
    const task = !readError && tasks.find(t => String(t.id) === String(job.taskId)
      && Number(t.credential_id) === Number(job.cid));
    const state = String(task?.status || 'unknown').toLowerCase();
    const reason = readError || task?.error || task?.progress?.message || state;
    job.checkedAt = now;
    job.reason = String(reason);
    job.row = {state, reason:job.reason};
    if (['success','completed','complete','finished','done','succeeded'].includes(state))
      return outcome(job,'done',job.reason,now);
    if (terminal({status:state})) return outcome(job,'failed',job.reason,now);
    if (now >= job.deadline) return outcome(job,'timeout','达到单号运行上限，收队后补位',now);
    if (task) {
      const progress = JSON.stringify([state,task.progress]);
      if (job.lastTaskProgress !== progress) { job.progressAt = now; job.lastTaskProgress = progress; }
      if (now-job.progressAt >= cfg.refill.idleMs) return outcome(job,'idle','任务达到无进展上限，收队后补位',now);
    }
    return;
  }
  const policy={...cfg.battleFinish,confirmMs:cfg.refill.confirmMs,mode:'status',observeOnly:false,thresholdEnabled:false,waitForBattle:true,
    raidCountEnabled:cfg.refill.completion!=='task',raidCountMode:cfg.refill.completion==='wins'?'wins':'finished'};
  const monitor=evaluateBattleBatch({battleMonitor:job.monitor},tasks,policy,now,readError);
  const row=monitor.summary.rows[0];job.monitor=monitor;job.row=row;job.checkedAt=now;job.reason=row.reason;
  const counts=row.countProgress;
  const task=tasks.find(t=>String(t.id)===String(job.taskId));
  const details=task?.progress?.details??{};
  if(!readError&&Number.isSafeInteger(details.battles_won)&&Number.isSafeInteger(details.battles_lost)){job.displayCounts={won:details.battles_won,lost:details.battles_lost,completed:details.battles_won+details.battles_lost,target:job.intent?.config?.max_raids>0?job.intent.config.max_raids:null};}
  const counters=[counts?.won??details.battles_won??null,counts?.lost??details.battles_lost??null,details.raids_completed??null,details.battles_completed??null];
  const increased=counters.some((value,index)=>value!=null&&job.counters?.[index]!=null&&Number(value)>Number(job.counters[index]));
  const message=String(task?.progress?.message??'').trim();
  const explicitBattle=/^(battle in progress\.{0,3}|rejoining battle \(\d+\)\.{0,3})$/i.test(message);
  const explicitCatch=(job.monitor.type==='raider'&&/^catching raid boss\.{0,3}$/i.test(message))||(cfg.refill.independent&&/catch|encounter/i.test(message));
  if(!readError&&(explicitBattle||explicitCatch)){
    row.activity=explicitBattle?'battle':'catching';monitor.summary.confirmed=false;monitor.summary.ready=false;monitor.candidateSince=null;
  }
  const activity=row.activity;
  if(!readError&&row.state!=='unknown'&&((['battle','catching'].includes(activity)&&activity!==job.activity)||increased))job.progressAt=now;
  if(!readError){job.activity=activity;job.counters=counters;}
  if(cfg.refill.independent){
    if(readError||!task){job.independentClear=null;return;}
    const d=task.progress?.details??{};
    const count=Number.isSafeInteger(d.battles_won)&&Number.isSafeInteger(d.battles_lost)?d.battles_won+d.battles_lost:null;
    if(cfg.refill.targetBattles>0&&count!==null&&count>=cfg.refill.targetBattles)job.targetReached=true;
    const safe=activity==='settled'&&!explicitBattle&&!explicitCatch;
    // Particle exhaustion already requires two consistent reads for this task.
    // A battle-count target must not bypass that check or add a third wait.
    if(row.particles==='depleted'){
      job.independentClear=null;
      if(monitor.summary.confirmed&&safe)return outcome(job,'done',row.reason,now);
      return;
    }
    const done=monitor.summary.confirmed||(job.targetReached&&safe);
    job.independentClear=done&&safe?(job.independentClear??now):null;
    if(job.independentClear!=null&&now-job.independentClear>=cfg.refill.confirmMs)return outcome(job,'done',job.targetReached?'达到场次，已结束战斗与捕捉':row.reason,now);
    if(job.targetReached)job.reason='已达到场次，等待本场捕捉结束';
    if(row.state==='error'){job.stage='paused';job.pauseKind='task';job.reason='任务异常，保留此位置等待处理：'+row.reason;}
    return;
  }
  if(monitor.summary.confirmed)return outcome(job,'done',row.reason,now);
  if(job.stage==='protect'){
    // An expired/failed task is not a fresh completion result.
    if(!readError&&activity==='settled')return outcome(job,job.expiredOutcome||'timeout',job.expiredReason||'超过单号上限',now);
    if(now>=job.protectUntil){
      if(cfg.refill.protectAction==='pause')Object.assign(job,{stage:'paused',pauseKind:'protection',reason:'保护时间已到，暂停此位置等待处理'});
      else outcome(job,job.expiredOutcome||'timeout','保护上限已到，强制收队；未计为完成',now);
    }
    return;
  }
  const expired=now>=job.deadline, idle=!readError&&now-(job.progressAt??job.startedAt)>=cfg.refill.idleMs;
  if(row.state==='error'||expired||idle){
    const reason=row.state==='error'?row.reason:expired?'达到单号运行上限':'长时间无有效进展';
    // Idle suspicion gets a second read; it never restarts the total deadline.
    if(!expired&&row.state!=='error'&&!job.idleSuspect){job.idleSuspect=now;job.reason='无进展，等待复查';return;}
    if(idle&&!expired&&now-job.idleSuspect<cfg.refill.confirmMs)return;
    const name=expired?'timeout':row.state==='error'?'failed':'idle';
    job.retryKind=expired?'timeout':row.state==='error'?'failure':'idle';
    if(cfg.refill.protectMs>0&&(['battle','catching','unknown'].includes(activity)||readError||row.state==='unknown')){
      Object.assign(job,{stage:'protect',protectUntil:now+cfg.refill.protectMs,expiredOutcome:name,expiredReason:reason,reason:reason+'；等待战斗／抓奖励结束'});
    }else outcome(job,name,reason,now);
  } else job.idleSuspect=null;
}

// One tick has no sleeps or per-account polling loops. The engine's persisted alarm
// drives every slot. All intents are saved before POST; each later tick reconciles them.
export async function tickRefill(fleet,io) {
  const r=fleet.refill,cfg=fleet.cfg,type=refillPrimaryType(cfg);
  const isPaused=()=>io.admissionsPaused?.()??fleet.admissionsPaused;
  const save=async()=>{fleet.batch.ids=Object.values(r.active).map(j=>j.cid);fleet.batch.activated=Object.values(r.active).filter(j=>j.online).map(j=>j.cid);
    fleet.batch.taskOwners = Object.fromEntries(Object.values(r.active).flatMap(job =>
      [job.taskId, job.nursery?.id, ...Object.values(job.companions ?? {}).map(t => t.id)].filter(id => id != null).map(id => [String(id), job.cid])));
    fleet.batch.taskIds = Object.keys(fleet.batch.taskOwners);
    fleet.cursor=cfg.poolIds.length-r.pending.length;await io.save(fleet);};
  // Capture the sibling checkpoint before a possibly slow network read.
  // Its cleanup can finish during read(), but a stale online observation
  // must never turn a shared account into a permanent "already online" skip.
  const {occupied, winners} = await admissionLeases(io.otherLeases);
  let sessions,tasks,readError='';
  try{const data=await io.read();sessions=data.sessions;tasks=data.tasks;if(!Array.isArray(sessions?.sessions)||!Array.isArray(tasks))throw Error('状态响应不完整');r.readFailures=0;}
  catch(error){io.auth(error);readError=error.message||String(error);r.readFailures++;}
  const winner=cfg.refill.sparringWinner;
  if(!readError)for(const cid of liveWinnerIds(tasks)){occupied.add(cid);winners.add(cid);}
  let gate=winner&&!readError?winnerProblem(winner,sessions.sessions,tasks,Object.values(r.active)[0]?.cid):'';
  if(winner&&!readError&&!gate){
    const task=tasks.find(t=>Number(t.credential_id)===winner&&(t.type??t.task_type)==='sparring'&&t.status==='running');
    if(task?.config?.league!==cfg.bundleConfigs.sparring.league)gate='Winner 的联赛已更改，请恢复设置或重新启动轮换';
  }
  const protectedIds=await io.protectedIds();
  const now=io.now();
  r.polledAt=now;
  r.timerWindow = cfg.windowEnabled ? {windowEnabled:true, windows:cfg.windows, windowMode:cfg.windowMode} : null;
  if(!readError){
    const maximum=Number(sessions.max_sessions);
    if(!Number.isInteger(maximum)||maximum<1)throw Error('无法确认实时 Apex 名额');
    const offlineKeep=[...protectedIds].filter(cid=>!sessions.sessions.some(s=>Number(s.credential_id)===cid)).length;
    const own=new Set(Object.keys(r.active).map(Number));
    const others=sessions.sessions.filter(s=>!own.has(Number(s.credential_id))).length;
    r.limit=Math.max(0,Math.min(cfg.refill.concurrency,maximum-others-offlineKeep-cfg.reserve,fleet.group?fleet.group.slots-cfg.reserve:Infinity));
  }
  for(const job of Object.values(r.active)){
    if (job.stage === 'running' && r.timerWindow && Number.isFinite(job.startedAt)) {
      const from = job.clockUpdatedAt ?? job.startedAt;
      if (now > from) {
        const rest = now - from - allowedElapsed(cfg, from, now);
        job.deadline += rest;
        job.progressAt = Math.min(now, (job.progressAt ?? job.startedAt) + rest);
        job.clockUpdatedAt = now;
      }
    }
    if(relayClosed(fleet,now)){
      if(['running','protect'].includes(job.stage))job.deadline=Math.min(job.deadline,fleet.relay.endAt);
      if(['connecting','initializing','dispatch'].includes(job.stage)&&!job.intent){r.relayPending=[...new Set([...(r.relayPending??[]),job.cid])];outcome(job,'skipped','地区时段结束，未派任务，留到下一地区',now);}
    }
    if(protectedIds.has(job.cid)){r.results[job.cid]={cid:job.cid,outcome:'protected',reason:'已设为保留号，退出补位队列',at:now};delete r.active[job.cid];continue;}
    if(!readError)job.online=sessions.sessions.some(s=>Number(s.credential_id)===job.cid);
    if(gate && !['paused','stopping'].includes(job.stage))outcome(job,'review',gate+'，已暂停派发',now);
    if(['running','protect'].includes(job.stage)){
      if(winner){
        const result=await pollSparring(job,winner,io,tasks||[],now,readError);
        if(result)outcome(job,result.outcome,result.reason,now);
      }else observeRefillJob(job,tasks??[],cfg,now,readError);
      if(!readError&&!job.online&&job.stage!=='stopping')outcome(job,'disconnected','账号离线，任务未确认完成',now);
      if(job.stage==='stopping')await io.log('info',`${io.name(job.cid)} · 开始收队 · ${job.reason}；确认下线后自动补位`);
    }
    if(job.stage==='connecting'&&job.online){job.stage=cfg.onboardEnabled?'initializing':'dispatch';job.dispatchAt=now;job.onboardDeadline=now+cfg.refill.onboardMs;job.nextAt=now;}
    if(job.stage==='initializing'&&(!job.online&&!readError||now>=job.onboardDeadline))outcome(job,'startup_failed',!job.online&&!readError?'初始化期间账号离线':'初始化超过上限，尚未读回确认；未启动战斗',now);
    if(['connecting','dispatch'].includes(job.stage)&&(!isPaused()||job.loginSent||job.intent)&&now-(job.stage==='dispatch'?job.dispatchAt??job.admittedAt:job.admittedAt)>=180000)outcome(job,'startup_failed','上号／派发确认超时',now);
    if(job.stage==='paused'&&job.pauseKind==='cleanup'&&!readError&&!job.online&&!liveFor(tasks,job.cid).length)job.stage='stopping';
    // Recover old checkpoints stalled by a stop-endpoint error. Force mode
    // continues bounded cleanup attempts; the slot stays reserved until readback.
    if(job.stage==='paused'&&job.pauseKind==='cleanup'&&cfg.refill.protectAction==='force'){
      job.stage='stopping';job.nextAt=now;job.reason='继续强制收队，等待下线确认';
    }
    if(job.stage==='stopping'&&!readError&&!job.online&&!liveFor(tasks,job.cid).length&&(job.cleanupSent||!job.loginSent&&!job.intent)){
      const result={cid:job.cid,outcome:job.outcome||'failed',retryKind:retryKind(job),reason:job.outcomeReason??job.reason,at:now,attempt:job.attempt,countProgress:job.row?.countProgress??job.displayCounts??null,lastStage:job.stage,lastActivity:job.activity??job.row?.activity,lastProgressAt:job.progressAt,lastReadAt:job.checkedAt,offlineConfirmed:true};
      if(job.row?.particles==='depleted'&&job.outcome==='done')result.particles='depleted';
      r.results[job.cid]=result;delete r.active[job.cid];
      const kind=retryKind(result);r.retryCounts??={};const used=r.retryCounts[job.cid]??={};
      if(!relayClosed(fleet,now)&&result.outcome!=='done'&&!(r.cancelledRetries??[]).includes(job.cid)&&(used[kind]??0)<retryLimit(cfg.refill,kind)){used[kind]=(used[kind]??0)+1;r.retry.push(job.cid);}
      if(result.outcome==='done'){fleet.stats.accountsRun++;fleet.skippedIds=(fleet.skippedIds??[]).filter(cid=>cid!==job.cid);}
      else if(!['already','not-friends'].includes(result.outcome)){fleet.stats.failed++;fleet.skippedIds=[...new Set([...(fleet.skippedIds??[]),job.cid])];}
      r.nextAdmission=Math.max(r.nextAdmission,now+cfg.refill.gapMs);
      await io.log(result.outcome==='done'?'info':'warn',`${io.name(job.cid)} · ${result.outcome==='done'?'已完成':'未完成'} · ${result.reason}${r.retry.includes(job.cid)?'；排到本页末尾重试':''}`);
    }
  }
  await save();
  // A failed read must not cancel a force-cleanup deadline. Only cleanup is
  // allowed below; admission and dispatch still require a fresh full snapshot.
  const allowed=io.allowed();
  // Admit only available slots. Paused/uncertain connections still reserve a slot.
  if(!gate&&!isPaused()&&!relayNoAdmission(fleet,io.now())&&!readError&&allowed&&now>=r.nextAdmission&&!r.awaitingPage&&!r.configurationError){
    let free=Math.max(0,r.limit-Object.keys(r.active).length);
    const admitted=[],blocked=[];
    const online=new Set(sessions.sessions.map(s=>Number(s.credential_id)));
    // Scan each queue at most once. Leave blocked accounts at the front
    // of their original queue, without counting attempts or group gaps.
    for(const queue of [r.pending,r.retry]){
      const delayed=[];
      let scanned=0,atGap=false;
      while(scanned<queue.length && free>0 && admitted.length<cfg.activateConcurrency && !relayNoAdmission(fleet,io.now())){
        const cid=queue[scanned++];
        if(protectedIds.has(cid)||r.active[cid])continue;
        if(occupied.has(cid)){delayed.push(cid);blocked.push(cid);continue;}
        if(cfg.refill.independent&&online.has(cid)){
          r.results[cid]={cid,outcome:'skipped',reason:'账号已在线，避免干扰现有任务',at:now};continue;
        }
        const attempt=(r.attempts[cid]??0)+1;r.attempts[cid]=attempt;delete r.results[cid];
        r.active[cid]={cid,attempt,stage:'connecting',admittedAt:now,nextAt:now,online:false,reason:'等待上号'};
        admitted.push(cid);free--;r.admissions++;
        if(cfg.dispatchGroupSize>0&&r.admissions%cfg.dispatchGroupSize===0){r.nextAdmission=now+cfg.dispatchGapMs;atGap=true;break;}
      }
      if(scanned)queue.splice(0,scanned,...delayed);
      if(atGap)break;
    }
    if(!r.limit&&occupied.size)for(const id of [...r.pending,...r.retry])if(occupied.has(id))blocked.push(id);
    if(blocked.length||fleet.avoidance?.waiting)fleet.avoidance=updateAvoidance(fleet,blocked,admitted,[...r.pending,...r.retry]);
  }
  await save();
  // Rotate the starting index so a failing low-numbered account cannot starve later slots.
  const jobs=Object.values(r.active),offset=jobs.length?r.rotation%jobs.length:0;
  const ordered=[...jobs.slice(offset),...jobs.slice(0,offset)];r.rotation++;
  const candidates=ordered.filter(job=>job.nextAt<=now&&['connecting','initializing','dispatch','stopping'].includes(job.stage)&&((allowed&&!readError)||job.stage==='stopping')).slice(0,Math.max(1,cfg.activateConcurrency));
  const actionResults=await Promise.allSettled(candidates.map(async job=>{
    await io.assertActive();
    try{
      if(job.stage==='connecting'){
        if(isPaused()&&!job.loginSent)return;
        // A pending POST is reconciled first, never replayed merely because a response was lost.
        if(job.loginSent){job.reason='等待服务端确认上线';return;}
        if(r.configurationError)return;
        if(!job.configChecked){
          const config=await io.config(job.cid,type);
          validateRefillTarget(cfg,config,job.cid);
          job.preparedConfig=config;job.configChecked=true;await save();
        }
        if(isPaused())return;
        job.admittedAt=now;job.loginSent=true;job.nextAt=now+1000;await save();
        if(isPaused()){job.loginSent=false;await save();return;}
        await io.activate(job.cid);job.reason='已提交上号，等待确认';
      }else if(job.stage==='initializing'){
        await initializeRefillAccount(job,cfg,io,save);
      }else if(job.stage==='dispatch'){
        if(cfg.refill.independent&&cfg.refill.startPoint&&!job.positioned){
          if(job.positionSent){job.stage='paused';job.pauseKind='position';job.reason='移动结果待核对，未启动任务';return;}
          job.positionSent=true;await save();
          const [lat,lon]=cfg.refill.startPoint.split(/[,，]/).map(Number);
          await io.teleport(job.cid,lat,lon);job.positioned=true;await save();
        }
        if(cfg.healBeforeTasks&&!job.healthDone){
          await io.heal(job,sessions.sessions.find(s=>Number(s.credential_id)===job.cid),tasks);
          job.healthDone=true;await save();await io.assertActive();
        }
        job.companions ??= job.nursery ? {nursery: job.nursery} : {};
        for (const extra of cfg.taskTypes) {
          if (extra === type || job.companions[extra]?.id != null) continue;
          if (relayClosed(fleet, io.now())) return;
          if (!job.companions[extra]) {
            const config = await io.config(job.cid, extra);
            job.companions[extra] = { baseline: tasks.filter(t => Number(t.credential_id) === job.cid
              && (t.type ?? t.task_type) === extra).map(t => String(t.id)) };
            await save();
            const created = await io.create(job.cid, extra, config);
            if (created?.id != null) job.companions[extra].id = String(created.id);
          } else {
            const matches = tasks.filter(t => Number(t.credential_id) === job.cid
              && (t.type ?? t.task_type) === extra && !job.companions[extra].baseline.includes(String(t.id)));
            if (matches.length === 1) job.companions[extra].id = String(matches[0].id);
          }
          await save();
          if (job.companions[extra].id == null) {
            job.reason = '已提交 '+extra+'，等待读回任务编号';
            job.nextAt = now + 1000;
            return;
          }
        }
        if(winner && !job.intent){
          if(liveFor(tasks,job.cid).length){job.stage='paused';job.pauseKind='task';job.reason='小号已被其他任务占用，暂停派发';return;}
          const baseline=await sparringBaseline(job,winner,io);
          if(baseline){outcome(job,baseline.outcome,baseline.reason,now);await save();return;}
          await io.assertActive();
        }
        if(job.intent){
          const matches=tasks.filter(t=>Number(t.credential_id)===job.cid&&(t.type??t.task_type)===type&&(job.taskId!=null?String(t.id)===String(job.taskId):!job.intent.baseline.includes(String(t.id))));
          if(matches.length!==1){job.reason='派发结果待确认，不重复提交';return;}
          job.taskId=String(matches[0].id);job.startedAt=job.intent.at;job.deadline=job.startedAt+cfg.refill.maxMs;job.progressAt=job.startedAt;job.stage='running';
          job.monitor={type,targets:[{cid:job.cid,targetRaids:job.intent.config?.max_raids??null}],baselineIds:job.intent.baseline,startedAt:job.startedAt,ownedTaskIds:{[job.cid]:job.taskId},bindings:{},candidateSince:null};
          fleet.stats.tasksStarted++;job.reason='任务已确认启动';await save();if(!winner)io.capture?.(job.cid);
        }else{
          if(relayClosed(fleet,io.now())){r.relayPending=[...new Set([...(r.relayPending??[]),job.cid])];outcome(job,'skipped','地区时段结束，未派任务，留到下一地区',io.now());await save();return;}
          if(r.configurationError)return;
          const config=job.configChecked?job.preparedConfig:await io.config(job.cid,type);
          validateRefillTarget(cfg,config,job.cid);
          if(relayClosed(fleet,io.now()))return;
          job.intent={at:io.now(),baseline:tasks.map(t=>String(t.id)),config};await save();
          const created=await io.create(job.cid,type,config);if(created?.id!=null)job.taskId=String(created.id);
          job.reason='已提交任务，等待读回';job.nextAt=now+1000;
        }
      }else{
        job.outcomeReason??=job.reason;
        job.cleanupTries=(job.cleanupTries??0)+1;job.nextAt=now+Math.min(30000,2000*2**Math.min(job.cleanupTries-1,4));await save();
        const cleanupErrors=[];
        const attempt=async(label,fn)=>{try{await io.assertActive();await fn();}catch(error){io.auth(error);cleanupErrors.push(label+'：'+(error.message||String(error)));}};
        const snapshot=tasks??[],owned=snapshot.find(t=>String(t.id)===String(job.taskId));
        const live=liveFor(snapshot,job.cid);
        if(winner && live.some(t=>(t.type??t.task_type)!=='sparring'||t.config?.role!=='loser'||job.taskId!=null&&String(t.id)!==String(job.taskId)||job.intent?.baseline.includes(String(t.id))||!job.intent)){
          job.reason='当前小号出现其他任务，等待释放后继续';return;
        }
        const stopIds=new Set([...live.map(t=>String(t.id)),...(job.taskId&&(!owned||!terminal(owned))?[String(job.taskId)]:[])]);
        for (const task of Object.values(job.companions ?? (job.nursery ? {nursery:job.nursery} : {}))) {
          if (task.id != null && !snapshot.some(t => String(t.id) === task.id && terminal(t))) stopIds.add(task.id);
        }
        for(const tid of stopIds)await attempt('停任务',async()=>{try{await io.stopTask(tid);}catch(error){if(!alreadyStopped(error))throw error;}});
        if(winner && (readError || live.length)){
          job.reason='已请求停止 Loser，等待读回后下线';return;
        }
        const session=sessions?.sessions?.find(s=>Number(s.credential_id)===job.cid);
        if(session?.tethered_to!=null)await attempt('解编队',()=>io.untether(job.cid));
        // Attempt logout even if an earlier stop/untether failed. The server
        // still enforces its automation guard; a later read must confirm release.
        if(job.online||job.loginSent)await attempt('下号',()=>io.deactivate(job.cid));
        job.cleanupSent=true;
        // No replacement until the NEXT successful session/task snapshot confirms clearance.
        if(cleanupErrors.length){job.cleanupError=cleanupErrors.join('；');job.reason='下号待重试，仍占用此位置：'+job.cleanupError;}
        else {job.cleanupError=null;job.reason='已提交收队，等待确认下线';}
        if(job.cleanupTries>=cfg.cleanupAttempts){
          if(cfg.refill.protectAction==='pause'){job.stage='paused';job.pauseKind='cleanup';job.reason='下线尚未确认，此位置已暂停；可重试收队';}
          else {job.nextAt=now+30000;job.reason='强制收队尚未确认，30 秒后重试；保留此位置'+(job.cleanupError?'：'+job.cleanupError:'');}
        }
      }
    }catch(error){
      io.auth(error);job.reason=error.message||String(error);
      if(error.refillConfiguration){
        if(!r.configurationError)await io.log('warn','补位配置需要修改，已暂停上新号；不会重试这些账号：'+job.reason);
        r.configurationError=job.reason;
        job.stage='paused';job.pauseKind='configuration';
      }else if(job.stage==='stopping'){
        job.nextAt=now+30000;
        if(job.cleanupTries>=cfg.cleanupAttempts&&cfg.refill.protectAction==='pause'){job.stage='paused';job.pauseKind='cleanup';job.reason='下线失败，暂停此位置：'+job.reason;}
      }else if(!io.uncertain(error)){outcome(job,'startup_failed',job.reason,now);
      }else if(job.intent||job.loginSent){job.reason='请求结果待确认：'+job.reason;job.nextAt=now+5000;}
      else outcome(job,'startup_failed',job.reason,now);
    }
    await save();
  }));
  const rejected=actionResults.find(result=>result.status==='rejected');if(rejected)throw rejected.reason;
  const summary=refillSummary(r);
  fleet.message=`独立补位 · 在线位 ${summary.running}/${summary.slots} · 已完成 ${summary.completed} · 待执行 ${summary.pending} · 暂停 ${summary.paused}`;
  if(fleet.avoidance?.waiting){
    if (!summary.running && summary.pending===fleet.avoidance.waiting) fleet.message=avoidanceMessage(fleet.avoidance.ids,winners);
    else fleet.message+=' · 动态避让 '+fleet.avoidance.waiting+' 个，释放后补跑';
  }
  if(readError)fleet.message='状态读取失败；到期账号继续收队，等待确认后才补位：'+readError;
  if(gate)fleet.message='对战轮换暂停派发 · '+gate+'，恢复后自动继续';
  if(r.configurationError)fleet.message='补位配置需要修改，请停止本组后编辑方案：'+r.configurationError;
  if(relayNoAdmission(fleet,io.now())&&!summary.running)return {relayHeld:true,wait:0};
  const drained=!summary.running&&!summary.pending;
  if(drained&&summary.failed&&cfg.onBatchFailure==='halt'&&!r.pageAccepted){r.awaitingPage=true;fleet.message='本页有未完成账号，已暂停切页；可确认结果后继续下一页';return {wait:5000};}
  if(drained&&winner&&cfg.refill.releasePair)return releaseSparringWinner(fleet,io,sessions?.sessions,tasks,protectedIds,readError);
  if(drained)return {done:true,wait:0};
  const jobsNow=Object.values(r.active);
  const urgent=jobsNow.some(j=>['connecting','initializing','dispatch','stopping'].includes(j.stage)&&j.nextAt<=now&&!(isPaused()&&j.stage==='connecting'&&!j.loginSent));
  if(readError)return {wait:5000};
  const deadlines=jobsNow.flatMap(j=>[j.nextAt,j.stage==='initializing'?j.onboardDeadline:j.protectUntil??j.deadline,
    ['connecting','dispatch'].includes(j.stage)&&(!isPaused()||j.loginSent||j.intent)?(j.stage==='dispatch'?j.dispatchAt??j.admittedAt:j.admittedAt)+180000:null,
    j.stage==='running'?(j.idleSuspect!=null?j.idleSuspect+cfg.refill.confirmMs:(j.progressAt??j.startedAt)+cfg.refill.idleMs):null,
    j.monitor?.candidateSince!=null?j.monitor.candidateSince+cfg.refill.confirmMs:null]).filter(t=>t>now);
  const poll=fleet.avoidance?.waiting && (!summary.running || summary.running<r.limit) ? 5000 : Infinity;
  return {wait:urgent?100:Math.max(100,Math.min(cfg.refill.pollMs,poll,...deadlines.map(t=>t-io.now())))};
}
