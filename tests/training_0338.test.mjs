import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {stockIsVerified} from '../extension/lib/inventory_pages.js';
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
 const snapshot=cid=>{
  const box=mons.get(Number(cid)),player={level:70,pokemon_count:box.length};
  const snap=normalizeInventorySnapshot({credential:{id:cid,label:'Account '+cid},pokemon:{pokemon:box},inventory:invs.get(Number(cid)),player});
  snap.stockVerified=stockIsVerified(snap,{total:box.length},player);
  return snap;
 };
 const find=(cid,id)=>mons.get(cid).find(m=>m.pokemon_id===id),api={
  sessionStatus:async()=>({max_sessions:1,sessions:[...online].map(credential_id=>({credential_id,status:'online'}))}),listTasks:async()=>[],
  activate:async cid=>{calls.push(['login',cid]);online.add(cid);},deactivate:async cid=>{calls.push(['logout',cid]);online.delete(cid);},
  syncInventory:async cid=>structuredClone(invs.get(cid)),syncPokemon:async cid=>{calls.push(['read',cid]);return {pokemon:structuredClone(mons.get(cid)),total:mons.get(cid).length};},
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
test('full snapshot removes ghosts, adds evolved IDs, preserves account identity and rejects older snapshots',async()=>{
 await clearInventoryIndex();const f=fixture(),old=f.snapshot(1);old.capturedAt=old.account.capturedAt=100;old.account.label='My account';await replaceAccountSnapshot(old);
 f.mons.set(1,[mon(9,{dex:464,form:852,level:50})]);const fresh=f.snapshot(1);fresh.account.label='';fresh.capturedAt=fresh.account.capturedAt=200;await applyTrainingSnapshot(fresh,[old.pokemon[0].key]);
 const actual=await getAccountSnapshot('1');assert.equal(actual.pokemon.length,1);assert.equal(actual.pokemon[0].instanceId,mon(9).pokemon_id);assert.equal(actual.account.label,'My account');assert.equal(actual.capturedAt,200);
 await applyTrainingSnapshot(old,[]);assert.equal((await getAccountSnapshot('1')).pokemon[0].instanceId,mon(9).pokemon_id);
});
test('two batches use live middle-stage candidates; remove stale first stage and never retrain completed specimens',async()=>{
 await clearInventoryIndex();const f=fixture();const stale=f.snapshot(1);stale.pokemon=[{...stale.pokemon[0],key:'1:999999999999999999',instanceId:'999999999999999999',speciesId:111,form:846}];await replaceAccountSnapshot(stale);
 const j=await run(f);assert.equal(j.state,'done',j.message);assert.equal(j.completed['1'],2);assert.equal(j.rows.length,2);assert.ok(j.rows.every(r=>r.current.speciesId===464&&r.current.level===22&&r.current.moveFast===297));
 assert.deepEqual(writes(f).map(c=>c[0]),['evolve','power','tm','evolve','power','tm']);assert.ok(f.calls.filter(c=>c[0]==='powerPreview').every(c=>c[3]===464));
 const local=await getAccountSnapshot('1');assert.equal(local.pokemon.length,2);assert.ok(local.pokemon.every(r=>r.speciesId===464));
 const before=writes(f).length;const second=await run(f);assert.equal(second.rows.length,0);assert.equal(writes(f).length,before);
 f.mons.get(1).push(mon(3,{dex:111,form:846,attack:13}));const third=await run(f,{...selection,perAccount:1});assert.equal(third.completed['1'],1);assert.equal(third.rows[0].original.instanceId,mon(3).pokemon_id);
});
test('missing candidate rejected before any effect automatically falls through to next and does not consume quota',async()=>{
 const f=fixture();f.reject(mon(1).pokemon_id);const j=await run(f,{...selection,perAccount:1});assert.equal(j.state,'done');assert.equal(j.completed['1'],1);assert.equal(j.rows.length,2);assert.equal(j.rows[0].confirmedActions,undefined);assert.equal(j.rows[1].current.instanceId,String(BigInt(mon(2).pokemon_id)+100n));
});
test('invalid Fast target cannot block evolution or power and valid Charge still runs last',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]});const j=await run(f,{...selection,perAccount:1},{...goal,fastTargets:[999999],chargedTargets:[32]});
 assert.equal(j.rows[0].state,'partial');assert.match(j.rows[0].message,/Fast/);assert.equal(j.rows[0].current.level,22);assert.equal(j.rows[0].current.speciesId,464);assert.deepEqual(writes(f).map(c=>c[0]),['evolve','evolve','power','tm']);
});
test('preview defers power until after evolution and does not reject for final-form skills',async()=>{
 const f=fixture();const p=await f.runner.preview({selection:{...selection,perAccount:1},options:{...goal,fastTargets:[999999]}});assert.equal(p.rows[0].error,undefined);assert.equal(p.rows[0].powerPending,true);assert.equal(f.calls.filter(c=>c[0]==='powerPreview').length,0);assert.equal(writes(f).length,0);
 await f.runner.start({token:p.token});await f.runner.tick();assert.equal((await f.runner.status()).rows[0].current.level,22);
});
test('middle stage with omitted normal form outranks first stage and completed final is filtered',()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846}),mon(2,{form:0,attack:10}),mon(3,{dex:464,form:852,level:22,move_fast:297})]});
 const rows=rankedTrainingCandidates(f.snapshot(1).pokemon,selection,catalog,trainingOptions(goal),70);assert.equal(rows[0].instanceId,mon(2).pokemon_id);assert.equal(rows.length,2);
});
test('unsuitable costume falls through; an exhausted account does not block next account',async()=>{
 const f=fixture({1:[mon(1,{costume:1}),mon(2,{attack:14})],2:[],3:[mon(3)]});const j=await run(f,{...selection,accountIds:['1','2','3'],perAccount:1});assert.equal(j.state,'done');assert.equal(j.completed['1'],1);assert.equal(j.completed['3'],1);assert.equal(j.accountResults.find(a=>a.credentialId==='2').completed,0);
});
test('unconfirmed mutation does not substitute another specimen or replay on resume/restart',async()=>{
 const f=fixture();f.uncertain();const j=await run(f);assert.equal(j.state,'review');assert.equal(writes(f).length,1);const runner=createTraining(f.deps);await runner.recover();await runner.tick();assert.equal(writes(f).length,1);
});
test('live refresh replaces snapshots even without a running training job',async()=>{
 await clearInventoryIndex();const f=fixture();await replaceAccountSnapshot(f.snapshot(1));f.mons.set(1,[mon(9,{dex:464,form:852})]);const report=await f.runner.readAccounts({accountIds:['1'],execution:'rotation'});assert.equal(report.accounts[0].count,1);assert.equal((await getAccountSnapshot('1')).pokemon[0].instanceId,mon(9).pokemon_id);
});

