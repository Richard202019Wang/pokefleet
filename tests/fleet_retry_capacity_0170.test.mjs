import test from 'node:test';
import assert from 'node:assert/strict';
import {createFleet} from '../extension/lib/fleet.js';
import {checkpointInfo} from '../extension/lib/fleet_checkpoint.js';

const ids=(first,last)=>Array.from({length:last-first+1},(_,i)=>first+i);
const key='pokefleet_fleet';
async function scenario({outside, existing=[], previous=[], total=40}) {
  const frozen=ids(1,40), pool=[...frozen,...previous,...ids(81,82)];
  const data={}, alarms=new Map(), log=[], writes=[], activations=[], stops=[], dispatches=[];
  globalThis.chrome={storage:{local:{
    get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,structuredClone(data[k])])),
    set:async patch=>{Object.assign(data,structuredClone(patch));if(patch[key])writes.push(structuredClone(patch[key]));},
    remove:async k=>delete data[k]}},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k)},runtime:{sendMessage:async()=>{}}};
  const sessions=new Set(outside), tasks=[];
  const api={
    listCredentials:async()=>pool.map(id=>({id,label:'a'+id})),
    sessionStatus:async()=>({max_sessions:total,sessions:[...sessions].map(id=>({credential_id:id,status:'online'}))}),
    activate:async id=>{assert.ok(!sessions.has(id));assert.ok(sessions.size<total);sessions.add(id);activations.push(id);},
    deactivate:async id=>{stops.push(id);sessions.delete(id);},
    focus:async()=>{},getPlayer:async()=>({name:'player',team:1}),
    listTasks:async()=>structuredClone(tasks),stopTask:async id=>{tasks.find(t=>t.id===id).status='stopped';},
    listConfigs:async()=>[{task_type:'raider'}],createTaskEnsured:async(cid,type)=>{
      const t={id:tasks.length+1,credential_id:cid,type,status:'running',started_at:new Date().toISOString()};
      tasks.push(t);dispatches.push(cid);return t;
    }
  };
  const deps={api,restoreToken:async()=>{},log:async(_,s)=>log.push(s),emit:()=>{},startHeartbeat:()=>null,stopHeartbeat:()=>{},
    classifyFailure:e=>({kind:'unknown',message:e.message}),acquireOperation:async()=>{},releaseOperation:async()=>{},renewOperation:async()=>{}};
  const fleet=createFleet();fleet.initFleet(deps);
  data[key]={id:'legacy-run',stoppedAt:5,state:'stopped',teardownDone:true,phase:'soak',loop:0,batchNo:10,
    cfg:{poolIds:pool,batchSize:40,autoBatchSize:false,activateConcurrency:40,onboardEnabled:false,strictBatch:true,
      tether:false,releaseUnusedOnline:false,taskTypes:['raider'],loops:1,soakMs:60000,batchGapMs:0,earlyExit:false,battleFinish:{mode:'timer'}},
    cursor:40+previous.length,deferred:previous,stats:{batches:9,loopsDone:0,tasksStarted:0,accountsRun:400,failed:0,quarantined:0,skippedBatches:0},
    quarantine:{},batch:{ids:frozen,activated:frozen,selectionAfter:{cursor:40+previous.length,deferred:previous},taskIds:[],taskOwners:{}}};
  await fleet.resumeFleet({mode:'retry',key:checkpointInfo(data[key]).key});
  for(const cid of existing)sessions.add(cid);
  return {fleet,deps,data,sessions,log,writes,activations,stops,dispatches};
}
test('retry batch 10 with two manual sessions, then reload and drain the queued tail first',async()=>{
  const h=await scenario({outside:[9001,9002],previous:[70]});
  await h.fleet.advanceFleet();
  assert.equal(h.data[key].phase,'soak',h.data[key].message);
  assert.deepEqual(h.data[key].batch.ids,ids(1,38));
  assert.deepEqual(h.data[key].deferred,[39,40,70]);
  assert.deepEqual(h.activations,ids(1,38));
  assert.ok(h.log.some(s=>s.includes('2 个顺延下一批')));
  assert.equal(h.data[key].stats.accountsRun,400);
  const saved=h.writes.find(s=>s.phase==='connect'&&s.batch.ids.length===38);
  assert.deepEqual(saved.batch.selectionAfter,{cursor:41,deferred:[39,40,70]});
  // Relaunch after the timer expires; the production teardown and gap release the 38.
  const restored=createFleet();restored.initFleet(h.deps);
  const realNow=Date.now, clock=realNow()+120000;
  Date.now=()=>clock;
  try { for(let i=0;i<3&&h.data[key].batchNo===10;i++)await restored.advanceFleet(); }
  finally { Date.now=realNow; }
  assert.deepEqual(h.data[key].batch.ids,[39,40,70,81,82],h.data[key].message);
  assert.deepEqual(h.data[key].deferred,[]);
  assert.equal(h.data[key].stats.accountsRun,403);
  assert.deepEqual(h.activations,[...ids(1,40),70,81,82]);
  Date.now=()=>clock+120000;
  try { for(let i=0;i<3&&h.data[key].state!=='done';i++)await restored.advanceFleet(); }
  finally { Date.now=realNow; }
  assert.equal(h.data[key].state,'done',h.data[key].message);
  assert.deepEqual(h.dispatches,[...ids(1,40),70,81,82]);
  assert.deepEqual([...h.sessions],[9001,9002]);
  assert.ok(!h.stops.some(id=>id===9001||id===9002));
});
test('an online candidate at the tail does not lend its occupied slot to another login',async()=>{
  const h=await scenario({outside:[9001,9002],existing:[40]});
  await h.fleet.advanceFleet();
  assert.deepEqual(h.data[key].batch.ids,[...ids(1,37),40],h.data[key].message);
  assert.deepEqual(h.data[key].deferred,[38,39]);
  assert.deepEqual(h.activations,ids(1,37));
  assert.equal(h.sessions.size,40);
});
test('repeated full-capacity waits preserve the stopped-batch checkpoint and original queue',async()=>{
  const outside=ids(9001,9040);
  const h=await scenario({outside,previous:[70]});
  for(let i=0;i<2;i++){
    await h.fleet.advanceFleet();
    assert.equal(h.data[key].state,'waiting');
    assert.deepEqual(h.data[key].batch.ids,ids(1,40));
    assert.deepEqual(h.data[key].deferred,[70]);assert.equal(h.data[key].cursor,41);
  }
  assert.equal(h.activations.length,0);
  h.sessions.delete(9001);
  await h.fleet.advanceFleet();
  assert.deepEqual(h.data[key].batch.ids,[1],h.data[key].message);
  assert.deepEqual(h.data[key].deferred,[...ids(2,40),70]);
});
