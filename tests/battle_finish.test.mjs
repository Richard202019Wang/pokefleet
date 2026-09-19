import assert from 'node:assert/strict';
import { normalizeBattleFinish, classifyBattleTask, evaluateBattleBatch, battleThreshold } from '../extension/lib/battle_finish.js';
let checks = 0;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const now = Date.parse('2026-09-07T01:36:20Z');
const cfg = normalizeBattleFinish({ mode: 'status', timeoutEnabled: false });
const task = (cid, message = 'No raid pass available — paused', more = {}) => ({ id: cid * 10, credential_id: String(cid), type: 'raider', status: 'running',
  progress: { message }, started_at: new Date(now).toISOString(), ...more });
const base = () => ({ activatedAt: now, battleMonitor: { type: 'raider', targets: [1, 2, 3].map(cid => ({cid})),
  startedAt: now, baselineIds: ['99'], ownedTaskIds: { 1: '10' }, bindings: {}, candidateSince: null } });
eq(normalizeBattleFinish().mode, 'timer', 'old configurations keep timer mode');
eq(battleThreshold(2, {...cfg,thresholdEnabled:true,thresholdValue:18}),2,'tail batch clamps count');
eq(battleThreshold(3, {...cfg,thresholdEnabled:true,thresholdKind:'percent',thresholdValue:50}),2,'percent rounds up');
for (const [type, message] of [['raider','No raid pass available — paused'],
  ['max_battler','Max battles reached (1/1) — paused'], ['max_battler','Max battles reached (12/12) — paused'],
  ['max_battler','Insufficient Max Particles (daily loot cap reached) — paused']]) {
  eq(classifyBattleTask(task(1,message,{type}), type).state,'done','captured completion: '+message);
}
for (const message of ['Paused', 'Paused by user', 'In lobby (0 players) — waiting...', 'Battle in progress...', 'Raid complete — scanning for next...',
  'Listen mode — waiting for Richard...', 'Waiting for San Francisco (CD 16m15s) — scanning for closer...', 'New reason — paused']) {
  eq(classifyBattleTask(task(1,message),'raider').state,'active','not completed: '+message);
}
eq(classifyBattleTask(task(1,'Paused',{status:'failed'}),'raider').state,'error','failed is not completion');
eq(classifyBattleTask(task(1,'Paused',{config:{max_raids:1},progress:{message:'Paused',details:{battles_won:0,battles_lost:1}}}),'raider').state,'done','positive target and current result counters prove completion');
eq(classifyBattleTask(task(1,'Paused',{config:{max_raids:0},progress:{message:'Paused',details:{battles_won:0,battles_lost:1}}}),'raider').state,'active','unlimited target and a loss do not prove completion');
eq(classifyBattleTask(task(1,'Max battles reached (0/0) — paused',{type:'max_battler'}),'max_battler').state,'active','zero max target is not completion evidence');
const batch=base();
let monitor=evaluateBattleBatch(batch,[task(1),task(2),task(3,'Battle in progress...')],cfg,now+1000);
eq(monitor.summary.done,2,'generated follower records count individually');
eq(monitor.summary.confirmed,false,'leader paused alone cannot end whole group');
batch.battleMonitor=monitor;
monitor=evaluateBattleBatch(batch,[task(1),task(2),task(3)],cfg,now+3000);
eq(monitor.summary.confirmed,false,'first all-done sample must be confirmed');batch.battleMonitor=monitor;
monitor=evaluateBattleBatch(batch,[task(1),task(2),task(3)],cfg,now+6000);
eq(monitor.summary.confirmed,true,'second stable sample confirms');
eq(evaluateBattleBatch({...batch,battleMonitor:monitor},[task(1),task(2)],cfg,now+9000).summary.unknown,1,'missing bound task is unknown');
eq(evaluateBattleBatch(base(),[task(1),task(2),task(3)],cfg,now,'API unavailable').summary.done,0,'API failure clears completion counts');
eq(evaluateBattleBatch(base(),[task(1),task(2),task(3,{})].slice(0,2),cfg,now).summary.confirmed,false,'absent target not complete');
eq(evaluateBattleBatch(base(),[task(1),task(2),task(3,'Paused',{id:99})],cfg,now).summary.unknown,1,'baseline task rejected');
eq(evaluateBattleBatch(base(),[task(1),task(2),task(3,'Paused',{started_at:new Date(now-60000).toISOString()})],cfg,now).summary.unknown,1,'old record outside before-dispatch boundary rejected');
eq(evaluateBattleBatch(base(),[task(1),task(2),task(3),task(3,'Battle in progress...',{id:31})],cfg,now).summary.unknown,1,'duplicate current runners ambiguous');
const threshold={...cfg,thresholdEnabled:true,thresholdValue:2};
let rotate=base();rotate.battleMonitor=evaluateBattleBatch(rotate,[task(1),task(2),task(3,'Battle in progress...')],threshold,now);
eq(evaluateBattleBatch(rotate,[task(1,'Battle in progress...'),task(2),task(3)],threshold,now+4000).summary.confirmed,false,'different completed set requires new confirmation');
const restored=JSON.parse(JSON.stringify(batch));
eq(evaluateBattleBatch(restored,[task(1),task(2),task(3)],cfg,now+10000).summary.confirmed,true,'confirmation survives worker reload');
console.log(`Battle finish decisions: ${checks} assertions passed`);
const protectedCfg={...cfg,thresholdEnabled:true,thresholdValue:2,waitForBattle:true};
const catchingBatch=base();
let catchingMonitor=evaluateBattleBatch(catchingBatch,[task(1),task(2),task(3,'Catching raid boss...')],protectedCfg,now);
assert.equal(catchingMonitor.summary.catching,1);assert.equal(catchingMonitor.summary.done,2);assert.equal(catchingMonitor.summary.ready,false);
catchingBatch.battleMonitor=catchingMonitor;
catchingMonitor=evaluateBattleBatch(catchingBatch,[task(1),task(2),task(3,'No raid pass available — paused')],protectedCfg,now+1000);
assert.equal(catchingMonitor.summary.catching,0);assert.equal(catchingMonitor.summary.confirmed,false);
catchingBatch.battleMonitor=catchingMonitor;
assert.equal(evaluateBattleBatch(catchingBatch,[task(1),task(2),task(3)],protectedCfg,now+5000).summary.confirmed,true);
assert.equal(evaluateBattleBatch(base(),[task(1),task(2),task(3,'Catching raid boss...')],{...protectedCfg,waitForBattle:false},now).summary.ready,true);
console.log('Catching raid boss protection and confirmation passed');
