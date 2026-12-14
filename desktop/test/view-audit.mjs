// Offline desktop UI regression run. Use npm run prepare:core first, or set
// PF_TEST_DESKTOP_ROOT to the unpacked desktop app. No live service calls.
// W and H set the viewport. SPLIT=1 and DARK=1 exercise docking and dark mode.
// OUT is the screenshot destination. CHROMIUM_PATH selects the browser.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = process.env.PF_TEST_DESKTOP_ROOT || fileURLToPath(new URL('..', import.meta.url));
const origin = 'https://pokefleet.test';
const version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 810 } });
  page.on('console', (msg) => {
    if (msg.text().startsWith('fixture')) console.log(msg.text());
  });
  const errors = [];
  page.on('pageerror', (e) => console.error(e.stack?.slice(0, 320)));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 404, body: '' });

    const file = path.join(url.pathname.startsWith('/core/') ? root : path.join(root, 'src'), url.pathname);
    if (
      !(await fs.stat(file).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ path: file });
  });
  page.setDefaultTimeout(9000);
  await page.addInitScript(
    ({ split, version }) => {
      const accounts = Array.from({ length: 64 }, (_, i) => ({
        id: 7000 + i,
        label: '互动' + String(i + 1).padStart(4, '0'),
        auth_username: 'login' + (i + 1),
      }));
      const on = { addListener() {}, removeListener() {} },
        nativeFetch = fetch.bind(window);
      const local = {
        get: async (keys) => {
          const v = JSON.parse(localStorage.getItem('qa-state') || '{}');
          if (keys == null) return v;
          return Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys]).filter((k) => k in v).map((k) => [k, v[k]]),
          );
        },
        set: async (v) =>
          localStorage.setItem(
            'qa-state',
            JSON.stringify({ ...JSON.parse(localStorage.getItem('qa-state') || '{}'), ...v }),
          ),
        remove: async () => {},
      };
      window.searchCalls = 0;
      window.pfChrome = {
        storage: { local, onChanged: on },
        runtime: {
          getURL: (s) => new URL('/core/' + s, location.href).href,
          onMessage: on,
          async sendMessage({ cmd, ...args }, cb) {
            let data = null;
            if (['getState', 'refresh'].includes(cmd))
              data = {
                loggedIn: !location.search.includes('login'),
                user: { username: 'demo', tier: '演示', max_sessions: 40 },
                credentials: accounts,
                sessions: [],
                tasks: [],
                maxSessions: 40,
              };
            if (cmd === 'renameAccounts') data = { credentials: accounts, protectedIds: [], saved: {} };
            if (cmd === 'renameArchives') data = [];
            const noData = () => {
              const reply = { ok: true, data: null };
              if (cb) queueMicrotask(() => cb(reply));
              return reply;
            };
            if (cmd === 'dailyGiftStatus' && window.sampleGift) {
              const reply = { ok: true, data: window.sampleGift };
              if (cb) queueMicrotask(() => cb(reply));
              return reply;
            }
            if (cmd === 'renameStatus') return noData();
            if (cmd === 'getSearchDirectory') {
              data = accounts;
              window.searchCalls++;
            }
            if (cmd === 'diagnose')
              data = {
                totals: { credentials: 64, online: 0, pool: 64, protected: 0 },
                duplicates: [],
                errorGroups: [],
                strayOnline: [],
                keptOffline: [],
                quarantined: [],
              };
            if (['healthPreview', 'shopPreview'].includes(cmd))
              data = {
                count: args.count,
                concurrency: args.concurrency,
                maxPrice: 200,
                maxCoins: 200 * args.count * args.ids.length,
                accounts: accounts
                  .filter((a) => args.ids.includes(String(a.id)))
                  .map((a) => ({ cid: a.id, label: a.label, username: a.auth_username })),
              };
            if (cmd === 'healthStart' || cmd === 'shopStart') throw Error('unexpected start');
            if (cmd === 'listFleetGroups')
              data = {
                enabled: true,
                groups: [
                  { id: 'default', slots: 38, name: '普通轮换' },
                  { id: 'g_00000000000000000000000000000094', slots: 2, name: '独立小号' },
                ],
                capacity: { max: 40, allocated: 40, reserved: 0, available: 0 },
              };
            if (
              [
                'shopAccounts',
                'healthAccounts',
                'trainingAccounts',
                'dailyAccounts',
                'rosterAccountSelection',
              ].includes(cmd)
            )
              data = { credentials: accounts, protectedIds: [], mains: [] };
            if (
              [
                'bannedCleanupStatus',
                'disconnectAllStatus',
                'trainingStatus',
                'shopStatus',
                'healthStatus',
                'getFleet',
                'getInventoryOnlyProgress',
                'valueActionStatus',
                'dailyGiftStatus',
                'dailyNameStatus',
                'sparringStatus',
              ].includes(cmd)
            )
              return noData();
            if (
              [
                'relayLists',
                'dailySmallExclusions',
                'dailyLists',
                'listRolePresets',
                'listPresets',
                'getLog',
                'listPresetPages',
                'listJobs',
                'listSchemes',
                'listFleetSchemes',
              ].includes(cmd)
            )
              data = [];
            if (
              [
                'adventureConfig',
                'getKeep',
                'getNotifyConfig',
                'getAuthConfig',
                'inventoryDriveStatus',
                'loadAuth',
                'getAuth',
                'getAuthStatus',
                'getAuthPrefs',
                'getAuthSettings',
                'listAssignments',
                'getChallengeStatus',
                'getTrainingConfig',
                'getShopStatus',
                'getHealStatus',
                'noop',
              ].includes(cmd)
            )
              data = {};
            if (cmd === 'listSchemes' && window.testSchemes) data = window.testSchemes;
            if (cmd === 'getSchemeHistory')
              data = { versions: [{ revision: 2 }], references: window.testReservations };
            if (cmd === 'deleteScheme') {
              window.testDeletions.push(args);
              window.testSchemes = window.testSchemes.filter(r => r.id !== args.id);
              data = { removedReservations: args.removePending.length };
            }
            if (cmd === 'getRunReports') data = { history: [] };
            if (cmd === 'scheduleQueueStatus') data = { items: [], queueState: 'idle' };
            if (cmd === 'inventoryCleanupDefaults') data = {};
            if (cmd === 'inventoryCandyCapacityDefaults') data = { config: {}, source: '默认方案' };
            if (cmd === 'inventoryCapacityStatusPage')
              data = { page: 1, pages: 1, results: [], total: 0, resultCount: 0 };
            if (cmd === 'trainingCatalog')
              data = await (await nativeFetch('/core/inventory/catalogs/training.json')).json();
            if (cmd === 'rosterLists') data = { power: [], manual: [] };
            if (cmd === 'getInventoryOverview') data = { pending: 0 };
            if (!data) console.info('fixture', cmd);
            const reply = data ? { ok: true, data } : { ok: false, error: 'Unused fixture command ' + cmd };
            if (cb) queueMicrotask(() => cb(reply));
            return reply;
          },
        },
      };
      let mode = split ? 'split' : 'off';
      window.pfDesktop = {
        on,
        async call(name, args = {}) {
          if (name === 'overview.target') return null;
          if (name === 'overview.taskHub')
            return {
              at: Date.now(),
              capacity: { online: 0, max: 40, free: 40, closing: 0, at: Date.now() },
              fleets: [],
              activities: [],
              jobs: [],
              issues: [],
              warnings: [],
              ...window.hubTest,
            };
          if (name === 'overview.read')
            return {
              spaces: [
                {
                  name: '默认 LPM',
                  identity: 'demo',
                  id: 'qa',
                  ready: true,
                  groups: [],
                  jobs: [],
                  activities: [],
                  queue: { pending: 0 },
                },
              ],
              at: Date.now(),
            };
          if (name === 'activities.list')
            return {
              events: [
                {
                  id: 'demo1',
                  name: '周末活动演示',
                  type: '演示日程',
                  places: ['多伦多'],
                  start: new Date(Date.now() - 3600000).toISOString(),
                  end: new Date(Date.now() + 3600000).toISOString(),
                  pokemon: [],
                  facts: [],
                },
              ],
              news: [
                {
                  id: 'demo2',
                  title: '公告列表演示',
                  date: new Date().toISOString(),
                  places: ['全球'],
                  url: 'https://example.org/',
                },
              ],
              checked: {},
              errors: {},
            };
          if (name === 'update.status')
            return { enabled: true, message: '已是最新版本', phase: 'idle', percent: 0, installHint: '' };
          if (name === 'lpm.mode') mode = args.mode;
          if (name.startsWith('lpm.')) return { mode, auto: true, profileName: '默认 LPM' };
          if (name === 'desktop.status')
            return {
              ready: true,
              version,
              core: '1.13.102',
              backup: {},
              dataPath: 'PokeFleet',
              spaces: [{ id: 'qa', name: '默认 LPM', ready: true, identity: 'demo' }],
              profile: 'qa',
            };
          return {};
        },
        async fetch({ url }) {
          if (new URL(url).origin !== location.origin)
            return { status: 404, headers: [], body: new Uint8Array() };
          const r = await nativeFetch(url);
          return { status: r.status, headers: [...r.headers], body: new Uint8Array(await r.arrayBuffer()) };
        },
      };
    },
    { split: process.env.SPLIT === '1', version },
  );
  const out = process.env.OUT || path.join(root, 'qa', 'view-audit');
  await fs.mkdir(out, { recursive: true });
  const w = Number(process.env.W || 1366),
    h = Number(process.env.H || 810);
  await page.setViewportSize({ width: w, height: h });
  const go = async (url) => {
    await page.goto(origin + url);
    await page.waitForTimeout(330);
    if (process.env.DARK === '1')
      await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
  };
  const click = async (sel) =>
    page.evaluate((s) => {
      let e = document.querySelector(s);
      if (!e) throw Error('Missing ' + s);
      e.click();
    }, sel);
  const snap = async (n) => {
    await page.waitForTimeout(155);
    const data = await page.evaluate(() => {
      const $ = (s) => document.querySelector(s);
      const list = [
        ...document.querySelectorAll(
          'body,main,section,nav,header,.tab,.desktop-sidebar,.workbench-card,.toolbar,dialog,form,footer',
        ),
      ]
        .filter(
          (e) =>
            !e.querySelector(':scope > .workflow-footer') &&
            e.clientWidth &&
            e.scrollWidth > e.clientWidth + 3,
        )
        .map((e) => (e.id || e.className || e.nodeName) + ':' + e.clientWidth + '/' + e.scrollWidth);
      const views = [
        ...document.querySelectorAll('.tab:not([hidden]),main>section[id^=view-]:not([hidden]),dialog[open]'),
      ].map((e) => e.id || e.className);
      const issues = document.body.innerText
        .split('\n')
        .filter((t) => /undefined|NaN|is not a function|Unused fixture|Cannot read/.test(t))
        .slice(0, 2);
      return { views, issues, overflow: list.slice(0, 8), main: $('main,#view-main')?.clientWidth };
    });
    console.log(n, JSON.stringify(data));
    assert.deepEqual(data.issues, [], n);
    assert.deepEqual(data.overflow, [], n);
    await page.screenshot({ path: out + '/' + n + '.jpg', quality: 83 });
  };
  const app = '/core/popup/popup.html';
  await go(app + '?login');
  await snap('00-login');
  await go(app);
  await click('#tabs [data-tab=run]');
  await snap('01-run');
  assert.equal(await page.locator('.run-controlbar button:disabled:visible').count(), 0);
  assert.equal(await page.locator('#run-emergency-stop').getAttribute('aria-describedby'), 'emergency-scope');
  assert.match(await page.locator('#emergency-scope').innerText(), /所有已登录 LPM/);
  await page.locator('#quickdex-open').click();
  const query = page.getByRole('textbox', { name: '查询宝可梦' });
  await query.fill('pkq');
  await page.locator('.qd-detail h3').filter({ hasText: '皮卡丘' }).waitFor();
  await snap('01-quickdex');
  await query.fill('超梦,Rayquaza,849');
  await page.locator('.qd-results').filter({ hasText: '颤弦蝾螈' }).waitFor();
  await snap('01-quickbatch');
  await page.keyboard.press('Escape');
  await page.locator('#quickdex-dialog').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+k');
  await query.fill('#0849');
  await page.locator('.qd-detail h3').filter({ hasText: '颤弦蝾螈' }).waitFor();
  await snap('01-quickform');
  await page.keyboard.press('Escape');
  await page.locator('#quickdex-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.desktop-sidebar > [role=alert]').count(), 0);
  await page.evaluate(() => {
    window.hubTest = {
      capacity: { at: Date.now(), online: 40, max: 40, free: 0 },
      fleets: [
        {
          kind: 'fleet',
          name: '普通轮换',
          active: true,
          phase: '运行中',
          total: 157,
          done: 38,
          resumed: 1,
          waiting: 1,
          failed: 1,
        },
        { kind: 'fleet', name: '独立小号 · 对战', active: true, phase: '运行中', total: 140, done: 12 },
      ],
      issues: [
        {
          kind: 'fleet',
          category: '上线失败',
          cid: 7002,
          label: '互动0003',
          source: '普通轮换',
          reason: '上线超时，已确认下线',
        },
        {
          kind: 'dailyGifts',
          category: '结果待确认',
          cid: 7055,
          label: '互动0056',
          source: '每日互动',
          reason: '尚未取得大号最新互动状态，请先复核',
        },
      ],
    };
  });
  await page.locator('#task-hub-bar .hub-exceptions').click();
  const hub = page.locator('dialog.task-hub-dialog');
  await hub.getByText('尚未取得大号最新互动状态，请先复核').waitFor();
  await snap('01-issues');
  await hub.getByRole('searchbox').fill('7055');
  assert.equal(await hub.locator('.hub-row').count(), 1);
  await hub.getByRole('button', { name: '当前任务' }).click();
  await hub.getByText(/独立小号 · 对战/).waitFor();
  await snap('01-hub');
  await page.evaluate(() => {
    delete window.hubTest;
  });
  await hub.getByRole('button', { name: '刷新' }).click();
  await hub.getByText('当前没有运行中的任务。').waitFor();
  await hub.getByRole('button', { name: '关闭' }).click();
  // Exercise real pointer access, independent dock scrolling and the persistent
  // local artwork preference rather than just dispatching clicks into hidden tabs.
  await page.locator('#dex-partner').click();
  assert.equal(await page.locator('#dex-partner-dialog section button').count(), 20);
  await page.locator('#dex-partner-dialog').getByRole('button', { name: '伊布', exact: true }).click();
  await page.reload();
  await page.waitForSelector('#dex-partner');
  assert.equal(await page.locator('#dex-partner strong').textContent(), '伊布');
  await page.locator('#dex-partner').click();
  await page.locator('#dex-partner-dialog').getByRole('button', { name: '皮卡丘', exact: true }).click();
  const dock = page.locator('.desktop-navigation');
  const scrollLimit = await dock.evaluate((el) => el.scrollHeight - el.clientHeight);
  if (scrollLimit > 0) {
    const savedScroll = await page.locator('#tab-run').evaluate((el) => el.scrollTop);
    await dock.hover();
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(() => document.querySelector('.desktop-navigation').scrollTop > 0);
    assert.equal(await page.locator('#tab-run').evaluate((el) => el.scrollTop), savedScroll);
    await dock.evaluate((el) => (el.scrollTop = 0));
  }
  if (process.env.DARK === '1') await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
  await click('#tabs [data-tab=run]');
  await click('#desktop-group-add');
  await page.waitForTimeout(70);
  await page.locator('#desktop-group-add').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await snap('01-groups');
  assert.equal(await page.locator('#desktop-group-remove').textContent(), '取消新建');
  await click('#desktop-group-remove');
  await click('#btn-diag');
  await snap('01-diag');
  await click('#diag-cancel');
  await click('#btn-notify');
  await snap('01-loginprefs');
  await click('[data-section=notifications]');
  await snap('01-notify');
  await click('#nt-cancel');
  await click('#run-region-relay');
  await snap('01-relay');
  await page.keyboard.press('Escape');
  await click('#run-followup');
  await snap('01-followup');
  await click('.followup-dialog nav button:nth-child(2)');
  await snap('01-saved');
  await page.keyboard.press('Escape');
  for (const t of ['accounts', 'inventory', 'import', 'jobs', 'presets', 'fleet']) {
    await click('#tabs [data-tab=' + t + ']');
    await snap('02-' + t);
    if (t === 'presets') {
      await click('#btn-preset-new');
      await snap('02-editor');
      await click('#btn-preset-cancel');
      for (const sub of ['preset-page-select', 'bundle-text', 'assign-summary']) {
        await click('button[data-target="' + sub + '"]');
        await snap('02-' + sub);
      }
    }
  }
  // Use real pointer clicks. DOM visibility alone did not catch the old
  // absolute-positioned tools being rendered below the bottom of the window.
  const remove = page.locator('#scheme-del');
  assert.ok(await remove.isDisabled());
  await page.evaluate(() => {
    window.testSchemes = [{id:'a',name:'周末极巨对战',revision:2},{id:'b',name:'普通轮换',revision:1}];
    window.testReservations = [
      {id:'reserve-1',name:'周末早场',status:'pending',enabled:true},
      {id:'reserve-2',name:'已在执行',status:'running',enabled:true},
    ];
    window.testDeletions = [];
  });
  await page.locator('#btn-schedule').click();
  await page.locator('#sd-cancel').click();
  await page.selectOption('#scheme-select','a');
  for (const id of ['scheme-save','scheme-del','scheme-import','scheme-export','scheme-default']) {
    const target=page.locator('#'+id);
    assert.ok(await target.evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      return el.contains(document.elementFromPoint(x,y)) && r.top>=0 && r.bottom<=innerHeight;
    }), id+' is clipped or covered');
  }
  await snap('02-scheme');
  await remove.click();
  const modal=page.locator('dialog.scheme-removal[open]');
  await modal.getByText('周末极巨对战',{exact:true}).waitFor();
  assert.equal(await modal.getByText('已在执行').count(),0);
  assert.ok(!(await modal.getByRole('checkbox').isChecked()));
  assert.ok(await modal.getByRole('checkbox').evaluate(el=>el.offsetWidth<=24 && el.parentElement.offsetHeight<=48));
  await snap('02-delete');
  await modal.getByRole('button',{name:'取消'}).click();
  assert.deepEqual(await page.evaluate(()=>window.testDeletions),[]);
  await remove.click();
  await modal.getByRole('button',{name:'确认删除'}).click();
  await page.locator('#scheme-select option[value=a]').waitFor({state:'detached'});
  assert.equal(await page.locator('#scheme-select').inputValue(),'');
  assert.equal(await page.locator('#scheme-status').innerText(),'');
  assert.ok(await remove.isDisabled());
  await page.selectOption('#scheme-select','b');
  await remove.click();
  await modal.getByRole('checkbox').check();
  await modal.getByRole('button',{name:'确认删除'}).click();
  await page.locator('#scheme-select option[value=b]').waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>window.testDeletions.map(r=>[r.id,r.expectedRevision,r.removePending.map(p=>p.id)])),
    [['a',2,[]],['b',1,['reserve-1']]]);
  for (const t of ['formation', 'finish', 'tasks']) {
    await click('[data-plan-step=' + t + ']');
    await snap('03-' + t);
  }
  await click('#btn-schedule');
  await snap('03-schedule');
  await page.locator('#sd-mode').selectOption('time');
  await snap('03-timed');
  await click('.reservation-tabs button:first-child');
  await snap('03-queue');
  await click('#sd-cancel');
  await click('#tabs [data-tab=run]');
  await click('[data-open=daily]');
  await snap('04-daily');
  for (const n of [2, 3, 4]) {
    await click('.daily-mode-tabs button:nth-child(' + n + ')');
    await snap('04-daily' + n);
  }
  await page.keyboard.press('Escape');
  await go(app);
  await click('#tabs [data-tab=run]');
  await page.evaluate(() => {
    const rows = Array.from({ length: 140 }, (_, i) => ({
      mainId: i + 1,
      mainUsername: 'Player' + (i + 1),
      mainName: '互动' + (i === 139 ? 560 : i + 1),
      smallGameName: 'Trainer' + (i + 1),
      message: i % 3 ? 'LPM 返回 FAILED，复核后仍失败' : '大号已确认今日互动',
      giftOutcome: i % 3 ? 'rejected' : 'interacted',
      mainInteracted: i % 3 === 0,
      gameName: 'Fake' + (i + 1),
    }));
    window.sampleGift = {
      token: 'batch',
      senderId: 7456,
      senderLogin: 'Main',
      state: 'done',
      interactionFirst: true,
      scope: 'small-open-from-main',
      rows,
      message: '小号开礼结束',
    };
  });
  await click('[data-open=daily]');
  const by = (text) => page.getByRole('button', { name: text, exact: true });
  await by('小号开大号礼物').click();
  await page.getByLabel('搜索本批开礼账号').waitFor();
  await snap('04-recheck');
  await page.getByLabel('搜索本批开礼账号').fill('互动56');
  assert.equal(await page.locator('.gift-scoped-row').count(), 2);
  await by('精确匹配').click();
  assert.equal(await page.locator('.gift-scoped-row').count(), 1);
  await snap('04-exact');
  await page.keyboard.press('Escape');
  await click('#desktop-overview');
  await snap('05-overview');
  await go(app + '?group=g_00000000000000000000000000000094');
  await page.waitForTimeout(600);
  await click('#tabs [data-tab=fleet]');
  assert.equal(await page.locator('.workbench-subnav').isVisible(), false);
  await snap('06-battle');
  await click('.independent-modes [data-view=preset]');
  await snap('06-preset');
  await page.locator('.independent-library').click();
  await page.locator('#tab-presets').waitFor();
  await page.locator('[data-open=independent]').click();
  await page.locator('#tab-fleet').waitFor();
  await go('/core/rename/index.html');
  await snap('07-rename');
  await click('#rename-results-tab');
  await snap('07-results');
  await page.evaluate(async () => {
    const { openInventoryDb } = await import('/core/lib/inventory_db.js');
    const db = await openInventoryDb(),
      tx = db.transaction(['accounts', 'pokemon'], 'readwrite');
    const now = Date.now();
    for (let i = 0; i < 60; i++) {
      const id = String(7000 + i),
        name = '互动' + String(i + 1).padStart(4, '0');
      tx.objectStore('accounts').put({
        credentialId: id,
        label: name,
        gameAccount: 'login' + (i + 1),
        playerName: 'Trainer ' + (i + 1),
        capturedAt: now,
        itemsUpdatedAt: now - (i === 1 ? 21600000 : 0),
        items: { 1301: i * 3 },
        rareCandy: i * 3,
        rareCandyXl: i,
        itemWarning: i === 1 ? '本轮未读取到道具，显示上次记录' : '',
        pokemonCount: 1,
        maxPokemonStorage: 350,
        itemCount: 300 + i * 3,
        maxItemStorage: 500,
        itemCountReliable: true,
        pokemonIndexed: 1,
        inventorySchema: 4,
        pokemonComplete: true,
      });
      tx.objectStore('pokemon').put({
        key: id + ':1',
        credentialId: id,
        speciesId: 849,
        name: '颤弦蝾螈',
        speciesName: '颤弦蝾螈',
      });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await go('/core/inventory/dashboard.html');
  for (const t of await page
    .locator('button.nav[data-view]')
    .evaluateAll((l) => l.map((e) => e.dataset.view))) {
    const key = t === 'accounts' ? 'inventory' : t;
    const navButton = page.locator(
      '.desktop-navigation [data-open="' + key + '"],.desktop-navigation [data-warehouse="' + key + '"]',
    );
    await navButton.click();
    assert.equal(await page.locator('button.nav.active').getAttribute('data-view'), t);
    assert.equal(await navButton.getAttribute('aria-current'), 'page');
    await snap('08-' + t);
    if (t === 'training') {
      for (const mode of ['candy', 'smart', 'autoEvolve']) {
        await page.locator('[name=trainingWorkMode]').selectOption(mode);
        await snap('08-' + mode);
      }
      await click('[data-training-tab=records]');
      await snap('08-trainingrecords');
    }
    if (t === 'accounts') {
      await page.locator('#warehouse-layout [data-layout=table]').click();
      const first = page.locator('#account-table tbody tr[data-pf-cid]').first();
      await first.waitFor();
      await snap('08-table');
      await first.click({ button: 'right' });
      await page.locator('dialog.aa-menu[open]').waitFor();
      await snap('08-context');
      await page.keyboard.press('Escape');
      await page.locator('#warehouse-layout [data-layout=cards]').click();
      await page.locator('.inspect-account-bag').first().waitFor();
      await click('.inspect-account-bag');
      await snap('08-bag');
      await page.keyboard.press('Escape');
    }
    if (t === 'item-finder') {
      await page.locator('#item-key').fill('Rare Candy');
      await page.locator('#item-min').fill('10');
      await page.getByRole('button', { name: '查找道具', exact: true }).click();
      await snap('08-items');
    }
    if (t === 'purchase') {
      await click('[data-shop=picker] summary');
      await page.locator('[data-shop=picker] select').first().selectOption('all');
      await click('[data-shop=preview]');
      await snap('08-budget');
      await page.keyboard.press('Escape');
    }
    if (t === 'heal') {
      const mode = page.locator('[data-health=picker] select').first();
      if (await mode.count()) {
        await mode.selectOption('all');
        await click('[data-health=treat]');
        await click('[data-health=start]');
        await snap('08-confirm');
        const search = page.locator('.hp-confirm input[type=search]');
        await search.fill('7063');
        assert.match(await page.locator('.hp-confirm ol').innerText(), /login64/);
        await search.fill('');
        await page.keyboard.press('Escape');
      }
    }
  }
  await go('/core/inventory/help.html');
  await snap('08-help');
  await go('/core/inventory/dashboard.html#heal');
  assert.ok(await page.locator('#view-heal').isVisible());
  await go('/activities.html');
  await snap('09-activities');
  await click('#news');
  await snap('09-news');
  await go('/desktop.html');
  for (const t of ['general', 'spaces', 'backup', 'update']) {
    await click('[data-settings-tab=' + t + ']');
    await snap('10-' + t);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
