import test from 'node:test';
import assert from 'node:assert/strict';
import {Reservations,RESERVATION_KEY} from '../extension/lib/reservations.js';

for (const preempt of [true,false]) {
 test('busy inventory with timed reservation, preempt='+preempt,async()=>{
  let fleet={state:'running'}, busy=true, stops=0, starts=0;
  const data={[RESERVATION_KEY]:{items:[{id:'ny',name:'ny',at:1,mode:'time',enabled:true,status:'pending',cfg:{},preempt}]}};
  const queue=new Reservations({
   storage:{get:async()=>data,set:async patch=>Object.assign(data,patch)},
   fleets:async()=>[{fleet}],jobsBusy:async()=>busy&&'等待仓库采集结束（排队 3）',
   stop:async()=>{stops++},start:async cfg=>{starts++;fleet={state:'running',reservationId:cfg._reservationId}}
  });
  await queue.tick();await queue.tick();
  assert.equal(stops,preempt?1:0);assert.equal(starts,0);
  fleet={state:'stopped',teardownDone:true};
  await queue.tick();assert.match((await queue.list()).reason,/仓库采集/);assert.equal(starts,0);
  busy=false;await queue.tick();await queue.tick();
  assert.equal(starts,1);
 });
}
