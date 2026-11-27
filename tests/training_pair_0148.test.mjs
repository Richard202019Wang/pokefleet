import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createTraining,TRAINING_KEY} from '../extension/lib/training.js';
import {resolveEvolvedPokemon} from '../extension/lib/training_identity.js';
import {trainingStopJournal,TRAINING_RISK_KEY} from '../extension/lib/training_stop.js';

const catalog=JSON.parse(readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const selection={accountIds:['8'],speciesId:529,perAccount:2,policy:'iv',maxOnly:true,nonShinyOnly:true};
const options={execution:'online',evolve:'target',targetDex:530,targetForm:1994,power:'keep',unattended:true};
const specimen=i=>({id:String(20000000000000001n+BigInt(i)),pokedex_id:529,form:1991,family_id:529,cp:500,level:20,
  individual_attack:15-i,individual_defense:13,individual_stamina:11,move_fast:220,move_charged_1:63,dynamax:1});
function fixture({mode='thin',count=2,candy=100,existing=false,rejectSecond=false,stopFirst=false,stopBeforeSecond=false,unknown=false,boxUnavailable=false,goals=true}={}){
  const box=Array.from({length:count},(_,i)=>specimen(i));
  if(existing)box.push({...specimen(3),pokedex_id:530,form:1994});
  const state={}, calls=[], saves=[];
  const storage={get:async k=>({[k]:structuredClone(state[k])}),set:async values=>{
    Object.assign(state,structuredClone(values));
    if(stopBeforeSecond && values[TRAINING_KEY]?.pending?.companion?.phase==='submitting')runner.cancelNow();
  }};
  const inv=()=>({player_level:45,stardust:20000,candy:[{family_id:529,candy,xl_candy:0}],items:[]});
  const api={sessionStatus:async()=>({sessions:[{credential_id:8,status:'online'}],max_sessions:1}),listTasks:async()=>[],
    syncInventory:async()=>{calls.push('items');return inv();},
    syncPokemon:async()=>{calls.push('box');if(boxUnavailable&&calls.includes('evolve'))throw Error('box unavailable');return {pokemon:structuredClone(box)};},
    evolvePokemon:async(cid,id,branch)=>{
      calls.push('evolve');const second=calls.filter(n=>n==='evolve').length===2;
      if(second&&rejectSecond)return {status:'NOT_ALLOWED'};
      if(second&&unknown)throw Error('response lost');
      const m=box.find(p=>p.id===id);assert.ok(m&&m.pokedex_id===529);
      candy-=branch.candy_cost;m.pokedex_id=branch.target_dex_id;m.form=branch.target_form;m.id=String(BigInt(id)+80n);
      if(stopFirst&&!second)runner.cancelNow();
      return {status:'SUCCESS',...(mode==='none'?{}:{evolved_pokemon:mode==='full'?structuredClone(m):{id:m.id}})};
    }};
  const deps={api,storage,lock:{acquireOperation:async()=>{},renewOperation:async()=>true,releaseOperation:async()=>{}},
    loadCatalog:async()=>catalog,saveSnapshot:async s=>saves.push(s),delay:async()=>{}};
  const runner=createTraining(deps);
  async function run(){
    await runner.queue({selection,options,...(goals?{goals:[{selection,options}]}:{})});
    await runner.tick();return runner.status();
  }
  return {run,runner,api,storage,state,box,calls,saves,deps};
}
for(const [mode,boxes] of [['thin',2],['full',1],['none',2]])for(const goals of [true,false]){
 test('two independent evolutions, receipts '+mode+', goal slots '+goals,async()=>{
   const f=fixture({mode,goals});const j=await f.run();
   assert.equal(j.state,'done',JSON.stringify(j.log.slice(-4)));
   assert.equal(f.calls.filter(x=>x==='box').length,boxes,JSON.stringify(f.calls));
   assert.equal(f.calls.filter(x=>x==='items').length,1);assert.equal(f.calls.filter(x=>x==='evolve').length,2);
   assert.equal(j.rows.length,2);assert.deepEqual(j.rows.map(r=>[r.confirmedActions,r.state]),[[1,'done'],[1,'done']]);
   assert.equal(new Set(j.rows.map(r=>r.instanceId)).size,2);if(goals)assert.equal(j.goalReports[0].attained,2);
 });
}
for(const arg of [{count:1},{candy:70},{existing:true}]){
 test('respect quantity, family budget and existing goal '+JSON.stringify(arg),async()=>{
   const f=fixture(arg);const j=await f.run();
   assert.equal(f.calls.filter(x=>x==='evolve').length,1,JSON.stringify(j.log));
   assert.equal(j.goalReports[0].attained,arg.existing?2:1);assert.equal(j.state,'done');
 });
}
test('stop after first submission prevents the companion write',async()=>{
 const f=fixture({stopFirst:true});await f.run();assert.equal(f.calls.filter(x=>x==='evolve').length,1);
});
test('explicit second rejection is reported, with first evolution retained',async()=>{
 const f=fixture({rejectSecond:true});const j=await f.run();
 assert.equal(f.calls.filter(x=>x==='evolve').length,2);assert.equal(j.rows[0].state,'done');
 assert.equal(j.rows[1].state,'failed');assert.match(j.rows[1].message,/NOT_ALLOWED/);
});
test('lost companion response is durable, restart and manual reads never re-submit either debit',async()=>{
 const f=fixture({unknown:true,boxUnavailable:true});await f.run();
 const job=f.state[TRAINING_KEY];assert.ok(job.pending?.companion);
 const journal=trainingStopJournal({api:f.api,storage:f.storage});await journal.capture(job,'session',TRAINING_KEY);
 assert.equal(f.state[TRAINING_RISK_KEY]['8'].intents.length,2);
 const restart=createTraining(f.deps);await restart.recover();await restart.reconcile();
 assert.equal(f.calls.filter(x=>x==='evolve').length,2);
});

test('unconfirmed second evolution retains its own journal after the first has been verified',async()=>{
 const f=fixture({unknown:true});const job=await f.run();
 assert.equal(job.rows[0].state,'done');
 assert.equal(job.rows[0].confirmedActions,1);assert.equal(job.pending.key,job.rows[1].key);
 assert.equal(job.pending.companion,undefined);
 await f.runner.reconcile();
 assert.equal(f.calls.filter(x=>x==='evolve').length,2);
});

test('a stop between persisting the second intent and its POST leaves a not-sent receipt',async()=>{
 const f=fixture({stopBeforeSecond:true});await f.run();
 assert.equal(f.calls.filter(x=>x==='evolve').length,1);
 assert.equal(f.state[TRAINING_KEY].pending.companion.phase,'not-sent');
});
test('two indistinguishable originals without server IDs use independent observations',async()=>{
 const f=fixture({mode:'none'});f.box[1].individual_attack=f.box[0].individual_attack;
 const j=await f.run();assert.equal(j.state,'done');
 assert.equal(f.calls.filter(x=>x==='box').length,3);
 assert.equal(new Set(j.rows.map(r=>r.instanceId)).size,2);
});
test('a shiny or ordinary form cannot fill the second slot',async()=>{
 const f=fixture({count:3});f.box[1].shiny=true;f.box[2].dynamax=0;
 const j=await f.run();assert.equal(j.goalReports[0].attained,1);
 assert.equal(f.calls.filter(x=>x==='evolve').length,1);
});

test('a stale explicit result ID cannot substitute a previously owned target Pokémon',()=>{
 const before={instanceId:'11',speciesId:529,form:1991};
 const oldTarget={instanceId:'12',speciesId:530,form:1994};
 assert.throws(()=>resolveEvolvedPokemon([oldTarget],{before,resultInstanceId:'12',
   beforeInstanceIds:['11','12'],action:{branch:{target_dex_id:530,target_form:1994}}},catalog),/既有精灵/);
});
