import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBattleTask} from '../extension/lib/battle_finish.js';
import {captureRunInsights} from '../extension/lib/run_insights.js';
import {createRefill,normalizeRefill,tickRefill,observeRefillJob} from '../extension/lib/fleet_refill.js';
const message='Insufficient Max Particles (no packs available) — paused'; // Full user screenshot, 2026-10-09.
const resetMessage='Insufficient Max Particles (daily loot cap reached) — paused until reset';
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
test('a daily cap pause until reset ends Max even if LPM still reports running',()=>{
 for(const status of ['running','paused']) {
  for(const m of [resetMessage,resetMessage.replace('— paused until reset','– Paused  until\nreset.'),resetMessage.replace(' — ','-')]){
   const row=classifyBattleTask(task(m,status),'max_battler');
   assert.equal(row.state,'done',m);
   assert.equal(row.reason,m);
  }
  for(const m of ['Paused until reset','Insufficient Max Particles (daily loot cap reached) — collecting',
   resetMessage+' pending capture',resetMessage.replace('until reset','by user')]){
   assert.equal(classifyBattleTask(task(m,status),'max_battler').state,'active',m);
  }
 }
 assert.equal(classifyBattleTask(task(resetMessage),'raider').state,'active');
 assert.equal(classifyBattleTask(task(resetMessage,'failed'),'max_battler').state,'error');
});
test('a reset pause must be reconfirmed after a read failure or a return to battle',()=>{
 const cfg=config(),j=job();
 for(const now of [2000,5000]){
  observeRefillJob(j,[task(resetMessage,'running')],cfg,now);
  assert.equal(j.stage,'running');
  if(now===2000)observeRefillJob(j,[],cfg,now+1000,'read failed');
  else observeRefillJob(j,[task('Battle in progress...','running')],cfg,now+1000);
 }
 observeRefillJob(j,[task(resetMessage)],cfg,7000);
 assert.equal(j.stage,'running');
 observeRefillJob(j,[task(resetMessage)],cfg,8000);
 assert.equal(j.stage,'stopping');
 assert.equal(j.outcome,'done');
});
test('particle decisions tolerate rewording but reject conflicting progress and generic pauses',()=>{
 const classify=(m,status='running')=>classifyBattleTask(task(m,status),'max_battler');
 for(const m of [
  '[MAX] Paused until daily reset: not enough Max Particles (0/800).',
  'Insufficient Max Particles (daily loot cap reached)',
  'Daily loot cap reached — paused until reset',
  'Out of Max Particles. Waiting for the next reset.',
  'Daily Max Particle limit reached: paused.',
  'Max Particles depleted (0/800), paused until 00:00',
 ]) assert.equal(classify(m).state,'done',m);
 assert.equal(classify('Not enough particles','paused').state,'done');
 for(const m of [
  'Paused until reset','Daily loot cap reached','Insufficient Max Particles',
  'Insufficient Max Particles — not paused','Insufficient Max Particles — daily loot cap not reached',
  'No more max particles — paused by user','User paused: Insufficient Max Particles',
  resetMessage+'; rejoining battle',resetMessage+'; battle in progress',resetMessage+'; catching Max boss',
  resetMessage+'; collecting particles',resetMessage+'; scanning',resetMessage+'; using a particle pack',
  resetMessage+'; resumed',resetMessage+'; retrying',
 ]) assert.equal(classify(m).state,'active',m);
});
test('changed battle counts reset the confirmation clock, wording changes do not',()=>{
 const j=job(),cfg=config();
 const read=(at,won,m)=>{
  const t=task(m,'running');t.progress.details.battles_won=won;
  observeRefillJob(j,[t],cfg,at);
 };
 read(1000,5,resetMessage);
 read(2000,6,resetMessage);
 assert.equal(j.stage,'running');
 read(2999,6,resetMessage);
 assert.equal(j.stage,'running');
 read(3000,6,'Not enough Max Particles, paused until reset');
 assert.equal(j.stage,'stopping');
 assert.equal(j.displayCounts.won,6);
});
test('two fresh reads are required; changed battle/catch messages and outages break confirmation',()=>{
 const cfg=config();for(const next of ['Battle in progress...','Catching Max boss...']){const j=job();observeRefillJob(j,[task()],cfg,2000);observeRefillJob(j,[task(next,'running')],cfg,4000);assert.equal(j.stage,'running');assert.equal(j.outcome,undefined);}
 const j=job();observeRefillJob(j,[task()],cfg,2000);observeRefillJob(j,[],cfg,4000,'HTTP 502');assert.equal(j.outcome,undefined);observeRefillJob(j,[task()],cfg,5000);assert.equal(j.outcome,undefined);observeRefillJob(j,[task()],cfg,6000);assert.equal(j.stage,'stopping');assert.equal(j.outcome,'done');assert.equal(j.displayCounts.won,0);
});
function harness({blocked=false,secondBattle=false,firstTask=task()}={}){
 let now=2000;const calls=[],logs=[],cfg=config(),tasks=[task()],sessions=new Set([1]);if(secondBattle){cfg.poolIds=[1,2,3];cfg.refill.concurrency=2;tasks.push({...task('Battle in progress...','running'),id:'t2',credential_id:2});sessions.add(2);}
 tasks[0]=firstTask;
 const fleet={id:'test',cfg,refill:createRefill(cfg,1000),batch:{},stats:{accountsRun:0,failed:0,tasksStarted:0}};fleet.refill.pending=[secondBattle?3:2];fleet.refill.active[1]=job();if(secondBattle){const j=job();j.cid=2;j.taskId='t2';j.monitor.targets=[{cid:2}];j.monitor.ownedTaskIds={2:'t2'};fleet.refill.active[2]=j;}
 const io={now:()=>now,save:async()=>{},assertActive:async()=>{},allowed:()=>true,protectedIds:async()=>new Set(),auth:()=>{},uncertain:()=>false,name:cid=>'Account'+cid,log:async(level,text)=>logs.push(text),config:async()=>({}),
 read:async()=>({sessions:{max_sessions:20,sessions:[...sessions].map(credential_id=>({credential_id}))},tasks:structuredClone(tasks)}),activate:async cid=>{calls.push(['login',cid]);sessions.add(cid);},stopTask:async id=>{calls.push(['stop',id]);if(blocked)throw Error('stop rejected');tasks.find(t=>t.id===id).status='stopped';},deactivate:async cid=>{calls.push(['logout',cid]);if(blocked)throw Error('task still active');sessions.delete(cid);},untether:async()=>{}};
 return {fleet,calls,logs,tick:async()=>{const r=await tickRefill(fleet,io);now+=1000;return r;},unblock:()=>{blocked=false;}};
}
test('particle pause frees one slot only after fresh offline confirmation; other battle is untouched',async()=>{
 const h=harness({secondBattle:true});await h.tick();assert.deepEqual(h.calls,[]);await h.tick();assert.deepEqual(h.calls,[['stop','t1'],['logout',1]]);assert.equal(h.fleet.refill.active[2].stage,'running');assert.equal(h.fleet.refill.results[1],undefined);await h.tick();assert.ok(h.calls.some(x=>x[0]==='login'&&x[1]===3));assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);assert.equal(h.fleet.refill.results[1].countProgress.won,0);assert.equal(h.logs.filter(x=>x.includes('开始收队')).length,1);
});
test('reset pause preserves the six wins and replaces only the capped account after verified logout',async()=>{
 const firstTask=task(resetMessage,'running');
 firstTask.progress.details.battles_won=6;
 const h=harness({firstTask,secondBattle:true});
 await h.tick();
 assert.deepEqual(h.calls,[]);
 await h.tick();
 assert.deepEqual(h.calls,[['stop','t1'],['logout',1]]);
 await h.tick();
 assert.deepEqual(h.calls.at(-1),['login',3]);
 assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);
 assert.equal(h.fleet.refill.results[1].countProgress.won,6);
 assert.equal(h.fleet.refill.results[1].outcome,'done');
 assert.equal(h.fleet.refill.active[2].stage,'running');
});
test('a 40-slot run replaces the 38 capped accounts without touching the battle and capture',async()=>{
 const cfg=config(),calls=[],ids=Array.from({length:40},(_,i)=>i+1);
 cfg.poolIds=Array.from({length:560},(_,i)=>i+1);
 cfg.refill.concurrency=40;
 cfg.activateConcurrency=40;
 const sessions=new Set(ids), tasks=ids.map(cid=>({
  ...task(cid===39?'Battle in progress...':cid===40?'Catching Max boss...':resetMessage,'running'),
  id:'t'+cid,credential_id:cid
 }));
 for(const t of tasks)t.progress.details.battles_won=6;
 const fleet={id:'large',cfg,refill:createRefill(cfg,1000),batch:{},stats:{accountsRun:0,failed:0,tasksStarted:0}};
 fleet.refill.pending=cfg.poolIds.slice(40);
 for(const cid of ids) {
  const j=job(); j.cid=cid;j.taskId='t'+cid;
  j.monitor.targets=[{cid}];j.monitor.ownedTaskIds={[cid]:j.taskId};fleet.refill.active[cid]=j;
 }
 let now=2000,reads=0;
 const io={
  now:()=>now,save:async()=>{},assertActive:async()=>{},allowed:()=>true,protectedIds:async()=>new Set(),
  auth:()=>{},uncertain:()=>false,name:String,log:async()=>{},config:async()=>({}),
  read:async()=>{reads++;return {sessions:{max_sessions:40,sessions:[...sessions].map(credential_id=>({credential_id}))},tasks:structuredClone(tasks)};},
  stopTask:async id=>{tasks.find(t=>t.id===id).status='stopped';calls.push(id);},
  untether:async()=>{},deactivate:async id=>sessions.delete(id),
  activate:async id=>{assert.ok(sessions.size<40);sessions.add(id);}
 };
 await tickRefill(fleet,io);
 assert.deepEqual(calls,[]);
 now+=1000; await tickRefill(fleet,io);
 assert.deepEqual([...sessions],[39,40]);
 assert.equal(calls.length,38);
 assert.equal(Object.keys(fleet.refill.results).length,0);
 now+=1000; await tickRefill(fleet,io);
 assert.equal(reads,3);
 assert.deepEqual([...sessions].sort((a,b)=>a-b),ids.map(id=>id+38));
 assert.equal(fleet.refill.pending[0],79);
 assert.equal(fleet.stats.accountsRun,38);
 assert.equal(fleet.stats.failed,0);
 assert.ok(Object.values(fleet.refill.results).every(r=>r.offlineConfirmed&&r.countProgress.won===6));
 captureRunInsights(fleet,now);
 assert.equal(Object.values(fleet.insights.results).filter(r=>r.outcome==='resource').length,38);
});
test('failed stop and logout hold slot and retry; never admit replacement on a rejected cleanup',async()=>{
 const h=harness({blocked:true});for(let i=0;i<6;i++)await h.tick();assert.ok(h.calls.filter(x=>x[0]==='stop').length>=2);assert.ok(!h.calls.some(x=>x[0]==='login'));assert.equal(h.fleet.refill.active[1].stage,'stopping');h.unblock();for(let i=0;i<35&&!h.calls.some(x=>x[0]==='login');i++)await h.tick();assert.ok(h.calls.some(x=>x[0]==='login'&&x[1]===2));assert.equal(h.fleet.refill.results[1].offlineConfirmed,true);
});
