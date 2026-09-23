import test from 'node:test';import assert from 'node:assert/strict';
import {createDisconnectAll,DISCONNECT_KEY} from '../extension/lib/disconnect_all.js';
import {LpmApi} from '../extension/lib/api.js';
import {installKeepGuard,setKeep,resetKeepCacheForTests} from '../extension/lib/keep.js';
import {Reservations,RESERVATION_KEY} from '../extension/lib/reservations.js';
function fixture(extra={}){
 const data={},events=[],online=new Map([[1,{credential_id:1,status:'online'}],[2,{credential_id:2,status:'tethered',tethered_to:1}]]);
 const storage={get:async k=>typeof k==='string'?{[k]:data[k]}:data,set:async obj=>Object.assign(data,structuredClone(obj))};
 let pending=false;const api={sessionStatus:async()=>({sessions:[...online.values()]}),deactivate:async(id)=>{events.push('disconnect:'+id);online.delete(id);},listTasks:async()=>[],stopTask:async()=>{},untether:async()=>{}};
 const io={storage,api,pauseSources:async()=>events.push('pause'),restoreToken:async()=>{},inFlight:async()=>pending,unsettled:async()=>false,wake:async()=>{},...extra};
 return {data,events,online,io,api,storage,controller:createDisconnectAll(io),setPending:v=>pending=v};
}
test('explicit confirmation; tether + leader included, verification and persisted hold',async()=>{
 const h=fixture();await assert.rejects(h.controller.start(),/确认/);await h.controller.start({acknowledge:true});await h.controller.tick();
 assert.deepEqual(h.events,['pause','disconnect:1','disconnect:2']);assert.equal(h.data[DISCONNECT_KEY].state,'done');assert.equal(h.data[DISCONNECT_KEY].rows.filter(r=>r.state==='disconnected').length,2);
 await assert.rejects(h.controller.guard('/api/session/activate','POST'),/断开保护/);await h.controller.guard('/api/session/deactivate','POST');await h.controller.guard('/api/game/pokemon','GET');
 const restarted=createDisconnectAll(h.io);await assert.rejects(restarted.guard('/api/session/tether','POST'),/断开保护/);await restarted.release();await restarted.guard('/api/session/activate','POST');
});
test('in-flight activation drains before enumeration; no duplicate stop on later ticks',async()=>{
 const h=fixture();h.setPending(true);await h.controller.start({acknowledge:true});await h.controller.tick();assert.deepEqual(h.events,['pause']);h.online.set(3,{credential_id:3,status:'online'});h.setPending(false);await h.controller.tick();assert.equal(h.events.length,4);assert.equal(h.data[DISCONNECT_KEY].rows.length,3);
});
test('timeout after successful server disconnect is confirmed from live state',async()=>{
 const h=fixture();h.api.deactivate=async id=>{h.online.delete(id);throw Error('timeout');};await h.controller.start({acknowledge:true});await h.controller.tick();assert.equal(h.data[DISCONNECT_KEY].state,'done');assert.ok(h.data[DISCONNECT_KEY].rows.every(r=>!r.error));
});
test('remaining accounts retried at most three rounds; no false success; explicit retry',async()=>{
 const h=fixture();h.api.deactivate=async()=>{throw Error('unavailable');};await h.controller.start({acknowledge:true});for(let i=0;i<3;i++)await h.controller.tick();assert.equal(h.data[DISCONNECT_KEY].state,'review');assert.deepEqual(h.data[DISCONNECT_KEY].remaining,[1,2]);await assert.rejects(h.controller.release(),/重试/);
 h.api.deactivate=async id=>h.online.delete(id);await h.controller.start({acknowledge:true});await h.controller.tick();assert.equal(h.data[DISCONNECT_KEY].state,'done');
});
test('missing state never clears hold or claims complete',async()=>{
 const h=fixture();h.api.sessionStatus=async()=>({});await h.controller.start({acknowledge:true});await h.controller.tick();assert.equal(h.data[DISCONNECT_KEY].state,'review');assert.equal(h.data[DISCONNECT_KEY].held,true);
});
test('tether/automation rejection stops only target tasks then untethers and deactivates',async()=>{
 const h=fixture();let failed=false;h.api.deactivate=async id=>{if(id===2&&!failed){failed=true;throw Object.assign(Error('tether'),{code:'tether_active'});}h.online.delete(id);};h.api.listTasks=async()=>[{id:'a',credential_id:2,status:'running'},{id:'b',credential_id:1,status:'running'}];h.api.stopTask=async id=>h.events.push('stop:'+id);h.api.untether=async id=>h.events.push('untether:'+id);
 await h.controller.start({acknowledge:true});await h.controller.tick();assert.ok(h.events.includes('stop:a'));assert.ok(!h.events.includes('stop:b'));assert.ok(h.events.includes('untether:2'));assert.equal(h.data[DISCONNECT_KEY].state,'done');
});
test('manual all can include kept ID only during its scoped execution; ordinary guard retained',async()=>{
 const h=fixture();globalThis.chrome={storage:{local:h.storage}};resetKeepCacheForTests();await setKeep({ids:[1]});installKeepGuard(h.api,{allowManualDisconnect:h.controller.allow});await assert.rejects(h.api.deactivate(1),/保留/);await assert.rejects(h.api.deactivate(1,{disconnectAll:true}),/保留/);
 await h.controller.start({acknowledge:true});await h.controller.tick();assert.equal(h.online.size,0);await assert.rejects(h.api.deactivate(1,{disconnectAll:true}),/保留/);await assert.rejects(h.api.deactivate(),/保留/);resetKeepCacheForTests();
});
test('API guard blocks network request and active write counter drains on failure',async()=>{
 const api=new LpmApi(),original=globalThis.fetch;let requests=0,release;globalThis.fetch=async()=>{requests++;await new Promise(r=>release=r);throw Error('network');};
 try{api.setRequestGuard(()=>{throw Error('held');});await assert.rejects(api.activate(1),/held/);assert.equal(requests,0);assert.equal(api.activeWrites,0);api.setRequestGuard(null);const p=api.activate(1);await new Promise(r=>setTimeout(r,0));assert.equal(api.activeWrites,1);release();await assert.rejects(p);assert.equal(api.activeWrites,0);}finally{globalThis.fetch=original;}
});
function schedule(preempt){const h=fixture();let busy=true,starts=0,stops=0;h.data[RESERVATION_KEY]={items:[{id:'r',name:'预约',cfg:{},enabled:true,status:'pending',mode:preempt?'time':'after',at:0,preempt}],paused:false};const r=new Reservations({storage:h.storage,now:()=>1000,fleets:async()=>[],jobsBusy:async()=>busy,trainingBusy:async()=>busy,preemptTraining:async()=>{stops++;},start:async()=>starts++,wake:async()=>{}});return {r,h,get starts(){return starts;},get stops(){return stops;},finish:()=>busy=false};}
test('due preemption stops training despite busy gate and waits for pending readback',async()=>{const t=schedule(true);await t.r.tick();assert.equal(t.stops,1);assert.equal(t.starts,0);assert.match(t.h.data[RESERVATION_KEY].items[0].message,/培养/);t.finish();await t.r.tick();assert.equal(t.starts,1);});
test('wait-current reservation never stops training',async()=>{const t=schedule(false);await t.r.tick();assert.equal(t.stops,0);assert.equal(t.starts,0);t.finish();await t.r.tick();assert.equal(t.starts,1);});
