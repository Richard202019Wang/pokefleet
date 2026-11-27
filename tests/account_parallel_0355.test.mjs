import {createTrainingBatchStore} from '../extension/lib/training_batch_store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createAccountParallel,parallelCount} from '../extension/lib/account_parallel.js';
import {createTrainerRename,RENAME_KEY,RENAME_HISTORY,renameOutcome,buildRenameRows} from '../extension/lib/trainer_rename.js';
import {createRenameNames,RENAME_NAMES} from '../extension/lib/rename_names.js';
import {createTraining} from '../extension/lib/training.js';
import {runCoordinateStops} from '../extension/lib/coordinate_parallel.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async fn=>{for(let i=0;i<300&&!fn();i++)await sleep(10);assert.ok(fn(),'condition reached');};
const gate=()=>{let release;return {promise:new Promise(r=>release=r),release:()=>release()};};
function common(n=6,max=3){
 const data={},calls=[],online=new Map(),names=new Map(),creds=Array.from({length:n},(_,i)=>({id:i+1,auth_username:'u00'+(i+1),label:'account '+(i+1)}));let owner=null,maxOnline=0;
 const storage={get:async k=>({[k]:structuredClone(data[k])}),set:async v=>{Object.assign(data,structuredClone(v));},remove:async k=>{delete data[k];}};
 const api={listCredentials:async()=>structuredClone(creds),sessionStatus:async()=>({max_sessions:max,sessions:[...online.values()]}),listTasks:async()=>[],getPlayer:async cid=>({name:names.get(cid)||'Old'+cid}),
  activate:async cid=>{assert.ok(online.size<max,'never exceed session capacity');calls.push(['activate',cid]);online.set(cid,{credential_id:cid,status:'online'});maxOnline=Math.max(maxOnline,online.size);},
  deactivate:async cid=>{calls.push(['deactivate',cid]);online.delete(cid);}};
 const lock={acquireOperation:async v=>{if(owner&&v.owner!==owner)throw Error('busy');owner=v.owner;},releaseOperation:async v=>{if(owner===v)owner=null;},renewOperation:async v=>owner===v};
 const options={api,storage,lock,sessionIO:{delay:async()=>{}},delay:async()=>{}};
 return {data,calls,online,names,creds,storage,api,lock,options,get owner(){return owner;},get maxOnline(){return maxOnline;}};
}
function renamer(n=6,max=3){
 const h=common(n,max);let history=Promise.resolve(),active=0,peak=0;
 const registry=createRenameNames(h.storage),makeWorker=options=>createTrainerRename({...options,nameRegistry:registry,historySerial:fn=>{const p=history.then(fn);history=p.catch(()=>{});return p;}});
 h.api.claimCodename=async(cid,name)=>{active++;peak=Math.max(peak,active);h.calls.push(['rename',cid,name]);await sleep(15);h.names.set(cid,name);active--;return {status:'SUCCESS'};};
 h.create=()=>createAccountParallel({kind:'rename',makeWorker,options:h.options});h.worker=h.create();h.peak=()=>peak;
 h.start=async concurrency=>{const draft=await h.worker.preview({selection:{mode:'all'},options:{attempts:3,concurrency}});return h.worker.start({draftId:draft.id});};
 h.finish=async()=>{for(let i=0;i<30;i++){const q=await h.worker.status();if(!['running','queued','waiting'].includes(q.state))return q;await h.worker.tick();}throw Error('never finished');};return h;
}
test('parallel count accepts positive user-selected counts; default remains serial',()=>{assert.equal(parallelCount(),1);assert.equal(parallelCount({concurrency:'20'}),20);assert.equal(parallelCount({concurrency:30}),30);for(const n of [0,-1,1.5,'oops'])assert.throws(()=>parallelCount({concurrency:n}));});
test('rename crosses accounts concurrently, respects capacity and saves every success',async()=>{
 const h=renamer(7,3);await h.start(20);assert.equal((await h.worker.status()).concurrentAccounts,3);const q=await h.finish();
 assert.equal(q.state,'done');assert.equal(h.peak(),3);assert.equal(h.maxOnline,3);assert.equal(q.rows.filter(r=>r.status==='success').length,7);assert.equal(Object.keys(h.data[RENAME_HISTORY]).length,7);assert.equal(h.owner,null);assert.equal(h.online.size,0);
 const next=await h.worker.preview({selection:{mode:'all'},options:{attempts:3,concurrency:20}});assert.equal(next.rows.filter(r=>r.status==='queued').length,0);
});
test('borrowed online account is preserved and cannot race activation capacity',async()=>{
 const h=renamer(6,2);h.online.set(1,{credential_id:1,status:'online'});await h.start(20);assert.equal((await h.finish()).state,'done');assert.ok(h.online.has(1));assert.ok(!h.calls.some(c=>c[0]==='deactivate'&&c[1]===1));assert.ok(h.maxOnline<=2);
});
test('all unresolved rename requests survive restart and reconcile without replay',async()=>{
 const h=renamer(2,2);h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);throw Error('lost response');};await h.start(2);await h.worker.tick();let q=await h.worker.status();assert.equal(q.pendingRequests.length,2);assert.equal(q.state,'review');
 h.worker=h.create();await h.worker.recover();await h.worker.tick();assert.equal(h.calls.filter(c=>c[0]==='rename').length,2);await assert.rejects(h.worker.resume(),/核对/);
 for(const p of q.pendingRequests)h.names.set(p.cid,p.candidate);await h.worker.reconcile();q=await h.worker.status();assert.equal(q.pendingRequests.length,0);assert.equal(q.rows.filter(r=>r.status==='success').length,2);assert.equal(Object.keys(h.data[RENAME_HISTORY]).length,2);assert.equal(h.online.size,0);
});
test('pause waits for all in-flight renames and starts no later accounts',async()=>{
 const h=renamer(6,2),g=gate();h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);await g.promise;h.names.set(cid,name);return {status:'SUCCESS'};};await h.start(2);const t=h.worker.tick();await until(()=>h.calls.filter(c=>c[0]==='rename').length===2);const stop=h.worker.stop();g.release();await Promise.all([t,stop]);const q=await h.worker.status();assert.equal(q.state,'paused');assert.equal(h.calls.filter(c=>c[0]==='rename').length,2);assert.equal(h.online.size,0);assert.equal(h.owner,null);
});
test('refusal and invalid-name responses remain diagnostic and candidates persist across batches',async()=>{
 assert.equal(renameOutcome({status:'INVALID_CODENAME'}),'invalid');assert.equal(renameOutcome({status:'CODENAME_NOT_AVAILABLE'}),'unavailable');assert.equal(renameOutcome({status:'ERROR'}),'unknown');
 const h=renamer(1,1);h.api.claimCodename=async()=>({status:'INVALID_CODENAME',message:'invalid syntax'});await h.start(1);const before=(await h.worker.status()).rows[0].candidates;await h.finish();const q=await h.worker.status();assert.equal(q.rows[0].lastResponse.status,'INVALID_CODENAME');assert.match(q.events[0].message,/invalid syntax/);
 const draft=await h.worker.preview({selection:{mode:'all'},options:{attempts:3}});assert.ok(draft.rows[0].candidates.every(n=>!before.includes(n)));assert.equal(Object.keys(h.data[RENAME_NAMES].rejected).length,3);
});
test('3430 accounts preserve numeric suffix and use distinct prefixes across 34300 candidates',()=>{
 const rows=buildRenameRows(Array.from({length:3430},(_,i)=>({id:i+1,auth_username:'yaJW'+(40400+i)})),{attempts:10});const prefixes=[];
 for(const r of rows){assert.equal(r.candidates.length,10);for(const n of r.candidates){assert.ok(n.replace(/\D/g,'')===r.suffix);assert.match(n,/^[A-Za-z][A-Za-z0-9]+$/);assert.ok(n.length<=15);prefixes.push(n.replace(/\d/g,'').toLowerCase());}}
 assert.equal(new Set(prefixes).size,34300);
});
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url))),pid='2422050721214595924';
function trainer(n=4,max=2){
 const h=common(n,max);h.online.set(99,{credential_id:99,status:'online'});
 h.mons=new Map(h.creds.map(c=>[c.id,[0,1].map(i=>({pokemon_id:String(BigInt(pid)+BigInt(i)),pokedex_id:111,form:846,pokemon_name:'Rhyhorn',family_id:111,level:20,cp:1000,move_fast:233,move_charged_1:95}))]));
 h.api.syncInventory=async()=>({stardust:1000000,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:100}],items:[{item_id:1201,count:100}]});
 h.api.syncPokemon=async cid=>{assert.ok(h.online.has(cid));return {pokemon:structuredClone(h.mons.get(cid))};};
 let active=new Set(),peak=0;h.api.useTrainingTM=async(cid,id)=>{assert.ok(!active.has(cid),'same-account debits must be serial');active.add(cid);peak=Math.max(peak,active.size);h.calls.push(['tm',cid,id]);await sleep(20);h.mons.get(cid).find(p=>p.pokemon_id===id).move_fast=241;active.delete(cid);return {status:'SUCCESS'};};
 h.options={...h.options,loadCatalog:async()=>catalog,getPokemon:async key=>({key,credentialId:key.split(':')[0],instanceId:key.split(':')[1],name:'Rhyhorn'})};
 h.create=()=>createAccountParallel({kind:'training',makeWorker:createTraining,options:h.options});h.worker=h.create();h.peak=()=>peak;
 h.start=async()=>h.worker.queue({keys:h.creds.flatMap(c=>[`${c.id}:${pid}`,`${c.id}:${BigInt(pid)+1n}`]),options:{concurrency:20,execution:'rotation',fastTargets:[241]}});return h;
}
test('training overlaps different accounts, serializes each account and keeps reports/logs',async()=>{
 const h=trainer(4,3);await h.start();await h.worker.tick();const q=await h.worker.status();assert.equal(q.state,'done',q.message);assert.equal(h.peak(),2);assert.equal(q.rows.filter(r=>r.state==='done').length,8);assert.equal(h.calls.filter(c=>c[0]==='tm').length,8);assert.equal(new Set(q.log.map(e=>e.sequence)).size,q.log.length);assert.equal(h.owner,null);assert.deepEqual([...h.online.keys()],[99]);
 await h.worker.clearRecords({jobId:q.id});assert.equal(await h.worker.status(),null);
});
test('unknown training writes remain separate and block replay after restart',async()=>{
 const h=trainer(3,3),tm=h.api.useTrainingTM;
 h.api.useTrainingTM=async(cid,id,...args)=>{if(cid===3)return tm(cid,id,...args);h.calls.push(['tm',cid,id]);throw Error('lost response');};
 await h.start(); for(let i=0;i<8;i++)await h.worker.tick();
 let q=await h.worker.status();assert.equal(q.state,'done');
 assert.deepEqual(q.accountIssues.filter(i=>i.outcome==='unknown').map(i=>i.cid).sort(),['1','2']);
 assert.ok(q.rows.every(row=>row.credentialId!=='3'||row.state==='done'));
 h.worker=h.create();await h.worker.recover();await h.worker.tick();q=await h.worker.status();
 assert.equal(h.calls.filter(c=>c[0]==='tm'&&c[1]!==3).length,2);
 const issue=q.accountIssues.find(i=>i.cid==='1');await h.worker.inspectIssue({jobId:q.id,id:issue.id});
 assert.equal((await h.worker.status()).accountIssues.find(i=>i.id===issue.id).resolvedAt,undefined);
 h.mons.get(1)[0].move_fast=241;await h.worker.inspectIssue({jobId:q.id,id:issue.id});
 assert.ok((await h.worker.status()).accountIssues.find(i=>i.id===issue.id).resolvedAt);
 assert.equal(h.calls.filter(c=>c[0]==='tm'&&c[1]!==3).length,2);
 await h.worker.clearRecords({jobId:q.id});assert.equal(await h.worker.status(),null);
 assert.ok(h.data.pokefleet_training_history_v1[q.id]);
 assert.equal(h.data['pokefleet_training_unknown_v1:2'].length,1,'unresolved debit survives clearing the view');
});
test('reservation preemption stops all training lanes without waiting for current debit',async()=>{
 const h=trainer(4,3),g=gate();h.api.useTrainingTM=async(cid,id)=>{h.calls.push(['tm',cid,id]);await g.promise;h.mons.get(cid).find(p=>p.pokemon_id===id).move_fast=241;return {status:'SUCCESS'};};await h.start();const tick=h.worker.tick();await until(()=>h.calls.filter(c=>c[0]==='tm').length===2);const paused=h.worker.preempt('appointment');g.release();await Promise.all([tick,paused]);assert.equal(h.calls.filter(c=>c[0]==='tm').length,2);assert.equal((await h.worker.status()).state,'stopped');assert.equal(await h.worker.preempt('appointment'),false);assert.equal(h.owner,null);assert.deepEqual([...h.online.keys()],[99]);
});
test('coordinate account order and exact out-of-order recovery checkpoints',async()=>{
 const stops=[{id:1,pi:0},{id:1,pi:1},{id:2,pi:0},{id:2,pi:1}],events=[],saved=[];let active=0,peak=0;
 const completed=await runCoordinateStops({stops,concurrency:2,run:async(s,i)=>{active++;peak=Math.max(peak,active);events.push(['start',i]);await sleep(s.id===1?12:1);events.push(['end',i]);active--;},checkpoint:async a=>saved.push([...a])});
 assert.equal(peak,2);assert.ok(events.findIndex(e=>e[0]==='end'&&e[1]===0)<events.findIndex(e=>e[0]==='start'&&e[1]===1));assert.deepEqual(saved[0],[2]);assert.equal(completed.length,4);
 const resumed=[];await runCoordinateStops({stops,concurrency:2,completed:[2,3],run:async(s,i)=>resumed.push(i)});assert.deepEqual(resumed,[0,1]);
});
test('coordinate by-point barrier, serial fallback and pause',async()=>{
 const stops=[{id:1,pi:0},{id:2,pi:0},{id:1,pi:1},{id:2,pi:1}],done=[];
 await runCoordinateStops({stops,concurrency:2,byPoint:true,run:async(s,i)=>{if(s.pi===1)assert.equal(done.filter(n=>n<2).length,2);await sleep(1);done.push(i);}});
 const ordered=[];await runCoordinateStops({stops,concurrency:1,run:async(s,i)=>ordered.push(i)});assert.deepEqual(ordered,[0,1,2,3]);
 let stop=false;const starts=[];await assert.rejects(runCoordinateStops({stops,concurrency:2,check:()=>{if(stop)throw Error('stop');},run:async(s,i)=>{starts.push(i);stop=true;}}),/stop/);assert.ok(starts.every(i=>i<2));
});

