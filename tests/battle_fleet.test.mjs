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
    teleport:async cid=>{assert(!sessions.get(cid).tethered_to);events.push('fly:'+cid);},
    syncPokemon:async cid=>{assert(!sessions.get(cid).tethered_to);events.push('hp:'+cid);return [{id:String(10000+cid),hp:0,max_hp:100}];},
    smartHealBulk:async(cid,p,opts)=>{opts.beforeSend();assert(!sessions.get(cid).tethered_to);events.push('heal:'+cid);return {healed:p.length};},
    tether:async(l,f)=>{events.push('bind:'+f);sessions.get(f).tethered_to=l;return {ok:true};},untether:async id=>{events.push('untether:'+id);sessions.get(id).tethered_to=null;return {ok:true};},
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
  const flight={coordEnabled:true,coordPoints:[{lat:1,lon:2}],coordMode:'fixed',coordDwellMs:100};
  const on=await setup({...flight,healBeforeTasks:true});
  const activeIds=[1,2,3,9];
  for(const key of ['fly','hp','heal']){
    eq(on.events.filter(x=>typeof x==='string'&&x.startsWith(key+':')).sort(),activeIds.map(id=>key+':'+id).sort(),key+' covers entire batch');
    for(const id of activeIds)assert(on.events.indexOf(key+':'+id)<on.events.findIndex(x=>typeof x==='string'&&x.startsWith('bind:')));
  }
  const current=await fleet.getRawFleet();
  await fleet.controlRun({id:current.id,action:'healCurrent',batchNo:current.batchNo,activatedAt:current.batch.activatedAt});
  on.pause([1,2,3]);await tick();await tick();
  for(const cid of [1,2,3]){
    const last=on.events.lastIndexOf('heal:'+cid);assert(last>on.events.indexOf('create:1:raider'));assert(last<on.events.indexOf('off:'+cid));
  }
  const off=await setup({...flight});
  eq(off.events.filter(x=>typeof x==='string'&&x.startsWith('hp:')),[],'switch off produces no health reads');
  const stopped=await fleet.getRawFleet();await fleet.controlRun({id:stopped.id,action:'healCurrent',batchNo:stopped.batchNo,activatedAt:stopped.batch.activatedAt});
  await fleet.stopFleet();await fleet.advanceFleet();
  eq(off.events.filter(x=>typeof x==='string'&&x.startsWith('heal:')),[],'manual stop never spends medicine');
  await setup({battleFinish:{mode:'timer'}});
  const checkpoint=await fleet.getRawFleet();
  delete checkpoint.cfg.battleFinish;delete checkpoint.batch.battleMonitor;
  checkpoint.phase='dispatch';checkpoint.state='running';checkpoint.soakUntil=null;
  await storage.set({pokefleet_fleet:checkpoint});fleet.resetFleetCacheForTests();
  await fleet.advanceFleet();
  const restored=await fleet.getRawFleet();
  eq(restored.phase,'soak','legacy dispatch checkpoint resumes in Timer mode');
  eq(Number.isFinite(restored.soakUntil),true,'legacy checkpoint retains timer deadline');
  await fleet.stopFleet();await fleet.advanceFleet();
  let h=await setup();let f=await fleet.getRawFleet();
  eq(f.soakUntil,null,'no deadline when timeout off');
  eq(f.batch.battleMonitor.targets.map(t=>t.cid),[1,2,3],'all followers included, anchors and keep excluded');
  eq(h.events.filter(e=>e.capture).at(-1).capture,[1,2,3],'capture queued for unbounded soak');
  h.pause([1]);let before=h.reads();f=await tick();eq(h.reads()-before,1,'one list request checks entire group');
  eq(f.batch.battleMonitor.summary.done,1,'leader done does not imply followers done');eq(f.phase,'soak','wait for remaining followers');
  h.pause([2,3]);f=await tick();eq(f.phase,'soak','first all-paused read waits for confirmation');
  fleet.resetFleetCacheForTests();f=await tick();eq(f.state,'done','restored confirmation completes entire run');
  eq([...h.sessions.keys()].sort((a,b)=>a-b),[9,10],'anchor and keep stay online');
  eq(h.tasks.find(t=>t.id===50).status,'running','unrelated protected account task untouched');
  eq(h.tasks.filter(t=>[1,2,3].includes(t.credential_id)).every(t=>t.status==='stopped'),true,'auto follower tasks stopped during cleanup');

  h=await setup({battleFinish:{mode:'status',timeoutEnabled:false,thresholdEnabled:true,thresholdKind:'count',thresholdValue:2}});
  h.pause([1,2]);await tick();f=await tick();eq(f.state,'done','count threshold releases batch before last account');

  h=await setup({taskTypes:['max_battler'],battleFinish:{mode:'status',timeoutEnabled:true,timeoutMs:60000,thresholdEnabled:true,thresholdKind:'percent',thresholdValue:50}});
  h.pause([1],'Max battles reached (1/1) — paused');h.pause([2],'Insufficient Max Particles (daily loot cap reached) — paused');
  await tick();f=await tick();eq(f.state,'done','Max messages plus percent threshold finish early');

  h=await setup({taskTypes:['max_battler'],battleFinish:{mode:'status',timeoutEnabled:false}});
  h.pause([1,2],'Insufficient Max Particles (daily loot cap reached) — paused until reset');
  await tick();f=await tick();eq(f.phase,'soak','particle pauses cannot bypass the original all-account threshold');
  h.pause([3],'Not enough Max Particles — paused until reset');
  f=await tick();eq(f.phase,'soak','last capped account requires confirmation');
  f=await tick();eq(f.state,'done','Max batch advances after the final pause is confirmed');

  h=await setup({battleFinish:{mode:'status',timeoutEnabled:true,timeoutMs:20000}});
  h.fail(true);f=await tick();eq(f.batch.battleMonitor.summary.unknown,3,'service failure marks whole group unknown');
  eq(f.batch.battleMonitor.candidateSince,null,'failure cannot confirm');
  const deadline=f.soakUntil;eq(alarms.get(fleet.FLEET_ALARM).when,deadline,'backoff never schedules past timer deadline');
  h.fail(false);f=await tick();eq(f.state,'done','timer still ends run after failed status query');

  h=await setup({battleFinish:{mode:'status',timeoutEnabled:false,observeOnly:true}});
  h.pause([1,2,3]);await tick();f=await tick();eq(f.phase,'soak','observation cannot trigger early exit');
  clock=f.soakUntil;f=await tick();eq(f.state,'done','observation uses original timer');

  h=await setup({poolIds:[1,2,3,4],batchSize:3,battleFinish:{mode:'status',timeoutEnabled:false,thresholdEnabled:true,thresholdValue:3}});
  h.pause([1,2,3]);await tick();f=await tick();
  for(let n=0;n<10&&f.batchNo<2;n++)f=await tick();
  eq(f.batchNo,2,'next short batch starts');eq(f.batch.battleMonitor.summary.required,1,'tail count clamped to actual 1');
  h.pause([4]);await tick();f=await tick();eq(f.state,'done','short tail can finish');

  h=await setup({battleFinish:{mode:'status',waitForBattle:true,timeoutEnabled:false,thresholdEnabled:true,thresholdValue:2}});
  h.pause([1,2]);await tick();f=await tick();
  eq(f.phase,'soak','threshold cannot stop remaining battle');
  eq(f.batch.battleMonitor.summary.battling,1,'one remaining battle tracked');
  h.pause([3],'Rejoining battle (1)...');f=await tick();eq(f.phase,'soak','rejoining battle protected');
  h.pause([3],'In lobby (0 players) — waiting...');f=await tick();eq(f.phase,'soak','battle ended still requires fresh confirmation');
  fleet.resetFleetCacheForTests();f=await tick();eq(f.state,'done','waiting follower permits confirmed threshold cleanup after restart');
  eq([...h.sessions.keys()].sort((a,b)=>a-b),[9,10],'guard preserves anchors and keep');

  h=await setup({battleFinish:{mode:'status',waitForBattle:true,timeoutEnabled:true,timeoutMs:30000,thresholdEnabled:true,thresholdValue:2}});
  h.pause([1,2]);await tick();f=await tick();eq(f.state,'done','hard deadline overrides battle guard');

  h=await setup({battleFinish:{mode:'status',timeoutEnabled:true,timeoutMs:10000,tailEnabled:true,tailThresholdValue:2,tailMaxMs:30000,confirmMs:1000}});
  h.pause([1,2]);h.pause([3],'Catching raid boss...');f=await tick();
  eq(f.phase,'soak','deadline now waits for catch despite threshold');
  eq(f.batch.battleMonitor.tail.targets.map(r=>r.cid),[3],'only catcher frozen above threshold');
  const tailDeadline=f.batch.battleMonitor.tail.deadline;
  fleet.resetFleetCacheForTests();h.pause([3]);await tick();f=await tick();
  eq(f.state,'done','catch completes after persisted confirmation');
  eq(f.batch.battleMonitor.tail.deadline,tailDeadline,'reload cannot extend grace');

  h=await setup({battleFinish:{mode:'status',timeoutEnabled:true,timeoutMs:10000,tailEnabled:true,tailThresholdValue:3,tailMaxMs:10000,confirmMs:1000}});
  h.pause([1]);f=await tick();eq(f.batch.battleMonitor.tail.waitForBattle,true,'below threshold waits battle');
  h.fail(true);fleet.resetFleetCacheForTests();f=await tick();eq(f.phase,'soak','outage is not battle completion');
  h.fail(false);clock=f.batch.battleMonitor.tail.deadline;f=await tick();eq(f.state,'done','tail cap still forces strict cleanup');
  eq(h.logs.some(line=>line.includes('收尾等待达到上限')),true,'forced cleanup names outstanding accounts');

  h=await setup();h.pause([1,2,3]);await tick();
  const follower=h.tasks.find(t=>t.credential_id===3&&t.type==='raider');h.tasks.splice(h.tasks.indexOf(follower),1);
  f=await tick();eq(f.batch.battleMonitor.summary.unknown,1,'record rolling out invalidates completion');eq(f.phase,'soak','missing follower cannot end unbounded wait');
  h.tasks.push(follower);await fleet.stopFleet();for(let i=0;i<8;i++){await new Promise(r=>realTimeout(r,5));f=await fleet.getRawFleet();if(f.teardownDone)break;}
  eq(f.state,'stopped','manual stop works without timer');
  console.log(`Battle fleet integration: ${checks} assertions passed`);
} finally {Date.now=realNow;globalThis.setTimeout=realTimeout;}
