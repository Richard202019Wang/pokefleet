import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainingPage} from './training_sheet_ui_fixture.mjs';

test('batch paste and per-row edits preserve quantities and independent training actions without scanning',async t=>{
  const h=await trainingPage(t);await h.choose();h.mode('candy');
  h.paste('888,1,350\n889,2,350\n900,3,10%');
  h.set(document.querySelector('[name=concurrency]'),35);
  const preview=h.preview();
  assert.equal(preview.querySelectorAll('.sheet-preview-row').length,3);assert.match(preview.textContent,/10%/);
  const request=await h.submit(),batch=request.smart.smart.batch;
  assert.equal(request.options.concurrency,35);assert.equal(request.smart.smart.continueTraining,false);
  assert.deepEqual(batch.goals,[]);
  assert.deepEqual(batch.entries.map(e=>[e.speciesId,e.quantity,e.regular.mode,e.regular.amount]),
    [[888,1,'fixed',350],[889,2,'fixed',350],[900,3,'percent',10]]);
  h.mode('manual');h.edit(1);
  h.set(h.field('强化到'),'level');h.set(h.field('目标等级'),22);
  h.button('给糖',h.dialog).click();h.set(h.field('普通彩糖'),150);
  h.button('保存目标',h.dialog).click();
  h.preview();const next=(await h.submit()).smart.smart.batch;
  assert.deepEqual(next.entries.map(e=>[e.quantity,e.regular.amount]),[[1,150],[2,350],[3,10]]);
  assert.equal(next.goals.length,1);
  assert.equal(next.goals[0].selection.speciesId,888);assert.equal(next.goals[0].options.power,'level');
  assert.equal(next.goals[0].options.targetLevel,22);h.assertNoReads();
});
