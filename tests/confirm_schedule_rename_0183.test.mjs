import assert from 'node:assert/strict';
import test from 'node:test';
import { Reservations, RESERVATION_KEY } from '../extension/lib/reservations.js';
import { createRenameNames, RENAME_NAMES } from '../extension/lib/rename_names.js';
import { createTrainerRename, RENAME_DRAFT, RENAME_KEY } from '../extension/lib/trainer_rename.js';
import { createAccountParallel } from '../extension/lib/account_parallel.js';

function local(){
 const values={};
 return {values,get:async k=>({[k]:structuredClone(values[k])}),remove:async k=>{delete values[k];},
  set:async change=>Object.assign(values,structuredClone(change))};
}
function schedule(){
 const storage=local(),starts=[];
 const io={storage,now:()=>1000000,scheme:async id=>({id,name:'方案',revision:2,snapshot:{_resolvedCfg:{poolIds:[1]}}}),
  fleets:async()=>[],jobsBusy:async()=>false,trainingBusy:async()=>false,start:async cfg=>starts.push(cfg)};
 const queue=new Reservations(io);
 return {io,queue,starts,get data(){return storage.values[RESERVATION_KEY];}};
}
const after={mode:'after',schemeId:'s',name:'收队后执行'};
const activate={requireApproval:true};
test('save-only disables just the saved item without removing pause or end-of-run pause',async()=>{
 const {queue,starts}=schedule();
 await queue.save(after);
 await queue.control({action:'pause',value:true});
 await queue.control({action:'pauseAfter',value:true});
 const rec=await queue.save({...after,name:'停用',activate:false,enabled:true},activate);
 assert.equal(rec.enabled,false);
 const info=await queue.list();
 assert.equal(info.paused,true);assert.equal(info.pauseAfter,true);
 assert.deepEqual(info.items.map(r=>r.enabled),[true,false]);await queue.tick();assert.equal(starts.length,0);
 const resume=await queue.preview({action:'resume'});
 assert.deepEqual(resume.tasks.map(r=>r.name),[after.name]);assert.equal(resume.pauseAfter,true);
 assert.equal(resume.tasks[0].state,'可立即启动');
 await queue.control({action:'pause',value:false,approval:resume.approval},activate);
 await queue.tick();assert.equal(starts.length,1);assert.equal(starts[0]._scheduleName,after.name);
});
test('save only on live queue does not launch, and enabling one job keeps a paused queue paused',async()=>{
 const {queue,starts}=schedule();
 const rec=await queue.save({...after,enabled:false,activate:false},activate);
 await queue.tick();assert.equal(starts.length,0);
 await queue.control({action:'pause',value:true});
 const info=await queue.preview({action:'toggle',id:rec.id});
 assert.equal(info.paused,true);assert.equal(info.tasks[0].state,'队列已暂停');
 await queue.control({action:'toggle',value:true,id:rec.id,approval:info.approval},activate);
 assert.equal((await queue.list()).paused,true);await queue.tick();assert.equal(starts.length,0);
});
test('preview shows immediate preemption, expired and queued reservations and rechecks live task identities',async()=>{
 const {queue,io,starts}=schedule();
 io.fleets=async()=>[{id:'one',fleet:{name:'旧轮换',state:'running',id:'fleet-a'}}];
 io.trainingBusy=async()=>true;
 io.relays=async()=>[{id:'south',name:'南区',enabled:true,resumeAfterReservation:true}];
 await queue.save(after);
 await queue.save({...after,mode:'time',at:1,missed:'skip',name:'过期'});
 await queue.control({action:'pause',value:true});
 await queue.control({action:'pauseAfter',value:true});
 const item={...after,mode:'time',at:999999,preempt:true,name:'到点抢断'};
 const info=await queue.preview({action:'save',item});
 assert.equal(info.resuming,true);assert.equal(info.clearsPauseAfter,true);
 assert.deepEqual(info.relays,[{id:'south',name:'南区',resume:true}]);
 assert.equal(info.running[0].task,'旧轮换');assert.equal(info.training,true);
 assert.deepEqual(info.tasks.map(r=>r.state),['排队等待','过期跳过','即将抢断']);
 assert.equal((await queue.list()).items.length,2);assert.equal(starts.length,0);
 io.fleets=async()=>[{id:'one',fleet:{name:'新轮换',state:'running',id:'fleet-b'}}];
 await assert.rejects(queue.save(item,{...activate,approval:info.approval}),/重新核对/);
 assert.equal((await queue.list()).paused,true);assert.equal((await queue.list()).items.length,2);
 const fresh=await queue.preview({action:'save',item});
 await queue.save(item,{...activate,approval:fresh.approval});
 const result=await queue.list();
 assert.equal(result.items.length,3);assert.equal(result.paused,false);assert.equal(result.pauseAfter,false);
});
test('invalidated approvals cannot resume after a newer stop or a time threshold',async()=>{
 const {queue,io}=schedule();
 await queue.save({...after,mode:'time',at:1000001,preempt:true});
 await queue.control({action:'pause',value:true});
 const confirm=approval=>queue.control({action:'pause',value:false,approval},activate);
 const info=await queue.preview({action:'resume'});
 io.now=()=>1000002;
 await assert.rejects(confirm(info.approval),/重新核对/);
 const updated=await queue.preview({action:'resume'});
 await queue.control({action:'pause',value:true});
 await assert.rejects(confirm(updated.approval),/重新核对/);
 await assert.rejects(confirm(undefined),/重新核对/);
 assert.equal((await queue.list()).paused,true);assert.equal(queue.pauseRequested,true);
});
function rename(concurrency){
 const storage=local(),nameRegistry=createRenameNames(storage);
 const credentials=[{id:1,auth_username:'test1'},{id:2,auth_username:'test2'}];
 const api={listCredentials:async()=>credentials,sessionStatus:async()=>({sessions:[],max_sessions:2})};
 const lock={acquireOperation:async()=>{},releaseOperation:async()=>{}};
 const worker=createAccountParallel({kind:'rename',makeWorker:opts=>createTrainerRename({...opts,nameRegistry}),options:{api,storage,lock}});
 const preview=()=>worker.preview({selection:{mode:'all'},options:{attempts:1,prefixes:'Maple Lake',nameLayout:'suffix',concurrency}});
 return {worker,credentials,storage,nameRegistry,preview};
}
for(const concurrency of [1,2]){
 test('rename x'+concurrency+' cancel and supersede releases temporary prefixes, commit consumes all with the batch',async()=>{
  const {worker,storage,preview}=rename(concurrency);
  const first=await preview();assert.equal(storage.values[RENAME_NAMES],undefined);
  assert.equal(await worker.cancelPreview({draftId:first.id}),true);
  await assert.rejects(worker.start({draftId:first.id}),/预览已失效/);
  const second=await preview(),latest=await preview();
  assert.equal(await worker.cancelPreview({draftId:second.id}),false);
  assert.deepEqual(latest.rows.map(r=>r.candidates[0]),['Maple1','Lake2']);
  assert.equal(storage.values[RENAME_NAMES],undefined);
  const before=storage.set,claims=[];
  storage.set=async patch=>{if(patch[RENAME_NAMES])claims.push(patch);return before(patch);};
  await worker.start({draftId:latest.id});
  assert.equal(claims.length,1);assert.ok(claims[0][RENAME_KEY]);assert.equal(claims[0][RENAME_DRAFT],null);
  assert.deepEqual(storage.values[RENAME_NAMES].prefixes.sort(),['lake','maple']);
 });
 test('rename x'+concurrency+' stale credentials, collision and failed persistence never consume another candidate',async()=>{
  const {worker,credentials,storage,nameRegistry,preview}=rename(concurrency);
  const d=await preview();credentials[1].auth_username='replacement2';
  await assert.rejects(worker.start({draftId:d.id}),/账号列表/);
  assert.equal(storage.values[RENAME_NAMES],undefined);assert.equal(storage.values[RENAME_KEY],undefined);
  credentials[1].auth_username='test2';
  const before=storage.set;
  storage.set=async patch=>{if(patch[RENAME_KEY])throw Error('failed write');return before(patch);};
  await assert.rejects(worker.start({draftId:d.id}),/failed write/);
  assert.equal(storage.values[RENAME_NAMES],undefined);
  storage.set=before;await nameRegistry.reserve(['LAKE9']);
  await assert.rejects(worker.start({draftId:d.id}),/已被使用/);
  assert.deepEqual(storage.values[RENAME_NAMES].prefixes,['lake']);assert.equal(storage.values[RENAME_KEY],undefined);
 });
}
