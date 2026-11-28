import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainingPage} from './training_sheet_ui_fixture.mjs';

test('user-selected concurrency above 20 reaches the evolution request and follows all modes',async t=>{
  const h=await trainingPage(t);h.mode('autoEvolve');await h.choose();
  const input=document.querySelector('[name=concurrency]');
  assert.equal(input.type,'number');assert.equal(input.hasAttribute('max'),false);
  h.set(input,30);assert.match(h.preview().textContent,/并发上限 30/);
  const request=await h.submit();
  assert.equal(request.options.concurrency,30);
  assert.equal(request.selection.autoEvolve,true);assert.equal(request.selection.perAccount,1);
  assert.equal(request.options.execution,'rotation');assert.equal(request.goals,undefined);
  for(const next of ['manual','smart']){
    h.mode(next);
    assert.deepEqual([...document.querySelectorAll('[name=concurrency]')],[input]);
    assert.equal(input.value,'30');assert.equal(input.hasAttribute('max'),false);
  }
  h.assertNoReads();
});
