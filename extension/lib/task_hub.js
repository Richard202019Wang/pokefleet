// Desktop task strip. Only expose small, explicitly selected fields from the
// current LPM. Never pass through job payloads, intents or the import failure log.
import {safeText,outcomeLabels} from './run_insights.js';
import {runtimeReason} from './run_timing.js';
import {mainGiftUncertain,mainGiftRejected,needsGiftCheck} from './daily_target_gifts.js';

const message=value=>safeText(value).slice(0,360);
const valid=cid=>Number.isSafeInteger(Number(cid)) && Number(cid)>0;
const qty=n=>Math.max(0, Number(n)||0);
const fault=new Set(['failed','startup_failed','disconnected','rejected','error']);
const attention=new Set([...fault,'unknown','idle','timeout','unconfirmed','occupied','review','partial','insufficient']);
const moduleNames={training:'精灵培养',rename:'批量改名',purchase:'轮换购买',heal:'轮换回血',
 dailyNames:'补全游戏名',dailyGifts:'每日互动',capture:'仓库采集',jobs:'批量作业'};

export function issueKind(code,text){
 const value=String(text||'');
 if(code==='unconfirmed'||/下线|清理会话|收队/.test(value))return '下线待确认';
 if(/429|过快|限流|限速|rate.limit|频繁/i.test(value))return '限流';
 if(/背包.*满|容量不足|bag full|inventory.full/i.test(value))return '背包已满';
 if(/金币不足|余额不足|还差.*金币|pok[ée]coin/i.test(value))return '金币不足';
 if(code==='insufficient'||/材料不足|缺少材料|(?:糖|星尘|星辰|道具|资源|药品).*(?:不够|不足|用完)|insufficient/i.test(value))return '材料不足';
 if(code==='timeout'||/超时|timeout|timed out/i.test(value))return '超时';
 if(code==='disconnected'||/登录|断线|断开|上号|鉴权|401|unauthorized/i.test(value))return '登录与连接';
 if(code==='rejected')return '互动被拒';
 if(code==='giftPending')return '互动待确认';
 if(code==='occupied')return '账号占用';
 if(['review','unknown'].includes(code))return '结果待确认';
 if(code==='partial')return '部分完成';
 if(code==='idle')return '进度停滞';
 return '执行异常';
}

function issue(kind,code,reason,row={},extra={}){
 const text=message(reason||outcomeLabels[code]||'请到原任务查看详情');
 const cid=row.cid??row.credentialId??row.mainId;
 return {kind,source:moduleNames[kind]||'轮换',code,category:issueKind(code,text),
   cid:valid(cid)?Number(cid):null,label:message(row.label||row.mainName||row.username||'').slice(0,100),
   reason:text,...extra};
}

export function moduleIssues(kind,job){
 if(!job)return [];
 const result=[];
 const push=(code,text,row,extra)=>result.push(issue(kind,code,text,row,extra));
 if(kind==='dailyGifts'){
  for(const r of job.rows||[]){
   if(job.interactionFirst){
    if(r.giftOutcome==='interacted'||r.dayDone||r.mainInteracted===true)continue;
    const rejected=r.giftOutcome==='rejected'||(r.receipt==='rejected'&&r.giftOutcome==='skipped');
    if(rejected || (r.state!=='running'&&needsGiftCheck(r))||['review','pending-result','failed'].includes(r.state)){
     push(rejected?'rejected':'giftPending',r.message||r.open||'请复核大号互动状态',r,
       {giftFilter:rejected?'rejected':'unknown',source:'小号开大号礼物'});
    }
   }else if(mainGiftUncertain(r)||mainGiftRejected(r)||['review','pending-result','failed'].includes(r.state)){
    push(mainGiftUncertain(r)?'giftPending':mainGiftRejected(r)?'rejected':'giftPending',
     [r.message,r.open,r.send].filter(Boolean).join(' · ')||'请先核对操作结果',r);
   }
  }
  if(job.cleanupError)push('unconfirmed',job.cleanupError);
 }else if(kind==='capture'){
  for(const [cid,r] of Object.entries(job.results||{})){
   if(['failed','occupied'].includes(r?.kind))push(r.kind,r.reason,{cid});
   else if(r?.kind==='skipped'&&r.reason==='已有其他会话')push('occupied',r.reason,{cid});
  }
 }else{
  const issueIds=new Set();
  for(const r of job.accountIssues||[]){
   if(r.resolvedAt||r.requeuedAt)continue;
   issueIds.add(String(r.cid));
   push(r.outcome==='session'?'unconfirmed':r.outcome||'failed',r.reason,r);
  }
  for(const r of job.rows||[]){
   const code=r.status||r.state;
   if(!issueIds.has(String(r.credentialId??r.cid)) && (attention.has(code)||
      (kind==='training' && code==='skipped'&&/不足|失败|不够/.test(r.message||'')))){
    const text=r.message||r.reason||r.error||(code==='insufficient'?'金币不足':'请核对任务记录');
    push(code,text,r,kind==='purchase'&&code==='insufficient'?{category:'金币不足'}:{});
   }
   if(r.cleanup||r.cleanupError)push('unconfirmed',r.cleanup||r.cleanupError,r);
  }
  for(const r of job.cleanup?.rows||[])if(r.state==='failed')push('unconfirmed',r.error||'下线失败',r);
 }
 if(!result.length&&['paused','error','review'].includes(job.state))push(job.state,job.message);
 return result;
}

