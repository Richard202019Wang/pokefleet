await import(process.env.FAKE_INDEXEDDB_AUTO_URL || '../desktop/node_modules/fake-indexeddb/auto/index.mjs');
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
function setup() {
  for(const k of Object.keys(data))delete data[k];alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const events=[],logs=[],sessions=new Map(),tasks=[];let fail=false;
  const api={
    listCredentials:async()=>[1,2,3].map(id=>({id,label:'account'+id,auth_username:'game'+id})),
    sessionStatus:async()=>({max_sessions:20,sessions:[...sessions.values()]}),
    activate:async id=>{events.push('activate:'+id);sessions.set(id,{credential_id:id,status:'online',tethered_to:null});return {ok:true};},
    deactivate:async id=>{events.push('deactivate:'+id);sessions.delete(id);return {ok:true};},
    getPlayer:async id=>({name:'Player'+id,team:1,pokemon_count:id===2?20:90,max_pokemon_storage:100,total_items:id===2?20:90,max_item_storage:100}), onboard:async()=>({team:1}),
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
    captureStandalone:async item=>{events.push('capture:'+item.id);},
    queueInventoryCapture:async(rows,source,scope)=>{const current=await fleet.getRawFleet();events.push({source,scope,phase:current.phase,ids:rows.map(r=>r.id)});},
    runBatchCandy:a=>runner.runAccount(a),
    acquireOperation:async()=>{},renewOperation:async()=>{},releaseOperation:async()=>{},onSettled:()=>{}});
  return {api,events,logs,tasks,sessions,failNext:()=>{fail=true;}};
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
  for(const [kind,task] of [['pokemon','box_cleanup'],['item','item_cleanup']]){
    const h=setup();
    await fleet.startFleet(cfg({poolIds:[1,2],batchSize:1,capacityCleanup:{filters:{kind,threshold:80},presetName:'QA'},configSource:'bundle',bundleConfigs:{[task]:{keep:'QA'}},taskTypes:[task],onBatchFailure:'skip',batchAttempts:1,taskAttempts:1}));
    const result=await finish(h);
    eq(result.state,'done',kind+' finishes and cleans up');
    eq(h.tasks.map(t=>[t.credential_id,t.type,t.config]),[[1,task,{keep:'QA'}]],kind+' dispatches only the still-unhealthy selected account');
    eq(result.capacityResults[1].state,'success','confirmed completed task is success');
    eq(result.capacityResults[2].state,'skipped','recovered account is skipped');
    eq(h.sessions.size,0,'no sessions left');
    eq(h.events.includes('activate:3'),false,'unselected account never activated');
    eq(h.events.indexOf('read:1')<h.events.indexOf('task:1'),true,'live read precedes destructive task');
  }
  const {saveRolePreset}=await import('../extension/lib/role_presets.js');
  const h=setup();
  const p=await saveRolePreset({name:'Shared solo',plan:{taskTypes:['item_cleanup'],configSource:'bundle',bundleConfigs:{item_cleanup:{keep:70}}}});
  const page=ids=>cfg({poolIds:ids,taskTypes:['raider'],soloEnabled:true,soloIds:ids,soloCount:1,soloRolePresetRef:'role:'+p.id,tether:false});
  await fleet.startFleet({symbiosis:{enabled:true,loops:1,pages:[{id:'a',name:'A',cfg:page([1])},{id:'b',name:'B',cfg:page([2])}]}});
  await saveRolePreset({id:p.id,name:'Edited',plan:{taskTypes:['item_cleanup'],configSource:'bundle',bundleConfigs:{item_cleanup:{keep:10}}}});
  const result=await finish(h);eq(result.state,'done','shared role works across symbiosis pages');
  eq(h.tasks.map(t=>[t.credential_id,t.type,t.config]),[[1,'item_cleanup',{keep:70}],[2,'item_cleanup',{keep:70}]],'both pages use the startup snapshot and own account pools');
  console.log(`Capacity cleanup and role integration: ${checks} assertions passed`);
} finally { globalThis.setTimeout=nativeSetTimeout;Date.now=nativeNow; }
