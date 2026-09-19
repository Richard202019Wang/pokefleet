import assert from 'node:assert/strict';
import * as fleet from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';
const realNow=Date.now, realTimeout=globalThis.setTimeout;
let clock=Date.parse('2026-09-07T02:00:00Z'),checks=0;
Date.now=()=>clock;
globalThis.setTimeout=(fn,ms,...args)=>realTimeout(()=>{clock+=Number(ms)||0;fn(...args);},0);
const eq=(a,b,s)=>{assert.deepEqual(a,b,s);checks++;};
const data={},alarms=new Map();
const storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),
  set:async v=>Object.assign(data,structuredClone(v)),remove:async keys=>{for(const k of Array.isArray(keys)?keys:[keys])delete data[k];}};
globalThis.chrome={storage:{local:storage},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k),getAll:async()=>[]},runtime:{sendMessage:async()=>{}}};
async function setup(extra={}) {
  for(const k of Object.keys(data))delete data[k];alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  await keep.setKeep({ids:[10],names:[],autoOnline:true});
  const sessions=new Map([9,10].map(cid=>[cid,{credential_id:cid,status:'online',tethered_to:null}]));
  const tasks=[{id:50,credential_id:10,type:'raider',status:'running',progress:{message:'Listen mode — waiting for Richard...'},started_at:new Date(clock-100000).toISOString()}];
  const logs=[],events=[];let nextId=100,fail=false,reads=0;
  const add=(cid,type)=>{const t={id:nextId++,credential_id:cid,type,status:'running',started_at:new Date(clock).toISOString(),progress:{message:'Battle in progress...'}};tasks.push(t);return t;};
  const api={listCredentials:async()=>[1,2,3,4,9,10].map(id=>({id,label:'acct'+id,auth_username:'user'+id})),
    sessionStatus:async()=>({max_sessions:20,sessions:[...sessions.values()]}),
    activate:async id=>{events.push('on:'+id);sessions.set(id,{credential_id:id,status:'online',tethered_to:null});return {ok:true};},
    deactivate:async id=>{events.push('off:'+id);assert.ok(!tasks.some(t=>t.credential_id===id&&t.status==='running'),'stop before disconnect');sessions.delete(id);return {ok:true};},
    focus:async()=>({ok:true}),getPlayer:async id=>({name:'Trainer'+id,team:1}),listStampRallies:async()=>[],
    tether:async(l,f)=>{sessions.get(f).tethered_to=l;return {ok:true};},untether:async id=>{events.push('untether:'+id);sessions.get(id).tethered_to=null;return {ok:true};},
    listTasks:async()=>{reads++;if(fail)throw Object.assign(new Error('backend maintenance'),{status:503});return structuredClone(tasks);},
    stopTask:async id=>{events.push('stop:'+id);const t=tasks.find(t=>String(t.id)===String(id));if(t)t.status='stopped';return {ok:true};},
    listConfigs:async()=>['raider','max_battler','mega_rotator'].map(task_type=>({task_type})),
    createTaskEnsured:async(cid,type)=>{const t=add(cid,type);events.push('create:'+cid+':'+type);
      if(['raider','max_battler'].includes(type))for(const s of sessions.values())if(s.tethered_to===cid)add(s.credential_id,type);
      return t;},
  };
  fleet.initFleet({api,log:async(l,t)=>logs.push(t),emit:()=>{},restoreToken:async()=>{},
    classifyFailure:e=>({kind:e.status===401?'auth':'unknown',temporary:e.status>=500,infra:e.status>=500,message:String(e.message)}),
    startHeartbeat:()=>null,stopHeartbeat:()=>{},acquireOperation:async()=>{},renewOperation:async()=>{},releaseOperation:async()=>{},
    queueInventoryCapture:async(rows,source,scope)=>events.push({capture:rows.map(r=>r.id),scope}),onCaptureFleetState:()=>{},onSettled:()=>{}});
  const cfg={poolIds:[1,2,3],batchSize:3,autoBatchSize:false,tether:true,onboardEnabled:false,taskGapMs:0,anchorIds:[9],
    taskTypes:['mega_rotator','raider'],soakMs:60000,earlyExit:true,battleFinish:{mode:'status',timeoutEnabled:false,pollMs:15000,confirmMs:3000},...extra};
  await fleet.startFleet(cfg);await fleet.advanceFleet();
  const f=await fleet.getRawFleet();eq(f.phase,'soak','reaches waiting after dispatch');
  return {tasks,sessions,logs,events,fail:value=>{fail=value;},reads:()=>reads,
    pause:(ids,msg='No raid pass available — paused')=>{for(const t of tasks)if(ids.includes(t.credential_id)&&['raider','max_battler'].includes(t.type))t.progress.message=msg;}};
}
async function tick(){clock=Math.max(clock+1000,alarms.get(fleet.FLEET_ALARM)?.when??0);await fleet.advanceFleet();return fleet.getRawFleet();}
try {
 const h=await setup({taskTypes:['raider'],anchorIds:[],soloEnabled:true,soloCount:1,soloTaskTypes:['raider'],battleFinish:{mode:'status',raidCountEnabled:true,thresholdEnabled:true,thresholdValue:2,timeoutEnabled:true,timeoutMs:150000,pollMs:5000,confirmMs:1000}});
 const started=clock,createdBefore=h.tasks.filter(t=>t.credential_id===3).length;
 for(const t of h.tasks.filter(t=>[1,2,3].includes(t.credential_id)&&t.type==='raider')){t.config={max_raids:1};t.progress={message:'Scanning...',details:t.credential_id===3?{}:{battles_won:'1',battles_lost:'0'}};}
 await tick();let f=await tick();
 eq(f.state,'done','threshold cleans up with one unknown before timer');
 assert.ok(clock-started<30000,'no long wait for unknown');
 eq(f.batch.battleMonitor.summary.done,2,'unknown never counted done');
 eq(f.batch.battleMonitor.summary.unknown,1,'missing counters remain unknown');
 assert.ok(h.logs.some(s=>s.includes('CID 3')&&s.includes('胜负计数缺失')),'specific unknown account and reason logged');
 eq(Object.values(f.insights.results).find(r=>r.cid===3).outcome,'unknown','run report preserves unknown result');
 eq(h.tasks.filter(t=>t.credential_id===3).length,createdBefore,'unknown not automatically rerun');
 eq(h.tasks.find(t=>t.id===50).status,'running','protected task untouched');
 assert.ok(h.tasks.filter(t=>[1,2,3].includes(t.credential_id)).every(t=>t.status==='stopped'),'batch stopped');
 console.log('0.3.34 fleet integration passed: early threshold cleanup, CID diagnosis, unknown outcome, no rerun and protected task retained.');
} finally {Date.now=realNow;globalThis.setTimeout=realTimeout;}
