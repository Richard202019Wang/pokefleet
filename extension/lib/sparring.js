import {ONLINE_STATUSES,TASK_TERMINAL_STATUSES} from './api.js';
import {dailyFriends} from './daily_interaction.js';
import {playerGameName} from './daily_name_reader.js';

const norm=value=>String(value||'').trim().toLowerCase();
export const independentGroup='g_00000000000000000000000000000094';
export const loserConfig=Object.freeze({role:'loser',mode:'friendship',league:'master',battle_count:0});

export function sparringConfig(winner,poolIds,maxMinutes=3,releasePair=false){
  winner=Number(winner);
  if(!Number.isSafeInteger(winner)||winner<1)throw Error('请选择正在运行 Friendship Winner 的大号');
  if(!Array.isArray(poolIds)||!poolIds.length)throw Error('请选择对战小号');
  const ids=[...new Set(poolIds.map(Number))].filter(cid=>cid!==winner);
  if(!ids.length||ids.some(cid=>!Number.isSafeInteger(cid)||cid<1))throw Error('小号名单为空或账号编号无效');
  if(!Number.isFinite(maxMinutes)||maxMinutes<1||maxMinutes>60)throw Error('单号等待上限可设为 1 到 60 分钟');
  return {poolIds:ids,strictPoolIds:true,loops:1,batchSize:1,tether:false,onboardEnabled:false,
    configSource:'bundle',taskTypes:['sparring'],bundleConfigs:{sparring:{...loserConfig}},reserve:0,
    releaseUnusedOnline:false,onBatchFailure:'skip',battleFinish:{mode:'timer'},
    refill:{enabled:true,independent:true,sparringWinner:winner,releasePair:releasePair===true,primaryType:'sparring',concurrency:1,
      maxMs:maxMinutes*60000,pollMs:5000,retries:0,retryStartup:0,retryTimeout:0}};
}

export function winnerProblem(winner,sessions,tasks,ownCid){
  const online=sessions.some(s=>Number(s.credential_id)===winner&&ONLINE_STATUSES.has(norm(s.status)));
  if(!online)return '指定大号未在线';
  const live=tasks.filter(t=>(t.type??t.task_type)==='sparring'&&!TASK_TERMINAL_STATUSES.has(norm(t.status)));
  if(live.some(t=>!['winner','loser'].includes(t.config?.role)))return '有对战任务的角色未确认';
  const winners=live.filter(t=>t.config.role==='winner');
  if(winners.length!==1||Number(winners[0].credential_id)!==winner)return '请只保留指定大号的 Winner';
  if(norm(winners[0].status)!=='running'||winners[0].config.mode!=='friendship')return '等待指定大号启动 Friendship Winner';
  if(live.some(t=>t.config.role==='loser'&&Number(t.credential_id)!==ownCid))return '另一个小号仍在对战队列';
  return '';
}

export async function prepareSparring(cfg,creds,api){
  const winner=cfg.refill.sparringWinner;
  const [status,tasks]=await Promise.all([api.sessionStatus(),api.listTasks()]);
  if(!Array.isArray(status?.sessions)||!Array.isArray(tasks))throw Error('无法确认大号运行状态');
  const issue=winnerProblem(winner,status.sessions,tasks);
  if(issue)throw Error(issue);
  const task=tasks.find(t=>Number(t.credential_id)===winner&&t.config?.role==='winner'&&t.status==='running'&&(t.type??t.task_type)==='sparring');
  const league=task.config.league;
  if(cfg.refill.releasePair){
    if(task.id==null || String(task.id)==='')throw Error('无法识别本轮 Winner 任务编号');
    cfg.winnerTaskId=String(task.id);
    const session=status.sessions.find(s=>Number(s.credential_id)===winner);
    cfg.winnerSessionKey=session?.session_id??session?.connected_at??null;
  }
  if(!['great','ultra','master'].includes(league))throw Error('未读到 Winner 的联赛，请刷新对战任务');
  cfg.bundleConfigs.sparring={...loserConfig,league};
  const rows=dailyFriends(await api.getFriends(winner,{cache:'no-store',noAuthRetry:true,timeoutMs:10000}));
  const done=new Set(rows.filter(f=>f.interaction==='done').map(f=>norm(f.codename)));
  // Only authoritative credential game names can skip a login. Labels and logins are not game identities.
  const pool=new Set(cfg.poolIds);
  return creds.filter(c=>pool.has(Number(c.id))&&done.has(norm(c.codename||c.player_name||c.playerName||c.game_name))).map(c=>Number(c.id));
}

