// Read-only projection of one LPM subscription. Group quotas and physical sessions
// are separate ledgers: a live retained CID counts once, even when it is an anchor.
import {timingReport} from './run_timing.js';

const idOf = value => Number.isSafeInteger(Number(value)) && Number(value)>0 ? Number(value) : null;
const count = value => Number.isSafeInteger(Number(value)) && Number(value)>=0 ? Number(value) : 0;
const uniq = ids => [...new Set((ids || []).map(idOf).filter(Boolean))];
const offline = new Set(['offline','disconnected','inactive']);
const closing = new Set(['teardown','stopping','closing','deactivating','close','disconnecting']);
const finished = f => !f || f.state==='done' || (['stopped','error'].includes(f.state) && f.teardownDone===true);

function pageDemand(cfg, max, kept) {
  if(!cfg) return null;
  const anchors=uniq(cfg.anchorIds);
  const reserve=count(cfg.reserve);
  const pool=Array.isArray(cfg.poolIds) && cfg.poolIds.length ? uniq(cfg.poolIds).filter(cid=>!kept.has(cid)&&!anchors.includes(cid)).length : null;
  const auto=cfg.inventoryStream ? !cfg.inventoryConcurrency : cfg.autoBatchSize && !cfg.refill?.enabled;
  const n=cfg.inventoryStream ? cfg.inventoryConcurrency : cfg.refill?.enabled ? cfg.refill.concurrency : cfg.batchSize;
  const residents=anchors.filter(cid=>!kept.has(cid)).length+reserve;
  const limit=auto ? Math.max(0,max-residents) : count(n);
  if(!auto && !limit) return null;
  return residents+Math.min(pool ?? limit,limit);
}
function demand(cfg,max,kept) {
  const pages=cfg?.symbiosis?.enabled ? (cfg.symbiosis.pages??[]).map(p=>p?.cfg) : [cfg];
  const values=pages.map(p=>pageDemand(p,max,kept));
  return values.length && values.every(Number.isSafeInteger) ? Math.max(...values) : null;
}
export const occupancySessionKeys={
  'pokefleet_training_session_v1':'精灵培养','pokefleet_rename_session_v1':'游戏改名',
  'pokefleet_value_invite_session':'好友申请','pokefleet_daily_session_v1':'每日互动',
  'pokefleet_daily_name_sessions_v1':'每日互动'
};

