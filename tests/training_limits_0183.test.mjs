import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileSheet,inspectTargetPaste,migrateDraft,parseTargets,sheetUsage} from '../extension/lib/training_sheet_plan.js';
import {trainingPage} from './training_sheet_ui_fixture.mjs';

const catalog=JSON.parse(readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const scope={accountIds:['1'],speciesId:529,policy:'iv',perAccount:1};
const lines=(n,s='529,1')=>Array(n).fill(s).join('\n');

test('paste counts existing targets, keeps source line numbers across blanks and accepts spreadsheet tabs',()=>{
  const state=migrateDraft();
  state.targets=parseTargets(lines(59),catalog);
  const report=inspectTargetPaste('529\t1\n\n884,1,全部\n529，1',catalog,state);
  assert.equal(report.usage.rows,62);
  assert.equal(report.usage.goals,61);
  assert.equal(report.usage.perAccount,61);
  assert.deepEqual(report.issues.map(i=>i.line),[4]);
  assert.match(report.issues[0].message,/60 项/);
  assert.throws(()=>parseTargets('\n529,101',catalog),/第 2 行.*1–100/);
  assert.throws(()=>parseTargets('529,50\n\n884,51',catalog),/第 3 行.*总数最多 100 只/);
  assert.throws(()=>parseTargets('529,1\n__proto__,1',catalog),/第 2 行/);
  assert.equal(state.targets.length,59);
});

test('a 100-row sheet can contain 60 real actions plus 40 candy-only rows, with an exact 100-mon ceiling',()=>{
  const state=migrateDraft();
  state.targets=parseTargets('529,41\n'+lines(59)+'\n'+lines(40,'884,4,全部'),catalog);
  for(const row of state.targets.slice(0,60))row.options.power='level';
  const {goals,perAccount,pending,issues}=sheetUsage(state.targets,state.mode);
  assert.deepEqual([goals,perAccount,pending,issues.size],[60,100,0,0]);
  const batch=compileSheet(state,scope,catalog).smart.smart.batch;
  assert.equal(batch.entries.length,100);
  assert.equal(batch.goals.length,60);
  assert.throws(()=>parseTargets('529,1,10',catalog,state),/第 1 行.*最多 100 行/);
  state.targets[60].options.power='level';
  assert.throws(()=>compileSheet(state,scope,catalog),e=>e.rowIndex===60&&/第 61 行.*60 项.*100 只/.test(e.message));
  state.mode='candy';
  for(const row of state.targets)row.xl='10%';
  assert.equal(compileSheet(state,scope,catalog).smart.smart.batch.goals.length,0);
  assert.throws(()=>parseTargets(lines(101,'529,5,20'),catalog,{mode:'candy'}),/第 101 行/);
});

test('paste dialog validates immediately and selects the offending input before any changes are saved',async t=>{
  const ui=await trainingPage(t);
  ui.paste('529,55');
  ui.button('批量粘贴').click();
  const text=ui.dialog.querySelector('textarea'),confirm=ui.button('添加到清单',ui.dialog);
  ui.set(text,'529,1,全部\n\n884,46');
  assert.equal(confirm.disabled,true);
  assert.match(ui.dialog.querySelector('.sheet-import-count').textContent,/3\/100 行.*2\/60 项.*101\/100 只/);
  ui.button('第 3 行',ui.dialog).click();
  assert.equal(text.value.substring(text.selectionStart,text.selectionEnd),'884,46');
  assert.equal(document.querySelectorAll('[data-training-target-row]').length,1);
  ui.set(text,'529,1,全部\n884,45');
  assert.equal(confirm.disabled,false);
  confirm.click();
  assert.equal(document.querySelectorAll('[data-training-target-row]').length,3);
  assert.equal(ui.requests.length,0);ui.assertNoReads();
});
