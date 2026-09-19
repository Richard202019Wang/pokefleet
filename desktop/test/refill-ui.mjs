import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-refill-ui-')),display=910+Math.floor(Math.random()*80),sleep=ms=>new Promise(r=>setTimeout(r,ms));let app,x;
try{
 if(process.env.POKEFLEET_XVFB){x=spawn(process.env.POKEFLEET_XVFB,[':'+display,'-screen','0','1600x1000x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:'/tmp/pokefleet-xvfb/usr/lib/x86_64-linux-gnu'},stdio:'ignore'});await sleep(1000);}
 app=await _electron.launch({executablePath:require('electron'),args:[...(process.platform==='linux'?['--no-sandbox','--no-zygote','--disable-gpu']:[]),root],env:{...process.env,DISPLAY:process.env.POKEFLEET_XVFB?'127.0.0.1:'+display:process.env.DISPLAY,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const first=await app.firstWindow(),page=(await app.windows()).find(p=>p.url().includes('popup.html'))??first;page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 assert.equal((await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}))).ok,true);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false&&!!document.querySelector('#plan-scroll'));
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());
 await page.locator('[data-plan-step="accounts"]').click();await page.locator('#fleet-onboard').check();
 await page.locator('[data-plan-step="formation"]').click();await page.locator('#fleet-tether').uncheck();await page.locator('#fleet-refill-mode').selectOption('individual');
 await page.locator('[data-plan-step="finish"]').click();await page.locator('#fleet-refill-onboard').fill('2');assert.equal(await page.locator('#fleet-refill-onboard').isEnabled(),true);await page.locator('#fleet-refill-max').fill('5');
 await page.locator('[data-plan-step="tasks"]').click();await page.locator('#fleet-tasks input[value="raider"]').check();
 assert.match(await page.locator('#guided-plan-summary').count()?await page.locator('#guided-plan-summary').innerText():await page.locator('#tab-fleet').innerText(),/初始化/);
 await page.locator('#scheme-saveas').click();await page.locator('.pf-dialog input[name="name"]').fill('补位初始化 UI');await page.locator('.pf-dialog button[type="submit"]').click();await page.waitForFunction(()=>document.querySelector('#scheme-select').value!=='');
 await page.locator('[data-plan-step="finish"]').click();await page.locator('#fleet-refill-onboard').fill('4');await page.locator('#scheme-load').click();await page.waitForFunction(()=>document.querySelector('#fleet-refill-onboard').value==='2');assert.equal(await page.locator('#fleet-refill-onboard').inputValue(),'2');
 // Live queue replacement must preserve the user's active search, page and caret.
 const queue=await page.evaluate(async()=>{
  const m=await import('/run-tools.js'),host=document.createElement('section');document.body.append(host);
  const f={id:'queue-ui',state:'running',refill:{key:'queue-test',queue:Array.from({length:45},(_,i)=>({cid:i+1,kind:'retry',display:'account'+i,attempt:2}))}};
  m.queueView(host,f,()=>{});const search=host.querySelector('input'),filter=host.querySelector('select');filter.value='retry';filter.dispatchEvent(new Event('change'));search.value='account';search.dispatchEvent(new Event('input'));search.focus();search.setSelectionRange(2,4);host.querySelector('details>button:last-child').click();search.focus();
  m.rememberQueueState(host);host.replaceChildren();m.queueView(host,{...f,refill:{...f.refill,queue:[...f.refill.queue,{cid:99,kind:'retry',display:'account99',attempt:2}]}},()=>{});
  const nextSearch=host.querySelector('input');const result={search:nextSearch.value,filter:host.querySelector('select').value,focused:document.activeElement===nextSearch,selection:[nextSearch.selectionStart,nextSearch.selectionEnd],page:host.querySelector('details>span').textContent,diagnostics:host.querySelectorAll('.refill-action-row button').length};
  host.querySelector('details').open=false;await new Promise(r=>setTimeout(r,0));m.rememberQueueState(host);host.replaceChildren();m.queueView(host,f,()=>{});result.open=host.querySelector('details').open;host.remove();return result;
 });
 assert.equal(queue.search,'account');assert.equal(queue.filter,'retry');assert.equal(queue.focused,true);assert.deepEqual(queue.selection,[2,4]);assert.match(queue.page,/2\/3/);assert.equal(queue.open,false);assert.ok(queue.diagnostics>0);
 assert.deepEqual(errors,[]);console.log('Refill UI: onboarding settings saved and restored; live queue search, page, caret, expansion and diagnostic entries PASS');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),sleep(3000)]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
