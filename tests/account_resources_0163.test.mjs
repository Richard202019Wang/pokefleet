import test from 'node:test';
import assert from 'node:assert/strict';
import {resourceOrder} from '../extension/inventory/account-resources.js';
import {extractCollectionData} from '../extension/lib/collection_data.js';

test('numeric sorts place missing readings last in either direction and keep ties in directory order',()=>{
  const a={stardust:{value:20},experience:{value:50}}, b={stardust:{value:0}}, c={experience:{value:101}},d={stardust:{value:20},experience:{value:0}};
  const rows=[a,b,c,d],stats=x=>x;
  assert.deepEqual(resourceOrder(rows,stats,'stardust-asc'),[b,a,d,c]);
  assert.deepEqual(resourceOrder(rows,stats,'stardust-desc'),[a,d,b,c]);
  assert.deepEqual(resourceOrder(rows,stats,'experience-asc'),[d,a,c,b]);
  assert.deepEqual(resourceOrder(rows,stats,'experience-desc'),[c,a,d,b]);
  assert.deepEqual(rows,[a,b,c,d]);
});
test('inventory player XP and explicit zero are recorded without assuming unreported counters are zero',()=>{
  for(const field of ['xp','player_xp','playerXP','experience']){
    const {stats}=extractCollectionData({inventory:{[field]:1250000,stardust:0},capturedAt:123});
    assert.equal(stats.experience.value,1250000);assert.deepEqual(stats.stardust,{value:0,at:123,source:'inventory'});
  }
  assert.equal(extractCollectionData({player:{level:42}}).stats.experience,undefined);
});
