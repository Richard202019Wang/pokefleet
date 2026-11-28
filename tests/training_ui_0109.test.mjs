import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {trainingPage} from './training_sheet_ui_fixture.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

test('uniform edits, independent skills, exact preview, reopening and incomplete rows',async t=>{
  const h=await trainingPage(t);await h.choose();h.paste('884,1,100\n888,1,100\n889,1,100');
  h.edit(1);h.set(h.field('强化到'),'level');h.set(h.field('目标等级'),40);
  h.dialog.querySelector('details').open=true;
  h.set(h.field('同步此强化设置和预算到清单其他目标'),true);
  h.button('洗技能',h.dialog).click();const fast=h.field('普通技能'),target=Number(fast.options[0].value);
  h.set(fast,target);h.button('保存目标',h.dialog).click();
  const preview=h.preview();assert.equal(h.requests.length,0);
  assert.ok([...preview.querySelectorAll('.sheet-preview-row')].every(row=>row.textContent.includes('强化至 Lv.40')));
  const goals=(await h.submit()).smart.smart.batch.goals;
  assert.equal(goals.length,3);assert.ok(goals.every(g=>g.options.power==='level'&&g.options.targetLevel===40));
  assert.deepEqual(goals[0].options.fastTargets,[target]);assert.deepEqual(goals[1].options.fastTargets,[]);
  // Target dialogs now stage changes; cancelling must keep the last saved value.
  h.edit(1);h.set(h.field('目标等级'),22);h.button('取消',h.dialog).click();
  assert.match(h.preview().querySelector('.sheet-preview-row').textContent,/强化至 Lv.40/);
  h.button('关闭',h.dialog).click();
  await Promise.all([h.ui.open(),h.ui.open(),h.ui.open()]);
  h.mode('candy');h.mode('manual');
  assert.equal([...document.querySelectorAll('button')].filter(b=>b.textContent==='修改选号 · 1 个账号').length,1);
  h.paste('529,1');h.button('预览本批 →').click();
  assert.equal(h.requests.length,1);assert.equal(h.dialog.open,false);
  assert.match(document.querySelector('[data-training-target-row="4"]').textContent,/请选择进化阶段、强化等级或目标技能/);
  assert.match(document.querySelector('.sheet-validation-summary').textContent,/第 4 行 #529/);
  h.assertNoReads();
});

test('emergency stop and release require no confirmation and a hanging refresh cannot disable release',async()=>{
 const dom=new JSDOM('<nav></nav>',{url:'https://local.test',runScripts:'outside-only'}),w=dom.window,calls=[];let held=false,hang=false;
 w.confirm=()=>{throw Error('confirmation must not be requested');};w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.pfDesktop={call:async(method,args)=>{calls.push([method,args]);if(method==='emergency.start'){held=true;hang=true;}if(method==='emergency.release'){assert.equal(args.force,true);held=false;hang=false;}if(method==='emergency.status'&&hang)return new Promise(()=>{});return {held,profiles:[]};}};
 const code=fs.readFileSync(new URL('../desktop/src/emergency-ui.js',import.meta.url),'utf8').replace('export function','function');
 try{w.eval(code+'\ninstallEmergencyStop(document.querySelector("nav"));');await sleep(0);w.document.querySelector('#run-emergency-stop').click();await sleep(0);const release=w.document.querySelector('[data-release]');assert.equal(release.disabled,false);release.click();await sleep(0);assert.equal(held,false);assert.ok(calls.some(([m])=>m==='emergency.release'));}finally{w.close();}
});
