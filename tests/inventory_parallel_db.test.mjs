import assert from 'node:assert/strict';
import test from 'node:test';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL||'fake-indexeddb/auto');
import {captureFullAccount,initInventoryCapture} from '../extension/lib/inventory_capture.js';
import {captureRankKey} from '../extension/lib/inventory_run.js';
import {getMeta,getAccountSnapshot,publishCaptureRanking,setMeta} from '../extension/lib/inventory_db.js';

test('full account read commits snapshot and ranking receipt together; invalid reread preserves both',async()=>{
  let invalid=false;
  const reads=[];
  initInventoryCapture({api:{
    getPlayer:async cid=>{reads.push(['player',cid]);return {name:'Example',pokemon_count:1};},
    syncPokemon:async cid=>{reads.push(['pokemon',cid]);return invalid?{}:{pokemon:[{id:'p1',pokedex_id:25,shiny:true}]};},
    syncInventory:async cid=>{reads.push(['items',cid]);return {items:[{item_id:1301,count:17}]};},
    gameState:async cid=>{reads.push(['state',cid]);return {};},
  },captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
  const read=id=>captureFullAccount({id:77,label:'P77'},id,new AbortController().signal);
  await read('one');
  assert.deepEqual(reads,[['player',77],['pokemon',77],['items',77],['state',77]]);
  assert.equal((await getAccountSnapshot(77)).pokemon.length,1);
  assert.equal((await getMeta(captureRankKey(77))).runId,'one');
  await setMeta('cultivation-picker-index-v1',{rows:[{id:'19',stamp:1,traits:[]}]});
  await publishCaptureRanking('one');
  const index=await getMeta('cultivation-picker-index-v1');
  assert.deepEqual(index.rows.map(r=>r.id).sort(),['19','77']);
  assert.equal(index.rows[1].candy,17);assert.equal(index.rows[1].traits[0][0],25);
  invalid=true;await assert.rejects(read('two'),/未收到精灵列表/);
  assert.equal((await getMeta(captureRankKey(77))).runId,'one');
  assert.equal((await getAccountSnapshot(77)).items['1301'],17);
});
