import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRefill,normalizeRefill,tickRefill,validateRefill,observeRefillJob} from '../extension/lib/fleet_refill.js';

function harness({players={},initialize,settings={},ids=[1,2],start=1000}={}) {
 let time=start,paused=false;const calls=[],sessions=new Map(),tasks=[];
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

await test('independent Max replaces a particle-limited account after two reads, leaving the other sessions alone',async()=>{
 const h=harness({ids:[1,2],settings:{independent:true,concurrency:1}});
 h.fleet.cfg.taskTypes=['max_battler'];
 h.sessions.set(99,{credential_id:99});
 for(let i=0;i<9;i++)await h.advance();
 const t=h.tasks[0];
 t.progress.message='Insufficient Max Particles (daily loot cap reached) — paused until reset';
 t.progress.details.battles_won=6;
 await h.advance();
 assert.ok(!h.calls.some(c=>c[0]==='logout'));
 t.progress.message='Insufficient Max Particles — paused';
 await h.advance();
 assert.deepEqual(h.calls.filter(c=>c[0]==='logout'),[['logout',1]]);
 assert.ok(!h.calls.some(c=>c[0]==='login'&&c[1]===2));
 await h.advance();
 assert.ok(h.calls.some(c=>c[0]==='login'&&c[1]===2));
 assert.ok(h.sessions.has(99));
 assert.equal(h.fleet.refill.results[1].countProgress.won,6);
});

await test('Nursery uses its own preset and task ID while the primary controls rotation', async () => {
  const { LpmApi, NURSERY_DEFAULT_CONFIG } = await import('../extension/lib/api.js');
  const { parseBundleEntries } = await import('../extension/lib/presets.js');
  const [preset] = parseBundleEntries({nursery: NURSERY_DEFAULT_CONFIG});
  const api = new LpmApi();
  const requests = [];
  api.request = async (path, options) => { requests.push({path, ...options}); return {id: 81}; };
  await api.createTask(1, preset.taskType, preset.config);
  assert.deepEqual(requests.map(r => [r.path, r.method, r.credentialId]), [
    ['/api/automation/config/nursery', 'PUT', 1], ['/api/automation/tasks', 'POST', 1],
  ]);
  assert.deepEqual(requests[0].body, {config: NURSERY_DEFAULT_CONFIG, enabled:true, auto_start:false});
  assert.deepEqual(requests[1].body.config, NURSERY_DEFAULT_CONFIG);

  for (const primary of ['raider', 'max_battler', 'researcher']) {
    const h = harness({ids:[1], settings:{independent:true}});
    Object.assign(h.fleet.cfg, {taskTypes:['nursery', 'item_cleanup', 'buddy_manager', primary], configSource:'preset', onboardEnabled:false});
    h.fleet.cfg.refill.primaryType = primary;
    validateRefill(h.fleet.cfg);
    h.io.config = async (_, type) => type === 'nursery' ? preset.config : {max_raids:2};
    h.io.create = async (cid, type, config) => {
      const task = {id:type, credential_id:cid, type, config, status:'running', progress:{}};
      h.tasks.push(task);
      if (type === 'nursery') throw Object.assign(Error('lost reply'), {status:0});
      return task;
    };
    for (let i=0; i<12; i++) await h.advance();
    assert.deepEqual(h.tasks.map(t => t.type), ['nursery', 'item_cleanup', 'buddy_manager', primary]);
    assert.deepEqual(h.tasks.map(t => t.config), [preset.config, {max_raids:2}, {max_raids:2}, {max_raids:2}]);
    assert.equal(h.fleet.refill.active[1].taskId, primary);
    assert.deepEqual(h.fleet.batch.taskOwners, {nursery:1,item_cleanup:1,buddy_manager:1,[primary]:1});
    if (primary === 'researcher') {
      h.tasks.at(-1).status = 'completed';
      for (let i=0; i<5; i++) await h.advance();
      assert.equal(h.tasks[0].status, 'stopped');
      assert.equal(h.fleet.refill.results[1].outcome, 'done');
    }
  }
});

await test('refill run budget freezes at minute 24 and resumes at minute 30', async () => {
  const {refillSummary} = await import('../extension/lib/fleet_refill.js');
  for (const independent of [false, true]) {
    const start = new Date(2026,10,11,21,23,40).getTime();
    const h = harness({start,ids:[1],settings:{independent}});
    Object.assign(h.fleet.cfg,{windowEnabled:true,windowMode:'only',windows:[{start:0,end:24},{start:30,end:54}]});
    for(let n=0;n<8;n++) await h.advance();
    const remaining = () => {
      const row = refillSummary(h.fleet.refill).rows[0];
      assert.equal(row.stage,'running');
      return row.deadline - row.clockUpdatedAt;
    };
    await h.advance(12000);
    const frozen = remaining();
    assert.ok(frozen>0);
    await h.advance(359000);
    assert.equal(remaining(), frozen);
    await h.advance(11000);
    assert.equal(remaining(), frozen-10000);
  }
});

await test('Friendship Winner stays on; only the selected friend changing to true rotates the Loser after confirmed cleanup',async()=>{
  const {sparringConfig,sparringResults}=await import('../extension/lib/sparring.js');
  const h=harness({ids:[1,2],players:{1:{name:'Small1'},2:{name:'Small2'}}});
  const cfg=sparringConfig(9,[1,2]);Object.assign(h.fleet.cfg,cfg);h.fleet.cfg.refill=normalizeRefill(cfg.refill);
  h.sessions.set(9,{credential_id:9,status:'online'});
  h.tasks.push({id:'W',credential_id:9,type:'sparring',status:'running',config:{role:'winner',mode:'friendship',league:'master'}});
  let done=false;const reads=[];
  h.io.getFriends=async cid=>{reads.push(cid);return {friends:[{codename:'Small1',player_id:'p1',interacted_today:done},{codename:'Small2',player_id:'p2',interacted_today:true}]};};
  h.io.config=async()=>cfg.bundleConfigs.sparring;
  h.io.create=async(cid,type,config)=>{const t={id:'L'+cid,credential_id:cid,type,status:'running',config,progress:{message:'already interacted today; waiting'}};h.calls.push(['task',cid]);h.tasks.push(t);return t;};
  h.io.stopTask=async id=>{assert.equal(id,'L1');h.tasks[1].status='stopping';};
  for(let i=0;i<10;i++)await h.advance(1000);
  assert.equal(h.fleet.refill.active[1].stage,'running');assert.ok(!h.calls.some(c=>c[0]==='logout'));
  done=true;for(let i=0;i<9;i++)await h.advance(1000);
  assert.equal(h.tasks[1].status,'stopping');assert.ok(!h.calls.some(c=>c[0]==='logout'||c[1]===2));
  h.tasks.splice(1);for(let i=0;i<30;i++)await h.advance(5000);
  assert.equal(h.fleet.refill.results[1].outcome,'done');assert.equal(h.fleet.refill.results[2].outcome,'already');
  assert.deepEqual(sparringResults(h.fleet.refill.results),{newly:1,already:1,skipped:0,reviewIds:[]});
  assert.deepEqual(h.calls.filter(c=>c[0]==='task'),[['task',1]]);assert.ok(h.sessions.has(9));assert.ok(reads.every(id=>id===9));
});
await test('ambiguous or missing Winner holds the queue and timeout cannot count as interaction',async()=>{
  const {winnerProblem,pollSparring}=await import('../extension/lib/sparring.js');
  const sessions=[{credential_id:9,status:'online'}],w={credential_id:9,status:'running',type:'sparring',config:{role:'winner',mode:'friendship',league:'master'}};
  assert.ok(winnerProblem(9,sessions,[w,{...w,credential_id:10}]));
  assert.ok(winnerProblem(9,[],[w]));assert.ok(winnerProblem(9,sessions,[w,{...w,config:{role:'loser'},credential_id:2}],1));
  const job={cid:1,friendId:'me',deadline:3000};
  const result=await pollSparring(job,9,{getFriends:async()=>({friends:[{player_id:'other',codename:'Other',interacted_today:true}]}),auth:()=>{}},[],3001,'');
  assert.equal(result.outcome,'timeout');
});

await test('uncertain reads, protected accounts and a replacement Winner cannot authorize logout',async()=>{
  const {releaseSparringWinner}=await import('../extension/lib/sparring.js');
  const fleet={cfg:{refill:{sparringWinner:9},winnerTaskId:'W',winnerSessionKey:'first'},refill:{attempts:{},results:{}}};
  const calls=[];
  const io={save:async()=>{},auth:()=>{},stopTask:async id=>calls.push(['stop',id]),deactivate:async cid=>calls.push(['logout',cid])};
  const sessions=[{credential_id:9,status:'online',session_id:'first'}];
  const task={credential_id:9,id:'W',type:'sparring',status:'running',config:{mode:'friendship',role:'winner'}};
  const tick=(rows,tasks,protectedIds=new Set(),error='')=>releaseSparringWinner(fleet,io,rows,tasks,protectedIds,error);
  assert.ok((await tick(undefined,undefined,new Set(),'offline')).wait);
  await tick(sessions,[task],new Set([9]));
  await tick(sessions,[]);
  await tick([{...sessions[0],session_id:'new'}],[task]);
  assert.deepEqual(calls,[]);
  await tick(sessions,[task]);
  await tick(sessions,[{...task,id:'replacement'}]);
  await tick(sessions,[]);
  assert.deepEqual(calls,[['stop','W']]);
  assert.equal((await tick([],[])).done,true);
});
