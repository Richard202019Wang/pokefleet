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
  evolvePokemon:async(cid,id,b)=>{calls.push(['evolve',cid,id,b.target_dex_id]);if(id===missing){mons.set(cid,mons.get(cid).filter(m=>m.pokemon_id!==id));throw Object.assign(Error('not found'),{status:404});}if(uncertain)throw Error('lost response');const m=find(cid,id);assert.ok(m);m.pokemon_id=String(BigInt(id)+100n);m.pokedex_id=b.target_dex_id;m.form=b.target_form;m.cp+=500;m.pokemon_name='Rhyperior';m.move_fast=241;invs.get(cid).candy[0].candy-=b.candy_cost;if(b.item_required)invs.get(cid).items.find(i=>i.item_id===b.item_required).count-=b.item_count||1;return {status:'SUCCESS',evolved_pokemon:{pokemon_id:m.pokemon_id}};},
  powerUpPokemon:async(cid,id,n,cp)=>{const m=find(cid,id);assert.equal(cp,m.cp);calls.push(['power',cid,id]);m.level+=n/2;m.cp+=n*10;invs.get(cid).candy[0].candy-=n*2;invs.get(cid).stardust-=n*1000;return {status:'SUCCESS'};},
  useTrainingTM:async(cid,id,item,options)=>{const m=find(cid,id);calls.push(['tm',cid,id,item]);m[item===1201?'move_fast':options.secondSlot?'move_charged_2':'move_charged_1']=item===1201?297:32;invs.get(cid).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};}
 };
 const deps={api,storage:{get:async key=>({[key]:structuredClone(store[key])}),set:async v=>Object.assign(store,structuredClone(v))},lock:{acquireOperation:async x=>owner=x.owner,renewOperation:async x=>x===owner,releaseOperation:async()=>owner=null},getPokemon:getStoredPokemon,saveSnapshot:async()=>{},loadCatalog:async()=>catalog,delay:async()=>{}};
 return {runner:createTraining(deps),deps,store,calls,mons,invs,snapshot,online,reject:id=>missing=id,uncertain:()=>uncertain=true};
}
const writes=f=>f.calls.filter(c=>['evolve','power','tm'].includes(c[0]));
async function run(f,s=selection,o=goal){await f.runner.queue({selection:s,options:o});await f.runner.tick();return f.runner.status();}

