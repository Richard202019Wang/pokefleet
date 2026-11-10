import {createAccountParallel} from '../extension/lib/account_parallel.js';
import {parseBatchTargets,allocateBatchCandy} from '../extension/lib/training_batch_targets.js';
import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {createTraining} from '../extension/lib/training.js';import {normalizeInventorySnapshot} from '../extension/lib/inventory_normalize.js';
import {applyTrainingSnapshot,replaceAccountSnapshot,getAccountSnapshot,getStoredPokemon,clearInventoryIndex} from '../extension/lib/inventory_db.js';
import {planPokemon,trainingOptions} from '../extension/lib/training_plan.js';import {rankedTrainingCandidates} from '../extension/lib/training_selection.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
test('mixed allocations use remaining pool and never multiply quantity',()=>{assert.deepEqual(allocateBatchCandy(parseBatchTargets('888,1,350\n889，2，350\n900 3 10%'),1000).map(t=>t.count),[350,350,30]);assert.throws(()=>parseBatchTargets('888,1,60%\n889,1,50%'));assert.throws(()=>parseBatchTargets('888,1,3\n888,1,4'));assert.deepEqual(allocateBatchCandy(parseBatchTargets('888,1,350'),400,100).map(t=>t.count),[300]);});
const mon=(n,{dex=112,form=849,attack=15,level=20,cp=1000,...rest}={})=>({pokemon_id:String(2422050721214595924n+BigInt(n)),pokedex_id:dex,form,family_id:111,pokemon_name:dex===111?'Rhyhorn':dex===112?'Rhydon':'Rhyperior',level,cp,individual_attack:attack,individual_defense:14,individual_stamina:13,move_fast:233,move_charged_1:95,...rest});
const selection={accountIds:['1'],speciesId:111,form:null,policy:'attack',perAccount:2,preferAdvanced:true,excludedKeys:[]};
const goal={execution:'rotation',evolve:'target',targetDex:464,targetForm:852,power:'level',targetLevel:22,fastTargets:[297],secondUnlockedOnly:true};
function fixture(input={1:[mon(1),mon(2,{attack:14})]}){
 const store={},calls=[],online=new Set(),mons=new Map(Object.entries(input).map(([k,v])=>[Number(k),structuredClone(v)])),invs=new Map();let owner,missing=null,uncertain=false;
 for(const cid of mons.keys())invs.set(cid,{stardust:1e6,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:1000}],items:[{item_id:1106,count:20},{item_id:1201,count:20},{item_id:1202,count:20}]});
 const snapshot=cid=>normalizeInventorySnapshot({credential:{id:cid,label:'Account '+cid},pokemon:{pokemon:mons.get(Number(cid))},inventory:invs.get(Number(cid)),player:{level:70}});
 const find=(cid,id)=>mons.get(cid).find(m=>m.pokemon_id===id),api={
  sessionStatus:async()=>({max_sessions:1,sessions:[...online].map(credential_id=>({credential_id,status:'online'}))}),listTasks:async()=>[],
  activate:async cid=>{calls.push(['login',cid]);online.add(cid);},deactivate:async cid=>{calls.push(['logout',cid]);online.delete(cid);},
  syncInventory:async cid=>structuredClone(invs.get(cid)),syncPokemon:async cid=>{calls.push(['read',cid]);return {pokemon:structuredClone(mons.get(cid))};},
  powerUpPreview:async(cid,id,cp)=>{const m=find(cid,id);assert.ok(m,'power preview uses existing ID');assert.equal(cp,m.cp);calls.push(['powerPreview',cid,id,m.pokedex_id]);return {cost_table:Array.from({length:(50-m.level)*2},(_,i)=>({number_of_upgrades:i+1,total_stardust_cost:(i+1)*1000,total_candy_cost:(i+1)*2,total_xl_candy_cost:0}))};},
  evolvePokemon:async(cid,id,b)=>{calls.push(['evolve',cid,id,b.target_dex_id]);if(id===missing){mons.set(cid,mons.get(cid).filter(m=>m.pokemon_id!==id));throw Object.assign(Error('not found'),{status:404});}if(uncertain)throw Error('lost response');const m=find(cid,id);assert.ok(m);m.pokemon_id=String(BigInt(id)+100n);m.pokedex_id=b.target_dex_id;m.form=b.target_form;m.cp+=500;m.pokemon_name='Rhyperior';m.move_fast=241;invs.get(cid).candy[0].candy-=b.candy_cost;if(b.item_required)invs.get(cid).items.find(i=>i.item_id===b.item_required).count-=b.item_count||1;return {status:'SUCCESS',evolved_pokemon:{pokemon_id:m.pokemon_id}};},
  powerUpPokemon:async(cid,id,n,cp)=>{const m=find(cid,id);assert.equal(cp,m.cp);calls.push(['power',cid,id]);m.level+=n/2;m.cp+=n*10;invs.get(cid).candy[0].candy-=n*2;invs.get(cid).stardust-=n*1000;return {status:'SUCCESS'};},
  useRareCandy:async(cid,dex,count,itemId)=>{calls.push(['candy',cid,dex,count,itemId]);const inv=invs.get(cid);inv.items.find(i=>i.item_id===itemId).count-=count;inv.candy[0][itemId===1302?'xl_candy':'candy']+=count;return {status:'SUCCESS'};},
  useTrainingTM:async(cid,id,item,options)=>{const m=find(cid,id);calls.push(['tm',cid,id,item]);m[item===1201?'move_fast':options.secondSlot?'move_charged_2':'move_charged_1']=item===1201?233:32;invs.get(cid).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};}
 };
 const deps={api,storage:{get:async key=>({[key]:structuredClone(store[key])}),set:async v=>Object.assign(store,structuredClone(v))},lock:{acquireOperation:async x=>owner=x.owner,renewOperation:async x=>x===owner,releaseOperation:async()=>owner=null},getPokemon:getStoredPokemon,saveSnapshot:async()=>{},loadCatalog:async()=>catalog,loadMaxReference:async()=>reference,delay:async()=>{}};
 return {runner:createTraining(deps),deps,store,calls,mons,invs,snapshot,online,reject:id=>missing=id,uncertain:()=>uncertain=true};
}

