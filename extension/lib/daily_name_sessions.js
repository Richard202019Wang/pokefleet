import {createTrainingSessions} from './training_sessions.js';
export const DAILY_NAME_SESSIONS='pokefleet_daily_name_sessions_v1';
// Independent ownership per account, serialized journal writes. Existing online
// accounts are borrowed by training_sessions and never enter this journal.
export function createDailyNameSessions({api,storage,legacy,isProtected,check=()=>{},sessionIO={},sessionKey=DAILY_NAME_SESSIONS,activityLabel='游戏名字读取'}){
 let writes=Promise.resolve();const lanes=new Map();
 const read=async()=>(await storage.get(sessionKey))[sessionKey]??{};
 // Concurrent lanes may share an in-flight read, never a completed/stale snapshot.
 const reading=new Map();
 function shared(method,options){
  if(!reading.has(method))reading.set(method,Promise.resolve().then(()=>api[method](options)).then(result=>{
   if(method!=='sessionStatus'||!Array.isArray(result?.sessions))return result;
   return {...result,sessions:result.sessions.filter(s=>!['offline','inactive','disconnected'].includes(String(s.status).toLowerCase()))};
  }).finally(()=>reading.delete(method)));
  return reading.get(method);
 }
 const sessionStatus=options=>shared('sessionStatus',options);
 function checkActivation(){try{check();}catch(error){throw Object.assign(error,{status:400});}}
 const sessionApi={sessionStatus,listTasks:options=>shared('listTasks',options),
  deactivate:(...args)=>api.deactivate(...args),
  activate:async(cid,options)=>{
   if(await isProtected(cid))throw Object.assign(Error('账号已设为保留'),{status:400});
   checkActivation();
   return api.activate(cid,{...options,beforeSend:checkActivation});
  }};
 const lane=cid=>{cid=String(cid);if(!lanes.has(cid))lanes.set(cid,createTrainingSessions({api:sessionApi,isProtected,...sessionIO,sessionKey,activityLabel,storage:{
  get:async()=>({[sessionKey]:(await read())[cid]}),
  set:value=>{const task=writes.catch(()=>{}).then(async()=>{const map=await read();if(value[sessionKey])map[cid]=value[sessionKey];else delete map[cid];await storage.set({[sessionKey]:Object.keys(map).length?map:null});});writes=task;return task;},
 }}));return lanes.get(cid);};
 return {
  sessionStatus,ensure:cid=>lane(cid).ensure(cid),
  async releaseOne(cid){await lane(cid).release();lanes.delete(String(cid));},
  status:async()=>{const map=await read(),old=await legacy.status();return old||Object.keys(map).length?{legacy:old,accounts:map}:null;},
  release:async()=>{const map=await read();const results=await Promise.allSettled([legacy.release(),...Object.keys(map).map(cid=>lane(cid).release())]);lanes.clear();const error=results.find(r=>r.status==='rejected');if(error)throw error.reason;},
 };
}
