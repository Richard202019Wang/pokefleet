import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const {chromium}=createRequire(new URL('../desktop/package.json',import.meta.url))('playwright-core');
const root=path.resolve(new URL('../extension',import.meta.url).pathname);
const qa=path.resolve(new URL('../qa',import.meta.url).pathname);fs.mkdirSync(qa,{recursive:true});
const font=process.env.QA_FONT_PATH;
const server=http.createServer((req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname;
  const filename=route==='/qa-font'&&font?font:path.join(root,route);
  if(filename!==font&&!filename.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  fs.readFile(filename,(err,body)=>{if(err){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':filename.endsWith('.json')?'application/json':filename.endsWith('.otf')?'font/otf':'text/html');res.end(body);});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox','--disable-gpu','--no-zygote']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1050}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{let stock=40,enabled=true;window.__sent=[];const saved=JSON.parse(localStorage.getItem('capture-qa')||'{}');window.chrome={storage:{local:{get:async k=>({[k]:saved[k]}),set:async o=>{Object.assign(saved,o);localStorage.setItem('capture-qa',JSON.stringify(saved));}}},runtime:{
    onMessage:{addListener:()=>{}},sendMessage:(msg,callback)=>{
      window.__sent.push(msg);
      if(msg.cmd==='configureInventoryCapture')enabled=msg.enabled;
      let data={pending:0,gapMs:1500,enabled};
      if(msg.cmd==='captureOnlineInventory'){
        const ok=window.__sent.filter(entry=>entry.cmd===msg.cmd).length!==2;
        setTimeout(()=>callback(ok?{ok:true,data:{queued:1}}:{ok:false,error:'采集未就绪'}),30);return;
      }
      if(msg.cmd==='getInventoryOnlyProgress'){callback({ok:true,data:null});return;}
      if(msg.cmd==='getState')data={loggedIn:true,credentials:[{id:1},{id:2}]};
      if(msg.cmd==='inventoryDriveStatus')data={clientId:'',auto:false,redirectUrl:'https://test.chromiumapp.org/drive',authorized:false,job:null};
      if(msg.cmd==='inventoryCandyPrepare')data={token:'QA_ONLY',available:stock,speciesId:889,itemId:msg.itemId};
      if(msg.cmd==='inventoryCandyUse'){stock-=msg.count;data={state:'success',available:stock,message:'已使用 '+msg.count+' 个 Rare Candy'};}
      callback({ok:true,data});
    }}};});
  await page.route('https://**/*',async route=>{
    const url=route.request().url();
    if(url.endsWith('index.json'))return route.fulfill({contentType:'application/json',body:fs.readFileSync(path.join(root,'inventory/catalogs',url.includes('/background/')?'background.json':'pokemon.json'))});
    const img=path.join(qa,url.includes('/background/')?'background249.png':'shiny-form.png');
    return fs.existsSync(img)?route.fulfill({contentType:'image/png',body:fs.readFileSync(img)}):route.abort();
  });
  const base=`http://127.0.0.1:${server.address().port}`;
  const addFont=async()=>{if(font)await page.addStyleTag({content:'@font-face{font-family:QAChinese;src:url(/qa-font)}body,button,input,select{font-family:Arial,QAChinese,sans-serif!important}'});};
  await page.goto(base+'/inventory/dashboard.html');
  await page.waitForFunction(()=>document.querySelector('#drive-redirect').textContent.length>0);
  await page.evaluate(async()=>{
    const {normalizeInventorySnapshot}=await import('../lib/inventory_normalize.js');
    const {replaceAccountSnapshot}=await import('../lib/inventory_db.js');
    for(const cid of [1,2]){
      const rows=Array.from({length:cid===1?125:4},(_,i)=>({pokedex_id:889,pokemon_id:String(cid*1000+i),pokemon_name:'Zamazenta',form:2578,
        shiny:true,alignment:i<100?1:0,costume:i<90?1:0,individual_attack:i<80?15:12,individual_defense:15,individual_stamina:15,
        cp:2345,size:5,bread_mode:1,location_card_id:249,pvp_great:{rank:i+1,pokemon:889,cp:1498,level:20},pvp_ultra:{rank:200-i,pokemon:889,cp:2499,level:30}}));
      await replaceAccountSnapshot(normalizeInventorySnapshot({credential:{id:cid,label:'a'+cid+'buou090',auth_username:'buou090'},player:{name:'Trainer '+cid,team:cid,maxPokemonStorage:300,maxItemStorage:1000},
        pokemon:{data:rows},inventory:{data:{items:[{item_id:1301,count:40},{item_id:1302,count:3}]}},capturedAt:Date.now()}));
    }
  });
  await page.reload();await addFont();
  await page.waitForFunction(()=>document.querySelectorAll('.account-card').length===2);
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:path.join(qa,'accounts-dark.png'),fullPage:true});
  for(const expected of ['已加入后台队列','采集未就绪','已加入后台队列']){
    await page.locator('#capture-online').click();
    await page.waitForFunction(text=>!document.querySelector('#capture-online').disabled&&document.querySelector('#toast').textContent.includes(text),expected);
  }
  await page.locator('.account-card').first().click();
  await page.waitForFunction(()=>document.querySelectorAll('#dialog-body .pokemon-card').length===60);
  await page.locator('#dialog-body [data-finder-open=advanced]').click();
  for(const id of ['costume','shadow','perfect'])await page.locator('#account-finder-'+id).check();
  await page.locator('#account-finder-pvp').selectOption('gl');await page.locator('#account-finder-run').click();
  await page.waitForFunction(()=>document.querySelector('#dialog-body').textContent.includes('匹配 80 只'));
  await page.locator('#dialog-body').getByRole('button',{name:'下一页',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('#dialog-body .pokemon-card').length===20);
  assert.equal(await page.locator('#account-finder-costume').isChecked(),true);
  await page.screenshot({path:path.join(qa,'account-filters-dark.png')});
  await page.locator('#dialog-body .pokemon-card').first().click();
  await page.getByRole('button',{name:'读取当前 Candy 余额',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.candy-state').textContent.includes('40'));
  await page.getByRole('spinbutton',{name:'Rare Candy 使用数量'}).fill('8');
  await page.getByRole('button',{name:'确认使用',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.candy-state').textContent.includes('当前余额：32'));
  assert.equal(await page.getByRole('button',{name:'确认使用',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.__sent.filter(x=>x.cmd==='inventoryCandyUse').length),1);
  await page.screenshot({path:path.join(qa,'candy-dark.png')});
  await page.locator('#pokemon-dialog-close').click();await page.locator('#dialog-close').click();
  await page.getByRole('button',{name:'精灵查找',exact:true}).click();
  await page.locator('#view-finder [data-finder-open=advanced]').click();
  await page.locator('#finder-costume').check();await page.locator('#finder-pvp').selectOption('gl');
  await page.locator('#finder-pvp-rank').fill('10');await page.locator('#finder-run').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.includes('14 个匹配'));
  await page.locator('#exclude-panel > summary').click();
  await page.locator('#exclude-list input').first().check();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.includes('4 个匹配'));
  await page.reload();await addFont();
  await page.getByRole('button',{name:'精灵查找',exact:true}).click();
  await page.locator('#finder-run').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.includes('4 个匹配'));
  await page.locator('#exclude-panel > summary').click();
  assert.equal(await page.locator('#exclude-list input').first().isChecked(),true,'exclusion persisted');
  await page.locator('#exclude-clear').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.includes('14 个匹配'));
  await page.locator('#finder-clear').click();
  await page.waitForFunction(()=>document.querySelector('#finder-result').textContent.includes('129 个匹配'));
  await page.locator('#capture-stop').click();
  assert.equal(await page.evaluate(()=>window.__sent.some(m=>m.cmd==='stopInventoryCapture')),true);
  await page.locator('#theme').click();
  await page.screenshot({path:path.join(qa,'finder-light.png'),fullPage:true});
  await page.getByRole('button',{name:'采集与备份',exact:true}).click();
  await page.locator('#capture-start').fill('2');await page.locator('#capture-end').fill('20');
  await page.locator('#capture-only').click();
  assert.equal(await page.evaluate(()=>window.__sent.some(m=>m.cmd==='startInventoryOnly'&&m.start===2&&m.end===20)),true);
  await page.locator('#capture-auto').uncheck();
  assert.equal(await page.evaluate(()=>window.__sent.some(m=>m.cmd==='configureInventoryCapture'&&m.enabled===false)),true);
  assert.equal(await page.locator('#capture-auto').isChecked(),false);
  await page.screenshot({path:path.join(qa,'backup-light.png'),fullPage:true});
  await page.goto(base+'/inventory/help.html#google');
  assert.equal(await page.evaluate(()=>document.characterSet),'UTF-8');assert.equal((await page.textContent('body')).includes('�'),false);
  await page.goto(base+'/inventory/dashboard.html');await page.setViewportSize({width:390,height:844});await addFont();
  await page.getByRole('button',{name:'精灵查找',exact:true}).click();await page.locator('#finder-run').click();
  await page.waitForFunction(()=>document.querySelectorAll('#pokemon-list .pokemon-card').length===60);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true,'mobile page does not overflow');
  await page.screenshot({path:path.join(qa,'finder-mobile.png'),fullPage:true});
  if(errors.length)throw new Error(errors.join('\n'));
  console.log('Browser UI passed: account filters/pagination, Candy confirmation, shared Finder filters, light/dark themes, UTF-8 help, mobile width. API responses and snapshot rows are test fixtures.');
} finally {await browser.close();server.close();}