const reference=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/max-reference.json',import.meta.url)));
const smart=(overrides={})=>({smart:{type:'ground',targetLevel:40,overflow:true,...overrides},regular:{enabled:true,mode:'all',budget:10000},xl:{enabled:false}});
function prep(){const f=fixture({1:[mon(1,{bread_mode:1})],2:[mon(2,{bread_mode:1})]});for(const inv of f.invs.values()){inv.candy[0].candy=0;inv.items.push({item_id:1301,count:300},{item_id:1302,count:50});}return f;}
async function go(f,config){await f.runner.queue({selection:{...selection,accountIds:['1','2']},options:{execution:'rotation',power:'keep'},smart:config});await f.runner.tick();return f.runner.status();}
const explicit=(goals=[])=>({smart:{continueTraining:goals.length>0,batch:{text:'112, 2, 100',goals}},regular:{enabled:true,mode:'fixed',amount:1,reserve:10,budget:10000,accountCap:10000},xl:{enabled:false}});
test('explicit per-account allocation survives lost response without double giving',async()=>{const f=prep(),old=f.deps.api.useRareCandy;f.deps.api.useRareCandy=async(...a)=>{await old(...a);throw Error('response lost');};const j=await go(f,explicit());assert.equal(j.state,'done');assert.deepEqual(f.calls.filter(c=>c[0]==='candy').map(c=>c[3]),[100,100]);});
test('explicit gift then evolve and power; blocked evolution never powers',async()=>{const f=prep();f.invs.get(2).items.find(i=>i.item_id===1106).count=0;const goals=[{selection:{...selection,speciesId:112,perAccount:1},options:{...goal,fastTargets:[233]}}];const config=explicit(goals);config.smart.batch.text='112, 1, 200';const j=await go(f,config);assert.equal(j.state,'done',JSON.stringify({pending:j.pending,log:j.log,calls:f.calls}));assert.ok(f.calls.some(c=>c[0]==='power'&&c[1]===1));assert.ok(!f.calls.some(c=>c[0]==='power'&&c[1]===2));assert.equal(f.calls.filter(c=>c[0]==='candy').length,2);});

