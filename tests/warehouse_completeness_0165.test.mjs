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
  const state={calls:[],count:312,playerReads:0,box:{pokemon:mons},items:[{item_id:1,count:9}]};
  const api={getPlayer:async()=>{state.playerReads++; return {level:40,pokemon_count:state.count};},
    syncPokemon:async(id,opts)=>{assert.equal(id,cid);state.calls.push(opts.pagePath);return typeof state.box==='function'?state.box(opts.pagePath):state.box;},
    syncInventory:async()=>({items:state.items})};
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
test('a live count can drift in either direction or be absent without rereading player or box', async () => {
  const {state, run, snapshot} = await fixture();
  const rows = mons.slice(0, 280);
  state.box = {success:true, data:rows};
  for (const count of [279, 307, undefined]) {
    state.count = count;
    const previousReads = state.playerReads, previousPages = state.calls.length;
    await run();
    const saved = await snapshot();
    assert.equal(state.playerReads, previousReads + 1);
    assert.equal(state.calls.length, previousPages + 1);
    assert.equal(saved.account.pokemonCount, rows.length);
    assert.equal(saved.account.pokemonComplete, true);
    assert.deepEqual(new Set(saved.pokemon.map(row => row.instanceId)), new Set(rows.map(row => row.pokemon_id)));
  }
});
test('an unexplained empty list retains stock, and an explicit end marker confirms zero', async () => {
  const {state, run, snapshot} = await fixture();
  state.box = {success:true, data:[]};
  for (const count of [312, undefined]) {
    state.count = count;
    await assert.rejects(run(), /清单为空/);
    assert.equal((await snapshot()).pokemon.length, 312);
  }
  state.box = {pokemon:[], pagination:{has_more:false}};
  await run();
  assert.equal((await snapshot()).pokemon.length, 0);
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