export function buildOutlook({status,protectedIds=[],catalog=[],fleets=[],queue={},sessionLogs={},activities=[],credentials=[],operation=null,inventory=null,at=Date.now()}) {
  const max=idOf(status?.max_sessions);
  if(!max || !Array.isArray(status?.sessions)) throw Error('LPM 未返回完整会话与订阅上限，请刷新重试');
  const kept=new Set(uniq([...protectedIds]));
  const quotas=catalog.map(g=>({...g}));
  const listings=quotas.length?quotas:[{id:'default',name:'默认组',slots:null}];
  const names=new Map(credentials.map(c=>[idOf(c.id),c.label||c.auth_username||'']));
  const accounts=new Map();
  function account(cid) {
    cid=idOf(cid);if(!cid)return null;
    if(!accounts.has(cid))accounts.set(cid,{cid,name:names.get(cid)||'',retained:kept.has(cid),online:false,status:'',owners:[],groupIds:[],claim:false,closing:false});
    return accounts.get(cid);
  }
  for(const cid of kept)account(cid);
  for(const s of status.sessions){
    if(offline.has(String(s.status).toLowerCase()))continue;
    const r=account(s.credential_id);
    if(!r)throw Error('LPM 返回了缺少 CID 的会话，无法准确统计空位');
    r.online=true;r.status=String(s.status||'状态未知');
    r.closing ||= closing.has(r.status.toLowerCase());
    r.name ||= s.label||s.auth_username||'';
  }
  function owner(cid,label,phase,groupId,claim=false) {
    const r=account(cid);if(!r)return;
    if(!r.owners.includes(label))r.owners.push(label);
    if(groupId&&!r.groupIds.includes(groupId))r.groupIds.push(groupId);
    r.closing ||= closing.has(phase);r.claim ||= claim;
  }
  const groups=listings.map(g=>{
    const f=fleets.find(row=>row.id===g.id)?.fleet;
    const active=!finished(f);
    const slots=g.slots==null?max-kept.size:count(g.slots);
    if(!active)return {id:g.id,name:g.name,slots:Math.max(0,slots),active:false};
    const phase=f.state==='stopped'?'teardown':f.phase;
    for(const cid of uniq(f.cfg?.anchorIds))owner(cid,g.name+' · 固定大号',phase,g.id,true);
    // The frozen pool can include thousands of IDs which own no current slot.
    for(const cid of uniq(f.batch?.activated))owner(cid,g.name,phase,g.id);
    for(const cid of uniq(f.batch?.ids))if(accounts.get(cid)?.online)owner(cid,g.name,phase,g.id);
    for(const job of Object.values(f.refill?.active||{}))owner(job.cid,g.name,phase==='teardown'?phase:job.stage,g.id,phase!=='teardown'&&job.stage==='connecting');
    if(f.cfg?.inventoryStream && f.id===inventory?.id)
      for(const job of Object.values(inventory.active||{}))owner(job.cid,'仓库采集',job.stage,g.id,job.stage==='login'||job.stage==='opening');
    for(const row of accounts.values())row.name ||= f.accountRefs?.[row.cid]?.label||f.accountRefs?.[row.cid]?.username||'';
    const est=timingReport(f,[],at);
    const expected=demand(f.cfg,slots,kept);
    return {id:g.id,name:g.name,slots:Math.max(0,slots),active:true,reserve:phase==='teardown'?0:count(f.cfg?.reserve),expected:expected==null?slots:Math.min(slots,expected),
      estimate:est?.estimate,reason:est?.reason,closing:phase==='teardown'};
  });
  const journalKinds={pokefleet_training_session_v1:'training',pokefleet_rename_session_v1:'rename',pokefleet_daily_session_v1:'daily',pokefleet_daily_name_sessions_v1:'dailyNames'};
  const detailed=new Set(activities.flatMap(a=>a.sessions.filter(s=>s.owned).map(s=>a.kind+':'+s.cid)));
  for(const [key,value] of Object.entries(sessionLogs)){
    const label=occupancySessionKeys[key] || (key.startsWith('pokefleet_value_invite_session_')?'好友申请':null);
    if(!label || !value)continue;
    const entries=value.cid?[value]:value.owned??Object.values(value);
    for(const j of entries)if(j?.cid&&!detailed.has(journalKinds[key]+':'+j.cid))owner(j.cid,label,j.phase,null,j.phase==='activating');
  }
  for(const activity of activities)for(const session of activity.sessions){
    const live=accounts.get(Number(session.cid))?.online;
    if(!live&&!session.owned)continue;
    owner(session.cid,activity.label+(session.owned?'':' · 使用已有会话'),session.phase,null,session.owned&&session.phase==='activating');
  }
  const rows=[...accounts.values()].filter(r=>r.online||r.retained||r.claim);
  const reservedEmpty=groups.reduce((sum,g)=>sum+(g.reserve||0),0);
  const booked=rows.length+reservedEmpty;
  const defaultLimit=groups.find(g=>g.id==='default')?.slots ?? max;
  const reservations=(queue.items||[]).filter(r=>r.enabled && ['pending','preempting','launching','running'].includes(r.status)).map(r=>({
    id:r.id,name:r.name,mode:r.mode,at:r.mode==='time'?r.at:null,preempt:!!r.preempt,missed:r.missed,expiryMs:r.expiryMs,status:r.status,
    snapshotAt:r.snapshotAt,groupId:'default',demand:demand(r.cfg,defaultLimit,kept)
  }));
  return {at,max,reservedEmpty,online:rows.filter(r=>r.online).length,kept:kept.size,available:Math.max(0,max-booked),rows,groups,
    fixed:quotas.length>0,paused:!!queue.paused,pauseAfter:!!queue.pauseAfter,operation:operation?.label||null,reservations};
}

