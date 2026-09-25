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
    startHeartbeat:()=>null,stopHeartbeat:()=>{},runBatchCandy:a=>runner.runAccount(a),
    acquireOperation:async()=>{},renewOperation:async()=>{},releaseOperation:async()=>{},onSettled:()=>{}});
  return {api,events,logs,tasks,sessions,failNext:()=>{fail=true;}};
}
const candy={enabled:true,preview:false,strategy:'priority',preferred:[150],gapMs:250,regular:{enabled:true,amount:10,reserve:100,accountCap:20,budget:20}};
const config=(more={})=>({poolIds:[1,2],loops:1,autoBatchSize:false,batchSize:2,tether:false,onboardEnabled:false,taskTypes:[],candy,taskGapMs:0,soakMs:30000,...more});
async function finish(h) {
  for(let i=0;i<50;i++){
    await fleet.advanceFleet();const f=await fleet.getRawFleet();
    if(['done','error','stopped'].includes(f.state))return f;
    for(const t of h.tasks)t.status='completed';
    clock=Math.max(clock+1000,alarms.get(fleet.FLEET_ALARM)?.when??0);
  }
  throw new Error('fleet did not settle: '+JSON.stringify(await fleet.getPublicFleet()));
}
try {
  {
    const h=setup();await fleet.startFleet(config());const f=await finish(h);
    eq(f.state,'done','Candy-only finishes');eq(h.events.filter(e=>e.startsWith('candy:')).length,2,'every current batch account handled');
    eq(h.tasks.length,0,'standalone starts no normal task');eq(h.sessions.size,0,'standalone cleans up');
    eq(h.events.some(e=>e.startsWith('tether:')),false,'standalone no tether');
  }
  {
    const h=setup();await fleet.startFleet(config({tether:true,onboardEnabled:true,taskTypes:['raider']}));const f=await finish(h);
    eq(f.state,'done','task+tether run completes');
    const lastCandy=h.events.findLastIndex(e=>e.startsWith('candy:'));
    eq(h.events.findIndex(e=>e.startsWith('tether:'))>lastCandy,true,'all Candy before tether');
    eq(h.events.findIndex(e=>e.startsWith('task:'))>lastCandy,true,'all Candy before dispatch');
    eq(h.events.filter(e=>e.startsWith('task:')).length,1,'original leader-only task behavior preserved');
  }
  {
    const h=setup();await fleet.startFleet(config({taskTypes:['raider'],candy:{enabled:false}}));const f=await finish(h);
    eq(f.state,'done','disabled normal run finishes');eq(h.events.some(e=>e.startsWith('read:')||e.startsWith('candy:')),false,'disabled zero Candy reads/writes');
    eq(h.tasks.length,2,'normal independent dispatch unchanged');
  }
  {
    const h=setup();await fleet.startFleet({symbiosis:{enabled:true,loops:1,pages:[
      {id:'a',name:'A',cfg:config({poolIds:[1]})},
      {id:'b',name:'B',cfg:config({poolIds:[2],candy:{...candy,preferred:[384],regular:{...candy.regular,amount:3}}})},
    ]}});const f=await finish(h);
    eq(f.state,'done','symbiosis Candy-only finishes');
    eq(h.events.filter(e=>e.startsWith('candy:')),['candy:1:150:10:1301','candy:2:384:3:1301'],'different pages use different candidate/count');
  }
  {
    const h=setup();h.failNext();await fleet.startFleet(config());const f=await finish(h);
    eq(f.state,'done','POST service error recovers and finishes');
    eq(h.events.filter(e=>e.startsWith('candy:1:')).length,1,'uncertain account never re-posted after maintenance');
    eq(h.events.filter(e=>e.startsWith('candy:2:')).length,1,'next account continues once');
    eq(h.logs.some(t=>t.includes('冻结')),true,'service interruption freezes progress');
  }
  {
    const h=setup();let active=0,peak=0;const post=h.api.useRareCandy;
    h.api.useRareCandy=async(...a)=>{active++;peak=Math.max(peak,active);await new Promise(r=>nativeSetTimeout(r,15));const out=await post(...a);active--;return out;};
    await fleet.startFleet(config({candy:{...candy,concurrency:2,regular:{...candy.regular,budget:15}}}));const f=await finish(h);
    eq(f.state,'done','parallel Candy-only finishes');eq(peak,2,'different account debits overlap');
    eq(h.events.filter(e=>e.startsWith('candy:')).reduce((n,e)=>n+Number(e.split(':')[3]),0),15,'parallel fleet respects shared budget');
  }
  {
    const h=setup();let active=0,peak=0;const stops=[];
    h.api.teleport=async(id,lat)=>{active++;peak=Math.max(peak,active);stops.push([id,lat]);await new Promise(r=>nativeSetTimeout(r,10));active--;};
    await fleet.startFleet(config({candy:{enabled:false},coordEnabled:true,coordConcurrency:2,coordMode:'tour',coordOrder:'by_account',coordDwellMs:100,coordPoints:[{lat:1,lon:2},{lat:3,lon:4}]}));const f=await finish(h);
    eq(f.state,'done','parallel coordinates finish without tether');eq(peak,2,'individual teleport requests overlap');
    eq(stops.filter(s=>s[0]===1),[[1,1],[1,3]],'first account keeps point order');eq(stops.filter(s=>s[0]===2),[[2,1],[2,3]],'second account keeps point order');
    eq(h.events.some(e=>e.startsWith('tether:')),false,'coordinate mode never requires a leader');
  }
  console.log(`Batch Candy fleet integration: ${checks} assertions passed`);
} finally {Date.now=nativeNow;globalThis.setTimeout=nativeSetTimeout;}
