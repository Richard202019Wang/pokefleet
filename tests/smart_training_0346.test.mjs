import {createAccountParallel} from '../extension/lib/account_parallel.js';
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
test('smart distribution rotates accounts, converts all regular candy and no power/evolution/TM',async()=>{const f=prep(),j=await go(f,smart());assert.equal(j.state,'done',j.message);assert.equal(f.calls.filter(c=>c[0]==='candy').length,2);assert.equal(f.calls.filter(c=>['evolve','power','tm'].includes(c[0])).length,0);assert.ok(j.rows.every(r=>r.smartDone));assert.ok([...f.invs.values()].every(v=>v.items.find(i=>i.item_id===1301).count===0));});
test('conversion then cultivation uses existing evolution gate and reports unmet goals',async()=>{const f=prep();f.invs.get(2).items.find(i=>i.item_id===1106).count=0;const j=await go(f,smart({continueTraining:true,targetLevel:22}));assert.equal(j.state,'done',j.message);assert.ok(f.calls.some(c=>c[0]==='power'&&c[1]===1));assert.ok(!f.calls.some(c=>['power','tm'].includes(c[0])&&c[1]===2));assert.equal(j.goalReports.length,2);assert.equal(j.goalReports.find(r=>r.credentialId==='2').attained,0);});
test('lost conversion response with changed inventory is reconciled without duplicate consumption',async()=>{const f=prep(),old=f.deps.api.useRareCandy;f.deps.api.useRareCandy=async(...args)=>{await old(...args);throw Error('lost response');};const j=await go(f,smart());assert.equal(j.state,'done',j.message);assert.equal(f.calls.filter(c=>c[0]==='candy').length,2);});
test('ambiguous conversion remains pending and never auto replays',async()=>{const f=prep();f.deps.api.useRareCandy=async(...a)=>{f.calls.push(['candy',...a]);throw Error('timeout');};const j=await go(f,smart());assert.equal(j.state,'review',j.message);assert.ok(j.pending);await f.runner.tick();assert.equal(f.calls.filter(c=>c[0]==='candy').length,1);});
test('second run after spending all candy emits no additional conversions',async()=>{const f=prep();await go(f,smart());const n=f.calls.filter(c=>c[0]==='candy').length;const j=await go(f,smart());assert.equal(j.state,'done');assert.equal(f.calls.filter(c=>c[0]==='candy').length,n);});