// For a hypothetical additional workload keep unmanaged/retained CIDs occupied.
// Known work is released only inside its estimated range, unknown end remains a range.
export function forecast(model,{time,count:wanted,groupId='default',skipId=null}){
  if(!Number.isFinite(time)||!Number.isSafeInteger(wanted)||wanted<1)throw Error('请填写有效的本地时间和正整数名额');
  const target=model.groups.find(g=>g.id===groupId);if(!target)throw Error('此工作组已移除，请刷新');
  const future=time>model.at+60000,remaining=new Map();
  for(const g of model.groups){
    const owned=model.rows.filter(r=>!r.retained&&r.groupIds.length===1&&r.groupIds[0]===g.id);
    const current=owned.length+(g.reserve||0);
    let low=current,high=current;
    if(future && g.active){
      high=Math.max(current,g.closing?current:g.expected||0);
      if(g.estimate && time>=g.estimate.latestAt){low=high=0;}
      else if(!g.estimate || time>=g.estimate.earliestAt){low=0;}
    }
    remaining.set(g.id,{low,high});
  }
  const fixedRows=model.rows.filter(r=>r.retained||r.groupIds.length!==1);
  const distinctUpper=fixedRows.length;
  // Unattributed and retained sessions have no reliable release time. Non-fleet
  // operations with an identifiable owner may finish before the selected time.
  const distinctLower=future?fixedRows.filter(r=>r.retained||!r.owners.length||r.groupIds.length>1).length:distinctUpper;
  let lowUsed=distinctLower,highUsed=distinctUpper;
  for(const r of remaining.values()){lowUsed+=r.low;highUsed+=r.high;}
  const self=remaining.get(groupId);
  let low=Math.max(0,Math.min(model.max-highUsed,target.slots-self.high));
  const high=Math.max(0,Math.min(model.max-lowUsed,target.slots-self.low));
  const possible=[];
  const queueBusy=model.reservations.some(r=>['running','preempting','launching'].includes(r.status));
  if(future&&!model.paused)for(const r of model.reservations){
    if(model.pauseAfter&&queueBusy&&r.status==='pending')continue;
    if(r.id===skipId||r.status==='running'||(r.mode==='time' && r.at>time))continue;
    if(r.status==='pending'&&r.mode==='time'&&r.at<model.at&&
       (r.missed==='skip'&&model.at-r.at>60000 || r.missed==='expire'&&model.at-r.at>r.expiryMs))continue;
    // Appointments share one serial queue. Their durations are unknown: check
    // each alternative, never stack the entire queue as simultaneous sessions.
    possible.push(r.name);
    const quota=model.groups.find(g=>g.id===r.groupId)?.slots??model.max;
    const usage=Math.min(r.demand??quota,quota);
    // Reserve the larger of the running and scheduled loads for that group.
    // Jobs in other groups may still own slots during a handover or start after
    // it. Keep their projected occupancy in the envelope.
    const scheduledGroup=remaining.get(r.groupId)?.high||0;
    const scheduledPeak=Math.max(scheduledGroup,usage);
    const groupLoad=groupId===r.groupId?scheduledPeak:self.high;
    const peak=highUsed-scheduledGroup+scheduledPeak;
    low=Math.min(low,Math.max(0,Math.min(model.max-peak,target.slots-groupLoad)));
    if(model.pauseAfter)break;
  }
  return {low,high,possible,shortLow:Math.max(0,wanted-high),shortHigh:Math.max(0,wanted-low)};
}
