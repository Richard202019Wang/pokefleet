// Run after prepare:core with CHROMIUM_PATH pointing to a desktop Chromium build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = process.env.PF_TEST_DESKTOP_ROOT || fileURLToPath(new URL('..', import.meta.url));
const origin = 'http://pokefleet.test';
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox']});
try {
  const page = await browser.newPage({viewport:{width:1520,height:840}});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  // Serve the prepared desktop entry and its assets. All IPC and network stay local.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const base = url.pathname.startsWith('/core/') ? root : path.join(root,'src');
    const file = path.join(base,url.pathname);
    if (!await fs.stat(file).then(s=>s.isFile(),()=>false)) return route.fulfill({status:404,body:''});
    await route.fulfill({path:file});
  });
  await page.addInitScript(() => {
    const listeners = {addListener(){}, removeListener(){}};
    const accounts = Array.from({length:5400}, (_,i) => ({
      id:i+1, label:'互动'+String(i+1).padStart(4,'0'), auth_username:'test'+String(i+1).padStart(4,'0')
    }));
    const state = {loggedIn:true,user:{username:'qa'},credentials:accounts,onlineCount:54,
      disconnectAll:{message:'已解除本地保护；服务器未确认的操作可能仍在执行，请避免重复扣糖'}};
    window.pfChrome = {
      runtime:{getURL:p=>new URL('/core/'+p,location.href).href,onMessage:listeners,
        async sendMessage({cmd},callback){
          let response = {ok:false,error:'Unused fixture command: '+cmd};
          if (cmd==='getState' || cmd==='refresh') response={ok:true,data:state};
          if (cmd==='bannedCleanupStatus') response={ok:true,data:null};
          if (callback) queueMicrotask(()=>callback(response));
          return response;
        }},
      storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}},onChanged:listeners}
    };
    let mode='off';
    const fetchLocal=window.fetch.bind(window);
    window.pfDesktop = {
      on:listeners,
      async call(method,args={}){
        if (method==='lpm.mode') mode=args.mode;
        if (method.startsWith('lpm.')) return {mode,auto:true};
        if (method==='appearance.preferences') return args;
        if (method==='desktop.status') return {ready:true,spaces:[{id:'default',name:'测试'}],profile:'default'};
        return {};
      },
      async fetch({url}){
        const r=await fetchLocal(url);
        return {status:r.status,headers:[...r.headers],body:new Uint8Array(await r.arrayBuffer())};
      }
    };
  });

  await page.goto(origin+'/core/popup/popup.html');
  await page.locator('.desktop-navigation [data-open=accounts]').click();
  await page.waitForFunction(()=>document.querySelector('#sel-count').textContent.includes('5400'));
  const list=page.locator('#vlist'), inspector=page.locator('.account-inspector');
  const back=page.locator('.inspector-dismiss'), batch=page.locator('.account-ops-toggle');
  const panel=page.locator('#desktop-lpm-panel'), divider=page.locator('#lpm-divider');
  const last=page.locator('.acc-row').filter({has:page.getByText('test5400',{exact:true})});

  async function openSplit(){
    await page.locator('#desktop-lpm-open').click();
    await page.locator('#lpm-split').click();
    await page.waitForFunction(()=>document.body.dataset.lpmMode==='split');
  }
  async function dragTo(left){
    const r=await divider.boundingBox(), y=r.y+r.height/2;
    await page.mouse.move(r.x+r.width/2,y);
    await page.mouse.down();
    await page.mouse.move(left,y,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(x=>Math.abs(document.querySelector('#desktop-lpm-panel').getBoundingClientRect().left-x)<2,left);
  }
  async function checkNarrowDetails(){
    assert.ok(await back.isVisible() && !await list.isVisible());
    const r=await inspector.boundingBox(), map=await panel.boundingBox();
    assert.ok(r.height>300 && r.x>=0 && r.x+r.width<=map.x+1);
    assert.ok(r.y+r.height<=page.viewportSize().height+1);
    assert.equal(await page.locator('.inspector-title strong').textContent(),'test5400');
  }

  await openSplit();
  assert.ok((await list.boundingBox()).height>=320);
  await list.evaluate(e=>e.scrollTop=e.scrollHeight);
  await last.locator('input').check();
  const top=await list.evaluate(e=>e.scrollTop);
  await last.locator('.acc-inspect').click();
  await checkNarrowDetails();
  await page.keyboard.press('Escape');
  assert.equal(await list.evaluate(e=>e.scrollTop),top);
  assert.ok(await last.locator('input').isChecked());
  assert.ok(await last.locator('.acc-inspect').evaluate(e=>e===document.activeElement));

  for (const [width,height,left] of [[1820,800,620],[1820,800,940],[1820,800,1370],[1280,640,600],[1160,600,610],[1520,840,760]]) {
    await page.setViewportSize({width,height});
    await dragTo(left);
    if (await back.isVisible()) await back.click();
    const narrow=(await page.locator('.accounts-workspace').boundingBox()).width<=900;
    assert.equal(await batch.isVisible(),narrow);
    assert.ok(await list.evaluate(e=>e.clientHeight>=120 && e.scrollWidth<=e.clientWidth+1));
    await last.locator('.acc-inspect').click();
    if (narrow) {
      await checkNarrowDetails();
      await back.click();
    } else {
      assert.ok(await list.isVisible() && !await back.isVisible());
      const row=await list.boundingBox(), details=await inspector.boundingBox();
      assert.ok(row.x+row.width<=details.x);
    }
  }
  await batch.click();
  await page.locator('.pf-account-tools summary').click();
  assert.ok(await page.locator('#btn-killall').isVisible());
  await batch.click();
  await page.locator('#search').fill('test5399');
  await page.waitForFunction(()=>document.querySelector('#vlist-spacer').offsetHeight===64);
  await page.locator('#btn-select-filtered').click();
  assert.match(await page.locator('#sel-count').innerText(),/已选 2/);
  await page.locator('#search').fill('');
  await page.locator('[data-account-filter=online]').click();
  await page.locator('#list-empty').waitFor();
  await page.locator('[data-account-filter=all]').click();
  await page.evaluate(()=>pfAppearance.preferences({density:'compact'}));
  await page.waitForFunction(()=>document.querySelector('.acc-row').offsetHeight===48);
  await list.evaluate(e=>e.scrollTop=e.scrollHeight);
  await last.locator('.acc-inspect').click();
  await page.locator('#lpm-close').click();
  assert.ok(await list.isVisible() && await inspector.isVisible() && !await back.isVisible());
  await openSplit();
  await back.click();
  await page.setViewportSize({width:840,height:640});
  await page.waitForFunction(()=>document.body.dataset.lpmMode==='full');
  await page.locator('#lpm-close').click();
  await last.locator('.acc-inspect').click();
  await back.click();
  assert.ok(await last.locator('input').isChecked());
  assert.equal(await page.locator('.acc-row').count(),60);
  assert.deepEqual(errors,[]);
  console.log('Account split layout passed at six divider positions with 5,400 accounts.');
} finally {
  await browser.close();
}
