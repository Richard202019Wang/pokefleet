import test from 'node:test';import assert from 'node:assert/strict';
import {createDailyInteraction,DAILY_SESSION} from '../extension/lib/daily_interaction.js';
import {DAILY_NAME_SESSIONS} from '../extension/lib/daily_name_sessions.js';
import {DAILY_NAMES_KEY,DAILY_NAME_CACHE} from '../extension/lib/daily_name_reader.js';
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function setup(count=41){
 const db={},online=new Map(),events=[],creds=Array.from({length:count+1},(_,i)=>({id:i+1,auth_username:'login'+(i+1),label:'label'+(i+1)}));let owner=null,max=50;
 const storage={get:async key=>Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,structuredClone(db[k])])),set:async o=>Object.assign(db,structuredClone(o))};
 const lock={acquireOperation:async o=>{assert.ok(owner===null||owner===o.owner);owner=o.owner;},releaseOperation:async o=>{if(o===owner)owner=null;}};
 const api={listCredentials:async()=>creds,sessionStatus:async()=>({sessions:[...online.values()],max_sessions:max}),listTasks:async()=>[],activate:async cid=>{events.push(['on',cid]);assert.ok(online.size<max);online.set(cid,{credential_id:cid,status:'online'});},deactivate:async cid=>{events.push(['off',cid]);online.delete(cid);},getPlayer:async cid=>{events.push(['read',cid]);return {name:'Player'+cid};},getFriends:async()=>({friends:[{player_id:'p2',codename:'Player2',interacted_today:false,is_lucky:true}]})};
 const make=()=>createDailyInteraction({api,storage,lock,protectedIds:async()=>[],readPreset:async()=>{},startFleet:async()=>{},getFleet:async()=>null,sessionIO:{delay:async()=>{}}});
 const s=make(),list=await s.scan({mainNames:['login1']});events.length=0;
 return {storage,db,api,online,events,s,make,list,ids:creds.slice(1).map(c=>c.id),get owner(){return owner;},set max(v){max=v;}};
}
test('default window fills 20 slots and keeps refilling while one original account is still reading',async()=>{
 const x=await setup(),slow=gate(),others=gate(),entered=gate(),last=gate();let active=0,peak=0,readCount=0;const original=x.api.getPlayer;
 x.api.getPlayer=async cid=>{active++;peak=Math.max(peak,active);if(++readCount===20)entered.resolve();await (cid===2?slow:others).promise;const r=await original(cid);active--;if(cid===42)last.resolve();return r;};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const task=x.s.tick();await entered.promise;
 assert.equal(peak,20);assert.equal(x.online.size,20);assert.equal(Object.keys(x.db[DAILY_NAME_SESSIONS]).length,20);assert.equal((await x.s.nameReader.read()).batchSize,20);
 await x.s.tick();assert.equal(readCount,20);others.resolve();await last.promise;
 assert(x.online.has(2));assert(!x.events.some(e=>e[0]==='off'&&e[1]===2));assert.equal(peak,20);
 slow.resolve();await task;const q=await x.s.nameReader.read();assert.equal(q.done,41);assert.equal(q.state,'done');assert.deepEqual(q.activeBatchIds,[]);
 assert.equal(x.owner,null);assert.equal(x.online.size,0);assert.equal(Object.keys(x.db[DAILY_NAME_CACHE]).length,41);assert.equal(readCount,41);
});
test('full capacity borrows only selected online accounts, then released capacity continuously refills',async()=>{
 const x=await setup(6);x.max=2;x.online.set(999,{credential_id:999,status:'online'});x.online.set(2,{credential_id:2,status:'online'});
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();let q=await x.s.nameReader.read();
 assert.equal(q.done,1);assert.match(q.message,/没有空闲/);assert.equal(q.failed,0);assert.deepEqual(x.events.filter(e=>e[0]==='on'),[]);
 x.max=3;await x.s.tick();q=await x.s.nameReader.read();assert.equal(q.done,6);assert.equal(q.state,'done');
 assert.deepEqual([...x.online.keys()],[999,2]);assert.equal(x.events.some(e=>e[0]==='off'&&e[1]===2),false);
});
test('stop drains active reads, fences replacements and resumes with the new concurrency',async()=>{
 const x=await setup(23),slow=gate(),entered=gate();let count=0;const original=x.api.getPlayer;
 x.api.getPlayer=async cid=>{if(++count===20)entered.resolve();await slow.promise;return original(cid);};await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const first=x.s.tick();await entered.promise;await x.s.stop();slow.resolve();await first;
 let q=await x.s.nameReader.read();assert.equal(q.state,'paused');assert.equal(q.done,20);assert.equal(q.pending,3);assert.equal(x.online.size,0);assert.equal(x.owner,null);await x.s.tick();assert.equal(count,20);
 let active=0,peak=0;const pair=gate();x.api.getPlayer=async cid=>{peak=Math.max(peak,++active);if(active===2)pair.resolve();await pair.promise;active--;return original(cid);};
 await x.s.nameReader.resume({id:q.id,batchSize:2});await x.s.tick();assert.equal((await x.s.nameReader.read()).done,23);assert.equal(peak,2);
});
test('slow logout keeps just its own slot occupied while other lanes finish the list',async()=>{
 const x=await setup(5),slow=gate(),begun=gate(),last=gate(),off=x.api.deactivate;
 x.max=2;x.api.deactivate=async cid=>{if(cid===2){begun.resolve();await slow.promise;}await off(cid);if(cid===6)last.resolve();};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids,batchSize:54});const task=x.s.tick();await begun.promise;await last.promise;
 assert(x.online.has(2));assert.equal(x.events.filter(e=>e[0]==='read').length,5);
 slow.resolve();await task;assert.equal(x.owner,null);assert.equal(x.online.size,0);
});
test('one failed name does not drop parallel cache writes and failed-only retry touches only failures',async()=>{
 const x=await setup(20),original=x.api.getPlayer;x.api.getPlayer=async cid=>cid===5?{}:original(cid);await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();let q=await x.s.nameReader.read();assert.equal(q.done,19);assert.equal(q.failed,1);assert.equal(Object.keys(x.db[DAILY_NAME_CACHE]).length,19);x.events.length=0;x.api.getPlayer=original;await x.s.nameReader.resume({id:q.id,failedOnly:true});await x.s.tick();assert.deepEqual(x.events.filter(e=>e[0]==='read'),[['read',5]]);assert.equal((await x.s.nameReader.read()).done,20);
});
test('failed cleanup reserves one slot while other accounts finish; restart cleans old and new ownership before resuming',async()=>{
 const x=await setup(21),off=x.api.deactivate;x.max=2;x.api.deactivate=async cid=>{if(cid===2)throw Error('cannot close');return off(cid);};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();const q=await x.s.nameReader.read();
 assert.equal(q.state,'review');assert.equal(q.done,21);assert.deepEqual(q.activeBatchIds,[2]);assert.equal(x.online.size,1);
 assert.deepEqual(Object.keys(x.db[DAILY_NAME_SESSIONS]),['2']);assert.equal(x.owner,'daily-interaction');
 x.db[DAILY_SESSION]={cid:'888',phase:'online'};x.online.set(888,{credential_id:888,status:'online'});x.api.deactivate=off;const next=x.make();
 await next.recover();await next.tick();assert.equal(x.online.size,2);await next.nameReader.resume({id:q.id});assert.equal(x.online.size,0);
 await next.tick();assert.equal((await next.nameReader.read()).done,21);assert.equal(x.owner,null);assert.equal(x.events.filter(e=>e[0]==='read').length,21);
});
test('stop before activation prevents new logins and restores pending rows',async()=>{
 const x=await setup(20),slow=gate(),entered=gate();x.api.listTasks=async()=>{entered.resolve();await slow.promise;return [];};await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const task=x.s.tick();await entered.promise;await x.s.stop();slow.resolve();await task;assert.equal(x.events.filter(e=>e[0]==='on').length,0);assert.equal((await x.s.nameReader.read()).pending,20);assert.equal(x.owner,null);
});
test('batch size validated, legacy queue resumes at default twenty, lifecycle guards see orphaned journals',async()=>{
 const x=await setup(21);for(const size of [0,-1,1.5,'oops',Number.MAX_SAFE_INTEGER+1])await assert.rejects(x.s.nameReader.start({id:x.list.id,accountIds:x.ids,batchSize:size}),/正整数/);
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.stop();delete x.db[DAILY_NAMES_KEY].batchSize;const next=x.make();await next.recover();await next.nameReader.resume({id:x.db[DAILY_NAMES_KEY].id});await next.tick();assert.equal((await next.nameReader.read()).batchSize,20);assert.equal((await next.nameReader.read()).done,21);
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url),{idleForUpdate}=require('../desktop/src/updater.cjs'),{assertRemovable}=require('../desktop/src/profile_removal.cjs');assert.throws(()=>idleForUpdate({dailyNameSessions:{2:{cid:'2'}}}),/每日互动/);assert.throws(()=>assertRemovable({[DAILY_NAME_SESSIONS]:{2:{cid:'2'}}}),/每日互动/);
});