// Called only after the entire Loser queue has drained. Each mutation gets
// its own fresh session/task snapshot on a subsequent scheduler tick.
export async function releaseSparringWinner(fleet,io,sessions,tasks,protectedIds,readError){
  const wait=message=>{fleet.message=message;return {wait:5000};};
  const winner=fleet.cfg.refill.sparringWinner;
  if(readError)return wait('释放位置前等待读取状态：'+readError);
  const live=tasks.filter(t=>Number(t.credential_id)===winner&&!TASK_TERMINAL_STATUSES.has(norm(t.status)));
  const session=sessions.find(s=>Number(s.credential_id)===winner);
  const retainedLoser=Object.values(fleet.refill.results).find(row=>row.outcome==='protected'&&fleet.refill.attempts[row.cid]&&sessions.some(s=>Number(s.credential_id)===row.cid));
  if(retainedLoser)return wait('本轮小号已设为保留号，等待确认小号下线');
  if(!session&&!live.length)return {done:true,wait:0};
  if(session && fleet.cfg.winnerSessionKey!=null && (session.session_id??session.connected_at)!==fleet.cfg.winnerSessionKey)
    return wait('大号会话已更换，等待手动确认下线');
  if(protectedIds.has(winner))return wait('大号已设为保留号；等待手动处理或停止本轮');
  if(session?.tethered_to!=null||session?.leader_credential_id!=null||sessions.some(s=>Number(s.tethered_to??s.leader_credential_id)===winner))
    return wait('大号正在编队；等待解除编队后释放');
  const original=t=>String(t.id)===fleet.cfg.winnerTaskId&&(t.type??t.task_type)==='sparring'&&t.config?.role==='winner'&&t.config.mode==='friendship';
  if(live.some(t=>!original(t)))fleet.winnerReassigned=true;
  if(fleet.winnerReassigned)return wait('大号已更换任务，等待手动下线或停止本轮');
  // A manually stopped/replaced Winner grants no ownership of an idle login.
  if(!live.length&&!fleet.winnerStopRequested)return wait('本轮 Winner 已被外部停止；等待大号手动下线');
  try{
    if(live.length){
      fleet.winnerStopRequested=true;
      await io.save(fleet);
      await io.stopTask(fleet.cfg.winnerTaskId);
      return wait('已请求停止本轮 Winner，正在确认任务结束');
    }
    await io.deactivate(winner);
    return wait('已请求大号下线，正在确认位置释放');
  }catch(error){io.auth(error);return wait('释放位置待重试：'+error.message);}
}

export async function sparringBaseline(job,winner,io){
  const name=playerGameName(await io.getPlayer(job.cid));
  const rows=dailyFriends(await io.getFriends(winner)).filter(f=>norm(f.codename)===norm(name));
  if(!rows.length)return {outcome:'not-friends',reason:'指定大号的好友中没有这个小号'};
  if(rows.length!==1||rows[0].interaction==='unknown')throw Error('未能确认指定好友的身份或互动状态');
  if(rows[0].interaction==='done')return {outcome:'already',reason:'开始前已互动'};
  job.friendId=rows[0].playerId;
  return null;
}

export async function pollSparring(job,winner,io,tasks,now,readError){
  if(!readError && now >= (job.friendPollAt||0)){
    job.friendPollAt=now+5000;
    try{
      const row=dailyFriends(await io.getFriends(winner)).find(f=>f.playerId===job.friendId);
      if(row?.interaction==='done')return {outcome:'done',reason:'已确认这对好友今日互动'};
      job.reason=row?.interaction==='pending'?'等待指定好友完成互动':'指定好友状态尚未确认';
    }catch(e){io.auth(e);job.reason='好友状态读取失败：'+e.message;}
    job.checkedAt=now;
    const t=tasks.find(t=>String(t.id)===String(job.taskId)&&Number(t.credential_id)===job.cid);
    if(t&&TASK_TERMINAL_STATUSES.has(norm(t.status)))return {outcome:'review',reason:'对战任务结束，今日互动尚未确认'};
  }
  if(now>=job.deadline)return {outcome:'timeout',reason:'等待互动超时 · '+(readError||job.reason)};
  return null;
}

export function sparringResults(results){
  const counts={newly:0,already:0,skipped:0,reviewIds:[]};
  for(const row of Object.values(results)){
    if(row.outcome==='done')counts.newly++;
    else if(row.outcome==='already')counts.already++;
    else if(['protected','skipped','not-friends'].includes(row.outcome))counts.skipped++;
    else counts.reviewIds.push(row.cid);
  }
  return counts;
}
