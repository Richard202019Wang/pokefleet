import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrainingBatchStore,trainingBatchAccountIds} from '../extension/lib/training_batch_store.js';
import {createTrainingBudget} from '../extension/lib/training_shared_budget.js';

const key='pokefleet_training_v1';
function disk(){
 const values={},writes=[];let broken=false;
 return {values,writes,fail(){broken=true;},async get(k){
  return Object.fromEntries((Array.isArray(k)?k:[k]).filter(k=>Object.hasOwn(values,k)).map(k=>[k,structuredClone(values[k])]));
 },async set(update){
  if(broken){broken=false;throw Error('disk full');}
  Object.assign(values,structuredClone(update));writes.push(Object.keys(update));
 },async remove(ks){for(const k of [ks].flat())delete values[k];}};
}
function sample(){
 const ids=Array.from({length:540},(_,i)=>String(i+1));
 const lanes=Array.from({length:54},(_,i)=>{
  const accounts=ids.slice(i*10,i*10+10);
  return {values:{[key]:{id:'lane'+i,state:'running',index:9,selection:{accountIds:accounts},
   rows:accounts.map(cid=>({credentialId:cid,key:cid+':p',name:'payload'.repeat(400),state:'done'})),
   completed:Object.fromEntries(accounts.map(cid=>[cid,1])),goalReports:[],accountIssues:[]}}};
 });
 return {id:'batch',state:'running',log:[],selection:{accountIds:ids},parallel:{lanes,accountIds:ids,pool:['541','542']}};
}
test('migrate old batch; a debit checkpoint only rewrites the affected CID and lane, then survives restart',async()=>{
 const storage=disk(),original=sample();storage.values[key]=structuredClone(original);
 const store=createTrainingBatchStore(storage,key);
 await store.save(await store.read());
 assert.deepEqual(await trainingBatchAccountIds(storage,key,storage.values[key]),original.parallel.accountIds);
 const next=store.draft(await store.read(),null),job=next.parallel.lanes[1].values[key];
 job.pending={key:'20:p',id:'unique'};job.rows[9].state='submitting';next.pending=job.pending;
 next.parallel.pool.shift();
 await store.save(next,{owned:{cid:'20'}},new Set([1]));
 const changed=storage.writes.at(-1);
 assert.deepEqual(changed.filter(k=>k.includes(':cid:')), [key+':batch:lane:1:cid:20']);
 assert.ok(!changed.some(k=>k.endsWith(':scope')||k.endsWith(':queue')));
 assert.deepEqual(await createTrainingBatchStore(storage,key).read(),next);
 const failed=store.draft(next,null);failed.parallel.lanes[1].values[key].rows[9].state='done';
 storage.fail();await assert.rejects(store.save(failed,{},new Set([1])),/disk full/);
 assert.equal((await store.read()).parallel.lanes[1].values[key].rows[9].state,'submitting');
 await store.clear({owned:null});
 assert.deepEqual(Object.keys(storage.values).sort(),[key,'owned'].sort());
});
test('missing account records fail closed rather than replaying a debit',async()=>{
 const storage=disk(),store=createTrainingBatchStore(storage,key);
 await store.save(sample());delete storage.values[key+':batch:lane:2:cid:21'];
 await assert.rejects(createTrainingBatchStore(storage,key).read(),/培养断点缺少记录/);
});
test('parallel finite budgets account for held and already-persisted grants while another save is pending',async()=>{
 const allocate=createTrainingBudget(),lanes=[0,1,2].map(()=>({values:{}})),snapshots=[];
 let resume;const gate=new Promise(r=>{resume=r;});
 const proposal=(committed)=>{
  snapshots.push(committed);return {actions:[
   {itemId:1301,count:Math.min(7,10-committed.regular)},
   {itemId:1302,count:Math.min(4,5-committed.xl)}]};
 };
 const first=allocate(lanes,0,key,proposal,async()=>{await gate;});
 await allocate(lanes,1,key,proposal,async p=>{
  lanes[1].reserved={regular:p.actions[0].count,xl:p.actions[1].count};
 });
 lanes[0].reserved={regular:7,xl:4};
 await allocate(lanes,2,key,proposal,async p=>assert.deepEqual(p.actions.map(a=>a.count),[0,0]));
 resume();await first;
 assert.deepEqual(snapshots,[{regular:0,xl:0},{regular:7,xl:4},{regular:10,xl:5}]);
 await assert.rejects(allocate(lanes,1,key,proposal,async()=>{throw Error('disk full');}),/disk full/);
 await allocate(lanes,1,key,proposal,async()=>{});
});

test('failed FIFO admission does not consume the next CID; idle checks do not write a new revision',async()=>{
 const {createAccountParallel}=await import('../extension/lib/account_parallel.js');
 const storage=disk();let failClaim=true,attempts=0,reaches=0,phase1=0;
 const persist=storage.set.bind(storage);
 storage.set=async changes=>{
   if(changes[key]?.poolRemaining===0&&failClaim){failClaim=false;attempts++;throw Error('disk full on FIFO claim');}
   return persist(changes);
 };
 const makeWorker=({storage,claimAccount})=>({
  busy:async()=>false,inFlight:()=>false,queue:async({selection})=>storage.set({[key]:{id:'j',selection,state:'queued',rows:[],accountIndex:0}}),
  tick:async()=>{
   const j=(await storage.get(key))[key];
   if(!phase1++){
     j.accountIndex=1;await storage.set({[key]:j});
     await assert.rejects(claimAccount(j),/FIFO/);
     assert.deepEqual(j.selection.accountIds,['1']);
     const saved=await createTrainingBatchStore(storageRoot,key).read();
     assert.deepEqual(saved.parallel.pool,['2']);
     assert.deepEqual(saved.parallel.lanes[0].values[key].selection.accountIds,['1']);
   }
   assert.equal(await claimAccount(j),true);
   assert.deepEqual(j.selection.accountIds,['1','2']);reaches++;
   j.state='done';await storage.set({[key]:j});
  }
 });
 const storageRoot=storage;
 const options={api:{sessionStatus:async()=>({max_sessions:1,sessions:[]})},storage,
   lock:{acquireOperation:async()=>{},releaseOperation:async()=>{}}};
 const engine=createAccountParallel({kind:'training',makeWorker,options});
 await engine.queue({selection:{accountIds:['1','2']},options:{execution:'rotation',concurrency:1}});
 await engine.tick();assert.equal(attempts,1);assert.equal(reaches,1);
 const revision=storage.values[key].shardRevision;
 await engine.releaseIdle();await engine.releaseIdle();assert.equal(storage.values[key].shardRevision,revision);
});
