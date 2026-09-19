import assert from 'node:assert/strict';
import { createBatchCandy } from '../extension/lib/fleet_candy.js';
import * as fleet from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';
let checks=0; const eq=(a,b,label)=>{assert.deepEqual(a,b,label);checks++;};
const nativeSetTimeout=globalThis.setTimeout;const nativeNow=Date.now;let clock=Date.now();
Date.now=()=>clock;
globalThis.setTimeout=(fn,ms,...args)=>nativeSetTimeout(()=>{clock+=Number(ms)||0;fn(...args);},0);
let pausePromise, pauseAt, pauseBatch; const loginPause=process.argv.includes("--pause-login");const pauseMode=process.argv.includes("--pause")||loginPause;const failMode=process.argv.includes("--fail-capture");
const data={}, alarms=new Map();
const local={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),
  set:async obj=>Object.assign(data,structuredClone(obj)), remove:async keys=>{for(const k of Array.isArray(keys)?keys:[keys])delete data[k];}};
globalThis.chrome={storage:{local},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k),getAll:async()=>[]},runtime:{sendMessage:async()=>{}}};
function setup() {
  for(const k of Object.keys(data))delete data[k];alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const events=[],logs=[],sessions=new Map(),tasks=[];let fail=false;
  const api={
    listCredentials:async()=>Array.from({length:80},(_,i)=>i+1).map(id=>({id,label:'account'+id,auth_username:'game'+id})),
    sessionStatus:async()=>({max_sessions:20,sessions:[...sessions.values()]}),
    activate:async id=>{events.push('activate:'+id);sessions.set(id,{credential_id:id,status:'online',tethered_to:null});if(loginPause&&!pausePromise){const f=await fleet.getRawFleet();pauseAt=clock;pauseBatch=f.batchNo;events.push('pause-request');pausePromise=fleet.controlRun({id:f.id,action:'pauseAdmissions'});await pausePromise;}return {ok:true};},
    deactivate:async id=>{events.push('deactivate:'+id);sessions.delete(id);return {ok:true};},
    getPlayer:async id=>({name:'Player'+id,team:1}), onboard:async()=>({team:1}),
    focus:async()=>({ok:true}), listStampRallies:async()=>[],
    tether:async(leader,follower)=>{events.push('tether:'+follower);sessions.get(follower).tethered_to=leader;return {ok:true};},
    untether:async id=>{sessions.get(id).tethered_to=null;return {ok:true};},
    listTasks:async()=>tasks,stopTask:async id=>{const t=tasks.find(t=>t.id===id);if(t)t.status='stopped';return {ok:true};},
    listConfigs:async()=>[{task_type:'raider'}],
    createTaskEnsured:async(id,type,config)=>{events.push('task:'+id);const t={id:tasks.length+10,credential_id:id,type,status:'running',config};tasks.push(t);return t;},
    syncPokemon:async id=>{events.push('read:'+id);return {data:[{pokedex_id:150,pokemon_id:String(id*100),pokemon_name:'Mewtwo'}, {pokedex_id:384,pokemon_id:String(id*100+1),pokemon_name:'Rayquaza'}]};},
    syncInventory:async()=>({data:{items:[{item_id:1301,count:150}]}}),
    useRareCandy:async(id,species,count,item)=>{events.push(`candy:${id}:${species}:${count}:${item}`);if(fail){fail=false;throw Object.assign(new Error('backend unavailable'),{status:503});}return {status:'SUCCESS'};},
  };
  const runner=createBatchCandy({api,storage:local});
  fleet.initFleet({api,log:async(l,t)=>logs.push(t),emit:()=>{},restoreToken:async()=>{},
    classifyFailure:e=>({kind:[401,403].includes(e.status)?'auth':'unknown',infra:e.status===0||e.status>=500,temporary:e.status===0||e.status>=500,message:String(e.message)}),
    startHeartbeat:()=>null,stopHeartbeat:()=>{},
    captureStandalone:async item=>{events.push({capture:item.id,at:clock});if(pauseMode&&!loginPause&&!pausePromise){const f=await fleet.getRawFleet();pauseAt=clock;pauseBatch=f.batchNo;events.push('pause-request');pausePromise=fleet.controlRun({id:f.id,action:'pauseAdmissions'});}clock+=6000;if(failMode)throw new Error("audit: inventory response rejected");},
    queueInventoryCapture:async(rows,source,scope)=>{const current=await fleet.getRawFleet();events.push({source,scope,phase:current.phase,ids:rows.map(r=>r.id)});},
    runBatchCandy:a=>runner.runAccount(a),
    acquireOperation:async()=>{},renewOperation:async()=>{},releaseOperation:async()=>{},onSettled:()=>{}});
  return {events,logs,tasks,sessions,failNext:()=>{fail=true;}};
}

const cfg=(more={})=>({poolIds:[1,2,3],loops:1,autoBatchSize:false,batchSize:2,taskTypes:[],tether:false,onboardEnabled:false,taskGapMs:0,soakMs:30000,...more});
async function finish(h) {
  for(let i=0;i<50;i++){
    await fleet.advanceFleet(); const f=await fleet.getRawFleet();
    if(['done','error','stopped'].includes(f.state))return f;
    for(const t of h.tasks)t.status='completed';
    clock=Math.max(clock+1000,alarms.get(fleet.FLEET_ALARM)?.when??0);
  }
  throw new Error('did not settle');
}
try {
const h=setup();await fleet.startFleet(cfg({poolIds:Array.from({length:failMode?2:80},(_,i)=>i+1),batchSize:pauseMode&&!loginPause?1:20,activateConcurrency:1,inventoryOnly:true}));
if(failMode){const f=await finish(h);const report=(await fleet.getRunReports()).current;assert.equal(report.counts.failed,2);assert.equal(f.stats.failed,2);console.log('Warehouse capture failures retained in summary PASS');}else{
for(let i=0;i<(pauseMode?1:6);i++){
 await fleet.advanceFleet();const f=await fleet.getRawFleet();const last=h.events.filter(e=>e?.capture).at(-1);
 const wake=alarms.get(fleet.FLEET_ALARM)?.when;
 if(!pauseMode)assert.ok(wake-clock<=1000,'normal progression never waits for safety watchdog');console.log(JSON.stringify({turn:i,batch:f.batchNo,phase:f.phase,completed:f.batch.inventoryDone?.length,lastCapture:last?.capture,idleBeforeNextWakeMs:wake-clock}));
 if(!pauseMode)clock=Math.max(clock,wake??clock);
}
if(pauseMode){await pausePromise;const f=await fleet.getRawFleet();assert.equal(f.batchNo,pauseBatch);assert.equal(f.admissionsPaused,true);assert.ok(!h.events.slice(h.events.indexOf('pause-request')+1).some(e=>typeof e==='string'&&e.startsWith('activate:')));console.log(JSON.stringify({pauseRequestedInBatch:pauseBatch,pauseAcknowledgedInBatch:f.batchNo,paused:f.admissionsPaused,eventsAfterPause:h.events.slice(h.events.indexOf('pause-request')+1)}));await fleet.controlRun({id:f.id,action:"resumeAdmissions"});const resumed=await finish(h);assert.equal(resumed.state,"done");assert.equal(h.events.filter(e=>e?.capture).length,80);assert.equal(resumed.stats.accountsRun,80);assert.equal(new Set(h.events.filter(e=>e?.capture).map(e=>e.capture)).size,80);console.log("Pause/resume processed every account exactly once PASS");}
}
}finally{globalThis.setTimeout=nativeSetTimeout;Date.now=nativeNow;}
