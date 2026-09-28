import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.65'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0365-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1765;
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 let login;for(let i=0;i<30;i++){login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}));if(login.ok)break;if(!login.error.includes('正在启动'))break;await page.waitForTimeout(500);}assert.equal(login.ok,true,JSON.stringify(login));

 await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());
 await page.locator('[data-plan-step=finish]').click();
 await page.locator('#fleet-soak-min').fill('0.1');await page.locator('#fleet-soak-min').dispatchEvent('change');await page.waitForTimeout(700);
 const seed=await page.evaluate(async()=>{
  const call=async(cmd,args={})=>{const r=await chrome.runtime.sendMessage({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  const p=(await call('savePreset',{preset:{name:'团战',taskType:'raider',config:{areas:[{center_lat:35,center_lon:139,radius_km:5}]}}})).preset;
  const old=await call('savePresetPage',{name:'互动 日本'});
  await call('savePreset',{preset:{id:p.id,name:'团战',taskType:'raider',config:{areas:[{center_lat:40.75,center_lon:-73.98,radius_km:5}]}}});
  const ny=await call('savePresetPage',{name:'互动 ny'});
  const role=await call('saveRolePreset',{name:'自主 ny',plan:{taskTypes:['raider'],configSource:'bundle',bundleConfigs:{raider:{areas:[{center_lat:40.75,center_lon:-73.98}]}}}});
  const raw=await chrome.storage.local.get(['pokefleet_fleet_form','pokefleet_symbiosis_pages_v1']);
  const base=raw.pokefleet_fleet_form||raw.pokefleet_symbiosis_pages_v1?.pages?.[0]?.snapshot||{};
  Object.assign(base,{'fleet-preset-page':old.id,'fleet-cfg-src=preset':true,'fleet-cfg-src=server':false,'fleet-cfg-src=assigned':false,'fleet-preset=raider':p.id,_checkedTasks:['raider'],_taskOrder:['raider'],_anchorCheckedTasksBySlot:{primary:['raider'],secondary:['raider']},_anchorTaskOrderBySlot:{primary:['raider'],secondary:['raider']},_soloCheckedTasks:['raider'],_soloTaskOrder:['raider'],'fleet-role-primary-preset':'page:'+old.id,'fleet-role-secondary-preset':'page:'+old.id,'fleet-role-solo-preset':'page:'+old.id,'fleet-soak-min':'0.1','fleet-solo-on':false});
  const pages=['a','b','c'].map((id,i)=>({id,name:'共生 '+(i+1),snapshot:structuredClone(base)}));
  await chrome.storage.local.set({pokefleet_fleet_form:base,pokefleet_symbiosis_pages_v1:{enabled:true,loops:1,activeId:'a',pages}});
  return {old:old.id,ny:ny.id,role:role.id,pid:p.id};
 });
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());
 await page.locator('[data-plan-step=tasks]').click();await page.locator('#btn-page-preset-replace').click();await page.locator('#page-preset-general option').last().waitFor({state:'attached'});
 await page.locator('#page-preset-all').click();await page.locator('#page-preset-dialog input[data-page="c"]').uncheck();
 for(const slot of ['general','primary','secondary','solo']){await page.locator('#page-preset-'+slot+'-on').check();await page.locator('#page-preset-'+slot).selectOption(slot==='general'?seed.ny:slot==='solo'?'role:'+seed.role:'page:'+seed.ny);}
 await page.locator('#page-preset-preview').click();await page.waitForFunction(()=>!document.querySelector('#page-preset-confirm').disabled);
 await page.screenshot({path:path.join(qa,'bulk-replace-preview.png')});
 await page.locator('#page-preset-confirm').click();await page.locator('#page-preset-dialog').waitFor({state:'detached'});
 let saved=await page.evaluate(()=>chrome.storage.local.get('pokefleet_symbiosis_pages_v1'));
 for(const p of saved.pokefleet_symbiosis_pages_v1.pages.slice(0,2)){
  assert.equal(p.snapshot['fleet-preset-page'],seed.ny);assert.equal(p.snapshot['fleet-role-primary-preset'],'page:'+seed.ny);assert.equal(p.snapshot['fleet-role-secondary-preset'],'page:'+seed.ny);assert.equal(p.snapshot['fleet-role-solo-preset'],'role:'+seed.role);assert.equal(p.snapshot['fleet-soak-min'],'0.1');assert.equal(p.snapshot['fleet-solo-on'],false);
 }
 assert.equal(saved.pokefleet_symbiosis_pages_v1.pages[2].snapshot['fleet-preset-page'],seed.old);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());
 await page.waitForFunction(id=>document.querySelector('#fleet-preset-page').value===id,seed.ny);
 assert.equal(await page.locator('#fleet-role-solo-preset').inputValue(),'role:'+seed.role);
 // Confirm the snapshot resolves to the new actual server task config.
 const resolved=await page.evaluate(async seed=>{const r=await chrome.runtime.sendMessage({cmd:'readTaskPreset',pageId:seed.ny,presetId:seed.pid,taskType:'raider'});return r.data.config;},seed);assert.equal(resolved.areas[0].center_lat,40.75);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="presets"]').click());await page.locator('#btn-preset-bulk-delete').click();
 await page.waitForFunction(()=>document.querySelectorAll('#preset-delete-list input').length===4);await page.locator('#preset-delete-all').click();await page.locator('#preset-delete-preview').click();await page.waitForFunction(()=>!document.querySelector('#preset-delete-confirm').disabled);
 await page.screenshot({path:path.join(qa,'bulk-delete-preview.png')});
 await page.locator('#preset-delete-confirm').click();await page.waitForFunction(()=>document.querySelector('#preset-delete-dialog .feature-status').textContent.includes('已删除 4 项'));
 const empty=await page.evaluate(async()=>{const cmds=['listPresets','listPresetPages','listRolePresets'];return Promise.all(cmds.map(cmd=>chrome.runtime.sendMessage({cmd})));});for(const r of empty)assert.equal(r.data.length,0);
 await page.locator('#preset-delete-undo').click();await page.waitForFunction(()=>document.querySelector('#preset-delete-dialog .feature-status').textContent.includes('已恢复 4 项'));
 const restore=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'listPresetPages'}));assert.deepEqual(new Set(restore.data.map(p=>p.id)),new Set([seed.old,seed.ny]));
 await page.waitForFunction(()=>!document.querySelector('#preset-delete-undo').disabled);await page.evaluate(()=>pfAppearance.set('dark'));await page.waitForTimeout(300);await page.setViewportSize({width:860,height:640});await page.screenshot({path:path.join(qa,'bulk-delete-dark.png')});
 const bounds=await page.locator('#preset-delete-dialog').boundingBox();assert.ok(bounds.y>=0&&bounds.y+bounds.height<=641);
 assert.deepEqual(errors,[]);console.log('0.3.65 Electron UI PASS: all four replacement slots; selected pages only; coordinates; persisted reload; preserve timing/modes; delete all groups; undo exact IDs; compact dark modal; no page errors.');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
