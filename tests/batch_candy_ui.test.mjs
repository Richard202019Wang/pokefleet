import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES+'/playwright');
const root=path.resolve(new URL('../extension',import.meta.url).pathname);
const qa=path.resolve(new URL('../qa',import.meta.url).pathname);fs.mkdirSync(qa,{recursive:true});
let checks=0;const eq=(a,b,label)=>{assert.deepEqual(a,b,label);checks++;};
// The controls contain the last snapshot when the combined plan is built.
const testExports=`\nwindow.candyQA={captureFleetSnapshot,applyFleetSnapshot,collectCandyCfg,buildRunnableCfg,
  ready:()=>fleetFormRestored, usePages:(pages)=>{symState={enabled:true,loops:1,pages,activeId:pages.at(-1).id};},
  noPages:()=>{symState.enabled=false;},saveFleetForm};`;
const server=http.createServer((req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname;
  const filename=route==='/qa-font'?process.env.QA_FONT_PATH:path.join(root,route);
  if(!filename||route!=='/qa-font'&&!filename.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  fs.readFile(filename,(err,bytes)=>{if(err){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':filename.endsWith('.json')?'application/json':filename.endsWith('.otf')?'font/otf':'text/html');
    res.end(route==='/popup/popup.js'?bytes.toString()+testExports:bytes);
  });
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox','--disable-gpu','--no-zygote']});
try {
  const page=await browser.newPage({viewport:{width:1360,height:1000}});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('初始化失败'))errors.push(m.text());});
  await page.addInitScript(()=>{
    window.__sent=[];const saved=JSON.parse(localStorage.getItem('qa-store')||'{}');
    const data=cmd=>{
      if(cmd==='getState'||cmd==='refresh')return {loggedIn:true,user:{name:'QA',max_sessions:20},credentials:[1,2].map(id=>({id,label:'account'+id,auth_username:'game'+id})),sessions:[],jobs:[]};
      if(['getLog','listPresets','listSchemes','listSchedules','listPresetPages','listRolePresets','listJobs'].includes(cmd))return [];
      if(cmd==='listFleetGroups')return {groups:[{id:'default',name:'默认组'}],capacity:{max:20,reserved:0,remaining:20}};
      if(cmd==='getKeep')return {ids:[],names:[],autoOnline:true};
      if(cmd==='getFleet')return null;
      if(cmd==='startFleet')return {fleetId:'QA'};
      return {};
    };
    window.chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,saved[k]])),
      set:async obj=>{Object.assign(saved,obj);localStorage.setItem('qa-store',JSON.stringify(saved));},remove:async()=>{}}},
      runtime:{getURL:p=>location.origin+'/'+p,onMessage:{addListener:()=>{}},sendMessage:(msg,cb)=>{window.__sent.push(msg);cb({ok:true,data:data(msg.cmd)});}},tabs:{create:()=>{}}};
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/popup/popup.html`);
  await page.waitForFunction(()=>window.candyQA?.ready());
  await page.locator('[data-tab="fleet"]').click();
  await page.locator('#fleet-candy-enabled').check();
  eq(await page.locator('#fleet-candy-settings').isVisible(),true,'enabled expands add-on');
  eq(await page.locator('#fleet-candy-weight-perfect').inputValue(),'100','weights rendered before snapshot');
  await page.locator('#fleet-candy-preferred').fill('150,384');
  await page.locator('#fleet-candy-weight-shadow').fill('990');
  await page.locator('#fleet-candy-regular-amount').fill('7');
  await page.locator('#fleet-candy-regular-budget').fill('42');
  await page.locator('#fleet-candy-mode').selectOption('execute');
  const a=await page.evaluate(()=>candyQA.captureFleetSnapshot());
  eq((await page.evaluate(()=>candyQA.collectCandyCfg())).weights.shadow,990,'custom weight parsed');
  await page.evaluate(()=>candyQA.applyFleetSnapshot({}));
  eq(await page.locator('#fleet-candy-enabled').isChecked(),false,'old page cannot inherit enable');
  eq(await page.locator('#fleet-candy-mode').inputValue(),'preview','old page cannot inherit actual use');
  await page.evaluate(a=>candyQA.applyFleetSnapshot(a),a);
  eq(await page.locator('#fleet-candy-regular-amount').inputValue(),'7','restore quantity');
  eq(await page.locator('#fleet-candy-weight-shadow').inputValue(),'990','restore weights');
  // Make both pages Candy-only, no task config requirement.
  await page.evaluate(()=>{for(const input of document.querySelectorAll('#fleet-tasks input'))input.checked=false;document.querySelector('#fleet-range-to').value='2';});
  const pageA=await page.evaluate(()=>candyQA.captureFleetSnapshot());
  await page.locator('#fleet-candy-preferred').fill('483');await page.locator('#fleet-candy-regular-amount').fill('2');
  const pageB=await page.evaluate(()=>candyQA.captureFleetSnapshot());
  const resolved=await page.evaluate(({pageA,pageB})=>{candyQA.usePages([{id:'a',name:'A',snapshot:pageA},{id:'b',name:'B',snapshot:pageB}]);return candyQA.buildRunnableCfg();},{pageA,pageB});
  eq(resolved.symbiosis.pages.map(p=>p.cfg.candy.preferred),[[150,384],[483]],'sym pages keep own preferred');
  eq(resolved.symbiosis.pages.map(p=>p.cfg.candy.regular.amount),[7,2],'sym pages keep own amounts');
  await page.evaluate(()=>candyQA.noPages());
  await page.locator('#btn-fleet-start').click();
  const review=page.locator('dialog.start-dialog');
  await review.waitFor({state:'visible',timeout:4000});
  eq(await review.getByText('Candy：实际喂糖果',{exact:true}).isVisible(),true,'real use asks explicit start confirmation');
  eq(await page.evaluate(()=>__sent.filter(m=>m.cmd==='startFleet').length),0,'no execution before confirmation');
  await review.locator('[data-start]').click();
  eq(await page.evaluate(()=>__sent.filter(m=>m.cmd==='startFleet').length),1,'confirmed launch once');
  eq(await page.evaluate(()=>__sent.find(m=>m.cmd==='startFleet').cfg.candy.regular.amount),2,'confirmed config exact');
  await page.evaluate(()=>candyQA.saveFleetForm());
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('qa-store')||'{}').pokefleet_fleet_form?.['fleet-candy-regular-amount']==='2').catch(async()=>{
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('qa-store')));
    eq(Object.values(saved).some(v=>v?.['fleet-candy-regular-amount']==='2'),true,'form persisted');
  });
  await page.reload();await page.waitForFunction(()=>window.candyQA?.ready());
  await page.locator('[data-tab="fleet"]').click();
  eq(await page.locator('#fleet-candy-preferred').inputValue(),'483','reopen restores preferred');
  eq(await page.locator('#fleet-candy-mode').inputValue(),'execute','explicit mode survives reopen');
  if(process.env.QA_FONT_PATH) await page.addStyleTag({content:'@font-face{font-family:QAChinese;src:url(/qa-font)}body,button,input,select,textarea{font-family:Arial,QAChinese,sans-serif!important}'});
  for(const theme of ['light','dark']){
    await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
    await page.locator('#fleet-candy-addon').scrollIntoViewIfNeeded();
    await page.locator('#fleet-candy-addon').screenshot({path:path.join(qa,`batch-candy-${theme}.png`)});
  }
  eq(errors,[],'no browser errors or failed initializer');
  console.log(`Batch Candy browser UI: ${checks} assertions passed`);
} finally {await browser.close();server.close();}