test('normal costume zero and omitted normal form continue through evolution and power',async()=>{
 const f=fixture({1:[mon(1,{costume:0,form:0})]});const evolve=f.deps.api.evolvePokemon;f.deps.api.evolvePokemon=async(...args)=>{const result=await evolve(...args);f.mons.get(1)[0].form=0;return result;};
 const j=await run(f,{...selection,perAccount:1});assert.equal(j.completed['1'],1);assert.equal(j.rows[0].state,'done',j.rows[0].message);assert.equal(j.rows[0].current.level,22);
});

// 0.3.39: selection applies to live preview, fallback, and every debit.
test('non-shiny rule excludes higher ranked shiny at every stage and persists through preview/start',async()=>{
 const f=fixture({1:[mon(1,{is_shiny:true,attack:15}),mon(2,{is_shiny:false,attack:14}),mon(3,{dex:464,form:852,is_shiny:true})]});
 const sel={...selection,nonShinyOnly:true,perAccount:1};const preview=await f.runner.preview({selection:sel,options:goal});assert.equal(preview.rows.length,1);assert.equal(preview.rows[0].original.instanceId,mon(2).pokemon_id);
 await f.runner.start({token:preview.token});await f.runner.tick();const j=await f.runner.status();assert.equal(j.selection.nonShinyOnly,true);assert.equal(j.completed['1'],1);assert.equal(j.rows[0].original.instanceId,mon(2).pokemon_id);assert.ok(f.mons.get(1).filter(m=>m.is_shiny).every(m=>m.level===20));
 const all=rankedTrainingCandidates(f.snapshot(1).pokemon,{...selection,nonShinyOnly:false},catalog,trainingOptions(goal),70);assert.equal(all.length,2);
});
test('non-shiny fallback never fills quota with shiny and continues past shiny-only accounts',async()=>{
 const f=fixture({1:[mon(1,{shiny:1})],2:[mon(2,{shiny:1}),mon(3,{attack:14}),mon(4,{attack:13}),mon(5,{attack:12})]});f.reject(mon(3).pokemon_id);
 const j=await run(f,{...selection,accountIds:['1','2'],nonShinyOnly:true,perAccount:2});assert.equal(j.state,'done');assert.equal(j.accountResults[0].completed,0);assert.equal(j.completed['2'],2);assert.ok(j.rows.every(r=>r.original.shiny===0));assert.equal(f.mons.get(2).find(m=>m.shiny).level,20);
});
test('live shiny mismatch after evolution cannot power up or use a TM',async()=>{
 const f=fixture({1:[mon(1)]});const evolve=f.deps.api.evolvePokemon;f.deps.api.evolvePokemon=async(...args)=>{const r=await evolve(...args);f.mons.get(1)[0].shiny=1;return r;};
 const j=await run(f,{...selection,nonShinyOnly:true,perAccount:1});assert.match(j.rows[0].message,/仅培养非闪光/);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);
});

