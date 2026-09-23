// User-requested whole-workspace disconnect. The hold survives restarts and
// remains set until explicitly released; ordinary keep-account guards stay on.
export const DISCONNECT_KEY='pokefleet_disconnect_all_v1';
export const DISCONNECT_ALARM='pokefleet_disconnect_all';
const cleanupPath=p=>/^\/api\/session\/(deactivate|untether)$/.test(p)||/^\/api\/automation\/tasks\/[^/]+\/stop$/.test(p);
export function createDisconnectAll(io){
 let running=false,starting=false,held=false,ready=false,authorized=new Set();
 const now=()=>io.now?.()??Date.now();
 const read=async()=> (await io.storage.get(DISCONNECT_KEY))[DISCONNECT_KEY]??null;
 async function save(s){await io.storage.set({[DISCONNECT_KEY]:s});io.emit?.({evt:'disconnectAllProgress',data:s});}
 async function isHeld(){if(!ready){const saved=await read();if(!ready){held=!!saved?.held;ready=true;}}return held;}
 async function guard(path,method){if(!/^(GET|HEAD)$/i.test(method)&&await isHeld()&&!cleanupPath(path)&&path!=='/api/auth/login')throw Error('全部断开保护中：请在账号页点击“解除断开保护”后再启动新操作');}
 const allow=(id,options)=>running&&options?.disconnectAll===true&&authorized.has(Number(id));
 async function start({acknowledge=false}={}){
  if(!acknowledge)throw Error('请确认断开当前 LPM 空间的全部账号（含保留账号）');
  if(starting||running)throw Error('全部断开正在处理，请查看进度');
  starting=true;held=true;ready=true;
  try{const old=await read();if(old?.state==='running')return old;
   const s={held:true,state:'running',phase:'stopping',startedAt:now(),attempt:0,rows:[],message:'正在停止自动任务，等待已发出的操作结束'};
   await save(s);await io.wake(100);return s;
  }finally{starting=false;}
 }
 function sessions(value){if(!Array.isArray(value?.sessions))throw Error('会话状态不完整，不能确认已全部断开');
  const rows=value.sessions.filter(s=>!['offline','disconnected','inactive'].includes(s.status));
  if(rows.some(s=>!Number.isSafeInteger(Number(s.credential_id))||Number(s.credential_id)<=0))throw Error('会话编号无效，无法核对');return rows;}
 async function tick(){
  if(running||starting)return;running=true;
  let s;
  try{
   s=await read();if(!s?.held||s.state!=='running')return;held=true;ready=true;
   if(!s.sourcesStopped){await io.pauseSources();s.sourcesStopped=true;await save(s);}
   if(await io.inFlight()){s.message='已停止后续操作，等待在途请求结束后全部断开';await save(s);await io.wake(2000);return;}
   await io.restoreToken();
   const live=sessions(await io.api.sessionStatus());
   authorized=new Set(live.map(r=>Number(r.credential_id)));
   for(const r of live)if(!s.rows.some(x=>x.id===Number(r.credential_id)))s.rows.push({id:Number(r.credential_id),state:'pending'});
   s.phase='disconnecting';s.attempt++;s.message=`正在断开 ${live.length} 个会话（第 ${s.attempt} 轮）`;await save(s);
   let cursor=0;
   await Promise.all(Array.from({length:Math.min(4,live.length)},async()=>{while(cursor<live.length){
    const row=live[cursor++],id=Number(row.credential_id),record=s.rows.find(x=>x.id===id),options={disconnectAll:true,timeoutMs:10000};
    try{
     // Same request as the recorded LPM button; handles tethered sessions too.
     try{await io.api.deactivate(id,options);}catch(error){
      if(!error.automationActive&&!/tether|automation_active/i.test(String(error.code)+' '+error.message))throw error;
      const tasks=await io.api.listTasks();if(!Array.isArray(tasks))throw Error('任务状态不完整');
      for(const task of tasks.filter(t=>Number(t.credential_id)===id&&!['completed','failed','stopped','cancelled','error'].includes(t.status)))await io.api.stopTask(task.id,options);
      if(row.tethered_to!=null)await io.api.untether(id,options);
      await io.api.deactivate(id,options);
     }
     record.state='submitted';delete record.error;
    }catch(error){record.state='unconfirmed';record.error=error.message;}
   }}));
   const remaining=sessions(await io.api.sessionStatus()),ids=new Set(remaining.map(r=>Number(r.credential_id)));
   for(const row of s.rows)if(!ids.has(row.id)){row.state='disconnected';delete row.error;}
   s.remaining=[...ids];
   if(!ids.size){s.state='done';s.finishedAt=now();s.message=`已确认全部断开，共 ${s.rows.length} 个账号。自动任务保持停止，预约保持暂停。`;}
   else if(s.attempt>=3){s.state='review';s.message=`仍有 ${ids.size} 个会话未断开，可点击“全部断开”重试；自动上号仍被阻止。`;}
   else {s.message=`剩余 ${ids.size} 个会话，稍后复查并重试`;await io.wake(3000);}
   await save(s);
  }catch(error){if(s){s.state='review';s.message='断开结果待核对：'+error.message;await save(s);}}
  finally{authorized.clear();running=false;}
 }
 async function release(){
  if(running||starting)throw Error('仍在断开，请等待结果');
  const s=await read();if(!s?.held)return s;
  if(s.state!=='done')throw Error('请先重试并确认全部断开，再解除保护');
  if(await io.inFlight()||await io.unsettled())throw Error('旧任务仍在收尾，请稍后再解除保护');
  await save({...s,held:false,releasedAt:now(),message:'断开保护已解除；旧任务与预约不会自动恢复'});held=false;ready=true;return read();
 }
 async function recover(){if((await read())?.state==='running')await io.wake(100);}
 return {start,tick,release,recover,status:read,isHeld,guard,allow};
}