test('twenty concurrent rename slots are real and never exceeded',async()=>{const h=renamer(41,22);await h.start(20);const q=await h.finish();assert.equal(q.state,'done');assert.equal(h.peak(),20);assert.ok(h.maxOnline<=20);assert.equal(Object.keys(h.data[RENAME_HISTORY]).length,41);});

test('read failure with owned rename sessions can be cleaned through reconcile',async()=>{const h=renamer(2,2);h.api.getPlayer=async()=>{throw Error('read unavailable');};await h.start(2);await h.worker.tick();assert.equal((await h.worker.status()).state,'review');assert.equal((await h.worker.status()).pendingRequests.length,0);h.api.getPlayer=async cid=>({name:h.names.get(cid)||'Old'+cid});await h.worker.reconcile();assert.equal(h.online.size,0);await h.worker.resume();assert.equal((await h.finish()).state,'done');});

test('interrupted initialization pauses all lanes and refuses an incomplete resume',async()=>{
 const h=renamer(3,3);await h.start(3);h.data[RENAME_KEY].parallel.initializing=true;h.data[RENAME_KEY].parallel.lanes[2].values={};h.worker=h.create();await h.worker.recover();await h.worker.tick();assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).state,'paused');await assert.rejects(h.worker.resume(),/启动未完成/);assert.equal(h.owner,null);const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:3,concurrency:3}});assert.equal(d.rows.length,3);
});
test('simultaneous parallel starts cannot replace each other',async()=>{const h=renamer(2,2),d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2,concurrency:2}});const results=await Promise.allSettled([h.worker.start({draftId:d.id}),h.worker.start({draftId:d.id})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal((await h.finish()).rows.filter(r=>r.status==='success').length,2);});