// 0.3.40: Max-capable candidates, combined with the non-shiny rule.
test('Max-only ranking accepts both Max kinds and aliases, excludes ordinary/unknown/eternamax, and combines with non-shiny',()=>{
 const f=fixture({1:[mon(1,{bread_mode:0,cp:9000}),mon(2,{bread_mode:1}),mon(3,{bread_mode:2}),mon(4,{bread_mode:'3'}),mon(5,{bread_mode:4}),mon(6,{is_dynamax:true}),mon(7,{is_gmax:true}),mon(8),mon(9,{bread_mode:1,shiny:true})]});
 const rows=f.snapshot(1).pokemon,sel={...selection,maxOnly:true,policy:'all'},opts=trainingOptions(goal);
 assert.deepEqual(rankedTrainingCandidates(rows,sel,catalog,opts,70).map(r=>r.instanceId).sort(),[2,3,4,6,7,9].map(n=>mon(n).pokemon_id).sort());
 assert.equal(rankedTrainingCandidates(rows,{...sel,nonShinyOnly:true},catalog,opts,70).length,5);assert.equal(rankedTrainingCandidates(rows,{...sel,maxOnly:false},catalog,opts,70).length,9);
});
test('Max and non-shiny preview/start preserve both rules and leave stronger ordinary and shiny Max specimens unchanged',async()=>{
 const f=fixture({1:[mon(1,{cp:9000}),mon(2,{bread_mode:1,attack:14}),mon(3,{bread_mode:3,attack:13}),mon(4,{bread_mode:2,shiny:true,cp:8000})]});const sel={...selection,maxOnly:true,nonShinyOnly:true};
 const preview=await f.runner.preview({selection:sel,options:goal});assert.equal(preview.rows.length,2);assert.ok(preview.rows.every(r=>r.original.dynamax||r.original.gigantamax));await f.runner.start({token:preview.token});await f.runner.tick();const j=await f.runner.status();assert.equal(j.selection.maxOnly,true);assert.equal(j.selection.nonShinyOnly,true);assert.equal(j.completed['1'],2);assert.ok(j.rows.every(r=>r.current.level===22&&r.current.speciesId===464));assert.equal(f.mons.get(1).find(m=>m.pokemon_id===mon(1).pokemon_id).cp,9000);assert.equal(f.mons.get(1).find(m=>m.shiny).cp,8000);
});
test('Max-only fallback never selects ordinary candidates and skips ordinary-only accounts',async()=>{
 const f=fixture({1:[mon(1)],2:[mon(2,{bread_mode:1}),mon(3,{bread_mode:0,attack:14}),mon(4,{bread_mode:2,attack:13})]});f.reject(mon(2).pokemon_id);const j=await run(f,{...selection,accountIds:['1','2'],maxOnly:true,perAccount:1});assert.equal(j.state,'done');assert.equal(j.accountResults[0].completed,0);assert.equal(j.completed['2'],1);assert.deepEqual(j.rows.map(r=>r.original.instanceId),[mon(2).pokemon_id,mon(4).pokemon_id]);
});
test('live loss of Max capability cannot power up or use a TM',async()=>{
 const f=fixture({1:[mon(1,{bread_mode:1})]});const evolve=f.deps.api.evolvePokemon;f.deps.api.evolvePokemon=async(...args)=>{const r=await evolve(...args);f.mons.get(1)[0].bread_mode=0;return r;};const j=await run(f,{...selection,maxOnly:true,perAccount:1});assert.match(j.rows[0].message,/仅培养极巨化或超极巨化/);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);
});

