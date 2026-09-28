import test from 'node:test';import assert from 'node:assert/strict';import {renameDiagnostic} from '../extension/lib/rename_recovery.js';
test('diagnostic places bounded pending/session evidence ahead of large result history',()=>{
 const q={state:'review',rows:Array.from({length:8563},(_,i)=>({cid:i,username:'user'+i,status:i===8500?'checking':'success'})),pendingRequests:[{cid:8500,candidate:'TargetName'}],session:{owned:[{cid:'8500',phase:'online'}]}};
 const d=renameDiagnostic(q),text=JSON.stringify(d,null,2);assert.equal(d.counts.success,8562);assert.equal(d.blockers.length,2);assert.equal(d.issues[0].username,'user8500');assert.ok(Buffer.byteLength(text)<10000);assert.ok(text.indexOf('pendingRequests')<text.indexOf('counts'));assert.equal(JSON.parse(text).totalRows,8563);
});
