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
        async sendMessage(request,cb){
          const {cmd}=request;
          let data=null;
          if(cmd==='rosterAccountSelection')data={credentials:window.lockShortage?[{...accounts[0],is_locked:true},...accounts.slice(1)]:accounts,protectedIds:[7001]};
          if(cmd==='listPresets')data=[];
          if(cmd==='listPresetPages')data=[{id:'saved',name:'补道具',presets:[{id:'route',taskType:'routing',name:'公园路线'}]}];
          if(cmd==='startFleet'){(window.itemStarts??=[]).push(request);data={fleetId:'test'};}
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
        capturedAt:Date.now(),itemsUpdatedAt:Date.now(),items:i===0?{}:{1301:i===1?2:i===2?10:18},
        itemWarning:i===4?'背包读取失败':'',pokemonCount:4,maxPokemonStorage:100,itemCount:100,maxItemStorage:100,itemCountReliable:true,pokemonIndexed:4,inventorySchema:3});
      tx.objectStore('pokemon').put({key:id+':4',credentialId:id,speciesId:849,name:'颤弦蝾螈'});
      for(let n=1;n<=3;n++)tx.objectStore('pokemon').put({key:id+':'+n,credentialId:id,speciesId:25,name:'皮卡丘',speciesName:'皮卡丘'});
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.goto(origin+'/core/inventory/dashboard.html');
  const query=page.locator('#account-query'),list=page.locator('#account-list');
  const pager=page.locator('#health-pages'), nav=page.locator('.desktop-navigation');
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===60 && window.searchCalls);
  // The layout preference survives a reload. The selection and filters survive a view switch.
  const compact=page.locator('#warehouse-layout [data-layout=table]'),cards=page.locator('#warehouse-layout [data-layout=cards]');
  const accountRows=page.locator('#account-table tbody tr');
  assert.equal(await list.locator('.account-card[data-pf-cid]').count(),60);
  await compact.click();
  assert.equal(await accountRows.count(),60);
  assert.equal(await list.isVisible(),false);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#account-table tbody').rows.length===60 && window.searchCalls);
  assert.equal(await compact.getAttribute('aria-pressed'),'true');
  await query.fill('CID:7000');
  await page.waitForFunction(()=>document.querySelector('#account-table tbody').rows.length===1);
  assert.equal(await accountRows.first().getAttribute('data-pf-cid'),'7000');
  await accountRows.locator('[data-capture-cid="7000"]').check();
  await cards.click();
  assert.equal(await list.locator('[data-capture-cid="7000"]').isChecked(),true);
  await compact.click();
  await page.locator('#toggle-account-resources').click();
  assert.equal(await compact.isVisible(),false);
  assert.equal(await accountRows.count(),0);
  await page.locator('#toggle-account-resources').click();
  await accountRows.locator('[data-capture-cid="7000"]').uncheck();
  await accountRows.locator('.inspect-account-bag').click();
  await page.locator('#account-dialog').waitFor();
  await page.keyboard.press('Escape');
  await query.fill('#5400');
  await accountRows.getByText('尚无仓库快照').waitFor();
  assert.equal(await accountRows.first().getAttribute('data-pf-cid'),'12399');
  assert.equal(await accountRows.locator('.inspect-account-bag').count(),0);
  await cards.click();
  await query.fill('');
  await page.waitForFunction(()=>document.querySelector('#account-list').children.length===60);
  const calls=await page.evaluate(()=>window.searchCalls);
  await nav.getByRole('button',{name:'道具查找',exact:true}).click();
  await page.locator('#item-quick [data-item="1"]').click();
  assert.equal(await page.locator('#item-key').inputValue(),'精灵球');
  assert.equal(await page.locator('#item-rows tr').count(),50);
  assert.equal(await page.locator('#item-rows .item-avatar').count(),50);
  const firstAvatar=await page.locator('#item-rows .item-avatar').first().getAttribute('src');
  await page.locator('#item-pages').getByRole('button',{name:'末页',exact:true}).click();
  await page.locator('#item-rows').getByText('互动5400',{exact:true}).waitFor();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.lastCopy=s;}}}));
  await page.locator('#item-copy').click();
  const copied=await page.evaluate(()=>window.lastCopy.split('\n'));
  assert.equal(copied.length,5400);
  assert.equal(copied[0],'login1');
  assert.equal(copied.at(-1),'login5400');
  await page.locator('#item-scope-field button').click();
  const picker=page.locator('#item-scope-dialog');
  await picker.locator('#item-pick-rows input[value="7000"]').check();
  await picker.locator('#item-pick-pages').getByRole('button',{name:'末页',exact:true}).click();
  await picker.locator('#item-pick-rows input[value="12399"]').check();
  await picker.locator('#item-pick-apply').click();
  assert.equal(await page.locator('#item-scope').inputValue(),'CID:7000、CID:12399');
  await page.locator('#item-submit').click();
  assert.equal(await page.locator('#item-rows tr').count(),2);
  await page.locator('#item-scope-field button').click();
  await picker.locator('#item-pick-clear').click();
  assert.ok(await picker.locator('#item-pick-apply').isDisabled());
  await picker.locator('#item-pick-all').click();
  await page.locator('#item-scope').evaluate(e=>{
    const data=new DataTransfer();data.setData('text/plain','#1-5\nCID:7180\n#1');
    e.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  });
  assert.equal(await page.locator('#item-scope').inputValue(),'#1-5、CID:7180、#1');
  await page.locator('#item-key').fill('Rare Candy');
  await page.locator('#item-min').fill('10');
  await page.getByRole('button',{name:'查找道具',exact:true}).click();
  const buckets=page.locator('#item-buckets'),itemRows=page.locator('#item-rows');
  assert.deepEqual(await buckets.locator('button').allTextContents(),['全部 6','已达标 2','不足 2','待确认 2']);
  await page.locator('#item-sort').click();
  assert.deepEqual(await itemRows.locator('.item-quantity').allTextContents(),['18','10','2','0','—','—']);
  await page.locator('#item-sort').click();
  await buckets.getByRole('button',{name:'不足 2'}).click();
  assert.equal(await itemRows.locator('.item-avatar').first().getAttribute('src'),firstAvatar);
  assert.equal(await itemRows.locator('.item-quantity').first().innerText(),'0');
  assert.equal(await itemRows.locator('.item-verdict').first().innerText(),'还差 10 个');
  await page.locator('#item-copy').click();
  assert.equal(await page.evaluate(()=>window.lastCopy),'login1\nlogin2');
  await itemRows.getByRole('button',{name:'查看背包'}).first().click();
  await page.locator('#account-dialog [data-account-tab="items"][aria-selected="true"]').waitFor();
  await page.locator('#dialog-close').click();
  await buckets.getByRole('button',{name:'已达标 2'}).click();
  assert.equal(await itemRows.locator('.item-quantity').first().innerText(),'10');
  assert.equal(await itemRows.locator('.item-verdict').first().innerText(),'已达标');
  await buckets.getByRole('button',{name:'待确认 2'}).click();
  assert.match(await itemRows.innerText(),/CID 7004/);
  assert.match(await itemRows.innerText(),/CID 7180/);
  assert.match(await itemRows.innerText(),/背包读取失败/);
  assert.equal(await itemRows.locator('.item-open').count(),1);
  assert.equal(await page.evaluate(()=>searchCalls),calls);
  await page.locator('#item-task').click();
  await page.getByText(/本次可运行 1 个/).waitFor();
  await page.locator('#item-task-type').selectOption('routing');
  await page.locator('#item-task-preset').selectOption({label:'补道具 / 公园路线'});
  assert.equal(await page.evaluate(()=>window.itemStarts?.length||0),0);
  await page.locator('#item-task-start').click();
  await page.getByText(/已启动 · 路线巡逻/).waitFor();
  const dispatched=await page.evaluate(()=>window.itemStarts);
  assert.equal(dispatched.length,1);
  assert.deepEqual(dispatched[0].cfg.poolIds,[7000]);
  assert.equal(dispatched[0].cfg.strictPoolIds,true);
  assert.deepEqual(dispatched[0].cfg.taskTypes,['routing']);
  assert.deepEqual(dispatched[0].cfg.presetIds,{routing:'route'});
  assert.equal(dispatched[0].cfg.presetPageId,'saved');
  await page.locator('#item-task').click();
  await page.getByText(/本次可运行 1 个/).waitFor();
  await page.locator('#item-task-type').selectOption('routing');
  await page.evaluate(()=>window.lockShortage=true);
  await page.locator('#item-task-start').click();
  await page.getByText(/CID 7000 的登录账号或可运行状态已变化/).waitFor();
  assert.equal(await page.evaluate(()=>itemStarts.length),1);
  await page.locator('#item-task-cancel').click();
  await page.evaluate(()=>window.lockShortage=false);
  await page.locator('#item-task').click();
  await page.getByText(/本次可运行 1 个/).waitFor();
  await page.locator('#item-task-type').selectOption('routing');
  await page.evaluate(async()=>{
    const {openInventoryDb}=await import('/core/lib/inventory_db.js');
    const db=await openInventoryDb(),tx=db.transaction('accounts','readwrite'),store=tx.objectStore('accounts'),read=store.get('7000');
    read.onsuccess=()=>store.put({...read.result,items:{1301:12}});
    await new Promise((res,rej)=>{tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});db.close();
  });
  await page.locator('#item-task-start').click();
  await page.getByText('有账号已达标、数量待确认或状态异常。请取消并更新显示后重新查找。').waitFor();
  assert.equal(await page.evaluate(()=>itemStarts.length),1);
  await page.locator('#item-task-cancel').click();
  await nav.getByRole('button',{name:'账号与容量',exact:true}).click();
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
    assert.ok(navBox.y>=0 && pageBox.x>=navBox.x+navBox.width-2 && pageBox.y>=0 && pageBox.y+pageBox.height<810);
    await pager.getByRole('button',{name:split?'上一页':'下一页',exact:true}).click();
    assert.match(await pager.innerText(),new RegExp('第 '+(split?1:2)+' / 3'));
    assert.equal(await page.locator('#capacity-filter').inputValue(),'item-limit');
  }
  assert.equal(await page.evaluate(()=>searchCalls),calls);
  await nav.locator('[data-warehouse=capacity]').click();
  await page.waitForFunction(()=>!document.querySelector('#view-capacity').hidden);
  const tools=page.locator('.capacity-pager');
  assert.ok(await tools.evaluate(e=>Boolean(e.compareDocumentPosition(document.querySelector('.capacity-table-wrap')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await tools.getByRole('button',{name:'下一页'}).click();
  assert.match(await tools.innerText(),/第 2 \/ 4/);
  await nav.locator('[data-warehouse=finder]').click();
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
  await page.evaluate(async()=>{
    const {openInventoryDb}=await import('/core/lib/inventory_db.js');
    const db=await openInventoryDb(), tx=db.transaction(['accounts','pokemon','meta'],'readwrite');
    for(const cid of ['7000','7001','7002']){
      const request=tx.objectStore('accounts').get(cid);
      request.onsuccess=()=>tx.objectStore('accounts').put({...request.result,pokemonComplete:true,capturedAt:100000});
    }
    const add=(id,n,fields)=>tx.objectStore('pokemon').put({credentialId:id,key:id+':g'+n,speciesId:94,name:'Gengar',maxTraitsKnown:true,form:'0',...fields});
    add('7000',1,{level:35.5,dynamax:1,xxl:1,shiny:1});
    add('7000',2,{level:35.5,dynamax:1,gigantamax:1,xxs:1});
    add('7000',3,{level:20,size:3,form:'COSTUME'});
    add('7001',1,{level:50,gigantamax:1,xxl:1});
    tx.objectStore('meta').put({key:'cultivation-picker-index-v1',value:{at:100000,rows:[
      {id:'7000',stamp:100000,complete:true,traits:[[94,'dmax',1,0,0,1]]}
    ]}});
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.locator('#finder-query').fill('耿鬼');
  await page.locator('#finder-view').selectOption('accounts');
  await page.locator('#finder-range').fill('#1-3、CID:7180');
  await page.locator('#finder-run').click();
  const report=page.locator('#finder-account-report');
  const rows=report.locator('article');
  await page.getByText(/范围 4 个账号 · 2 个号有匹配 · 已记录 4 只 · 确认 0 只 1 个号 · 待确认 1 个号/).waitFor();
  const first=await rows.first().innerText();
  for(const expected of ['CID 7000','Lv.35.5 ×2','极巨化（JJH） ×1','超极巨化（CJJH） ×1','XXL ×1','XXS ×1','COSTUME ×1'])assert.ok(first.includes(expected),expected);
  await rows.first().locator('summary').click();
  await rows.first().getByRole('button',{name:/Lv.20 · CP/}).waitFor();
  await rows.first().getByRole('button',{name:'查看全部库存'}).click();
  await account.getByText('CID 7000',{exact:true}).waitFor();
  await account.locator('#dialog-close').click();
  await report.getByLabel('排序').selectOption('level');
  assert.match(await rows.first().innerText(),/CID 7001/);
  await report.getByLabel('显示').selectOption('zero');
  assert.match(await rows.first().innerText(),/CID 7002/);
  await report.getByLabel('显示').selectOption('unknown');
  assert.match(await rows.first().innerText(),/CID 7180/);
  await page.locator('#finder-dynamax').check();
  await page.locator('#finder-run').click();
  await page.getByText(/范围 4 个账号 · 1 个号有匹配 · 已记录 1 只/).waitFor();
  // Mixed levels and forms on different individuals must not combine to satisfy a rule.
  await page.evaluate(async()=>{
    const {openInventoryDb}=await import('/core/lib/inventory_db.js');
    const db=await openInventoryDb(),tx=db.transaction('pokemon','readwrite'),store=tx.objectStore('pokemon');
    const add=(cid,id,fields)=>store.put({key:cid+':threshold'+id,credentialId:cid,speciesId:94,name:'Gengar',maxTraitsKnown:true,gigantamax:1,...fields});
    add('7000',1,{level:40.5,form:'1044'});
    add('7000',2,{level:50,form:'GENGAR_NORMAL'});
    add('7001',1,{level:40.5,form:1044});
    add('7001',2,{level:40,form:1044});
    add('7001',3,{level:50,form:2586});
    add('7002',1,{level:40.5,form:1044});
    add('7002',2,{level:null,form:1044});
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.locator('#finder-dynamax').uncheck();
  await page.locator('#finder-gmax').check();
  await page.locator('#finder-form-key').fill('GENGAR_NORMAL');
  await page.locator('#finder-level-min').fill('40.5');
  await page.locator('#finder-min-copies').fill('2');
  await page.locator('#finder-run').click();
  await page.getByText(/范围 4 个账号 · 1 个号达到至少 2 只 · 达标账号共 2 只 · 范围内符合个体条件共 4 只 · 不足 2 只 1 个号 · 待确认 2 个号/).waitFor();
  assert.match(await rows.first().innerText(),/CID 7000/);
  await rows.first().locator('summary').click();
  await rows.first().getByRole('button',{name:/Lv.40.5/}).waitFor();
  assert.equal(await rows.first().locator('details button').count(),2);
  await report.getByLabel('显示').selectOption('unknown');
  assert.ok((await rows.allInnerTexts()).some(text=>text.includes('CID 7002')));
  await page.locator('#finder-form-key').fill('#1044');
  await page.locator('#finder-min-copies').fill('3');
  await page.locator('#finder-run').click();
  await page.getByText(/0 个号达到至少 3 只 · 达标账号共 0 只 · 范围内符合个体条件共 4 只 · 不足 3 只 3 个号 · 待确认 1 个号/).waitFor();
  assert.equal(await rows.count(),0);
  await page.locator('#finder-clear').click();
  for (const id of ['level-min','form-key','min-copies']) assert.equal(await page.locator('#finder-'+id).inputValue(),'');
  await nav.locator('[data-warehouse="scores"]').click();
  const settings=page.locator('.account-filter-disclosure');
  if(await settings.count() && !await settings.evaluate(e=>e.open)) await settings.locator(':scope > summary').click();
  await page.locator('#vf-custom summary').click();
  await page.locator('#vf-pool').selectOption('list');
  await page.locator('#vf-species').fill('耿鬼');
  await page.locator('#vf-size').selectOption('XXL');
  await page.locator('#vf-shape').selectOption('dmax');
  await page.locator('#vf-shiny').check();
  await page.locator('#vf-rule-form button').click();
  await page.waitForFunction(()=>document.querySelector('#vf-list').textContent.includes('互动0001')&&!document.querySelector('#vf-run').disabled);
  const indexed=await page.evaluate(async()=>{
    const {getMeta}=await import('/core/lib/inventory_db.js');
    return (await getMeta('cultivation-picker-index-v1')).rows.find(r=>r.id==='7000');
  });
  assert.equal(indexed.sizeIndexed,true);
  assert.ok(indexed.traits.some(t=>t[0]===94&&t[1]==='dmax'&&t[2]===1&&t[7]==='XXL'));
  assert.ok(indexed.traits.some(t=>t[0]===94&&t[1]==='gmax'&&t[7]==='XXS'));
  assert.deepEqual(errors,[]);
  console.log('Warehouse search and docked pagination verified with 5,400 credentials, 180 saved inventories, desktop and LPM split.');
}finally{await browser.close();}