// 0.3.41: visible confirmed records and guarded cleanup.
test('confirmed records include account, step changes and verified spend; clearing preserves inventory and does not replay',async()=>{
 await clearInventoryIndex();const f=fixture({1:[mon(1)]});const j=await run(f,{...selection,perAccount:1});const row=j.rows[0];assert.equal(row.confirmedSpent.dust,4000);assert.equal(row.confirmedSpent.candy,108);assert.ok(row.events.some(e=>e.text.includes('强化完成：Lv.20 → 22')));assert.ok(row.events.some(e=>e.text.includes('Fast 技能：')));assert.ok(j.log.some(e=>e.kind==='confirmed'&&e.text.includes('CID 1')));assert.ok(j.finishedAt>=j.createdAt);
 const inventory=await getAccountSnapshot('1'),before=writes(f).length;await assert.rejects(f.runner.clearRecords({jobId:'stale'}),/记录已更新/);assert.equal((await f.runner.status()).id,j.id);await f.runner.clearRecords({jobId:j.id});assert.equal(await f.runner.status(),null);const restarted=createTraining(f.deps);assert.equal(await restarted.status(),null);assert.deepEqual((await getAccountSnapshot('1')).pokemon,inventory.pokemon);await restarted.tick();assert.equal(writes(f).length,before);
});
test('record clearing cannot discard active or uncertain requests; ending a paused plan must be explicit',async()=>{
 const f=fixture();const queued=await f.runner.queue({selection,options:goal});await assert.rejects(f.runner.clearRecords({jobId:queued.id}),/先停止/);await f.runner.stop();await assert.rejects(f.runner.clearRecords({jobId:queued.id}),/结束暂停计划/);await f.runner.clearRecords({jobId:queued.id,endPaused:true});assert.equal(await f.runner.status(),null);
 f.uncertain();const j=await run(f);assert.equal(j.state,'review');const intent=structuredClone(j.pending);await assert.rejects(f.runner.clearRecords({jobId:j.id,endPaused:true}),/待核对/);assert.deepEqual((await f.runner.status()).pending,intent);assert.equal(writes(f).length,1);
});
test('a rejected write is recorded without increasing verified resource spend',async()=>{
 const f=fixture();f.reject(mon(1).pokemon_id);const j=await run(f,{...selection,perAccount:1});assert.equal(j.rows[0].confirmedSpent,undefined);assert.ok(j.rows[0].events.some(e=>e.kind==='warning'));assert.ok(j.rows[1].confirmedSpent.dust>0);
});