test('upgrade paused parallel rename regenerates all unfinished lanes with short globally unique prefixes',async()=>{
 const h=renamer(100,20);for(const c of h.creds)c.auth_username='u'+String(c.id).padStart(5,'0');await h.start(20);await h.worker.stop();
 for(const lane of h.data[RENAME_KEY].parallel.lanes){const q=lane.values[RENAME_KEY];delete q.nameGeneratorVersion;for(const r of q.rows){r.candidates=['Oldlongword'+r.suffix];r.status=r.cid%2?'queued':'failed';}}
 await h.worker.resume();const q=await h.worker.status(),prefixes=q.rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d/g,'').toLowerCase()));assert.equal(prefixes.length,300);assert.equal(new Set(prefixes).size,300);assert.ok(q.rows.every(r=>r.candidates.every(n=>n.length>=10&&n.length<=12)));assert.equal(h.calls.filter(c=>c[0]==='rename').length,0);
});

test('parallel rename excludes user-confirmed account from login and writes, including old failed rows',async()=>{
 const h=renamer(4,2);Object.assign(h.creds[0],{id:24902,auth_username:'yaJW42600'});await h.start(2);await h.worker.stop();
 for(const lane of h.data[RENAME_KEY].parallel.lanes){const q=lane.values[RENAME_KEY];delete q.nameGeneratorVersion;const r=q.rows.find(r=>r.cid===24902);if(r){r.status='failed';r.renameEvidence=null;r.candidates=['Old42600'];}}
 await h.worker.resume();await h.finish();const r=(await h.worker.status()).rows.find(r=>r.cid===24902);assert.equal(r.status,'skipped');assert.equal(r.currentName,'M4a2c600');assert.equal(h.calls.filter(c=>c[1]===24902).length,0);assert.equal(h.calls.filter(c=>c[0]==='rename').length,3);
});

