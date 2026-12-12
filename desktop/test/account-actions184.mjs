// Offline browser check with real IndexedDB and renderer styles; no LPM calls.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = process.env.PF_TEST_DESKTOP_ROOT || fileURLToPath(new URL('..', import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 840, height: 640 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://pokefleet.test') return route.abort();
    if (url.pathname === '/home')
      return route.fulfill({
        contentType: 'text/html',
        body: `
   <!doctype html><html class="desktop-root"><meta charset="utf-8">
   <link rel="stylesheet" href="/pokedex.css"><body class="desktop-page reference-design">
   <div class="acc-row" data-credential-id="56" data-idx="2"><span>同名</span><input id="editable"></div>
   <button class="account-tile" data-cid="560">同名</button>
   <dialog id="previous"><div data-pf-cid="56">互动56</div></dialog>
   <div data-pf-cid="0" id="bad">无账号</div>
   <script type="module">import {installAccountActions} from '/account-actions.js';installAccountActions();</script>
   </body></html>`,
      });
    const f = path.join(url.pathname.startsWith('/core/') ? root : path.join(root, 'src'), url.pathname);
    return route.fulfill({ path: f });
  });
  await page.goto('https://pokefleet.test/home');
  await page.evaluate(async () => {
    const { openInventoryDb } = await import('/core/lib/inventory_db.js');
    const db = await openInventoryDb(),
      tx = db.transaction(['accounts', 'pokemon'], 'readwrite');
    tx.objectStore('accounts').put({
      credentialId: '56',
      capturedAt: Date.now(),
      gameAccount: 'login56',
      itemWarning: '本轮未读取道具',
      items: { 1301: 256 },
    });
    tx.objectStore('pokemon').put({
      key: '56:1',
      credentialId: '56',
      speciesId: 849,
      name: '颤弦蝾螈',
      cp: 2828,
      shiny: 1,
    });
    await new Promise((yes, no) => {
      tx.oncomplete = yes;
      tx.onerror = no;
    });
    db.close();
    window.db = { pokefleet_cid_lists_v1: [{ name: '主名单', ids: [11] }] };
    window.calls = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => (window.copy = text) } });
    window.chrome ??= {};
    chrome.storage = {
      local: {
        get: async () => structuredClone(window.db),
        set: async (val) => Object.assign(window.db, structuredClone(val)),
      },
    };
    chrome.runtime = {
      sendMessage: async (req) => {
        window.calls.push(req);
        if (req.cmd === 'getAccountActivity')
          return { ok: true, data: { rows: [{ title: req.view, state: String(req.cid), at: 1122 }] } };
        if (req.cmd === 'getSearchDirectory')
          return {
            ok: true,
            data: [
              { id: 56, label: '同名', auth_username: 'login56' },
              { id: 560, label: '同名', auth_username: 'login560' },
            ],
          };
        throw Error(req.cmd);
      },
    };
  });
  const row = page.locator('.acc-row span'),
    menu = page.locator('dialog.aa-menu[open]'),
    sheet = page.locator('dialog.aa-sheet[open]');
  const right = (target) => target.click({ button: 'right' });
  for (const selector of ['#editable', '#bad']) {
    await right(page.locator(selector));
    assert.equal(await menu.count(), 0);
  }
  await right(row);
  await page.locator('.acc-row').evaluate((r) => (r.dataset.credentialId = '560'));
  await menu.getByText('查看精灵背包').click();
  await sheet.getByText('闪光 颤弦蝾螈').waitFor();
  assert.match(await sheet.textContent(), /CP 2828/);
  await sheet.getByText('道具背包').click();
  await sheet.getByText('神奇糖果').waitFor();
  assert.match(await sheet.textContent(), /本轮未读取道具/);
  for (const [tab, key] of [
    ['互动情况', 'interactions'],
    ['运行记录', 'runs'],
  ]) {
    await sheet.getByText(tab).click();
    await sheet.getByText(key).waitFor();
    assert.match(await sheet.locator('.aa-row').textContent(), /56/);
  }
  await sheet.getByText('关闭').click();
  await right(page.locator('.account-tile'));
  await menu.getByText('复制账号信息').click();
  await page.waitForFunction(() => window.copy === '同名 · login560 · CID 560');
  await page.keyboard.press('Escape');
  await page.locator('#previous').evaluate((d) => d.showModal());
  await right(page.locator('[data-pf-cid="56"]'));
  await menu.getByText('加入账号名单').click();
  for (const msg of ['已加入', '已在']) {
    await sheet.getByText('确认加入').click();
    await sheet.getByText(msg, { exact: false }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.db.pokefleet_cid_lists_v1[0].ids), [11, 56]);
  }
  await sheet.locator('select').selectOption('');
  await sheet.locator('input').fill('新名单');
  await sheet.getByText('确认加入').click();
  await sheet.getByText('已加入「新名单」', { exact: false }).waitFor();
  await sheet.getByText('关闭').click();
  assert.equal(await page.locator('#previous').isVisible(), true);
  assert.deepEqual(errors, []);
  console.log(
    'Account menu works in virtual lists and modal dialogs. Verified local bags, precise history scope, copying and non-destructive list updates.',
  );
} finally {
  await browser.close();
}