// 0.3.42: account-wide eligibility from one current inventory, without per-mon retries.
test('missing evolution items skip a large account after one read and continue to the next account',async()=>{
 const f=fixture({1:Array.from({length:150},(_,i)=>mon(i+1)),2:[mon(500)]});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,{...selection,accountIds:['1','2'],perAccount:1});assert.equal(j.state,'done');assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,1);assert.equal(writes(f).filter(c=>c[1]===1).length,0);assert.equal(j.rows.length,1);assert.equal(j.completed['2'],1);
 const skipped=j.accountResults.find(a=>a.credentialId==='1');assert.equal(skipped.outcome,'skipped');assert.equal(skipped.skippedCandidates,150);assert.match(skipped.reason,/1106.*150 只/);assert.equal(j.log.filter(e=>e.text.includes('1106')).length,1);
});
test('unavailable evolution conditions are grouped locally while eligible lower-ranked specimens still run',async()=>{
 const costumes=Array.from({length:60},(_,i)=>mon(i+1,{costume:1,cp:6000-i})),f=fixture({1:costumes,2:[...costumes,mon(500,{attack:10})]});
 const j=await run(f,{...selection,accountIds:['1','2'],perAccount:1});assert.equal(j.state,'done');assert.equal(j.accountResults[0].skippedCandidates,60);assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,1);assert.equal(j.rows.length,1);assert.equal(j.rows[0].original.instanceId,mon(500).pokemon_id);assert.equal(j.completed['2'],1);
});
test('missing evolution items do not skip an already evolved candidate that can still power and train moves',async()=>{
 const f=fixture({1:[mon(1),mon(2,{dex:464,form:852,attack:12})]});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,{...selection,perAccount:2});assert.equal(j.state,'done');assert.equal(j.completed['1'],1);assert.equal(j.rows.length,1);assert.equal(j.rows[0].current.level,22);assert.deepEqual(writes(f).map(c=>c[0]),['power','tm']);assert.match(j.accountResults[0].reason,/跳过本账号剩余培养.*1106/);
});
test('after consuming the last item, the remaining account is skipped without one read per remaining candidate',async()=>{
 const f=fixture({1:Array.from({length:80},(_,i)=>mon(i+1)),2:[mon(500)]});f.invs.get(1).items.find(i=>i.item_id===1106).count=1;
 const evolve=f.deps.api.evolvePokemon;f.deps.api.evolvePokemon=async(...args)=>{const r=await evolve(...args);if(args[2].item_required)f.invs.get(args[0]).items.find(i=>i.item_id===args[2].item_required).count--;return r;};
 const j=await run(f,{...selection,accountIds:['1','2'],perAccount:2});assert.equal(j.completed['1'],1);assert.equal(j.completed['2'],1);assert.equal(j.rows.length,2);assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,4);assert.equal(j.accountResults[0].skippedCandidates,79);
});
test('configured rare candy remains available to account eligibility and is used before evolving',async()=>{
 const f=fixture({1:[mon(1)]}),inv=f.invs.get(1);inv.candy[0].candy=0;inv.items.push({item_id:1301,count:100});
 f.deps.api.useRareCandy=async(cid,dex,count,item)=>{f.calls.push(['rare',cid,count]);f.invs.get(cid).candy[0].candy+=count;f.invs.get(cid).items.find(i=>i.item_id===item).count-=count;return {status:'SUCCESS'};};
 const j=await run(f,{...selection,perAccount:1},{...goal,power:'keep',fastTargets:[],useRareCandy:true});assert.equal(j.rows[0].state,'done');assert.equal(j.completed['1'],1);assert.deepEqual(f.calls.filter(c=>['rare','evolve'].includes(c[0])).map(c=>c[0]),['rare','evolve']);
});
test('missing family candy skips the account without trying every specimen',async()=>{
 const f=fixture({1:Array.from({length:70},(_,i)=>mon(i+1)),2:[mon(500)]});f.invs.get(1).candy[0].candy=0;
 const j=await run(f,{...selection,accountIds:['1','2'],perAccount:1});assert.equal(j.state,'done');assert.equal(j.completed['2'],1);assert.match(j.accountResults[0].reason,/糖果不足/);assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,1);
});
test('TM-only batches with no usable TM skip the account and continue without blocking valid training',async()=>{
 const f=fixture({1:Array.from({length:60},(_,i)=>mon(i+1,{dex:464,form:852})),2:[mon(500,{dex:464,form:852})]});f.invs.get(1).items.find(i=>i.item_id===1201).count=0;
 const j=await run(f,{...selection,speciesId:464,accountIds:['1','2'],perAccount:1},{...goal,evolve:'keep',power:'keep'});assert.equal(j.state,'done');assert.equal(j.rows.length,1);assert.equal(j.completed['2'],1);assert.match(j.accountResults[0].reason,/学习器 #1201/);assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]===1).length,1);
});
test('highest evolution with no executable step skips the account without creating zero-progress rows',async()=>{
 const f=fixture({1:Array.from({length:40},(_,i)=>mon(i+1))});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,selection,{...goal,evolve:'highest',power:'keep',fastTargets:[]});assert.equal(j.state,'done');assert.equal(j.rows.length,0);assert.equal(j.accountResults[0].skippedCandidates,40);assert.equal(f.calls.filter(c=>c[0]==='read').length,1);assert.equal(writes(f).length,0);
});
test('explicit partial evolution still completes an available first step when the final item is missing',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,{...selection,perAccount:1},{...goal,power:'keep',fastTargets:[],partial:true});assert.equal(j.rows.length,1);assert.equal(j.rows[0].current.speciesId,112);assert.equal(j.completed['1'],1);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);
});

