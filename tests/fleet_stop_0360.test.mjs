import assert from 'node:assert/strict';
import {createFleet} from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';
import {ApiError} from '../extension/lib/api.js';
const realTimeout=globalThis.setTimeout,realNow=Date.now;
let now=Date.parse('2026-09-26T22:00:00Z');Date.now=()=>now;
globalThis.setTimeout=(fn,ms,...args)=>realTimeout(()=>{now+=ms||0;fn(...args);},0);
const data={},alarms=new Map(),copy=structuredClone;
globalThis.chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,copy(data[k])])),set:async v=>Object.assign(data,copy(v)),remove:async k=>delete data[k]}},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k)},runtime:{sendMessage:async()=>{}}};
let checks=0;
const eq=(a,b,msg)=>{assert.deepEqual(a,b,msg);checks++;};
async function setup(){
 for(const k of Object.keys(data))delete data[k];alarms.clear();keep.resetKeepCacheForTests();await keep.setKeep({ids:[10],names:[],autoOnline:true});
 const f=createFleet(),sessions=new Map([9,10].map(id=>[id,{credential_id:id,status:'online',tethered_to:null}])),tasks=[],events=[];
 let fail=null,block=null,malformed=false,authBlock=null;
 const api={listCredentials:async()=>[1,2,9,10].map(id=>({id,label:'acct'+id})),sessionStatus:async()=>malformed?{}:{max_sessions:20,sessions:[...sessions.values()]},
 activate:async id=>{events.push('activate:'+id);sessions.set(id,{credential_id:id,status:'online',tethered_to:null});},deactivate:async id=>{events.push('deactivate:'+id);sessions.delete(id);},
 focus:async()=>{},getPlayer:async()=>({name:'Test',team:1}),tether:async(l,id)=>{sessions.get(id).tethered_to=l;},untether:async id=>{events.push('untether:'+id);if(sessions.has(id))sessions.get(id).tethered_to=null;},
 listTasks:async opts=>{if(block)await block;if(fail)throw fail;return copy(tasks);},stopTask:async id=>{events.push('stop:'+id);const t=tasks.find(t=>t.id===id);if(t)t.status='stopped';},
 listConfigs:async()=>[{task_type:'raider'}],createTaskEnsured:async(cid,type)=>{const t={id:tasks.length+1,credential_id:cid,type,status:'running',started_at:new Date(now).toISOString(),progress:{message:'Battle in progress'}};tasks.push(t);events.push('task:'+cid);return t;}};
 const deps={api,restoreToken:async()=>{if(authBlock)await authBlock;},log:async()=>{},emit:()=>{},startHeartbeat:()=>null,stopHeartbeat:()=>{},classifyFailure:e=>({kind:e.status===401?'auth':'unknown',message:e.message,temporary:e.status>=500||e.name==='TimeoutError',infra:e.status>=500}),acquireOperation:async()=>{},renewOperation:async()=>{},releaseOperation:async()=>events.push('released')};
 f.initFleet(deps);await f.startFleet({poolIds:[1,2],batchSize:2,autoBatchSize:false,onboardEnabled:false,tether:true,anchorIds:[9],taskTypes:['raider'],soakMs:60000,earlyExit:false,battleFinish:{mode:'timer'}});await f.advanceFleet();eq((await f.getRawFleet()).phase,'soak','setup reached soak');
 return {f,deps,tasks,sessions,events,fail:v=>fail=v,block:v=>block=v,malformed:v=>malformed=v,authBlock:v=>authBlock=v};
}
const flush=()=>new Promise(r=>realTimeout(r,10));
async function waitStop(f){for(let i=0;i<100;i++){const s=await f.getRawFleet();if(s.teardownDone||s.stopCleanupAttempt>0)return s;await flush();}throw Error('stop cleanup did not settle');}
try{
 let h=await setup(),f=await h.f.getRawFleet();f.phase='teardown';const savedCursor=f.cursor;h.fail(new ApiError('HTTP 502',{status:502}));await h.f.advanceFleet();
 f=await h.f.getRawFleet();eq(f.state,'waiting','anchor 502 is temporary, not terminal');eq(f.maintenanceHalt,true,'automatic retry enabled');eq(f.phase,'teardown','original phase retained');eq(f.cursor,savedCursor,'cursor retained');assert.ok(alarms.get(h.f.FLEET_ALARM).when>now);checks++;
 h.fail(null);now=f.serviceRetryAt;await h.f.advanceFleet();f=await h.f.getRawFleet();if(f.phase==='gap'){now=Math.max(now+1000,alarms.get(h.f.FLEET_ALARM)?.when??0);await h.f.advanceFleet();}eq((await h.f.getRawFleet()).state,'done','same batch recovers after service returns');eq(h.events.filter(e=>e==='activate:1').length,1,'no duplicate account activation');

 h=await setup();f=await h.f.getRawFleet();f.phase='teardown';let release;h.block(new Promise(r=>release=r));const chain=h.f.advanceFleet();await flush();
 const accepted=await Promise.race([h.f.stopFleet({waitForCleanup:false}),new Promise((_,reject)=>realTimeout(()=>reject(Error('stop request blocked')),200))]);eq(accepted.pending,true,'accept stop before blocked read returns');eq(data.pokefleet_fleet.state,'stopped','stop persisted immediately');eq(h.events.some(e=>e.startsWith('deactivate:')),false,'no cleanup while old chain is still in flight');
 await assert.rejects(h.f.confirmOfflineStop({id:f.id,confirmed:true}),/尚未返回/);checks++;
 release();h.block(null);await chain;f=await waitStop(h.f);eq(f.teardownDone,true,'cleanup follows old chain');eq(h.events.filter(e=>e==='activate:1').length,1,'stop never activates next accounts');eq([...h.sessions.keys()],[9,10],'protected and anchor sessions preserved');

 h=await setup();await h.f.handleFleetError(Error('old teardown failure'));f=await h.f.getRawFleet();h.fail(new ApiError('HTTP 502',{status:502}));await h.f.stopFleet({waitForCleanup:true});f=await h.f.getRawFleet();eq(f.state,'stopped','error run accepts stop');eq(f.teardownDone,false,'outage not called cleanup success');eq(f.stopCleanupAttempt,1,'retry persisted');
 // Simulate relaunch of the engine using the persisted stop record.
 const restored=createFleet();restored.initFleet(h.deps);await restored.rehydrateFleet();assert.ok(alarms.has(restored.FLEET_ALARM));checks++;
 await assert.rejects(restored.confirmOfflineStop({id:f.id}),/请先/);await assert.rejects(restored.confirmOfflineStop({id:'stale',confirmed:true}),/运行已变化/);checks+=2;
 const originalBatch=copy(f.batch),originalCursor=f.cursor,stats=copy(f.stats);
 await restored.confirmOfflineStop({id:f.id,confirmed:true});f=await restored.getRawFleet();eq(f.teardownDone,true,'manual offline confirmation releases local state');eq(f.cursor,originalCursor,'progress retained');eq(f.stats,stats,'stats retained');eq(f.batch.taskIds,originalBatch.taskIds,'task evidence retained');eq(f.batch.cleanupSnapshot.source,'user-confirmed','manual evidence distinguished');eq(alarms.has(restored.FLEET_ALARM),false,'phase alarm cleared');eq(alarms.has(restored.FLEET_WATCHDOG_ALARM),false,'watchdog cleared');eq((await restored.getRunReports()).current.state,'stopped','report preserved');
 const reopened=createFleet();reopened.initFleet(h.deps);await reopened.rehydrateFleet();eq(alarms.has(reopened.FLEET_ALARM),false,'confirmed stop does not restart after relaunch');
 await assert.rejects(reopened.resumeFleet(),/没有可恢复/);checks++;
 eq((await reopened.getRawFleet()).state,'stopped','later token arrival cannot revive a manually ended run');

 h=await setup();await h.f.handleFleetError(new ApiError('expired',{status:401}));f=await h.f.getRawFleet();
 eq(f.authHalt,true,'real authentication failure retains a login checkpoint');
 let finishLogin;h.authBlock(new Promise(resolve=>finishLogin=resolve));const authResume=h.f.resumeFleet();await flush();
 await h.f.confirmOfflineStop({id:f.id,confirmed:true});finishLogin();await assert.rejects(authResume,/没有可恢复|停止/);checks++;
 eq((await h.f.getRawFleet()).state,'stopped','manual end wins against in-flight login recovery');

 h=await setup();h.malformed(true);await h.f.stopFleet();f=await h.f.getRawFleet();eq(f.teardownDone,false,'malformed session response cannot confirm offline');h.malformed(false);await h.f.stopFleet();eq((await h.f.getRawFleet()).teardownDone,true,'retry cleanup after valid read');
 console.log(`0.3.60 fleet stop/recovery: ${checks} checks passed`);
}finally{globalThis.setTimeout=realTimeout;Date.now=realNow;}
