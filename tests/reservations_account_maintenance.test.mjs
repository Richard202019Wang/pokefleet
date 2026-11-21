import assert from 'node:assert/strict';
import test from 'node:test';
import { blocksSessionSchedule } from '../extension/lib/operation_lock.js';
import { Reservations, RESERVATION_KEY } from '../extension/lib/reservations.js';

for (const state of ['running', 'waiting', 'paused']) {
  test('only session work delays reservations while ' + state, () => {
    assert.equal(blocksSessionSchedule({worker:'import', state}), false);
    assert.equal(blocksSessionSchedule({kind:'import', state}), false);
    assert.equal(blocksSessionSchedule({worker:'activate', state}), true);
    assert.equal(blocksSessionSchedule({worker:'unknown', state}), true);
  });
}

for (const mode of ['after', 'time', 'preempt']) {
  test(mode + ' reservation starts during import', async () => {
    const jobs = [{worker:'import', state:'running'}];
    let rows = mode === 'preempt' ? [{fleet:{state:'running'}}] : [];
    const events = [];
    let state = {items:[{id:'next', name:'next', enabled:true, status:'pending',
      mode:mode === 'after' ? 'after' : 'time', at:1, preempt:mode === 'preempt', cfg:{}}]};
    const scheduler = new Reservations({
      storage:{
        get:async () => ({[RESERVATION_KEY]: structuredClone(state)}),
        set:async data => { state = structuredClone(data[RESERVATION_KEY]); },
      },
      fleets:async () => rows,
      jobsBusy:async () => jobs.some(blocksSessionSchedule),
      stop:async () => { events.push('stop fleet'); rows = []; },
      start:async () => { events.push('start reservation'); },
    });
    await scheduler.tick();
    if (mode === 'preempt') await scheduler.tick();
    assert.deepEqual(events, mode === 'preempt' ? ['stop fleet','start reservation'] : ['start reservation']);
    assert.equal(state.items[0].status, 'running');
    assert.equal(jobs[0].state, 'running');
  });
}
