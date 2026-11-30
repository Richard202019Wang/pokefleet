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
  await page.addInitScript(()=>{
    const accounts=Array.from({length:5400},(_,i)=>({id:7000+i,label:'互动'+String(i+1).padStart(4,'0'),auth_username:'login'+(i+1)}));
    const on={addListener(){},removeListener(){}}, nativeFetch=fetch.bind(window);
    window.searchCalls=0;
    window.pfChrome={storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}},onChanged:on},
      runtime:{getURL:s=>new URL('/core/'+s,location.href).href,onMessage:on,
        async sendMessage({cmd},cb){
          let data=null;
          if(cmd==='getState')data={loggedIn:true,credentials:accounts};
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
  await page.goto(origin+'/seed');
  await page.evaluate(async()=>{
    const {openInventoryDb}=await import('/core/lib/inventory_db.js');
    const db=await openInventoryDb(), tx=db.transaction(['accounts','pokemon'],'readwrite');
    for(let i=0;i<180;i++){
      const id=String(7000+i);
      tx.objectStore('accounts').put({credentialId:id,label:'旧名'+(i+1),gameAccount:'old'+i,playerName:'Trainer '+(i+1),
        capturedAt:Date.now(),pokemonCount:4,maxPokemonStorage:100,itemCount:100,maxItemStorage:100,itemCountReliable:true,pokemonIndexed:4,inventorySchema:3});
      tx.objectStore('pokemon').put({key:id+':4',credentialId:id,speciesId:849,name:'颤弦蝾螈'});
      for(let n=1;n<=3;n++)tx.objectStore('pokemon').put({key:id+':'+n,credentialId:id,speciesId:25,name:'皮卡丘',speciesName:'皮卡丘'});
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.goto(origin+'/core/inventory/dashboard.html');
  const query=page.locator('#account-query'),list=page.locator('#account-list');
  const pager=page.locator('#health-pages'), nav=page.locator('main>.warehouse-navigation');
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===60 && window.searchCalls);
  const calls=await page.evaluate(()=>window.searchCalls);
  await query.fill('＃５４００');
  await list.getByText('尚无仓库快照').waitFor();
  assert.match(await list.innerText(),/互动5400/);
  await query.fill('旧名178');
  await list.getByText('互动0178',{exact:true}).waitFor();
  await query.fill('Trainer 180');await list.getByText('互动0180',{exact:true}).waitFor();
  await query.fill('');
  await query.evaluate(e=>{
    const data=new DataTransfer();data.setData('text/plain','CID:7000\n#5400\n互动0178');
    e.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  });
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===3);
  await page.locator('#capacity-filter').selectOption('item-limit');
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===2);
  assert.match(await page.locator('#account-result').innerText(),/1 个尚无仓库快照/);
  await query.fill('');
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===60);
  for(const split of [false,true]){
    if(split){await page.locator('#desktop-lpm-open').click();await page.locator('#lpm-split').click();await page.waitForFunction(()=>document.body.dataset.lpmMode==='split');}
    await page.locator('main').evaluate(e=>e.scrollTop=e.scrollHeight*.55);
    const navBox=await nav.boundingBox(),pageBox=await pager.boundingBox();
    assert.ok(navBox.y>=0 && pageBox.y>=navBox.y+navBox.height-2 && pageBox.y+pageBox.height<810);
    await pager.getByRole('button',{name:split?'上一页':'下一页',exact:true}).click();
    assert.match(await pager.innerText(),new RegExp('第 '+(split?1:2)+' / 3'));
    assert.equal(await page.locator('#capacity-filter').inputValue(),'item-limit');
  }
  assert.equal(await page.evaluate(()=>searchCalls),calls);
  await nav.locator('[data-view=capacity]').click();
  await page.waitForFunction(()=>!document.querySelector('#view-capacity').hidden);
  const tools=page.locator('.capacity-pager');
  assert.ok(await tools.evaluate(e=>Boolean(e.compareDocumentPosition(document.querySelector('.capacity-table-wrap')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await tools.getByRole('button',{name:'下一页'}).click();
  assert.match(await tools.innerText(),/第 2 \/ 4/);
  await nav.locator('[data-view=finder]').click();
  await page.locator('#finder-query').fill('#25');
  await page.locator('#finder-run').click();
  const finder=page.locator('#finder-pager');
  await finder.getByRole('button',{name:'下一页'}).waitFor();
  await page.locator('main').evaluate(e=>e.scrollTop=e.scrollHeight*.65);
  const finderBox=await finder.boundingBox();
  assert.ok(finderBox.y>0 && finderBox.y+finderBox.height<=810);
  await finder.getByRole('button',{name:'下一页'}).click();
  await page.waitForFunction(()=>document.querySelector('#finder-page').textContent.includes('2 / 9'));
  assert.equal(await page.locator('#finder-query').inputValue(),'#25');
  await page.locator('#pokemon-list .pokemon-card').first().click();
  const detail=page.locator('#pokemon-dialog');
  const owner=await detail.locator('dt').filter({hasText:/^CID$/}).evaluate(e=>e.nextElementSibling.textContent);
  await detail.getByRole('button',{name:'查看所属账号的全部库存'}).click();
  const account=page.locator('#account-dialog');
  await account.getByText('CID '+owner,{exact:true}).waitFor();
  await account.getByText('颤弦蝾螈',{exact:false}).first().waitFor();
  assert.equal(await account.locator('.pokemon-card').count(),4);
  assert.equal(await account.locator('#account-finder-query').inputValue(),'');
  await account.locator('#dialog-close').click();
  assert.match(await page.locator('#finder-page').innerText(),/2 \/ 9/);
  assert.equal(await page.locator('#finder-query').inputValue(),'#25');
  assert.deepEqual(errors,[]);
  console.log('Warehouse search and docked pagination verified with 5,400 credentials, 180 saved inventories, desktop and LPM split.');
}finally{await browser.close();}
