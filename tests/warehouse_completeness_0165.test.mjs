import assert from 'node:assert/strict';
import test from 'node:test';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {captureFullAccount,initInventoryCapture} from '../extension/lib/inventory_capture.js';
import {clearInventoryIndex,getAccountSnapshot,getMeta,retainStockAfterRead,replaceAccountSnapshot,applyTrainingSnapshot} from '../extension/lib/inventory_db.js';
import {normalizeInventorySnapshot} from '../extension/lib/inventory_normalize.js';
import {readPokemonPages} from '../extension/lib/inventory_pages.js';
import {LpmApi} from '../extension/lib/api.js';

const cid=71,credential={id:cid,label:'warehouse-test'};
const mons=Array.from({length:312},(_,i)=>({pokedex_id:i%2?25:849,pokemon_id:String(9007199254740993n+BigInt(i))}));
const wait=()=>new Promise(r=>setTimeout(r,3));
async function fixture(){
  await clearInventoryIndex();await wait();
  const state={calls:[],count:312,playerReads:0,bagReads:0,box:{pokemon:mons},items:[{item_id:1,count:9}]};
  const api={getPlayer:async()=>{state.playerReads++; return {level:40,pokemon_count:state.count};},
    syncPokemon:async(id,opts)=>{assert.equal(id,cid);state.calls.push(opts.pagePath);return typeof state.box==='function'?state.box(opts.pagePath):state.box;},
    syncInventory:async()=>{state.bagReads++;return {items:state.items};}};
  initInventoryCapture({api,captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
  const run=async()=>{await wait();return captureFullAccount(credential,'run',new AbortController().signal);};
  await run();return {state,run,snapshot:()=>getAccountSnapshot(cid)};
}
test('a short page never erases known individuals or publishes a new rank; an explicit real decrease succeeds',async()=>{
  const {state,run,snapshot}=await fixture();const first=await snapshot();
  assert.equal(state.calls.length,1);
  state.count=undefined;state.box={data:mons.slice(0,60),pagination:{total:312}};state.items=[{item_id:1,count:11}];
  await assert.rejects(run(),/60 \/ 312/);
  const partial=await snapshot();assert.equal(partial.pokemon.length,312);assert.equal(partial.account.capturedAt,first.account.capturedAt);
  assert.match(partial.account.stockWarning,/60 \/ 312/);assert.equal(partial.items[1],11);
  assert.equal((await getMeta('warehouse-rank:'+cid)).stamp,first.account.capturedAt);
  state.box=mons.slice(0,60);state.count=60;await run();const confirmed=await snapshot();
  assert.equal(confirmed.pokemon.length,60);assert.equal(confirmed.account.stockWarning,undefined);
});
test('only mismatches reread a fresh pair, and only once; bag and ranking stay independent', async () => {
  const {state, run, snapshot} = await fixture();
  const before = await snapshot();
  assert.equal(state.playerReads, 1);
  assert.equal(state.calls.length, 1);
  state.count = 279;
  state.box = () => {
    if (state.calls.length === 2) { state.count = 280; return {data:mons.slice(0,280)}; }
    return {data:mons.slice(0,281)};
  };
  await assert.rejects(run(), err => {
    assert.match(err.message, /CID 71.*第一轮：玩家 279 只，清单 280 只；第二轮：玩家 280 只，清单 281 只.*保留上次/);
    assert.ok(!err.captureRetry);
    return true;
  });
  assert.equal((await snapshot()).account.capturedAt, before.account.capturedAt);
  assert.equal(state.calls.length, 3);
  assert.equal(state.playerReads, 3);
  assert.equal(state.bagReads, 2);
  state.box = () => state.calls.length === 4 ? {data:mons.slice(0,279)} : {data:mons.slice(1,281)};
  await run();
  const saved = await snapshot();
  assert.equal(saved.account.pokemonCount, 280);
  assert.equal(saved.account.stockWarning, undefined);
  assert.deepEqual(new Set(saved.pokemon.map(r => r.instanceId)), new Set(mons.slice(1,281).map(r => r.pokemon_id)));
  assert.equal(state.playerReads, 5);
  assert.equal(state.calls.length, 5);
  assert.equal(state.bagReads, 3);
});
test('missing count and persistent zero-list conflict preserve stock; matched zero can clear', async () => {
  const {state, run, snapshot} = await fixture();
  state.box = {success:true, data:[]};
  state.count = undefined;
  await assert.rejects(run(), /缺少有效精灵数量/);
  state.count = 312;
  await assert.rejects(run(), /第二轮：玩家 312 只，清单 0 只/);
  assert.equal((await snapshot()).pokemon.length, 312);
  state.count = 0;
  await run();
  assert.equal((await snapshot()).pokemon.length, 0);
});
test('a first capture with two conflicting counts has no historical snapshot', async () => {
  await clearInventoryIndex(); await wait();
  initInventoryCapture({api:{getPlayer:async()=>({pokemon_count:2}),syncPokemon:async()=>({data:mons.slice(0,1)}),
    syncInventory:async()=>({items:[]})},saveDiagnostic:async()=>{}});
  await assert.rejects(captureFullAccount(credential,'first',new AbortController().signal), /第二轮.*暂无历史快照/);
  assert.equal((await getAccountSnapshot(cid)).account.capturedAt,0);
});
test('broken bag updates only Pokémon, preserves bag time and avoids a spurious item-loss event',async()=>{
  const {state,run,snapshot}=await fixture(),before=await snapshot();
  state.count=60;state.box=mons.slice(0,60);state.items=[{item_id:1,count:3},{item_id:1,count:5}];
  await run();const next=await snapshot();
  assert.equal(next.pokemon.length,60);assert.deepEqual(next.items,before.items);
  assert.equal(next.account.itemsUpdatedAt,before.account.itemsUpdatedAt);assert.match(next.account.itemWarning,/重复/);
  assert.deepEqual(next.collectionRecord.changes.at(-1).items,{});
  state.items=[{item_id:1,count:8}];await run();assert.equal((await snapshot()).account.itemWarning,undefined);
});
test('pages are collected under the same CID and saved as one complete snapshot',async()=>{
  const {state,run,snapshot}=await fixture();state.calls=[];
  state.box=path=>{const page=Number(new URL(path,'https://play.livepokemap.com').searchParams.get('page')||1);
    return {credential_id:cid,data:{storage:{pokemon:mons.slice((page-1)*120,page*120)}},pagination:{total:312,current_page:page,last_page:3}};};
  await run();assert.equal(state.calls.length,3);
  const rows=(await snapshot()).pokemon;assert.deepEqual(new Set(rows.map(r=>r.instanceId)),new Set(mons.map(r=>r.pokemon_id)));
});
test('loops, repeated IDs, changing totals or snapshots, wrong CIDs and foreign continuations are rejected',async()=>{
  const first={data:[mons[0]],pagination:{total:2,next_page:2},snapshot_id:'abc'};
  const cases=[
    {data:[mons[0]],pagination:{total:2}},
    {data:[mons[1]],pagination:{total:3}},
    {data:[mons[1]],snapshot_id:'xyz'},
    {data:[mons[1]],credential_id:cid+1},
    {data:[mons[1]],pagination:{next_page:2}},
    {data:[mons[1]],pagination:{next:'https://example.com/api/game/pokemon'}},
    {data:[mons[1]],pagination:{next:'/api/game/pokemon?credential_id=8&page=3'}}
  ];
  for(const last of cases){let calls=0;await assert.rejects(readPokemonPages(async()=>++calls===1?first:last,cid));assert.equal(calls,2);}
});
test('an unverified training box and a tardy failed read cannot overwrite a confirmed capture',async()=>{
  const {snapshot}=await fixture();const orig=await snapshot();
  const partial=normalizeInventorySnapshot({credential,player:{level:45},pokemon:mons.slice(0,60),inventory:{},capturedAt:Date.now()+10});
  await applyTrainingSnapshot(partial,[]);assert.equal((await snapshot()).pokemon.length,312);
  await assert.rejects(replaceAccountSnapshot(partial,{captureStartedAt:Date.now()}),/完整性/);
  await retainStockAfterRead(credential,orig.account.stockReadStartedAt-1,'old read',null,'old bag');
  const next=await snapshot();assert.equal(next.account.stockWarning,undefined);assert.equal(next.account.itemWarning,undefined);
});
test('wire metadata and bare uint64 individual IDs survive subsequent page requests',async()=>{
 const native=globalThis.fetch,requests=[];
 try{
  globalThis.fetch=async(url,opts)=>{requests.push([url,opts.headers['X-Credential-ID']]);return new Response('{"data":[{"pokemon_id":9007199254740993,"pokedex_id":25}],"pagination":{"total":1}}');};
  const api=new LpmApi();const raw=await api.syncPokemon(cid,{pagePath:'/api/game/pokemon?page=2&sync=true',wireEnvelope:true});
  assert.equal(raw.data[0].pokemon_id,'9007199254740993');assert.equal(raw.pagination.total,1);assert.equal(requests[0][1],String(cid));
 }finally{globalThis.fetch=native;}
});

test('the first partial read saves the bag without inventing an empty Pokémon capture; backup round-trip preserves that distinction',async()=>{
  await clearInventoryIndex();await wait();
  initInventoryCapture({api:{getPlayer:async()=>({level:44}),syncPokemon:async()=>({data:mons.slice(0,60),pagination:{total:312}}),syncInventory:async()=>({items:[{item_id:1,count:12}]})},captureForms:async()=>({}),saveDiagnostic:async()=>{}});
  await assert.rejects(captureFullAccount(credential,'pending',new AbortController().signal),/60 \/ 312/);
  const saved=await getAccountSnapshot(cid);
  assert.equal(saved.account.capturedAt,0);assert.equal(saved.account.pokemonComplete,false);assert.equal(saved.items[1],12);
  await clearInventoryIndex();await replaceAccountSnapshot(saved,{onlyNewer:true});
  const restored=await getAccountSnapshot(cid);assert.equal(restored.account.pokemonComplete,false);assert.equal(restored.items[1],12);
});
test('a slow second page on one CID never holds the other CID or mixes rows',async()=>{
 await clearInventoryIndex();await wait();
 let resume,entered;
 const ready=new Promise(r=>{entered=r;});const blocked=new Promise(r=>{resume=r;});
 initInventoryCapture({api:{getPlayer:async id=>({credential_id:id,level:42,pokemon_count:id===cid?2:1}),
  syncInventory:async()=>({items:[]}),syncPokemon:async(id,{pagePath})=>{
   if(id!==cid)return {credential_id:id,data:[mons[2]]};
   if(!pagePath.includes('page=2'))return {data:[mons[0]],pagination:{total:2,next_page:2}};
   entered();await blocked;return {credential_id:id,data:[mons[1]],pagination:{total:2,has_more:false}};
 }},captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
 const first=captureFullAccount(credential,'parallel',new AbortController().signal);
 await ready;
 try{await captureFullAccount({id:72},'parallel',new AbortController().signal);assert.equal((await getAccountSnapshot(72)).pokemon[0].instanceId,mons[2].pokemon_id);}
 finally{resume();await first;}
 assert.equal((await getAccountSnapshot(cid)).pokemon.length,2);
});

test('waiting on a second count check does not hold another CID', async () => {
  await clearInventoryIndex(); await wait();
  let release, entered, reads = 0;
  const pending = new Promise(r => { release = r; });
  const second = new Promise(r => { entered = r; });
  initInventoryCapture({api:{
    getPlayer:async () => ({pokemon_count:1}),
    syncInventory:async () => ({items:[]}),
    syncPokemon:async id => {
      if (id !== cid) return {data:[mons[2]]};
      if (++reads === 1) return {data:mons.slice(0,2)};
      entered(); await pending; return {data:[mons[1]]};
    }
  },captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
  const signal = new AbortController().signal;
  const slow = captureFullAccount(credential,'parallel',signal);
  await second;
  try {
    await captureFullAccount({id:72},'parallel',signal);
    assert.equal((await getAccountSnapshot(72)).pokemon[0].instanceId, mons[2].pokemon_id);
  } finally { release(); await slow; }
  assert.equal((await getAccountSnapshot(cid)).pokemon[0].instanceId, mons[1].pokemon_id);
});
