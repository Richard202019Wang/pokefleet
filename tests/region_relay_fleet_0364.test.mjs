import assert from 'node:assert/strict';
import * as fleet from '../extension/lib/fleet.js';
import {RELAY_RECEIPTS,relayRemaining} from '../extension/lib/relay_runtime.js';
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
    focus:async()=>{events.push('focus');return {ok:true};},getPlayer:async id=>{events.push('player:'+id);return {name:'Trainer'+id,team:1};},listStampRallies:async()=>[],
    tether:async(l,f)=>{events.push('tether:'+f);sessions.get(f).tethered_to=l;return {ok:true};},untether:async id=>{events.push('untether:'+id);sessions.get(id).tethered_to=null;return {ok:true};},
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
    pushSummary:(level,title,message)=>events.push({notification:title,message}),
    queueInventoryCapture:async(rows,source,scope)=>events.push({capture:rows.map(r=>r.id),scope}),onCaptureFleetState:()=>{},onSettled:()=>{}});
  api.createTask=api.createTaskEnsured;
  const cfg={poolIds:[1,2,3,4],batchSize:3,autoBatchSize:false,tether:true,onboardEnabled:false,taskGapMs:0,anchorIds:[9],
    taskTypes:['mega_rotator','raider'],soakMs:60000,earlyExit:true,battleFinish:{mode:'status',timeoutEnabled:false,pollMs:15000,confirmMs:3000},...extra};
  await fleet.startFleet(cfg);await fleet.advanceFleet();
  const f=await fleet.getRawFleet();eq(f.phase, extra.expectedPhase ?? 'soak','reaches expected phase');
  return {api,tasks,sessions,logs,events,fail:value=>{fail=value;},reads:()=>reads,
    pause:(ids,msg='No raid pass available — paused')=>{for(const t of tasks)if(ids.includes(t.credential_id)&&['raider','max_battler'].includes(t.type))t.progress.message=msg;}};
}
async function tick(){clock=Math.max(clock+1000,alarms.get(fleet.FLEET_ALARM)?.when??0);await fleet.advanceFleet();return fleet.getRawFleet();}


