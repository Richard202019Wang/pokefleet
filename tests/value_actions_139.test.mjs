import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeMatches} from '../extension/inventory/match-summary.js';
import {compilePicker} from '../extension/inventory/cultivation-picker.js';
import {inviteWindow,labelDirectoryCheck,inviteReceipts,valueActionPage} from '../extension/lib/invite_capacity.js';
import {sendValueInvites,numberedLabels,listedLabels} from '../extension/lib/value_actions.js';
import {createTrainingSessions} from '../extension/lib/training_sessions.js';
import {mapConcurrent} from '../extension/lib/util.js';
import {resourceOfWorker,blocksSessionSchedule} from '../extension/lib/operation_lock.js';

test('overlapping categories include unscored rules, unique totals and owners across pages',()=>{
 const rules=[{name:'背景闪',form:'',card:true,shiny:true,pool:'any',min:1},{name:'极巨闪',form:'dmax',card:false,shiny:true,pool:'any',min:2}];
 const evaluate=compilePicker(rules,new Map(),[false,true],[1,7]);
 const rows=[{id:'a',complete:true,...evaluate([[484,'dmax',1,1,0,20],[483,'normal',1,1,0,20]])},
   {id:'b',complete:false,...evaluate([[484,'dmax',1,1,0,1]])},undefined];
 const {groups,known,incomplete,unique}=summarizeMatches(rows,rules.map(r=>r.name));
 assert.equal(known,2);assert.equal(incomplete,1);assert.equal(unique,41);
 assert.deepEqual(groups.map(g=>[g.accounts,g.quantity]),[[2,41],[1,20]]);
 assert.deepEqual(groups[0].species.get(484).owners,[{id:'a',count:20},{id:'b',count:1}]);
 assert.equal(summarizeMatches([rows[0]],['a','b']).unique,40);
});
test('metadata rename accepts all existing credentials and preserves the preview CID',()=>{
 const creds=[{id:7,account_status:'banned'},{id:8,account_status:'ok'}],items=[{id:8},{id:7}];
 assert.equal(valueActionPage('valueLabel'),'popup/popup.html');assert.equal(valueActionPage('valueInvite'),'inventory/dashboard.html');
 assert.equal(valueActionPage('unknown'),null);
 assert.doesNotThrow(()=>labelDirectoryCheck('valueLabel',items,creds));
 assert.throws(()=>labelDirectoryCheck('valueLabel',[{id:9}],creds),/不在/);
 assert.throws(()=>labelDirectoryCheck('valueInvite',items,creds),/状态/);
 assert.equal(resourceOfWorker('valueLabel'),'account');assert.equal(blocksSessionSchedule({worker:'valueLabel',state:'running'}),false);
 assert.deepEqual(numberedLabels(items,'A',1,2),[{id:8,label:'A01'},{id:7,label:'A02'}]);
 assert.deepEqual(listedLabels(items,'first\nsecond\n'),[{id:8,label:'first'},{id:7,label:'second'}]);
});
test('auto/fixed fanout obeys LPM, overlapping reservations and already online recipients',()=>{
 const items=Array.from({length:100},(_,i)=>({id:3+i})),s={max_sessions:54,sessions:[{credential_id:1,status:'online'}]};
 assert.equal(inviteWindow(items,0,null,s,new Set([1,2])).width,52);
 assert.equal(inviteWindow(items,0,7,s,new Set([1,2])).width,7);
 assert.equal(inviteWindow(items,0,1000,s,new Set([1,2])).width,52);
 assert.equal(inviteWindow(items,0,4,{max_sessions:1,sessions:s.sessions},new Set()).width,0);
 assert.equal(inviteWindow([{id:1}],0,4,{max_sessions:1,sessions:s.sessions},new Set([1])).width,1);
});
test('54 independent CID sessions run concurrently, keep borrowed sessions and deduplicate per code',async()=>{
 const storageData={},storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(storageData[k])])),set:async values=>Object.assign(storageData,structuredClone(values))};
 const live=new Set([1]),calls=[],active=new Set(),codes=['123456789012','987654321012'];let peak=0;
 const api={listTasks:async()=>[],sessionStatus:async()=>({max_sessions:54,sessions:[...live].map(credential_id=>({credential_id,status:'online'}))}),
   activate:async id=>{live.add(id);},deactivate:async id=>{assert.notEqual(id,1);live.delete(id);},
   request:async(path,{credentialId,body})=>{
     assert.ok(!active.has(credentialId));active.add(credentialId);peak=Math.max(peak,active.size);
     calls.push([credentialId,body.friend_code]);await new Promise(setImmediate);active.delete(credentialId);return {result:'SUCCESS'};}};
 const ids=Array.from({length:54},(_,i)=>i+1);
 const run=id=>sendValueInvites({id,codes,jobId:'x'},{api,storage,check:async()=>{},sessions:createTrainingSessions({api,storage,sessionKey:'invite-'+id})});
 const results=await mapConcurrent(ids,54,run);assert.ok(results.every(r=>r.ok));assert.equal(peak,54);assert.deepEqual([...live],[1]);
 await run(2);assert.equal(calls.length,108);
 assert.deepEqual(await inviteReceipts({id:'x',friendCodes:codes},ids,storage),{inviteConfirmed:108,inviteUnknown:0,inviteExisting:0});
 assert.equal((await inviteReceipts({id:'y',friendCodes:codes},ids,storage)).inviteExisting,108);
});
