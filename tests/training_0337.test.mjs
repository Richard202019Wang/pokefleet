import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {selectRotationAccounts,rotationSelectionFromSaved,sortAccountCredentials} from '../extension/lib/account_selection.js';
import {selectTrainingPokemon} from '../extension/lib/training_selection.js';
import {planPokemon} from '../extension/lib/training_plan.js';import {createTraining} from '../extension/lib/training.js';
import {resolveEvolvedPokemon} from '../extension/lib/training_identity.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const base={key:'1:2422050721214595924',credentialId:'1',instanceId:'2422050721214595924',speciesId:111,form:846,name:'Rhyhorn',level:20,cp:1000,moveFast:233,moveCharged1:95,familyId:111,attackIv:15,defenseIv:14,staminaIv:13};
const resources={dust:1e6,candy:1000,xl:1000,items:{1106:10,1201:30,1202:30},playerLevel:70};
const table=Array.from({length:60},(_,i)=>({number_of_upgrades:i+1,total_stardust_cost:(i+1)*1000,total_candy_cost:(i+1)*2,total_xl_candy_cost:0}));
test('range uses rotation label sorting and full-list ordinals before protected filtering',()=>{
 const creds=[{id:3,label:'a2'},{id:2,label:'a10'},{id:1,label:'a1'},{id:4,label:'a2'}];assert.deepEqual(sortAccountCredentials(creds).map(c=>c.id),[1,2,3,4]);
 assert.deepEqual(selectRotationAccounts({mode:'range',from:2,to:4,order:'reverse'},creds,[3]).map(c=>[c.id,c.ordinal]),[[4,4],[2,2]]);
 assert.deepEqual(selectRotationAccounts({mode:'selected',selectedIds:[4,1]},creds,[1]).map(c=>c.id),[4]);
 assert.throws(()=>selectRotationAccounts({mode:'range',from:9,to:10},creds),/序号/);
});
test('rotation saved settings and exact name lists preserve order without selecting missing names',()=>{
 const saved=rotationSelectionFromSaved({'fleet-pool=names':true,'fleet-name-text':'Beta\nAlpha','fleet-account-order':'reverse',_selectedIds:[2]});
 assert.deepEqual(selectRotationAccounts(saved,[{id:1,label:'Alpha'},{id:2,auth_username:'Beta'}]).map(c=>c.id),[1,2]);
 assert.throws(()=>selectRotationAccounts({...saved,text:'Alph'},[{id:1,label:'Alpha'}]),/未找到/);
});
test('attack IV outranks overall IV; equal attack uses CP, independently per account',()=>{
 const rows=[{...base,key:'1:a',attackIv:14,cp:3000,iv:98},{...base,key:'1:b',attackIv:15,cp:1000,iv:70},{...base,key:'1:c',attackIv:15,cp:2000,iv:60},{...base,key:'2:d',credentialId:'2',attackIv:13}];
 assert.deepEqual(selectTrainingPokemon(rows,{speciesId:111,policy:'attack'}).chosen.map(r=>r.key),['1:c','2:d']);
});
test('existing middle stage wins before attack rank and consumes just its remaining evolution cost',()=>{
 const middle={...base,key:'1:2',instanceId:'2',speciesId:112,form:849,attackIv:10},rows=[base,middle];
 const options={speciesId:111,preferAdvanced:true,catalog,policy:'attack',goal:{evolve:'target',targetDex:464,targetForm:852}};
 assert.equal(selectTrainingPokemon(rows,options).chosen[0].key,middle.key);
 const plan=planPokemon(catalog,middle,resources,options.goal);assert.equal(plan.path.length,1);assert.equal(plan.cost.candy,100);
 assert.equal(selectTrainingPokemon(rows,{...options,preferAdvanced:false}).chosen[0].key,base.key);
 assert.equal(selectTrainingPokemon(rows,{...options,goal:{evolve:'target',targetDex:112,targetForm:849}}).chosen[0].key,base.key);
});
test('max ignores the old 40 default, custom target stays editable, locked second slot is optional',()=>{
 assert.equal(planPokemon(catalog,base,resources,{power:'max',targetLevel:40},table).target.level,50);
 assert.equal(planPokemon(catalog,base,resources,{power:'level',targetLevel:43.5},table).target.level,43.5);
 const p=planPokemon(catalog,base,resources,{secondUnlockedOnly:true,secondTargets:[95]});assert.deepEqual(p.options.secondTargets,[]);
 assert.throws(()=>planPokemon(catalog,base,resources,{secondTargets:[95]}),/未解锁/);
});
function fixture({count=1,changeId=false,delayRead=false,uncertain=false,responseId=false}={}){
 const store={},calls=[],reads={pokemon:0},mons=new Map(),invs=new Map(),online=new Set(),stored=[],hidden=new Map();let owner;
 for(let cid=1;cid<=count;cid++){
  const id=String(BigInt(base.instanceId)+BigInt(cid));stored.push({...base,key:`${cid}:${id}`,credentialId:String(cid),instanceId:id});
  mons.set(cid,[{pokemon_id:id,pokedex_id:111,form:846,pokemon_name:'Rhyhorn',family_id:111,level:20,cp:1000,individual_attack:15,individual_defense:14,individual_stamina:13,move_fast:233,move_charged_1:95},
    {pokemon_id:String(BigInt(id)+10000n),pokedex_id:112,form:849,family_id:111,level:20,cp:1200,individual_attack:15,individual_defense:14,individual_stamina:13,move_fast:233,move_charged_1:95}]);
  invs.set(cid,{stardust:1e6,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:100}],items:[{item_id:1106,count:10},{item_id:1201,count:30},{item_id:1202,count:30}]});
 }
 const api={sessionStatus:async()=>({max_sessions:1,sessions:[...online].map(credential_id=>({credential_id,status:'online'}))}),listTasks:async()=>[],
 activate:async cid=>{calls.push(['login',cid]);online.add(cid);},deactivate:async cid=>{calls.push(['logout',cid]);online.delete(cid);},
 syncInventory:async cid=>structuredClone(invs.get(cid)),syncPokemon:async cid=>{reads.pokemon++;if(hidden.get(cid)>0){hidden.set(cid,hidden.get(cid)-1);return {pokemon:structuredClone(mons.get(cid).slice(1))};}return {pokemon:structuredClone(mons.get(cid))};},
 powerUpPreview:async()=>({cost_table:table}),
 evolvePokemon:async(cid,id,b)=>{calls.push(['evolve',cid,id,b.target_dex_id]);const m=mons.get(cid).find(m=>m.pokemon_id===id);assert.equal(m,mons.get(cid)[0],'never substitute pre-existing middle stage');
  if(uncertain)throw Error('reply lost');m.pokedex_id=b.target_dex_id;m.form=b.target_form;m.cp+=100;invs.get(cid).candy[0].candy-=b.candy_cost;if(b.item_required)invs.get(cid).items.find(i=>i.item_id===b.item_required).count--;
  if(changeId)m.pokemon_id=String(BigInt(m.pokemon_id)+100n);if(delayRead)hidden.set(cid,2);return {status:'SUCCESS',...responseId?{evolved_pokemon:{pokemon_id:m.pokemon_id}}:{}};},
 powerUpPokemon:async(cid,id,n)=>{calls.push(['power',cid,id]);mons.get(cid)[0].level+=n/2;invs.get(cid).candy[0].candy-=n*2;return {status:'SUCCESS'};},
 useTrainingTM:async(cid,id,item)=>{calls.push(['tm',cid,id]);mons.get(cid)[0].move_fast=297;invs.get(cid).items.find(i=>i.item_id===item).count--;return {status:'SUCCESS'};}};
 const deps={api,storage:{get:async k=>({[k]:structuredClone(store[k])}),set:async v=>Object.assign(store,structuredClone(v))},lock:{acquireOperation:async x=>owner=x.owner,renewOperation:async x=>x===owner,releaseOperation:async()=>owner=null},getPokemon:async k=>stored.find(r=>r.key===k),loadCatalog:async()=>catalog,delay:async()=>{}};
 return {runner:createTraining(deps),deps,stored,mons,invs,calls,reads,store};
}
const goal={execution:'rotation',evolve:'target',targetDex:464,targetForm:852,power:'level',targetLevel:22,fastTargets:[297]};
test('direct ten-account rotation logs each account in once, evolves twice and uses four writes without duplicate reads',async()=>{
 const f=fixture({count:10});await f.runner.queue({keys:f.stored.map(r=>r.key),options:goal});assert.equal(f.calls.length,0,'no preview login');await f.runner.tick();const j=await f.runner.status();assert.equal(j.state,'done');assert.ok(j.rows.every(r=>r.state==='done'),JSON.stringify(j.rows.map(r=>r.message)));
 assert.equal(f.calls.filter(c=>c[0]==='login').length,10);assert.equal(f.calls.filter(c=>c[0]==='logout').length,10);assert.equal(f.reads.pokemon,50,'one initial read + one per write for each account');
});
for(const responseId of [false,true])test(`changed evolution IDs continue through stage 3, power and TM (response ID ${responseId})`,async()=>{
 const f=fixture({changeId:true,delayRead:true,responseId});await f.runner.queue({keys:[f.stored[0].key],options:goal});await f.runner.tick();const j=await f.runner.status();assert.equal(j.rows[0].state,'done',j.message);assert.equal(j.rows[0].current.speciesId,464);assert.equal(j.rows[0].current.level,22);assert.equal(j.rows[0].current.moveFast,297);
 assert.equal(j.rows[0].instanceId,String(BigInt(f.stored[0].instanceId)+200n));assert.equal(f.calls.filter(c=>c[0]==='evolve').length,2);
});
test('uncertain evolution never substitutes the pre-existing second stage or repeats the write after restart',async()=>{
 const f=fixture({uncertain:true});await f.runner.queue({keys:[f.stored[0].key],options:goal});await f.runner.tick();assert.equal((await f.runner.status()).state,'review');
 const restart=createTraining(f.deps);await restart.recover();await restart.reconcile();await restart.tick();assert.equal(f.calls.filter(c=>c[0]==='evolve').length,1);
});
test('ambiguous new evolution identities stop instead of picking highest CP',()=>{
 const next={...base,speciesId:112,form:849};assert.throws(()=>resolveEvolvedPokemon([{...next,instanceId:'2'},{...next,instanceId:'3'}],{before:base,action:{branch:{target_dex_id:112}},beforeInstanceIds:[base.instanceId]}),/唯一/);
});
test('direct rotation skips unfundable account before debit and proceeds to next account',async()=>{
 const f=fixture({count:2});f.invs.get(1).candy[0].candy=0;await f.runner.queue({keys:f.stored.map(r=>r.key),options:goal});await f.runner.tick();const j=await f.runner.status();assert.equal(j.rows[0].state,'skipped');assert.equal(j.rows[1].state,'done');assert.equal(f.calls.filter(c=>c[0]==='evolve'&&c[1]===1).length,0);
});

test('advanced priority keeps candidates visible when already final or highest has multiple branches',()=>{
 for(const row of [{...base,speciesId:464,form:852},{...base,speciesId:133,form:0}]){
  const result=selectTrainingPokemon([row],{speciesId:row.speciesId,preferAdvanced:true,catalog,goal:{evolve:'highest'}});assert.equal(result.chosen.length,1);
 }
});
