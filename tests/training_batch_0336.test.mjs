import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs';
import {evolutionTargets,planPokemon,trainingOptions,candyResources} from '../extension/lib/training_plan.js';
import {selectTrainingPokemon} from '../extension/lib/training_selection.js';
import {createTraining} from '../extension/lib/training.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const row={key:'1:2422050721214595924',credentialId:'1',instanceId:'2422050721214595924',speciesId:111,form:846,name:'Rhyhorn',level:20,cp:1000,moveFast:233,moveCharged1:95,familyId:111};
const resources={dust:1e6,candy:0,xl:0,items:{1301:500,1302:100,1106:10,1201:20,1202:20},playerLevel:70};
const table=[1,2,3,4].map(n=>({number_of_upgrades:n,total_stardust_cost:n*2500,total_candy_cost:n*2,total_xl_candy_cost:0}));
test('third stage uses complete chain, current middle stage still labels final as stage 3',()=>{
 for(const [id,form,end]of [[1,163,3],[4,172,6],[147,190,149],[111,846,464]]){
  const targets=evolutionTargets(catalog,{speciesId:id,form}),last=targets.find(t=>t.dex===end);assert.ok(last);assert.equal(last.stage,3);assert.equal(last.path.length,3);
 }
 assert.equal(evolutionTargets(catalog,{speciesId:112,form:849})[0].stage,3);
 const strings=structuredClone(catalog);for(const branches of Object.values(strings.branches))for(const b of branches){b.source_form=String(b.source_form||0);b.target_dex_id=String(b.target_dex_id);b.target_form=String(b.target_form||0);}
 assert.ok(evolutionTargets(strings,row).some(t=>t.dex===464));
});
test('missing priced second edge stays visible with verified metadata or explicit reason',()=>{
 const c=structuredClone(catalog);delete c.branches[112];assert.ok(evolutionTargets(c,row).some(t=>t.dex===464));
});
test('10 accounts select exactly their highest IV instance; no cross-account or species leakage',()=>{
 const rows=Array.from({length:10},(_,i)=>[0,1,2].map(n=>({...row,credentialId:String(i+1),key:`${i+1}:${n}`,iv:80+n*10,cp:1000-n*100}))).flat();
 const a=selectTrainingPokemon(rows,{speciesId:111,policy:'iv'});assert.equal(a.chosen.length,10);assert.ok(a.chosen.every(r=>r.iv===100));
 assert.ok(selectTrainingPokemon(rows,{speciesId:111,policy:'cp'}).chosen.every(r=>r.iv===80));
 assert.equal(selectTrainingPokemon(rows,{speciesId:111,policy:'all'}).chosen.length,30);
 assert.equal(selectTrainingPokemon(rows,{speciesId:112}).chosen.length,0);
});
test('rare candies disabled by default; opt-in fills only shortage and observes reserve/budget',()=>{
 const options={evolve:'target',targetDex:464,power:'level',targetLevel:22};
 assert.throws(()=>planPokemon(catalog,row,resources,options,table),/糖果/);
 const p=planPokemon(catalog,row,{...resources,candy:100},{...options,useRareCandy:true,rareReserve:350},table);
 assert.equal(p.conversions.candy,33);assert.equal(p.cost.items[1301],33);assert.equal(p.cost.candy,133);
 assert.throws(()=>planPokemon(catalog,row,resources,{...options,useRareCandy:true,rareBudget:132},table),/糖果/);
 assert.throws(()=>planPokemon(catalog,row,{...resources,candy:1000},{...options,allowCandy:false},table),/未开启/);
 const pool=candyResources(resources,trainingOptions({useRareCandy:true,rareBudget:50}),{items:{1301:45}});assert.equal(pool.candy,5);
});
test('XL conversion requires XL permission and its own opt-in',()=>{
 const r={...row,level:40},t=[{...table[0],total_candy_cost:0,total_xl_candy_cost:10}];
 assert.equal(planPokemon(catalog,r,resources,{power:'max',useRareXL:true},t).power.upgrades,0);
 const p=planPokemon(catalog,r,resources,{power:'max',allowXL:true,useRareXL:true},t);assert.equal(p.conversions.xl,10);
});
function fixture(count=10,{sameAccount=false}={}){
 const store={},calls=[],mons=new Map(),inventories=new Map();let owner=null,failCandy=false,applyCandy=true;
 const stored=Array.from({length:count},(_,i)=>({...row,credentialId:String(sameAccount?1:i+1),key:`${sameAccount?1:i+1}:${BigInt(row.instanceId)+BigInt(i)}`,instanceId:String(BigInt(row.instanceId)+BigInt(i))}));
 for(const r of stored){if(!mons.has(r.credentialId))mons.set(r.credentialId,[]);mons.get(r.credentialId).push({pokemon_id:r.instanceId,pokedex_id:111,form:846,pokemon_name:'Rhyhorn',level:20,cp:1000,move_fast:233,move_charged_1:95,family_id:111});inventories.set(r.credentialId,{stardust:1e6,player_level:70,candy:[{family_id:111,candy:0,xl_candy:0}],items:Object.entries(resources.items).map(([item_id,count])=>({item_id:Number(item_id),count}))});}
 const inv=c=>inventories.get(String(c)),mon=(c,id)=>mons.get(String(c)).find(m=>m.pokemon_id===id);
 const api={sessionStatus:async()=>({sessions:[...mons.keys()].map(credential_id=>({credential_id:Number(credential_id),status:'online'}))}),listTasks:async()=>[],syncInventory:async c=>structuredClone(inv(c)),syncPokemon:async c=>({pokemon:structuredClone(mons.get(String(c)))}),powerUpPreview:async()=>({cost_table:table}),
 useRareCandy:async(c,species,n,item)=>{calls.push(['candy',c,n,item]);if(applyCandy){inv(c).candy[0][item===1301?'candy':'xl_candy']+=n;inv(c).items.find(i=>i.item_id===item).count-=n;}if(failCandy)throw Error('lost reply');return {status:'SUCCESS'};},
 evolvePokemon:async(c,id,b)=>{calls.push(['evolve',c,b.target_dex_id]);Object.assign(mon(c,id),{pokedex_id:b.target_dex_id,form:b.target_form});inv(c).candy[0].candy-=b.candy_cost;return {status:'SUCCESS'};},
 powerUpPokemon:async(c,id,n)=>{calls.push(['power',c,n]);mon(c,id).level+=n/2;inv(c).candy[0].candy-=n*2;inv(c).stardust-=n*2500;return {status:'SUCCESS'};},
 useTrainingTM:async(c,id,item)=>{calls.push(['tm',c]);mon(c,id).move_fast=297;inv(c).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};}};
 const deps={api,storage:{get:async k=>({[k]:structuredClone(store[k])}),set:async v=>Object.assign(store,structuredClone(v))},lock:{acquireOperation:async x=>{owner=x.owner;},renewOperation:async x=>x===owner,releaseOperation:async()=>{owner=null;}},getPokemon:async k=>stored.find(r=>r.key===k),loadCatalog:async()=>catalog,delay:async()=>{}};
 return {runner:createTraining(deps),deps,stored,calls,inv,setUncertain:()=>{failCandy=true;applyCandy=false;},setLost:()=>{failCandy=true;}};
}
const goal={evolve:'target',targetDex:464,targetForm:852,power:'level',targetLevel:22,useRareCandy:true,fastTargets:[297]};
test('10-account end-to-end evolves twice, powers and learns target; preview never spends',async()=>{
 const f=fixture(),p=await f.runner.preview({keys:f.stored.map(r=>r.key),options:goal});assert.equal(p.rows.length,10);assert.ok(p.rows.every(r=>!r.error));assert.equal(f.calls.length,0);
 await f.runner.start({token:p.token});await f.runner.tick();const j=await f.runner.status();assert.ok(j.rows.every(r=>r.state==='done'),JSON.stringify(j.rows.map(r=>r.error||r.message)));
 assert.ok(j.rows.every(r=>r.current.speciesId===464&&r.current.level===22&&r.current.moveFast===297));
 for(let cid=1;cid<=10;cid++){const c=f.calls.filter(c=>c[1]===cid);assert.deepEqual(c.map(c=>c[0]),['candy','evolve','candy','evolve','candy','power','tm']);assert.equal(c.filter(c=>c[0]==='candy').reduce((n,c)=>n+c[2],0),133);}
});
test('same-account rare candy reservation does not double-charge family balances',async()=>{
 const f=fixture(2,{sameAccount:true});f.inv(1).items.find(i=>i.item_id===1301).count=266;
 const p=await f.runner.preview({keys:f.stored.map(r=>r.key),options:{...goal,maxFast:1}});assert.ok(p.rows.every(r=>!r.error));assert.equal(p.rows[1].conversions.candy,133);
 await f.runner.start({token:p.token});await f.runner.tick();assert.ok((await f.runner.status()).rows.every(r=>r.state==='done'));
});
test('unconfirmed candy debit survives restart without replay; observed lost reply completes',async()=>{
 const f=fixture(1),p=await f.runner.preview({keys:f.stored.map(r=>r.key),options:goal});f.setUncertain();await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).state,'review');
 const restarted=createTraining(f.deps);await restarted.recover();await restarted.tick();await restarted.reconcile();assert.equal(f.calls.length,1);assert.equal((await restarted.status()).pending.action.kind,'candy');
 const g=fixture(1),q=await g.runner.preview({keys:g.stored.map(r=>r.key),options:goal});g.setLost();await g.runner.start({token:q.token});await g.runner.tick();assert.equal((await g.runner.status()).rows[0].state,'done');
});

test('unknown family balances cannot be treated as zero for rare candy conversion',async()=>{
 const f=fixture(1);f.inv(1).candy=[];const p=await f.runner.preview({keys:f.stored.map(r=>r.key),options:goal});assert.match(p.rows[0].error,/未读到.*糖果/);assert.equal(f.calls.length,0);
});
test('rotation preview skips an unfundable account and still plans the next account',async()=>{
 const f=fixture(2),online=new Set();f.inv(1).items.find(i=>i.item_id===1301).count=0;
 f.deps.api.sessionStatus=async()=>({max_sessions:1,sessions:[...online].map(cid=>({credential_id:Number(cid),status:'online'}))});
 f.deps.api.activate=async cid=>{online.add(String(cid));};f.deps.api.deactivate=async cid=>{online.delete(String(cid));};
 const p=await f.runner.preview({keys:f.stored.map(r=>r.key),options:{...goal,execution:'rotation'}});
 assert.match(p.rows[0].error,/糖果/);assert.equal(p.rows[1].error,undefined);assert.equal(online.size,0);
});
