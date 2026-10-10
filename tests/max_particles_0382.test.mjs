import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBattleTask} from '../extension/lib/battle_finish.js';
import {createRefill,normalizeRefill,tickRefill,observeRefillJob} from '../extension/lib/fleet_refill.js';
const message='Insufficient Max Particles (no packs available) — paused'; // Full user screenshot, 2026-10-09.
const task=(m=message,status='paused')=>({id:'t1',credential_id:1,type:'max_battler',status,progress:{message:m,details:{battles_won:0,battles_lost:0}}});
const config=()=>({poolIds:[1,2],taskTypes:['max_battler'],activateConcurrency:20,reserve:0,cleanupAttempts:2,battleFinish:{},refill:normalizeRefill({enabled:true,concurrency:1,completion:'task',maxMs:600000,idleMs:180000,protectMs:60000,protectAction:'force',confirmMs:1000,pollMs:15000,retries:0})});
const job=()=>({cid:1,taskId:'t1',stage:'running',online:true,loginSent:true,startedAt:1000,deadline:601000,progressAt:1000,nextAt:1000,monitor:{type:'max_battler',targets:[{cid:1}],ownedTaskIds:{1:'t1'},bindings:{},baselineIds:[],startedAt:1000}});
test('particle pause recognizes reason variants and dash/case/spacing while retaining old daily-cap behavior',()=>{
 for(const m of [message,'Insufficient Max Particles (daily loot cap reached) - Paused','Insufficient Max Particles (no nearby sources) – Paused','INSUFFICIENT  MAX PARTICLES — PAUSED.','Insufficient Max Particles'])assert.equal(classifyBattleTask(task(m),'max_battler').state,'done',m);
 assert.equal(classifyBattleTask(task(message,'running'),'max_battler').state,'done');
});
test('no broad pause matching: scanning, battle, catch, generic pause and collecting remain active',()=>{
 for(const m of ['Paused','Paused by user','No battles found — Paused','Battle in progress...','Catching Max boss...','Insufficient Max Particles (no particles available) — collecting','Insufficient Max Particles (battle in progress) - waiting'])assert.equal(classifyBattleTask(task(m),'max_battler').state,'active',m);
 assert.equal(classifyBattleTask(task('Insufficient Max Particles','running'),'max_battler').state,'active');
 assert.equal(classifyBattleTask(task(message),'raider').state,'active');
 assert.equal(classifyBattleTask(task(message,'failed'),'max_battler').state,'error');
});
test('two fresh reads are required; changed battle/catch messages and outages break confirmation',()=>{
 const cfg=config();for(const next of ['Battle in progress...','Catching Max boss...']){const j=job();observeRefillJob(j,[task()],cfg,2000);observeRefillJob(j,[task(next,'running')],cfg,4000);assert.equal(j.stage,'running');assert.equal(j.outcome,undefined);}
 const j=job();observeRefillJob(j,[task()],cfg,2000);observeRefillJob(j,[],cfg,4000,'HTTP 502');assert.equal(j.outcome,undefined);observeRefillJob(j,[task()],cfg,5000);assert.equal(j.outcome,undefined);observeRefillJob(j,[task()],cfg,6000);assert.equal(j.stage,'stopping');assert.equal(j.outcome,'done');assert.equal(j.displayCounts.won,0);
});
function harness({blocked=false,secondBattle=false}={}){
 let now=2000;const calls=[],logs=[],cfg=config(),tasks=[task()],sessions=new Set([1]);if(secondBattle){cfg.poolIds=[1,2,3];cfg.refill.concurrency=2;tasks.push({...task('Battle in progress...','running'),id:'t2',credential_id:2});sessions.add(2);}
 const fleet={id:'test',cfg,refill:createRefill(cfg,1000),batch:{},stats:{accountsRun:0,failed:0,tasksStarted:0}};fleet.refill.pending=[secondBattle?3:2];fleet.refill.active[1]=job();if(secondBattle){const j=job();j.cid=2;j.taskId='t2';j.monitor.targets=[{cid:2}];j.monitor.ownedTaskIds={2:'t2'};fleet.refill.active[2]=j;}
 const io={now:()=>now,save:async()=>{},assertActive:async()=>{},allowed:()=>true,protectedIds:async()=>new Set(),auth:()=>{},uncertain:()=>false,name:cid=>'Account'+cid,log:async(level,text)=>logs.push(text),config:async()=>({}),
 read:async()=>({sessions:{max_sessions:20,sessions:[...sessions].map(credential_id=>({credential_id}))},tasks:structuredClone(tasks)}),activate:async cid=>{calls.push(['login',cid]);sessions.add(cid);},stopTask:async id=>{calls.push(['stop',id]);if(blocked)throw Error('stop rejected');tasks.find(t=>t.id===id).status='stopped';},deactivate:async cid=>{calls.push(['logout',cid]);if(blocked)throw Error('task still active');sessions.delete(cid);},untether:async()=>{}};
 return {fleet,calls,logs,tick:async()=>{const r=await tickRefill(fleet,io);now+=1000;return r;},unblock:()=>{blocked=false;}};
}
test('particle pause frees one slot only after fresh offline confirmation; other battle is untouched',async()=>{
 const h=harness({secondBattle:true});await h.tick();assert.deepEqual(h.calls,[]);await h.tick();assert.deepEqual(h.calls,[['stop','t1'],['logout',1]]);assert.equal(h.fleet.refill.active[2].stage,'running');assert.equal(h.fleet.refill.results[1],undefined);await h.tick();assert.ok(h.calls.some(x=>x[0]==='login'&&x[1]===3));assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);assert.equal(h.fleet.refill.results[1].countProgress.won,0);assert.equal(h.logs.filter(x=>x.includes('开始收队')).length,1);
});
test('failed stop and logout hold slot and retry; never admit replacement on a rejected cleanup',async()=>{
 const h=harness({blocked:true});for(let i=0;i<6;i++)await h.tick();assert.ok(h.calls.filter(x=>x[0]==='stop').length>=2);assert.ok(!h.calls.some(x=>x[0]==='login'));assert.equal(h.fleet.refill.active[1].stage,'stopping');h.unblock();for(let i=0;i<35&&!h.calls.some(x=>x[0]==='login');i++)await h.tick();assert.ok(h.calls.some(x=>x[0]==='login'&&x[1]===2));assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);
});