// 0.3.43: gate subsequent spending on the requested evolution, and observe/recover.
function watchdog(f){
 let clock=Date.now();const wakes=[];f.deps.now=()=>clock;f.deps.wake=async ms=>wakes.push(ms);f.runner=createTraining(f.deps);
 return {wakes,next:async()=>{const j=await f.runner.status();clock=Math.max(clock,j?.recovery?.nextAt||clock);await f.runner.tick();return f.runner.status();}};
}
test('partial evolution stops before power previews and TMs until the requested stage is reached',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,{...selection,perAccount:1},{...goal,partial:true});assert.equal(j.rows[0].current.speciesId,112);assert.equal(j.rows[0].current.level,20);assert.equal(j.rows[0].state,'partial');assert.match(j.rows[0].message,/未到目标进化阶段/);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);assert.equal(f.calls.filter(c=>c[0]==='powerPreview').length,0);
});
test('highest-stage partial evolution also blocks strengthening and skills at a middle stage',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]});f.invs.get(1).items.find(i=>i.item_id===1106).count=0;
 const j=await run(f,{...selection,perAccount:1},{...goal,evolve:'highest',partial:true});assert.equal(j.rows[0].current.speciesId,112);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);
});
test('zero possible evolution steps skip the account despite enabling partial power and skills',async()=>{
 const f=fixture();f.invs.get(1).items.find(i=>i.item_id===1106).count=0;const j=await run(f,selection,{...goal,partial:true});assert.equal(j.rows.length,0);assert.equal(writes(f).length,0);assert.match(j.accountResults[0].reason,/未到目标进化阶段/);
});
test('partial preview reserves only achievable evolution, while full evolution still powers and trains',async()=>{
 const f=fixture({1:[mon(1,{dex:111,form:846})]}),row=f.snapshot(1).pokemon[0];
 const p=planPokemon(catalog,row,{dust:1e6,candy:1000,xl:1000,playerLevel:70,items:{1201:20}}, {...goal,partial:true});assert.equal(p.evolutionComplete,false);assert.equal(p.power.upgrades,0);assert.deepEqual(p.tmReservations,{});assert.equal(p.cost.candy,25);
 const preview=await f.runner.preview({selection:{...selection,perAccount:1},options:{...goal,partial:true}});assert.equal(preview.rows[0].evolutionComplete,true);
 const j=await run(f,{...selection,perAccount:1},{...goal,partial:true});assert.equal(j.rows[0].current.level,22);assert.deepEqual(writes(f).map(c=>c[0]),['evolve','evolve','power','tm']);
});
test('unattended malformed session state retries without skipping an account and later completes',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f),status=f.deps.api.sessionStatus;let bad=true;f.deps.api.sessionStatus=async()=>bad?{}:status();
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.ok(j.recovery.nextAt>j.updatedAt);assert.equal(j.accountIndex,0);assert.equal(writes(f).length,0);bad=false;j=await w.next();assert.equal(j.state,'done');assert.equal(j.completed['1'],1);assert.equal(j.recovery,null);
});
test('unattended incomplete task state retries before any activation or debit',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);let bad=true;f.deps.api.listTasks=async()=>bad?{}:[];
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.equal(f.calls.length,0);bad=false;j=await w.next();assert.equal(j.state,'done');assert.equal(j.completed['1'],1);
});
test('incomplete inventory responses preserve the saved warehouse and retry instead of treating it as empty',async()=>{
 await clearInventoryIndex();const f=fixture({1:[mon(1)]}),w=watchdog(f);await replaceAccountSnapshot(f.snapshot(1));const sync=f.deps.api.syncPokemon;let bad=true;f.deps.api.syncPokemon=async cid=>bad?{}:sync(cid);
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.equal(j.accountIndex,0);assert.equal((await getAccountSnapshot('1')).pokemon.length,1);bad=false;j=await w.next();assert.equal(j.state,'done');assert.equal(f.calls.filter(c=>c[0]==='login').length,1);
});
test('a transient power preview error resumes the evolved specimen without repeating evolution',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f),preview=f.deps.api.powerUpPreview;let bad=true;f.deps.api.powerUpPreview=async(...args)=>{if(bad)throw Object.assign(Error('service unavailable'),{status:503});return preview(...args);};
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.equal(j.rows[0].evolved,1);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);bad=false;j=await w.next();assert.equal(j.state,'done');assert.deepEqual(writes(f).map(c=>c[0]),['evolve','power','tm']);assert.equal(f.calls.filter(c=>c[0]==='login').length,1);
});
test('watchdog backoff is bounded, ignores early ticks, and manual stop survives restart',async()=>{
 const f=fixture(),w=watchdog(f);let reads=0;f.deps.api.sessionStatus=async()=>{reads++;return {};};
 let j=await run(f,selection,{...goal,unattended:true});const first=reads;await f.runner.tick();assert.equal(reads,first);
 const firstDelay=j.recovery.nextAt-j.updatedAt;j=await w.next();
 const secondDelay=j.recovery.nextAt-j.updatedAt;assert.ok(firstDelay>=1500&&firstDelay<=2100);assert.ok(secondDelay>=4000&&secondDelay<=4600);
 await f.runner.stop();const before=reads;f.runner=createTraining(f.deps);await f.runner.recover();await f.runner.tick();assert.equal(reads,before);assert.equal((await f.runner.status()).state,'paused');assert.equal((await f.runner.status()).recovery,null);
});
test('a pending evolution is only observed until a delayed result appears, then continues exactly once',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);f.deps.api.evolvePokemon=async(cid,id,b)=>{f.calls.push(['evolve',cid,id,b.target_dex_id]);throw Error('reply lost');};
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.ok(j.pending);assert.equal(j.recovery.phase,'verify');await w.next();assert.equal(writes(f).length,1);
 const m=f.mons.get(1)[0];m.pokemon_id=String(BigInt(m.pokemon_id)+100n);m.pokedex_id=464;m.form=852;m.cp+=500;m.move_fast=241;f.invs.get(1).candy[0].candy-=100;
 j=await w.next();assert.equal(j.state,'done');assert.equal(j.pending,null);assert.equal(j.rows[0].evolved,1);assert.deepEqual(writes(f).map(c=>c[0]),['evolve','power','tm']);assert.equal(j.rows[0].confirmedActions,3);
});
test('stopping pending verification preserves the intent and prevents automatic replay after restart',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);f.uncertain();const j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.ok(j.pending);await w.next();await f.runner.stop();const stopped=await f.runner.status();assert.equal(stopped.state,'review');assert.ok(stopped.pending);assert.equal(stopped.recovery,null);f.runner=createTraining(f.deps);await f.runner.recover();await f.runner.tick();assert.equal(writes(f).length,1);assert.equal((await f.runner.status()).pending.id,j.pending.id);
});
test('an unattended queued job resumes after restart while legacy mode retains manual recovery',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);await f.runner.queue({selection:{...selection,perAccount:1},options:{...goal,unattended:true}});f.runner=createTraining(f.deps);await f.runner.recover();assert.equal((await f.runner.status()).state,'waiting');assert.equal((await w.next()).state,'done');
 const other=fixture();await other.runner.queue({selection,options:goal});other.runner=createTraining(other.deps);await other.runner.recover();assert.equal((await other.runner.status()).state,'paused');
});
test('cleanup read failure recovers the owned session without training completed rows again',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f),status=f.deps.api.sessionStatus,deactivate=f.deps.api.deactivate;let bad=false;f.deps.api.sessionStatus=async()=>bad?{}:status();f.deps.api.deactivate=async cid=>{await deactivate(cid);bad=true;};
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');assert.equal(j.recovery.phase,'cleanup');const n=writes(f).length;j=await w.next();assert.equal(j.state,'waiting');assert.equal(j.recovery.phase,'cleanup');bad=false;j=await w.next();assert.equal(j.state,'done');assert.equal(j.session,null);assert.equal(writes(f).length,n);
});
test('unknown activation is observed without a duplicate login and resumes when the session appears',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);f.deps.api.activate=async cid=>{f.calls.push(['login',cid]);throw Error('reply lost');};
 let j=await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal(j.state,'waiting');await w.next();assert.equal(f.calls.filter(c=>c[0]==='login').length,1);f.online.add(1);j=await w.next();assert.equal(j.state,'done');assert.equal(f.calls.filter(c=>c[0]==='login').length,1);
});
test('permanent authorization denial pauses rather than endlessly retrying or skipping accounts',async()=>{
 const f=fixture({1:[mon(1)]});watchdog(f);f.deps.api.sessionStatus=async()=>{throw Object.assign(Error('forbidden'),{status:403});};const j=await run(f,selection,{...goal,unattended:true});assert.equal(j.state,'paused');assert.equal(j.recovery,null);assert.equal(j.accountIndex,0);assert.equal(writes(f).length,0);
});

