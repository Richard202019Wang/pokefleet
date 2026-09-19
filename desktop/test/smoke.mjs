import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
import {verifyWorkbench} from './workbench.mjs';
import {verifyLoginLayout,verifyConsoleLayout,verifySecondaryLayout,verifyUtilityLayout} from './layout.mjs';
const require=createRequire(import.meta.url);const {_electron:electron}=require('playwright-core');
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-electron-')),display=150+Math.floor(Math.random()*300);let x,app;
fs.mkdirSync(path.join(root,'qa'),{recursive:true});
async function poll(page,fn,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){if(await page.evaluate(fn))return;await new Promise(r=>setTimeout(r,250));}throw new Error('Desktop state did not reach expected condition: '+fn.toString());}
async function quitApplication(){
 const child=app.process();
 const exited=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Desktop did not exit cleanly')),20000);child.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal});});});
 // macOS can tear down the inspector before replying to the quit evaluation.
 // Accept that transport error only after verifying an actual clean process exit.
 const [request,exit]=await Promise.allSettled([app.evaluate(()=>global.__pfTest.quit()),exited]);
 if(exit.status==='rejected')throw exit.reason;
 assert.equal(exit.value.code,0);assert.equal(exit.value.signal,null);
 if(request.status==='rejected'&&!/Execution context was destroyed|Target.*closed/i.test(request.reason.message))throw request.reason;
 await app.close();app=null;
}
const launch=(manualDmg=false)=>electron.launch({executablePath:require('electron'),args:[...(process.platform==='linux'?['--no-sandbox','--no-zygote','--disable-gpu']:[]),root],env:{...process.env,DISPLAY:process.env.POKEFLEET_XVFB?'127.0.0.1:'+display:process.env.DISPLAY,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_FAKE_DMG:manualDmg?'1':'0',POKEFLEET_TEST_DATA:data},timeout:30000});
try{
 if(process.env.POKEFLEET_XVFB){x=spawn(process.env.POKEFLEET_XVFB,[':'+display,'-screen','0','1600x1000x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:'/tmp/pokefleet-xvfb/usr/lib/x86_64-linux-gnu'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(root,'qa/xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));}
 app=await launch();
 app.process().stderr.on('data',d=>fs.appendFileSync(path.join(root,'qa/electron-stderr.log'),d));
 const page=await app.firstWindow();page.setDefaultTimeout(15000);
 for(const w of await app.windows()){w.on('pageerror',e=>console.log('PAGE ERROR',e.message));w.on('console',m=>{if(m.type()==='error')console.log('CONSOLE ERROR',m.text());});}
 console.log('Windows:',(await app.windows()).map(w=>w.url()));
 console.log('Preload:',await page.evaluate(()=>({url:location.href,chrome:typeof chrome,desktop:typeof pfDesktop,body:document.body?.innerText.slice(0,300)})));
 await page.waitForFunction(()=>typeof chrome?.runtime?.sendMessage==='function');
 const ui=(await app.windows()).find(w=>w.url().includes('popup.html'))??page;ui.setDefaultTimeout(15000);
 await poll(ui,async()=> (await pfDesktop.call('desktop.status')).ready,20000);
 const status=await ui.evaluate(()=>pfDesktop.call('desktop.status'));assert.equal(status.ready,true);
 assert.equal(status.core,JSON.parse(fs.readFileSync(path.join(root,'core/manifest.json'),'utf8')).version);
 assert.equal(await ui.evaluate(()=>typeof require),'undefined');
 const state=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getState'}));assert.equal(state.ok,true);assert.equal(state.data.loggedIn,false);
 await verifyLoginLayout(app,ui,path.join(root,'qa'));
 const login=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'fake',remember:true}));assert.equal(login.ok,true,login.error);
 const after=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getState'}));assert.equal(after.ok,true,after.error);assert.equal(after.data.loggedIn,true);
 await ui.reload();await ui.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);assert.ok((await ui.textContent('body')).includes('Desktop QA'));
 await ui.screenshot({path:path.join(root,'qa/desktop-console.png')});
 await verifyWorkbench(ui,path.join(root,'qa'));
 await verifyConsoleLayout(app,ui,path.join(root,'qa'));
 await verifyUtilityLayout(app,ui,path.join(root,'qa'));
 await ui.evaluate(()=>chrome.storage.local.set({qa:42}));await ui.reload();assert.equal(await ui.evaluate(async()=>(await chrome.storage.local.get('qa')).qa),42);
 const blocked=await ui.evaluate(async()=>{try{await pfDesktop.fetch({id:'test',url:'https://play.livepokemap.com/api/auth/login',method:'POST',body:'{}'});return false;}catch{return true;}});assert.equal(blocked,true);
 const workspaceId=await app.evaluate(()=>global.__pfTest.getConsole().id);
 async function navigate(name){
  await ui.locator(`[data-open="${name}"]`).click();
  await ui.waitForURL(name==='console'?'**/popup.html':name==='settings'?'**/desktop.html':'**/dashboard.html');
  await ui.waitForFunction(()=>typeof globalThis.pfDesktopBeforeNavigate==='function');
  if(name==='console')await ui.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
  assert.equal(await app.evaluate(()=>global.__pfTest.getConsole().id),workspaceId);
  assert.equal((await app.windows()).length,2,'one workspace window plus hidden engine only');
 }
 await ui.locator('.desktop-navigation [data-open="plans"]').click();await ui.locator('[data-plan-step="finish"]').click();await ui.locator('#fleet-battle-mode').selectOption('timer');await ui.locator('#fleet-soak-min').fill('13');
 await navigate('inventory');const inventory=ui;
 await inventory.waitForSelector('#finder-run',{state:'attached'});
 await verifySecondaryLayout(app,inventory,path.join(root,'qa'),'warehouse');
 await navigate('settings');const settingsWindow=ui;
 assert.ok(settingsWindow);await settingsWindow.locator('[data-settings-tab="update"]').click();await settingsWindow.waitForSelector('#installed-version');
 await verifySecondaryLayout(app,settingsWindow,path.join(root,'qa'),'settings');
 assert.ok((await settingsWindow.locator('#installed-version').textContent()).includes(status.version));
 await settingsWindow.locator('#update-check').click();
 await settingsWindow.waitForFunction(()=>document.querySelector('#update-state').textContent.includes('0.99.0'));
 assert.equal(await settingsWindow.locator('#update-download').isVisible(),true);
 await settingsWindow.locator('#update-download').click();
 await settingsWindow.waitForFunction(()=>document.querySelector('#update-state').textContent.includes('下载完成'));
 assert.equal(await settingsWindow.locator('#update-install').isVisible(),true);
 await settingsWindow.screenshot({path:path.join(root,'qa/settings-update-downloaded.png')});
 await navigate('console');
 await ui.locator('.desktop-navigation [data-open="plans"]').click();
 assert.equal(await ui.locator('#fleet-soak-min').inputValue(),'13');
 assert.equal(await ui.locator('[data-tab="fleet"]').getAttribute('class').then(c=>c.includes('active')),true);
 await ui.evaluate(()=>globalThis.workspaceSentinel=123);
 for(let i=0;i<3;i++)await ui.locator('.desktop-navigation [data-open="console"]').click();
 assert.equal(await ui.evaluate(()=>globalThis.workspaceSentinel),123);

 // The warehouse overview owns the window action; it is absent from the sidebar.
 await ui.locator('.desktop-navigation [data-open="accounts"]').click();
 await ui.locator('.workbench-subnav [data-workbench-tab="inventory"]').click();
 assert.equal(await ui.locator('.desktop-sidebar #desktop-inventory-window').count(),0);
 // An explicitly detached inventory keeps the console alive and reuses its window.
 const detachedOpened=app.waitForEvent('window');
 await ui.locator('#desktop-inventory-window').click();
 const detached=await detachedOpened;await detached.waitForURL('**/dashboard.html?detached=inventory');
 await detached.waitForSelector('#finder-run',{state:'attached'});
 assert.equal(await ui.evaluate(()=>globalThis.workspaceSentinel),123);
 assert.equal((await app.windows()).length,3);
 for(let i=0;i<3;i++)await ui.locator('#desktop-inventory-window').click();
 assert.equal((await app.windows()).length,3,'repeat opens focus the existing warehouse');
 assert.equal(await detached.locator('#desktop-space-select').isDisabled(),true);
 await ui.evaluate(()=>chrome.storage.local.set({qaDetached:71}));
 assert.equal(await detached.evaluate(async()=>(await chrome.storage.local.get('qaDetached')).qaDetached),71);
 await ui.evaluate(()=>pfAppearance.set('dark'));
 await detached.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
 await ui.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
 await ui.evaluate(()=>pfAppearance.set('system'));
 await app.evaluate(({nativeTheme})=>{nativeTheme.themeSource='light';});
 await detached.waitForFunction(()=>document.documentElement.dataset.theme==='light');
 await ui.waitForFunction(()=>document.documentElement.dataset.theme==='light');
 await app.evaluate(({nativeTheme})=>{nativeTheme.themeSource='system';});
 await ui.evaluate(()=>pfAppearance.set('light'));
 await detached.locator('#warehouse-split-toggle').click();
 await detached.locator('#warehouse-console').waitFor();
 await detached.screenshot({path:path.join(root,'qa/warehouse-split.png')});
 await detached.locator('#warehouse-split-toggle').click();
 await detached.screenshot({path:path.join(root,'qa/warehouse-independent.png')});
 await detached.close();assert.equal((await app.windows()).length,2);
 assert.equal(await ui.evaluate(()=>globalThis.workspaceSentinel),123);
 const candy=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'inventoryCandyPrepare',credentialId:1}));assert.equal(candy.ok,false);
 let engine=(await app.windows()).find(w=>w.url().includes('engine.html'));
 const run=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'startFleet',cfg:{poolIds:[1],batchSize:1,autoBatchSize:false,loops:1,tether:false,onboardEnabled:false,specialResearchEnabled:false,coordEnabled:false,taskTypes:['raider'],taskGapMs:0,soakMs:600000,earlyExit:false,battleFinish:{mode:'timer'}}}));assert.equal(run.ok,true,run.error);
 await poll(ui,async()=>{const r=await chrome.runtime.sendMessage({cmd:'getFleet'});if(r.data?.state==='error')throw new Error(r.data.message);return r.data?.phase==='soak';});
 const blockedUpdate=await ui.evaluate(()=>pfDesktop.call('update.install'));
 assert.equal(blockedUpdate.phase,'downloaded');assert.ok(blockedUpdate.message.includes('轮换'));
 const beforeCrash=(await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}))).data;
 await ui.evaluate(()=>document.querySelector('#tabs [data-tab="run"]').click());
 await ui.locator('#live-dashboard').waitFor();
 assert.equal(await ui.locator('#live-dashboard .account-tile').count(),1);
 assert.notEqual(await ui.locator('#live-dashboard .account-state').innerText(),'待执行','non-battle monitor runs expose actual lifecycle state');
 const dynamic=await ui.evaluate(original=>{
   const board=document.querySelector('#live-dashboard'),f=structuredClone(original);f.battleProgress=null;
   const row={cid:f.batch.accounts[0].id,checkedAt:Date.now(),state:'active',reason:'盖章 2/8',rallyId:'qa-nagasaki',name:'QA 集章'};
   f.accountProgress={rows:[row],onlineCount:1,checkedAt:row.checkedAt};f.phase='soak';
   const render=()=>document.dispatchEvent(new CustomEvent('pokefleet:fleet',{detail:f}));render();
   const tile=board.querySelector('.account-tile');tile.open=true;
   row.state='retry';row.reason='等待活动列表更新，稍后复查';render();
   const retry=tile.dataset.state==='retry'&&tile.open&&tile===board.querySelector('.account-tile');
   row.state='done';row.reason='奖励目标已完成';render();
   const done=tile.dataset.state==='done'&&board.querySelector('.metric-done strong').textContent==='1/1';
   f.phase='teardown';row.state='stopping';render();
   const phase=board.querySelector('[data-current="true"]').dataset.phase;
   return {retry,done,phase};
 },beforeCrash);
 assert.deepEqual(dynamic,{retry:true,done:true,phase:'teardown'});
 await ui.screenshot({path:path.join(root,'qa/live-run.png')});
 // Twenty-account projection fixture; never dispatches or changes the engine.
 await ui.evaluate(original=>{
   const f=structuredClone(original);delete f.accountProgress;f.taskSummary='Raid · 界面测试数据';f.cursor=20;f.poolTotal=100;f.batch.size=20;f.batch.activatedCount=20;
   f.batch.accounts=Array.from({length:20},(_,i)=>({id:i+1,index:i+1,label:'QA '+String(i+1).padStart(2,'0'),display:'测试账号 '+(i+1)}));
   f.battleProgress={type:'raider',done:15,total:20,required:20,battling:3,catching:2,active:5,unknown:0,errors:0,checkCount:12,lastSuccessAt:Date.now(),tail:{deadline:Date.now()+120000,targets:[16,17,18,19,20].map(cid=>({cid,released:false}))},rows:f.batch.accounts.map((a,i)=>({cid:a.id,taskId:String(a.id),state:i<15?'done':'active',activity:i<15?'settled':i<18?'battle':'catching',reason:i<15?'Paused':i<18?'Battle in progress...':'Catching raid boss...'}))};
   document.dispatchEvent(new CustomEvent('pokefleet:fleet',{detail:f}));
 },beforeCrash);
 assert.equal(await ui.locator('#live-dashboard .account-tile').count(),20);
 assert.equal(await ui.locator('#live-dashboard .metric-catching strong').innerText(),'2');
 for(const theme of ['light','dark']){
   await ui.evaluate(t=>pfAppearance.set(t),theme);
   // Finish theme transitions before capture; a mid-transition frame can show
   // dark text colors over the still-light card and button backgrounds.
   await ui.screenshot({path:path.join(root,'qa','live-preview-'+theme+'.png'),animations:'disabled'});
   assert.equal(await ui.locator('.account-tile').nth(1).evaluate(el=>{const sample=document.createElement('div');sample.style.background='var(--desktop-soft)';document.body.append(sample);const matches=getComputedStyle(el).backgroundColor===getComputedStyle(sample).backgroundColor;sample.remove();return matches;}),true);
 }
 await ui.evaluate(()=>pfAppearance.set('light'));
 await ui.evaluate(f=>document.dispatchEvent(new CustomEvent('pokefleet:fleet',{detail:f})),beforeCrash);


 await navigate('inventory');await navigate('settings');await navigate('console');
 assert.equal((await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}))).data.id,beforeCrash.id);
 console.log('Checkpoint before crash:',beforeCrash.phase,beforeCrash.batch.taskCount);
 await app.evaluate(()=>global.__pfTest.crash());
 await new Promise(r=>setTimeout(r,3500));
 await poll(ui,async()=> (await pfDesktop.call('desktop.status')).ready,20000);
 const recovered=(await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}))).data;
 console.log('Checkpoint after crash:',recovered.phase,recovered.batch.taskCount);
 assert.equal(recovered.id,beforeCrash.id);assert.equal(recovered.phase,'soak');assert.equal(recovered.batch.taskCount,beforeCrash.batch.taskCount);
 engine=(await app.windows()).find(w=>w.url().includes('engine.html'));
 const stopped=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'stopFleet'}));assert.equal(stopped.ok,true,stopped.error);
 await poll(ui,async()=> (await chrome.runtime.sendMessage({cmd:'getFleet'})).data?.stopCleanup?.done===true);
 await engine.evaluate(async()=>{const m=await import('./core/lib/inventory_db.js'.replace('./core','../core'));await m.replaceAccountSnapshot({account:{credentialId:'1',label:'Desktop QA',capturedAt:Date.now(),pokemonCount:1,maxPokemonStorage:1,itemCount:100,maxItemStorage:100,itemCountReliable:true,rareCandy:120,rareCandyXl:8},pokemon:[{key:'1:123',credentialId:'1',speciesId:25,instanceId:'123',name:'Pikachu',nameKey:'pikachu',cp:200,iv:100,shiny:1}],items:{}});});
 await navigate('inventory');
 assert.equal(await inventory.evaluate(async()=>{const m=await import('../lib/inventory_db.js');return (await m.getAccountSnapshot('1')).pokemon.length;}),1);
 await inventory.waitForSelector('#capacity-warning');
 await inventory.locator('[data-view="capacity"]').click();
 await inventory.waitForFunction(()=>document.querySelector('#capacity-rule-source').textContent.length>0);
 assert.equal(await inventory.locator('#capacity-rows tr').count(),1);
 await inventory.locator('#capacity-rows input[type="checkbox"]').check();
 await inventory.locator('#capacity-regular-enabled').check();
 const capacityBefore=await inventory.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}));
 await inventory.locator('#capacity-review').click();await inventory.locator('.capacity-confirm').waitFor();
 assert.match(await inventory.locator('.capacity-confirm').innerText(),/1 个账号/);
 await inventory.locator('.capacity-confirm button').filter({hasText:'取消'}).click();
 assert.deepEqual(await inventory.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'})),capacityBefore,'capacity review does not execute');
 for(const view of ['accounts','finder','capacity','backup']){await inventory.locator(`[data-view="${view}"]`).click();await inventory.screenshot({path:path.join(root,'qa',`warehouse-${view}.png`)});}
 await inventory.locator('[data-view="finder"]').click();await inventory.locator('#finder-run').click();await inventory.screenshot({path:path.join(root,'qa/desktop-inventory.png')});
 const backupPath=path.join(data,'test-backup');fs.mkdirSync(backupPath);
 await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]});},backupPath);
 await inventory.locator('[data-view="backup"]').click();await inventory.locator('#choose-backup').click();
 await poll(inventory,async()=>!!(await pfDesktop.call('desktop.status')).backup.directory);
 assert.equal(await inventory.evaluate(async()=> (await import('../lib/inventory_db.js')).backupAll()),1);
 const folder=(await inventory.evaluate(()=>pfDesktop.call('desktop.status'))).backupFolder;
 assert.equal(JSON.parse(fs.readFileSync(path.join(folder,'accounts/1.json'))).pokemon.length,1);
 const archive=path.join(data,'inventory.zip');await app.evaluate(({dialog},p)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:p});},archive);
 await inventory.locator('#archive-save').click();await inventory.waitForFunction(()=>document.querySelector('#archive-state').textContent.startsWith('备份完成'));
 assert.equal(fs.readFileSync(archive).readUInt16LE(),0x4b50);
 await inventory.evaluate(async()=> (await import('../lib/inventory_db.js')).clearInventoryIndex());
 await inventory.locator('#archive-file').setInputFiles(archive);await inventory.waitForFunction(()=>document.querySelector('#archive-state').textContent.startsWith('恢复完成'));
 assert.equal(await inventory.evaluate(async()=> (await (await import('../lib/inventory_db.js')).getAccountSnapshot('1')).pokemon.length),1);
 await inventory.evaluate(async()=> (await import('../lib/inventory_db.js')).clearInventoryIndex());
 await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]});},folder);
 await inventory.locator('#restore-backup').click();await poll(inventory,async()=>!!await (await import('../lib/inventory_db.js')).getAccountSnapshot('1'));
 await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
 await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'stopInventoryCapture'}));
 let failedInstall;
 for(let attempt=0;attempt<40;attempt++){
  failedInstall=await ui.evaluate(()=>pfDesktop.call('update.install'));
  if(failedInstall.phase==='error'||!failedInstall.message.includes('请求正在处理'))break;
  await new Promise(r=>setTimeout(r,250));
 }
 console.log('Update install result:',failedInstall);
 assert.equal(failedInstall.phase,'error',failedInstall.message);assert.ok(failedInstall.message.includes('QA installer failure'));
 assert.equal((await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}))).ok,true);
 const configPath=path.join(data,'config.json');await app.evaluate(({dialog},p)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:p});},configPath);
 await ui.evaluate(()=>pfDesktop.call('settings.export'));const config=JSON.parse(fs.readFileSync(configPath));assert.equal(config.format,'PokeFleetSettings');assert.equal(config.settings.pokefleet_auth_vault_v1,undefined);
 config.settings.pokefleet_theme='light';config.settings.pokefleet_schedules_v1=[];fs.writeFileSync(configPath,JSON.stringify(config));
 await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]});},configPath);
 const restored=await ui.evaluate(()=>pfDesktop.call('settings.import'));assert.ok(restored.count>=1);
 assert.equal(await ui.evaluate(async()=>(await chrome.storage.local.get('pokefleet_theme')).pokefleet_theme),'light');
 await navigate('console');
 await app.evaluate(()=>global.__pfTest.getConsole().close());
 assert.equal(await app.evaluate(()=>global.__pfTest.getEngine().isDestroyed()),false);
 await app.evaluate(()=>global.__pfTest.showConsole());
 console.log('Electron smoke: login, REST dispatch, crash checkpoint recovery, full cleanup, shared IndexedDB, Finder, native JSON/ZIP backup/restore, configuration import, IPC rejection and hidden-engine lifetime PASS');
 await quitApplication();
 app=await launch(process.platform==='darwin');await app.firstWindow();const reopened=(await app.windows()).find(w=>w.url().includes('popup.html'));
 await poll(reopened,async()=> (await pfDesktop.call('desktop.status')).ready);
 assert.equal(await reopened.evaluate(async()=>(await chrome.storage.local.get('qa')).qa),42);
 assert.equal(await reopened.evaluate(async()=> (await (await import('../lib/inventory_db.js')).getAccountSnapshot('1')).pokemon.length),1);
 console.log('Full application restart: SQLite settings and inventory retained PASS');
 if(process.platform==='darwin'){
  await reopened.locator('[data-open="settings"]').click();await reopened.waitForURL('**/desktop.html');
  await reopened.locator('[data-settings-tab="update"]').click();await reopened.locator('#update-check').click();await reopened.waitForFunction(()=>document.querySelector('#update-state').textContent.includes('0.99.0'));
  await reopened.locator('#update-download').click();await reopened.waitForFunction(()=>document.querySelector('#update-state').textContent.includes('下载完成'));
  assert.equal(await reopened.locator('#update-install').isVisible(),false);
  assert.equal(await reopened.locator('#update-open').isVisible(),true);
  await reopened.screenshot({path:path.join(root,'qa/settings-mac-dmg.png')});
 }

 await quitApplication();
}catch(error){if(app)for(const [i,w]of (await app.windows()).entries())if(!w.url().includes('engine.html'))await w.screenshot({path:path.join(root,'qa',`failure-${i}.png`),timeout:5000}).catch(()=>{});console.error(error);throw error;}finally{if(app)app.process().kill('SIGKILL');x?.kill();}
