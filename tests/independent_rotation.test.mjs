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

await test('independent slots preserve other sessions, position once, and wait for capture',async()=>{
 const h=harness({ids:[1,2],settings:{independent:true,concurrency:1,targetBattles:1,startPoint:'51,-1'}});
 h.fleet.cfg.onboardEnabled=false;h.fleet.cfg.configSource='preset';
 h.sessions.set(99,{credential_id:99});
 h.io.teleport=async(cid,lat,lon)=>h.calls.push(['teleport',cid,lat,lon]);
 for(let i=0;i<9;i++)await h.advance();
 assert.equal(h.calls.filter(c=>c[0]==='teleport').length,1);
 const t=h.tasks[0];t.progress.details.battles_won=1;t.progress.message='Catching raid boss...';
 for(let i=0;i<5;i++)await h.advance(60000);
 assert.ok(!h.calls.some(c=>c[0]==='logout'));
 t.progress.message='Listen mode';
 for(let i=0;i<9;i++)await h.advance();
 assert.ok(h.calls.some(c=>c[0]==='logout'&&c[1]===1));
 assert.ok(h.calls.some(c=>c[0]==='login'&&c[1]===2));
 assert.ok(h.sessions.has(99));
 assert.ok(!h.calls.some(c=>c[1]===99));
});
await test('independent mode skips already-online pool accounts',async()=>{
 const h=harness({ids:[1,2],settings:{independent:true,concurrency:1}});h.sessions.set(1,{credential_id:1});
 for(let i=0;i<9;i++)await h.advance();
 assert.equal(h.fleet.refill.results[1].outcome,'skipped');assert.ok(h.sessions.has(1));
 assert.ok(!h.calls.some(c=>c[1]===1));
});
await test('independent Max rotates on explicit particle pause, not generic pause',async()=>{
 const h=harness({ids:[1],settings:{independent:true}});h.fleet.cfg.taskTypes=['max_battler'];
 for(let i=0;i<9;i++)await h.advance();
 h.tasks[0].status='paused';h.tasks[0].progress.message='Paused';
 for(let i=0;i<5;i++)await h.advance(60000);
 assert.ok(!h.calls.some(c=>c[0]==='logout'));
 h.tasks[0].progress.message='Insufficient Max Particles — paused';
 for(let i=0;i<9;i++)await h.advance();
 assert.ok(h.calls.some(c=>c[0]==='logout'));
});
