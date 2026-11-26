import test from 'node:test';
import assert from 'node:assert/strict';
import {newInventoryRun,inventoryProgress,remainingInventoryIds,runInventorySlice,inventoryCapacity} from '../extension/lib/inventory_run.js';
import {normalizeCompleteInventorySnapshot} from '../extension/lib/inventory_normalize.js';

function simulation({count=100,requested=null,max=54,protectedIds=[],slow=0,fail=0}={}){
  let time=0,reading=0,peak=0,maxSessions=0,persisted;
  const order=[],saved=new Set(),sessions=new Set(),gates=new Map(),controller=new AbortController();
  const run=newInventoryRun('test',Array.from({length:count},(_,i)=>i+1),requested,count,0);
  const io={
    now:()=>time,sliceMs:100000,pollMs:1,signal:controller.signal,check:()=>controller.signal.throwIfAborted(),
    async sleep(){time++;for(const [cid,g] of gates)if(time>=g.until){g.finish();gates.delete(cid);}await new Promise(setImmediate);},
    sessions:async()=>({max_sessions:max,sessions:[...sessions].map(credential_id=>({credential_id,status:'online'}))}),
    protectedIds:async()=>new Set(protectedIds),groupLimit:Infinity,paused:()=>false,
    save:async r=>{persisted=structuredClone(r);},
    wasSaved:async id=>saved.has(id),
    activate:async id=>{assert.ok(persisted.active[id]);sessions.add(id);maxSessions=Math.max(maxSessions,sessions.size);order.push('open '+id);},
    deactivate:async id=>{assert.ok(saved.has(id)||id===fail);sessions.delete(id);},
    isAuth:()=>false,
    capture:async id=>{
      reading++;peak=Math.max(peak,reading);order.push('read '+id);
      try{
        if(id===fail)throw Error('invalid data');
        await new Promise(resolve=>gates.set(id,{until:time+(id===slow?30:3),finish:resolve}));
        assert.ok(!saved.has(id));saved.add(id);order.push('saved '+id);
      }finally{reading--;}
    }
  };
  return {io,run,saved,order,sessions,controller,peak:()=>peak,maxSessions:()=>maxSessions};
}
test('2,817 accounts read 54 at a time, refill before a slow account finishes and release every session',async()=>{
  const h=simulation({count:2817,slow:1});
  assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
  assert.equal(h.peak(),54);assert.equal(h.maxSessions(),54);assert.equal(h.saved.size,2817);
  assert.ok(h.order.indexOf('read 55')<h.order.indexOf('saved 1'));
  assert.equal(h.sessions.size,0);assert.equal(inventoryProgress(h.run).saved,2817);
});
test('fixed concurrency, exclusions, failed detail and frozen-CID retry',async()=>{
  const h=simulation({count:24,requested:7,max:9,protectedIds:[2],fail:13});
  await runInventorySlice(h.run,h.io);
  const p=inventoryProgress(h.run,{details:true});assert.equal(h.peak(),7);assert.equal(p.saved,22);
  assert.equal(p.skipped,1);assert.equal(p.failed,1);assert.match(p.failures[0].reason,/invalid data/);
  assert.deepEqual(remainingInventoryIds(h.run),[13]);assert.ok(!h.order.includes('open 2'));
});
test('available capacity deduplicates protected live accounts and subtracts unrelated sessions',()=>{
  const run=newInventoryRun('x',[9],99,1);
  const status={max_sessions:54,sessions:[{credential_id:1,status:'online'},{credential_id:4,status:'starting'}]};
  assert.equal(inventoryCapacity(run,status,new Set([1,2,3])).allowed,50);
  assert.equal(inventoryCapacity(run,status,new Set([1,2,3]),12).allowed,12);
  assert.throws(()=>inventoryCapacity(run,{max_sessions:54},new Set()),/会话/);
});
test('interrupted after atomic save, resume cleans up the existing session without a duplicate read',async()=>{
  const h=simulation({count:1});h.saved.add(1);h.sessions.add(1);
  h.run.cursor=1;h.run.active[1]={cid:1,stage:'read',next:0,opens:1,reads:1,closes:0};
  assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
  assert.deepEqual(h.order,[]);assert.equal(inventoryProgress(h.run).saved,1);
});
test('slowdown respects Retry-After, then recovers without losing an account',async()=>{
  const h=simulation({count:12,max:4});const original=h.io.capture;let at,firstRetry;
  h.io.capture=async(id,...args)=>{
    if(id===1&&at==null){at=h.io.now();throw Object.assign(Error('slow'),{status:429,retryAfterMs:3200});}
    if(id===1)firstRetry=h.io.now();return original(id,...args);
  };
  assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
  assert.ok(firstRetry-at>=3200);assert.equal(h.saved.size,12);
});
test('stop cancels reads, starts no additional logins and leaves the owned sessions for cleanup',async()=>{
  const h=simulation({count:30,max:6});
  h.io.capture=async()=>{if(!h.controller.signal.aborted) h.controller.abort();h.controller.signal.throwIfAborted();};
  await assert.rejects(runInventorySlice(h.run,h.io),{name:'AbortError'});
  assert.equal(h.sessions.size,6);assert.equal(Object.keys(h.run.active).length,6);
  assert.equal(inventoryProgress(h.run).saved,0);assert.equal(h.order.filter(x=>x.startsWith('open')).length,6);
});
test('empty inventories require explicit lists, missing or inconsistent inventories keep the old snapshot',()=>{
  const d={credential:{id:7},player:{name:'P',pokemon_count:0},pokemon:{pokemon:[]},inventory:{items:{}}};
  assert.equal(normalizeCompleteInventorySnapshot(d).account.pokemonComplete,true);
  for(const change of [{player:{}},{pokemon:{}},{inventory:{success:true}},{player:{name:'P',pokemon_count:1}},{inventory:{items:[{id:1}]}}])
    assert.throws(()=>normalizeCompleteInventorySnapshot({...d,...change}),err=>err.captureRetry===true);
});
