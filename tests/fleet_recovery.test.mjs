import assert from 'node:assert/strict';
import * as fleet from '../extension/lib/fleet.js';
const realNow = Date.now;
let now = Date.parse('2026-09-07T06:47:00Z'), checks = 0, reads = 0, failRead = false;
Date.now = () => now;
const data = {}, alarms = new Map(), logs = [], notifications = [];
const clone = x => structuredClone(x);
globalThis.chrome = { storage: { local: {
  get: async key => { reads++; if (failRead) { failRead = false; throw new Error('temporary storage failure'); }
    return Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,clone(data[k])])); },
  set: async v => Object.assign(data, clone(v)),
} }, alarms: {
  get: async key => clone(alarms.get(key)), clear: async key => alarms.delete(key),
  create: async (key, info) => alarms.set(key, clone(info)),
} };
const noGameApi = new Proxy({}, { get: () => () => { throw new Error('Watchdog must not call game APIs'); } });
const deps = { api: noGameApi, emit: () => {}, log: async (level, msg) => logs.push({ level, msg }),
  pushSummary: (...args) => notifications.push(args), restoreToken: async () => {},
  startHeartbeat: () => null, stopHeartbeat: () => {}, renewOperation: async () => {},
  classifyFailure: e => ({ temporary: true, message: e.message }),
};
function setup(patch = {}) {
  fleet.resetFleetCacheForTests(); fleet.initFleet(deps); alarms.clear(); logs.length = 0; notifications.length = 0;
  data.pokefleet_fleet = { id: 'original-run', state: 'waiting', phase: 'soak', batchNo: 2,
    cursor: 40, loop: 0, cfg: { poolIds: [1, 2], taskTypes: ['raider'], battleFinish: { mode: 'status' } },
    batch: { ids: [1, 2], activated: [1, 2], taskIds: [70], dispatchedIds: ['1:raider'],
      battleMonitor: { nextCheckAt: now - 12 * 60000 } }, stats: {}, ...patch };
}
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
try {
  setup(); const batch = clone(data.pokefleet_fleet.batch);
  alarms.set(fleet.FLEET_ALARM, { scheduledTime: now - 12 * 60000 });
  await fleet.rehydrateFleet();
  eq(alarms.get(fleet.FLEET_ALARM).when, now + 1000, 'expired wake is repaired');
  eq(alarms.get(fleet.FLEET_WATCHDOG_ALARM).periodInMinutes, 1, 'independent persistent watchdog');
  eq(data.pokefleet_fleet.batch.battleMonitor.nextCheckAt, batch.battleMonitor.nextCheckAt, 'does not fabricate a fresh service check');
  eq(data.pokefleet_fleet.batch.taskIds, batch.taskIds, 'task ownership retained');
  eq(data.pokefleet_fleet.cursor, 40, 'same batch cursor retained');
  eq(logs.length, 1, 'recovery is visible in log'); eq(notifications.length, 1, 'recovery alert queued');
  await Promise.all([fleet.rehydrateFleet(), fleet.rehydrateFleet()]);
  eq(logs.length, 1, 'healthy alarm is neither replaced nor repeatedly reported');

  setup({ maintenanceHalt: true, serviceRetryAt: now + 120000 });
  await fleet.rehydrateFleet(); eq(alarms.get(fleet.FLEET_ALARM).when, now + 120000, 'maintenance backoff respected');
  setup({ phase: 'await_window', preloginUntil: now + 480000 });
  await fleet.rehydrateFleet(); eq(alarms.get(fleet.FLEET_ALARM).when, now + 480000, 'prelogin holds until allowed window');
  setup({ phase: 'gap', nextWakeAt: now + 600000 });
  await fleet.rehydrateFleet(); eq(alarms.get(fleet.FLEET_ALARM).when, now + 600000, 'configured gap retained');
  setup({ state: 'stopped', teardownDone: false, stopRetryAt: now + 60000 });
  await fleet.rehydrateFleet(); eq(alarms.get(fleet.FLEET_ALARM).when, now + 60000, 'unfinished stop cleanup restored');
  for (const state of ['done', 'error', 'stopped']) {
    setup({ state, teardownDone: true }); alarms.set(fleet.FLEET_WATCHDOG_ALARM, { periodInMinutes: 1 });
    await fleet.rehydrateFleet(); eq(alarms.size, 0, `${state} does not start new tasks`);
  }
  setup(); failRead = true;
  await assert.rejects(fleet.rehydrateFleet(), /storage failure/); checks++;
  await fleet.rehydrateFleet(); eq(alarms.has(fleet.FLEET_ALARM), true, 'rejected cache load can recover');

  setup({ maintenanceHalt: true, serviceRetryAt: now + 120000 });
  let unblock; fleet.initFleet({ ...deps, restoreToken: () => new Promise(resolve => { unblock = resolve; }) });
  const operation = fleet.advanceFleet();
  for (let i = 0; i < 10 && !unblock; i++) await Promise.resolve();
  assert.ok(unblock); checks++;
  alarms.delete(fleet.FLEET_ALARM);
  await fleet.rehydrateFleet(); eq(alarms.has(fleet.FLEET_ALARM), true, 'in-flight phase retains a future safety wake');
  eq(fleet.advanceFleet(), operation, 'rearmed wake keeps the same in-flight phase promise');
  now += 301000; (await fleet.getRawFleet()).serviceRetryAt = now + 120000;
  await fleet.rehydrateFleet(); eq(logs.some(l => /长时间未返回/.test(l.msg)), true, 'stalled operation is not silent');
  await fleet.rehydrateFleet(); eq(logs.filter(l => /长时间未返回/.test(l.msg)).length, 1, 'busy warning deduplicated');
  unblock(); await operation;
  console.log(`Fleet wake recovery: ${checks} assertions passed`);
} finally { Date.now = realNow; }