// Read from actual batch/mark data, never from the complete reservation list.
function groupRow(groupId,f,details,issues,warnings,closing,claims){
 const running=!(f.state==='done'||f.state==='stopped'&&f.teardownDone||f.state==='error');
 const rt=runtimeReason(f);
 const pages=f.symbiosis?.enabled?f.symbiosis.pages:[{cfg:f.cfg}];
 const total=pages.reduce((n,p)=>n+new Set(p.cfg?.poolIds||[]).size*Math.max(1,qty(p.cfg?.loops)),0)*
   Math.max(1,qty(f.symbiosis?.outerLoops));
 const capture=f.cfg?.inventoryStream?f.inventoryProgress:null;
 const name=message(f.group?.name||'普通轮换');
 const results=Object.values(f.insights?.results||{});
 const progress=capture?qty(capture.saved)+qty(capture.failed)+qty(capture.skipped):results.length;
 const target={source:name,groupId,runId:f.id};
 const terminal=f.state==='done'||['stopped','error'].includes(f.state)&&f.teardownDone;
 const ordinary=cfg=>cfg&&!cfg.inventoryStream&&!cfg.refill?.sparringWinner&&!cfg.capacityCleanup&&!cfg.capacityCandy&&
  !(cfg.taskTypes||[]).some(type=>['friend_manager','adventure_effect','box_cleanup','item_cleanup'].includes(type));
 const replay=terminal&&f.state!=='error'&&!f.daily&&!f.relay&&ordinary(f.cfg)&&pages.every(p=>ordinary(p.cfg));
 let failed=0;
 for(const r of results){
  if(r.retryQueued)continue;
  const code=terminal&&r.offlineConfirmed===false?'unconfirmed':r.outcome;
  if(!attention.has(code))continue;
  if(fault.has(r.outcome))failed++;
  if(details&&!f.cfg?.inventoryStream){
   const label=f.accountRefs?.[r.cid]?.label||r.label;
   issues.push(issue('fleet',code,code==='unconfirmed'?'尚未确认下线。'+(r.reason||''):r.reason,{cid:r.cid,label},
    {...target,replay:!!(replay&&r.offlineConfirmed===true&&['failed','startup_failed','timeout','idle','disconnected'].includes(r.outcome))}));
  }
 }
 if(details&&f.insights?.resultsTruncated)warnings.push(name+' 的结果已达保留上限，只展示尚有记录的明细。');
 if(details&&(rt.kind==='blocked'||f.state==='error'))issues.push(issue('fleet','error',rt.reason,{},target));
 const cleanup=!terminal&&(f.phase==='teardown'||f.state==='stopped');
 if(!terminal){
  for(const id of f.cfg?.anchorIds||[]){claims.add(Number(id));if(cleanup)closing.add(Number(id));}
  for(const id of f.batch?.activated||[])if(cleanup)closing.add(Number(id));
  for(const job of Object.values(f.refill?.active||{})){
   if(job.stage==='stopping'||cleanup)closing.add(Number(job.cid));
   if(job.stage==='connecting')claims.add(Number(job.cid));
  }
 }
 const waiting=terminal?0:qty(f.avoidance?.waiting);
 return {groupId,runId:f.id,name,active:running,state:rt.title,reason:message(rt.reason),total:capture?.total??total,
  done:Math.min(progress,capture?.total??total),failed:capture?qty(capture.failed):failed,waiting,resumed:qty(f.avoidance?.resumed),
  waitingIds:waiting?(f.avoidance?.ids||[]).slice(0,20).map(Number):[],
  reserve:!terminal&&!cleanup?qty(f.cfg?.reserve):0};
}

