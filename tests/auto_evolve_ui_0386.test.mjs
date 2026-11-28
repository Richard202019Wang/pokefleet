import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainingPage} from './training_sheet_ui_fixture.mjs';

test('auto evolution submits one-per-account rotation without a scan or manual target',async t=>{
  const h=await trainingPage(t);h.mode('autoEvolve');await h.choose();
  assert.equal(document.querySelector('.sheet-table'),null);
  assert.match(h.preview().textContent,/每号.*1 只.*进化/);
  const request=await h.submit();
  assert.deepEqual(request.selection.accountIds,['1']);
  assert.equal(request.selection.autoEvolve,true);
  assert.equal(request.selection.perAccount,1);
  assert.equal(request.options.execution,'rotation');
  assert.equal(request.goals,undefined);h.assertNoReads();
});
