import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRefill,normalizeRefill,tickRefill,validateRefill,observeRefillJob} from '../extension/lib/fleet_refill.js';

function harness({players={},initialize,settings={},ids=[1,2]}={}) {
 let time=1000,paused=false;const calls=[],sessions=new Map(),tasks=[];
 const cfg={poolIds:ids,taskTypes:['raider'],activateConcurrency:20,reserve:0,cleanupAttempts:3,
  onboardEnabled:true,onboardTeam:1,onboardNickname:'{rand}',battleFinish:{},
  refill:normalizeRefill({enabled:true,concurrency:2,completion:'task',maxMs:60000,onboardMs:30000,pollMs:5000,confirmMs:1000,retryStartup:0,...settings})};
 const fleet={id:'test-refill',cfg,refill:createRefill(cfg,time),batch:{},stats:{accountsRun:0,failed:0,tasksStarted:0}};
 const io={now:()=>time,save:async()=>{JSON.stringify(fleet);},assertActive:async()=>{},admissionsPaused:()=>paused,
  allowed:()=>true,protectedIds:async()=>new Set(),config:async()=>({max_raids:0}),auth:()=>{},uncertain:e=>e.status===0,
  name:cid=>String(cid),reference:cid=>({username:'test'+cid}),log:async()=>{},
  read:async()=>({sessions:{max_sessions:20,sessions:[...sessions.values()]},tasks:structuredClone(tasks)}),
  activate:async cid=>{calls.push(['login',cid]);sessions.set(cid,{credential_id:cid});},
  getPlayer:async cid=>structuredClone(players[cid]??{name:'Ready'+cid,team:2}),
  onboard:async(cid,team,name)=>{calls.push(['initialize',cid]);if(initialize)return initialize(cid,team,name,players);players[cid]={name,team};return {success:true,codename_set:true};},
  create:async(cid,type,config)=>{calls.push(['task',cid,time]);const t={id:'task'+cid,credential_id:cid,type,status:'running',config,progress:{message:'Scanning for raids',details:{battles_won:0,battles_lost:0}}};tasks.push(t);return t;},
  stopTask:async id=>{const t=tasks.find(t=>t.id===id);if(t)t.status='stopped';},untether:async()=>{},
  deactivate:async cid=>{calls.push(['logout',cid]);sessions.delete(cid);}};
 return {fleet,io,calls,tasks,sessions,players,advance:async(ms=1000)=>{time+=ms;return tickRefill(fleet,io);},pause:()=>{paused=true;},resume:()=>{paused=false;}};
}
await test('refill allows onboarding; fresh and initialized slots progress independently',async()=>{
 const h=harness({players:{1:{name:'',team:0}}});validateRefill(h.fleet.cfg);
 for(let i=0;i<9;i++)await h.advance();
 assert.deepEqual(h.calls.filter(x=>x[0]==='initialize').map(x=>x[1]),[1]);
 assert.equal(h.calls.filter(x=>x[0]==='task').length,2);
 assert.ok(h.calls.findIndex(x=>x[0]==='initialize'&&x[1]===1)<h.calls.findIndex(x=>x[0]==='task'&&x[1]===1));
 for(const j of Object.values(h.fleet.refill.active)){assert.equal(j.stage,'running');assert.equal(j.deadline-j.startedAt,60000);assert.ok(j.startedAt>j.admittedAt);}
 assert.throws(()=>validateRefill({...h.fleet.cfg,coordEnabled:true}),/坐标/);
});
await test('lost initialization response is reconciled without repeating the POST',async()=>{
 const h=harness({players:{1:{name:'',team:0}},initialize:(cid,team,name,p)=>{p[cid]={name,team};throw Object.assign(Error('lost response'),{status:0});}});
 for(let i=0;i<12;i++)await h.advance();
 assert.equal(h.calls.filter(x=>x[0]==='initialize').length,1);
 assert.equal(h.calls.filter(x=>x[0]==='task').length,2);
});
await test('unconfirmed initialization reaches its own limit, logs out and leaves other slots running',async()=>{
 const h=harness({ids:[1,2,3],players:{1:{name:'',team:0}},initialize:()=>({success:true})});
 for(let i=0;i<45;i++)await h.advance();
 assert.equal(h.fleet.refill.results[1].outcome,'startup_failed');
 assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);
 assert.ok(!h.calls.some(x=>x[0]==='task'&&x[1]===1));
 assert.equal(h.calls.filter(x=>x[0]==='initialize').length,1);
 assert.ok(h.calls.findIndex(x=>x[0]==='logout'&&x[1]===1)<h.calls.findIndex(x=>x[0]==='login'&&x[1]===3));
 assert.equal(h.fleet.refill.active[2].stage,'running');
});
await test('pause blocks new login while existing initialization and battle continue',async()=>{
 const h=harness({ids:[1,2],players:{1:{name:'',team:0}},settings:{concurrency:1}});
 await h.advance();h.pause();for(let i=0;i<9;i++)await h.advance();
 assert.equal(h.fleet.refill.active[1].stage,'running');
 assert.deepEqual(h.calls.filter(x=>x[0]==='login').map(x=>x[1]),[1]);
 h.tasks[0].status='completed';for(let i=0;i<6;i++)await h.advance();
 assert.equal(h.fleet.refill.results[1].outcome,'done');
 assert.deepEqual(h.calls.filter(x=>x[0]==='login').map(x=>x[1]),[1]);
 h.resume();await h.advance();assert.deepEqual(h.calls.filter(x=>x[0]==='login').map(x=>x[1]),[1,2]);
});
await test('unlimited raids do not finish after a loss or generic pause, but no tickets confirms completion',()=>{
 const h=harness();const j={cid:1,stage:'running',taskId:'t',startedAt:1000,progressAt:1000,deadline:61000,monitor:{type:'raider',targets:[{cid:1}],ownedTaskIds:{1:'t'},bindings:{},baselineIds:[],startedAt:1000}};
 const t={id:'t',credential_id:1,type:'raider',status:'running',config:{max_raids:0},progress:{message:'Raid complete — scanning for next...',details:{battles_won:0,battles_lost:1}}};
 for(const message of ['Raid complete — scanning for next...','Paused','Paused by user']){t.progress.message=message;observeRefillJob(j,[t],h.fleet.cfg,2000);observeRefillJob(j,[t],h.fleet.cfg,4000);assert.equal(j.outcome,undefined);}
 t.progress.message='No raid pass available — paused';observeRefillJob(j,[t],h.fleet.cfg,5000);observeRefillJob(j,[t],h.fleet.cfg,7000);assert.equal(j.outcome,'done');
});
