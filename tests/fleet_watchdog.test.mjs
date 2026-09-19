import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fleet from '../extension/lib/fleet.js';
import * as keep from '../extension/lib/keep.js';

const realNow = Date.now;
let now = Date.parse('2026-09-07T06:34:27.783Z');
const data = {}, alarms = new Map(), logs = [];
const local = {
  get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(data[k])])),
  set: async value => Object.assign(data, structuredClone(value)),
};
globalThis.chrome = { storage: { local }, alarms: {
  create: async (name, v) => alarms.set(name, { ...v, scheduledTime: v.when ?? now + v.periodInMinutes * 60000 }),
  get: async name => alarms.get(name), clear: async name => alarms.delete(name),
}, runtime: { sendMessage: async () => {} } };
const ids = Array.from({ length: 20 }, (_, i) => 721 + i);
const tasks = ids.map((cid, i) => ({ id: 1000 + i, credential_id: cid, type: 'raider', status: 'running',
  started_at: new Date(now - 60000).toISOString(), progress: { message: i < 6 ? 'No raid pass available — paused' : 'Battle in progress...' } }));
function checkpoint() {
  return { id: 'regression-original-batch', state: 'waiting', phase: 'soak', cursor: 40, batchNo: 2, loop: 0,
    cfg: { poolIds: ids, loops: 1, anchorIds: [], battleFinish: { mode: 'status', timeoutEnabled: false,
      pollMs: 5000, thresholdEnabled: true, thresholdValue: 18, waitForBattle: true } },
    batch: { ids, activated: ids, taskIds: tasks.map(t => t.id), leaderId: ids[0], taskOwners: {}, battleMonitor: {
      type: 'raider', startedAt: now - 60000, baselineIds: [], targets: ids.map(cid => ({ cid })),
      bindings: Object.fromEntries(tasks.map(t => [t.credential_id, String(t.id)])), nextCheckAt: now + 5000,
      summary: { checkCount: 173, lastSuccessAt: now, rows: [] },
    } }, stats: { batches: 1, accountsRun: 40, tasksStarted: 4 },
    soakUntil: null, soakClock: null, nextWakeAt: now + 5000,
  };
}
async function setup(listTasks, value = checkpoint()) {
  Date.now = () => now;
  alarms.clear(); logs.length = 0;
  for (const key of Object.keys(data)) delete data[key];
  data.pokefleet_fleet = structuredClone(value);
  fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  fleet.initFleet({ api: { listTasks, sessionStatus: async()=>({max_sessions:20,sessions:ids.map(credential_id=>({credential_id}))}) }, log: async (_, text) => logs.push(text), emit: () => {},
    restoreToken: async () => {}, renewOperation: async () => {}, startHeartbeat: () => null, stopHeartbeat: () => {},
    classifyFailure: e => ({ kind: e.status === 401 ? 'auth' : 'network', message: e.message, temporary: true }),
  });
}
test('consumed alarm during an in-flight phase is rearmed without starting a second phase', async () => {
  let unblock, entered, calls = 0;
  const started = new Promise(r => { entered = r; });
  await setup(async () => { calls++; entered(); return new Promise(r => { unblock = r; }); });
  try {
    const pending = fleet.advanceFleet(); await started;
    alarms.delete(fleet.FLEET_ALARM); now += 301001;
    assert.equal(fleet.advanceFleet(), pending);
    await new Promise(setImmediate);
    assert.ok(alarms.has(fleet.FLEET_ALARM), 'a consumed safety alarm must be replaced while the phase remains in flight');
    await fleet.rehydrateFleet();
    assert.ok(alarms.get(fleet.FLEET_ALARM).scheduledTime > now);
    assert.equal(alarms.get(fleet.FLEET_WATCHDOG_ALARM).periodInMinutes, 1);
    assert.equal(calls, 1);
    assert.ok(logs.some(t => t.includes('长时间未返回')));
    assert.ok(logs.some(t => t.includes('唤醒丢失')));
    unblock(structuredClone(tasks)); await pending;
    const current = await fleet.getRawFleet();
    assert.equal(current.batch.battleMonitor.summary.checkCount, 174);
    assert.equal(current.batch.battleMonitor.summary.done, 6);
    assert.equal(current.phase, 'soak'); assert.equal(current.cursor, 40);
    assert.deepEqual(current.batch.ids, ids);
    assert.equal(current.batch.leaderId, 721);
  } finally { Date.now = realNow; }
});
test('worker restart repairs lost alarms and preserves the saved next poll', async () => {
  let reads = 0; const value = checkpoint();
  await setup(async () => { reads++; return tasks; }, value);
  try {
    await fleet.rehydrateFleet();
    assert.equal(alarms.get(fleet.FLEET_ALARM).scheduledTime, value.nextWakeAt);
    assert.equal(reads, 0);
    const existing = alarms.get(fleet.FLEET_ALARM);
    await fleet.rehydrateFleet(); assert.equal(alarms.get(fleet.FLEET_ALARM), existing);
    alarms.clear(); fleet.resetFleetCacheForTests(); await fleet.rehydrateFleet();
    assert.ok(alarms.has(fleet.FLEET_WATCHDOG_ALARM));
    assert.equal(alarms.get(fleet.FLEET_ALARM).scheduledTime, value.nextWakeAt);
  } finally { Date.now = realNow; }
});
test('maintenance backoff and terminal/auth stops cannot be bypassed by watchdog', async () => {
  for (const patch of [ { maintenanceHalt: true, serviceRetryAt: now + 300000 },
    { state: 'error', authHalt: true }, { state: 'done' }, { state: 'stopped', teardownDone: true } ]) {
    await setup(async () => { throw new Error('must not run'); }, { ...checkpoint(), ...patch });
    try {
      await fleet.rehydrateFleet();
      if (patch.maintenanceHalt) assert.equal(alarms.get(fleet.FLEET_ALARM).scheduledTime, patch.serviceRetryAt);
      else { assert.equal(alarms.has(fleet.FLEET_ALARM), false); assert.equal(alarms.has(fleet.FLEET_WATCHDOG_ALARM), false); }
    } finally { Date.now = realNow; }
  }
});
test('503 becomes visible unknown status; recovery keeps the original batch and counters', async () => {
  let failing = true;
  await setup(async () => { if (failing) throw Object.assign(new Error('HTTP 503'), { status: 503 }); return tasks; });
  try {
    const successAt = (await fleet.getRawFleet()).batch.battleMonitor.summary.lastSuccessAt;
    await fleet.advanceFleet(); let current = await fleet.getRawFleet();
    assert.equal(current.batch.battleMonitor.summary.unknown, 20);
    assert.equal(current.batch.battleMonitor.summary.lastSuccessAt, successAt);
    assert.equal(current.batch.battleMonitor.candidateSince, null);
    assert.match(current.message, /HTTP 503.*自动重查/);
    assert.ok(logs.some(t => t.includes('读取失败')));
    now += 301000; await fleet.advanceFleet();
    assert.ok(logs.filter(t => t.includes('读取失败')).length >= 2);
    failing = false; now += 60000; await fleet.advanceFleet(); current = await fleet.getRawFleet();
    assert.equal(current.batch.battleMonitor.summary.done, 6); assert.equal(current.cursor, 40);
    assert.ok(logs.some(t => t.includes('读取已恢复')));
    assert.equal(current.batch.battleMonitor.failures, 0);
  } finally { Date.now = realNow; }
});
