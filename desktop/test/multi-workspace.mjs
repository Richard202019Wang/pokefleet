import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url), { _electron: electron } = require('playwright-core');
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url))), data = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-multi-'));
let app,x;const display=150+Math.floor(Math.random()*300);
const launch = () => electron.launch({ executablePath: require('electron'), args: [...(process.platform === 'linux' ? ['--no-sandbox', '--no-zygote', '--disable-gpu'] : []), root],
  env: { ...process.env, DISPLAY:process.env.POKEFLEET_XVFB?'127.0.0.1:'+display:process.env.DISPLAY, POKEFLEET_TEST_MODE: '1', POKEFLEET_FAKE_API: '1', POKEFLEET_FAKE_UPDATES: '1', POKEFLEET_MULTI_QA: '1', POKEFLEET_TEST_DATA: data }, timeout: 30000 });
const cmd = async (page, cmd, args = {}) => { const r = await page.evaluate(msg => chrome.runtime.sendMessage(msg), { cmd, ...args }); assert.equal(r.ok, true, r.error); return r.data; };
const engineCmd = async (profile, cmd) => {
  const r = await app.evaluate((_, { profile, cmd }) => global.__pfTest.sendEngine({ cmd }, undefined, profile), { profile, cmd });
  assert.equal(r.ok, true, `${profile}/${cmd}: ${r.error}`); return r.data;
};
const until = async (fn, message, timeout = 45000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 300)); } throw new Error(message); };
const config = ids => ({ poolIds: ids, autoBatchSize: true, batchSize: 2, loops: 1, tether: true, onboardEnabled: false, specialResearchEnabled: false, coordEnabled: false,
  taskTypes: ['raider'], taskGapMs: 0, soakMs: 600000, earlyExit: false, battleFinish: { mode: 'timer' } });