export function capacityView(status,kept,claims,closing,reserve,at){
 if(!Array.isArray(status?.sessions)||!valid(status.max_sessions))return null;
 const online=new Set(),occupied=new Set([...kept,...claims].filter(valid).map(Number));
 for(const s of status.sessions){
  const state=String(s?.status||'').toLowerCase();
  if(['offline','disconnected','inactive'].includes(state))continue;
  if(!valid(s?.credential_id))return null;
  const id=Number(s.credential_id);
  occupied.add(id);
  online.add(id); // Same definition as the slot detail view, including closing sessions.
  if(['teardown','stopping','closing','deactivating','close','disconnecting'].includes(state))closing.add(id);
 }
 const max=Number(status.max_sessions);
 return {max,online:online.size,free:Math.max(0,max-occupied.size-reserve),at};
}

export function createTaskHub(io){
 // Shared across all windows of this engine. The strip can reuse an observed
 // session response, but never supplies cached data to execution paths.
 let previous=null,pending=null,generation=0;
 const now=io.now||Date.now;
 function observe(value){
  if(!Array.isArray(value?.sessions)||!valid(value?.max_sessions))return;
  previous={at:now(),status:{max_sessions:value.max_sessions,sessions:value.sessions.map(s=>({
   credential_id:s?.credential_id,status:s?.status
  }))}};
 }
 async function readCapacity(force){
  if(!io.authenticated())return null;
  if(previous&&now()-previous.at<(force?2500:18000))return previous;
  if(!pending){
   const started=generation;
   pending=io.sessionStatus().then(v=>{
    if(started!==generation||!io.authenticated())return null;
    observe(v);return v?{status:v,at:now()}:null;
   }).finally(()=>{if(started===generation)pending=null;});
  }
  return pending;
 }
 async function read({details=false,force=false}={}){
  const warnings=[],issues=[],closing=new Set(),claims=new Set();
  const guarded=async(fn,title,fallback)=>{try{return await fn()}catch{warnings.push(title+'暂时无法读取，请刷新核对。');return fallback;}};
  const [measured,kept,raw,list]=await Promise.all([
   guarded(()=>readCapacity(force),'在线名额',null),guarded(io.protectedIds,'保留号',null),io.fleets(),io.jobs()
  ]);
  const fleets=raw.filter(r=>r.fleet).map(r=>groupRow(r.id,r.fleet,details,issues,warnings,closing,claims));
  const jobs=[];
  for(const j of list){
   const active=['running','waiting'].includes(j.state);
   const label=message(j.label||j.kind);
   if(active||['paused','error'].includes(j.state)||qty(j.failed)){
    jobs.push({name:label,active,state:j.state,total:qty(j.total),done:qty(j.done),failed:qty(j.failed)});
    if(details&&(j.failed||['error','paused'].includes(j.state))){
     // Import failures may contain credentials. Deliberately show counts only.
     issues.push(issue('jobs','failed',j.failed?'作业有 '+qty(j.failed)+' 项失败，请到作业页核对。':'作业已暂停或中断，请核对。',{label}));
    }
   }
  }
  if(details){
   const all=await Promise.all(Object.entries(io.readers).map(async([kind,fn])=>{
    return guarded(async()=>moduleIssues(kind,await fn()),moduleNames[kind],[]);
   }));
   for(const rows of all)for(const row of rows)issues.push(row);
  }
  const reserve=fleets.reduce((n,f)=>n+f.reserve,0);
  const capacity=kept&&measured?capacityView(measured.status,kept,claims,closing,reserve,measured.at):null;
  if(!capacity&&io.authenticated()&&!warnings.length)warnings.push('当前 LPM 返回的名额不完整。');
  return {at:now(),capacity,closing:[...closing].filter(valid),jobs,fleets,issues,warnings};
 }
 return {read,observe,clear:()=>{generation++;pending=null;previous=null;}};
}