// 0.3.44: reservation handoff never resumes an interrupted training plan.
test('reservation preempts unattended retry and records handoff without further debit',async()=>{
 const f=fixture({1:[mon(1)]}),w=watchdog(f);f.deps.api.powerUpPreview=async()=>{throw Object.assign(Error('preview unavailable'),{status:503});};
 await run(f,{...selection,perAccount:1},{...goal,unattended:true});assert.equal((await f.runner.status()).state,'waiting');await f.runner.preempt('定时任务');const j=await f.runner.status();assert.equal(j.preempted.by,'定时任务');assert.equal(j.stopRequested,true);assert.equal(j.recovery,null);assert.equal(await f.runner.busy(),false);await f.runner.tick();assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);f.runner=createTraining(f.deps);await f.runner.recover();await f.runner.tick();assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);
});
test('reservation preemption retains uncertain debit as busy and never replays it',async()=>{
 const f=fixture({1:[mon(1)]});f.uncertain();await run(f,{...selection,perAccount:1},{...goal,unattended:true});await f.runner.preempt('定时任务');assert.equal(await f.runner.busy(),true);assert.ok((await f.runner.status()).pending);await f.runner.preempt('定时任务');assert.equal(writes(f).length,1);
});
test('reservation during in-flight evolution finishes readback, records preemption and skips power/TMs',async()=>{
 const f=fixture({1:[mon(1)]});const evolve=f.deps.api.evolvePokemon;f.deps.api.evolvePokemon=async(...args)=>{const r=await evolve(...args);await f.runner.preempt('抢断');return r;};await run(f,{...selection,perAccount:1},goal);const j=await f.runner.status();assert.equal(j.preempted.by,'抢断');assert.equal(j.pending,null);assert.equal(await f.runner.busy(),false);assert.deepEqual(writes(f).map(c=>c[0]),['evolve']);assert.ok(j.log.some(e=>e.text.includes('被预约')));
});