test('0372 final parallel rename releases capture lock in the same tick',async()=>{
 const h=renamer(2,2);await h.start(2);await h.worker.tick();
 assert.equal((await h.worker.status()).state,'done');assert.equal(await h.worker.busy(),false);assert.equal(h.owner,null);assert.equal(h.online.size,0);
});
test('0372 stale completed parallel envelope repairs without replay on capture preflight',async()=>{
 const h=renamer(2,2);await h.start(2);await h.finish();
 const p=h.data[RENAME_KEY];p.state='running';for(const l of p.parallel.lanes)l.values[RENAME_KEY].state='running';
 await h.lock.acquireOperation({owner:'trainer-rename'});h.worker=h.create();const before=h.calls.length;
 assert.equal(await h.worker.releaseIdle(),true);assert.equal(h.calls.length,before);assert.equal((await h.worker.status()).state,'done');assert.equal(h.owner,null);
});
test('0372 pending rename and cleanup failure retain the lock until verified',async()=>{
 const h=renamer(2,2);h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);throw Error('lost response');};await h.start(2);await h.worker.tick();
 assert.equal(await h.worker.releaseIdle(),false);assert.equal(h.owner,'trainer-rename');
 const q=await h.worker.status();for(const p of q.pendingRequests)h.names.set(p.cid,p.candidate);
 const deactivate=h.api.deactivate;h.api.deactivate=async()=>{throw Error('cleanup unavailable');};await h.worker.reconcile();
 assert.equal(await h.worker.releaseIdle(),false);assert.equal(h.owner,'trainer-rename');assert.ok((await h.worker.status()).session);
 h.api.deactivate=deactivate;await h.worker.reconcile();assert.equal((await h.worker.status()).state,'done');assert.equal(h.owner,null);assert.equal(h.calls.filter(c=>c[0]==='rename').length,2);
});
test('0372 capture preflight never unlocks an in-flight rename',async()=>{
 const h=renamer(2,2),g=gate();h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);await g.promise;h.names.set(cid,name);return {status:'SUCCESS'};};await h.start(2);const tick=h.worker.tick();await until(()=>h.calls.filter(c=>c[0]==='rename').length===2);
 assert.equal(await h.worker.releaseIdle(),false);assert.equal(h.owner,'trainer-rename');g.release();await tick;assert.equal(h.owner,null);
});
test('0372 stale serial completed rename also releases only its own lock',async()=>{
 const h=renamer(1,1);await h.start(1);await h.finish();h.data[RENAME_KEY].state='running';await h.lock.acquireOperation({owner:'trainer-rename'});
 assert.equal(await h.worker.releaseIdle(),true);assert.equal((await h.worker.status()).state,'done');assert.equal(h.owner,null);
 await h.lock.acquireOperation({owner:'fleet:other'});await h.worker.releaseIdle();assert.equal(h.owner,'fleet:other');
});

