import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core');
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-capacity-roles-')),display=500+Math.floor(Math.random()*300);
fs.mkdirSync(qa,{recursive:true});let app,x;
async function waitAsync(page,predicate,arg){
 const deadline=Date.now()+15000;
 while(!await page.evaluate(predicate,arg)){
  assert.ok(Date.now()<deadline,'Timed out waiting for asynchronous app state');
  await new Promise(resolve=>setTimeout(resolve,100));
 }
}
try{
 if(process.env.POKEFLEET_XVFB){x=spawn(process.env.POKEFLEET_XVFB,[':'+display,'-screen','0','1600x1000x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:'/tmp/pokefleet-xvfb/usr/lib/x86_64-linux-gnu'},stdio:'ignore'});await new Promise(r=>setTimeout(r,1000));}
 app=await _electron.launch({executablePath:require('electron'),args:[...(process.platform==='linux'?['--no-sandbox','--no-zygote','--disable-gpu']:[]),root],env:{...process.env,DISPLAY:process.env.POKEFLEET_XVFB?'127.0.0.1:'+display:process.env.DISPLAY,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_MULTI_QA:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 await app.firstWindow(); const page=(await app.windows()).find(p=>p.url().includes('popup.html')) ?? await app.firstWindow(); console.log('UI window',page.url());page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const call=msg=>page.evaluate(msg=>chrome.runtime.sendMessage(msg),msg);
 await page.waitForFunction(()=>typeof chrome?.runtime?.sendMessage==='function');console.log('Bridge ready');
 await waitAsync(page,async()=>(await pfDesktop.call('desktop.status')).ready);console.log('Engine ready');
 assert.equal((await call({cmd:'login',username:'capacity-roles-qa',password:'fake'})).ok,true);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);console.log('Logged in');
 const box=(await call({cmd:'savePreset',preset:{name:'QA Box',taskType:'box_cleanup',config:{keepShiny:true}}})).data.preset;
 await call({cmd:'savePreset',preset:{name:'QA Items',taskType:'item_cleanup',config:{keep:70}}});
 await call({cmd:'importBundle',json:{_lpm_manager_bundle:true,tools:{routard:{catch_mode:'bonus_only'}}}});
 const savedPage=(await call({cmd:'savePresetPage',name:'QA Saved Page'})).data;
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 console.log('Opening role controls');
 await page.locator('.desktop-navigation [data-open="plans"]').click();await page.locator('[data-plan-step="formation"]').click();
 await page.locator('#fleet-anchor-1').selectOption('19');await page.locator('#fleet-anchor-2').selectOption('20');await page.locator('[data-plan-step="tasks"]').click();await page.locator('#fleet-anchor-own').check();
 await page.locator('input[name="fleet-anchor-primary-src"][value="preset"]').check();
 await page.locator('#fleet-anchor-primary-tasks input[value="box_cleanup"]').check();
 await page.locator('#fleet-anchor-primary-presets select[data-atask="box_cleanup"]').selectOption(box.id);
 await page.locator('#fleet-role-primary-save').click();await page.locator('.pf-dialog input').fill('QA Shared Role');await page.locator('.pf-dialog button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector('#fleet-role-primary-preset').value.startsWith('role:'));
 console.log('Role saved');
 const role=await page.locator('#fleet-role-primary-preset').inputValue();
 await page.locator('#fleet-role-secondary-preset').selectOption('page:'+savedPage.id);
 assert.equal(await page.locator('#fleet-role-secondary-local').isVisible(),true);assert.doesNotMatch(await page.locator('#fleet-role-secondary-hint').innerText(),/routard/);
 assert.equal(await page.locator('#fleet-anchor-secondary-tasks input:checked').count(),0);
 await page.locator('#fleet-role-secondary-edit').click();assert.equal(await page.locator('#fleet-anchor-secondary-tasks input:checked').count(),0);
 await page.locator('#fleet-anchor-secondary-tasks input[value="item_cleanup"]').check();
 await page.locator('#fleet-role-secondary-local .role-clear-tasks').click();assert.equal(await page.locator('#fleet-anchor-secondary-tasks input:checked').count(),0);await page.locator('#fleet-anchor-secondary-tasks input[value="item_cleanup"]').check();
 await page.locator('#fleet-role-secondary-edit').click();assert.deepEqual(await page.locator('#fleet-anchor-secondary-tasks input:checked').evaluateAll(es=>es.map(e=>e.value)),['item_cleanup']);
 await page.locator('#fleet-solo-on').check();await page.locator('#fleet-role-solo-preset').selectOption(role);
 assert.match(await page.locator('#fleet-role-solo-hint').innerText(),/QA Shared Role/);
 // Save/reload and actual symbiosis page switches retain references independently.
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.locator('.desktop-navigation [data-open="plans"]').click();await page.locator('[data-plan-step="tasks"]').click();
 await page.waitForFunction(r=>document.querySelector('#fleet-role-solo-preset').value===r,role);
 assert.equal(await page.locator('#fleet-role-primary-preset').inputValue(),role);
 assert.equal(await page.locator('#fleet-role-secondary-preset').inputValue(),'page:'+savedPage.id);
 await page.locator('#fleet-role-primary-preset').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'shared-role-presets.png')});
 const firstSym=await page.locator('.fleet-sym-page-open').first().getAttribute('data-sym-open');
 await page.locator('#btn-fleet-sym-copy').evaluate(e=>e.click());
 assert.equal(await page.locator('#fleet-role-solo-preset').inputValue(),role);
 await page.locator('#fleet-role-solo-preset').selectOption('page:'+savedPage.id);
 await page.locator(`[data-sym-open="${firstSym}"]`).evaluate(e=>e.click());
 assert.equal(await page.locator('#fleet-role-solo-preset').inputValue(),role,'first page keeps its own reference');
 await page.locator('#btn-fleet-sym-add').evaluate(e=>e.click());
 assert.equal(await page.locator('#fleet-role-solo-preset').inputValue(),'','new page does not inherit another page reference');
 await page.locator(`[data-sym-open="${firstSym}"]`).evaluate(e=>e.click());
 assert.equal(await page.locator('#fleet-role-primary-preset').inputValue(),role);
 console.log('Role reload and symbiosis verified');

 // The original per-task selector also survives redraw and reload.
 await page.locator('#fleet-role-solo-preset').selectOption('');
 await page.locator('input[name="fleet-solo-src"][value="preset"]').check();
 await page.locator('#fleet-solo-tasks input[value="box_cleanup"]').check();
 await page.locator('#fleet-solo-presets select[data-solotask="box_cleanup"]').selectOption(box.id);
 await page.locator('[data-plan-step="formation"]').click();await page.locator('#fleet-solo-count').fill('2');await page.locator('#fleet-solo-count').press('Tab');await page.locator('[data-plan-step="tasks"]').click();
 assert.equal(await page.locator('#fleet-solo-presets select[data-solotask="box_cleanup"]').inputValue(),box.id);
 await waitAsync(page,async id=>(await chrome.storage.local.get('pokefleet_fleet_form')).pokefleet_fleet_form?.['fleet-solo-preset=box_cleanup']===id,box.id);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.locator('.desktop-navigation [data-open="plans"]').click();await page.locator('[data-plan-step="tasks"]').click();
 await page.waitForFunction(id=>document.querySelector('#fleet-solo-presets select[data-solotask="box_cleanup"]')?.value===id,box.id);
 console.log('Solo selectors verified');
 await page.locator('.desktop-navigation [data-open="inventory"]').click();await page.waitForURL('**/dashboard.html');
 await page.waitForFunction(()=>document.querySelector('#capacity-kind'));
 await page.evaluate(async()=>{
  const {replaceAccountSnapshot}=await import('./../lib/inventory_db.js');
  for(const [id,pokemonCount,itemCount]of [[1,85,20],[2,20,92],[3,20,20]])await replaceAccountSnapshot({version:4,capturedAt:Date.now(),account:{credentialId:String(id),label:'Capacity QA '+id,pokemonCount,maxPokemonStorage:100,itemCount,maxItemStorage:100,itemCountReliable:true,capturedAt:Date.now()},pokemon:[],items:{}});
 });
 await page.locator('#health-pokemon-threshold').fill('80');await page.locator('#health-pokemon-threshold').press('Tab');
 await page.locator('#health-item-threshold').fill('90');await page.locator('#health-item-threshold').press('Tab');
 await page.waitForFunction(()=>document.querySelector('#account-count').textContent==='3');
 console.log('Thresholds saved');
 await page.locator('#health-clean-pokemon').click();await page.waitForFunction(()=>document.querySelector('#capacity-count').textContent.includes('1 个匹配'));
 assert.equal(await page.locator('#capacity-percent').inputValue(),'80');
 assert.match(await page.locator('#capacity-rows').innerText(),/Capacity QA 1/);assert.doesNotMatch(await page.locator('#capacity-rows').innerText(),/Capacity QA 2/);
 await page.locator('#capacity-select').click();
 await page.locator('#cleanup-preset').selectOption(box.id);await page.locator('#capacity-review').click();await page.locator('.capacity-confirm').waitFor();
 assert.match(await page.locator('.capacity-confirm').innerText(),/清理精灵/);assert.match(await page.locator('.capacity-confirm').innerText(),/QA Box/);
 await page.screenshot({path:path.join(qa,'cleanup-preview.png')});
 await page.locator('.capacity-confirm button').filter({hasText:'取消'}).click();
 assert.equal((await call({cmd:'getState'})).data.sessions.length,0,'preview never logs in game accounts');
 await page.locator('[data-capacity-kind="item"]').click();await page.locator('#capacity-action').selectOption('cleanup');
 assert.equal(await page.locator('#capacity-percent').inputValue(),'90');assert.match(await page.locator('#capacity-rows').innerText(),/Capacity QA 2/);
 await page.locator('#capacity-select').click();await page.locator('#cleanup-preset').selectOption({label:'QA Items'});await page.locator('#capacity-review').click();await page.locator('.capacity-confirm').waitFor();
 assert.match(await page.locator('.capacity-confirm').innerText(),/清理背包/);await page.locator('.capacity-confirm button').filter({hasText:'取消'}).click();
 await page.screenshot({path:path.join(qa,'capacity-cleanup.png')});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#health-pokemon-threshold').value==='80');assert.equal(await page.locator('#health-item-threshold').inputValue(),'90');
 assert.deepEqual(errors,[]);
 console.log('Native capacity and shared-role UI passed: saved references, selector persistence, thresholds and both cleanup previews');
}catch(e){console.error(e);throw e;}finally{if(app){await app.evaluate(()=>global.__pfTest.quit()).catch(()=>{});await app.close().catch(()=>{});}x?.kill();}
