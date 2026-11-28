import {ONLINE_STATUSES,TASK_TERMINAL_STATUSES} from './api.js';

// This journal is independent of the queue: preview can also open a session.
// Persist ownership BEFORE activate; never take ownership of an existing session.
export const TRAINING_SESSION_KEY='pokefleet_training_session_v1';
export const TRAINING_OWNER='training';
export function createTrainingSessions({api,storage,isProtected=async()=>false,
  sessionKey=TRAINING_SESSION_KEY,activityLabel='培养',pollAttempts=45,pollInterval=2000,delay=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now(),notify=()=>{}}){
  const read=async()=>(await storage.get(sessionKey))[sessionKey];
  const save=async value=>storage.set({[sessionKey]:value});
  const issue=(message,code='TRAINING_SESSION_REVIEW')=>Object.assign(Error(message),{code});
  async function status(){
    const s=await api.sessionStatus({noAuthRetry:true,timeoutMs:15000});
    if(!Array.isArray(s?.sessions))throw issue('账号会话读取不完整，暂不切换账号','TRAINING_READ_STATE');
    return s;
  }
  const find=(s,cid)=>s.sessions.find(r=>String(r.credential_id)===String(cid));
  const online=s=>s&&ONLINE_STATUSES.has(String(s.status).toLowerCase());
  async function idle(cid){
    const tasks=await api.listTasks({noAuthRetry:true,timeoutMs:15000});
    if(!Array.isArray(tasks))throw issue('任务状态读取不完整，未切换账号','TRAINING_READ_STATE');
    if(tasks.some(t=>String(t.credential_id)===String(cid)&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())))
      throw issue(`CID ${cid} 仍有任务运行，等待任务结束后再轮换`,'TRAINING_BUSY');
  }
  async function waitFor(cid,predicate){
    for(let n=0;n<pollAttempts;n++){
      const session=find(await status(),cid);if(predicate(session))return session;
      if(n+1<pollAttempts)await delay(pollInterval);
    }
    throw issue(`CID ${cid} 会话结果尚未确认；继续核对状态，不会重复上线`,'TRAINING_SESSION_PENDING');
  }
  async function release({acknowledge=false}={}){
    let owned=await read();if(!owned)return;
    let current=find(await status(),owned.cid);
    if(!current || acknowledge && ['offline','disconnected','inactive'].includes(String(current.status).toLowerCase())){
      if(owned.phase==='activating'&&!acknowledge)throw issue(`CID ${owned.cid} 上线结果不确定，请在 LPM 确认离线后解除待核对`,'TRAINING_SESSION_PENDING');
      await save(null);return;
    }
    if(await isProtected(owned.cid))throw issue(`CID ${owned.cid} 已设为保留账号，请在 LPM 处理会话后再清理`);
    if(!online(current))current=await waitFor(owned.cid,s=>!s||online(s));
    if(!current){await save(null);return;}
    if(current.tethered_to||current.leader_credential_id)throw issue(`CID ${owned.cid} 已加入编队，未自动下线；请先在 LPM 处理`);
    await idle(owned.cid);
    owned={...owned,phase:'closing'};await save(owned);notify(`正在下线${activityLabel}账号 CID ${owned.cid}`);
    let error;try{await api.deactivate(Number(owned.cid),{noAuthRetry:true,timeoutMs:25000});}catch(e){error=e;}
    try{await waitFor(owned.cid,s=>!s);}catch(e){if([401,403].includes(Number(error?.status)))throw error;if(e.code||e.status||e.transport||e.name==='TimeoutError')throw e;throw issue(error?.message||e.message);}
    await save(null);
  }
  async function ensure(cid){
    cid=String(cid);if(!Number.isSafeInteger(Number(cid))||Number(cid)<1)throw issue('账号编号无效');
    let owned=await read();
    if(owned&&owned.cid!==cid){await release();owned=null;}
    let s=await status(),current=find(s,cid);
    // A formerly confirmed online session may disconnect. Only a complete
    // status response can release this ownership and permit a fresh activation.
    if(owned?.phase==='online'&&!current){await save(null);owned=null;}
    if(owned){
      if(owned.phase==='closing'){await release();owned=null;s=await status();current=find(s,cid);}
      else{
        if(!online(current))current=await waitFor(cid,online);
        if(owned.phase!=='online')await save({...owned,phase:'online'});
        return;
      }
    }
    // Includes connecting sessions from other clients: never log them out.
    if(current){if(!online(current))await waitFor(cid,online);return;}
    if(await isProtected(cid))throw issue(`CID ${cid} 是保留账号，请先手动上线再培养`,'TRAINING_PROTECTED');
    const max=Number(s.max_sessions);
    if(!Number.isSafeInteger(max)||max<1||s.sessions.length>=max)throw issue('没有空闲的账号登录名额；保留现有在线账号，等待名额释放','TRAINING_BUSY');
    await idle(cid);
    owned={cid,phase:'activating',at:now()};await save(owned);notify(`正在上线${activityLabel}账号 CID ${cid}`);
    try{await api.activate(Number(cid),{noAuthRetry:true,timeoutMs:25000});}
    catch(e){
      if(e.requestNotSent)throw e;
      // A definite rejection is safe to discard only after confirming absence.
      if([400,401,403,404,409,412,422,429].includes(Number(e.status))&&!find(await status(),cid))await save(null);
      else {await waitFor(cid,online);await save({...owned,phase:'online'});return;}
      throw e;
    }
    await waitFor(cid,online);await save({...owned,phase:'online'});
  }
  return {ensure,release,status:read};
}
