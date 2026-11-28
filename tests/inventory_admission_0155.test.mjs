import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as fleet from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';
import * as operationLock from '../extension/lib/operation_lock.js';
import {remainingInventoryIds,INVENTORY_RUN_KEY} from '../extension/lib/inventory_run.js';
import {sortAccountCredentials} from '../extension/lib/account_selection.js';

// Run the shipped message handler with the real Fleet scheduler and session lock.
// Only the LPM transport, worker storage, alarms and clock are substituted.
const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
const start=source.indexOf('  async startInventoryOnly('),end=source.indexOf('  async captureOnlineInventory(',start);
assert.ok(start>=0&&end>start);
const bindHandler=new Function('api','fleet','operationLock','checkRenameAvailability','restoreToken','getMeta',
  'remainingInventoryIds','INVENTORY_RUN_KEY','sortAccountCredentials','keep','return ({'+source.slice(start,end)+'}).startInventoryOnly');
const gate=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function setup(t,{max=4}={}){
  const oldChrome=globalThis.chrome,oldTimer=globalThis.setTimeout,oldNow=Date.now;
  let now=oldNow(),journal;
  Date.now=()=>now;
  globalThis.setTimeout=(callback,ms,...args)=>oldTimer(()=>{now+=Number(ms)||0;callback(...args);},0);
  t.after(()=>{globalThis.setTimeout=oldTimer;Date.now=oldNow;globalThis.chrome=oldChrome;});
  const data={pokefleet_keep_ids:[4]},alarms=new Map(),calls=[],live=new Set([99,1,4]);
  const asList=keys=>Array.isArray(keys)?keys:[keys];
  const local={
    get:async keys=>Object.fromEntries(asList(keys).map(key=>[key,structuredClone(data[key])])),
    set:async obj=>Object.assign(data,structuredClone(obj)),
    remove:async keys=>{for(const key of asList(keys))delete data[key];}
  };
  globalThis.chrome={storage:{local},alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),get:async k=>alarms.get(k)},runtime:{sendMessage:async()=>{}}};
  fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const h={calls,live,data,journal:()=>journal};
  const api={
    listCredentials:async()=>[1,2,3,4].map(id=>({id,label:'账号'+id})),
    sessionStatus:async()=>({max_sessions:max,sessions:[...live].map(id=>({credential_id:id,status:'online'}))}),
    activate:async(id,opts)=>{
      opts?.beforeSend?.();calls.push(['open',id]);
      if(h.open)return h.open(id);
      assert.ok(!live.has(id));assert.ok(live.size<max);
      live.add(id);
    },
    deactivate:async(id,opts)=>{opts?.beforeSend?.();calls.push(['close',id]);live.delete(id);},
    listTasks:async()=>{calls.push(['listTasks']);return [{id:77,credential_id:1,status:'running'}];},
    stopTask:async id=>calls.push(['stopTask',id]),untether:async id=>calls.push(['untether',id])
  };
  const noop=async()=>{};
  const store={
    save:async r=>{journal=structuredClone(r);await h.onSave?.(r);},read:async()=>structuredClone(journal),
    capture:async c=>{calls.push(['read',c.id]);},publish:noop,wasSaved:async()=>false
  };
  fleet.initFleet({api,inventoryStore:store,restoreToken:noop,log:noop,emit:()=>{},startHeartbeat:()=>null,
    stopHeartbeat:()=>{},classifyFailure:e=>({kind:e.status===401?'auth':'unknown',message:e.message}),
    acquireOperation:operationLock.acquireOperation,releaseOperation:operationLock.releaseOperation,renewOperation:operationLock.renewOperation});
  h.start=bindHandler(api,fleet,operationLock,noop,noop,store.read,remainingInventoryIds,INVENTORY_RUN_KEY,sortAccountCredentials,keep);
  return h;
}