test('a stop after the API starts checking a login but before actual transport sends no login',async()=>{
 const x=await setup(3),entered=gate(),release=gate(),activate=x.api.activate;
 x.api.activate=async(cid,opts)=>{entered.resolve();await release.promise;opts.beforeSend();return activate(cid);};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const task=x.s.tick();
 await entered.promise;await x.s.stop();release.resolve();await task;
 assert.equal(x.events.length,0);assert.equal(x.owner,null);const job=await x.s.nameReader.read();
 assert.equal(job.state,'paused');assert.equal(job.pending,3);assert.deepEqual(job.activeBatchIds,[]);
});
test('retained offline session entries do not reserve a login slot or block confirmed logout',async()=>{
 const x=await setup(3),status=x.api.sessionStatus;x.max=1;
 x.api.sessionStatus=async()=>{const s=await status();s.sessions.push({credential_id:80,status:'disconnected'});return s;};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();assert.equal((await x.s.nameReader.read()).done,3);
 assert.deepEqual(x.events.filter(e=>e[0]==='off').map(e=>e[1]),x.ids);
});

test('stop fences queued name dispatch before unrelated gift storage settles, including a coincident alarm',async()=>{
 const x=await setup(3),entered=gate(),release=gate(),get=x.storage.get.bind(x.storage);
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});
 let blocked=true;x.storage.get=async key=>{
  if(blocked&&key==='pokefleet_daily_gifts_v1'){blocked=false;entered.resolve();await release.promise;}
  return get(key);
 };
 const stopping=x.s.stop();const emergency=x.s.stop({pause:true});assert.strictEqual(stopping,emergency);
 await entered.promise;await x.s.tick();
 assert.deepEqual(x.events,[]);assert.equal(x.s.inFlight(),true);
 await assert.rejects(x.s.nameReader.resume({id:x.db[DAILY_NAMES_KEY].id}),/停止/);
 release.resolve();await emergency;await x.s.tick();
 assert.equal((await x.s.nameReader.read()).state,'paused');assert.deepEqual(x.events,[]);assert.equal(x.owner,null);
});

test('an alarm callback that returns after stop cannot revive a persisted read snapshot',async()=>{
 const x=await setup(3),entered=gate(),release=gate(),get=x.storage.get.bind(x.storage);
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});
 let blocked=true;x.storage.get=async key=>{
  const result=await get(key);
  if(blocked&&key===DAILY_NAMES_KEY){blocked=false;entered.resolve();await release.promise;}
  return result;
 };
 const oldTick=x.s.tick();await entered.promise;await x.s.stop({pause:true});release.resolve();await oldTick;
 assert.deepEqual(x.events,[]);assert.equal((await x.s.nameReader.read()).state,'paused');assert.equal(x.owner,null);
});
