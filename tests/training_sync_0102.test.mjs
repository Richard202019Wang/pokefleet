import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainingPage} from './training_sheet_ui_fixture.mjs';

test('row-specific moves, dual candy, budgets and scope reach the confirmed payload',async t=>{
  const h=await trainingPage(t);await h.choose();h.mode('candy');
  h.paste('888,1,350,全部\n889,2,350,全部\n900,3,10%,全部');
  h.button('培养规则　›').click();
  h.set(h.field('分配后余量给首个可接收目标'),true);
  h.set(h.field('闪光筛选'),'normal');h.set(h.field('极巨化类型'),'either');
  h.button('应用规则',h.dialog).click();
  h.preview();const candy=await h.submit();assert.ok(candy.smart.regular.enabled&&candy.smart.xl.enabled);
  assert.equal(candy.smart.smart.batch.useAll,true);assert.deepEqual(candy.smart.smart.batch.goals,[]);
  h.mode('manual');h.edit(1);h.set(h.field('强化到'),'level');h.set(h.field('目标等级'),22);
  h.dialog.querySelector('details').open=true;
  h.set(h.field('同步此强化设置和预算到清单其他目标'),true);
  h.button('洗技能',h.dialog).click();const fast=h.field('普通技能');
  const target=Number(fast.options[0].value);h.set(fast,target);h.button('保存目标',h.dialog).click();
  h.edit(2);h.button('洗技能',h.dialog).click();const other=h.field('普通技能');
  h.set(other,other.options[0].value);h.button('清除此槽',other.parentElement).click();h.button('保存目标',h.dialog).click();
  h.preview();const next=await h.submit(),goals=next.smart.smart.batch.goals;
  assert.equal(goals.length,3);assert.equal(goals[1].selection.perAccount,2);
  assert.deepEqual(goals[0].options.fastTargets,[target]);assert.deepEqual(goals[1].options.fastTargets,[]);
  assert.ok(goals.every(g=>g.selection.maxOnly&&g.selection.nonShinyOnly&&g.maxType==='either'));
  h.assertNoReads();
});
