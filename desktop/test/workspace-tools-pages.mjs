// Run after prepare:core. PF_TEST_DESKTOP_ROOT can also point to an unpacked app.asar.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root=process.env.PF_TEST_DESKTOP_ROOT||fileURLToPath(new URL('..',import.meta.url));
const origin='https://pokefleet.test';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1400,height:810}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.fulfill({status:404,body:''});
    if(url.pathname==='/seed')return route.fulfill({contentType:'text/html',body:'<html></html>'});
    const file=path.join(url.pathname.startsWith('/core/')?root:path.join(root,'src'),url.pathname);
    if(!await fs.stat(file).then(s=>s.isFile(),()=>false))return route.fulfill({status:404,body:''});
    return route.fulfill({path:file});
  });
  page.setDefaultTimeout(9000);
  await page.addInitScript(()=>{
    const accounts=Array.from({length:5400},(_,i)=>({id:7000+i,label:'互动'+String(i+1).padStart(4,'0'),auth_username:'login'+(i+1)}));
    const on={addListener(){},removeListener(){}}, nativeFetch=fetch.bind(window);
    const local={
      get:async keys=>{const v=JSON.parse(localStorage.getItem('qa-state')||'{}');if(keys==null)return v;return Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>k in v).map(k=>[k,v[k]]));},
      set:async v=>localStorage.setItem('qa-state',JSON.stringify({...JSON.parse(localStorage.getItem('qa-state')||'{}'),...v})),remove:async()=>{}};
    window.searchCalls=0;
    window.pfChrome={storage:{local,onChanged:on},
      runtime:{getURL:s=>new URL('/core/'+s,location.href).href,onMessage:on,
        async sendMessage({cmd,...args},cb){
          let data=null;
          if(['getState','refresh'].includes(cmd))data={loggedIn:true,user:{username:'demo'},credentials:accounts,sessions:[]};
          if(cmd==='renameAccounts')data={credentials:accounts,protectedIds:[],saved:{}};
          if(cmd==='renameArchives')data=[];
          if(cmd==='renameStatus')return {ok:true,data:null};
          if(cmd==='getSearchDirectory'){data=accounts;window.searchCalls++;}
          if(cmd==='getInventoryOverview')data={};
          const reply=data?{ok:true,data}:{ok:false,error:'Unused fixture command '+cmd};
          if(cb)queueMicrotask(()=>cb(reply));
          return reply;
        }}};
    let mode='off';
    window.pfDesktop={on,
      async call(name,args={}){
        if(name==='lpm.mode')mode=args.mode;
        if(name.startsWith('lpm.'))return {mode,auto:true};
        if(name==='desktop.status')return {ready:true,spaces:[{id:'qa',name:'QA'}],profile:'qa'};
        return {};
      },
      async fetch({url}){
        if(new URL(url).origin!==location.origin)return {status:404,headers:[],body:new Uint8Array()};
        const r=await nativeFetch(url);
        return {status:r.status,headers:[...r.headers],body:new Uint8Array(await r.arrayBuffer())};
      }};
  });
  await page.goto(origin+'/core/rename/index.html');
  await page.waitForFunction(()=>document.querySelector('#selection-info')?.textContent.includes('5400'));
  await page.locator('#search').fill('互动');
  let nav=page.getByRole('navigation',{name:'改名账号搜索分页'});
  await nav.getByRole('button',{name:'末页'}).click();
  assert.match(await page.locator('#hits').innerText(),/互动5400/);
  assert.equal(await page.locator('#hits > div').count(),30);
  await page.locator('#search').fill('CID 7000');
  assert.match(await page.locator('#hits').innerText(),/互动0001/);
  assert.equal(await page.locator('#hits > div').count(),1);
  await page.goto(origin+'/core/popup/popup.html');
  await page.locator('.desktop-navigation [data-open=plans]').waitFor();
  await page.waitForTimeout(500);
  await page.locator('.desktop-navigation [data-open=plans]').click();
  await page.getByRole('button',{name:'预设库',exact:true}).first().click();
  await page.locator('#btn-preset-new').click();
  const editor=page.locator('#preset-config'),original={waypoints:[{lat:1,lon:2},{lat:3,lon:4}],speed:10,stop:{enabled:true}};
  await page.locator('#preset-task').selectOption('routing');
  await editor.fill(JSON.stringify(original));
  const importButton=page.locator('#preset-editor').getByRole('button',{name:'替换 waypoints…'});
  await importButton.click();
  let dialog=page.getByRole('dialog',{name:'导入路线'});
  await dialog.locator('textarea').fill('10,220');
  assert.equal(await dialog.getByText('替换坐标',{exact:true}).isDisabled(),true);
  await dialog.getByText('取消',{exact:true}).click();
  assert.deepEqual(JSON.parse(await editor.inputValue()),original);
  await importButton.click();
  if(process.env.PF_SAMPLE_GPX){
    await dialog.locator('input[type=file]').setInputFiles(process.env.PF_SAMPLE_GPX);
  }else{
    await dialog.locator('input[type=file]').setInputFiles({name:'route.gpx',mimeType:'application/gpx+xml',buffer:Buffer.from('<gpx><wpt lat="1" lon="-2"/><wpt lat="0" lon="8"/></gpx>')});
  }
  await dialog.getByText('替换坐标',{exact:true}).click();
  const config=JSON.parse(await editor.inputValue());
  assert.equal(config.speed,10);assert.deepEqual(config.stop,{enabled:true});
  assert.ok(config.waypoints.length>=2);
  if(process.env.PF_SAMPLE_GPX)console.log('GPX import',config.waypoints.length,config.waypoints[0],config.waypoints.at(-1));
  await importButton.click();await dialog.locator('textarea').fill('1，-2；3 4');
  await dialog.getByText('替换坐标',{exact:true}).click();
  assert.deepEqual(JSON.parse(await editor.inputValue()).waypoints,[{lat:1,lon:-2},{lat:3,lon:4}]);
  await page.goto(origin+'/core/inventory/dashboard.html');
  await page.locator('#account-query').fill('互动');
  await page.waitForFunction(()=>document.querySelector('#account-result')?.textContent.includes('5400'));
  await page.getByRole('button',{name:'保存筛选账号为名单'}).click();
  dialog=page.getByRole('dialog',{name:'保存筛选账号为名单'});
  await dialog.getByLabel('新名单名称').fill('仓库匹配');
  await dialog.getByRole('button',{name:'保存当前账号'}).click();
  await dialog.getByRole('status').filter({hasText:'5400'}).waitFor();
  await dialog.getByText('关闭',{exact:true}).click();
  await page.locator('[data-view=backup]').first().click();
  await page.getByRole('button',{name:'从名单选择采集账号'}).click();
  dialog=page.getByRole('dialog',{name:'从名单选择采集账号'});
  await dialog.getByLabel('已保存的 CID 名单').selectOption('仓库匹配');
  await dialog.getByRole('button',{name:'使用所选名单'}).click();
  assert.equal(await page.locator('#capture-start').isDisabled(),true);
  await page.getByText('仅采集所选 5400 个账号').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Rename paging, waypoint replacement, cross-page named CID scope passed');
}finally{await browser.close();}
