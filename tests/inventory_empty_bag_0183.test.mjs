import test from 'node:test';
import assert from 'node:assert/strict';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import { captureFullAccount, initInventoryCapture } from '../extension/lib/inventory_capture.js';
import { applyTrainingSnapshot, clearInventoryIndex, getAccountSnapshot, inventoryStats, replaceAccountSnapshot,
  retainStockAfterRead, updateAccountItems } from '../extension/lib/inventory_db.js';
import { normalizeInventorySnapshot } from '../extension/lib/inventory_normalize.js';
import { inventoryStatusText } from '../extension/ui/inventory-status.js';
import { heldCount } from '../extension/inventory/item-finder.js';

const profile = id => ({id, label:'账号'+id});
const inventory = (count = 12) => ({items:[{item_id:1301,count}]});
const empty = {items:[]};
const seed = (cid, capturedAt = 1) => normalizeInventorySnapshot({credential:profile(cid),player:{pokemon_count:1},
  pokemon:[{id:'999',pokedex_id:25}],inventory:inventory(),capturedAt});

async function fixture(id, replies, {player = {}, stocked = true, abort = false} = {}) {
  if (stocked) await replaceAccountSnapshot(seed(id));
  const reads = [], backups = [], reports = [], cancel = new AbortController();
  initInventoryCapture({api:{
    getPlayer:async()=>({pokemon_count:0,...player}),
    syncPokemon:async()=>[],
    syncInventory:async (requested,options)=>{
      reads.push({requested,cache:options.cache});
      const response = replies[reads.length - 1];
      if (abort && reads.length === 2) cancel.abort();
      if (response instanceof Error) throw response;
      return response;
    }
  },captureForms:async()=>({}),backup:async snapshot=>backups.push(snapshot),
  saveDiagnostic:async (number,diagnostic)=>reports.push(diagnostic)});
  return {read:()=>captureFullAccount(profile(id),'fixture',cancel.signal), reads, backups, reports,
    snapshot:()=>getAccountSnapshot(id)};
}

test('an unexpected empty bag rereads that CID once, using a fresh request and the verified replacement in backups',async()=>{
  const run = await fixture(1,[empty,inventory(7)]);
  await run.read();
  assert.deepEqual(run.reads,[{requested:1,cache:'no-store'},{requested:1,cache:'no-store'}]);
  const saved = await run.snapshot();
  assert.equal(saved.account.rareCandy,7);
  assert.equal(saved.account.itemWarning,undefined);
  assert.equal(saved.pokemon.length,0);
  assert.equal(run.reports[0].bagRechecked,true);
  assert.equal(run.backups[0].items[1301],7);
  assert.equal(heldCount(saved.account,'1301'),7);
});

test('a second unresolved empty, failed or foreign reply preserves old counts, bag timestamp, backup and marks the item search pending',async()=>{
  let id = 10;
  for (const reply of [empty,{items:[{item_id:1301,count:0}]},Error('网络读取失败'),{...inventory(100),credential_id:999},
    {data:{inventory:{credentialId:999,item_count:0,items:[]}}}]) {
    const run = await fixture(id++,[empty,reply]);
    await run.read();
    const saved = await run.snapshot();
    assert.equal(run.reads.length,2);
    assert.ok(saved.account.itemWarning);
    assert.equal(heldCount(saved.account,'1301'),null);
    assert.equal(saved.account.itemsUpdatedAt,1);
    assert.equal(saved.account.rareCandy,12);
    assert.equal(saved.pokemon.length,0);
    assert.equal(run.backups[0].items[1301],12);
    assert.deepEqual(saved.collectionRecord.changes.at(-1).items,{});
  }
});