test('insufficient fixed allocation gives available stock after reserve',async()=>{const f=prep(),config=explicit();config.smart.batch.text='112, 1, 999';await go(f,config);assert.deepEqual(f.calls.filter(c=>c[0]==='candy').map(c=>c[3]),[290,290]);});


test('short stock goes to earlier rows after reserve',()=>{
 const rows=parseBatchTargets('888,1,250\n889,2,250\n900,1,100');
 assert.deepEqual(allocateBatchCandy(rows,320,20).map(r=>r.count),[250,50,0]);
 assert.deepEqual(allocateBatchCandy(rows,200).map(r=>r.count),[200,0,0]);
 assert.deepEqual(allocateBatchCandy(rows,20,20).map(r=>r.count),[0,0,0]);
});
test('pause acknowledges a pending candy request and prevents the next account',async()=>{
 const f=prep(),original=f.deps.api.useRareCandy;let release,entered;
 const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 f.deps.api.useRareCandy=async(...a)=>{entered();await gate;return original(...a);};
 await f.runner.queue({selection:{...selection,accountIds:['1','2']},options:{execution:'rotation',power:'keep'},smart:explicit()});
 const running=f.runner.tick();await ready;
 const stopped=await f.runner.stop();assert.equal(stopped.pausePending,true);assert.match(stopped.message,/暂停已收到/);
 release();await running;const final=await f.runner.status();assert.equal(final.state,'paused');assert.equal(final.pausePending,false);
 assert.equal(f.calls.filter(c=>c[0]==='candy').length,1);
});

test('both candy kinds exhaust actual stock and are confirmed separately',async()=>{
 const f=prep(),config=explicit();config.regular.reserve=0;config.xl={...config.regular};config.smart.batch.useAll=true;
 const j=await go(f,config);assert.equal(j.state,'done');
 for(const cid of [1,2]){assert.deepEqual(f.calls.filter(c=>c[0]==='candy'&&c[1]===cid).map(c=>[c[4],c[3]]),[[1301,300],[1302,50]]);assert.equal(f.invs.get(cid).items.find(i=>i.item_id===1301).count,0);assert.equal(f.invs.get(cid).items.find(i=>i.item_id===1302).count,0);}
});
test('use all keeps the reserve for each candy kind',async()=>{
 const f=prep(),config=explicit();config.xl={...config.regular};config.smart.batch.useAll=true;
 await go(f,config);for(const inv of f.invs.values())for(const id of [1301,1302])assert.equal(inv.items.find(i=>i.item_id===id).count,10);
});

test('combined candy + level 40 + fast and charged moves without evolution',async()=>{
 const f=prep();const config=explicit([{selection:{...selection,speciesId:112,perAccount:1,preferAdvanced:false},options:{execution:'rotation',evolve:'keep',power:'level',targetLevel:40,fastTargets:[233],chargedTargets:[32],partial:true}}]);
 const j=await go(f,config);assert.equal(j.state,'done');for(const cid of [1,2]){assert.equal(f.mons.get(cid)[0].level,40);assert.equal(f.mons.get(cid)[0].move_fast,233);assert.equal(f.mons.get(cid)[0].move_charged_1,32);const actions=f.calls.filter(c=>c[1]===cid&&['candy','power','tm','evolve'].includes(c[0])).map(c=>c[0]);assert.deepEqual(actions,['candy','power','tm']);}
});
test('a consumed TM that repeats the current move is a debit, not target attainment',async()=>{
 const f=prep();f.deps.api.useTrainingTM=async(cid,id,item)=>{f.calls.push(['tm',cid,id,item]);f.invs.get(cid).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};};
 const config=explicit([{selection:{...selection,speciesId:112,perAccount:1,preferAdvanced:false},options:{execution:'rotation',evolve:'keep',power:'keep',chargedTargets:[32],maxCharged:2}}]);const j=await go(f,config);
 assert.equal(j.state,'done');assert.equal(j.pending,null);assert.equal(f.calls.filter(c=>c[0]==='tm').length,4);assert.ok(j.goalReports.every(r=>r.attained===0));assert.ok(j.rows.filter(r=>!r.smartAction).every(r=>r.state==='partial'));
});
