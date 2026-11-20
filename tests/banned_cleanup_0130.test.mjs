import test from 'node:test';
import assert from 'node:assert/strict';
import {createBannedCleanup,bannedCredential} from '../extension/lib/banned_cleanup.js';
const wait=()=>new Promise(r=>setTimeout(r,0));
function setup(){
 let rows=[{id:1,name:'a'},{id:2,name:'b'},{id:3,name:'c',blocked:true}],owner='login';
 const calls=[];let remove=async()=>({status:'deleted'});
 const worker=createBannedCleanup({login:()=>owner,snapshot:async()=>rows,
  remove:async(r,guard)=>{guard();calls.push(r.id);return remove(r);},delay:wait});
 return {worker,calls,setRows:v=>rows=v,setOwner:v=>owner=v,setRemove:v=>remove=v};
}
test('only explicit bans qualify',()=>{
 for(const x of ['banned','BANNED'])assert.equal(bannedCredential({account_status:x}),true);
 for(const x of [undefined,'suspended','warned','error','not_banned','ok'])assert.equal(bannedCredential({account_status:x}),false);
});
test('deletes only previewed, still eligible identities and never accepts a replay',async()=>{
 const f=setup(),p=await f.worker.preview();assert.equal(p.total,2);assert.equal(p.skipped,1);
 f.setRows([{id:1,name:'a'},{id:2,name:'new'},{id:4,name:'imported'}]);
 f.worker.start(p.token);assert.throws(()=>f.worker.start(p.token));
 while(f.worker.status().state==='running')await wait();
 assert.deepEqual(f.calls,[1]);assert.equal(f.worker.status().deleted,1);assert.equal(f.worker.status().skipped,1);
});
test('ambiguous acknowledgement and throttling stop subsequent deletions',async()=>{
 for(const method of [async()=>({}),async()=>{throw Object.assign(Error('slow down'),{status:429});}]){
  const f=setup();f.setRemove(method);f.worker.start((await f.worker.preview()).token);await wait();
  assert.equal(f.worker.status().state,'stopped');assert.equal(f.worker.status().deleted,0);assert.deepEqual(f.calls,[1]);
 }
});
test('manual stop permits an in-flight reply only; a changed login invalidates a preview',async()=>{
 const f=setup();let done;f.setRemove(()=>new Promise(r=>done=r));f.worker.start((await f.worker.preview()).token);
 await wait();f.worker.stop();done({status:'deleted'});while(f.worker.status().state==='running')await wait();assert.deepEqual(f.calls,[1]);
 const p=await f.worker.preview();f.setOwner('other');assert.throws(()=>f.worker.start(p.token));
});
