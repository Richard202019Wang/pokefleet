import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);const {_electron:electron}=require(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES+'/playwright');
const root=path.resolve(new URL('..',import.meta.url).pathname),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-electron-')),display=150+Math.floor(Math.random()*300);let x,app;
fs.mkdirSync(path.join(root,'qa'),{recursive:true});
async function poll(page,fn,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){if(await page.evaluate(fn))return;await new Promise(r=>setTimeout(r,250));}throw new Error('Desktop state did not reach expected condition: '+fn.toString());}
try{
 if(process.env.POKEFLEET_XVFB){x=spawn(process.env.POKEFLEET_XVFB,[':'+display,'-screen','0','1600x1000x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:'/tmp/pokefleet-xvfb/usr/lib/x86_64-linux-gnu'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(root,'qa/xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));}
 app=await electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:process.env.POKEFLEET_XVFB?'127.0.0.1:'+display:process.env.DISPLAY,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 app.process().stderr.on('data',d=>fs.appendFileSync(path.join(root,'qa/electron-stderr.log'),d));
 const page=await app.firstWindow();page.setDefaultTimeout(15000);
 for(const w of await app.windows()){w.on('pageerror',e=>console.log('PAGE ERROR',e.message));w.on('console',m=>{if(m.type()==='error')console.log('CONSOLE ERROR',m.text());});}
 console.log('Windows:',(await app.windows()).map(w=>w.url()));
 console.log('Preload:',await page.evaluate(()=>({url:location.href,chrome:typeof chrome,desktop:typeof pfDesktop,body:document.body?.innerText.slice(0,300)})));
 await page.waitForFunction(()=>typeof chrome?.runtime?.sendMessage==='function');
 const ui=(await app.windows()).find(w=>w.url().includes('popup.html'))??page;ui.setDefaultTimeout(15000);
 await poll(ui,async()=> (await pfDesktop.call('desktop.status')).ready,20000);
 const status=await ui.evaluate(()=>pfDesktop.call('desktop.status'));assert.equal(status.ready,true);
 assert.equal(await ui.evaluate(()=>typeof require),'undefined');
 const state=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getState'}));assert.equal(state.ok,true);assert.equal(state.data.loggedIn,false);
 const login=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'fake',remember:true}));assert.equal(login.ok,true,login.error);
 const after=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getState'}));assert.equal(after.ok,true,after.error);assert.equal(after.data.loggedIn,true);
 await ui.reload();await ui.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);assert.ok((await ui.textContent('body')).includes('Desktop QA'));
 await ui.screenshot({path:path.join(root,'qa/desktop-console.png')});
 await ui.evaluate(()=>chrome.storage.local.set({qa:42}));await ui.reload();assert.equal(await ui.evaluate(async()=>(await chrome.storage.local.get('qa')).qa),42);
 const blocked=await ui.evaluate(async()=>{try{await pfDesktop.fetch({id:'test',url:'https://play.livepokemap.com/api/auth/login',method:'POST',body:'{}'});return false;}catch{return true;}});assert.equal(blocked,true);
 await ui.evaluate(()=>pfDesktop.open('inventory'));
 await new Promise(r=>setTimeout(r,700));const inventory=(await app.windows()).find(w=>w.url().includes('dashboard.html'));assert.ok(inventory);
 await inventory.waitForSelector('#finder-run',{state:'attached'});assert.equal(await inventory.evaluate(()=>location.origin),await ui.evaluate(()=>location.origin));
 const candy=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'inventoryCandyPrepare',credentialId:1}));assert.equal(candy.ok,false);
 let engine=(await app.windows()).find(w=>w.url().includes('engine.html'));
 const run=await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'startFleet',cfg:{poolIds:[1],batchSize:1,autoBatchSize:false,loops:1,tether:false,onboardEnabled:false,specialResearchEnabled:false,coordEnabled:false,taskTypes:['raider'],taskGapMs:0,soakMs:600000,earlyExit:false,battleFinish:{mode:'timer'}}}));assert.equal(run.ok,true,run.error);
 await poll(ui,async()=>{const r=await chrome.runtime.sendMessage({cmd:'getFleet'});if(r.data?.state==='error')throw new Error(r.data.message);return r.data?.phase==='soak';});
 const beforeCrash=(await ui.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}))).data;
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
 await engine.evaluate(async()=>{const m=await import('./core/lib/inventory_db.js'.replace('./core','../core'));await m.replaceAccountSnapshot({account:{credentialId:'1',label:'Desktop QA',capturedAt:Date.now()},pokemon:[{key:'1:123',credentialId:'1',speciesId:25,instanceId:'123',name:'Pikachu',nameKey:'pikachu',cp:200,iv:100,shiny:1}],items:{}});});
 assert.equal(await inventory.evaluate(async()=>{const m=await import('../lib/inventory_db.js');return (await m.getAccountSnapshot('1')).pokemon.length;}),1);
 await inventory.locator('[data-view="finder"]').click();await inventory.locator('#finder-run').click();await inventory.screenshot({path:path.join(root,'qa/desktop-inventory.png')});
 await app.evaluate(()=>global.__pfTest.getConsole().close());
 assert.equal(await app.evaluate(()=>global.__pfTest.getEngine().isDestroyed()),false);
 await app.evaluate(()=>global.__pfTest.showConsole());
 console.log('Electron smoke: login, REST dispatch, renderer-crash checkpoint recovery, full Fleet cleanup, UI reload, shared IndexedDB, Finder, IPC rejection, hidden-engine lifetime PASS');
 await app.evaluate(()=>global.__pfTest.quit());await app.close();app=null;
}catch(error){console.error(error);throw error;}finally{if(app)app.process().kill('SIGKILL');x?.kill();}