test('public start and retry use free slots around occupied and protected CIDs, while a competing operation still blocks admission',async t=>{
  const h=setup(t);
  await operationLock.acquireOperation({owner:'training',label:'培养',kind:'training'});
  await assert.rejects(h.start({start:1,end:4}),/培养/);
  assert.deepEqual(h.calls,[]);
  await operationLock.releaseOperation('training');
  await h.start({start:1,end:4,concurrency:4});
  await fleet.advanceFleet();
  const first=h.journal();
  assert.equal(first.state,'done');
  assert.equal(first.results[1].kind,'occupied');
  assert.equal(first.results[2],'saved');assert.equal(first.results[3],'saved');
  assert.deepEqual(remainingInventoryIds(first),[1]);
  assert.deepEqual(h.calls,[['open',2],['read',2],['close',2],['open',3],['read',3],['close',3]]);
  h.calls.length=0;
  await h.start({retryRunId:first.id});await fleet.advanceFleet();
  const second=h.journal();assert.deepEqual(remainingInventoryIds(second),[1]);assert.deepEqual(h.calls,[]);
  h.live.delete(1);
  await h.start({retryRunId:second.id});await fleet.advanceFleet();
  assert.deepEqual(remainingInventoryIds(h.journal()),[]);
  assert.deepEqual(h.calls,[['open',1],['read',1],['close',1]]);
  assert.deepEqual([...h.live].sort(),[4,99]);
});

test('a full LPM waits without issuing writes and resumes after another session leaves',async t=>{
  const h=setup(t,{max:3});await h.start({start:2,end:2});await fleet.advanceFleet();
  assert.equal((await fleet.getRawFleet()).state,'waiting');assert.deepEqual(h.calls,[]);
  h.live.delete(99);await fleet.advanceFleet();
  assert.equal(h.journal().state,'done');assert.equal(h.journal().results[2],'saved');
  assert.deepEqual([...h.live],[1,4]);
});

test('stop joins in-flight opens, keeps a concurrently rejected CID external, and only disconnects its own account',async t=>{
  const h=setup(t,{max:6}),entered=gate(),accepted=gate(),reply=gate();
  h.open=async id=>{
    if(id===2){entered.resolve();return reply.promise;}
    h.live.add(id);accepted.resolve();
  };
  await h.start({start:1,end:4});
  const advance=fleet.advanceFleet();await Promise.all([entered.promise,accepted.promise]);
  const stopping=fleet.stopFleet();h.live.add(2);
  reply.reject(Object.assign(Error('throttled'),{status:429}));
  assert.equal((await stopping).pending,false);await advance;
  assert.deepEqual(h.calls.filter(([op])=>op!=='open'),[['close',3]]);
  assert.equal(h.journal().state,'stopped');
  assert.deepEqual([...h.live].sort(),[1,2,4,99]);
  assert.deepEqual(remainingInventoryIds(h.journal()),[1,2,3]);
});

test('stop after the write-ahead checkpoint releases no session if its activation was never sent',async t=>{
  const h=setup(t),parked=gate(),release=gate();
  h.onSave=async run=>{if(run.active[2]?.stage==='opening'){h.onSave=null;parked.resolve();await release.promise;}};
  await h.start({start:2,end:2});
  const advance=fleet.advanceFleet();await parked.promise;
  const stopping=fleet.stopFleet();h.live.add(2);release.resolve();
  assert.equal((await stopping).pending,false);await advance;
  assert.equal(h.journal().state,'stopped');assert.deepEqual(h.calls,[]);
  assert.deepEqual([...h.live].sort(),[1,2,4,99]);
});

test('cold worker resumes or stops an ambiguous activation without borrowing its live CID',async t=>{
  for(const mode of ['resume','stop']){
    await t.test(mode,async child=>{
      const h=setup(child);await h.start({start:2,end:2});
      const j=h.journal();
      j.cursor=1;j.active[2]={cid:2,stage:'opening',opens:1,reads:0,closes:0,next:0,waitUntil:Date.now()+25000};
      h.live.add(2);
      const saved=h.data.pokefleet_fleet;
      saved.batch.ids=[1,2,4,99];saved.batch.activated=[1,2,4,99];
      if(mode==='stop')saved.state='stopped';
      fleet.resetFleetCacheForTests();await fleet.advanceFleet();
      assert.deepEqual(h.calls,[]);
      assert.deepEqual([...h.live].sort(),[1,2,4,99]);
      assert.equal(h.journal().results[2].kind,'occupied');
      assert.deepEqual(remainingInventoryIds(h.journal()),[2]);
    });
  }
});