test('only valid, noncontradictory item totals authorize a transition to zero',async()=>{
  let id = 20;
  for (const item_count of [false,[],{},' ',0.05,-1,'9007199254740992','not ready',42]) {
    const run = await fixture(id++,[empty,empty],{player:{item_count}});
    await run.read();
    const {account} = await run.snapshot();
    assert.equal(run.reads.length,2);
    assert.equal(account.rareCandy,12);
    assert.ok(account.itemWarning);
  }
  const conflict = await fixture(30,[{...empty,item_count:0},{...empty,item_count:0}],{player:{item_count:12}});
  await conflict.read();
  assert.equal((await conflict.snapshot()).account.rareCandy,12);
  const exact = await fixture(31,[{...empty,total_items:'0'}]);
  await exact.read();
  assert.equal(exact.reads.length,1);
  assert.equal((await exact.snapshot()).account.rareCandy,0);
  const confirmed = await fixture(32,[empty,{...empty,total_items:0}]);
  await confirmed.read();
  assert.equal(confirmed.reads.length,2);
  assert.equal((await confirmed.snapshot()).account.rareCandy,0);
  const fresh = await fixture(33,[empty],{stocked:false});
  await fresh.read();
  assert.equal(fresh.reads.length,1);
  assert.equal((await fresh.snapshot()).account.rareCandy,0);
});

test('failed Pokémon verification never prevents a verified bag reread or authorizes an unverified empty bag',async()=>{
  for(const valid of [true,false]) {
    const run = await fixture(valid ? 40 : 41,[empty,valid ? inventory(9) : empty],{player:{pokemon_count:1}});
    await assert.rejects(run.read(),/数量未核实/);
    const {account,pokemon} = await run.snapshot();
    assert.equal(pokemon.length,1);
    assert.equal(account.rareCandy,valid?9:12);
    assert.equal(run.reports[0].bagSaved,valid);
    assert.equal(Boolean(account.itemWarning),!valid);
    assert.equal(Boolean(account.stockWarning),true);
    assert.equal(run.reads.length,2);
  }
});

test('cancellation during reread prevents a later verified response from being committed',async()=>{
  const run = await fixture(45,[empty,inventory(8)],{abort:true});
  await assert.rejects(run.read(),err=>err.name==='AbortError');
  assert.equal((await run.snapshot()).account.rareCandy,12);
  assert.equal(run.backups.length,0);
});

test('live write paths recheck the existing bag atomically, even with a different collector or a racing update',async()=>{
  await replaceAccountSnapshot(seed(60));
  const snap = ()=>getAccountSnapshot(60);
  const incoming = normalizeInventorySnapshot({credential:profile(60),player:{pokemon_count:0},pokemon:[],inventory:empty,capturedAt:12});
  incoming.stockVerified = true;
  await replaceAccountSnapshot(incoming,{captureStartedAt:10});
  assert.equal((await snap()).account.rareCandy,12);
  assert.ok((await snap()).account.itemWarning);
  await updateAccountItems(60,{1301:8},20);
  assert.equal((await snap()).account.itemWarning,undefined);
  await updateAccountItems(60,{},21,{inventory:empty});
  await retainStockAfterRead(profile(60),22,'精灵未收到',{counts:{},inventory:empty});
  await applyTrainingSnapshot({...incoming,capturedAt:23,account:{...incoming.account,capturedAt:23}},[]);
  const saved = await snap();
  assert.equal(saved.account.rareCandy,8);
  assert.equal(saved.account.itemsUpdatedAt,20);
  assert.ok(saved.account.itemWarning);
  await updateAccountItems(60,{},24,{inventory:{...empty,total_items:0}});
  assert.equal((await snap()).account.rareCandy,0);
  assert.equal((await snap()).account.itemWarning,undefined);
});

test('the two UI surfaces can poll shared Pokémon and bag timestamps without loading the entire account store',async()=>{
  await clearInventoryIndex();
  const date = new Date(2026,11,5,12,0);
  const first = date.getTime(), second = first + 60000;
  await replaceAccountSnapshot(seed(100,first));
  await updateAccountItems(100,{1301:1},second);
  await replaceAccountSnapshot(seed(101,first-1));
  const original = IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.getAll = function(...args){
    assert.notEqual(this.name,'accounts');return original.apply(this,args);
  };
  try {
    const state = await inventoryStats();
    assert.equal(state.lastPokemonAt,first);
    assert.equal(state.lastItemsAt,second);
    const label = inventoryStatusText({...state,paused:true,currentId:1,currentManual:true,manualPending:2},date);
    assert.match(label,/自动采集已暂停.*手动刷新 CID 1.*手动待采 1.*精灵快照 12:00.*道具快照 12:01/);
    await clearInventoryIndex();
    assert.deepEqual(await inventoryStats(),{accounts:0,pokemon:0,lastPokemonAt:0,lastItemsAt:0});
  } finally { IDBObjectStore.prototype.getAll = original; }
});
