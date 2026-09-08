import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFleet } from '../extension/lib/fleet.js';
const data = {}, alarms = new Map();
globalThis.chrome = { storage: { local: {
 get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in data).map(k => [k, structuredClone(data[k])])),
 set: async values => Object.assign(data, structuredClone(values)), remove: async keys => { for(const k of Array.isArray(keys)?keys:[keys]) delete data[k]; }
}}, alarms: {create: async (n,o)=>alarms.set(n,o),clear:async n=>alarms.delete(n),get:async n=>alarms.get(n)},runtime:{sendMessage:async()=>{}} };
const timeout = globalThis.setTimeout; globalThis.setTimeout=(fn,ms,...args)=>timeout(fn,Math.min(ms,2),...args);
let serial=0;
function setup(list) {
 const logs=[], notices=[], api={sessions:new Map(), tasks:[], activated:[], next:1,
  listCredentials:async()=>[1,2].map(id=>({id,label:'account'+id,auth_username:'user'+id})),
  async sessionStatus(){return {max_sessions:20,sessions:[...this.sessions.values()]};},
  async activate(id){this.activated.push(id);this.sessions.set(id,{credential_id:id,status:'online'});},
  async deactivate(id){this.sessions.delete(id);}, async untether(){},
  async listConfigs(){return [{task_type:'raider'}];}, async listTasks(){return structuredClone(this.tasks);},
  async stopTask(id){this.tasks.find(t=>t.id===id).status='stopped';},
  async listStampRallies(cid){return structuredClone(typeof list==='function'?list(cid):list);},
  async createTaskEnsured(cid,type,config){const t={id:this.next++,credential_id:cid,type,config,status:'running'};this.tasks.push(t);return t;}
 };
 const f=createFleet({stateKey:'stamp_test_'+(++serial)});
 f.initFleet({api,log:async(_,m)=>logs.push(m),emit:()=>{},restoreToken:async()=>{},classifyFailure:e=>({kind:'unknown',message:e.message}),startHeartbeat:()=>null,stopHeartbeat:()=>{},pushSummary:(...a)=>notices.push(a),pushState:()=>{},resetCard:()=>{},acquireOperation:async()=>{},releaseOperation:async()=>{}});
 const cfg={poolIds:[1],batchSize:1,autoBatchSize:false,loops:1,tether:false,onboardEnabled:false,specialResearchEnabled:false,coordEnabled:false,taskTypes:['stamp_rally'],stampAuto:true,stampScope:'all',taskGapMs:0,soakMs:600000,earlyExit:false,strictBatch:true,onBatchFailure:'skip',batchAttempts:1,battleFinish:{mode:'timer'}};
 return {f,api,cfg,logs,notices};
}
const rally={id:'admin_suita',name:'Suita',stop_count:5,stamped:0,rewards_claimed:0,rewards_possible:0};
async function advanceUntil(f,predicate){for(let i=0;i<25;i++){await f.advanceFleet();const s=await f.getRawFleet();if(predicate(s))return s;}throw Error('state did not settle '+JSON.stringify(await f.getRawFleet()));}
await test('empty successful lists skip each batch without retry or failures',async()=>{
 const {f,api,cfg}=setup([]);await f.startFleet({...cfg,poolIds:[1,2]});
 const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.failed,0);assert.equal(api.tasks.length,0);assert.deepEqual(api.activated,[1,2]);
});
await test('no stamp activity does not cancel other tasks',async()=>{
 const {f,api,cfg}=setup([]);await f.startFleet({...cfg,taskTypes:['stamp_rally','raider']});
 await advanceUntil(f,s=>s.phase==='soak');assert.deepEqual(api.tasks.map(t=>t.type),['raider']);await f.stopFleet();
});
await test('real failed task is logged and skipped in unattended mode, never refilled as success',async()=>{
 const {f,api,cfg,logs,notices}=setup([rally]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');
 api.tasks[0].status='failed';api.tasks[0].progress={message:'Failed: rally "admin_suita" not registered after trying 0 open stop(s)'};
 const s=await advanceUntil(f,s=>s.state==='done');assert.equal(api.tasks.length,1);assert.equal(s.stats.skippedBatches,1);assert.ok(logs.some(m=>m.includes('0 open stop(s)')));assert.ok(notices.length);assert.equal(api.sessions.size,0);
});
await test('completion checks the activity and ends without waiting for timer or earlyExit',async()=>{
 let finished=false;const {f,api,cfg}=setup(()=>[{...rally,stamped:finished?5:0}]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');
 finished=true;api.tasks[0].status='completed';const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.failed,0);assert.equal(api.tasks.length,1);
});
await test('completed task without stamp progress cannot endlessly restart the same rally',async()=>{
 const {f,api,cfg,logs}=setup([rally]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');api.tasks[0].status='completed';
 const clock=Date.now;let now=clock();Date.now=()=>now;
 try{
 for(let i=0;i<20;i++){await f.advanceFleet();api.tasks.forEach(t=>t.status='completed');now+=31000;if((await f.getRawFleet()).state==='done')break;}
 const s=await f.getRawFleet();assert.equal(s.state,'done');assert.equal(api.tasks.length,3);assert.equal(s.stats.skippedBatches,1);assert.ok(logs.some(m=>m.includes('进度未变化')));
 }finally{Date.now=clock;}
});
await test('missing progress fields are an error, not an empty completed list',async()=>{
 const {f,api,cfg,logs}=setup([{id:'r',name:'Unknown'}]);await f.startFleet(cfg);const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.skippedBatches,1);assert.equal(api.tasks.length,0);assert.ok(logs.some(m=>m.includes('缺少有效')));
});
await test('reward goal stops a still-running stamp without cancelling another task',async()=>{
 let claimed=0;const {f,api,cfg}=setup(()=>[{...rally,rewards_possible:2,rewards_claimed:claimed}]);
 await f.startFleet({...cfg,stampScope:'rewarded',taskTypes:['stamp_rally','raider']});await advanceUntil(f,s=>s.phase==='soak');
 claimed=2;await f.advanceFleet();assert.equal(api.tasks[0].status,'stopped');assert.equal(api.tasks[1].status,'running');
 await f.advanceFleet();assert.equal((await f.getRawFleet()).phase,'soak');
 api.tasks[1].status='completed';const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.failed,0);
});
await test('failed activity never relogs the same batch even with three batch attempts',async()=>{
 const {f,api,cfg,logs}=setup(cid=>cid===1?[rally]:[]);const create=api.createTaskEnsured.bind(api);
 api.createTaskEnsured=async(...a)=>{const t=await create(...a);t.status='failed';t.progress={message:'not registered: 0 open stops'};return t;};
 await f.startFleet({...cfg,poolIds:[1,2],batchAttempts:3});const s=await advanceUntil(f,s=>s.state==='done');
 assert.equal(api.tasks.length,1);assert.deepEqual(api.activated,[1,2]);assert.equal(s.stats.skippedBatches,1);assert.ok(logs.some(m=>m.includes('account1')));
});
await test('Timer expiry forces cleanup and does not restart the same batch',async()=>{
 const {f,api,cfg,logs}=setup([rally]);await f.startFleet({...cfg,batchAttempts:3});const s=await advanceUntil(f,s=>s.phase==='soak');
 const now=Date.now;const end=now()+cfg.soakMs+1000;Date.now=()=>end;
 try {
 const done=await advanceUntil(f,s=>s.state==='done');assert.equal(api.tasks.length,1);assert.equal(done.stats.skippedBatches,1);assert.ok(logs.some(m=>m.includes('Timer 上限')));assert.equal(api.sessions.size,0);
 } finally {Date.now=now;}
});
await test('string task and credential IDs still detect failures',async()=>{
 const {f,api,cfg}=setup([rally]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');api.tasks[0].id=String(api.tasks[0].id);api.tasks[0].credential_id='1';api.tasks[0].status='failed';api.tasks[0].progress={message:'not registered: no open stops'};
 const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.skippedBatches,1);assert.equal(api.tasks.length,1);
});
await test('completed activity can continue a different eligible activity',async()=>{
 let firstDone=false,secondDone=false;const {f,api,cfg}=setup(()=>[{...rally,stamped:firstDone?5:0},{...rally,id:'next',name:'Next',stop_count:8,stamped:secondDone?8:0}]);
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');firstDone=true;api.tasks[0].status='completed';await f.advanceFleet();assert.equal(api.tasks.length,2);assert.equal(api.tasks[1].config.rally_id,'next');
 secondDone=true;api.tasks[1].status='completed';const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.failed,0);
});
await test('auto selection overrides ordinary preset rally and checks the dispatched activity',async()=>{
 const {savePreset}=await import('../extension/lib/presets.js');const preset=await savePreset({name:'stamp-test',taskType:'stamp_rally',config:{rally_id:'other'}});
 const {f,api,cfg}=setup([rally]);await f.startFleet({...cfg,configSource:'preset',presetIds:{stamp_rally:preset.preset.id}});await advanceUntil(f,s=>s.phase==='soak');assert.equal(api.tasks[0].config.rally_id,'admin_suita');await f.stopFleet();
});
await test('non-auto preset keeps its chosen activity and still checks reward completion',async()=>{
 const {savePreset}=await import('../extension/lib/presets.js');const preset=await savePreset({name:'manual-stamp',taskType:'stamp_rally',config:{rally_id:'manual'}});
 let claimed=0;const {f,api,cfg}=setup(()=>[{...rally,id:'manual',rewards_possible:1,rewards_claimed:claimed}]);
 await f.startFleet({...cfg,stampAuto:false,stampScope:'rewarded',configSource:'preset',presetIds:{stamp_rally:preset.preset.id}});await advanceUntil(f,s=>s.phase==='soak');assert.equal(api.tasks[0].config.rally_id,'manual');
 claimed=1;const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.failed,0);assert.equal(api.tasks.length,1);
});
await test('stamp failure leaves mixed battle running until it finishes or reaches finite Timer',async()=>{
 const {f,api,cfg}=setup([rally]);await f.startFleet({...cfg,taskTypes:['stamp_rally','raider'],battleFinish:{mode:'status',timeoutEnabled:false}});
 const active=await advanceUntil(f,s=>s.phase==='soak');assert.ok(active.soakClock?.remainingMs>0);
 api.tasks.find(t=>t.type==='stamp_rally').status='failed';await f.advanceFleet();
 assert.equal(api.tasks.find(t=>t.type==='raider').status,'running');assert.equal((await f.getRawFleet()).phase,'soak');
 const clock=Date.now;Date.now=()=>clock()+cfg.soakMs+1000;
 try {const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.skippedBatches,1);} finally {Date.now=clock;}
});
await test('refill response without ID is an error, not successful completion',async()=>{
 let first=false;const {f,api,cfg}=setup(()=>[{...rally,stamped:first?5:0},{...rally,id:'next',stop_count:8}]);
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');first=true;api.tasks[0].status='completed';api.createTaskEnsured=async()=>({});
 const s=await advanceUntil(f,s=>s.state==='done');assert.equal(s.stats.skippedBatches,1);
});
await test('missing task record stays unknown and never refills',async()=>{
 const {f,api,cfg}=setup([rally]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');const tasks=api.tasks;api.tasks=[];
 await f.advanceFleet();assert.equal((await f.getRawFleet()).phase,'soak');assert.equal(api.next,2);api.tasks=tasks;await f.stopFleet();
});
await test('failed Suita switches to LEGO and preserves notification without reconnecting',async()=>{
 let complete=false;const {f,api,cfg,logs}=setup(()=>[rally,{...rally,id:'lego',name:'LEGO',type:'interval',stop_count:213,stamped:complete?213:0}]);
 await f.startFleet({...cfg,stampSendNotification:true});await advanceUntil(f,s=>s.phase==='soak');
 api.tasks[0].status='failed';api.tasks[0].progress={message:'not registered after 0 open stops'};
 await f.advanceFleet();assert.equal(api.tasks.length,2);assert.equal(api.tasks[1].config.rally_id,'lego');assert.equal(api.tasks[1].config.send_notification,true);assert.deepEqual(api.activated,[1]);
 complete=true;api.tasks[1].status='completed';const end=await advanceUntil(f,s=>s.state==='done');assert.equal(end.stats.skippedBatches,1);assert.ok(logs.some(s=>s.includes('admin_suita')));
});
await test('manual pinned failure never switches to another rally',async()=>{
 const {f,api,cfg}=setup([rally,{...rally,id:'next'}]);await f.startFleet({...cfg,stampRallyId:rally.id});await advanceUntil(f,s=>s.phase==='soak');api.tasks[0].status='failed';
 await advanceUntil(f,s=>s.state==='done');assert.equal(api.tasks.length,1);
});
await test('interval 0/0 is eligible in rewarded mode and does not finish immediately',async()=>{
 const {f,api,cfg,logs}=setup([{...rally,type:'interval',stop_count:476,id:'POKELID_COLLECTION'}]);
 await f.startFleet({...cfg,stampScope:'rewarded'});await advanceUntil(f,s=>s.phase==='soak');await f.advanceFleet();
 assert.equal(api.tasks[0].status,'running');assert.ok(logs.some(m=>m.includes('奖励进度未知')));await f.stopFleet();
});
await test('pure Timer does not stop a running stamp on reward completion',async()=>{
 let claimed=0;const {f,api,cfg}=setup(()=>[{...rally,rewards_possible:2,rewards_claimed:claimed}]);
 await f.startFleet({...cfg,stampScope:'rewarded',stampEndMode:'timer'});await advanceUntil(f,s=>s.phase==='soak');claimed=2;await f.advanceFleet();assert.equal(api.tasks[0].status,'running');
 api.tasks[0].status='completed';await f.advanceFleet();assert.equal((await f.getRawFleet()).phase,'soak');await f.stopFleet();
});
await test('reverse order freezes reversed pool and activates last account first',async()=>{
 const {f,api,cfg}=setup([]);await f.startFleet({...cfg,poolIds:[1,2],accountOrder:'reverse'});
 assert.deepEqual((await f.getRawFleet()).cfg.poolIds,[2,1]);await advanceUntil(f,s=>s.state==='done');assert.deepEqual(api.activated,[2,1]);
});
await test('unattended malformed stamp list still dispatches other planned tasks',async()=>{
 const {f,api,cfg}=setup([{id:'bad'}]);await f.startFleet({...cfg,taskTypes:['stamp_rally','raider']});
 await advanceUntil(f,s=>s.phase==='soak');assert.deepEqual(api.tasks.map(t=>t.type),['raider']);assert.equal(api.tasks[0].status,'running');
 api.tasks[0].status='completed';const end=await advanceUntil(f,s=>s.state==='done');assert.equal(end.stats.skippedBatches,1);
});
await test('temporary list read failure retries locally without relog',async()=>{
 const {f,api,cfg}=setup([rally]);const read=api.listStampRallies.bind(api);let calls=0;
 api.listStampRallies=async cid=>{if(++calls<3)throw Error('temporary timeout');return read(cid);};
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');assert.equal(calls,3);assert.deepEqual(api.activated,[1]);await f.stopFleet();
});

await test('independent solo Bundle keeps its own stamp activity and notification',async()=>{
 const {f,api,cfg}=setup([rally,{...rally,id:'solo-activity'}]);
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,soloEnabled:true,soloIds:[2],soloTaskTypes:['stamp_rally'],soloConfigSource:'bundle',soloBundleConfigs:{stamp_rally:{rally_id:'solo-activity',catch_only_shiny:true,send_notification:true}}});
 await advanceUntil(f,s=>s.phase==='soak');const t=api.tasks.find(t=>t.credential_id===2);assert.equal(t.config.rally_id,'solo-activity');assert.equal(t.config.send_notification,true);assert.equal(api.tasks.find(t=>t.credential_id===1).config.rally_id,'admin_suita');await f.stopFleet();
});
await test('independent anchor Bundle is not overwritten by the common automatic picker',async()=>{
 const {f,api,cfg}=setup([rally,{...rally,id:'anchor-activity'}]);
 await f.startFleet({...cfg,poolIds:[1],anchorIds:[2],anchorPlans:[{slot:'primary',credentialId:2,taskTypes:['stamp_rally'],configSource:'bundle',bundleConfigs:{stamp_rally:{rally_id:'anchor-activity',send_notification:true}}}]});
 await advanceUntil(f,s=>s.phase==='soak');assert.equal(api.tasks.find(t=>t.credential_id===2).config.rally_id,'anchor-activity');assert.equal(api.tasks.find(t=>t.credential_id===1).config.rally_id,'admin_suita');await f.stopFleet();
});
await test('leader completion waits for current follower reward collection',async()=>{
 let leaderDone=false,followerDone=false;const {f,api,cfg}=setup(cid=>[{...rally,stamped:cid===1?(leaderDone?5:0):(followerDone?5:0)}]);
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 // Real API wrapper accepts a list; keep the mock aligned with the public call.
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true});
 await advanceUntil(f,s=>s.phase==='soak');
 const leader=api.tasks.find(t=>t.credential_id===1);api.tasks.push({id:api.next++,credential_id:2,type:'stamp_rally',status:'running',started_at:new Date().toISOString(),config:{rally_id:'admin_suita'}});
 leaderDone=true;await f.advanceFleet();assert.equal(leader.status,'running');assert.equal((await f.getRawFleet()).phase,'soak');
 followerDone=true;const end=await advanceUntil(f,s=>s.state==='done');assert.equal(end.stats.failed,0);assert.equal(api.tasks.length,2);assert.equal(api.sessions.size,0);
});
await test('failed leader without live followers can switch activity without relogging',async()=>{
 const {f,api,cfg}=setup([rally,{...rally,id:'lego',stop_count:213,type:'interval'}]);api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true});await advanceUntil(f,s=>s.phase==='soak');api.tasks[0].status='failed';api.tasks[0].progress={message:'rally not registered'};
 await f.advanceFleet();assert.equal(api.tasks.length,2);assert.equal(api.tasks[1].config.rally_id,'lego');assert.deepEqual(api.activated,[1,2]);await f.stopFleet();
});
await test('failed follower switches the active leader to next rally without stopping other tasks or resetting Timer',async()=>{
 const {f,api,cfg,logs}=setup([rally,{...rally,id:'lego',stop_count:213,type:'interval'}]);
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true,taskTypes:['stamp_rally','raider']});await advanceUntil(f,s=>s.phase==='soak');
 const before=await f.getRawFleet(),until=before.soakUntil;
 api.tasks.push({id:900,credential_id:2,type:'stamp_rally',config:{rally_id:rally.id},started_at:new Date().toISOString(),status:'failed',progress:{message:'not registered: 0 open stops'}});
 await advanceUntil(f,()=>api.tasks.some(t=>t.config?.rally_id==='lego'));
 assert.equal(api.tasks[0].status,'stopped');assert.equal(api.tasks.find(t=>t.type==='raider').status,'running');
 assert.deepEqual(api.activated,[1,2]);assert.equal((await f.getRawFleet()).soakUntil,until);
 assert.ok(logs.some(m=>m.includes('account2')));await f.stopFleet();
});
await test('rally disappearing after dispatch excludes it for this group and continues LEGO',async()=>{
 let gone=false;const {f,api,cfg}=setup(()=>[...(!gone?[rally]:[]),{...rally,id:'lego',stop_count:213,type:'interval'}]);
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true});await advanceUntil(f,s=>s.phase==='soak');gone=true;
 await advanceUntil(f,()=>api.tasks.some(t=>t.config?.rally_id==='lego'));assert.deepEqual(api.activated,[1,2]);await f.stopFleet();
});
await test('partial LPM recovery waits, supplements only missing member and repairs original leader tether',async()=>{
 const {f,api,cfg}=setup([rally]);api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true});await advanceUntil(f,s=>s.phase==='soak');
 const before=await f.getRawFleet(),until=before.soakUntil;before.sessionCheckedAt=0;api.sessions.delete(2);
 await f.advanceFleet();assert.deepEqual(api.activated,[1,2]);assert.ok((await f.getRawFleet()).sessionRecovery);
 (await f.getRawFleet()).sessionRecovery.lastProgressAt=Date.now()-121000;
 await f.advanceFleet();assert.deepEqual(api.activated,[1,2,2]);
 await f.advanceFleet();
 (await f.getRawFleet()).sessionRecovery.lastProgressAt=Date.now()-121000;
 await f.advanceFleet();await f.advanceFleet();
 const after=await f.getRawFleet();assert.equal(after.sessionRecovery,null);assert.equal(api.sessions.get(2).tethered_to,1);assert.equal(api.tasks.length,1);assert.equal(after.soakUntil,until);await f.stopFleet();
});
await test('lost POST response is reconciled from journal and never submitted twice',async()=>{
 const {f,api,cfg}=setup([rally]);const create=api.createTaskEnsured.bind(api);let calls=0;
 api.createTaskEnsured=async(...args)=>{calls++;await create(...args);const e=Error('connection lost after server accepted');e.transport=true;throw e;};
 await f.startFleet(cfg);await f.advanceFleet();
 let state=await f.getRawFleet();assert.equal(state.maintenanceHalt,true);assert.equal(api.tasks.length,1);state.serviceRetryAt=0;
 await advanceUntil(f,s=>s.phase==='soak');assert.equal(calls,1);assert.equal((await f.getRawFleet()).batch.taskIds[0],api.tasks[0].id);await f.stopFleet();
});
await test('manual stop during a recovery wait never reconnects the missing member',async()=>{
 const {f,api,cfg}=setup([rally]);await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');
 (await f.getRawFleet()).sessionCheckedAt=0;api.sessions.clear();await f.advanceFleet();assert.ok((await f.getRawFleet()).sessionRecovery);
 await f.stopFleet();await f.advanceFleet();assert.deepEqual(api.activated,[1]);assert.equal((await f.getRawFleet()).state,'stopped');
});

