let extraConnections=0;globalThis.pfDesktop={call:async()=>{extraConnections++;throw Error('Unexpected extra connection');}};
import assert from 'node:assert/strict';
import * as capture from '../extension/lib/inventory_capture.js';
import { LpmApi, ApiError } from '../extension/lib/api.js';
const data = {};
globalThis.chrome = { storage: { local: {
  get: async key => ({ [key]: structuredClone(data[key]) }),
  set: async obj => Object.assign(data, structuredClone(obj)),
} }, alarms: { create: async () => {}, clear: async () => {} } };
const nativeNow = Date.now; let offset = 0; Date.now = () => nativeNow() + offset;
let checks = 0; const eq = (a,b,msg) => { assert.deepEqual(a,b,msg); checks++; };
let decision, calls, saves, afterRead, fail;
async function setup() {
  await capture.stopInventoryCapture(); await capture.resumeInventoryCapture();
  await capture.configureCapture({ enabled: true, gapMs: 250 });
  offset += 120000;
  decision = { allow: false }; calls = []; saves = []; afterRead = null; fail = null;
  const method = name => async (id, options) => {
    calls.push([name,id]);
    eq(options.backgroundRead, true, 'collector marks low-priority requests');
    eq(options.noAuthRetry, true, 'collector cannot trigger token recovery');
    if (fail) throw fail;
    await afterRead?.(name, id, options);
    if (name === 'getPlayer') return { name: 'Trainer', team: 1, pokemon_count: 2 };
    if (name === 'syncPokemon') return { data: [{ pokedex_id: 25, pokemon_id: '123' }] };
    return { data: { items: [] } };
  };
  capture.initInventoryCapture({ api: {getToken:()=> 'fixture-token',...Object.fromEntries(['getPlayer','syncPokemon','syncInventory'].map(name=>[name,method(name)]))},
    policy: async () => decision, saveSnapshot: async s => saves.push(s), backup: async()=>true, log:async()=>{} });
}
async function queued(ids = [1]) {
  await capture.enqueueInventoryCapture(ids.map(id=>({id,label:'Account'+id,auth_username:'game'+id})), 'fleet-running', { fleetId:'f1', batchNo:1 });
  // Allow the enqueue's fire-and-forget policy check to settle before direct processing.
  await new Promise(r=>setTimeout(r,10)); offset += 3000;
}
try {
  await setup(); await queued();
  await capture.processInventoryQueue(); eq(calls.length,0,'no read during disallowed phase');
  decision = { allow:true }; await capture.processInventoryQueue();
  eq(calls.map(x=>x[0]),['getPlayer','syncPokemon','syncInventory'],'only the three inventory reads');
  eq(saves.length,1,'one complete successful snapshot');
  eq(saves[0].account.stockCountReading,{player:2,listed:1,at:saves[0].capturedAt},'detail view retains both readings');
  eq(saves[0].account.pokemonCount,1,'passive capture counts the returned individuals despite concurrent transfers');

  await setup(); await queued([1,2]); decision={allow:true};
  afterRead=async name=>{if(name==='getPlayer')await capture.stopInventoryCapture();};
  await capture.processInventoryQueue(); eq(calls.length,1,'stop prevents second request'); eq(saves.length,0,'stop keeps old snapshot');
  eq((await capture.enqueueInventoryCapture([3])).queued,0,'stop remains effective for later batches');

  await setup(); await queued(); decision={allow:true};
  afterRead=async name=>{if(name==='getPlayer') capture.observeApiActivity({active:true});};
  await capture.processInventoryQueue(); eq(calls.length,1,'foreground work preempts collection'); eq(saves.length,0,'preempted partial read never saves');
  capture.observeApiActivity({active:false});

  await setup(); await queued(); decision={allow:true};
  afterRead=async name=>{if(name==='getPlayer') decision={allow:false,drop:true};};
  await capture.processInventoryQueue(); eq(calls.length,1,'phase rechecked between reads'); eq(saves.length,0,'phase change prevents partial save');
  await capture.processInventoryQueue(); eq(data.pokefleet_inventory_capture_queue_v1.length,0,'expired batch removed');

  await setup(); await queued([1,2]); decision={allow:true};fail=new ApiError('rate limit',{status:429});
  await capture.processInventoryQueue(); await capture.processInventoryQueue();
  eq(calls.length,1,'429 backs off entire collection queue'); eq(saves.length,0,'failed attempt preserves snapshot');

  await setup(); await queued(); decision={allow:true};
  afterRead=async name=>{if(name==='getPlayer') await capture.configureCapture({enabled:false});};
  await capture.processInventoryQueue(); eq(calls.length,1,'disable auto aborts current auto capture');

  await setup(); await queued();
  capture.onCaptureFleetState({ id:'f1',batchNo:1,phase:'teardown',state:'running' });
  await new Promise(r=>setTimeout(r,10));
  eq(data.pokefleet_inventory_capture_queue_v1.length,0,'teardown removes pending batch');

  await setup(); await capture.stopInventoryCapture();
  const api = new LpmApi(); let activities = [], auth = 0, fetchCount = 0;
  api.setActivityObserver(event=>activities.push(event)); api.setAuthRecoverer(async()=>{auth++;return true;});
  globalThis.fetch = async()=>{fetchCount++;return {ok:false,status:401,json:async()=>({error:{message:'expired'}})};};
  await assert.rejects(api.getPlayer(1,{backgroundRead:true,noAuthRetry:true}), /expired/);
  eq(auth,0,'low-priority API 401 never recovers/replays'); eq(fetchCount,1,'single request only');eq(activities.length,0,'background read is not foreground');
  globalThis.fetch = async()=>({ok:true,json:async()=>({data:{name:'ok'}})});
  await api.getPlayer(1);eq(activities.map(e=>e.active),[true,false],'normal API brackets foreground activity');
  assert.equal(extraConnections,0,'capture/audit must never open a desktop connection');
  console.log(`inventory capture: ${checks} assertions passed`);
} finally { await capture.stopInventoryCapture(); Date.now=nativeNow; }
