import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.58'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0358-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1758;
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 const login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}));assert.equal(login.ok,true,JSON.stringify(login));
 const seed=await page.evaluate(async()=>{
  const config={areas:[{center_lat:35.7,center_lon:139.7,radius_km:5,label:'日本互动'}],target_boss_dex_ids:[],target_boss_keys:[],filters:[{name:'百狮子',uid:'one',target_boss_dex_ids:[889],target_boss_keys:['889:old'],catch:{min_iv:100}},{name:'闪狮子',uid:'two',target_boss_dex_ids:[889],target_boss_keys:['889:old'],catch:{only_if_shiny:true}}],enabled_filter_ids:[105582,105583]};
  const a=await chrome.runtime.sendMessage({cmd:'savePreset',preset:{name:'团体战',taskType:'raider',config}});
  const p=await chrome.runtime.sendMessage({cmd:'savePresetPage',name:'互动页'});
  const q=await chrome.runtime.sendMessage({cmd:'savePresetPage',name:'打团页'});
  const r=await chrome.runtime.sendMessage({cmd:'saveRolePreset',name:'车头',plan:{taskTypes:['raider'],configSource:'bundle',bundleConfigs:{raider:config}}});
  return {a,p,q,r};
 });for(const r of Object.values(seed))assert.equal(r.ok,true,JSON.stringify(r));
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="presets"]').click());await page.locator('#btn-preset-replace').click();
 await page.waitForFunction(()=>document.querySelector('#replace-count')?.textContent.includes('共 4 项'));
 await page.locator('#replace-all').click();
 await page.locator('#replace-target-json').fill(JSON.stringify({target_boss_dex_ids:[796],target_boss_keys:['796:3141-8']}));
 await page.locator('#replace-coordinates').check();await page.locator('#replace-coordinate-text').fill('0, -25');
 await page.locator('#replace-preview-btn').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('4 项将修改'));
 assert.equal(await page.locator('#replace-apply').isEnabled(),true);
 await page.locator('#replace-preview details').first().locator('summary').click();
 await page.screenshot({path:path.join(qa,'replace-preview-light.png')});
 await page.locator('#replace-apply').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('已保存 4 项'));
 const state=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'listPresets'}));assert.deepEqual(state.data[0].config.filters.map(f=>f.target_boss_dex_ids),[[796],[796]]);assert.deepEqual(state.data[0].config.enabled_filter_ids,[105582,105583]);assert.equal(state.data[0].config.filters[0].catch.min_iv,100);assert.equal(state.data[0].config.areas[0].center_lon,-25);
 await page.locator('#replace-undo').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('已恢复 4 项'));
 // Selection survives filtering; hidden selections still apply.
 await page.locator('#replace-search').fill('互动页');assert.match(await page.locator('#replace-count').textContent(),/已选 4/);
 await page.locator('#replace-target-json').fill('{}');await page.locator('#replace-preview-btn').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('未找到目标'));
 assert.equal(await page.locator('#replace-apply').isDisabled(),true);
 await page.setViewportSize({width:800,height:700});await page.evaluate(()=>pfAppearance.set('dark'));await page.waitForFunction(()=>!document.querySelector('#preset-replace-dialog').hasAttribute('aria-busy'));await page.waitForTimeout(300);await page.screenshot({path:path.join(qa,'replace-dark.png')});
 assert.deepEqual(errors,[]);console.log('0.3.58 Electron UI PASS: cross-page selection, JSON targets, coordinates, preview, save, undo, filtered selection retention, validation, light/dark modal.');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