test('048 fallback ignores Max/shiny filters and consumes all enabled candy when no primary matches',async()=>{
 const f=fixture({1:[mon(1,{dex:888,form:0,family_id:888,bread_mode:0,shiny:true})]}),inv=f.invs.get(1);inv.candy=[{family_id:888,candy:3000,xl_candy:1000}];inv.items.push({item_id:1301,count:80},{item_id:1302,count:7});
 await f.runner.queue({selection:{...selection,accountIds:['1']},options:{execution:'rotation',power:'keep'},smart:{smart:{type:'fire',maxType:'gigantamax',nonShiny:true,overflow:false,continueTraining:true},regular:{enabled:true,mode:'all',budget:1000},xl:{enabled:true,mode:'all',budget:100}}});await f.runner.tick();const j=await f.runner.status();
 assert.equal(j.state,'done',j.message);assert.deepEqual(f.calls.filter(c=>c[0]==='candy').map(c=>[c[2],c[3],c[4]]),[[888,80,1301],[888,7,1302]]);assert.equal(f.calls.filter(c=>['power','evolve','tm'].includes(c[0])).length,0);assert.equal(new Set(j.rows.map(r=>r.key)).size,2);assert.equal(j.accountResults[0].outcome,'done');
});
test('048 definitive fallback rejection advances 890 to 888; unknown response never advances',async()=>{
 const make=()=>{const f=fixture({1:[mon(1,{dex:890,form:0,family_id:890}),mon(2,{dex:888,form:0,family_id:888})]});const inv=f.invs.get(1);inv.candy=[{family_id:890,candy:0,xl_candy:0},{family_id:888,candy:0,xl_candy:0}];inv.items.push({item_id:1301,count:20});f.deps.api.useRareCandy=async(cid,dex,count,item)=>{f.calls.push(['candy',cid,dex,count,item]);if(dex===890)throw Object.assign(Error('unavailable'),{status:400});inv.items.find(i=>i.item_id===item).count-=count;inv.candy.find(c=>c.family_id===dex).candy+=count;return {status:'SUCCESS'};};return f;};
 const args={selection:{...selection,accountIds:['1']},options:{execution:'rotation',power:'keep'},smart:{smart:{type:'fire'},regular:{enabled:true,mode:'all',budget:1000},xl:{enabled:false}}};
 const f=make();await f.runner.queue(args);await f.runner.tick();const j=await f.runner.status();assert.equal(j.state,'done',j.message);assert.deepEqual(f.calls.filter(c=>c[0]==='candy').map(c=>c[2]),[890,888]);assert.equal(j.rows[0].smartDone,true);assert.equal(j.rows[0].confirmedSpent.items[1301],20);
 const u=make();u.deps.api.useRareCandy=async(cid,dex)=>{u.calls.push(['candy',cid,dex]);throw Error('lost response');};await u.runner.queue(args);await u.runner.tick();assert.equal((await u.runner.status()).state,'review');assert.deepEqual(u.calls.filter(c=>c[0]==='candy').map(c=>c[2]),[890]);
});
test('048 stronger candidate pinning prevents an old ready specimen satisfying the replacement goal',async()=>{
 const f=fixture({1:[mon(1,{dex:464,form:852,bread_mode:1,level:50,attack:10}),mon(2,{dex:112,form:849,bread_mode:1,attack:15})]});
 await f.runner.queue({selection:{...selection,accountIds:['1']},options:{execution:'rotation',power:'keep'},smart:smart({continueTraining:true,targetLevel:22})});await f.runner.tick();const j=await f.runner.status();assert.equal(j.state,'done',j.message);assert.ok(f.calls.some(c=>c[0]==='evolve'&&c[2]===mon(2).pokemon_id));assert.ok(f.calls.some(c=>c[0]==='power'));assert.equal(j.goalReports[0].attained,1);
});

test('055 parallel smart candy shares total budget, clears eligible inventory and merges reports',async()=>{
 const f=prep();f.deps.api.sessionStatus=async()=>({max_sessions:2,sessions:[...f.online].map(credential_id=>({credential_id,status:'online'}))});
 f.deps.storage.remove=async k=>{delete f.store[k];};
 f.runner=createAccountParallel({kind:'training',makeWorker:createTraining,options:f.deps});
 await f.runner.queue({selection:{...selection,accountIds:['1','2']},options:{execution:'rotation',concurrency:2},smart:{...smart(),regular:{enabled:true,mode:'all',budget:400}}});await f.runner.tick();
 const j=await f.runner.status();assert.equal(j.state,'done',j.message);assert.equal(j.concurrentAccounts,2);assert.equal(f.calls.filter(c=>c[0]==='candy').reduce((n,c)=>n+c[3],0),400);assert.equal(j.accountResults.length,2);assert.equal(f.online.size,0);
});

test('055 first account without candidates does not hide another lane target reports or retry context',async()=>{
 const f=prep();f.mons.set(1,[]);f.deps.api.sessionStatus=async()=>({max_sessions:2,sessions:[...f.online].map(credential_id=>({credential_id,status:'online'}))});f.deps.storage.remove=async k=>{delete f.store[k];};
 f.runner=createAccountParallel({kind:'training',makeWorker:createTraining,options:f.deps});
 await f.runner.queue({selection:{...selection,accountIds:['1','2']},options:{execution:'rotation',concurrency:2},smart:smart({continueTraining:true,targetLevel:22})});await f.runner.tick();const j=await f.runner.status();assert.equal(j.state,'done',j.message);assert.ok(j.goals?.length);assert.ok(j.goalReports.some(r=>r.credentialId==='2'));assert.deepEqual(Object.keys(j.smartAccounts).sort(),['1','2']);
});

test('124 acknowledged candy needs only initial inventory; no checking state or final refresh',async()=>{
 const f=prep(),phases=[];f.deps.emit=event=>phases.push(event.job?.pending?.phase);
 f.runner=createTraining(f.deps);
 const j=await go(f,smart());
 assert.equal(j.state,'done',j.message);
 assert.equal(f.calls.filter(c=>c[0]==='read').length,2);
 assert.equal(phases.includes('checking'),false);
});
