import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.59'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0359-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1759;
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 const login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}));assert.equal(login.ok,true,JSON.stringify(login));
 const seed=await page.evaluate(async()=>{
  const config={areas:[{center_lat:35.7,center_lon:139.7,radius_km:5,label:'日本互动'}],target_boss_dex_ids:[],target_boss_keys:[],filters:[{name:'百狮子',uid:'one',target_boss_dex_ids:[889],target_boss_keys:['889:old'],catch:{min_iv:100}},{name:'闪狮子',uid:'two',target_boss_dex_ids:[889],target_boss_keys:['889:old'],catch:{only_if_shiny:true}}],enabled_filter_ids:[105582,105583]};
  await chrome.runtime.sendMessage({cmd:'savePreset',preset:{name:'团体战',taskType:'raider',config}});
  await chrome.runtime.sendMessage({cmd:'savePreset',preset:{name:'极巨',taskType:'max_battler',config}});
  const a=await chrome.runtime.sendMessage({cmd:'savePresetPage',name:'互动 日本'});
  const b=await chrome.runtime.sendMessage({cmd:'savePresetPage',name:'蹭票 日本'});
  return {a:a.data.id,b:b.data.id};
 });
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="presets"]').click());await page.locator('#btn-preset-replace').click();
 await page.waitForFunction(()=>document.querySelector('#replace-count')?.textContent.includes('共 3 个'));
 assert.equal(await page.locator('#replace-groups input[type=checkbox]').count(),3);
 assert.equal(await page.locator('#replace-tasks').isVisible(),false);
 await page.locator('#replace-search').fill('日本');await page.locator('#replace-all').click();
 assert.match(await page.locator('#replace-count').innerText(),/已选 2 个预设/);
 await page.screenshot({path:path.join(qa,'step-1-presets.png')});
 await page.locator('#replace-next').click();await page.locator('#replace-tasks input[value=raider]').check();
 assert.equal(await page.locator('#replace-tasks input').count(),2);
 await page.screenshot({path:path.join(qa,'step-2-tasks.png')});await page.locator('#replace-next').click();
 await page.locator('#replace-mode').selectOption('copy');await page.locator('#replace-target-json').fill(JSON.stringify({target_boss_dex_ids:[796],target_boss_keys:['796:3141-8']}));
 await page.locator('#replace-coordinates').check();await page.locator('#replace-coordinate-text').fill('40.758, -73.9855');await page.locator('#replace-location').fill('ny');
 assert.deepEqual(await page.locator('#replace-names input').evaluateAll(es=>es.map(e=>e.value)),['互动 ny','蹭票 ny']);
 await page.screenshot({path:path.join(qa,'step-3-copy-names.png')});
 await page.locator('#replace-next').click();await page.waitForFunction(()=>document.querySelector('#replace-apply').disabled===false);
 assert.match(await page.locator('#replace-preview-title').innerText(),/另存/);await page.screenshot({path:path.join(qa,'step-4-preview.png')});
 await page.locator('#replace-apply').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('另存 2 个'));
 const result=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'listPresetPages'}));assert.equal(result.data.length,4);assert.ok(result.data.some(p=>p.name==='互动 日本'));assert.ok(result.data.some(p=>p.name==='互动 ny'));
 const configs=await page.evaluate(async({seed,newId})=>{const read=(pageId,taskType,presetId)=>chrome.runtime.sendMessage({cmd:'readTaskPreset',pageId,taskType,presetId});const p=(await chrome.runtime.sendMessage({cmd:'listPresets'})).data;return {old:await read(seed.a,'raider',p.find(x=>x.taskType==='raider').id),fresh:await read(newId,'raider',p.find(x=>x.taskType==='raider').id),other:await read(newId,'max_battler',p.find(x=>x.taskType==='max_battler').id)};},{seed,newId:result.data.find(p=>p.name==='互动 ny').id});
 assert.deepEqual(configs.old.data.config.filters[0].target_boss_dex_ids,[889]);assert.deepEqual(configs.fresh.data.config.filters[0].target_boss_dex_ids,[796]);assert.equal(configs.fresh.data.config.filters[0].catch.min_iv,100);assert.deepEqual(configs.other.data.config.filters[0].target_boss_dex_ids,[889]);
 await page.locator('#replace-undo').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('已撤销 2 项'));
 await page.locator('#replace-next').click();await page.locator('#replace-next').click();await page.locator('#replace-mode').selectOption('replace');await page.locator('#replace-next').click();await page.locator('#replace-apply').click();await page.waitForFunction(()=>document.querySelector('#replace-status').textContent.includes('替换 2 个'));
 const updated=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'listPresetPages'}));assert.equal(updated.data.length,2);assert.equal(updated.data.find(p=>p.id===seed.a).name,'互动 ny');
 await page.locator('#replace-search').fill('');await page.setViewportSize({width:800,height:700});await page.evaluate(()=>pfAppearance.set('dark'));await page.waitForTimeout(300);await page.screenshot({path:path.join(qa,'step-1-dark.png')});

 assert.deepEqual(errors,[]);console.log('0.3.59 Electron UI PASS: preset-first wizard, task selection, copy naming, originals retained, selected task only, undo, overwrite and dark modal.');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