test('0373 preview deduplicates login identities and preserves success across duplicate IDs',async()=>{
 const h=renamer(2,2);h.creds[1].auth_username=h.creds[0].auth_username;
 await h.start(2);await h.finish();assert.equal(h.calls.filter(c=>c[0]==='rename').length,1);
 assert.equal((await h.worker.status()).rows[1].duplicateOf,1);
 h.creds.splice(0,1);const draft=await h.worker.preview({selection:{mode:'all'},options:{attempts:3,concurrency:2}});assert.equal(draft.rows[0].status,'skipped');assert.equal(draft.rows[0].renameEvidence,'success');
});
test('0373 archive uncertain writes after cleanup retains evidence and isolates login from replay',async()=>{
 const h=renamer(2,2);h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);if(cid===2)throw Error('timeout');h.names.set(cid,name);return {status:'SUCCESS'};};
 await h.start(2);await h.worker.tick();await h.worker.stop();assert.equal(h.owner,'trainer-rename');
 const summary=await h.worker.archive({acknowledgeOffline:true});assert.equal(summary.unresolved.length,1);assert.equal(summary.success,1);assert.equal(h.owner,null);assert.equal(await h.worker.status(),null);assert.equal(h.online.size,0);
 assert.ok(h.data['pokefleet_rename_archive_v1:'+summary.id].raw.parallel);assert.ok(h.data.pokefleet_rename_unresolved_v1.u002);assert.ok(h.data[RENAME_HISTORY]['1']);
 const draft=await h.worker.preview({selection:{mode:'all'},options:{attempts:3,concurrency:2}});assert.ok(draft.rows.every(r=>r.status==='skipped'));assert.match(draft.rows[1].message,/隔离/);assert.equal(h.calls.filter(c=>c[0]==='rename').length,2);
});
test('0373 deleted credential and remaining duplicate session cannot be silently unlocked',async()=>{
 const h=renamer(2,2);h.api.claimCodename=async()=>{throw Error('timeout');};await h.start(2);await h.worker.tick();
 const old=h.creds[0];h.creds.splice(0,1);h.creds.push({...old,id:99});h.online.set(99,{credential_id:99,status:'online'});
 await assert.rejects(h.worker.archive({acknowledgeOffline:true}),/u001/);assert.equal(h.owner,'trainer-rename');assert.ok(await h.worker.status());
 h.online.delete(99);await h.worker.archive({acknowledgeOffline:true});assert.equal(h.owner,null);const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:1}});assert.ok(d.rows.every(r=>r.status==='skipped'));
});
test('0373 incomplete status and cleanup failure do not erase pending batch',async()=>{
 const h=renamer(2,2);h.api.claimCodename=async()=>{throw Error('timeout');};await h.start(2);await h.worker.tick();
 const before=structuredClone(h.data[RENAME_KEY]);h.api.sessionStatus=async()=>({});await assert.rejects(h.worker.archive({acknowledgeOffline:true}),/读取不完整/);assert.equal(h.owner,'trainer-rename');assert.equal((await h.worker.status()).pendingRequests.length,2);assert.equal(h.data[RENAME_KEY].id,before.id);
});
test('0373 old duplicate running lanes recover paused without additional writes',async()=>{
 const h=renamer(2,2);await h.start(2);const lanes=h.data[RENAME_KEY].parallel.lanes;lanes[1].values[RENAME_KEY].rows[0].username=lanes[0].values[RENAME_KEY].rows[0].username;
 h.worker=h.create();await h.worker.recover();await h.worker.tick();assert.equal(h.calls.filter(c=>c[0]==='rename').length,0);assert.equal((await h.worker.status()).state,'paused');await assert.rejects(h.worker.resume(),/重复/);
});

