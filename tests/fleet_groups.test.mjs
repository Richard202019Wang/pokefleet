import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fleet from '../extension/lib/fleet.js';
import {savePreset} from '../extension/lib/presets.js';
import * as keep from '../extension/lib/keep.js';
import * as lock from '../extension/lib/operation_lock.js';
import { FleetGroups, GROUP_OWNER } from '../extension/lib/fleet_groups.js';

import {independentGroup as solo, sparringConfig as duel} from '../extension/lib/sparring.js';
import {checkpointInfo} from '../extension/lib/fleet_checkpoint.js';

const data = {}, alarms = new Map(), logs = [], emitted = [];
const local = {
  get: async keys => Object.fromEntries((keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys]).filter(k => Object.hasOwn(data, k)).map(k => [k, structuredClone(data[k])])),
  set: async values => Object.assign(data, structuredClone(values)),
  remove: async keys => { for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]; },
};
globalThis.chrome = { storage: { local }, runtime: { sendMessage: async () => {} }, alarms: {
  create: async (name, opts) => alarms.set(name, { name, ...opts, scheduledTime: opts.when ?? Date.now() + 60000 }),
  get: async name => alarms.get(name), clear: async name => alarms.delete(name),
} };
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, Math.min(ms, 2), ...args);
class Api {
  max = 4; sessions = new Map(); tasks = []; calls = []; next = 1;
  async listCredentials() { return Array.from({ length: 10 }, (_, i) => ({ id: i + 1, label: `account ${i + 1}`, auth_username: `game${i + 1}` })); }
  async sessionStatus() { return { max_sessions: this.max, sessions: [...this.sessions.values()] }; }
  async activate(id) { assert.ok(this.sessions.has(id) || this.sessions.size < this.max); this.calls.push(['activate', id]); this.sessions.set(id, { credential_id: id, status: 'online' }); }
  async deactivate(id) { assert.ok(id != null); this.calls.push(['deactivate', id]); this.sessions.delete(id); }
  async tether(leader, follower) { this.sessions.get(follower).tethered_to = leader; this.calls.push(['tether', follower, leader]); }
  async untether(id) { this.calls.push(['untether', id]); if (this.sessions.has(id)) this.sessions.get(id).tethered_to = null; }
  async listTasks() { return this.tasks.map(t => ({ ...t })); }
  async stopTask(id) { this.calls.push(['stop', id]); this.tasks.find(t => t.id === id).status = 'stopped'; }
  async createTask(cid, type) { assert.ok(this.sessions.has(cid)); const t = { id: this.next++, credential_id: cid, type, status: 'running', started_at: new Date().toISOString() }; this.tasks.push(t); return t; }
  async createTaskEnsured(...args) { return this.createTask(...args); }
  async listConfigs() { return [{ task_type: 'raider' }]; }
  async getPlayer(cid) { return { name: 'trainer' + cid, team: 1 }; }
  async listStampRallies() { return []; }
}
const cfg = ids => ({ poolIds: ids, batchSize: 2, autoBatchSize: true, loops: 1, tether: true, onboardEnabled: false,
  specialResearchEnabled: false, coordEnabled: false, taskTypes: ['raider'], taskGapMs: 0, soakMs: 600000, earlyExit: false, battleFinish: { mode: 'timer' } });
const depsFor = api => ({ api, keep, lock, log: async (level, message) => logs.push(message), emit: payload => emitted.push(payload),
  restoreToken: async () => {}, startHeartbeat: () => null, stopHeartbeat: () => {}, classifyFailure: error => ({ kind: 'unknown', message: error.message }) });

