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
 return {db,api,online,events,s,make,list,ids:creds.slice(1).map(c=>c.id),get owner(){return owner;},set max(v){max=v;}};
}
test('default fixed batches of twenty overlap reads, wait for slowest, then clean all before next batch',async()=>{
 const x=await setup(),slow=gate(),entered=gate();let active=0,peak=0,readCount=0;const original=x.api.getPlayer;
 x.api.getPlayer=async cid=>{active++;peak=Math.max(peak,active);if(++readCount===20)entered.resolve();await slow.promise;const r=await original(cid);active--;return r;};
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const first=x.s.tick();await entered.promise;
 assert.equal(peak,20);assert.equal(x.online.size,20);assert.equal(x.events.filter(e=>e[0]==='off').length,0);assert.equal(Object.keys(x.db[DAILY_NAME_SESSIONS]).length,20);assert.equal((await x.s.nameReader.read()).batchSize,20);
 await x.s.tick();assert.equal(readCount,20);slow.resolve();await first;assert.equal(x.online.size,0);assert.equal(Object.keys(x.db[DAILY_NAME_CACHE]).length,20);assert.equal((await x.s.nameReader.read()).done,20);
 await x.s.tick();assert.equal((await x.s.nameReader.read()).done,40);await x.s.tick();const q=await x.s.nameReader.read();assert.equal(q.done,41);assert.equal(q.batchNumber,3);assert.equal(q.state,'done');assert.equal(x.owner,null);
 const secondOn=x.events.findIndex(e=>e[0]==='on'&&e[1]===22);assert.equal(x.events.slice(0,secondOn).filter(e=>e[0]==='off').length,20);assert.equal(Object.keys(x.db[DAILY_NAME_CACHE]).length,41);
});
test('partial capacity reduces batch; full capacity can borrow selected online accounts without logging them out',async()=>{
 const x=await setup(6);x.max=3;x.online.set(999,{credential_id:999,status:'online'});x.online.set(2,{credential_id:2,status:'online'});
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();assert.equal((await x.s.nameReader.read()).done,2);assert.deepEqual([...x.online.keys()],[999,2]);assert.equal(x.events.some(e=>e[0]==='off'&&e[1]===2),false);
 x.max=2;await x.s.tick();assert.equal((await x.s.nameReader.read()).done,2);assert.match((await x.s.nameReader.read()).message,/没有空闲/);assert.equal((await x.s.nameReader.read()).failed,0);
 x.online.delete(999);await x.s.tick();assert.equal((await x.s.nameReader.read()).done,3);
});
test('stop drains current batch and persists results; no next batch; resume accepts changed batch size',async()=>{
 const x=await setup(23),slow=gate(),entered=gate();let count=0;const original=x.api.getPlayer;
 x.api.getPlayer=async cid=>{if(++count===20)entered.resolve();await slow.promise;return original(cid);};await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const first=x.s.tick();await entered.promise;await x.s.stop();slow.resolve();await first;
 let q=await x.s.nameReader.read();assert.equal(q.state,'paused');assert.equal(q.done,20);assert.equal(q.pending,3);assert.equal(x.online.size,0);assert.equal(x.owner,null);await x.s.tick();assert.equal(count,20);
 await x.s.nameReader.resume({id:q.id,batchSize:2});await x.s.tick();assert.equal((await x.s.nameReader.read()).done,22);await x.s.tick();assert.equal((await x.s.nameReader.read()).done,23);
});
test('one failed name does not drop parallel cache writes and failed-only retry touches only failures',async()=>{
 const x=await setup(20),original=x.api.getPlayer;x.api.getPlayer=async cid=>cid===5?{}:original(cid);await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();let q=await x.s.nameReader.read();assert.equal(q.done,19);assert.equal(q.failed,1);assert.equal(Object.keys(x.db[DAILY_NAME_CACHE]).length,19);x.events.length=0;x.api.getPlayer=original;await x.s.nameReader.resume({id:q.id,failedOnly:true});await x.s.tick();assert.deepEqual(x.events.filter(e=>e[0]==='read'),[['read',5]]);assert.equal((await x.s.nameReader.read()).done,20);
});
test('failed cleanup attempts every account and holds lock; restart clears old/new ownership before another batch',async()=>{
 const x=await setup(21),off=x.api.deactivate;x.api.deactivate=async cid=>{if(cid===2)throw Error('cannot close');return off(cid);};await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.tick();assert.equal((await x.s.nameReader.read()).state,'review');assert.equal(x.online.size,1);assert.deepEqual(Object.keys(x.db[DAILY_NAME_SESSIONS]),['2']);assert.equal(x.owner,'daily-interaction');assert.equal(x.events.some(e=>e[0]==='on'&&e[1]===22),false);
 x.db[DAILY_SESSION]={cid:'888',phase:'online'};x.online.set(888,{credential_id:888,status:'online'});x.api.deactivate=off;const next=x.make();await next.recover();await next.tick();assert.equal(x.online.size,2);await next.nameReader.resume({id:x.db[DAILY_NAMES_KEY].id});assert.equal(x.online.size,0);await next.tick();assert.equal((await next.nameReader.read()).done,21);assert.equal(x.owner,null);
});
test('stop before activation prevents new logins and restores pending rows',async()=>{
 const x=await setup(20),slow=gate(),entered=gate();let calls=0;x.api.listTasks=async()=>{if(++calls===20)entered.resolve();await slow.promise;return [];};await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});const task=x.s.tick();await entered.promise;await x.s.stop();slow.resolve();await task;assert.equal(x.events.filter(e=>e[0]==='on').length,0);assert.equal((await x.s.nameReader.read()).pending,20);assert.equal(x.owner,null);
});
test('batch size validated, legacy queue resumes at default twenty, lifecycle guards see orphaned journals',async()=>{
 const x=await setup(21);for(const size of [0,-1,1.5,'oops',Number.MAX_SAFE_INTEGER+1])await assert.rejects(x.s.nameReader.start({id:x.list.id,accountIds:x.ids,batchSize:size}),/正整数/);
 await x.s.nameReader.start({id:x.list.id,accountIds:x.ids});await x.s.stop();delete x.db[DAILY_NAMES_KEY].batchSize;const next=x.make();await next.recover();await next.nameReader.resume({id:x.db[DAILY_NAMES_KEY].id});await next.tick();assert.equal((await next.nameReader.read()).done,20);
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url),{idleForUpdate}=require('../desktop/src/updater.cjs'),{assertRemovable}=require('../desktop/src/profile_removal.cjs');assert.throws(()=>idleForUpdate({dailyNameSessions:{2:{cid:'2'}}}),/每日互动/);assert.throws(()=>assertRemovable({[DAILY_NAME_SESSIONS]:{2:{cid:'2'}}}),/每日互动/);
});