import {allocateGoalSlots,normalizeTrainingGoals,goalReached} from '../extension/lib/training_goals.js';
import {goalReportCSV} from '../extension/inventory/training-goal-report.js';
const target=(s={},o={},maxType='either')=>({selection:{...selection,maxOnly:true,...s},options:{...goal,...o},maxType});
async function runGoals(f,goals=[target()],opts={}){await f.runner.queue({selection:{...selection,accountIds:[...f.mons.keys()].map(String)},options:{...goal,...opts},goals});await f.runner.tick();return f.runner.status();}
const reasons=s=>s.reasons.map(r=>r.text).join(';');
test('E account: one evolves, powers only to affordable level, other two stay unevolved with exact item deficits',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1}),mon(2,{bread_mode:1,attack:14}),mon(3,{bread_mode:2,attack:13})]});
 f.invs.get(1).items[0].count=1;f.invs.get(1).stardust=3000;
 const j=await runGoals(f,[target({perAccount:3},{targetLevel:50})]);assert.equal(j.state,'done',j.message);const r=j.goalReports[0];assert.equal(r.target,3);assert.equal(r.attained,0);assert.equal(r.missing,3);assert.equal(j.rows.length,1);assert.equal(r.materialSummary[0].missing,2);
 assert.equal(r.slots[0].current.speciesId,464);assert.equal(r.slots[0].current.level,21.5);assert.match(reasons(r.slots[0]),/目标 Lv.50，当前 Lv.21.5/);assert.match(reasons(r.slots[0]),/星尘缺 57000/);
 for(const slot of r.slots.slice(1)){assert.equal(slot.current.speciesId,112);assert.equal(slot.current.level,20);assert.match(reasons(slot),/进化道具 #1106 缺 1/);assert.match(reasons(slot),/不强化、不洗技能/);}
 assert.deepEqual(writes(f).map(c=>c[0]),['evolve','power','tm']);
});
test('too few candidates still completes available one and reports two missing, then rerun counts existing completion',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1})]});const goals=[target({perAccount:3})];const j=await runGoals(f,goals);assert.equal(j.goalReports[0].attained,1);assert.equal(j.goalReports[0].slots.filter(s=>!s.current).length,2);
 const count=writes(f).length;const next=await runGoals(f,goals);assert.equal(writes(f).length,count);assert.equal(next.rows.length,0);assert.equal(next.goalReports[0].attained,1);
});
test('preexisting finals count without advanced-stage preference; goal count never means extra training',async()=>{
 const f=fixture({1:[mon(1,{dex:464,form:852,level:50,bread_mode:1,move_fast:297}),mon(2,{bread_mode:1}),mon(3,{bread_mode:1})]});
 const j=await runGoals(f,[target({perAccount:1,preferAdvanced:false})]);assert.equal(j.goalReports[0].attained,1);assert.equal(j.rows.length,0);assert.equal(writes(f).length,0);
});
test('multiple level tiers allocate each specimen once and keep the high level specimen for high tier',async()=>{
 const f=fixture({1:[mon(1,{dex:464,form:852,level:50,bread_mode:1,move_fast:297}),mon(2,{dex:464,form:852,level:40,bread_mode:2,move_fast:297}),mon(3,{bread_mode:1})]});
 const j=await runGoals(f,[target({perAccount:2},{targetLevel:40}),target({perAccount:1},{targetLevel:50})]);
 assert.equal(j.goalReports[0].attained,3);assert.equal(j.rows.length,1);const slots=j.goalReports[0].slots;assert.equal(new Set(slots.map(s=>s.current.instanceId)).size,3);assert.equal(slots.find(s=>s.goalId==='goal-2').current.instanceId,mon(1).pokemon_id);
});
test('partial evolution can progress but never preview power or TM at an intermediate stage',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846,bread_mode:1})]});f.invs.get(1).items[0].count=0;
 const j=await runGoals(f,[target({perAccount:1})]);assert.equal(j.rows.length,1);assert.equal(j.goalReports[0].slots[0].current.speciesId,112);assert.equal(j.goalReports[0].attained,0);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);assert.equal(f.calls.filter(c=>c[0]==='powerPreview').length,0);
});
test('TM exhaustion reports desired and current move after evolution and power, without extra specimens',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1}),mon(2,{bread_mode:1})]});f.invs.get(1).items.find(i=>i.item_id===1201).count=0;
 const j=await runGoals(f,[target({perAccount:1})]);assert.equal(j.rows.length,1);assert.equal(j.goalReports[0].slots[0].current.level,22);assert.match(reasons(j.goalReports[0].slots[0]),/学习器 #1201 不足/);assert.match(reasons(j.goalReports[0].slots[0]),/#297/);assert.deepEqual(writes(f).map(c=>c[0]),['evolve','power']);
});
test('separate Max types and non-shiny goals exclude ordinary/shiny and do not double-count Gigantamax',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:2}),mon(2,{bread_mode:1}),mon(3,{bread_mode:1,shiny:true,cp:9000}),mon(4,{cp:8000})]});
 const j=await runGoals(f,[target({perAccount:1,nonShinyOnly:true},{},'dynamax'),target({perAccount:1,nonShinyOnly:true},{},'gigantamax')]);assert.equal(j.goalReports[0].attained,2);assert.equal(j.rows.length,2);assert.ok(j.rows.every(r=>!r.original.shiny&&(r.original.dynamax||r.original.gigantamax)));assert.equal(j.goalReports[0].slots.find(s=>s.goalId==='goal-1').current.instanceId,String(BigInt(mon(2).pokemon_id)+100n));
});
test('missing specimen falls back; rejected instance not a filled goal slot',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1}),mon(2,{bread_mode:1})]});f.reject(mon(1).pokemon_id);const j=await runGoals(f,[target({perAccount:1})]);assert.equal(j.goalReports[0].attained,1);assert.equal(j.rows.length,2);assert.equal(j.rows[0].goalOccupied,false);
});
test('blocked account scans once locally and next account still trains',async()=>{
 const f=fixture({1:Array.from({length:100},(_,i)=>mon(i,{bread_mode:1})),2:[mon(201,{bread_mode:1})]});f.invs.get(1).items[0].count=0;
 const j=await runGoals(f,[target({perAccount:3})]);assert.equal(j.state,'done');assert.equal(j.goalReports[0].attained,0);assert.equal(j.goalReports[1].attained,1);assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,1);
});
test('maximum goal does not become level40 simply because XL is disabled',async()=>{
 const f=fixture({1:[mon(1,{dex:464,form:852,bread_mode:1,level:40,move_fast:297})]});const preview=f.deps.api.powerUpPreview;f.deps.api.powerUpPreview=async(...args)=>{const t=await preview(...args);for(const row of t.cost_table)row.total_xl_candy_cost=row.number_of_upgrades*10;return t;};
 const j=await runGoals(f,[target({perAccount:1},{power:'max',allowXL:false})]);assert.equal(j.goalReports[0].attained,0);assert.equal(j.goalReports[0].slots[0].targetLevel,50);assert.equal(j.goalReports[0].slots[0].current.level,40);assert.match(reasons(j.goalReports[0].slots[0]),/未允许使用XL 糖果|未开启使用 XL 糖果/);
});
test('uncertain evolution preserves pending and never fills next goal or replays',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1}),mon(2,{bread_mode:1})]});f.uncertain();const j=await runGoals(f);assert.equal(j.state,'review');assert.ok(j.pending);assert.equal(writes(f).length,1);await f.runner.tick();assert.equal(writes(f).length,1);
});
test('goal preview reads current state without debit and starts with a fresh quota check',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1})]});const p=await f.runner.preview({selection,options:goal,goals:[target({perAccount:1})]});assert.equal(p.goalReports[0].attained,0);assert.equal(writes(f).length,0);assert.equal(f.calls.filter(c=>c[0]==='powerPreview').length,0);await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).goalReports[0].attained,1);
});
test('goal validation bounds quantity and rejects incompatible branches; CSV preserves IDs and reports reasons',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1})]});await assert.rejects(runGoals(f,[target({perAccount:100}),target({perAccount:1})]),/最多 100/);await assert.rejects(runGoals(f,[target({}, {targetDex:3})]),/进化链/);
 const j=await runGoals(f,[target({perAccount:2})]);const csv=goalReportCSV(j.goalReports);assert.match(csv,/2422050721214596025/);assert.match(csv,/匹配精灵数量不足/);assert.ok(csv.startsWith('\ufeff'));
});

