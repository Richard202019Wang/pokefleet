import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.31'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0331-')),helpers=process.env.PF_QA_TOOLS||'/workspace/scratch/2ebe9e500296/release-tools-0326';fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':1041','-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac','-xkbdir',helpers+'/root/usr/share/X11/xkb'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:1041',FONTCONFIG_FILE:helpers+'/fonts.conf',POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.on('pageerror',e=>{errors.push(e.stack);console.error('PAGE ERROR',e.stack);});page.setDefaultTimeout(12000);
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 assert.equal((await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}))).ok,true);await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.locator('[data-open="inventory"]').click();await page.waitForURL('**/dashboard.html');await page.waitForFunction(()=>document.querySelector('#collection-account'));
 await page.evaluate(async()=>{
  const {replaceAccountSnapshot}=await import('../lib/inventory_db.js'),{normalizeInventorySnapshot:normalize}=await import('../lib/inventory_normalize.js');
  for(let cid=1;cid<=105;cid++)await replaceAccountSnapshot(normalize({credential:{id:cid,label:`PAGE_${String(cid).padStart(3,'0')}`,auth_username:`page-${cid}`},player:{level:40,max_pokemon_storage:1000,max_item_storage:10,total_items:20},pokemon:{data:cid===1?Array.from({length:181},(_,i)=>({pokemon_id:String(10000+i),pokedex_id:25,pokemon_name:`PageMon${i}`,cp:100+i})):[]},inventory:{data:{items:Array.from({length:cid===1?73:1},(_,i)=>({item_id:1+i,count:20}))}},capturedAt:Date.now()}));
 });
 await page.reload();await page.waitForFunction(()=>document.querySelector('.account-card'));await page.setViewportSize({width:1360,height:960});
 const nav=label=>page.getByRole('navigation',{name:label,exact:true});
 const assertPage=async(pager,p,all)=>{await page.waitForFunction(({label,p,all})=>{const e=[...document.querySelectorAll('.pf-pagination')].find(e=>e.getAttribute('aria-label')===label);return e?.querySelector('.pf-page-info').textContent.includes(`第 ${p} / ${all} 页`)&&e.getAttribute('aria-busy')==='false';},{label:await pager.getAttribute('aria-label'),p,all});};
 const jump=async(pager,text,enter=true)=>{await pager.locator('input').fill(text);if(enter)await pager.locator('input').press('Enter');else await pager.getByRole('button',{name:'跳转',exact:true}).click();};
 // Finder: real indexed inventory, first/last, next/prev, invalid and out-of-range input.
 await page.locator('[data-view="finder"]').click();await page.locator('#finder-run').click();let pager=nav('精灵查找分页');await assertPage(pager,1,4);
 await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,4,4);assert.equal(await page.locator('#pokemon-list .pokemon-card').count(),1);
 await pager.getByRole('button',{name:'首页',exact:true}).click();await assertPage(pager,1,4);
 await jump(pager,'3');await assertPage(pager,3,4);assert.equal(await page.locator('#pokemon-list .pokemon-card').count(),60);
 await pager.getByRole('button',{name:'上一页',exact:true}).click();await assertPage(pager,2,4);await pager.getByRole('button',{name:'下一页',exact:true}).click();await assertPage(pager,3,4);
 for(const invalid of ['', 'abc','1.5']){await jump(pager,invalid);assert.equal(await pager.locator('[aria-invalid=true]').count(),1);await assertPage(pager,3,4);}
 await jump(pager,'999');await assertPage(pager,4,4);await jump(pager,'0');await assertPage(pager,1,4);await jump(pager,'２',false);await assertPage(pager,2,4);
 await pager.locator('input').fill('3');await page.waitForTimeout(5500);assert.equal(await pager.locator('input').inputValue(),'3','background check must preserve a page draft');await pager.getByRole('button',{name:'跳转',exact:true}).click();await assertPage(pager,3,4);
 await pager.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'finder-pages-light.png')});
 await page.locator('#finder-query').fill('no-such-pokemon');await page.locator('#finder-run').click();await page.waitForFunction(()=>document.querySelector('#finder-pager').hidden);
 // Account modal Pokémon and items preserve the respective filter and page model.
 await page.locator('[data-view="accounts"]').click();await page.locator('#account-query').fill('PAGE_001');await page.locator('.account-card').click();pager=nav('账号精灵分页');await assertPage(pager,1,4);await jump(pager,'3');await assertPage(pager,3,4);await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,4,4);assert.equal(await page.locator('.account-pokemon-pane .pokemon-card').count(),1);
 await page.locator('[data-account-tab="items"]').click();pager=nav('道具库存分页');await assertPage(pager,1,3);await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,3,3);assert.equal(await page.locator('.item-card').count(),1);await jump(pager,'2',false);await assertPage(pager,2,3);await page.locator('#dialog-close').click();
 // Capacity: same selector filters, 105 accounts over three pages.
 await page.locator('[data-view="capacity"]').click();pager=nav('容量整理分页');await assertPage(pager,1,3);await jump(pager,'3');await assertPage(pager,3,3);assert.equal(await page.locator('#capacity-rows tr').count(),5);await pager.getByRole('button',{name:'首页',exact:true}).click();await assertPage(pager,1,3);
 await page.locator('#capacity-query').fill('PAGE_001');await assertPage(pager,1,1);assert.equal(await pager.locator('button:disabled').count(),5);
 // Actual collection catalog, all paginated collection tabs share this control.
 await page.locator('[data-view="collection"]').click();await page.locator('[data-collection-tab="dex"]').click();await page.locator('#collection-dex-state').selectOption('all');await page.waitForFunction(()=>document.querySelector('.collection-content .pf-pagination'));
 pager=nav('图鉴与统计分页');const totalPages=await pager.locator('.pf-page-info').innerText().then(s=>Number(s.match(/\/ ([\d,]+) 页/)[1].replaceAll(',','')));assert.ok(totalPages>3);
 await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,totalPages,totalPages);await jump(pager,'2');await assertPage(pager,2,totalPages);await pager.getByRole('button',{name:'首页',exact:true}).click();await assertPage(pager,1,totalPages);
 await page.evaluate(()=>pfAppearance.set('dark'));await page.setViewportSize({width:840,height:640});await pager.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'collection-pages-dark-small.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 console.log('Warehouse pagination passed: finder, account Pokémon/items, capacity and collection, invalid/empty/full-width inputs, first/last, preserved page draft, empty/single page.');
 // A clean same-origin harness mounts the production popup/runtime modules with synthetic data.
 const harness=path.join(root,'core/ui/pagination-qa.html');fs.writeFileSync(harness,'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../popup/popup.css"><link rel="stylesheet" href="/feature-ui.css"><link rel="stylesheet" href="/desktop.css"></head><body></body></html>');
 await page.goto(new URL('../ui/pagination-qa.html',page.url()).href);
 await page.evaluate(async()=>{
  chrome.storage={local:{get:async()=>({}),set:async()=>{}}};
  const html=await(await fetch('../popup/popup.html')).text(),doc=new DOMParser().parseFromString(html,'text/html');
  const radio=document.createElement('input');radio.type='radio';radio.name='fleet-pool';radio.value='names';radio.checked=true;document.body.append(radio,doc.querySelector('#fleet-range-row'),doc.querySelector('#fleet-name-panel'));
  const {installAccountListUI}=await import('../popup/account_lists.js');const credentials=Array.from({length:155},(_,i)=>({id:i+1,label:`Name_${i+1}`,auth_username:`name${i+1}`}));
  installAccountListUI({getState:()=>({credentials,keepProtected:new Set()}),refresh:async()=>{},changed:()=>{},askName:async()=>null});document.querySelector('#fleet-name-text').value=credentials.map(r=>r.auth_username).join('\n');document.querySelector('#fleet-name-preview').click();
 });
 pager=nav('账号名单分页');await assertPage(pager,1,4);await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,4,4);assert.equal(await page.locator('.name-result-row').count(),5);await jump(pager,'2');await assertPage(pager,2,4);assert.match(await page.locator('.name-result-row').first().innerText(),/name51/);
 await page.evaluate(async()=>{
  document.body.replaceChildren();const host=document.createElement('section');host.id='qa-queue';document.body.append(host);
  globalThis.qaQueue={id:'qa-pages',state:'running',executionQueue:Array.from({length:85},(_,i)=>({cid:i+1,display:`Queue_${i+1}`,kind:'pending',attempt:1}))};const mod=await import('/run-tools.js');globalThis.qaQueueModule=mod;mod.queueView(host,qaQueue,()=>{});
 });
 pager=nav('待执行队列分页');await assertPage(pager,1,5);await jump(pager,'3');await assertPage(pager,3,5);assert.match(await page.locator('.refill-action-row').first().innerText(),/Queue_41/);
 await pager.locator('input').fill('5');await page.evaluate(()=>{const host=document.querySelector('#qa-queue');qaQueueModule.rememberQueueState(host);host.replaceChildren();qaQueueModule.queueView(host,qaQueue,()=>{});});assert.equal(await pager.locator('input').inputValue(),'5');assert.equal(await pager.locator('input').evaluate(e=>e===document.activeElement),true);await pager.locator('input').press('Enter');await assertPage(pager,5,5);assert.equal(await page.locator('.refill-action-row').count(),5);
 await page.evaluate(async()=>{
  document.body.innerHTML='<section id="tab-run"><h1 class="desktop-page-heading">运行</h1></section>';
  const report={runId:'qa-report',startedAt:Date.now(),group:'QA',state:'done',counts:{completed:125},pending:0,note:'测试结果',rows:Array.from({length:125},(_,i)=>({cid:i+1,label:`Report_${i+1}`,outcome:'completed',page:1,loop:1}))};
  chrome.runtime={sendMessage:async m=>m.cmd==='getRunReports'?{ok:true,data:{current:report,history:[]}}:{ok:false,error:'Unexpected test command'}};
  (await import('/run-tools.js')).installRunTools();document.dispatchEvent(new CustomEvent('pokefleet:fleet',{detail:{id:'qa-report',state:'done',runSummary:{counts:{completed:125},pending:0}}}));
 });
 await page.getByRole('button',{name:'运行结果总结',exact:true}).click();pager=nav('运行结果分页');await assertPage(pager,1,4);await pager.getByRole('button',{name:'末页',exact:true}).click();await assertPage(pager,4,4);assert.match(await page.locator('.report-rows p').first().innerText(),/Report_121/);await jump(pager,'2');await assertPage(pager,2,4);assert.match(await page.locator('.report-rows p').first().innerText(),/Report_41/);
 await pager.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'report-pages-small.png')});fs.rmSync(harness);
 assert.deepEqual(errors,[]);console.log('Pagination 0.3.31 Electron passed: all eight integration paths; account-list/report/queue data slices, queue re-render preserves typed page and focus; light/dark 840px layout.');
}catch(error){if(app){const p=(await app.windows()).find(p=>!p.url().includes('engine.html'));if(p)await p.screenshot({path:path.join(qa,'failure.png')}).catch(()=>{});}throw error;}finally{fs.rmSync(path.join(root,'core/ui/pagination-qa.html'),{force:true});if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
