import {createTrainingSessions} from './training_sessions.js';
export const DAILY_NAME_SESSIONS='pokefleet_daily_name_sessions_v1';
// Independent ownership per account, serialized journal writes. Existing online
// accounts are borrowed by training_sessions and never enter this journal.
export function createDailyNameSessions({api,storage,legacy,isProtected,check=()=>{},sessionIO={}}){
 let writes=Promise.resolve();const lanes=new Map();
 const read=async()=>(await storage.get(DAILY_NAME_SESSIONS))[DAILY_NAME_SESSIONS]??{};
 const lane=cid=>{cid=String(cid);if(!lanes.has(cid))lanes.set(cid,createTrainingSessions({api:{sessionStatus:(...a)=>api.sessionStatus(...a),listTasks:(...a)=>api.listTasks(...a),deactivate:(...a)=>api.deactivate(...a),activate:(...a)=>{try{check();}catch(e){throw Object.assign(e,{status:400});}return api.activate(...a);}},isProtected,...sessionIO,sessionKey:DAILY_NAME_SESSIONS,activityLabel:'游戏名字读取',storage:{
  get:async()=>({[DAILY_NAME_SESSIONS]:(await read())[cid]}),
  set:value=>{const task=writes.catch(()=>{}).then(async()=>{const map=await read();if(value[DAILY_NAME_SESSIONS])map[cid]=value[DAILY_NAME_SESSIONS];else delete map[cid];await storage.set({[DAILY_NAME_SESSIONS]:Object.keys(map).length?map:null});});writes=task;return task;},
 }}));return lanes.get(cid);};
 return {
  ensure:cid=>lane(cid).ensure(cid),
  status:async()=>{const map=await read(),old=await legacy.status();return old||Object.keys(map).length?{legacy:old,accounts:map}:null;},
  release:async()=>{const map=await read();const results=await Promise.allSettled([legacy.release(),...Object.keys(map).map(cid=>lane(cid).release())]);lanes.clear();const error=results.find(r=>r.status==='rejected');if(error)throw error.reason;},
 };
}
