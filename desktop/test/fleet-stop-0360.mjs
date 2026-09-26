import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.60'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0360-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1760;
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,1000));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 let login;for(let attempt=0;attempt<20;attempt++){login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}));if(login.ok)break;await page.waitForTimeout(300);}assert.equal(login.ok,true,JSON.stringify(login));

 const engine=(await app.windows()).find(p=>p.url().includes('engine.html'));
 const seed=async id=>engine.evaluate(async id=>{
  const fleet=await import('../core/lib/fleet.js');
  await chrome.storage.local.set({pokefleet_fleet:{id,state:'error',phase:'teardown',batchNo:8,cursor:126,
   cfg:{poolIds:Array.from({length:144},(_,i)=>i+1),taskTypes:['raider'],anchorIds:[200]},
   batch:{ids:[127,128],activated:[127,128],taskIds:[],tethered:[]},stats:{completed:126},
   message:'轮换异常：第 8 批结束无法读取主大号任务列表：HTTP 502',
   startedAt:Date.now()-1800000,insights:{results:{prior:{cid:1,label:'已完成账号',page:1,loop:1,outerLoop:1,outcome:'done',offlineConfirmed:true}},events:[],last:{},captureStartedAt:Date.now()-1800000}}});
  fleet.resetFleetCacheForTests();
 },id);
 await seed('ui-stop-error');
 await app.evaluate(({app},root)=>{const require=process.getBuiltinModule('module').createRequire(root+'/package.json');const {NetworkGateway}=require(root+'/src/network.cjs');globalThis.qaRequest=NetworkGateway.prototype.request;NetworkGateway.prototype.request=function(owner,role,args){if(args.url.includes('/api/automation/tasks')&&args.method==='GET')return Promise.resolve({status:502,statusText:'Bad Gateway',headers:{},body:new Uint8Array()});return globalThis.qaRequest.call(this,owner,role,args);};},root);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="run"]').click());
 const stop=page.locator('.run-controlbar button').filter({hasText:'停止并收队'});
 await stop.waitFor();await page.waitForFunction(()=>!document.querySelector('#btn-fleet-stop').disabled);
 assert.equal(await stop.isEnabled(),true);await stop.click();await page.locator('#btn-confirm-ok').click();
 for(let i=0;i<100;i++){const r=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}));if(r.data?.state==='stopped'&&r.data.stopCleanup.attempt>0)break;if(i===99)throw Error(JSON.stringify(r));await page.waitForTimeout(100);}
 assert.equal(await page.locator('#btn-fleet-stop').isEnabled(),true);
 await page.locator('#run-confirm-offline').waitFor({state:'visible'});
 await page.screenshot({path:path.join(qa,'stopped-awaiting-check.png')});
 await page.waitForTimeout(200);page.once('dialog',dialog=>dialog.accept());await page.locator('#run-confirm-offline').click();
 for(let i=0;i<50;i++){const r=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}));if(r.data?.stopCleanup?.manuallyConfirmed)break;if(i===49)throw Error(JSON.stringify(r)+' UI: '+await page.locator('.run-controlbar').innerText());await page.waitForTimeout(100);}
 let r=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}));assert.equal(r.data.stats.completed,126);assert.equal(r.data.stopCleanup.manuallyConfirmed,true);
 const reports=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'getRunReports'}));assert.equal(reports.data.current.rows.find(r=>r.cid===1).outcome,'done');
 const schedule=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'scheduleQueueStatus'}));assert.equal(schedule.data.paused,true);
 await app.evaluate(({app},root)=>{const require=process.getBuiltinModule('module').createRequire(root+'/package.json');require(root+'/src/network.cjs').NetworkGateway.prototype.request=globalThis.qaRequest;},root);
 await engine.evaluate(async()=>{const f=await import('../core/lib/fleet.js');f.resetFleetCacheForTests();await f.rehydrateFleet();});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);await page.evaluate(()=>document.querySelector('#tabs [data-tab="run"]').click());
 await page.waitForFunction(()=>document.querySelector('#run-confirm-offline')?.hidden===true);
 r=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'getFleet'}));assert.equal(r.data.stopCleanup.done,true);
 await page.screenshot({path:path.join(qa,'manual-offline-confirmed.png')});
 assert.deepEqual(errors,[]);console.log('0.3.60 Electron UI PASS: stop button works in error state, pending cleanup shown, manual offline confirmation, completed report retained, reservations paused, reload stays stopped.');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
