import assert from 'node:assert/strict';
import path from 'node:path';

async function size(app,page,width,height){
  const window=await app.browserWindow(page);
  await window.evaluate((w,s)=>w.setContentSize(s.width,s.height),{width,height});
  // macOS hosted displays can cap native window height. Also set Chromium's
  // viewport so the large-screen layout is rendered at the requested size.
  await page.setViewportSize({width,height});
  await page.waitForTimeout(150);
}
async function fillsWindow(page){
  const box=await page.evaluate(()=>({w:innerWidth,h:innerHeight,html:document.documentElement.getBoundingClientRect().toJSON(),body:document.body.getBoundingClientRect().toJSON()}));
  assert.ok(Math.abs(box.html.width-box.w)<=1,'html must fill the native viewport');
  assert.ok(Math.abs(box.body.width-box.w)<=1,'body must fill the native viewport');
  assert.ok(Math.abs(box.body.height-box.h)<=1,'body must fill the native viewport height');
}
async function noHorizontalOverflow(page,selector){
  const box=await page.locator(selector).evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth}));
  assert.ok(box.scroll<=box.client+2,`${selector} overflows horizontally: ${JSON.stringify(box)}`);
}
async function theme(page,value){await page.evaluate(v=>document.documentElement.dataset.theme=v,value);await page.waitForTimeout(200);}

export async function verifyLoginLayout(app,page,qa){
  await page.waitForSelector('#login-form');
  for(const [width,height] of [[840,640],[1400,900],[1920,1080]]){
    await size(app,page,width,height);await fillsWindow(page);
    const box=await page.locator('#login-form').boundingBox();
    const widthNow=await page.evaluate(()=>innerWidth);
    assert.ok(Math.abs(box.x+box.width/2-widthNow/2)<2,`Login must be centered in the whole window: ${JSON.stringify({box,widthNow})}`);
    await noHorizontalOverflow(page,'#view-login');
    await page.locator('#btn-login').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('#btn-login').isVisible());
    if(width===1400){
      for(const value of ['light','dark']){await theme(page,value);await page.screenshot({path:path.join(qa,`login-${value}.png`)});}
    }
  }
  await size(app,page,1400,900);await theme(page,'light');
}

export async function verifyConsoleLayout(app,page,qa){
  await page.locator('#config-assistant').evaluate(e=>e.open=false);
  await page.waitForTimeout(5000);
  const select=tab=>page.evaluate(t=>document.querySelector(`#tabs [data-tab="${t}"]`).click(),tab);
  for(const [width,height] of [[840,640],[1400,900],[1920,1080]]){
    await size(app,page,width,height);await fillsWindow(page);
    for(const tab of ['run','accounts','inventory','import','presets','jobs','fleet']){
      await select(tab);await noHorizontalOverflow(page,`#tab-${tab}`);await noHorizontalOverflow(page,'#view-main');await noHorizontalOverflow(page,'#topbar');
    }
    for(const step of ['accounts','formation','tasks','finish']){
      await page.locator(`[data-plan-step="${step}"]`).click();await noHorizontalOverflow(page,'.plan-workspace');
      if(step==='finish')await page.locator('#fleet-battle-mode').selectOption('status');
      for(const value of ['light','dark']){await theme(page,value);await page.locator('#plan-scroll').evaluate(e=>e.scrollTop=0);if(width===1400){await page.locator(`[data-plan-panel="${step}"]`).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(qa,`plan-${step}-${value}.png`)});}}
      await page.locator('#plan-scroll').evaluate(e=>e.scrollTop=e.scrollHeight);
      const bounds=await page.evaluate(()=>{const b=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {steps:b('.plan-steps'),scroll:b('#plan-scroll'),actions:b('.fleet-actions'),top:b('.workbench-subnav'),height:innerHeight};});
      assert.ok(bounds.steps.y>=bounds.top.bottom-1,'step bar stays below workspace navigation');
      assert.ok(bounds.scroll.y>=bounds.steps.bottom-1,'body never scrolls over step navigation');
      assert.ok(bounds.scroll.bottom<=bounds.actions.y+1,'body never overlaps action footer');
      assert.ok(bounds.actions.bottom<=bounds.height+1,'actions stay inside the window');
    }
    await page.locator('#btn-fleet-start').scrollIntoViewIfNeeded();assert.ok(await page.locator('#btn-fleet-start').isVisible());
    await select('run');await theme(page,'light');await page.screenshot({path:path.join(qa,`run-${width}.png`)});
  }
  await size(app,page,1400,900);await theme(page,'light');await select('fleet');await page.locator('[data-plan-step="finish"]').click();await page.locator('#fleet-battle-mode').selectOption('timer');await select('accounts');
  await page.screenshot({path:path.join(qa,'accounts-light.png')});
}

export async function verifyUtilityLayout(app,page,qa){
  await size(app,page,1920,1080);
  await page.locator('#btn-theme').click();await page.locator('button[data-appearance="dark"]').click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  assert.equal(await page.locator('button[data-appearance="dark"]').getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Escape');
  await page.locator('#btn-refresh').click();
  await page.waitForFunction(()=>document.querySelector('#utility-status').dataset.state==='success');
  await page.screenshot({path:path.join(qa,'toolbar-dark.png')});
  await page.locator('#btn-theme').click();await page.locator('button[data-appearance="light"]').click();await page.keyboard.press('Escape');
  await page.locator('#btn-notify').click();
  await page.locator('.utility-tab[data-section="notifications"]').click();
  assert.ok(await page.locator('#nt-save').isVisible());
  await page.locator('.utility-tab[data-section="login"]').click();
  assert.equal(await page.locator('#nt-save').isVisible(),false);
  await page.locator('#btn-notify').click();
  await size(app,page,840,640);
  assert.equal(await page.locator('#btn-diag').isVisible(),false);
  await page.locator('.utility-more').click();assert.ok(await page.locator('#btn-diag').isVisible());
  await page.screenshot({path:path.join(qa,'toolbar-compact.png')});
  await page.keyboard.press('Escape');
  const window=await app.browserWindow(page);
  await window.evaluate(w=>w.webContents.setZoomFactor(1.25));
  await page.locator('.desktop-navigation [data-open="plans"]').click();
  await noHorizontalOverflow(page,'#topbar');await noHorizontalOverflow(page,'#view-main');
  await page.locator('#plan-scroll').evaluate(e=>e.scrollTop=e.scrollHeight);
  assert.ok(await page.locator('#btn-fleet-start').isVisible());
  await page.screenshot({path:path.join(qa,'plan-125-percent.png')});
  await window.evaluate(w=>w.webContents.setZoomFactor(1));
  await size(app,page,1400,900);
}

export async function verifySecondaryLayout(app,page,qa,name){
  await page.waitForSelector('.desktop-sidebar');
  for(const width of [840,1400]){
    await size(app,page,width,900);await fillsWindow(page);await noHorizontalOverflow(page,'main');
    if(width===1400){
      for(const value of ['light','dark']){await theme(page,value);await page.screenshot({path:path.join(qa,`${name}-${value}.png`)});}
    }
  }
  await theme(page,'light');
}
