import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {createTraining} from '../extension/lib/training.js';import {normalizeInventorySnapshot} from '../extension/lib/inventory_normalize.js';
import {applyTrainingSnapshot,replaceAccountSnapshot,getAccountSnapshot,getStoredPokemon,clearInventoryIndex} from '../extension/lib/inventory_db.js';
import {planPokemon,trainingOptions} from '../extension/lib/training_plan.js';import {rankedTrainingCandidates} from '../extension/lib/training_selection.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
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
  evolvePokemon:async(cid,id,b)=>{calls.push(['evolve',cid,id,b.target_dex_id]);if(id===missing){mons.set(cid,mons.get(cid).filter(m=>m.pokemon_id!==id));throw Object.assign(Error('not found'),{status:404});}if(uncertain)throw Error('lost response');const m=find(cid,id);assert.ok(m);m.pokemon_id=String(BigInt(id)+100n);m.pokedex_id=b.target_dex_id;m.form=b.target_form;m.cp+=500;m.pokemon_name='Rhyperior';m.move_fast=241;invs.get(cid).candy[0].candy-=b.candy_cost;return {status:'SUCCESS',evolved_pokemon:{pokemon_id:m.pokemon_id}};},
  powerUpPokemon:async(cid,id,n,cp)=>{const m=find(cid,id);assert.equal(cp,m.cp);calls.push(['power',cid,id]);m.level+=n/2;m.cp+=n*10;invs.get(cid).candy[0].candy-=n*2;invs.get(cid).stardust-=n*1000;return {status:'SUCCESS'};},
  useTrainingTM:async(cid,id,item,options)=>{const m=find(cid,id);calls.push(['tm',cid,id,item]);m[item===1201?'move_fast':options.secondSlot?'move_charged_2':'move_charged_1']=item===1201?297:32;invs.get(cid).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};}
 };
 const deps={api,storage:{get:async key=>({[key]:structuredClone(store[key])}),set:async v=>Object.assign(store,structuredClone(v))},lock:{acquireOperation:async x=>owner=x.owner,renewOperation:async x=>x===owner,releaseOperation:async()=>owner=null},getPokemon:getStoredPokemon,saveSnapshot:applyTrainingSnapshot,loadCatalog:async()=>catalog,delay:async()=>{}};
 return {runner:createTraining(deps),deps,store,calls,mons,invs,snapshot,online,reject:id=>missing=id,uncertain:()=>uncertain=true};
}
const writes=f=>f.calls.filter(c=>['evolve','power','tm'].includes(c[0]));
async function run(f,s=selection,o=goal){await f.runner.queue({selection:s,options:o});await f.runner.tick();return f.runner.status();}

test('auto evolve forces one evolution only, ignores stale power/TM goals, permits JJH and skips protected',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846,is_shiny:true}),mon(2,{dex:111,form:846,is_dynamax:true}),mon(3,{dex:111,form:846,attack:10})]});
 f.deps.api.getPlayer=async()=>({level:70});
 const j=await run(f,{...selection,autoEvolve:true,perAccount:99,policy:'all'},goal);
 assert.equal(j.state,'done',j.message);assert.equal(j.completed['1'],1);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);assert.equal(writes(f)[0][2],mon(2).pokemon_id);assert.equal(writes(f)[0][3],112);
});
test('no affordable evolution skips account without consuming resources',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]});f.deps.api.getPlayer=async()=>({level:70});f.invs.get(1).candy[0].candy=0;
 const j=await run(f,{...selection,autoEvolve:true},goal);assert.equal(j.state,'done');assert.equal(writes(f).length,0);assert.match(j.accountResults[0].reason,/无符合/);
});
test('current buddy is excluded even when inventory lacks buddy flag',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846}),mon(2,{dex:111,form:846,attack:10})]});f.deps.api.getPlayer=async()=>({level:70,buddy_pokemon:{id:mon(1).pokemon_id}});
 const j=await run(f,{...selection,autoEvolve:true},goal);assert.equal(j.completed['1'],1);assert.equal(writes(f)[0][2],mon(2).pokemon_id);
});
import {autoEvolutionCandidates,autoEvolveProtected} from '../extension/lib/auto_evolve.js';
test('sort by candy ascending, IV descending, then CP descending; reject items and protections',()=>{
 const c={...catalog,pokemon:{1:{name:'A'},2:{name:'B'},3:{name:'C'},4:{name:'D'}},branches:{1:[{target_dex_id:4,candy_cost:12}],2:[{target_dex_id:4,candy_cost:25}],3:[{target_dex_id:4,candy_cost:1,item_required:1101}]}};
 const rows=[{key:'a',speciesId:1,iv:80,cp:500},{key:'b',speciesId:1,iv:90,cp:400},{key:'c',speciesId:1,iv:90,cp:600,dynamax:1},{key:'d',speciesId:2,iv:99,cp:5000},{key:'e',speciesId:3,iv:99,cp:9000}].map(r=>({...r,instanceId:r.key,form:0,level:10}));
 const ranked=autoEvolutionCandidates(rows,c,()=>({dust:9999,candy:100,xl:0,items:{1101:1},playerLevel:40}));assert.deepEqual(ranked.map(r=>r.key),['c','b','a','d']);
 for(const field of ['shiny','lucky','favorite','buddy','gigantamax'])assert.equal(autoEvolveProtected({...rows[0],[field]:1},c),true);
 assert.equal(autoEvolveProtected({...rows[0],iv:100},c),true);
});