const at=s=>{clock=Date.parse('2026-09-07T'+s+'Z');};
async function advanceAt(s){at(s);await fleet.advanceFleet();return fleet.getRawFleet();}
const link=(end,extra={})=>({planId:'test',token:'token',endAt:Date.parse('2026-09-07T'+end+'Z'),admitUntil:Date.parse('2026-09-07T'+end+'Z'),...extra});
const cfg={taskTypes:['raider'],soakMs:3600000,earlyExit:false,battleFinish:{mode:'status',timeoutEnabled:false,pollMs:1000,confirmMs:1000,tailEnabled:true,tailMaxMs:60000,tailIdleMs:30000}};
try{
 at('02:00:00');let h=await setup({...cfg,_relay:link('02:01:00')}),f=await fleet.getRawFleet();
 eq(f.cursor,3,'one batch admitted');eq(alarms.get(fleet.FLEET_ALARM).when<=f.relay.endAt,true,'deadline has a durable alarm');
 f=await advanceAt('02:01:00');eq(f.phase,'soak','deadline uses battle protection');eq(h.events.some(e=>e==='off:1'),false,'battle not disconnected at deadline');eq(h.events.some(e=>e==='on:4'),false,'no new account');
 h.pause([1,2,3]);for(let i=0;i<6;i++){clock+=2000;await fleet.advanceFleet();if((await fleet.getRawFleet()).teardownDone)break;}
 f=await fleet.getRawFleet();eq(f.state,'stopped','safe handoff uses stopped checkpoint');eq(f.teardownDone,true,'cleanup verified');eq(f.relay.held,true,'distinguishes boundary from manual stop');eq(relayRemaining(f),[4],'only untouched account remains');eq(data[RELAY_RECEIPTS][0].remaining,[4],'receipt persisted');eq(h.events.some(e=>e==='on:4'),false,'no late fourth account');eq([...h.sessions.keys()].sort((a,b)=>a-b),[9,10],'anchors and protected preserved');

 at('03:00:00');h=await setup({...cfg,taskTypes:['max_battler'],_relay:link('03:01:00'),battleFinish:{...cfg.battleFinish,tailMaxMs:6000}});f=await advanceAt('03:01:00');eq(f.phase,'soak','Max uses existing tail protection');f=await advanceAt('03:01:10');eq(f.teardownDone,true,'Max protection cap forces cleanup');eq(data[RELAY_RECEIPTS][0].report.rows.some(r=>r.cid===1&&r.outcome==='done'),false,'protection cap never counted as done');

 at('04:00:00');h=await setup({taskTypes:['friend_manager'],configSource:'bundle',bundleConfigs:{friend_manager:{open_gifts:true}},battleFinish:{mode:'timer'},soakMs:3600000,earlyExit:false,_relay:link('04:01:00')});f=await advanceAt('04:01:00');eq(f.teardownDone,true,'non-battle task closes at wall deadline');eq(relayRemaining(f),[4],'generic task has same progress semantics');

 at('05:00:00');h=await setup({...cfg,_relay:link('05:10:00',{admitUntil:Date.parse('2026-09-07T05:05:00Z')})});h.pause([1,2,3]);at('05:05:01');for(let i=0;i<6;i++){clock+=2000;await fleet.advanceFleet();if((await fleet.getRawFleet()).teardownDone)break;}f=await fleet.getRawFleet();eq(f.teardownDone,true,'no new batches in closing buffer');eq(h.events.some(e=>e==='on:4'),false,'closing buffer prevents fourth account');

 at('06:00:00');h=await setup({...cfg,_relay:link('06:00:10'),dispatchGroupSize:1,dispatchGapMs:15000,tether:false,expectedPhase:'soak'});await fleet.advanceFleet();at('06:02:00');for(let i=0;i<6;i++){clock+=1000;await fleet.advanceFleet();if((await fleet.getRawFleet()).teardownDone)break;}f=await fleet.getRawFleet();eq(f.teardownDone,true,'cutoff during startup cleans partial batch');eq(h.events.some(e=>e==='on:4'),false,'partial startup never proceeds to next batch');

 at('07:00:00');h=await setup({...cfg,_relay:link('07:01:00'),tether:false,anchorIds:[],refill:{enabled:true,concurrency:2,maxMs:3600000,idleMs:3600000,protectMs:10000,protectAction:'force',pollMs:1000,confirmMs:1000},expectedPhase:'refill'});
 for(let i=0;i<7;i++){clock+=1000;await fleet.advanceFleet();}f=await fleet.getRawFleet();assert.ok(Object.values(f.refill.active).some(j=>j.stage==='running'));checks++;
 f=await advanceAt('07:01:00');eq(Object.values(f.refill.active).some(j=>j.stage==='protect'),true,'independent refill inherits current protection');eq(h.events.some(e=>e==='on:3'),false,'refill admissions close');
 at('07:01:20');for(let i=0;i<12;i++){clock+=3000;await fleet.advanceFleet();if((await fleet.getRawFleet()).teardownDone)break;}f=await fleet.getRawFleet();eq(f.teardownDone,true,'refill waits for all positions offline');eq(relayRemaining(f),[3,4],'refill untouched accounts carry forward');eq(h.events.some(e=>e==='on:3'),false,'no refill after deadline');
 at('08:00:00');h=await setup({taskTypes:['friend_manager'],configSource:'bundle',bundleConfigs:{friend_manager:{open_gifts:true}},battleFinish:{mode:'timer'},soakMs:3600000,strictBatch:false,_relay:link('08:01:00')});
 h.api.deactivate=async id=>{if(id!==1)h.sessions.delete(id);};f=await advanceAt('08:01:00');eq(!!f.relay.held,false,'non-strict original scheme cannot declare relay cleanup with a leaked session');eq(h.events.some(e=>e==='on:4'),false,'leaked session blocks regional handoff');
 console.log('0.3.64 region relay / real fleet integration: '+checks+' assertions passed');
}finally{Date.now=realNow;globalThis.setTimeout=realTimeout;}