async function quit() {
  const process = app.process(); const exited = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('app did not exit')), 20000); process.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('exit ' + code)); }); });
  await Promise.all([app.evaluate(() => global.__pfTest.quit()).catch(() => {}), exited]); await app.close(); app = null;
}
try {
  if(process.env.POKEFLEET_XVFB){x=spawn(process.env.POKEFLEET_XVFB,[':'+display,'-screen','0','1600x1000x24','-listen','tcp','-nolisten','unix','-nolisten','local','-ac'],{env:{...process.env,LD_LIBRARY_PATH:'/tmp/pokefleet-xvfb/usr/lib/x86_64-linux-gnu'},stdio:'ignore'});await new Promise(r=>setTimeout(r,1000));}
  app = await launch(); await app.firstWindow();
  const ui = (await app.windows()).find(w => w.url().includes('popup.html'));
  ui.setDefaultTimeout(20000);
  const errors = []; ui.on('pageerror', e => errors.push(e.message));
  await until(async () => (await ui.evaluate(() => pfDesktop.call('desktop.status'))).ready, 'primary engine');
  await cmd(ui, 'login', { username: 'desktop-qa', password: 'fake', remember: true }); await ui.reload();
  await ui.waitForFunction(() => document.querySelector('#view-main')?.hidden === false);
  const windowId = await app.evaluate(() => global.__pfTest.getConsole().id);
  // Configure both groups through the actual form; no extra native windows.
  await ui.locator('.desktop-navigation [data-open="console"]').click(); await ui.locator('#run-group-management').evaluate(e => e.open = true); await ui.locator('#desktop-group-editor').evaluate(e => e.open = true);
  await until(async () => (await ui.locator('#desktop-group-name').inputValue()) !== '', 'group editor ready');
  await ui.locator('#desktop-group-name').fill('第一车'); await ui.locator('#desktop-group-slots').fill('10'); await ui.locator('#desktop-group-save').click();
  await ui.waitForFunction(() => document.querySelector('#desktop-group-message').textContent.includes('已保存'));
  await cmd(ui, 'saveFleetGroup', { name: '第二车', slots: 10 });
  const group2 = (await cmd(ui, 'listFleetGroups')).groups.find(g => g.id !== 'default').id;
  await cmd(ui, 'startFleet', { cfg: config([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) });
  await ui.evaluate(id => pfDesktop.call('groups.select', { id }), group2).catch(e => { if (!/destroyed|closed/.test(e.message)) throw e; });
  await ui.waitForURL('**/popup.html?group=*'); await ui.waitForFunction(() => typeof pfDesktopBeforeNavigate === 'function');
  await ui.evaluate(() => chrome.storage.local.set({ pokefleet_fleet_form: { customGroup: 2 }, qaSpace: 'first' }));
  await cmd(ui, 'startFleet', { cfg: config([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) });
  await until(async () => (await cmd(ui, 'getAllFleets')).every(row => row.fleet?.phase === 'soak'), 'both groups reach soak', 90000);
  const all = await cmd(ui, 'getAllFleets'); assert.equal(all.length, 2); assert.equal(all[0].fleet.batch.size, 10); assert.equal(all[1].fleet.batch.size, 10);
  await ui.locator('.desktop-navigation [data-open="console"]').click(); await ui.screenshot({ path: path.join(root, 'qa/multiple-groups.png') });
  await cmd(ui, 'stopFleetGroup', { id: 'default' });
  await until(async () => (await cmd(ui, 'getAllFleets'))[0].fleet.stopCleanup?.done, 'first group clean');
  assert.equal((await cmd(ui, 'getState')).sessions.length, 10);
  assert.equal((await cmd(ui, 'getFleet')).id, all[1].fleet.id);
  // Create and select a second LPM in the same native BrowserWindow.
  const space = await ui.evaluate(() => pfDesktop.call('profiles.create', { name: '第二个 LPM' }));
  await ui.evaluate(id => pfDesktop.call('profiles.select', { id }), space.id).catch(e => { if (!/destroyed|closed/.test(e.message)) throw e; });
  await ui.waitForURL('app://' + space.host + '/core/popup/popup.html');
  await until(async () => (await ui.evaluate(() => pfDesktop.call('desktop.status'))).ready, 'second engine');
  assert.equal(await app.evaluate(() => global.__pfTest.getConsole().id), windowId);
  assert.equal((await cmd(ui, 'getState')).loggedIn, false);
  const duplicate = await ui.evaluate(() => chrome.runtime.sendMessage({ cmd: 'login', username: 'desktop-qa', password: 'fake', remember: true }));
  assert.equal(duplicate.ok, false); assert.match(duplicate.error, /已在/);
  await cmd(ui, 'login', { username: 'second-qa', password: 'fake', remember: true }); await ui.reload();
  await ui.waitForFunction(() => document.querySelector('#view-main')?.hidden === false);
  assert.equal((await ui.evaluate(() => chrome.storage.local.get('qaSpace'))).qaSpace, undefined);
  await ui.evaluate(() => chrome.storage.local.set({ qaSpace: 'second' }));
  await cmd(ui, 'startFleet', { cfg: { ...config([1]), autoBatchSize: false, batchSize: 1 } });
  await until(async () => (await cmd(ui, 'getFleet'))?.phase === 'soak', 'second LPM fleet reaches soak');
  assert.equal((await cmd(ui, 'getState')).sessions.length, 1);
  const primary = await app.evaluate(async () => global.__pfTest.sendEngine({ cmd: 'getAllFleets' }, undefined, 'primary'));
  assert.equal(primary.data[1].fleet.id, all[1].fleet.id);
  // Same credential ID, different actual inventory databases.
  await ui.evaluate(async () => {
    const db = await import('../lib/inventory_db.js');
    await db.replaceAccountSnapshot({ account: { credentialId: '1', label: 'Second LPM', capturedAt: Date.now(), schemaVersion: 3 }, pokemon: [], inventory: [] });
  });
  // One engine crashes while the other LPM keeps its original task IDs.
  const original = await cmd(ui, 'getFleet');
  const oldEngineId = await app.evaluate(() => global.__pfTest.getEngine('primary').id);
  await app.evaluate(() => global.__pfTest.crash('primary'));
  await until(async () => {
    if (await app.evaluate((_, oldId) => global.__pfTest.getEngine('primary').id === oldId, oldEngineId)) return false;
    try { return (await app.evaluate(() => global.__pfTest.sendEngine({ cmd: 'getFleet', groupId: 'default' }, undefined, 'primary'))).ok; }
    catch (error) { if (error.message.includes('此 LPM 引擎已重启')) return false; throw error; }
  }, 'primary restart', 30000);
  assert.equal((await cmd(ui, 'getFleet')).id, original.id);
  await ui.evaluate(() => pfDesktop.call('profiles.select', { id: 'primary' })).catch(e => { if (!/destroyed|closed/.test(e.message)) throw e; });
  await ui.waitForURL('app://pokefleet/core/popup/popup.html?group=*');
  assert.equal(await ui.evaluate(async () => (await chrome.storage.local.get('qaSpace')).qaSpace), 'first');
  assert.equal(await ui.evaluate(async () => (await (await import('../lib/inventory_db.js')).getAccountSnapshot('1'))), null);
  await ui.locator('[data-open="settings"]').click(); await ui.waitForURL('**/desktop.html?group=*');await ui.locator('[data-settings-tab="spaces"]').click();
  await ui.waitForSelector('#desktop-space-list'); await ui.screenshot({ path: path.join(root, 'qa/multiple-lpm-spaces.png') });
  await ui.evaluate(() => pfDesktop.call('update.check')); await ui.evaluate(() => pfDesktop.call('update.download'));
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  const refused = await ui.evaluate(() => pfDesktop.call('update.install')); console.log('Multi-LPM install gate:', refused); assert.equal(refused.phase, 'downloaded'); assert.ok(/轮换/.test(refused.message), refused.message);
  for (const profile of ['primary', space.id]) {
    await engineCmd(profile, 'stopInventoryCapture'); await engineCmd(profile, 'stopAllFleets');
    await until(async () => (await engineCmd(profile, 'getAllFleets')).every(row => row.fleet?.state === 'done' || row.fleet?.stopCleanup?.done), 'all groups cleaned');
  }
  assert.deepEqual(errors, []);
  await quit(); app = await launch(); await app.firstWindow();
  let reopened;
  await until(async () => !!(reopened = (await app.windows()).find(w => w.url().includes('desktop.html'))), 'saved settings window after restart');
  await until(async () => (await reopened.evaluate(() => pfDesktop.call('desktop.status'))).ready, 'restart');
  const spaces = await reopened.evaluate(() => pfDesktop.call('desktop.status')); assert.equal(spaces.spaces.length, 2);
  assert.equal((await cmd(reopened, 'listFleetGroups')).groups.length, 2);
  await quit(); console.log('Multi-workspace native QA: independent leaders, cleanup, LPM login isolation, one-window navigation, IndexedDB isolation, engine crash, update guard and restart PASS');
} finally { if (app) app.process().kill('SIGKILL'); x?.kill(); }

