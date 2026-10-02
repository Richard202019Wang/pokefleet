import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{_electron}=require('playwright-core'),root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),qa=path.join(root,'qa','0.3.79'),data=fs.mkdtempSync(path.join(os.tmpdir(),'pf-presets-0379-')),helpers=process.env.PF_QA_TOOLS;fs.mkdirSync(qa,{recursive:true});let app,x,page;const errors=[],display=2000+Math.floor(Math.random()*20000);const deadline=setTimeout(()=>process.exit(1),180000);
async function command(cmd,args={}){let r;for(let i=0;i<40;i++){r=await page.evaluate(x=>chrome.runtime.sendMessage(x),{cmd,...args});if(r.ok||!r.error?.includes('任务引擎正在启动'))break;await new Promise(resolve=>setTimeout(resolve,250));}assert.equal(r.ok,true,r.error);return r.data;}
async function until(fn,msg){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,150));}throw Error(msg);}
try{
 x=spawn(helpers+'/root/usr/bin/Xvfb',[':'+display,'-screen','0','1500x1100x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:helpers+'/root/usr/lib/x86_64-linux-gnu',XKB_BINDIR:helpers+'/root/usr/bin'},stdio:'ignore'});await new Promise(r=>setTimeout(r,900));
 app=await _electron.launch({executablePath:require('electron'),args:['--no-sandbox','--no-zygote','--disable-gpu',root],env:{...process.env,DISPLAY:'127.0.0.1:'+display,POKEFLEET_TEST_MODE:'1',POKEFLEET_FAKE_API:'1',POKEFLEET_FEATURES_0375:'1',POKEFLEET_FEATURES_0379:'1',POKEFLEET_FAKE_UPDATES:'1',POKEFLEET_MULTI_QA:'1',POKEFLEET_TEST_DATA:data},timeout:30000});
 page=(await app.windows()).find(p=>p.url().includes('popup.html'))??await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);await page.waitForFunction(async()=>globalThis.pfDesktop&&(await pfDesktop.call('desktop.status')).ready);await page.waitForFunction(async()=>(await chrome.runtime.sendMessage({cmd:'renameStatus'})).ok);await page.waitForFunction(()=>document.querySelector('#view-login')?.hidden===false);await command('login',{username:'features',password:'test-only',remember:true});await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 const engine=(await app.windows()).find(p=>p.url().includes('engine.html'));
 const observations=()=>engine.evaluate(async()=>{const {LpmApi}=await import('../core/lib/api.js'),a=new LpmApi();a.setToken((await chrome.storage.local.get('pokefleet_token')).pokefleet_token);return a.request('/api/qa/features');});



 await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());
 await page.locator('[data-plan-step=finish]').click();await page.locator('#fleet-soak-min').fill('0.1');await page.locator('#fleet-soak-min').dispatchEvent('change');
 await until(async()=>await page.evaluate(async()=>!!(await chrome.storage.local.get('pokefleet_fleet_form')).pokefleet_fleet_form),'form saved');
 const seed=await page.evaluate(async()=>{
  const call=async(cmd,args={})=>{const r=await chrome.runtime.sendMessage({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  const oldRaid={areas:[{center_lat:35,center_lon:139,radius_km:5}],filters:[{name:'旧规则',target_boss_dex_ids:[150],catch:{enabled:false}}]};
  const raid={...oldRaid,filters:[{name:'净化百闪',target_boss_dex_ids:[642],catch:{enabled:true,only_if_shiny:true,min_atk:13,min_def:13,min_sta:13}},{name:'百',target_boss_dex_ids:[642,716],catch:{enabled:true,min_iv:100}},{name:'闪',target_boss_dex_ids:[716],catch:{enabled:true,only_if_shiny:true}}]};
  const p=(await call('savePreset',{preset:{name:'Raid',taskType:'raider',config:oldRaid}})).preset;
  const old=await call('savePresetPage',{name:'Old'});
  await call('savePreset',{preset:{id:p.id,name:'Raid',taskType:'raider',config:raid}});
  const fresh=await call('savePresetPage',{name:'Fresh'});
  const base=(await chrome.storage.local.get('pokefleet_fleet_form')).pokefleet_fleet_form;
  Object.assign(base,{'fleet-preset-page':old.id,'fleet-cfg-src=preset':true,'fleet-cfg-src=server':false,'fleet-cfg-src=assigned':false,'fleet-preset=raider':p.id,_checkedTasks:['raider'],_taskOrder:['raider'],_anchorCheckedTasksBySlot:{primary:['raider'],secondary:['raider']},_anchorTaskOrderBySlot:{primary:['raider'],secondary:['raider']},_soloCheckedTasks:['raider'],_soloTaskOrder:['raider'],'fleet-role-primary-preset':'page:'+old.id,'fleet-role-secondary-preset':'page:'+old.id,'fleet-role-solo-preset':'page:'+old.id,'fleet-anchor-own':true,'fleet-anchor-1':'19','fleet-anchor-2':'20','fleet-soak-min':'0.1','fleet-solo-on':true,'fleet-solo-count':'1'});
  await chrome.storage.local.set({pokefleet_fleet_form:base,pokefleet_symbiosis_pages_v1:{enabled:true,loops:1,activeId:'a',pages:['a','b'].map(id=>({id,name:'Page '+id,snapshot:structuredClone(base)}))}});
  return {old:old.id,fresh:fresh.id,raid};
 });
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);
 await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());await page.locator('[data-plan-step=tasks]').click();
 await page.locator('#btn-page-preset-replace').click();await page.locator('#page-preset-general option').last().waitFor({state:'attached'});await page.locator('#page-preset-all').click();
 for(const slot of ['general','primary','secondary','solo']){await page.locator('#page-preset-'+slot+'-on').check();await page.locator('#page-preset-'+slot).selectOption(slot==='general'?seed.fresh:'page:'+seed.fresh);}
 await page.locator('#page-preset-preview').click();await page.waitForFunction(()=>!document.querySelector('#page-preset-confirm').disabled);await page.locator('#page-preset-confirm').click();await page.locator('#page-preset-dialog').waitFor({state:'detached'});
 // No Load/Refresh click at any point after selection.
 for(const slot of ['primary','secondary','solo']){assert.equal(await page.locator('#fleet-role-'+slot+'-preset').inputValue(),'page:'+seed.fresh);assert.equal(await page.locator('#fleet-role-'+slot+'-edit').innerText(),'刷新配置');assert.match(await page.locator('#fleet-role-'+slot+'-hint').innerText(),/无需再点载入/);}
 await page.locator('[data-sym-open="b"]').evaluate(e=>e.click());await page.locator('[data-sym-open="a"]').evaluate(e=>e.click());
 await page.reload();await page.waitForFunction(()=>document.querySelector('#view-main')?.hidden===false);await page.evaluate(()=>document.querySelector('#tabs [data-tab="fleet"]').click());await page.locator('[data-plan-step=tasks]').click();
 await page.waitForFunction(id=>document.querySelector('#fleet-role-secondary-preset').value==='page:'+id,seed.fresh);
 await page.locator('#scheme-saveas').evaluate(e=>e.click());await page.locator('.pf-dialog input').fill('Preset QA 0379');await page.locator('.pf-dialog button[type="submit"]').click();
 await until(async()=>(await command('listSchemes')).some(s=>s.name==='Preset QA 0379'),'saved scheme');
 const meta=(await command('listSchemes')).find(s=>s.name==='Preset QA 0379'),saved=await command('getScheme',{id:meta.id});assert.equal(saved.cfgError,null);
 const pages=saved.snapshot._resolvedCfg.symbiosis.pages;assert.equal(pages.length,2);
 for(const {cfg}of pages){assert.deepEqual(cfg.anchorPlans.map(p=>p.rolePresetRef),['page:'+seed.fresh,'page:'+seed.fresh]);assert.equal(cfg.soloRolePresetRef,'page:'+seed.fresh);}
 await page.locator('#fleet-role-secondary-preset').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,'selected-preset-effective.png')});
 const cfg={...pages[0].cfg,poolIds:[1,2],accountSelection:null,strictPoolIds:true,batchSize:2,autoBatchSize:false,anchorIds:[19,20],tether:false,soloEnabled:true,soloCount:1,soloIds:[],soakMs:60000,mode:'timer',battleFinish:{enabled:false,raidCountEnabled:false},strictCleanup:false};
 await command('startFleet',{cfg});
 await until(async()=>(await observations()).log.filter(r=>r.p==='/api/automation/tasks'&&r.body.type==='raider').length===4,'four role tasks dispatched');
 const obs=(await observations()).log.filter(r=>r.p==='/api/automation/tasks');assert.deepEqual(new Set(obs.map(r=>r.cid)),new Set([1,2,19,20]));for(const r of obs)assert.deepEqual(r.body.config,seed.raid);
 await command('stopFleet');assert.deepEqual(errors,[]);console.log('0.3.79 Electron PASS: four-slot bulk replacement, two pages, no Load click, switch/reload/save, exact full raid config sent for normal/solo/primary/secondary.');
}catch(e){console.error(e,errors);if(page&&!page.isClosed()){console.error('schemes',await command('listSchemes').catch(()=>null));console.error('fleet',await command('getFleet').catch(()=>null));await page.screenshot({path:path.join(qa,'failure.png')}).catch(()=>{});}throw e;}finally{clearTimeout(deadline);if(app){await app.evaluate(()=>global.__pfTest.quit()).catch(()=>{});const child=app.process();await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,1500))]);if(child.exitCode==null)child.kill('SIGKILL');}x?.kill();fs.rmSync(data,{recursive:true,force:true});}