test('flexible type target cannot take the only Gigantamax needed by another target',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:2,cp:2000}),mon(2,{bread_mode:1,attack:14})]});
 const j=await runGoals(f,[target({perAccount:1},{targetLevel:24},'either'),target({perAccount:1},{targetLevel:22},'gigantamax')]);assert.equal(j.goalReports[0].attained,2);assert.equal(j.goalReports[0].slots.find(s=>s.goalId==='goal-2').current.gigantamax,1);
});

test('rejected power-up does not subtract unconfirmed resources from the remaining level cost',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1})]});f.invs.get(1).stardust=3000;f.deps.api.powerUpPokemon=async()=>{throw Object.assign(Error('rejected'),{status:400});};
 const j=await runGoals(f,[target({perAccount:1},{targetLevel:50})]);assert.equal(j.goalReports[0].slots[0].current.level,20);assert.equal(j.rows[0].powerRemainingCost.dust,60000);assert.match(reasons(j.goalReports[0].slots[0]),/星尘缺 57000/);
});

test('unknown trainer level waits for a fresh read instead of counting maximum as level10',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1,dex:464,form:852,level:20,move_fast:297})]});delete f.invs.get(1).player_level;f.deps.api.getPlayer=async()=>({});const j=await runGoals(f,[target({perAccount:1},{power:'max'})],{unattended:true});assert.equal(j.state,'waiting');assert.equal(j.accountIndex,0);assert.equal(j.goalReports.length,0);assert.match(j.recovery.reason,/训练师等级/);assert.equal(writes(f).length,0);
});
