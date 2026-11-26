import assert from 'node:assert/strict';
import { createBatchCandy } from '../extension/lib/fleet_candy.js';
import * as fleet from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';
let checks=0; const eq=(a,b,label)=>{assert.deepEqual(a,b,label);checks++;};
const nativeSetTimeout=globalThis.setTimeout;const nativeNow=Date.now;let clock=Date.now();
Date.now=()=>clock;
globalThis.setTimeout=(fn,ms,...args)=>nativeSetTimeout(()=>{clock+=Number(ms)||0;fn(...args);},0);
const data={}, alarms=new Map();
const local={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),
  set:async obj=>Object.assign(data,structuredClone(obj)), remove:async keys=>{for(const k of Array.isArray(keys)?keys:[keys])delete data[k];}};
globalThis.chrome={storage:{local},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k),getAll:async()=>[]},runtime:{sendMessage:async()=>{}}};
function setup(inventoryStore) {
  for(const k of Object.keys(data))delete data[k];alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const events=[],logs=[],sessions=new Map(),tasks=[];let fail=false;
  const api={
    listCredentials:async()=>[1,2,3].map(id=>({id,label:'account'+id,auth_username:'game'+id})),
    sessionStatus:async()=>({max_sessions:20,sessions:[...sessions.values()]}),
    activate:async id=>{events.push('activate:'+id);sessions.set(id,{credential_id:id,status:'online',tethered_to:null});return {ok:true};},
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
  fleet.initFleet({api,inventoryStore,log:async(l,t)=>logs.push(t),emit:()=>{},restoreToken:async()=>{},
    classifyFailure:e=>({kind:[401,403].includes(e.status)?'auth':'unknown',infra:e.status===0||e.status>=500,temporary:e.status===0||e.status>=500,message:String(e.message)}),
    startHeartbeat:()=>null,stopHeartbeat:()=>{},
    captureStandalone:async item=>{events.push('capture:'+item.id);},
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
  const h=setup();await fleet.startFleet(cfg({inventoryOnly:true}));const f=await finish(h);
  eq(f.state,'done','standalone inventory completes across batches');
  eq(h.events.filter(e=>typeof e==='string'&&e.startsWith('capture:')),['capture:1','capture:2','capture:3'],'captures each frozen account exactly once');
  eq(h.tasks.length,0,'no automation tasks');eq(h.sessions.size,0,'strict cleanup disconnects standalone accounts');
  for(const id of [1,2,3])eq(h.events.indexOf('capture:'+id)<h.events.indexOf('deactivate:'+id),true,'capture completes before disconnect '+id);
  let journal,published=0;
  const readCids=[];
  const parallel=setup({
    save:async value=>{journal=structuredClone(value);},read:async()=>structuredClone(journal),
    wasSaved:async()=>false,publish:async()=>{published++;},capture:async item=>{readCids.push(item.id);}
  });
  await fleet.startFleet(cfg({inventoryOnly:true,inventoryStream:true,inventoryConcurrency:2}));
  const fast=await finish(parallel);
  eq(fast.state,'done','parallel collector reaches a terminal state');
  eq(readCids.sort(),[1,2,3],'parallel phase uses the dedicated reader on the frozen CIDs');
  eq(journal.requested,2,'fixed concurrency retained');
  eq(fast.inventoryProgress.saved,3,'run view counts committed accounts');
  eq(published,1,'rank index updated after collection');
  eq(parallel.sessions.size,0,'all collector sessions released');
  const normal=setup();await fleet.startFleet(cfg({taskTypes:['raider'],tether:true}));await finish(normal);
  const queues=normal.events.filter(e=>e?.source==='fleet-running');
  eq(queues.length,2,'automatic collection receives both batches');
  eq(queues.map(e=>e.phase),['soak','soak'],'enqueue only after soak state is committed');
  eq(queues.map(e=>e.scope.batchNo),[1,2],'queue bound to each batch');
  eq(queues.map(e=>e.ids),[[1,2],[3]],'every activated batch queued');
  eq(normal.tasks.length,2,'original leader task behavior retained');
  console.log(`Inventory fleet integration: ${checks} assertions passed`);
} finally { globalThis.setTimeout=nativeSetTimeout;Date.now=nativeNow; }

