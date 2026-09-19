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
  const cfg={poolIds:[1,2,3],batchSize:3,autoBatchSize:false,tether:true,onboardEnabled:false,taskGapMs:0,anchorIds:[9],
    taskTypes:['mega_rotator','raider'],soakMs:60000,earlyExit:true,battleFinish:{mode:'status',timeoutEnabled:false,pollMs:15000,confirmMs:3000},...extra};
  await fleet.startFleet(cfg);await fleet.advanceFleet();
  const f=await fleet.getRawFleet();eq(f.phase, extra.expectedPhase ?? 'soak','reaches expected phase');
  return {tasks,sessions,logs,events,fail:value=>{fail=value;},reads:()=>reads,
    pause:(ids,msg='No raid pass available — paused')=>{for(const t of tasks)if(ids.includes(t.credential_id)&&['raider','max_battler'].includes(t.type))t.progress.message=msg;}};
}
async function tick(){clock=Math.max(clock+1000,alarms.get(fleet.FLEET_ALARM)?.when??0);await fleet.advanceFleet();return fleet.getRawFleet();}

const windows=[{start:1,end:23},{start:31,end:54}];
const wc={windowEnabled:true,windowNotify:true,windows,soakMs:600000,earlyExit:false,battleFinish:{mode:'timer'}};
const at=s=>{clock=Date.parse('2026-09-07T'+s+'Z');};
async function advanceAt(s){at(s);await fleet.advanceFleet();return fleet.getRawFleet();}
try {
  at('02:21:00');let h=await setup(wc),f=await fleet.getRawFleet();
  const start=f.soakClock.updatedAt;
  eq(f.soakClock.paused,false,'allowed timer starts after dispatch');
  eq(alarms.get(fleet.FLEET_ALARM).when,Math.min(start+15000,Date.parse('2026-09-07T02:23:00Z')),'health wake stays within the closing boundary');
  f=await advanceAt('02:23:00');
  const saved=f.soakClock.remainingMs;
  eq(saved,600000-(clock-start),'only active window elapsed');
  eq(f.soakClock.paused,true,'rest freezes timer');
  eq(f.soakUntil,null,'rest has no wall-clock timeout');
  eq(h.events.some(e=>typeof e==='string'&&e.startsWith('off:')),false,'window close never disconnects');
  const taskCount=h.events.filter(e=>typeof e==='string'&&e.startsWith('create:')).length;
  f=await advanceAt('02:29:00');eq(f.soakClock.remainingMs,saved,'rest does not consume timer');
  fleet.resetFleetCacheForTests();
  f=await advanceAt('02:31:00');eq(f.soakClock.remainingMs,saved,'worker recovery preserves remaining time');
  eq(f.soakClock.paused,false,'timer resumes at opening');
  eq(h.events.filter(e=>typeof e==='string'&&e.startsWith('create:')).length,taskCount,'resume does not redispatch tasks');
  at('02:39:30');await fleet.advanceFleet();eq((await fleet.getRawFleet()).state,'done','timer finishes after allowed duration');
  eq(h.logs.filter(s=>s.includes('Timer 暂停')).length,1,'pause transition logged once');
  eq(h.logs.filter(s=>s.includes('Timer 恢复')).length,1,'resume transition logged once');
  eq(h.events.some(e=>e.notification==='Timer 暂停'),true,'pause has Discord summary');
  eq(h.events.some(e=>e.notification==='Timer 恢复'),true,'resume has Discord summary');

  at('02:24:00');h=await setup({...wc,windowPrelogin:true,expectedPhase:'await_window',onboardEnabled:true});f=await fleet.getRawFleet();
  eq(f.batch.activated.length,3,'batch prelogged during rest');
  eq(f.batch.taskIds.length,0,'prelogin creates no tasks');
  eq(h.events.some(e=>typeof e==='string'&&/^(player|focus|tether|create)/.test(e)),false,'no initialization or tether in prelogin');
  eq(h.events.some(e=>e.capture),false,'prelogin never starts capture');
  eq(h.events.some(e=>e.notification==='预登录完成，等待开工'),true,'prelogin has Discord summary');
  eq(f.batch.battleMonitor,null,'prelogin has no completion monitor');
  const reads=h.reads();fleet.resetFleetCacheForTests();
  f=await advanceAt('02:27:00');eq(f.phase,'await_window','waiting checkpoint recovers');
  eq(h.reads(),reads,'waiting does not read historical task completion');
  f=await advanceAt('02:31:00');eq(f.phase,'soak','opening runs initialization and dispatch');
  eq(f.soakClock.remainingMs,600000,'timer starts fresh only after dispatch');
  eq(h.events.some(e=>typeof e==='string'&&e.startsWith('player:')),true,'normal initialization happens at opening');
  eq(h.events.some(e=>e.notification==='执行时段恢复，开始本批'),true,'opening has Discord summary');
  await fleet.stopFleet();await fleet.advanceFleet();

  at('02:24:00');h=await setup({...wc,windowPrelogin:true,expectedPhase:'await_window'});
  await fleet.stopFleet();await fleet.advanceFleet();f=await fleet.getRawFleet();
  eq(f.teardownDone,true,'manual stop cleans prelogged batch');
  eq([...h.sessions.keys()].sort((a,b)=>a-b),[9,10],'protected accounts remain on manual stop');
  eq(h.events.some(e=>typeof e==='string'&&e.startsWith('create:')),false,'manual stop cannot launch pending tasks');

  at('02:24:00');h=await setup({...wc,windowPrelogin:true,expectedPhase:'await_window'});
  h.sessions.delete(2);f=await advanceAt('02:31:00');
  eq(h.events.some(e=>e.notification==='预登录复查失败'),true,'offline account reported at opening');
  eq(h.events.some(e=>typeof e==='string'&&e.startsWith('create:')),false,'missing account prevents dispatch');
  eq(f.batchAttempt,2,'failed verification retries same frozen batch');
  await fleet.stopFleet();await fleet.advanceFleet();

  at('02:21:00');h=await setup({...wc,symbiosis:{enabled:true,loops:1,pages:[
    {id:'one',name:'Page one',cfg:{...wc,poolIds:[1,2,3],batchSize:3,autoBatchSize:false,taskTypes:['raider'],tether:true,
      battleFinish:{mode:'status',timeoutEnabled:false,pollMs:5000,confirmMs:1000}}},
    {id:'two',name:'Page two',cfg:{...wc,poolIds:[4],batchSize:1,autoBatchSize:false,taskTypes:['raider'],tether:false,
      windowPrelogin:true,windows:[{start:40,end:50}]}}
  ]}});
  h.pause([1,2,3]);await advanceAt('02:24:00');f=await advanceAt('02:24:05');
  for(let n=0;n<5&&f.phase!=='await_window';n++){await fleet.advanceFleet();f=await fleet.getRawFleet();}
  eq(f.phase,'await_window','next symbiosis page prelogs independently');
  eq(f.preloginUntil,Date.parse('2026-09-07T02:40:00Z'),'next page uses its own window');
  eq(f.batch.activated,[4],'next page uses its own pool');
  await fleet.stopFleet();await fleet.advanceFleet();

  at('02:21:00');h=await setup({...wc,poolIds:[1,2,3,4],windowPrelogin:true,batchGapMs:0,
    battleFinish:{mode:'status',timeoutEnabled:true,timeoutMs:600000,pollMs:5000,confirmMs:1000}});
  h.pause([1,2,3]);
  await advanceAt('02:24:00');f=await advanceAt('02:24:05');
  for(let n=0;n<5&&f.phase!=='await_window';n++){await fleet.advanceFleet();f=await fleet.getRawFleet();}
  eq(f.phase,'await_window','state completion cleans and prelogs next batch during rest');
  eq(f.batch.activated,[4],'only one next batch prelogged');
  const firstOn=h.events.indexOf('on:4'),lastOff=Math.max(...[1,2,3].map(id=>h.events.indexOf('off:'+id)));
  eq(firstOn>lastOff,true,'strict previous cleanup before next login');
  eq(f.batch.taskIds.length,0,'new batch cannot inherit completion tasks');
  await fleet.stopFleet();await fleet.advanceFleet();

  at('02:21:00');h=await setup({...wc,battleFinish:{mode:'status',timeoutEnabled:false,pollMs:5000,confirmMs:1000,
    thresholdEnabled:true,thresholdValue:2,waitForBattle:true}});
  h.pause([1,2]);f=await advanceAt('02:24:00');
  eq(f.phase,'soak','ongoing battle still blocks during rest');
  h.pause([3],'In lobby (0 players) — waiting...');
  await advanceAt('02:24:05');f=await advanceAt('02:24:10');
  eq(f.state,'done','guard releases when battle ends during rest');
  at('02:24:00');h=await setup({...wc,windowPrelogin:false,expectedPhase:'connect'});
  eq(h.events.some(e=>typeof e==='string'&&e.startsWith('on:')),false,'prelogin off preserves batch start gate');
  await fleet.stopFleet();await fleet.advanceFleet();
  console.log('Window fleet integration: '+checks+' assertions passed');
} finally {Date.now=realNow;globalThis.setTimeout=realTimeout;}