await test('fixed groups run independent leaders, preserve other sessions, reject overlap, and recover separate checkpoints', async () => {
  const api = new Api(); const deps = depsFor(api); let groups = new FleetGroups(deps); await groups.ready;
  await groups.save({ id: 'default', name: '第一车', slots: 2 });
  const second = (await groups.save({ name: '第二车', slots: 2 })).id;
  await assert.rejects(groups.save({ name: '超额', slots: 1 }), /Apex/);
  const starts = await Promise.all([groups.start('default', cfg([1, 2, 5, 6])), groups.start(second, cfg([3, 4, 7, 8]))]);
  assert.equal(starts.length, 2);
  await Promise.all([groups.instance('default').advanceFleet(), groups.instance(second).advanceFleet()]);
  const rows = await groups.raw();
  assert.deepEqual(rows.map(row => row.fleet.phase), ['soak', 'soak'], JSON.stringify(logs));
  assert.equal(api.sessions.size, 4); assert.equal(new Set(rows.map(row => row.fleet.batch.leaderId)).size, 2);
  for (const row of rows) assert.equal(row.fleet.batch.ids.length, 2, 'an idle group never lends reserved slots');
  assert.equal(api.sessions.get(2).tethered_to, 1); assert.equal(api.sessions.get(4).tethered_to, 3);
  assert.equal((await lock.currentOperation()).owner, GROUP_OWNER);
  await assert.rejects(lock.acquireOperation({ owner: 'manual', kind: 'job', label: 'manual' }), /多车头/);
  await assert.rejects(groups.save({ id: second, name: 'changed', slots: 1 }), /收队/);
  const otherTasks = api.tasks.filter(t => [3, 4].includes(t.credential_id)).map(t => t.id);
  api.calls.length = 0;
  // Even an externally mistethered other-group account must never be untethered by this group.
  api.sessions.get(4).tethered_to = 1;
  await groups.stop('default', { waitForCleanup: true });
  assert.ok(api.sessions.has(3) && api.sessions.has(4));
  assert.ok(!api.calls.some(([op, id]) => ['deactivate', 'untether'].includes(op) && [3, 4].includes(id)));
  assert.ok(!api.calls.some(([op, id]) => op === 'stop' && otherTasks.includes(id)));
  assert.equal((await lock.currentOperation()).owner, GROUP_OWNER, 'other group retains session lock');
  await assert.rejects(groups.start('default', cfg([3, 9])), /重叠/);
  assert.equal((await groups.instance('default').getRawFleet()).state, 'stopped');
  await groups.start('default', cfg([1, 2, 5, 6]));
  await groups.instance('default').advanceFleet();
  assert.equal(api.sessions.size, 4); assert.ok(otherTasks.every(id => api.tasks.find(t => t.id === id).status === 'running'));
  const checkpoint = structuredClone(data['pokefleet_fleet_group_' + second]);
  alarms.clear(); fleet.resetFleetCacheForTests(); groups = new FleetGroups(deps); await groups.recover();
  assert.equal((await groups.instance(second).getRawFleet()).id, checkpoint.id);
  assert.equal((await groups.instance(second).getRawFleet()).cursor, checkpoint.cursor);
  assert.ok(alarms.has('pokefleet_fleet_group_' + second)); assert.ok(alarms.has(fleet.FLEET_ALARM));
  api.max = 3; await assert.rejects(groups.checkCapacity(), /Apex/); api.max = 4;
  await Promise.all([groups.stop('default', { waitForCleanup: true }), groups.stop(second, { waitForCleanup: true })]);
  assert.equal(api.sessions.size, 0); assert.equal(await lock.currentOperation(), null);
  await groups.remove(second); await groups.remove('default'); assert.equal((await groups.list()).enabled, false);
  assert.ok(emitted.some(e => e.groupId === second)); assert.ok(logs.some(text => text.includes('第二车')));
});

await test('simultaneous conflicting admission never starts both workers; all symbiosis pages are claimed', async () => {
  for (const key of Object.keys(data)) delete data[key]; alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const groups = new FleetGroups(depsFor(new Api())); await groups.ready;
  await groups.save({ id: 'default', slots: 2, name: 'A' }); const b = (await groups.save({ slots: 2, name: 'B' })).id;
  const first = { symbiosis: { enabled: true, loops: 1, pages: [{ name: '一', cfg: cfg([1, 2]) }, { name: '二', cfg: cfg([3, 4]) }] } };
  const result = await Promise.allSettled([groups.start('default', first), groups.start(b, cfg([3, 4]))]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(result.find(r => r.status === 'rejected').reason.message, /重叠/);
  await Promise.all((await groups.raw()).map(row => groups.stop(row.id, { waitForCleanup: true })));
});
globalThis.setTimeout = realTimeout;

await test('stop while start is fetching credentials cancels admission before any activation', async () => {
  for (const key of Object.keys(data)) delete data[key]; alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(), groups = new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({ id: 'default', slots: 2, name: 'A' });
  let resolve, entered; const reached = new Promise(r => entered = r), original = api.listCredentials;
  api.listCredentials = () => { entered(); return new Promise(r => resolve = r); };
  const start = groups.start('default', cfg([1, 2])); await reached;
  await groups.stopAll(); resolve(await original.call(api));
  await assert.rejects(start, /停止请求/);
  assert.equal(api.sessions.size, 0); assert.equal(await groups.instance().getRawFleet(), null);
  assert.equal(await lock.currentOperation(), null);
});

await test('parallel connection gates account for unowned online sessions without evicting or overbooking them', async () => {
  for (const key of Object.keys(data)) delete data[key]; alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(); api.max = 5;
  await api.activate(9); await api.activate(10);
  const groups = new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({ id: 'default', name: 'A', slots: 2 }); const b = (await groups.save({ name: 'B', slots: 2 })).id;
  await Promise.all([groups.start('default', cfg([1, 2])), groups.start(b, cfg([3, 4]))]);
  const timer = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, Math.min(ms, 2), ...args);
  try {
    await Promise.all([groups.instance().advanceFleet(), groups.instance(b).advanceFleet()]);
    assert.ok((await groups.raw()).every(row => row.fleet.phase === 'soak'), JSON.stringify((await groups.raw()).map(row=>({state:row.fleet.state,phase:row.fleet.phase,message:row.fleet.message}))));
    assert.equal(api.sessions.size, 5); assert.ok(api.sessions.has(9) && api.sessions.has(10));
    await Promise.all([groups.stop('default', { waitForCleanup: true }), groups.stop(b, { waitForCleanup: true })]);
    assert.deepEqual([...api.sessions.keys()], [9, 10]);
  } finally { globalThis.setTimeout = timer; }
});

