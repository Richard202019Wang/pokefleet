// Compact read-only projections. Never ship complete inventories, friend lists,
// purchase intents or historical training rows through the desktop overview.
import { safeText } from './run_insights.js';

export const activityKinds = ['training', 'rename', 'purchase', 'heal', 'dailyNames', 'dailyGifts', 'daily'];
const runStates = new Set(['running','reading','queued','waiting','starting','stopping','verifying']);
const reviewStates = new Set(['paused','review','verify','error']);
const title = {training:'精灵培养', rename:'批量改名', purchase:'轮换购买',heal:'轮换回血',
  dailyNames:'每日互动 · 补全游戏名字', dailyGifts:'每日互动 · 大号补礼物', daily:'每日互动'};
const names = {running:'执行中',queued:'排队中',waiting:'等待中',starting:'准备中',reading:'读取中',verifying:'复核中',
  verify:'等待复核',paused:'已暂停',review:'待核对',stopping:'正在收队',stopped:'已停止',error:'异常',done:'已结束'};
const values = record => !record ? [] : record.cid != null ? [record] : record.owned || Object.values(record);
function sessions(owned, candidates = [], closing = []) {
  const list = new Map();
  function add(cid,phase,owned) {
    cid = Number(cid);
    if (!Number.isSafeInteger(cid) || cid < 1) return;
    const old = list.get(cid);
    list.set(cid,{cid,phase:old?.phase === 'closing' ? 'closing' : phase || 'online',owned:owned || !!old?.owned});
  }
  for(const cid of candidates) add(cid,'checking',false);
  for(const row of values(owned)) add(row?.cid,row?.phase,true);
  for(const cid of closing) add(cid,'closing',true);
  return [...list.values()];
}
export function batchActivity({kind,id,listId,state,done,total,unit='个账号',pending=0,sessions:held=[],reason='',label,groupId=null,runId=null}) {
  const cleaning = held.filter(x=>x.phase==='closing').length;
  if (!runStates.has(state) && !reviewStates.has(state) && !pending && !held.length) return null;
  return {kind,id:String(id??kind),listId:listId??null,groupId,runId,label:label||title[kind],state,phase:cleaning&&!runStates.has(state)?'正在收队':names[state]||state,
    active:runStates.has(state)||held.length>0,attention:pending>0||reviewStates.has(state)||cleaning>0,
    done:Math.max(0,Math.min(total,done)),total,unit,pending,cleaning,sessions:held,reason:safeText(reason)};
}
export function parallelActivity(kind,job,owned) {
  if(!job && !values(owned).length)return null;
  const rename=kind==='rename',key=rename?'pokefleet_trainer_rename_v1':'pokefleet_training_v1';
  const lanes=job?.parallel?.lanes?.map(l=>l.values[key]).filter(Boolean) || (job?[job]:[]);
  const total=job?.parallel?.accountIds?.length ?? job?.selection?.accountIds?.length ?? job?.rows?.length ?? 0;
  const cleanup=job?.cleanup,closed=new Set((cleanup?.rows||[]).filter(x=>['released','offline'].includes(x.state)).map(x=>String(x.cid)));
  const closing=job?.stoppedAt && !cleanup?.finishedAt?(job.stoppedSessions||[]).filter(x=>!closed.has(String(x.cid))).map(x=>x.cid):[];
  const used=[],doneIds=new Set();let done=0,pending=0,nextRetry=null;
  for(const lane of lanes){
    if(!job?.stoppedAt)for(const wait of [lane.recovery,...(lane.readDeferrals||[])]){
      if(wait?.nextAt&&(!nextRetry||wait.nextAt<nextRetry.nextAt))nextRetry=wait;
    }
    if(rename) {
      for(const row of lane.rows||[]) {
        if(['success','failed','skipped'].includes(row.status))doneIds.add(String(row.cid));
        if(!job?.stoppedAt && runStates.has(lane.state) && row.status==='checking')used.push(row.cid);
      }
    }else done+=Number(lane.accountIndex)||0;
    if(lane.pending){
      pending++;
      if(!job?.stoppedAt&&runStates.has(lane.state))used.push(lane.pending.cid??lane.pending.credentialId);
    }
    if(!job?.stoppedAt&&runStates.has(lane.state)&&lane.rows?.[lane.index]?.state==='running')used.push(lane.rows[lane.index].credentialId);
  }
  return batchActivity({kind,id:job?.id,state:job?.state||'stopping',done:rename?doneIds.size:done,total,pending,
    sessions:sessions(owned,used,closing),reason:job?.parallel?.awaitCapacity?'等待 LPM 空闲名额':nextRetry?'等待重试 · '+(nextRetry.reason||'稍后继续读取')+' · 下次检查 '+new Date(nextRetry.nextAt).toLocaleTimeString('zh-CN',{hour12:false}):job?.message});
}
export function archivedTrainingActivities(archives, currentId) {
  const result=[];
  for(const job of archives||[]) {
    if(job.id===currentId||job.cleanup?.finishedAt)continue;
    const activity=parallelActivity('training',{...job,state:'stopping',stoppedAt:true},null);
    if(activity?.cleaning)result.push({...activity,archived:true,label:'精灵培养 · 已结束批次收队',reason:'正在后台确认本批会话已释放'});
  }
  return result;
}
const dailyKeys={
  dailyNames:['pokefleet_daily_names_job_v1','pokefleet_daily_name_sessions_v1'],
  dailyGifts:['pokefleet_daily_gifts_v1','pokefleet_daily_gift_sessions_v1'],
  daily:['pokefleet_daily_interaction_v1','pokefleet_daily_session_v1']
};
export async function dailyActivities(storage,kinds=Object.keys(dailyKeys)) {
  const keys=kinds.flatMap(k=>dailyKeys[k]||[]);
  const data=await storage.get(keys);
  const [job,owned,gift,giftSessions,lists,scanSession]=Object.values(dailyKeys).flat().map(k=>data[k]);
  const rows=job?.rows||[],gifts=gift?.rows||[],result=[];
  if(job||values(owned).length)result.push(batchActivity({kind:'dailyNames',id:job?.id,listId:job?.listId,state:job?.state||'stopping',
    done:rows.filter(r=>['done','skipped','failed'].includes(r.state)).length,total:rows.length,
    sessions:sessions(owned,rows.filter(r=>r.state==='reading').map(r=>r.cid),rows.filter(r=>r.cleanupError).map(r=>r.cid)),
    reason:job?.message}));
  if(gift||values(giftSessions).length)result.push(batchActivity({kind:'dailyGifts',id:gift?.token,listId:gift?.listId,state:gift?.state||'stopping',
    done:gifts.filter(r=>!['pending','running'].includes(r.state)).length,total:gifts.length,unit:'条好友记录',
    pending:gifts.filter(r=>['review','pending-result'].includes(r.state)).length,
    sessions:sessions(giftSessions,gifts.filter(r=>r.state==='running').map(r=>r.mainId)),reason:gift?.cleanupError||gift?.message}));
  for(const list of lists||[]){
    const run=list.activeRun,scanning=list.state==='reading';
    if(!scanning && !['starting','running','verify','review'].includes(run?.state) && list.state!=='review')continue;
    const mains=list.mains||[],state=scanning?'reading':run?.state||list.state;
    const done=mains.filter(m=>m.status==='ready'||m.status==='error').length;
    result.push(batchActivity({kind:'daily',id:list.id,listId:list.id,label:'每日互动 · '+safeText(list.name||'好友名单'),state,
      done:scanning||!run?done:0,total:scanning||!run?mains.length:0,unit:scanning||!run?'个大号':'个账号',groupId:run?.groupId,runId:scanning?null:run?.runId,pending:['verify','review'].includes(state)?1:0,
      sessions:sessions(scanning?scanSession:null),reason:list.message}));
  }
  return result.filter(Boolean);
}
