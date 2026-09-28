import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.69'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-random-0369-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1869;const deadline=setTimeout(()=>{console.error('UI timeout');process.exit(1)},90000);
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,900));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_RENAME_QA:'1',POKEFLEET_RANDOM_RENAME_QA:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push({message:e.message,stack:e.stack,name:e.name}));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 await page.waitForFunction(async()=>(await chrome.runtime.sendMessage({cmd:'renameStatus'})).ok);
 const login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'rename-qa',password:'test-only',remember:true}));assert.equal(login.ok,true,login.error);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.locator('.desktop-navigation [data-open="rename"]').click();await page.waitForURL('**/rename/index.html');
 await page.waitForFunction(()=>document.querySelector('#selection-info')?.textContent.includes('完整列表'));
 await page.locator('#search').fill('CID 1');await page.getByRole('button',{name:'只选此号',exact:true}).click();
 await page.locator('#name-mode').selectOption('random');assert.equal(await page.locator('#random-name-help').isVisible(),true);assert.equal(await page.locator('#name-layout').isVisible(),false);
 await page.locator('#preview').click();await page.locator('#preview-box').waitFor({state:'visible'});
 assert.match(await page.locator('#preview-rows').innerText(),/LettersOnly/);const target=await page.locator('#preview-rows tr td').nth(2).innerText();assert.match(target,/^[A-Z][a-z]{9,11}$/);
 await page.setViewportSize({width:1440,height:1050});await page.screenshot({path:path.join(qa,'rename-preview.png'),fullPage:true});
 await page.locator('#start').click();await page.waitForFunction(()=>document.querySelector('#progress').textContent.includes('已结束'),{},{timeout:25000});
 const state=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'renameStatus'}));assert.equal(state.data.rows[0].status,'success');assert.equal(state.data.rows[0].attempt,1);assert.notEqual(state.data.rows[0].currentName,target);assert.match(state.data.rows[0].currentName,/^[A-Z][a-z]{9,11}$/);
 const csv=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'exportProfileCsv'}));assert.ok(csv.data.content.includes(state.data.rows[0].currentName));
 await page.locator('#filter').selectOption('failed');assert.equal(await page.locator('#result-rows tr').count(),0);await page.locator('#filter').selectOption('success');assert.equal(await page.locator('#result-rows tr').count(),1);
 await page.locator('#progress').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'rename-result.png')});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#progress').textContent.includes('已结束'));assert.equal(await page.locator('#result-rows tr').count(),1);
 assert.deepEqual(errors,[]);console.log('0.3.69 Electron rename UI PASS: navigation, search, preview, conflict succession, fully random no-digit login supported, verified mapping, result filter and persisted reload.');
}catch(e){console.error(e,errors);if(app){const p=(await app.windows()).find(p=>p.url().includes('rename/'));if(p)console.error(await p.locator('body').innerText());if(p)await p.screenshot({path:path.join(qa,'failure.png')}).catch(()=>{});}throw e;}finally{clearTimeout(deadline);if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,1500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