await test('missing history config uses the persisted activity, never another unfinished rally for followers',async()=>{
 let complete=false;const {f,api,cfg,logs}=setup(()=>[{...rally,stamped:complete?5:0},{...rally,id:'lego',stop_count:213}]);
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:[1,2],batchSize:2,tether:true});await advanceUntil(f,s=>s.phase==='soak');
 delete api.tasks[0].config;api.tasks[0].status='completed';complete=true;
 api.tasks.push({id:api.next++,credential_id:2,type:'stamp_rally',status:'completed',started_at:new Date().toISOString()});
 await advanceUntil(f,()=>api.tasks.some(t=>t.config?.rally_id==='lego'));
 assert.equal(logs.filter(m=>m.includes('集章异常')).length,0);assert.deepEqual(api.activated,[1,2]);await f.stopFleet();
});
await test('server history ID changes cannot replace the ID submitted by the current task',async()=>{
 let complete=false;const {f,api,cfg,logs}=setup(()=>[{...rally,stamped:complete?5:0}]);
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');api.tasks[0].config.rally_id='internal-id';
 await f.advanceFleet();assert.equal(api.tasks[0].status,'running');assert.ok(!logs.some(m=>m.includes('未找到活动')));
 complete=true;await advanceUntil(f,s=>s.state==='done');assert.equal(api.tasks.length,1);
});
await test('Nagasaki temporarily missing can return after other work with the original Timer and no permanent failure',async()=>{
 let gone=false,secondDone=false,firstDone=false;
 const {f,api,cfg,logs}=setup(()=>[...(!gone?[{...rally,stamped:firstDone?5:0}]:[]),{...rally,id:'lego',stop_count:213,stamped:secondDone?213:0}]);
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 // One member is enough to exercise the group selector without inventing server followers.
 await f.startFleet({...cfg,tether:true});await advanceUntil(f,s=>s.phase==='soak');const until=(await f.getRawFleet()).soakUntil;
 gone=true;await advanceUntil(f,()=>api.tasks.some(t=>t.config?.rally_id==='lego'));
 const clock=Date.now;Date.now=()=>clock()+31000;
 try{
 gone=false;secondDone=true;api.tasks.at(-1).status='completed';
 await advanceUntil(f,()=>api.tasks.length===3);assert.equal(api.tasks.at(-1).config.rally_id,rally.id);assert.equal((await f.getRawFleet()).soakUntil,until);
 firstDone=true;api.tasks.at(-1).status='completed';const done=await advanceUntil(f,s=>s.state==='done');
 assert.equal(done.stats.failed,0);assert.equal(done.stats.skippedBatches,0);assert.deepEqual(api.activated,[1]);assert.ok(logs.some(m=>m.includes('集章复查恢复')));
 }finally{Date.now=clock;}
});
await test('one activity failure affecting 19 followers becomes one grouped error and preserves other tasks',async()=>{
 const {f,api,cfg,logs}=setup([rally,{...rally,id:'lego',stop_count:213}]);
 api.listCredentials=async()=>Array.from({length:20},(_,i)=>({id:i+1,label:`account${i+1}`}));
 api.tether=async(leader,id)=>{api.sessions.get(id).tethered_to=leader;};
 await f.startFleet({...cfg,poolIds:Array.from({length:20},(_,i)=>i+1),batchSize:20,tether:true,taskTypes:['stamp_rally','raider']});await advanceUntil(f,s=>s.phase==='soak');
 for(let cid=2;cid<=20;cid++)api.tasks.push({id:100+cid,credential_id:cid,type:'stamp_rally',status:'failed',started_at:new Date().toISOString(),progress:{message:'not registered: 0 open stops'}});
 delete api.tasks[0].config;
 await advanceUntil(f,()=>api.tasks.some(t=>t.config?.rally_id==='lego'));
 assert.equal(logs.filter(m=>m.startsWith('集章异常')).length,1);
 assert.match(logs.find(m=>m.startsWith('集章异常')),/admin_suita/);
 assert.equal(api.tasks.find(t=>t.type==='raider').status,'running');await f.stopFleet();
});
await test('terminal progress that arrives on the next read does not trigger an activity failure',async()=>{
 let terminalRead=0,ended=false;const {f,api,cfg,logs}=setup(()=>[{...rally,stamped:ended&&++terminalRead>=2?5:0}]);
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');ended=true;api.tasks[0].status='completed';
 const done=await advanceUntil(f,s=>s.state==='done');assert.equal(done.stats.failed,0);assert.equal(api.tasks.length,1);assert.ok(!logs.some(m=>m.includes('集章异常')));
});
await test('STOP 404 is reconciled by fresh absence before a refill, never logged as a failed status read',async()=>{
 let complete=false;const {f,api,cfg,logs}=setup(()=>[{...rally,stamped:complete?5:0},{...rally,id:'next',stop_count:8}]);
 await f.startFleet(cfg);await advanceUntil(f,s=>s.phase==='soak');complete=true;
 api.stopTask=async id=>{api.tasks=api.tasks.filter(t=>String(t.id)!==String(id));throw Error('Task not found or already completed');};
 await f.advanceFleet();assert.equal(api.next,2);
 await f.advanceFleet();assert.equal(api.next,3);assert.ok(!logs.some(m=>m.includes('任务状态读取失败')));
 api.stopTask=async id=>{const t=api.tasks.find(t=>String(t.id)===String(id));if(t)t.status='stopped';};await f.stopFleet();
});
