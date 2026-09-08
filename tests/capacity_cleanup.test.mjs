import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capacityCandidates, capacitySettings } from '../extension/lib/inventory_capacity.js';
import { effectiveAccountHealth } from '../extension/lib/inventory_normalize.js';
import { createCapacityCleanup, readCleanupCapacity } from '../extension/lib/capacity_cleanup.js';

const rows = [1,2,3].map((id,i) => ({ credentialId:String(id), label:'QA '+id, pokemonCount:[799,800,1000][i], maxPokemonStorage:1000, itemCount:[90,99,100][i], maxItemStorage:100, itemCountReliable:id!==3, capturedAt:Date.now() }));
await test('independent thresholds, exact boundary and reliable totals', () => {
  assert.deepEqual(capacityCandidates(rows,{kind:'pokemon',threshold:80}).map(a=>a.credentialId),['3','2']);
  assert.deepEqual(capacityCandidates(rows,{kind:'item',threshold:95}).map(a=>a.credentialId),['2']);
  assert.equal(effectiveAccountHealth(rows[0],{pokemon:80,item:95}),'healthy');
  assert.equal(effectiveAccountHealth(rows[1],{pokemon:80,item:100}),'near-full');
  for(const threshold of ['',0,101,NaN])assert.throws(()=>capacitySettings({pokemon:threshold}));
});
const data={},calls=[],sessions=[],tasks=[];
const config={filter:'QA keep shiny',limit:4};
let busy=null, protectedIds=new Set();
const presets={listPresetsMap:async()=>({box:{name:'Box rule',taskType:'box_cleanup',config},item:{name:'Item rule',taskType:'item_cleanup',config:{keep:50}}}),readPresetPage:async id=>id==='saved'?{presets:{saved:{taskType:'box_cleanup',name:'Saved Box',config:{keepShiny:true}}}}:null};
const runner=createCapacityCleanup({storage:{get:async k=>({[k]:structuredClone(data[k])}),set:async v=>Object.assign(data,structuredClone(v))},getAccounts:async()=>rows,presets,
  api:{listCredentials:async()=>[1,2,3].map(id=>({id})),sessionStatus:async()=>({sessions}),listTasks:async()=>tasks},
  keep:{refreshFromCredentials:async()=>{},protectedIds:async()=>protectedIds},fleet:{startFleet:async cfg=>{calls.push(cfg);return {id:'QA'};},getRawFleet:async()=>null},lock:{currentOperation:async()=>busy},restoreToken:async()=>{}});
const request={ids:[2],filters:{kind:'pokemon',threshold:80},presetId:'box'};
await test('preview pins explicit configuration, no dispatch and no preset fallback',async()=>{
  const p=await runner.preview(request);assert.equal(calls.length,0);
  config.limit=9;await runner.start({token:p.token});
  assert.equal(calls[0].bundleConfigs.box_cleanup.limit,4);
  assert.deepEqual(calls[0].poolIds,[2]);assert.equal(calls[0].candy.enabled,false);
  assert.deepEqual(calls[0].taskTypes,['box_cleanup']);assert.equal(calls[0].taskAttempts,1);
  await assert.rejects(()=>runner.start({token:p.token}),/失效/);
  await assert.rejects(()=>runner.preview({...request,presetId:'item'}),/清理任务/);
  await assert.rejects(()=>runner.preview({...request,presetPageId:'missing'}),/不存在/);
  await assert.rejects(()=>runner.preview({...request,ids:[1]}),/名单/);
  const saved=await runner.preview({...request,presetPageId:'saved',presetId:'saved'});assert.deepEqual(saved.config,{keepShiny:true});
});
await test('live ownership and active task gates leave unrelated accounts untouched',async()=>{
  const p=await runner.preview(request);busy={label:'Group running'};await assert.rejects(()=>runner.start({token:p.token}),/Group running/);busy=null;
  protectedIds=new Set([2]);await assert.rejects(()=>runner.start({token:p.token}),/保留/);protectedIds=new Set();
  sessions.push({credential_id:1,status:'online'});await assert.rejects(()=>runner.start({token:p.token}),/名单外/);sessions.length=0;
  tasks.push({credential_id:2,status:'running'});await assert.rejects(()=>runner.start({token:p.token}),/运行中/);tasks.length=0;
  assert.equal(calls.length,1);
});
await test('fresh read skips capacity that recovered and unknown item count',async()=>{
  const api={getPlayer:async()=>({pokemon_count:20,max_pokemon_storage:100,max_item_storage:100}),syncPokemon:async()=>({pokemon:[]}),syncInventory:async()=>({items:[]})};
  let saved=0;
  assert.equal((await readCleanupCapacity(api,{id:2},{kind:'pokemon',threshold:80},async()=>saved++)).allowed,false);
  assert.equal((await readCleanupCapacity(api,{id:2},{kind:'item',threshold:80},async()=>saved++)).allowed,false);
  api.getPlayer=async()=>({pokemon_count:80,max_pokemon_storage:100});
  assert.equal((await readCleanupCapacity(api,{id:2},{kind:'pokemon',threshold:80},async()=>saved++)).allowed,true);
  assert.equal(saved,3);
});
