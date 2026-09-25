import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.50'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0349-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1660;const deadline=setTimeout(()=>{console.error('UI timeout');process.exit(1)},90000);
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,900));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_RENAME_QA:'1',POKEFLEET_RENAME_LARGE_QA:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push({message:e.message,stack:e.stack,name:e.name}));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 await page.waitForFunction(async()=>(await chrome.runtime.sendMessage({cmd:'renameStatus'})).ok);
 const login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'rename-qa',password:'test-only',remember:true}));assert.equal(login.ok,true,login.error);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.locator('.desktop-navigation [data-open="rename"]').click();await page.waitForURL('**/rename/index.html');
 await page.waitForFunction(()=>document.querySelector('#selection-info')?.textContent.includes('完整列表'));

 await page.locator('#to').fill('3430');
 await page.evaluate(()=>{
  const original=chrome.runtime.sendMessage;window.restoreRenameMessage=()=>{chrome.runtime={...chrome.runtime,sendMessage:original};};
  chrome.runtime={...chrome.runtime,sendMessage:async m=>{if(m.cmd==='renamePreview')await new Promise(r=>setTimeout(r,400));return original(m);}};
 });
 await page.locator('#preview').click();assert.equal(await page.locator('#preview').isDisabled(),true);assert.match(await page.locator('#action-status').innerText(),/正在生成/);
 await page.locator('#preview-box').waitFor({state:'visible'});assert.match(await page.locator('#preview-summary').innerText(),/3430 个账号/);assert.equal(await page.locator('#preview-rows tr').count(),100);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'preview-box');
 await page.locator('#preview-next').click();assert.match(await page.locator('#preview-page').innerText(),/第 2/);
 const draft=await page.evaluate(async()=> (await chrome.storage.local.get('pokefleet_trainer_rename_draft_v1')).pokefleet_trainer_rename_draft_v1);assert.equal(draft.rows.length,3430);assert.equal(draft.rows.flatMap(r=>r.candidates).length,34300);
 const prefixes=draft.rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d+$/,'').toLowerCase()));assert.equal(new Set(prefixes).size,34300);
 await page.screenshot({path:path.join(qa,'large-preview.png')});
 await page.evaluate(()=>{restoreRenameMessage();const original=chrome.runtime.sendMessage;chrome.runtime={...chrome.runtime,sendMessage:async m=>m.cmd==='renamePreview'?{ok:false,error:'测试：预览读取失败'}:original(m)};});
 await page.locator('#preview').click();await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('测试：预览读取失败'));assert.equal(await page.locator('#preview-box').isVisible(),false);assert.equal(await page.locator('#preview').isEnabled(),true);
 await page.evaluate(()=>{restoreRenameMessage();const original=chrome.runtime.sendMessage;chrome.runtime={...chrome.runtime,sendMessage:m=>m.cmd==='renamePreview'?new Promise(()=>{}):original(m)};const timer=window.setTimeout;window.restoreTimer=()=>window.setTimeout=timer;window.setTimeout=(fn,ms,...args)=>timer(fn,ms===45000?100:ms,...args);});
 await page.locator('#preview').click();await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('等待引擎响应超时'));assert.equal(await page.locator('#preview').isEnabled(),true);
 await page.screenshot({path:path.join(qa,'preview-timeout.png')});
 await page.evaluate(()=>{restoreTimer();restoreRenameMessage();});await page.locator('#preview').click();await page.locator('#preview-box').waitFor({state:'visible'});
 const state=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'renameStatus'}));assert.equal(state.data,null);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#selection-info').textContent.includes('完整列表'));assert.match(await page.locator('#preview-log').innerText(),/等待引擎响应超时/);

 assert.deepEqual(errors,[]);console.log('0.3.50 Electron UI PASS: 3430 accounts / 34300 unique candidates, immediate progress, pagination, automatic focus, explicit error, timeout recovery, retry, retained page diagnostics; no rename started.');
}catch(e){console.error(e,errors);if(app){const p=(await app.windows()).find(p=>p.url().includes('rename/'));if(p)console.error(await p.locator('body').innerText());if(p)await p.screenshot({path:path.join(qa,'failure.png')}).catch(()=>{});}throw e;}finally{clearTimeout(deadline);if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,1500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
