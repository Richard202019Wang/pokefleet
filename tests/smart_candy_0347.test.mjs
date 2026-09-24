import assert from 'node:assert/strict';
import {test} from 'node:test';
import {smartCandyOptions,planSmartCandy} from '../extension/lib/smart_candy.js';
import {normalizeCandyConfig,createBatchCandy} from '../extension/lib/fleet_candy.js';

// Synthetic game data keeps priority/resource assertions independent of live rankings.
const catalog={pokemon:{1:{family:10,name:'Dual'},2:{family:20,name:'Water'},3:{family:10,name:'Flying'}},rules:{},moves:{11:{proto:'FIRE'},12:{proto:'FLYING'},13:{proto:'WATER'}},upgrades:{xlCandyMinPokemonLevel:40,candyCost:Array(50).fill(10),xlCandyCost:Array(20).fill(5),purifiedCandyMultiplier:1}};
const reference={version:'test',assumptions:'test',compatible:[1,2,3],mons:{
 '1:0':{dex:1,form:0,attack:300,types:['fire','flying'],quick:[{proto:'FIRE',type:'fire'},{proto:'FLYING',type:'flying'}]},
 '2:0':{dex:2,form:0,attack:250,types:['water'],quick:[{proto:'WATER',type:'water'}]},
 '3:0':{dex:3,form:0,attack:200,types:['flying'],quick:[{proto:'FLYING',type:'flying'}]}
}};
const rows=[1,2,3].map(dex=>({key:'1:'+dex,speciesId:dex,form:0,familyId:catalog.pokemon[dex].family,dynamax:1,gigantamax:0,shadow:0,shiny:0,level:39,cp:1000,attackIv:15,moveFast:dex===2?13:12}));
const run=(types,overrides={})=>planSmartCandy({catalog,reference,rows,inventory:{candy:[{family_id:10,candy:0,xl_candy:0},{family_id:20,candy:0,xl_candy:0}]},config:{type:'custom',types,minPercent:0,overflow:false},amounts:{regular:30,xl:0},...overrides});

test('legacy auto/single modes remain valid and custom list preserves order without duplicates',()=>{
 assert.deepEqual(smartCandyOptions({type:'fire'}).types,['fire']);
 assert.equal(smartCandyOptions({}).type,'auto');
 assert.deepEqual(smartCandyOptions({type:'custom',types:['water','fire','water']}).types,['water','fire']);
 assert.throws(()=>smartCandyOptions({type:'custom',types:[]}),/至少选择/);
 assert.throws(()=>smartCandyOptions({type:'custom',types:['unknown']}),/有效/);
 assert.deepEqual(normalizeCandyConfig({strategy:'smart',smart:{type:'custom',types:['water','fire']}}).smart.types,['water','fire']);
});
test('manual priority beats attack score; reversing order changes who receives scarce candy',()=>{
 const waterFirst=run(['water','fire']),fireFirst=run(['fire','water']);
 assert.deepEqual(waterFirst.actions.map(a=>[a.familyId,a.count]),[[20,20],[10,10]]);
 assert.deepEqual(fireFirst.actions.map(a=>[a.familyId,a.count]),[[10,20],[20,10]]);
 assert.deepEqual(waterFirst.candidates.map(c=>c.type),['water','fire']);
});
test('a specimen only fills one type; later type selects its next available specimen',()=>{
 const p=run(['fire','flying']);
 assert.deepEqual(p.candidates.map(c=>c.mon.speciesId),[1,3]);
 assert.equal(new Set(p.candidates.map(c=>c.mon.key)).size,2);
});
test('later priority sharing first family cannot consume middle priority budget',()=>{
 const p=run(['fire','water','flying']);
 assert.deepEqual(p.actions.map(a=>[a.familyId,a.count]),[[10,20],[20,10]]);
});
test('XL independently obeys same priority and existing family balance is consumed once',()=>{
 const p=run(['fire','water','flying'],{rows:rows.map(r=>({...r,level:40})),config:{type:'custom',types:['fire','water','flying'],minPercent:0,targetLevel:41,overflow:false},amounts:{regular:100,xl:15}});
 assert.deepEqual(p.actions.map(a=>[a.itemId,a.familyId,a.count]),[[1302,10,10],[1302,20,5]]);
 const q=run(['fire','water','flying'],{inventory:{candy:[{family_id:10,candy:25,xl_candy:0},{family_id:20,candy:0,xl_candy:0}]}});
 assert.deepEqual(q.actions.map(a=>[a.familyId,a.count]),[[20,20],[10,10]]);
});
test('overflow waits until all selected gaps are filled then uses explicit fallback',()=>{
 const p=run(['water','fire'],{config:{type:'custom',types:['water','fire'],minPercent:0,overflow:true,fallbackSpecies:[2]},amounts:{regular:100,xl:0}});
 assert.deepEqual(p.actions.map(a=>[a.familyId,a.count]),[[20,20],[10,20],[20,60]]);
 assert.match(p.actions[2].reason,/剩余 60/);
});
test('missing first attribute skips forward and unselected types consume nothing',()=>{
 const p=run(['ice','water']);assert.deepEqual(p.actions.map(a=>a.familyId),[20]);assert.match(p.skipped[0],/冰系/);
 assert.deepEqual(run(['water']).candidates.map(c=>c.type),['water']);
});
test('already-ready earlier attribute leaves candy available for next one',()=>{
 const p=run(['fire','water'],{rows:rows.map(r=>r.speciesId===1?{...r,level:40,moveFast:11}:r)});
 assert.equal(p.coverage.fire,1);assert.deepEqual(p.actions.map(a=>[a.familyId,a.count]),[[20,20]]);
});
test('original rotation runner honors custom order and replay protection',async()=>{
 const state={},storage={get:async k=>({[k]:structuredClone(state[k])}),set:async v=>Object.assign(state,structuredClone(v))},calls=[];
 const inv={items:[{item_id:1301,count:30}],candy:[{family_id:10,candy:0,xl_candy:0},{family_id:20,candy:0,xl_candy:0}]};
 const api={sessionStatus:async()=>({sessions:[{credential_id:1,status:'online'}]}),getPlayer:async()=>({level:70}),syncPokemon:async()=>({pokemon:rows.map(r=>({pokemon_id:String(r.speciesId),pokedex_id:r.speciesId,family_id:r.familyId,form:0,level:39,cp:1000,bread_mode:1,individual_attack:15}))}),syncInventory:async()=>structuredClone(inv),useRareCandy:async(cid,dex,count)=>{calls.push([dex,count]);inv.items[0].count-=count;inv.candy.find(c=>c.family_id===catalog.pokemon[dex].family).candy+=count;return {status:'SUCCESS'};}};
 const runner=createBatchCandy({api,storage,loadSmartData:async()=>({catalog,reference})}),args={runId:'multi-types',scope:'all',batchKey:'b1',credential:{id:1},config:{enabled:true,preview:false,strategy:'smart',smart:{type:'custom',types:['water','fire'],minPercent:0,overflow:false},regular:{enabled:true,mode:'all',budget:30}}};
 const result=await runner.runAccount(args);assert.equal(result.state,'success');assert.deepEqual(calls,[[2,20],[1,10]]);await runner.runAccount(args);assert.equal(calls.length,2);
});