test('0373 ending active rename waits for submitted writes and does not start next accounts',async()=>{
 const h=renamer(4,2),g=gate();h.api.claimCodename=async(cid,name)=>{h.calls.push(['rename',cid,name]);await g.promise;h.names.set(cid,name);return {status:'SUCCESS'};};await h.start(2);const tick=h.worker.tick();await until(()=>h.calls.filter(c=>c[0]==='rename').length===2);const archive=h.worker.archive({acknowledgeOffline:true});await sleep(5);assert.equal(h.owner,'trainer-rename');g.release();await tick;const result=await archive;assert.equal(result.success,2);assert.equal(result.total,4);assert.equal(h.calls.filter(c=>c[0]==='rename').length,2);assert.equal(h.owner,null);
});
test('0373 recent uncertain activation cannot be acknowledged away',async()=>{
 const h=renamer(2,2);await h.start(2);await h.worker.stop();const lane=h.data[RENAME_KEY].parallel.lanes[0];lane.values.pokefleet_rename_session_v1={cid:'1',phase:'activating',at:Date.now()};h.data.pokefleet_rename_session_v1={parallel:true,owned:[lane.values.pokefleet_rename_session_v1]};await h.lock.acquireOperation({owner:'trainer-rename'});
 await assert.rejects(h.worker.archive({acknowledgeOffline:true}),/一分钟|上线结果/);assert.equal(h.owner,'trainer-rename');assert.ok(h.data[RENAME_KEY]);
});

test('49 simultaneous training intents share a durable checkpoint before dispatch',async()=>{
 const n=49,h=common(n,n),key='pokefleet_training_v1';let saves=0;
 const set=h.storage.set;h.storage.set=async values=>{if(values[key])saves++;await set(values);};
 const makeWorker=({storage})=>({
  busy:async()=>false,inFlight:()=>false,
  queue:async({selection})=>storage.set({[key]:{id:selection.accountIds[0],state:'queued',options:{},rows:[],selection}}),
  tick:async()=>{
   const j=(await storage.get(key))[key];j.pending={cid:j.id};
   await storage.set({[key]:j});
   const disk=await createTrainingBatchStore(h.storage,key).read();
   assert.ok(disk.parallel.lanes.some(l=>l.values[key]?.pending?.cid===j.id),'intent is durable before sending');
   h.calls.push(j.id);j.pending=null;j.state='done';await storage.set({[key]:j});
  }
 });
 const engine=createAccountParallel({kind:'training',makeWorker,options:h.options});
 await engine.queue({selection:{accountIds:h.creds.map(c=>String(c.id))},options:{execution:'rotation',concurrency:n}});
 saves=0;await engine.tick();
 assert.equal(new Set(h.calls).size,n);assert.ok(saves<10,'physical batch checkpoints: '+saves);
});

