import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {createTrainingSessions,TRAINING_SESSION_KEY,TRAINING_OWNER} from '../extension/lib/training_sessions.js';
import {createTraining} from '../extension/lib/training.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const id='2422050721214595924';
function fixture(){
  const store={},calls=[],online=new Map([[99,{credential_id:99,status:'online'}]]);let held=null;
  const pokemon=new Map([1,2].map(cid=>[cid,[0,1].map(i=>({pokemon_id:String(BigInt(id)+BigInt(i)),pokedex_id:111,form:846,pokemon_name:'Rhyhorn',family_id:111,level:20,cp:1000,move_fast:233,move_charged_1:95}))]));
  const storage={get:async k=>({[k]:structuredClone(store[k])}),set:async v=>Object.assign(store,structuredClone(v))};
  const api={sessionStatus:async()=>({max_sessions:2,sessions:[...online.values()]}),listTasks:async()=>[],
    activate:async cid=>{calls.push(['activate',cid]);online.set(cid,{credential_id:cid,status:'online'});},
    deactivate:async cid=>{calls.push(['deactivate',cid]);online.delete(cid);},
    syncInventory:async()=>({stardust:1000000,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:100}],items:[{item_id:1201,count:100}]}),
    syncPokemon:async cid=>{assert.ok(online.has(cid));return {pokemon:structuredClone(pokemon.get(cid))};},
    useTrainingTM:async(cid,pid)=>{calls.push(['tm',cid,pid]);pokemon.get(cid).find(p=>p.pokemon_id===pid).move_fast=241;return {status:'SUCCESS'};}};
  const lock={acquireOperation:async v=>{if(held&&held.owner!==v.owner)throw Error('busy');held=v;},releaseOperation:async owner=>{if(held?.owner===owner)held=null;},renewOperation:async owner=>held?.owner===owner};
  const deps={api,storage,lock,loadCatalog:async()=>catalog,delay:async()=>{},getPokemon:async key=>({key,credentialId:key.split(':')[0],instanceId:key.split(':')[1],name:'Rhyhorn'})};
  return {deps,store,calls,online,pokemon,lock,get held(){return held;},sessions:createTrainingSessions(deps),runner:createTraining(deps)};
}
await test('rotation groups exact selections, uses one spare slot, and preserves existing sessions',async()=>{
  const f=fixture(),keys=[`1:${id}`,`2:${id}`,`1:${BigInt(id)+1n}`];
  const p=await f.runner.preview({keys,options:{execution:'rotation',fastTargets:[241]}});
  assert.ok(p.rows.every(r=>!r.error),JSON.stringify(p.rows));assert.deepEqual(p.rows.map(r=>r.credentialId),['1','1','2']);
  assert.deepEqual(f.calls,[['activate',1],['deactivate',1],['activate',2],['deactivate',2]]);
  f.calls.length=0;await f.runner.start({token:p.token});await f.runner.tick();
  assert.deepEqual(f.calls.map(c=>c.slice(0,2)),[['activate',1],['tm',1],['tm',1],['deactivate',1],['activate',2],['tm',2],['deactivate',2]]);
  assert.equal((await f.runner.status()).state,'done');assert.deepEqual([...f.online.keys()],[99]);assert.equal(f.held,null);
});
await test('a full session pool never evicts other accounts or activates an extra one',async()=>{
  const f=fixture();f.online.set(88,{credential_id:88,status:'online'});
  await assert.rejects(()=>f.sessions.ensure(1),e=>e.code==='TRAINING_BUSY');assert.deepEqual(f.calls,[]);
});
await test('an already online selected account is reused and never disconnected',async()=>{
  const f=fixture();f.online.set(1,{credential_id:1,status:'online'});await f.sessions.ensure(1);await f.sessions.release();assert.deepEqual(f.calls,[]);
});
await test('a lost activation response is recovered by observation, without a second activation',async()=>{
  const f=fixture(),activate=f.deps.api.activate;f.deps.api.activate=async cid=>{await activate(cid);throw Error('response lost');};
  await f.sessions.ensure(1);await createTrainingSessions(f.deps).ensure(1);await f.sessions.release();assert.deepEqual(f.calls,[['activate',1],['deactivate',1]]);
});
await test('unknown activation survives restart; explicit offline confirmation clears only the journal',async()=>{
  const f=fixture();f.deps.api.activate=async cid=>{f.calls.push(['activate',cid]);throw Error('response lost');};
  await assert.rejects(()=>f.sessions.ensure(1));assert.equal(f.store[TRAINING_SESSION_KEY].phase,'activating');
  await assert.rejects(()=>createTrainingSessions(f.deps).ensure(1));await assert.rejects(()=>f.sessions.release());
  await f.sessions.release({acknowledge:true});assert.equal(f.store[TRAINING_SESSION_KEY],null);assert.deepEqual(f.calls,[['activate',1]]);
});
await test('active external tasks and newly protected accounts prevent automatic logout',async()=>{
  const f=fixture();await f.sessions.ensure(1);f.deps.api.listTasks=async()=>[{credential_id:1,status:'running'}];
  await assert.rejects(()=>f.sessions.release(),e=>e.code==='TRAINING_BUSY');assert.equal(f.online.has(1),true);
  f.deps.api.listTasks=async()=>[];await assert.rejects(()=>createTrainingSessions({...f.deps,isProtected:async()=>true}).release());assert.equal(f.online.has(1),true);
  await f.sessions.release();assert.equal(f.online.has(1),false);
});
await test('stopping after a debit verifies it, logs out the owned account and skips the next account',async()=>{
  const f=fixture(),use=f.deps.api.useTrainingTM;f.deps.api.useTrainingTM=async(...a)=>{const out=await use(...a);await f.runner.stop();return out;};
  const p=await f.runner.preview({keys:[`1:${id}`,`2:${id}`],options:{execution:'rotation',fastTargets:[241]}});f.calls.length=0;
  await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).state,'paused');
  assert.deepEqual(f.calls.map(c=>c.slice(0,2)),[['activate',1],['tm',1],['deactivate',1]]);assert.equal((await f.runner.status()).pending,null);
});
await test('failed cleanup retains ownership and lock; another worker lock is never bypassed',async()=>{
  const f=fixture(),p=await f.runner.preview({keys:[`1:${id}`],options:{execution:'rotation',fastTargets:[241]}});
  f.deps.api.deactivate=async()=>{throw Error('offline');};await f.runner.start({token:p.token});await f.runner.tick();
  assert.equal((await f.runner.status()).state,'paused');assert.equal(f.held.owner,TRAINING_OWNER);assert.ok(await f.runner.busy());
  const before=f.calls.length;await f.lock.releaseOperation(TRAINING_OWNER);await f.lock.acquireOperation({owner:'other'});await f.runner.resume();await f.runner.tick();assert.equal(f.calls.length,before);assert.equal(f.held.owner,'other');
});
