import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskHub,moduleIssues,issueKind} from '../extension/lib/task_hub.js';

const status={max_sessions:10,sessions:[{credential_id:1,status:'active'},{credential_id:3,status:'offline'},{credential_id:4,status:'closing'}]};
const deps=()=>({authenticated:()=>true,protectedIds:async()=>new Set([1,2]),sessionStatus:async()=>status,
 fleets:async()=>[],jobs:async()=>[],readers:{}});
test('a 5,400-account pool does not count as online or cross the bridge. Read details on demand',async()=>{
 let detailReads=0,reads=0,now=1;
 const hub=createTaskHub({...deps(),now:()=>now,
  sessionStatus:async()=>{reads++;return status;},
  fleets:async()=>[{id:'default',fleet:{id:'x',group:{name:'普通轮换'},state:'running',phase:'refill',
    avoidance:{waiting:2,resumed:3,ids:[111,112]},cfg:{poolIds:Array.from({length:5400},(_,n)=>n+1),reserve:1,anchorIds:[2,5]},
    refill:{active:{'3':{stage:'connecting',cid:3},'4':{stage:'stopping',cid:4}}},
    insights:{results:{a:{cid:9,outcome:'failed',offlineConfirmed:true,reason:'登录失败 token=TOP_SECRET'}}}}}],
  jobs:async()=>[{kind:'import',state:'error',failed:1,items:['TOP_SECRET'],message:'TOP_SECRET'}],
  readers:{training:async()=>{detailReads++;return {accountIssues:[{cid:9,reason:'背包已满',intent:'TOP_SECRET'}]};}}
 });
 const [one,second]=await Promise.all([hub.read(),hub.read()]);
 assert.deepEqual(one,second);assert.equal(reads,1);assert.equal(detailReads,0);
 assert.equal(one.fleets[0].total,5400);assert.equal(one.fleets[0].waiting,2);assert.equal(one.fleets[0].resumed,3);
 assert.deepEqual(one.closing,[4]);assert.deepEqual(one.capacity,{online:2,max:10,free:4,at:1});
 assert.deepEqual(one.issues,[]);assert.ok(JSON.stringify(one).length<1500);
 now+=5000;
 const data=await hub.read({details:true});assert.equal(reads,1);assert.equal(detailReads,1);
 assert.equal(data.issues.length,3);assert.equal(data.issues[0].replay,false);
 assert.equal(data.issues.find(r=>r.kind==='training').category,'背包已满');
 assert.ok(!JSON.stringify(data).includes('TOP_SECRET'));
 now+=20000;await hub.read();assert.equal(reads,2);
 hub.observe(status);await hub.read();assert.equal(reads,2);
 hub.clear();await hub.read();assert.equal(reads,3);
});
test('partial data is visible and does not silently imply free slots',async()=>{
 const hub=createTaskHub({...deps(),sessionStatus:async()=>({max_sessions:50,sessions:[{}]}),
  readers:{purchase:async()=>{throw Error('TOP_SECRET');},rename:async()=>({rows:[{cid:2,status:'failed',message:'请求过快'}]})}});
 const data=await hub.read({details:true});assert.equal(data.capacity,null);assert.ok(data.warnings.length);
 assert.equal(data.issues[0].category,'限流');assert.ok(!JSON.stringify(data).includes('TOP_SECRET'));
});
test('cache clear prevents a late read from another login replacing the new result',async()=>{
 let resolve,reads=0;
 const hub=createTaskHub({...deps(),sessionStatus:()=>++reads===1?new Promise(r=>{resolve=r;}):Promise.resolve(status)});
 const prior=hub.read();
 hub.clear();await hub.read();resolve({max_sessions:55,sessions:[]});
 assert.equal((await prior).capacity,null);assert.equal((await hub.read()).capacity.max,10);
});
test('offer follow-up only for terminal, verified-offline failures, never a queued retry or a special task',async()=>{
 const fleet={id:'r',state:'done',cfg:{poolIds:[1,2,3,4]},insights:{results:{
  a:{cid:1,outcome:'failed',offlineConfirmed:true},b:{cid:2,outcome:'timeout',retryQueued:true,offlineConfirmed:true},
  c:{cid:3,outcome:'failed',offlineConfirmed:false},d:{cid:4,outcome:'unknown',offlineConfirmed:true}}}};
 const hub=createTaskHub({...deps(),fleets:async()=>[{id:'g1',fleet}]});
 const read=async()=>(await hub.read({details:true})).issues;
 const rows=await read();
 assert.deepEqual(rows.map(r=>[r.cid,r.replay]),[[1,true],[3,false],[4,false]]);
 assert.equal(rows[1].category,'下线待确认');assert.equal(rows[0].groupId,'g1');
 fleet.cfg.taskTypes=['friend_manager'];assert.equal((await read()).some(r=>r.replay),false);
 fleet.cfg.taskTypes=[];fleet.cfg.refill={sparringWinner:44};assert.equal((await read()).some(r=>r.replay),false);
});
test('separate rejected gifts from ambiguous writes and confirmed interactions',()=>{
 const rows=moduleIssues('dailyGifts',{interactionFirst:true,rows:[
  {mainId:56,receipt:'rejected',giftOutcome:'skipped',message:'同一礼物已有操作记录'},
  {mainId:555,giftOutcome:'rejected',message:'429 Too many requests'},
  {mainId:560,giftOutcome:'interacted',receipt:'rejected'},{mainId:561,giftOutcome:'unknown'},
  {mainId:562,giftOutcome:'empty'},{mainId:563,giftOutcome:'remaining'}]});
 assert.deepEqual(rows.map(r=>[r.cid,r.giftFilter]),[[56,'rejected'],[555,'rejected'],[561,'unknown'],[563,'unknown']]);
 assert.equal(rows[1].category,'限流');
 assert.equal(issueKind('unknown','背包已满'),'背包已满');
 assert.equal(moduleIssues('purchase',{rows:[{cid:5,state:'insufficient',reason:'还差 20 金币'}]})[0].category,'金币不足');
 assert.equal(moduleIssues('capture',{results:{12:{kind:'occupied',reason:'已有其他会话'},13:'saved'}})[0].cid,12);
});
