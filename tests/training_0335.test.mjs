import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {planPokemon,trainingOptions,selectPower,tmStep,moveLabel} from '../extension/lib/training_plan.js';
import {createTraining,TRAINING_KEY} from '../extension/lib/training.js';
import {LpmApi,assertPokemonInstance} from '../extension/lib/api.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const id='2422050721214595924',cid='4888';
const row={key:`${cid}:${id}`,credentialId:cid,instanceId:id,speciesId:111,form:846,name:'Rhyhorn',level:20,cp:1000,moveFast:233,moveCharged1:95,moveCharged2:null,familyId:111};
const resources={dust:1000000,candy:1000,xl:1000,items:{1106:1,1201:20,1202:20,1203:2,1204:2},playerLevel:70};
const table=[1,2,3,4].map((n)=>({number_of_upgrades:n,pokemon_level:20+Math.round(n/2),pokemon_cp:1000+n*20,total_stardust_cost:n*2500,total_candy_cost:n*2,total_xl_candy_cost:0}));
await test('move IDs map to actual names and arbitrary uint64 IDs remain exact',()=>{
  assert.match(moveLabel(catalog,241),/Rock Smash/);assert.match(moveLabel(catalog,379),/Breaking Swipe/);
  assertPokemonInstance(id);assert.throws(()=>assertPokemonInstance(Number(id)));assert.throws(()=>assertPokemonInstance('18446744073709551616'));
});
await test('reserve evolution cost before calculating affordable power level',()=>{
  const p=planPokemon(catalog,row,{...resources,candy:128},{evolve:'target',targetDex:464,targetForm:852,power:'max'},table);
  assert.equal(p.path.length,2);assert.equal(p.cost.candy,127);assert.equal(p.target.level,20.5);assert.equal(p.target.speciesId,464);
  assert.equal(p.cost.items[1106],1);
});
await test('no partial option skips impossible specified level before evolving',()=>{
  assert.throws(()=>planPokemon(catalog,row,{...resources,candy:125},{evolve:'target',targetDex:464,power:'level',targetLevel:22},table),/糖果/);
});
await test('random, special and multi-branch evolution are not silently selected',()=>{
  const eevee={...row,speciesId:133,form:1092};
  assert.throws(()=>planPokemon(catalog,eevee,resources,{evolve:'highest'}),/多个/);
  assert.throws(()=>planPokemon(catalog,eevee,resources,{evolve:'target',targetDex:134}),/随机/);
  assert.throws(()=>planPokemon(catalog,eevee,resources,{evolve:'target',targetDex:196}),/条件/);
  assert.throws(()=>planPokemon(catalog,{...row,costume:1},resources,{evolve:'target',targetDex:112}),/装扮/);
});
await test('server upgrade count yields half levels despite rounded level field',()=>{
  const p=selectPower(catalog,row,resources,trainingOptions({power:'level',targetLevel:20.5}),table);assert.equal(p.upgrades,1);assert.equal(p.level,20.5);
  assert.throws(()=>selectPower(catalog,row,resources,trainingOptions({power:'max'}),[table[1]]),/费用表/);
});
await test('XL opt-in, budgets and reserves limit strengthening',()=>{
  const t=[{...table[0],total_xl_candy_cost:10}],r={...row,level:40};
  assert.equal(selectPower(catalog,r,resources,trainingOptions({power:'max'}),t).upgrades,0);
  assert.equal(selectPower(catalog,r,resources,trainingOptions({power:'max',allowXL:true}),t).upgrades,1);
  assert.equal(selectPower(catalog,row,resources,trainingOptions({power:'max',dustBudget:4999}),table).upgrades,1);
  assert.equal(selectPower(catalog,row,{...resources,candy:12},trainingOptions({power:'max',candyReserve:10}),table).upgrades,1);
});
await test('TM preserves matched moves, gates unavailable targets and unlocked slot',()=>{
  assert.equal(tmStep(catalog,row,trainingOptions({fastTargets:[233]}),{},resources.items),null);
  assert.throws(()=>tmStep(catalog,row,trainingOptions({fastTargets:[999]}),{},resources.items),/技能池/);
  assert.throws(()=>tmStep(catalog,row,trainingOptions({secondTargets:[95]}),{},resources.items),/未解锁/);
  const second={...row,moveCharged2:126};
  assert.throws(()=>tmStep(catalog,second,trainingOptions({secondTargets:[95]}),{},resources.items),/另一槽/);
  assert.equal(tmStep(catalog,second,trainingOptions({secondTargets:[127]}),{charged:0},resources.items).slot,'second');
});
await test('TM caps and reserves stop without further debit',()=>{
  assert.throws(()=>tmStep(catalog,row,trainingOptions({fastTargets:[241],maxFast:2}),{fast:2},resources.items),/上限/);
  assert.throws(()=>tmStep(catalog,row,trainingOptions({fastTargets:[241],fastReserve:20}),{fast:0},resources.items),/保留/);
});
function fixture({mons=1}={}){
  const store={},calls=[];let held=null,fail=null,tasks=[];
  const inv={stardust:1000000,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:1000}],items:Object.entries(resources.items).map(([item_id,count])=>({item_id:Number(item_id),count}))};
  const raw=Array.from({length:mons},(_,i)=>({pokemon_id:String(BigInt(id)+BigInt(i)),pokedex_id:111,form:846,pokemon_name:'Rhyhorn',level:20,cp:1000,move_fast:233,move_charged_1:95,family_id:111}));
  const api={sessionStatus:async()=>({sessions:[{credential_id:Number(cid),status:'online'}]}),listTasks:async()=>tasks,
    syncInventory:async()=>structuredClone(inv),syncPokemon:async()=>({pokemon:structuredClone(raw)}),powerUpPreview:async()=>({cost_table:table}),
    useTrainingTM:async(c,p,item,options)=>{calls.push(['tm',c,p,item,options]);if(fail)throw fail;const m=raw.find(m=>m.pokemon_id===p);if(item===1201||item===1203)m.move_fast=options.targetMove||241;else if(options.secondSlot)m.move_charged_2=options.targetMove||127;else m.move_charged_1=options.targetMove||127;inv.items.find(x=>x.item_id===item).count--;return {status:'SUCCESS'};},
    evolvePokemon:async(c,p,b)=>{calls.push(['evolve',b.target_dex_id]);const m=raw.find(m=>m.pokemon_id===p);m.pokedex_id=b.target_dex_id;m.form=b.target_form;m.cp+=100;inv.candy[0].candy-=b.candy_cost;return {status:'SUCCESS'};},
    powerUpPokemon:async(c,p,n)=>{calls.push(['power',n]);const m=raw.find(m=>m.pokemon_id===p);m.level+=n/2;m.cp+=n*20;inv.candy[0].candy-=n*2;inv.stardust-=n*2500;return {status:'SUCCESS'};}
  };
  const storage={get:async k=>({[k]:structuredClone(store[k])}),set:async v=>Object.assign(store,structuredClone(v))};
  const lock={acquireOperation:async l=>{if(held&&held.owner!==l.owner)throw Error('其他作业正在运行');held=l;},renewOperation:async owner=>held?.owner===owner,releaseOperation:async owner=>{if(held?.owner===owner)held=null;}};
  const deps={api,storage,lock,loadCatalog:async()=>catalog,getPokemon:async key=>({...row,key,instanceId:key.split(':')[1]}),delay:async()=>{}};
  const runner=createTraining(deps);
  return {runner,deps,store,calls,raw,inv,setFail:e=>{fail=e;},setTasks:t=>{tasks=t;},setLock:()=>{held={owner:'fleet'};},clearLock:()=>{held=null;}};
}
await test('live plan executes one TM, reads result and stops; duplicate start rejected',async()=>{
  const f=fixture(),p=await f.runner.preview({keys:[row.key],options:{fastTargets:[241]}});
  assert.equal(p.rows[0].error,undefined);await f.runner.start({token:p.token});await assert.rejects(()=>f.runner.start({token:p.token}));await f.runner.tick();
  const j=await f.runner.status();assert.equal(j.state,'done');assert.equal(j.rows[0].state,'done');assert.equal(f.calls.length,1);assert.equal(f.calls[0][2],id);
});
await test('evolution precedes power-up and preserves reserved family resources',async()=>{
  const f=fixture(),p=await f.runner.preview({keys:[row.key],options:{evolve:'target',targetDex:464,targetForm:852,power:'level',targetLevel:21}});
  assert.equal(p.rows[0].error,undefined);await f.runner.start({token:p.token});await f.runner.tick();
  assert.deepEqual(f.calls.map(x=>x[0]),['evolve','evolve','power']);assert.equal((await f.runner.status()).rows[0].state,'done');
});
await test('batch preview reserves shared family candy in selection order',async()=>{
  const f=fixture({mons:2});f.inv.candy[0].candy=25;
  const p=await f.runner.preview({keys:f.raw.map(m=>cid+':'+m.pokemon_id),options:{evolve:'target',targetDex:112}});
  assert.equal(p.rows[0].error,undefined);assert.match(p.rows[1].error,/糖果/);
});
await test('uncertain mutation survives restart without automatic replay',async()=>{
  const f=fixture();f.setFail(new Error('connection lost'));const p=await f.runner.preview({keys:[row.key],options:{fastTargets:[241]}});
  await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).state,'review');assert.equal(f.calls.length,1);
  const restarted=createTraining(f.deps);await restarted.recover();await restarted.tick();await assert.rejects(()=>restarted.resume());assert.equal(f.calls.length,1);
  await restarted.reconcile();const j=await restarted.status();assert.ok(j.pending.checkedAt);await restarted.closeReviewed({acknowledge:true});assert.equal((await restarted.status()).state,'closed');assert.equal(f.calls.length,1);
});
await test('lost response but observed change completes without replay',async()=>{
  const f=fixture();const use=f.deps.api.useTrainingTM;f.deps.api.useTrainingTM=async(...a)=>{await use(...a);throw Error('response lost');};
  const p=await f.runner.preview({keys:[row.key],options:{fastTargets:[241]}});await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).rows[0].state,'done');assert.equal(f.calls.length,1);
});
await test('wait for other work; verify live fingerprint before any debit',async()=>{
  const f=fixture(),p=await f.runner.preview({keys:[row.key],options:{fastTargets:[241]}});await f.runner.start({token:p.token});f.setLock();await f.runner.tick();assert.equal((await f.runner.status()).state,'waiting');assert.equal(f.calls.length,0);
  f.clearLock();f.raw[0].cp++;await f.runner.tick();assert.equal((await f.runner.status()).rows[0].state,'failed');assert.equal(f.calls.length,0);
});
await test('stop persists across restart; queued jobs never auto resume',async()=>{
  const f=fixture(),p=await f.runner.preview({keys:[row.key],options:{fastTargets:[241]}});await f.runner.start({token:p.token});await f.runner.stop();await createTraining(f.deps).tick();assert.equal(f.calls.length,0);assert.equal(f.store[TRAINING_KEY].state,'paused');
});
await test('verified API contract uses exact strings and disables auth replay',async()=>{
  const api=new LpmApi(),calls=[];api.request=(path,options)=>{calls.push({path,...options});return Promise.resolve({});};
  await api.powerUpPreview(4888,id,1000);await api.powerUpPokemon(4888,id,2,1000);await api.evolvePokemon(4888,id,{target_dex_id:464,target_form:852,item_required:1106});await api.useTrainingTM(4888,id,1204,{secondSlot:true,targetMove:127});
  assert.deepEqual(calls[1].body,{pokemon_id:id,number_of_upgrades:2,current_cp:1000});assert.deepEqual(calls[3].body,{pokemon_id:id,item_id:1204,reroll_unlocked_move:true,target_move:127});assert.ok(calls.every(c=>c.noAuthRetry&&c.credentialId===4888));
});

test('consecutive acknowledged evolutions and power use returned specimens without extra reads',async()=>{
  const f=fixture(),api=f.deps.api;
  let boxes=0,bags=0,clock=100000;
  const runner=createTraining({...f.deps,now:()=>clock});
  for(const method of ['syncPokemon','syncInventory','evolvePokemon','powerUpPokemon']){
    const original=api[method];
    api[method]=async(...args)=>{
      const result=await original(...args);
      if(method==='syncPokemon'){boxes++;return result;}
      if(method==='syncInventory'){bags++;return result;}
      clock+=12000; // LPM returns a complete result after the snapshot TTL.
      return {...result,pokemon:structuredClone(f.raw[0])};
    };
  }
  const preview=await runner.preview({keys:[row.key],options:{evolve:'target',targetDex:464,targetForm:852,power:'level',targetLevel:21}});
  await runner.start({token:preview.token});boxes=0;bags=0;
  await runner.tick();
  assert.deepEqual(f.calls.map(c=>c[0]),['evolve','evolve','power']);
  assert.equal((await runner.status()).rows[0].state,'done');
  assert.deepEqual([bags,boxes],[1,1]);
});
