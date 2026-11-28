import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium}=createRequire(new URL('../desktop/package.json',import.meta.url))('playwright-core');
const root=path.resolve(new URL('../extension',import.meta.url).pathname);
const qa=path.resolve(new URL('../qa',import.meta.url).pathname);fs.mkdirSync(qa,{recursive:true});
let checks=0;const eq=(a,b,s)=>{assert.deepEqual(a,b,s);checks++;};
const exports=`\nwindow.battleQA={captureFleetSnapshot,applyFleetSnapshot,collectBattleFinish,collectWindowCfg,buildRunnableCfg,saveFleetForm,
ready:()=>fleetFormRestored,usePages:pages=>{symState={enabled:true,loops:1,pages,activeId:pages.at(-1).id};},
noPages:()=>{symState.enabled=false;},showProgress:f=>{S.fleet=f;renderFleet();}};`;
const server=http.createServer((req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname,filename=path.join(root,route);
  if(!filename.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  fs.readFile(filename,(err,body)=>{if(err){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':filename.endsWith('.json')?'application/json':'text/html');
    res.end(route==='/popup/popup.js'?body.toString()+exports:body);
  });
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox','--disable-gpu','--no-zygote']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://**/*',route=>route.abort());
  await page.addInitScript(()=>{
    const saved=JSON.parse(localStorage.getItem('v1118-qa')||'{}');window.__events=[];
    window.chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,saved[k]])),
      set:async obj=>{Object.assign(saved,obj);localStorage.setItem('v1118-qa',JSON.stringify(saved));}}},runtime:{getURL:p=>location.origin+'/'+p,
      onMessage:{addListener:()=>{}},sendMessage:(m,cb)=>{window.__events.push(m);
        let data={};
        if(['getState','refresh'].includes(m.cmd))data={loggedIn:true,user:{name:'QA',max_sessions:20},credentials:[1,2,3].map(id=>({id,label:'Account'+id,auth_username:'game'+id})),sessions:[],jobs:[]};
        if(['getLog','listPresets','listSchemes','listSchedules','listPresetPages','listRolePresets'].includes(m.cmd))data=[];
        if(m.cmd==='getSearchDirectory')data=[1,2,3].map(id=>({id,label:'Account'+id,auth_username:'game'+id}));
        if(m.cmd==='getInventoryOnlyProgress')data=null;
        if(m.cmd==='getKeep')data={ids:[],names:[],autoOnline:true};if(m.cmd==='getFleet')data=null;
        if(m.cmd==='inventoryDriveStatus')data={clientId:'',auto:false,redirectUrl:'https://test.chromiumapp.org/drive',authorized:false,job:null};
        const reply={ok:true,data};if(cb)cb(reply);else return Promise.resolve(reply);}},tabs:{create:()=>{}}};
  });
  const base=`http://127.0.0.1:${server.address().port}`;
  await page.goto(base+'/popup/popup.html');await page.waitForFunction(()=>window.battleQA?.ready());
  await page.locator('[data-tab="fleet"]').click();
  await page.locator('#fleet-window-on').check();
  await page.locator('#fleet-window-input').fill('01-23,31-54');
  await page.locator('#fleet-window-prelogin').check();
  const windowSnapshot=await page.evaluate(()=>battleQA.captureFleetSnapshot());
  eq((await page.evaluate(()=>battleQA.collectWindowCfg())).windowPrelogin,true,'prelogin collected');
  await page.evaluate(()=>battleQA.applyFleetSnapshot({}));
  eq(await page.locator('#fleet-window-prelogin').isChecked(),false,'legacy page cannot inherit prelogin');
  await page.evaluate(s=>battleQA.applyFleetSnapshot(s),windowSnapshot);
  eq(await page.locator('#fleet-window-prelogin').isChecked(),true,'prelogin snapshot restored');
  eq(await page.locator('#fleet-battle-mode').inputValue(),'timer','old default Timer');
  await page.locator('#fleet-battle-mode').selectOption('status');
  await page.locator('#fleet-battle-wait').check();
  await page.locator('#fleet-battle-timeout').uncheck();await page.locator('#fleet-battle-threshold').check();
  await page.locator('#fleet-battle-value').fill('16');
  const snapshot=await page.evaluate(()=>battleQA.captureFleetSnapshot());
  await page.evaluate(()=>battleQA.applyFleetSnapshot({}));
  eq(await page.locator('#fleet-battle-mode').inputValue(),'timer','legacy page resets mode instead of inheriting');
  await page.evaluate(s=>battleQA.applyFleetSnapshot(s),snapshot);
  eq((await page.evaluate(()=>battleQA.collectBattleFinish())).timeoutEnabled,false,'no timeout restored');
  eq((await page.evaluate(()=>battleQA.collectBattleFinish())).thresholdValue,16,'count restored');
  eq((await page.evaluate(()=>battleQA.collectBattleFinish())).waitForBattle,true,'battle guard restored');
  await page.evaluate(()=>{
    for(const input of document.querySelectorAll('#fleet-tasks input'))input.checked=input.value==='raider';
    document.querySelector('#fleet-range-to').value='3';
  });
  const a=await page.evaluate(()=>battleQA.captureFleetSnapshot());
  await page.locator('#fleet-window-prelogin').uncheck();
  await page.locator('#fleet-battle-timeout').check();await page.locator('#fleet-battle-kind').selectOption('percent');
  await page.locator('#fleet-battle-value').fill('80');await page.locator('#fleet-battle-max-min').fill('7.5');
  const b=await page.evaluate(()=>battleQA.captureFleetSnapshot());
  const pages=await page.evaluate(({a,b})=>{battleQA.usePages([{id:'a',name:'A',snapshot:a},{id:'b',name:'B',snapshot:b}]);return battleQA.buildRunnableCfg();},{a,b});
  eq(pages.symbiosis.pages.map(p=>[p.cfg.battleFinish.timeoutEnabled,p.cfg.battleFinish.thresholdKind,p.cfg.battleFinish.thresholdValue]),[[false,'count',16],[true,'percent',80]],'symbiosis pages independent');
  eq(pages.symbiosis.pages[1].cfg.battleFinish.timeoutMs,450000,'decimal minutes persist');
  eq(pages.symbiosis.pages.map(p=>p.cfg.windowPrelogin),[true,false],'prelogin independent across symbiosis pages');
  await page.evaluate(()=>{battleQA.noPages();battleQA.saveFleetForm();});
  await page.waitForFunction(()=>Object.values(JSON.parse(localStorage.getItem('v1118-qa')||'{}')).some(v=>v?.['fleet-battle-kind']==='percent'&&v?.['fleet-battle-max-min']==='7.5'));
  await page.reload();await page.waitForFunction(()=>window.battleQA?.ready());
  await page.locator('[data-tab="fleet"]').click();
  eq(await page.locator('#fleet-battle-kind').inputValue(),'percent','reopen retains unit');
  eq(await page.locator('#fleet-battle-max-min').inputValue(),'7.5','reopen retains time');
  eq(await page.locator('#fleet-window-input').inputValue(),'01-23,31-54','reopen retains windows');
  eq(await page.locator('#fleet-window-prelogin').isChecked(),false,'reopen retains prelogin off');
  await page.locator('#fleet-battle-observe').check();
  eq(await page.locator('#fleet-soak-min').isEnabled(),true,'observation uses original timer input');
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.locator('#fleet-battle-controls').screenshot({path:path.join(qa,`battle-controls-${theme}.png`)});
  }
  await page.evaluate(()=>battleQA.showProgress({id:'test',state:'waiting',phase:'soak',message:'战斗等待',batchNo:1,loop:1,loops:1,cursor:0,poolTotal:3,soakUntil:null,
    batch:{size:3,activatedCount:3,taskCount:3,tetheredCount:2,leaderDisplay:'Account1'},stats:{},
    battleProgress:{done:2,total:3,required:3,active:0,unknown:1,errors:0,nextCheckAt:Date.now()+15000,rows:[{cid:1,display:'Account1',state:'done',reason:'Paused'},{cid:3,display:'Account3',state:'unknown',reason:'未找到本批任务记录'}]}}));
  eq((await page.locator('#fleet-st-soak').textContent()).includes('无时间上限'),true,'unbounded runtime display');
  await page.evaluate(()=>battleQA.showProgress({id:'test',state:'waiting',phase:'soak',batchNo:1,loop:1,loops:1,cursor:0,poolTotal:3,
    soakClock:{paused:true,remainingMs:480000,until:Date.now()+60000},batch:{size:3,activatedCount:3,taskCount:3,tetheredCount:2},stats:{}}));
  eq((await page.locator('#fleet-st-soak').textContent()).includes('已暂停'),true,'paused timer visible');
  await page.evaluate(()=>battleQA.showProgress({id:'test',state:'waiting',phase:'await_window',batchNo:2,loop:1,loops:1,cursor:3,poolTotal:6,
    preloginUntil:Date.now()+60000,batch:{size:3,activatedCount:3,taskCount:0,tetheredCount:0},stats:{}}));
  eq((await page.locator('#fleet-st-phase').textContent()).includes('已预登录'),true,'prelogin phase visible');
  eq((await page.locator('#fleet-st-soak').textContent()).includes('未派任务'),true,'prelogin countdown visible');
  for(const theme of ['light','dark']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.locator('#fleet-window-box').screenshot({path:path.join(qa,`window-controls-${theme}.png`)});
  }
  await page.evaluate(()=>battleQA.showProgress({id:'test',state:'waiting',phase:'soak',batchNo:1,loop:1,loops:1,cursor:0,poolTotal:3,
    batch:{size:3},stats:{},battleProgress:{done:2,total:3,required:3,active:0,unknown:1,errors:0,rows:[{cid:3,display:'Account3',state:'unknown',reason:'未找到本批任务记录'}]}}));
  await page.locator('#fleet-battle-progress summary').click();
  eq((await page.locator('#fleet-battle-progress-rows').textContent()).includes('CID 3'),true,'per-account CID diagnostics');

  await page.goto(base+'/inventory/dashboard.html');await page.waitForFunction(()=>document.querySelector('#drive-redirect').textContent.length>0);
  await page.evaluate(async()=>{
    const {replaceAccountSnapshot}=await import('../lib/inventory_db.js');
    for(const cid of ['1','2','3'])await replaceAccountSnapshot({account:{credentialId:cid,label:'Account'+cid,gameAccount:'game'+cid,inventorySchema:3,capturedAt:Date.now()},items:{},
      pokemon:Array.from({length:65},(_,i)=>({key:cid+':'+i,credentialId:cid,instanceId:String(i),name:'Pikachu',speciesId:25,iv:100,cp:100,shiny:1}))});
  });
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.account-card').length===3);
  await page.getByRole('button',{name:'精灵查找',exact:true}).click();
  await page.locator('#include-panel summary').click();await page.locator('#include-enabled').check();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('0 个匹配'));
  await page.locator('#include-paste').fill('Account1\ngame3');await page.locator('#include-add').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('130 个匹配'));
  await page.locator('#finder-pager').getByRole('button',{name:'下一页'}).click();
  await page.waitForFunction(()=>document.querySelector('#finder-pager').textContent.includes('2 / 3'));
  await page.locator('#exclude-panel summary').click();await page.locator('#exclude-list input').first().check();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('65 个匹配'));
  eq((await page.locator('#include-count').textContent()).includes('1 个被排除'),true,'conflict is explained');
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.account-card').length===3);
  await page.getByRole('button',{name:'精灵查找',exact:true}).click();await page.locator('#finder-run').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('65 个匹配'));
  await page.locator('#include-panel summary').click();eq(await page.locator('#include-enabled').isChecked(),true,'scope enabled survives reload');
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.locator('#include-panel').screenshot({path:path.join(qa,`finder-scope-${theme}.png`)});
  }
  await page.locator('#include-clear').click();await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('0 个匹配'));
  await page.locator('#include-enabled').uncheck();await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.startsWith('130 个匹配'));
  eq(await page.evaluate(()=>__events.some(e=>/activate|startFleet|CandyUse/.test(e.cmd))),false,'search never starts sessions or mutates game');
  eq(errors,[],'no browser exceptions');
  console.log(`Battle and Finder browser UI: ${checks} assertions passed`);
} finally {await browser.close();server.close();}