await test('a stopped group cannot activate later when its queued connection gate opens', async () => {
  for (const key of Object.keys(data)) delete data[key]; alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(), groups = new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({ id: 'default', name: 'A', slots: 2 }); const b = (await groups.save({ name: 'B', slots: 2 })).id;
  await Promise.all([groups.start('default', cfg([1, 2])), groups.start(b, cfg([3, 4]))]);
  const status = api.sessionStatus.bind(api); let blocked = false, release, entered;
  const gate = new Promise(r => entered = r);
  api.sessionStatus = async () => { if (!blocked) { blocked = true; entered(); await new Promise(r => release = r); } return status(); };
  const timer = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, Math.min(ms, 2), ...args);
  try {
    const aAdvance = groups.instance().advanceFleet(); await gate;
    const bAdvance = groups.instance(b).advanceFleet();
    await new Promise(setImmediate);
    const accepted = await groups.stop(b, { waitForCleanup: false });
    assert.equal(accepted.pending, true); // Stop intent persists while A owns the session gate.
    assert.equal((await groups.instance(b).getRawFleet()).state, 'stopped');
    release(); await Promise.all([aAdvance, bAdvance]);
    await groups.stop(b, { waitForCleanup: true });
    assert.ok(!api.calls.some(([op, cid]) => op === 'activate' && [3, 4].includes(cid)));
    assert.equal((await groups.instance(b).getRawFleet()).teardownDone, true);
    await groups.stop('default', { waitForCleanup: true });
  } finally { globalThis.setTimeout = timer; }
});