test('one requested slot: a stranded owned logout leaves the next accounts runnable on genuinely free capacity',async()=>{
 const h=trainer(3,3),close=h.api.deactivate;let stuck=true;
 h.api.deactivate=async(cid,...args)=>{if(cid===1&&stuck)throw Error('logout not visible');return close(cid,...args);};
 await h.worker.queue({selection:{accountIds:['1','2','3'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241]}});
 for(let i=0;i<8;i++)await h.worker.tick();
 let job=await h.worker.status(),issue=job.accountIssues.find(i=>i.outcome==='session');
 assert.equal(issue.cid,'1',JSON.stringify(job.accountIssues));assert.ok(h.online.has(1));
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1,2,3]);assert.ok(h.maxOnline<=3);
 assert.ok(job.accountIssues.every(i=>i.cid!=='2'));
 stuck=false;await h.worker.inspectIssue({jobId:job.id,id:issue.id});
 await h.worker.tick();job=await h.worker.status();
 assert.equal(job.state,'done',job.message);assert.deepEqual([...h.online.keys()],[99]);
 assert.equal(h.calls.filter(c=>c[0]==='tm').length,3);
});

test('failed-only rerun while honoring live quotas uses original CID list and leaves successful accounts alone',async()=>{
 const h=trainer(3,4),inventory=h.api.syncInventory;let broken=true;
 h.api.syncInventory=async(cid,...args)=>{if(cid===2&&broken)throw Object.assign(Error('inventory temporarily unavailable'),{status:503});return inventory(cid,...args);};
 await h.worker.queue({selection:{accountIds:['1','2','3'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241]}});
 for(let i=0;i<9;i++)await h.worker.tick();
 let job=await h.worker.status();assert.equal(job.state,'done');assert.deepEqual(job.accountIssues.map(i=>[i.cid,i.retryable]),[['2',true]]);
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1,3]);
 broken=false;await h.worker.retryFailures({jobId:job.id,cids:['1','2','3']});
 for(let i=0;i<9;i++)await h.worker.tick();
 job=await h.worker.status();assert.equal(job.state,'done');assert.ok(job.accountIssues[0].requeuedAt);
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1,3,2]);assert.equal(job.accountIndex,3);
 await assert.rejects(h.worker.retryFailures({jobId:job.id,cids:['2']}),/没有可安全重跑/);
});

test('preselection read fails three times maximum; a second CID finishes before its retry is due',async()=>{
 const h=trainer(2,2),inventory=h.api.syncInventory,reads=[];
 let clock=Date.now()-60000;h.options.now=()=>clock;h.worker=h.create();
 h.api.syncInventory=async(cid,...args)=>{reads.push(cid);if(cid===1)throw Object.assign(Error('warehouse unavailable'),{status:503});return inventory(cid,...args);};
 await h.worker.queue({selection:{accountIds:['1','2'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241],unattended:true}});
 for(let n=0;n<5;n++)await h.worker.tick();
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[2]);assert.equal(reads.filter(id=>id===1).length,1);
 for(let n=0;n<4;n++){clock+=6000;for(let t=0;t<3;t++)await h.worker.tick();}
 const status=await h.worker.status();assert.equal(status.state,'done');assert.equal(reads.filter(id=>id===1).length,3);
 assert.equal(status.accountIssues[0].attempts,2);assert.equal(status.accountIssues[0].cid,'1');
});

test('stranded logout: no replacement over capacity, then targeted cleanup wakes the deferred FIFO',async()=>{
 const h=trainer(3,2),close=h.api.deactivate;let stuck=true;
 h.api.deactivate=async(cid,...args)=>{if(cid===1&&stuck)throw Error('cannot close');return close(cid,...args);};
 await h.worker.queue({selection:{accountIds:['1','2','3'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241]}});
 for(let n=0;n<5;n++)await h.worker.tick();
 let status=await h.worker.status();
 assert.equal(status.state,'waiting',JSON.stringify(status));assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1]);
 assert.ok(h.online.has(1));stuck=false;
 await h.worker.inspectIssue({jobId:status.id,id:status.accountIssues.find(i=>i.outcome==='session').id});
 for(let n=0;n<5;n++)await h.worker.tick();status=await h.worker.status();
 assert.equal(status.state,'done');assert.equal(h.maxOnline,2);assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1,2,3]);
});

