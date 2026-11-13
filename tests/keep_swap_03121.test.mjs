import test from 'node:test';
import assert from 'node:assert/strict';
import * as keep from '../extension/lib/keep.js';

test('swapping diamonds releases the old slot immediately and after restart', async () => {
  const data = {pokefleet_keep:{ids:[1,2,3,4], names:[], autoOnline:true}, pokefleet_keep_resolved:[1,2,3,4,99]};
  globalThis.chrome = {storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}}};
  keep.resetKeepCacheForTests();
  await keep.setKeepIds([1,2,3]);
  assert.equal(54-await keep.reservedSlots(),51);
  await keep.setKeepIds([1,2,3,5]);
  assert.equal(await keep.isKept(4),false);
  assert.equal(54-await keep.reservedSlots(),50);
  keep.resetKeepCacheForTests();
  assert.equal(54-await keep.reservedSlots(),50);
  await keep.refreshFromCredentials([{id:5,label:'main'}]);
  await keep.setKeep({names:['main']});
  await keep.setKeepIds([1,2,3]);
  assert.equal(await keep.isKept(5),true);
  await keep.setKeep({names:[]});
  assert.equal(await keep.isKept(5),false);
});