await test('capacity cleanup excludes disjoint parallel groups, including pending starts', async () => {
  for (const key of Object.keys(data)) delete data[key]; alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(), groups = new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({ id: 'default', name: 'Cleanup', slots: 2 });
  const b = (await groups.save({ name: 'Other', slots: 2 })).id;
  const cleanup = { ...cfg([1, 2]), batchSize: 1, autoBatchSize: false, tether: false,
    taskTypes: ['box_cleanup'], configSource: 'bundle', bundleConfigs: { box_cleanup: { keepShiny: true } },
    capacityCleanup: { filters: { kind: 'pokemon', threshold: 95 } } };
  const result = await Promise.allSettled([groups.start('default', cleanup), groups.start(b, cfg([3, 4]))]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(result.find(r => r.status === 'rejected').reason.message, /容量整理为独立任务/);
  await Promise.all((await groups.raw()).map(row => groups.stop(row.id, { waitForCleanup: true })));
  await groups.start(b, cfg([3, 4]));
  await assert.rejects(groups.start('default', cleanup), /容量整理为独立任务/);
  await groups.stop(b, { waitForCleanup: true });
  await groups.start('default', cleanup);
  await assert.rejects(groups.start(b, cfg([3, 4])), /容量整理为独立任务/);
  await groups.stop('default', { waitForCleanup: true });
  assert.equal(api.calls.filter(([op]) => op === 'activate').length, 0);
});

await test('interaction opens both missing anchors and respects the outer idle-session switch', async () => {
  for (const releaseUnusedOnline of [false, true]) {
    for (const key of Object.keys(data)) delete data[key];
    alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
    const api = new Api(); api.max = 8;
    const groups = new FleetGroups(depsFor(api)); await groups.ready;
    await keep.setKeep({ids: [7, 9], autoOnline: false});
    await api.activate(9); await api.activate(10); await api.activate(1);
    api.calls.length = 0;
    await groups.start('default', {...cfg([1]), anchorIds: [7, 8], releaseUnusedOnline, tether: false});
    await groups.instance().advanceFleet();
    assert.equal((await groups.instance().getRawFleet()).phase, 'soak', logs.slice(-6).join('\n'));
    assert.deepEqual(api.calls.filter(([op]) => op === 'activate').map(call => call[1]).sort(), [7, 8]);
    assert.deepEqual(api.calls.filter(([op]) => op === 'deactivate').map(call => call[1]), releaseUnusedOnline ? [10] : []);
    assert.deepEqual(api.tasks.map(task => task.credential_id), [1, 8, 7]);
    await groups.stop('default', {waitForCleanup: true});
  }
});

await test('a delayed interaction login is checked across ticks without duplicate requests', async () => {
  for (const key of Object.keys(data)) delete data[key];
  alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(), groups = new FleetGroups(depsFor(api)); await groups.ready;
  const activate = api.activate.bind(api);
  api.activate = async id => {
    if (id !== 7) return activate(id);
    api.calls.push(['pending', id]);
    api.sessions.set(id, {credential_id: String(id), status: 'connecting'});
  };
  await groups.start('default', {...cfg([1]), anchorIds: [7], tether: false});
  await groups.instance().advanceFleet();
  fleet.resetFleetCacheForTests();
  await groups.instance().advanceFleet();
  assert.equal(api.tasks.length, 0);
  assert.equal(api.calls.filter(([op]) => op === 'pending').length, 1);
  api.sessions.get(7).status = 'online';
  await groups.instance().advanceFleet();
  assert.deepEqual(api.tasks.map(task => task.credential_id), [1, 7]);
  await groups.stop('default', {waitForCleanup: true});
});

await test('opt-in cleanup leaves another group and the current batch online, including at full capacity', async () => {
  for (const key of Object.keys(data)) delete data[key];
  alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api = new Api(), groups = new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({id: 'default', name: 'A', slots: 3});
  const b = (await groups.save({name: 'B', slots: 1})).id;
  for (const id of [1, 2, 3, 9]) await api.activate(id);
  await groups.start(b, {...cfg([3]), tether: false});
  await groups.start('default', {...cfg([1, 2]), anchorIds: [7], releaseUnusedOnline: true, tether: false});
  await groups.instance().advanceFleet();
  assert.deepEqual(api.calls.filter(([op]) => op === 'deactivate'), [['deactivate', 9]]);
  assert.deepEqual([...api.sessions.keys()].sort(), [1, 2, 3, 7]);
  await groups.stop('default', {waitForCleanup: true});
  await groups.stop(b, {waitForCleanup: true});
});

await test('a running fleet switches its task payload at new batches and can return to an earlier revision', async () => {
  for(const key of Object.keys(data))delete data[key];
  alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const api=new Api(), groups=new FleetGroups(depsFor(api));
  const payloads=[];
  api.createTaskEnsured=async(cid,type,config)=>{
    payloads.push(config.route);return api.createTask(cid,type);
  };
  const timer=globalThis.setTimeout;
  globalThis.setTimeout=(fn,ms,...args)=>realTimeout(fn,Math.min(ms,2),...args);
  try{
    await groups.ready;
    const {preset:original}=await savePreset({name:'版本测试',taskType:'raider',config:{route:'A'}});
    await groups.start('default',{...cfg([1,2,3,4]),batchSize:1,autoBatchSize:false,tether:false,batchGapMs:0,
      configSource:'preset',presetIds:{raider:original.id}});
    let engine=groups.instance();
    const id=(await engine.getRawFleet()).id;
    const edit=async(action,extra={})=>{
      const v=await engine.runPresetControl({id});
      return engine.runPresetControl({id,edit:{revision:v.revision,batchNo:v.batchNo,page:v.page,key:v.slots[0].key,action,...extra}});
    };
    async function nextBatch(){
      const old=(await engine.getRawFleet()).batchNo;
      const f=await engine.getRawFleet();
      if(f.phase==='soak'){
        f.soakClock={remainingMs:0,updatedAt:Date.now(),paused:false}; f.soakUntil=Date.now();
      }
      for(let n=0;n<15;n++){
        await engine.advanceFleet();
        const cur=await engine.getRawFleet();
        if(cur.phase==='soak' && cur.batchNo>old)return;
      }
      assert.fail(JSON.stringify((await engine.getPublicFleet()).message));
    }
    await nextBatch();
    await savePreset({...original,config:{route:'B'}});
    const before=await engine.runPresetControl({id,library:true});
    assert.equal(before.slots[0].versions[0].route,'A');
    const revised=before.library.find(p=>p.id===original.id).config;
    const saved=await edit('save',{config:revised});
    assert.equal(saved.slots[0].next,0);
    await edit('use',{version:1});
    await assert.rejects(engine.runPresetControl({id,edit:{key:before.slots[0].key,action:'use',version:0,
      revision:before.revision,page:before.page,batchNo:before.batchNo}}),/版本已变化/);
    assert.equal((await engine.getRawFleet()).cfg.pinnedPresets[original.id].config.route,'A');
    await nextBatch();
    await edit('use',{version:0});
    engine.resetFleetCacheForTests();
    await nextBatch();
    await edit('use',{version:1});
    await nextBatch();
    assert.deepEqual(payloads,['A','B','A','B']);
  }finally{await groups.stop('default',{waitForCleanup:true});globalThis.setTimeout=timer;}
});

await test('independent sparring starts through group admission and freezes the Winner outside its owned pool',async()=>{
  const {independentGroup,sparringConfig}=await import('../extension/lib/sparring.js');
  for(const key of Object.keys(data))delete data[key];alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const api=new Api(),groups=new FleetGroups(depsFor(api));await groups.ready;
  await groups.save({id:'default',name:'普通',slots:2});
  await groups.save({id:independentGroup,name:'独立',slots:1});
  await api.activate(9);api.tasks=[{id:'W',credential_id:9,type:'sparring',config:{role:'winner',mode:'friendship',league:'master'},status:'running'}];
  api.getFriends=async()=>({friends:[]});
  await groups.start(independentGroup,sparringConfig(9,[9,1,2]));
  const f=await groups.instance(independentGroup).getRawFleet();
  assert.deepEqual(f.group.ownedIds,[1,2]);assert.deepEqual(f.cfg.taskTypes,['sparring']);assert.equal(f.cfg.refill.concurrency,1);
  await groups.stop(independentGroup,{waitForCleanup:true});assert.ok(api.sessions.has(9));assert.equal(api.tasks[0].status,'running');
});

await test('automatic sparring release confirms the original Winner offline, returns the budget and reopens the independent group',async()=>{
  const {independentGroup,sparringConfig}=await import('../extension/lib/sparring.js');
  for(const key of Object.keys(data))delete data[key];
  alarms.clear();fleet.resetFleetCacheForTests();keep.resetKeepCacheForTests();
  const api=new Api(),groups=new FleetGroups(depsFor(api));await groups.ready;
  await groups.save({id:'default',name:'普通轮换',slots:2,autoRemaining:true});
  await groups.save({id:independentGroup,name:'独立',slots:2});
  const credentials=await api.listCredentials();
  credentials[0].codename='Small1';api.listCredentials=async()=>credentials;
  api.getFriends=async()=>({friends:[{codename:'Small1',player_id:'p1',interacted_today:true}]});
  await api.activate(9);await api.activate(7);
  const winner={id:'W',credential_id:9,type:'sparring',config:{role:'winner',mode:'friendship',league:'master'},status:'running'};
  api.tasks=[winner];
  const config=sparringConfig(9,[1],3,true);
  await groups.start(independentGroup,config);
  await assert.rejects(groups.start('default',cfg([9])),/重叠/);
  const engine=groups.instance(independentGroup);
  for(let i=0;i<12&&(await engine.getRawFleet()).state!=='done';i++)await engine.advanceFleet();
  const result=await engine.getPublicFleet();
  assert.equal(result.state,'done',result.message);assert.match(result.message,/位置已释放/);
  assert.equal(result.sparringResult.already,1);
  assert.deepEqual([...api.sessions.keys()],[7]);
  assert.deepEqual(api.calls.filter(c=>['stop','deactivate'].includes(c[0])),[['stop','W'],['deactivate',9]]);
  assert.deepEqual((await groups.list()).groups.map(g=>g.slots),[4,0]);
  await api.activate(9);api.tasks=[{...winner,id:'W2',status:'running'}];
  await groups.start(independentGroup,config);
  assert.deepEqual((await groups.list()).groups.map(g=>g.slots),[2,2]);
  await groups.stop(independentGroup,{waitForCleanup:true});assert.ok(api.sessions.has(9));
});

// Exercise the two real engines and their shared coordinator. Session lists
// may lag a POST; the in-memory API never supplies any group ownership hints.

const range = (first,last) => Array.from({length:last-first+1},(_,i)=>first+i);
const normal = ids => ({...cfg(ids),tether:false,batchGapMs:0,releaseUnusedOnline:true});
async function shared(t, slots=2, independent=2) {
  for (const key of Object.keys(data)) delete data[key];
  alarms.clear(); fleet.resetFleetCacheForTests(); keep.resetKeepCacheForTests();
  const timer=globalThis.setTimeout;
  globalThis.setTimeout=(fn,ms,...args)=>realTimeout(fn,Math.min(2,ms),...args);
  t.after(()=>{globalThis.setTimeout=timer;});
  const api=new Api();
  api.max=slots+independent;
  api.listCredentials=async()=>range(1,80).map(id=>({id,label:'互动'+id,auth_username:'game'+id}));
  api.getFriends=async()=>({friends:[]});
  const groups=new FleetGroups(depsFor(api)); await groups.ready;
  await groups.save({id:'default',name:'普通轮换',slots,autoRemaining:true});
  await groups.save({id:solo,name:'独立小号',slots:independent});
  const {preset}=await savePreset({name:'独立补位',taskType:'raider',config:{max_raids:1}});
  const presetRun=(ids,concurrency=1)=>({...normal(ids),releaseUnusedOnline:false,
    configSource:'preset',presetIds:{raider:preset.id},
    refill:{enabled:true,independent:true,primaryType:'raider',concurrency,retries:0}});
  const winner=async()=>{
    await api.activate(9);
    api.tasks.push({id:'W',credential_id:9,type:'sparring',config:{role:'winner',mode:'friendship',league:'master'},status:'running'});
  };
  const stop=id=>groups.stop(id,{waitForCleanup:true});
  return {api,groups,presetRun,winner,stop,a:groups.instance(),b:groups.instance(solo)};
}
async function finishNormal(a) {
  const f=await a.getRawFleet();
  assert.equal(f.phase,'soak',f.message);
  const batch=f.batchNo;
  f.soakClock={remainingMs:0,updatedAt:Date.now(),paused:false}; f.soakUntil=Date.now();
  for(let i=0;i<6;i++){
    await a.advanceFleet();
    const cur=await a.getRawFleet();
    if(cur.batchNo!==batch||cur.state==='done'||cur.phase==='connect'&&cur.avoidance?.waiting)return cur;
  }
  assert.fail((await a.getRawFleet()).message);
}

await test('sharing: 38 slots stay full, CID 15 runs first after independent release',async t=>{
  const {a,b,api,groups,presetRun,stop}=await shared(t,38,2);
  await groups.start(solo,presetRun([15]));
  await b.advanceFleet();
  assert.deepEqual((await b.getRawFleet()).batch.ids,[15]);
  await groups.start('default',normal(range(1,50)));
  await a.advanceFleet();
  const first=await a.getRawFleet();
  assert.equal(first.phase,'soak',first.message);
  assert.deepEqual(first.batch.ids,[...range(1,14),...range(16,39)]);
  assert.deepEqual(first.deferred,[15]);
  assert.equal(first.stats.failed,0);
  assert.deepEqual((await a.getPublicFleet()).avoidance,{ids:[15],waiting:1,resumed:0});
  assert.equal(api.sessions.size,39);
  assert.deepEqual(api.calls.filter(([op])=>op==='deactivate'),[]);
  await stop(solo);
  const second=await finishNormal(a);
  assert.deepEqual(second.batch.ids,[15,...range(40,50)],second.message);
  assert.deepEqual(second.avoidance,{ids:[],waiting:0,resumed:1});
  assert.equal(second.stats.accountsRun,50);
  assert.equal((await finishNormal(a)).state,'done');
});

await test('sharing: both engines drain an overlapping pool in parallel, including the last blocked account',async t=>{
  const {a,b,api,groups,presetRun}=await shared(t);
  await Promise.all([groups.start('default',normal([1,2,3])),groups.start(solo,presetRun([1,2,3]))]);
  await Promise.all([a.advanceFleet(),b.advanceFleet()]);
  const af=await a.getRawFleet(),bf=await b.getRawFleet();
  assert.equal(af.phase,'soak',af.message);
  assert.equal(bf.phase,'refill',bf.message);
  assert.deepEqual([...af.batch.ids,...bf.batch.ids].sort(),[1,2,3]);
  assert.equal(api.calls.filter(c=>c[0]==='activate').length,3);
  const wait=await finishNormal(a);
  assert.equal(wait.phase,'connect');
  assert.equal(wait.avoidance.waiting,1);
  assert.equal(wait.stats.skippedBatches,0);
  assert.deepEqual(wait.deferred,bf.batch.ids);
  const now=Date.now;
  let clock=now();
  t.after(()=>{Date.now=now;});
  Date.now=()=>clock;
  for (let i=0;i<36;i++){
    clock+=5000;
    const f=await b.getRawFleet();
    if(f.state==='done')break;
    for(const j of Object.values(f.refill.active)){
      if(j.stage==='running')api.tasks.find(task=>String(task.id)===String(j.taskId)).status='completed';
    }
    await b.advanceFleet();
    if((await a.getRawFleet()).phase==='connect')await a.advanceFleet();
    const both=(await groups.raw()).map(row=>row.fleet);
    assert.ok(!both[0].batch.ids.some(id=>both[1].batch.ids.includes(id)));
  }
  assert.equal((await b.getRawFleet()).state,'done',(await b.getRawFleet()).message);
  assert.equal((await finishNormal(a)).state,'done');
  assert.deepEqual(api.calls.filter(c=>c[0]==='activate').map(c=>c[1]).sort(),[1,1,2,2,3,3]);
  assert.equal(api.sessions.size,0);
});

await test('sharing: a full queue waits through restart and through active stop cleanup, without logging a skip',async t=>{
  const {a,b,api,groups,presetRun}=await shared(t);
  await groups.start('default',normal([1,2]));await a.advanceFleet();
  await groups.start(solo,presetRun([2,1]));
  await b.advanceFleet();await b.advanceFleet();
  const f=await b.getRawFleet();
  assert.deepEqual(f.avoidance.ids,[2,1]);assert.deepEqual(f.refill.attempts,{});
  assert.deepEqual(f.refill.pending,[2,1]);assert.deepEqual(f.refill.results,{});
  fleet.resetFleetCacheForTests();
  const recovered=new FleetGroups(depsFor(api)); await recovered.recover();
  const other=recovered.instance(solo);
  await other.advanceFleet();
  assert.equal((await other.getRawFleet()).avoidance.waiting,2);
  const original=api.deactivate.bind(api);
  let started,finish;
  const held=new Promise(r=>started=r),done=new Promise(r=>finish=r);
  api.deactivate=async id=>{await original(id);started();await done;};
  const cleanup=recovered.stop('default',{waitForCleanup:true});
  await held;
  await other.advanceFleet();assert.equal((await other.getRawFleet()).avoidance.waiting,2);
  finish();await cleanup;
  await other.advanceFleet();
  assert.deepEqual((await other.getRawFleet()).batch.ids,[2]);
  assert.equal((await other.getRawFleet()).avoidance.resumed,1);
  await recovered.stop(solo,{waitForCleanup:true});
});

await test('sharing: verified historical IDs cannot tear down the other engine on stop or manual retry',async t=>{
  const {a,b,api,groups,presetRun,stop}=await shared(t);
  await groups.start('default',normal([1]));await a.advanceFleet();await stop('default');
  const key=checkpointInfo(await a.getRawFleet()).key;
  await groups.start(solo,presetRun([1]));await b.advanceFleet();
  api.calls.length=0;
  await groups.resume('default',{mode:'retry',key});
  await a.advanceFleet();await a.advanceFleet();
  const f=await a.getRawFleet();
  assert.equal(f.avoidance.waiting,1);assert.equal(f.state,'waiting');
  assert.ok(api.sessions.has(1));assert.deepEqual(api.calls,[]);
  await stop('default');
  assert.ok(api.sessions.has(1));assert.deepEqual(api.calls,[]);
  const nextKey=checkpointInfo(await a.getRawFleet()).key;
  await groups.resume('default',{mode:'next',key:nextKey});
  await stop(solo);await a.advanceFleet();
  assert.deepEqual((await a.getRawFleet()).batch.ids,[1]);
  await stop('default');
});

await test('sharing: manual Winner survives idle cleanup before, during and after a duel, including all-accounts selection',async t=>{
  const {a,b,api,groups,winner,stop}=await shared(t);
  await winner();
  await groups.start('default',normal([9,1,2,3,4,5,6]));
  await a.advanceFleet();
  assert.deepEqual((await a.getRawFleet()).batch.ids,[1,2]);
  await groups.start(solo,duel(9,[1,2,3]));
  await b.advanceFleet();
  const ind=await b.getRawFleet();
  assert.deepEqual(ind.batch.ids,[3],ind.message);
  assert.deepEqual(ind.avoidance.ids,[1,2]);
  assert.deepEqual(ind.refill.attempts,{3:1});
  const second=await finishNormal(a);
  assert.deepEqual(second.batch.ids,[4,5]);assert.deepEqual(second.avoidance.ids,[9,3]);
  await stop(solo);
  assert.deepEqual((await finishNormal(a)).batch.ids,[3,6]);
  const last=await finishNormal(a);assert.deepEqual(last.deferred,[9]);
  assert.match(last.message,/手动停止 Winner/);
  const view=await a.getPublicFleet();
  assert.equal(view.runtimeReason.kind,'waiting');assert.equal(view.runSummary.pending,1);
  assert.match(view.timing.reason,/等待其他任务释放/);
  assert.ok(api.sessions.has(9));assert.equal(api.tasks[0].status,'running');
  assert.equal(api.calls.filter(c=>c[0]==='stop'&&c[1]==='W'||c[0]==='deactivate'&&c[1]===9).length,0);
  api.tasks[0].status='stopped';await api.deactivate(9);
  await a.advanceFleet();assert.deepEqual((await a.getRawFleet()).batch.ids,[9]);
  await stop('default');
});

await test('sharing: never bind a fixed anchor or a manual Winner already in active use by another group',async t=>{
  const {a,api,groups,presetRun,stop}=await shared(t);
  await groups.start('default',{...normal([1,2]),anchorIds:[9]});
  await assert.rejects(groups.start(solo,presetRun([9,3])),/重叠/);
  await stop('default');
  await groups.start('default',normal([9,1,2]));await a.advanceFleet();
  api.tasks.push({id:'W',credential_id:9,type:'sparring',config:{role:'winner',mode:'friendship',league:'master'},status:'running'});
  await assert.rejects(groups.start(solo,duel(9,[3])),/重叠/);
});

await test('sharing: hold a leaking account until cleanup is verified even with strictBatch off',async t=>{
  const {a,b,api,groups,presetRun,stop}=await shared(t);
  await groups.start('default',{...normal([1,2]),strictBatch:false});await a.advanceFleet();
  await groups.start(solo,presetRun([1]));
  const deactivate=api.deactivate.bind(api);
  api.deactivate=async id=>{if(id!==1)await deactivate(id);};
  const f=await a.getRawFleet();
  f.soakClock={remainingMs:0,updatedAt:Date.now(),paused:false};f.soakUntil=Date.now();
  await a.advanceFleet();
  const retry=await a.getRawFleet();assert.equal(retry.phase,'teardown',retry.message);
  await b.advanceFleet();assert.deepEqual((await b.getRawFleet()).avoidance.ids,[1]);
  api.deactivate=deactivate;
  await a.advanceFleet();await b.advanceFleet();
  assert.deepEqual((await b.getRawFleet()).batch.ids,[1]);
  await stop(solo);
});

await test('sharing: verified automatic pair release returns both CIDs to regular rotation',async t=>{
  const {a,b,api,groups,winner,stop}=await shared(t);
  await winner();await groups.start(solo,duel(9,[1],3,true));await b.advanceFleet();
  await groups.start('default',normal([9,1,2]));await a.advanceFleet();
  const f=await a.getRawFleet();
  assert.deepEqual(f.batch.ids,[2]);assert.deepEqual(f.avoidance.ids,[9,1]);
  const now=Date.now;let clock=now();t.after(()=>{Date.now=now;});Date.now=()=>clock;
  for(let i=0;i<20&&(await b.getRawFleet()).state!=='done';i++){clock+=5000;await b.advanceFleet();}
  const completed=await b.getRawFleet();assert.equal(completed.state,'done',completed.message);
  assert.equal(api.tasks[0].status,'stopped');
  assert.deepEqual([...api.sessions.keys()],[2]);
  assert.deepEqual((await groups.list()).groups.map(g=>g.slots),[4,0]);
  const next=await finishNormal(a);
  assert.deepEqual(next.batch.ids,[9,1]);assert.equal(next.avoidance.resumed,2);
  await stop('default');
});

await test('sharing: a live Winner cannot be repurposed as a fixed anchor before a duel',async t=>{
  const {api,groups,winner}=await shared(t);
  await winner();
  await assert.rejects(groups.start('default',{...normal([1]),anchorIds:[9]}),/Winner/);
  assert.equal(api.tasks[0].status,'running');
  assert.deepEqual(api.calls,[['activate',9]]);
});

await test('sharing: a rejected login with a live session cannot leak to a waiting group',async t=>{
  const {a,b,api,groups,presetRun,stop}=await shared(t);
  await groups.start('default',{...normal([1]),strictBatch:false});await groups.start(solo,presetRun([1]));
  const activate=api.activate.bind(api);
  api.activate=async id=>{await activate(id);throw Error('unexpected login response');};
  await a.advanceFleet();
  const end=await a.getRawFleet();
  assert.equal(end.state,'done',end.message);assert.equal(end.stats.batches,1);assert.equal(end.stats.skippedBatches,1);
  assert.equal(api.sessions.size,0);
  api.activate=activate;await b.advanceFleet();
  assert.deepEqual((await b.getRawFleet()).batch.ids,[1]);
  await stop(solo);
});

await test('sharing: ordinary refill can backfill around an independent job and retain queued IDs',async t=>{
  const {a,b,groups,presetRun,stop}=await shared(t);
  const cfg=presetRun([1,2,3],2);cfg.refill.independent=false;
  await groups.start(solo,presetRun([1]));await b.advanceFleet();
  await groups.start('default',cfg);await a.advanceFleet();
  const f=await a.getRawFleet();
  assert.deepEqual(f.batch.ids,[2,3]);assert.deepEqual(f.avoidance.ids,[1]);
  assert.deepEqual(f.refill.pending,[1]);assert.equal(f.refill.attempts[1],undefined);
  await stop('default');await stop(solo);
});