test('credential Retry-After yields the sole worker, retaining its earliest allowed time',async()=>{
 const h=trainer(2,2),inventory=h.api.syncInventory,requests=[];
 h.api.syncInventory=async(cid,...args)=>{requests.push(cid);if(cid===1)throw Object.assign(Error('wait 30 seconds'),{status:429,rateLimitScope:'credential',retryAfterMs:30000});return inventory(cid,...args);};
 const start=Date.now();
 await h.worker.queue({selection:{accountIds:['1','2'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241],unattended:true}});
 for(let n=0;n<5;n++)await h.worker.tick();
 const status=await h.worker.status();assert.equal(requests.filter(cid=>cid===1).length,1);assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[2]);
 assert.ok(status.recoveries.some(r=>r.credentialId==='1'&&r.nextAt>=start+30000));
 await h.worker.stop();
});

test('shared endpoint Retry-After suppresses duplicate network traffic and releases an idle slot',async()=>{
 const h=trainer(2,3),reads=[];
 h.api.syncInventory=async cid=>{reads.push(cid);throw Object.assign(Error('wait 60 seconds'),{status:429,retryAfterMs:60000});};
 const start=Date.now();
 await h.worker.queue({selection:{accountIds:['1','2'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241],unattended:true}});
 for(let n=0;n<5;n++)await h.worker.tick();
 const status=await h.worker.status();assert.deepEqual(reads,[1]);assert.equal(status.recoveries[0].status,429);
 assert.ok(status.recoveries[0].nextAt>=start+60000);assert.ok(!h.online.has(1));
 await h.worker.stop();
});

test('late activation is observed on the same account without discarding its pending login',async()=>{
 const h=trainer(2,2),activate=h.api.activate;
 let now=Date.now()-60000;
 h.options.now=()=>now;h.worker=h.create();
 h.api.activate=async(cid,...args)=>{
  if(cid===1){h.calls.push(['activate',cid]);return;}
  return activate(cid,...args);
 };
 await h.worker.queue({selection:{accountIds:['1','2'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241],unattended:true}});
 await h.worker.tick();
 let status=await h.worker.status();
 assert.deepEqual(status.recoveries.map(r=>[r.credentialId,r.phase]),[['1','read']]);
 h.online.set(1,{credential_id:1,status:'online'});
 now+=6500;
 for(let n=0;n<4;n++)await h.worker.tick();
 status=await h.worker.status();
 assert.equal(status.state,'done');assert.equal(status.accountIndex,2);
 assert.deepEqual(h.calls.filter(c=>c[0]==='activate').map(c=>c[1]),[1,2]);
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[1,2]);
});

test('a restored blocked session keeps its own CID but unrelated deferred reads retain their deadline and retry budget',async()=>{
 const h=trainer(3,3),key='pokefleet_training_v1',sessionKey='pokefleet_training_session_v1';
 let now=Date.now()-120000,reads=0;
 h.options.now=()=>now;h.worker=h.create();
 await h.worker.queue({selection:{accountIds:['1','2','3'],speciesId:111,policy:'iv',perAccount:1},options:{concurrency:1,execution:'rotation',fastTargets:[241],unattended:true}});
 const store=createTrainingBatchStore(h.storage,key),batch=await store.read(),lane=batch.parallel.lanes[0],job=lane.values[key];
 batch.state=job.state='paused';batch.parallel.pool=[];job.selection.accountIds=[];
 lane.values[sessionKey]={cid:'1',phase:'activating',at:now};
 job.accountIssues=[{cid:'1',id:'stuck-session',outcome:'session',reason:'上线结果不确定'}];
 job.readDeferrals=['1','2','3'].map(cid=>({cid,phase:'read',attempt:2,nextAt:cid==='3'?now+30000:now-1,reason:'库存暂时不可用'}));
 await store.save(batch,{[sessionKey]:{parallel:true,owned:[lane.values[sessionKey]]}});
 const inventory=h.api.syncInventory;
 h.api.syncInventory=async(cid,...args)=>{
  if(cid===2){reads++;throw Object.assign(Error('read unavailable'),{status:503});}
  return inventory(cid,...args);
 };
 h.worker=h.create();await h.worker.recover();
 for(let n=0;n<3;n++)await h.worker.tick();
 let status=await h.worker.status();
 assert.equal(reads,1,'the pre-existing retry can run on a genuinely free slot');
 assert.ok(status.accountIssues.some(i=>i.cid==='2'&&i.attempts===2),'retry budget survived transfer');
 assert.deepEqual(h.calls.filter(c=>c[0]==='activate').map(c=>c[1]),[2]);
 now+=35000;
 for(let n=0;n<4;n++)await h.worker.tick();
 status=await h.worker.status();
 assert.equal(status.accountIndex,2);assert.deepEqual(status.recoveries.map(r=>r.credentialId),['1']);
 assert.deepEqual(h.calls.filter(c=>c[0]==='tm').map(c=>c[1]),[3]);
 assert.equal(status.session.owned[0].cid,'1');assert.equal(status.state,'paused');
});
