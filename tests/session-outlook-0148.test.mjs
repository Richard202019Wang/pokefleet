import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOutlook,forecast} from '../extension/lib/session_outlook.js';
const at=Date.parse('2026-11-27T08:00:00Z');
const session=(n,status='active')=>({credential_id:n,status});
const example=(changes={})=>buildOutlook({at,status:{max_sessions:54,sessions:[]},...changes});
const trial=(m,n,offset=0,extra={})=>forecast(m,{time:at+offset,count:n,...extra});

test('replacing a retained account preserves 50 slots if the old one went offline; shows its live CID if still present',()=>{
  const protectedIds=[1,2,3,5],args={protectedIds,status:{max_sessions:54,sessions:[session(1),session('1'),session(2),session(4,'disconnected')]}};
  const m=example(args);assert.equal(m.available,50);assert.equal(m.online,2);assert.equal(m.rows.length,4);assert.equal(trial(m,50).low,50);
  args.status.sessions.push(session(4));const old=example(args);assert.equal(old.available,49);assert.equal(old.rows.find(r=>r.cid===4).retained,false);
});
test('closing, reserved, activating and duplicate CIDs reflect actual observations, never thousands of frozen IDs',()=>{
  const m=example({status:{max_sessions:54,sessions:[session(1),session(2),session(3)]},protectedIds:[1],
    fleets:[{id:'default',fleet:{id:'f',state:'stopped',phase:'teardown',batch:{activated:[1,2],ids:[1,2]},cfg:{anchorIds:[1],poolIds:Array.from({length:2000},(_,i)=>i+10)}}}],
    sessionLogs:{pokefleet_training_session_v1:{owned:[{cid:3,phase:'closing'},{cid:4,phase:'activating'}]}}});
  assert.equal(m.rows.length,4);assert.equal(m.available,50);
  assert.equal(m.rows.find(r=>r.cid===2).closing,true);assert.equal(m.rows.find(r=>r.cid===3).closing,true);
  assert.equal(m.rows.find(r=>r.cid===1).owners.includes('默认组 · 固定大号'),true);
});
test('global headroom, fixed groups, parallel demand and after-release unknowns',()=>{
  const m=example({status:{max_sessions:'54',sessions:Array.from({length:46},(_,i)=>session(i+1))}});
  assert.deepEqual(trial(m,12),{low:8,high:8,possible:[],shortLow:4,shortHigh:4});
  assert.equal(trial(m,12,3600000).low,8); // unattributed sessions cannot be assumed released
  const fixed=example({catalog:[{id:'default',name:'A',slots:12},{id:'other',name:'B',slots:38}],protectedIds:[1,2,3,4]});
  assert.equal(trial(fixed,20).high,12);
  assert.equal(trial(fixed,20,0,{groupId:'other'}).high,38);
});
test('sequential appointments use peak and not sum, excludes itself, honors pause, reads frozen request and deadlines',()=>{
  const item=(n,when)=>({id:'r'+n,name:'r'+n,mode:'time',at:at+when,enabled:true,status:'pending',cfg:{batchSize:n,poolIds:[]}});
  const queue={items:[item(30,500000),item(20,600000),{...item(54,-120000),missed:'skip'}]};
  const m=example({queue});assert.deepEqual(trial(m,54,3600000),{low:24,high:54,possible:['r30','r20'],shortLow:0,shortHigh:30});
  assert.equal(trial(m,20,540000,{skipId:'r30'}).low,54);assert.equal(trial(example({queue:{...queue,paused:true}}),54,3600000).low,54);
});
test('empty slots reserved by active group do not become free seats, missing capacity errors, forecast read only',()=>{
  const m=example({fleets:[{id:'default',fleet:{id:'f',state:'running',phase:'connect',cfg:{reserve:4,batchSize:10,poolIds:[1,2]}}}]});
  assert.equal(m.available,50);assert.equal(trial(m,50).low,50);
  const before=structuredClone(m);trial(m,10,3600000);assert.deepEqual(m,before);
  assert.throws(()=>example({status:{max_sessions:54}}));assert.throws(()=>example({status:{max_sessions:0,sessions:[]}}));
  assert.throws(()=>example({status:{max_sessions:54,sessions:[{status:'online'}]}}));assert.throws(()=>trial(m,0));
});
test('pending default reservation keeps other groups in the peak estimate, running group never lends its fixed quota',()=>{
  const m=example({protectedIds:[1,2,3,4],status:{max_sessions:54,sessions:Array.from({length:30},(_,i)=>session(i+5))},
    catalog:[{id:'default',name:'A',slots:20},{id:'other',name:'B',slots:30}],
    fleets:[{id:'other',fleet:{state:'running',phase:'soak',cfg:{batchSize:30},batch:{activated:Array.from({length:30},(_,i)=>i+5)}}}],
    queue:{items:[{id:'scheduled',name:'预约 A',mode:'time',at:at+600000,enabled:true,status:'pending',cfg:{batchSize:18}}]}});
  const res=trial(m,5,3600000);assert.equal(res.low,2);assert.equal(res.high,20);
  const paused=structuredClone(m);paused.pauseAfter=true;paused.reservations.unshift({id:'active',status:'running',groupId:'default',name:'先前的预约'});
  assert.equal(trial(paused,5,3600000).low,20);assert.deepEqual(trial(paused,5,3600000).possible,[]);
});
test('refill/collection positions reserved before LPM reports arrival are shown once, old results add no seats',()=>{
  const f={id:'rf',state:'running',phase:'refill',cfg:{refill:{enabled:true,concurrency:3},inventoryStream:true},refill:{active:{7:{cid:7,stage:'connecting'}}}};
  const m=example({fleets:[{id:'default',fleet:f}],inventory:{id:'rf',active:{8:{cid:8,stage:'login'},7:{cid:7,stage:'opening'}}}});
  assert.deepEqual(m.rows.map(r=>r.cid).sort(),[7,8]);assert.equal(m.online,0);assert.equal(m.available,52);
});
