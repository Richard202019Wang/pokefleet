import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrainingMeter} from '../extension/lib/training_meter.js';

test('two concurrent reads for one account count as one active reader and never add remote work', async()=>{
  let now=1000, resolve, calls=0;
  const gate=new Promise(r=>{resolve=r;});
  const meter=createTrainingMeter(()=>now);
  const snap=()=>meter.snapshot([],'job','session',false);
  const run=method=>meter.observe(method,27,()=>{calls++;return gate;});
  const pending=[run('syncInventory'),run('syncPokemon')];
  assert.equal(snap().stages.reading,1);
  resolve();await Promise.all(pending);
  await assert.rejects(meter.observe('syncPokemon',27,()=>{calls++;throw Object.assign(Error('rate limited'),{status:429});}));
  assert.equal(calls,3);assert.equal(snap().extraBoxes,1);assert.equal(snap().rateLimits,1);
  assert.equal(snap().stages.reading,0);
  meter.complete(2);now+=599000;meter.complete(1);
  assert.equal(snap().completed10m,3);now+=1000;assert.equal(snap().completed10m,1);
});
test('a waiting lane and an owned session show their distinct stages and stop clears activity',()=>{
  const meter=createTrainingMeter(()=>5000);
  const lanes=[{values:{job:{state:'waiting',recovery:{nextAt:6000},selection:{accountIds:['9']},accountIndex:0}}},{values:{job:{state:'running'},session:{cid:10,phase:'closing'}}}];
  assert.deepEqual(meter.snapshot(lanes,'job','session',false).stages,{opening:0,reading:0,writing:0,closing:1,backoff:1,preparing:0});
  assert.equal(Object.values(meter.snapshot(lanes,'job','session',true).stages).reduce((a,b)=>a+b),0);
});
