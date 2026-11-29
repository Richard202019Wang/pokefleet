import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCompleteInventorySnapshot} from '../extension/lib/inventory_normalize.js';
import {mergeCollectionRecord, compareSnapshots, stockChanged, keepChange} from '../extension/lib/collection_data.js';

const pika=(id,background)=>({id,pokedex_id:25,location_card_id:background});
function snapshot(at,mons,{player={},dust=15,potions=2}={}){
  return normalizeCompleteInventorySnapshot({credential:{id:1},capturedAt:at,player:{level:40,...player},
    inventory:{stardust:dust,items:[{item_id:1,count:potions}]},pokemon:mons});
}

test('only empty Pokémon stock without an explicit count needs confirmation, independently of bag items',()=>{
  assert.equal(snapshot(1,[]).emptyPokemonUnconfirmed,true);
  assert.equal(snapshot(2,[],{player:{pokemon_count:0}}).emptyPokemonUnconfirmed,undefined);
  assert.equal(snapshot(3,[pika('a',1)]).emptyPokemonUnconfirmed,undefined);
  assert.throws(()=>snapshot(4,[],{player:{pokemon_count:2}}));
});
test('a background change on a stable instance, and a new instance of the same species, remain distinguishable',()=>{
  const first=snapshot(1,[pika('a',1),pika('b',2)]),next=snapshot(2,[pika('a',3),pika('c',2)]);
  const change=compareSnapshots(first,next);
  assert.deepEqual([change.addedCount,change.removedCount,change.updatedCount],[1,1,1]);
  assert.deepEqual([change.added[0].instanceId,change.removed[0].instanceId,change.updated[0].instanceId],['c','b','a']);
  assert.equal(Number(change.updated[0].locationCardId),3);
  assert.ok(stockChanged(change));
});
test('unchanged captures and old zero-delta entries do not evict changes from the 30-entry history',()=>{
  let before=snapshot(1,[pika('a',1)]),record=mergeCollectionRecord(null,before,null);
  record.changes.push({at:0,stats:{stardust:{before:15,after:15,delta:0}}});
  for(let i=2;i<=45;i++){
    const next=snapshot(i,[pika('a',1)],{dust:i<3?15:16,potions:i<4?2:3});
    record=mergeCollectionRecord(record,next,before);before=next;
  }
  assert.deepEqual(record.changes.map(e=>e.at),[1,3,4]);
  assert.ok(record.changes.every(keepChange));
  assert.equal(record.changes.filter(stockChanged).length,0);
});

test('directory reads honor outer pagination and reject missing pages before returning accounts',async()=>{
  const {LpmApi}=await import('../extension/lib/api.js');
  const api=new LpmApi(),seen=[];
  const pages=[
    {success:true,data:[{id:1}],meta:{next_page:2,total:2}},
    {success:true,data:[{id:2}],meta:{total:2}},
  ];
  api.request=async(path,{validateResponse})=>{
    seen.push(path);const payload=pages.shift();validateResponse(payload);return payload.data;
  };
  assert.deepEqual((await api.listCredentials()).map(a=>a.id),[1,2]);
  assert.match(seen[1],/page=2/);
  pages.push({success:true,data:[{id:1}],meta:{total:2}});
  await assert.rejects(api.listCredentials(),/账号读取未完成/);
});
