import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.66'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-0366-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x;const errors=[];const display=1766;
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:['ignore','ignore','pipe']});x.stderr.on('data',d=>fs.appendFileSync(path.join(qa,'xvfb.log'),d));await new Promise(r=>setTimeout(r,800));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_MULTI_QA:'1',POKEFLEET_DAILY_QA:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 const page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);
 let login;for(let attempt=0;attempt<20;attempt++){login=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'login',username:'desktop-qa',password:'test-only',remember:true}));if(login.ok)break;await page.waitForTimeout(300);}assert.equal(login.ok,true,JSON.stringify(login));
 const engine=(await app.windows()).find(p=>p.url().includes('engine.html'));

 await page.waitForFunction(()=>document.querySelector('#run-daily-interaction'));
 const save=await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'savePreset',preset:{name:'QA 开礼物',taskType:'friend_manager',config:{open_gifts:true,qa_marker:'use-existing'}}}));assert.equal(save.ok,true,JSON.stringify(save));

 await page.evaluate(async()=>{await chrome.storage.local.set({pokefleet_profile_rows:{'3':'ActualGameThree'}});});
 await page.evaluate(()=>document.querySelector('#run-daily-interaction').click());let d=page.locator('dialog.roster-dialog');await d.locator('.roster-status').filter({hasText:'设置自动保存'}).waitFor();
 await d.getByLabel('要检查的大号（账号 / LPM 名称）',{exact:true}).fill('Desktop QA\nQA 2');await d.getByLabel('名单名称',{exact:true}).fill('我的每日互动');
 await d.getByLabel('每批并发账号数',{exact:true}).fill('3');await d.getByLabel('每批时间上限（分钟）',{exact:true}).fill('0.2');await d.getByLabel('启用车头编队（每批自动选车头）',{exact:true}).check();await d.getByLabel('小号开礼物预设',{exact:true}).selectOption({label:'QA 开礼物'});
 await d.getByRole('button',{name:'关闭',exact:true}).click();await page.reload();await page.waitForFunction(()=>document.querySelector('#run-daily-interaction'));
 await page.locator('#run-daily-interaction').click();d=page.locator('dialog.roster-dialog');await d.locator('.roster-status').filter({hasText:'设置自动保存'}).waitFor();
 assert.equal(await d.getByLabel('名单名称',{exact:true}).inputValue(),'我的每日互动');assert.equal(await d.getByLabel('要检查的大号（账号 / LPM 名称）',{exact:true}).inputValue(),'Desktop QA\nQA 2');assert.equal(await d.getByLabel('每批并发账号数',{exact:true}).inputValue(),'3');assert.equal(await d.getByLabel('每批时间上限（分钟）',{exact:true}).inputValue(),'0.2');assert.equal(await d.getByLabel('启用车头编队（每批自动选车头）',{exact:true}).isChecked(),true);assert.equal(await d.getByLabel('小号开礼物预设',{exact:true}).locator('option:checked').innerText(),'QA 开礼物');
 await d.getByRole('button',{name:'检查并保存名单',exact:true}).click();await d.locator('.roster-status').filter({hasText:'检查完成'}).waitFor();
 const list=(await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'dailyLists'}))).data[0];
 // Existing friend result can be rematched without calling the game or scanning mains.
 await page.evaluate(async id=>{const key='pokefleet_daily_interaction_v1';const raw=(await chrome.storage.local.get(key))[key];raw.find(x=>x.id===id).mains[0].rows.push({playerId:'qa-actual',codename:'ActualGameThree',interaction:'pending',match:'unmatched',cid:null});await chrome.storage.local.set({[key]:raw});},list.id);
 await d.getByRole('button',{name:'刷新账号对应关系',exact:true}).click();await d.locator('.roster-status').filter({hasText:'账号对应关系已刷新'}).waitFor();
 const result=(await page.evaluate(()=>chrome.runtime.sendMessage({cmd:'dailyLists'}))).data[0];assert.equal(result.mains[0].rows.find(r=>r.codename==='ActualGameThree').cid,3);assert.equal(result.updatedAt,list.updatedAt);
 await d.getByLabel('查找小号',{exact:true}).fill('game-qa-3');await d.getByRole('button',{name:'勾选当前筛选小号',exact:true}).click();
 await d.getByRole('button',{name:'关闭',exact:true}).click();await page.locator('#run-daily-interaction').click();d=page.locator('dialog.roster-dialog');await d.locator('.roster-status').filter({hasText:'设置自动保存'}).waitFor();assert.equal(await d.getByLabel('查找小号',{exact:true}).inputValue(),'game-qa-3');assert.equal(await d.getByLabel('已保存的每日互动名单',{exact:true}).inputValue(),list.id);assert.match(await d.innerText(),/已勾选 1 个/);
 await page.screenshot({path:path.join(qa,'daily-persisted.png')});assert.deepEqual(errors,[]);console.log('0.3.66 daily UI PASS: draft survives close and reload; stable preset selection; selected list/accounts and filters restored; game-name rematch preserves capture time.');
}finally{if(app){const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