for(const complete of [true,false]){
 test('two Drilbur share their first bag and box; '+(complete?'complete results need no further reads':'ID-only results share one extra box read'),async()=>{
  await clearInventoryIndex();
  const rows=[1,2].map(n=>mon(n,{dex:529,form:1991,family_id:529,pokemon_name:'Drilbur'}));
  const f=fixture({1:rows}),api=f.deps.api;
  f.invs.get(1).candy[0].family_id=529;
  let bagReads=0;const bag=api.syncInventory,evolve=api.evolvePokemon;
  api.syncInventory=async(...args)=>{bagReads++;return bag(...args);};
  api.evolvePokemon=async(...args)=>{
   const reply=await evolve(...args),id=reply.evolved_pokemon.pokemon_id;
   const mon=f.mons.get(1).find(m=>m.pokemon_id===id);mon.pokemon_name='Excadrill';
   return complete?{status:'SUCCESS',evolvedPokemon:structuredClone(mon)}:reply;
  };
  const j=await run(f,{...selection,speciesId:529},{execution:'rotation',evolve:'target',targetDex:530,targetForm:1994,power:'keep'});
  assert.equal(j.completed['1'],2,j.message);assert.equal(j.state,'done');
  assert.equal(writes(f).length,2);assert.equal(new Set(writes(f).map(c=>c[2])).size,2);
  assert.equal(bagReads,1);assert.equal(f.calls.filter(([kind])=>kind==='read').length,complete?1:2);
  assert.deepEqual((await getAccountSnapshot('1')).pokemon.map(m=>m.speciesId),[530,530]);
 });
}
test('acknowledged snapshot updates one ID; a newer full snapshot invalidates the delta base',async()=>{
 await clearInventoryIndex();const f=fixture(),snap=at=>{const s=f.snapshot(1);s.capturedAt=s.account.capturedAt=at;return s;};
 const original=snap(10);await applyTrainingSnapshot(original,[]);
 const oldKey=original.pokemon[0].key;f.mons.get(1)[0]=mon(9,{dex:464,form:852});
 const update=snap(20);await applyTrainingSnapshot(update,[],{baseAt:10,oldKey,newKey:update.pokemon[0].key});
 assert.equal((await getStoredPokemon(original.pokemon[1].key)).trainingUpdatedAt,10);
 assert.equal(await getStoredPokemon(oldKey),null);
 const next=snap(30);next.pokemon.pop();await applyTrainingSnapshot(next,[],{baseAt:10,oldKey,newKey:next.pokemon[0].key});
 assert.equal((await getAccountSnapshot('1')).pokemon.length,1);
});
