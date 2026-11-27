import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {createAccountParallel} from '../extension/lib/account_parallel.js';import {createTraining} from '../extension/lib/training.js';
import {TRAINING_RISK_KEY,TRAINING_HISTORY_KEY,trainingStopJournal} from '../extension/lib/training_stop.js';
const full=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url))),catalog={...full,pokemon:{111:full.pokemon[111]},branches:{},rules:{}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));async function until(f){for(let i=0;i<500;i++){if(await f())return;await sleep(10);}throw Error('condition timeout');}
function fixture(mode='candy'){
 const data={},calls=[],online=new Set();let owner=null;const stock={get:async k=>({[k]:structuredClone(data[k])}),set:async v=>Object.assign(data,structuredClone(v)),remove:async k=>delete data[k]};
 const mon=cid=>({pokemon_id:String(2422050721214595924n+BigInt(cid)),pokedex_id:111,form:846,family_id:111,pokemon_name:'Rhyhorn',level:20,cp:1000,move_fast:233,move_charged_1:95});
 const api={sessionStatus:async()=>({max_sessions:54,sessions:[...online].map(credential_id=>({credential_id,status:'online'}))}),listTasks:async()=>[],activate:async cid=>{calls.push(['login',cid]);online.add(cid);},deactivate:async cid=>{calls.push(['logout',cid]);online.delete(cid);},syncInventory:async()=>({stardust:100000,player_level:40,candy:[{family_id:111,candy:1000,xl_candy:10}],items:[{item_id:1301,count:100},{item_id:1201,count:20}]}),syncPokemon:async cid=>({pokemon:[mon(cid)]}),useRareCandy:async cid=>{calls.push(['consume',cid]);return new Promise(()=>{});},useTrainingTM:async cid=>{calls.push(['consume',cid]);return new Promise(()=>{});}};
 const lock={acquireOperation:async x=>{if(owner&&owner!==x.owner)throw Error('busy');owner=x.owner;},renewOperation:async x=>owner===x,releaseOperation:async x=>{if(owner===x)owner=null;}};
 const options={api,storage:stock,lock,loadCatalog:async()=>catalog,getPokemon:async()=>null,delay:async()=>{},timeoutMs:50};
 const create=()=>createAccountParallel({kind:'training',makeWorker:createTraining,options});const runner=create();
 const config={selection:{accountIds:Array.from({length:2836},(_,i)=>String(i+1)),speciesId:111,policy:'iv',perAccount:1},options:{execution:'rotation',concurrency:54,fastTargets:mode==='tm'?[241]:[]},...(mode==='candy'?{smart:{regular:{enabled:true,mode:'fixed',amount:1,reserve:0,budget:1000000,accountCap:10000},xl:{enabled:false},smart:{batch:{text:'111,1,10'}}}}:{})};
 return {data,calls,api,online,runner,create,config,stock,options,get owner(){return owner;}};
}
for(const mode of ['candy','tm'])test(`2836 accounts / 54 lanes: hung ${mode} requests cannot block stop or cleanup`,async()=>{
 const f=fixture(mode);await f.runner.queue(f.config);const running=f.runner.tick();await until(()=>f.calls.filter(c=>c[0]==='consume').length===54);
 const count=f.calls.filter(c=>c[0]!=='logout').length,t=Date.now(),stopped=await f.runner.stop();assert.ok(Date.now()-t<1500,'stop acknowledgement is bounded and does not await hung calls');assert.equal(stopped.state,'stopped');
 await running;await until(async()=>(await f.runner.status()).cleanup?.finishedAt);assert.equal(f.owner,null);assert.equal(f.online.size,0);assert.equal(await f.runner.busy(),false);assert.equal(f.runner.inFlight(),false);
 assert.equal(f.calls.filter(c=>c[0]!=='logout').length,count);assert.equal(Object.keys(f.data[TRAINING_RISK_KEY]).length,54);assert.ok(Object.values(f.data[TRAINING_RISK_KEY]).every(r=>r.intents.length===1));
 await f.runner.stop();assert.equal((await f.runner.status()).log.filter(e=>e.text.includes('停止信号已生效')).length,1);
 const restarted=f.create();await restarted.recover();await restarted.tick();assert.equal(f.calls.filter(c=>c[0]!=='logout').length,count);assert.equal((await restarted.status()).state,'stopped');
 await restarted.guard('/api/session/activate','POST',{credential_id:100});await restarted.guard('/api/session/activate','POST',{credential_id:1});
 const job=await restarted.status();await restarted.clearRecords({jobId:job.id});assert.ok(f.data[TRAINING_HISTORY_KEY][job.id]);assert.equal(Object.keys(f.data[TRAINING_RISK_KEY]).length,54);
});
test('cleanup times out per CID, keeps isolation, and reports completion',async()=>{
 const f=fixture();f.api.deactivate=()=>new Promise(()=>{});f.online.add(1);const j=trainingStopJournal({...f.options,timeoutMs:15});await j.capture({id:'a',session:{cid:'1'},pending:null},'session','job');let progress;
 const rows=await j.cleanup([{cid:'1'}],async(r,done)=>{progress={rows:r,done};});assert.equal(progress.done,true);assert.equal(rows[0].state,'failed');assert.ok((await j.risks())['1']);
});

test('stop during admission cancels before the next activate and allows a clean new batch',async()=>{
 const f=fixture();let entered=false;f.api.sessionStatus=async()=>{entered=true;return new Promise(()=>{});};
 const launch=f.runner.queue(f.config);await until(()=>entered);await f.runner.stop();await assert.rejects(launch,/停止/);assert.equal(f.calls.length,0);assert.equal(f.owner,null);
});
test('disabled skill parallelism serializes TM requests across accounts',async()=>{
 const f=fixture('tm');let active=0,peak=0;const learned=new Set();f.api.syncPokemon=async cid=>({pokemon:[{pokemon_id:String(2422050721214595924n+BigInt(cid)),pokedex_id:111,form:846,family_id:111,pokemon_name:'Rhyhorn',level:20,cp:1000,move_fast:learned.has(cid)?241:233,move_charged_1:95}]});f.api.useTrainingTM=async cid=>{active++;peak=Math.max(peak,active);await sleep(10);learned.add(cid);active--;return {status:'SUCCESS'};};
 f.config.selection.accountIds=['1','2','3'];f.config.options.skillParallel=false;await f.runner.queue(f.config);await f.runner.tick();assert.equal(peak,1);assert.equal(learned.size,3);assert.equal((await f.runner.status()).state,'done');
});

test('a due retry resumes while another lane is still awaiting a remote request',async()=>{
 const f=fixture();f.config.selection.accountIds=['1','2'];f.config.options.unattended=true;
 const original=f.api.syncInventory;let reads=0;
 f.api.syncInventory=async cid=>{if(Number(cid)===1&&reads++===0)throw Object.assign(Error('Rate limit exceeded'),{status:429});return original(cid);};
 await f.runner.queue(f.config);const running=f.runner.tick();
 await until(()=>f.calls.some(c=>c[0]==='consume'&&c[1]===2));
 await sleep(5700);
 try{assert.ok(f.calls.some(c=>c[0]==='consume'&&c[1]===1),'lane 1 retries before lane 2 completes');}
 finally{await f.runner.stop();await running;}
});

test('three requested specimens with only two eligible still trains both and reports one missing',async()=>{
 const f=fixture('tm'),learned=new Set();f.config.selection.accountIds=['1'];f.config.selection.perAccount=3;
 f.config.goals=[{selection:{speciesId:111,perAccount:3},options:{power:'keep',fastTargets:[241]}}];
 f.api.syncPokemon=async()=>({pokemon:[1,2].map(id=>({pokemon_id:String(2422050721214595924n+BigInt(id)),pokedex_id:111,form:846,family_id:111,pokemon_name:'Rhyhorn',level:20,cp:1000,move_fast:learned.has(String(2422050721214595924n+BigInt(id)))?241:233,move_charged_1:95}))});
 f.api.useTrainingTM=async(_cid,id)=>{learned.add(String(id));return {status:'SUCCESS'};};
 await f.runner.queue(f.config);await f.runner.tick();assert.equal(learned.size,2);
 const job=await f.runner.status();assert.equal(job.goalReports[0].attained,2);assert.equal(job.goalReports[0].missing,1);assert.equal(job.accountResults[0].outcome,'partial');
});

test('acknowledged normal and XL candy reuse stock without final readback',async()=>{
 const f=fixture(),events=[];f.config.selection.accountIds=['1'];f.config.smart.xl={enabled:true,mode:'fixed',amount:10,reserve:0,budget:10000,accountCap:100};
 const inv={stardust:10000,player_level:40,candy:[{family_id:111,candy:0,xl_candy:0}],items:[{item_id:1301,count:100},{item_id:1302,count:100}]};
 f.api.syncInventory=async()=>structuredClone(inv);const original=f.api.syncPokemon;f.api.syncPokemon=async cid=>{events.push('read');return original(cid);};
 f.api.useRareCandy=async(_cid,_dex,count,item)=>{events.push(item);inv.items.find(i=>i.item_id===item).count-=count;inv.candy[0][item===1302?'xl_candy':'candy']+=count;return {status:'SUCCESS'};};
 await f.runner.queue(f.config);await f.runner.tick();assert.deepEqual(events,['read',1301,1302]);assert.equal((await f.runner.status()).state,'done');
});


test('old cultivation audit does not block login, ordinary tasks or a new cultivation batch',async()=>{
 const f=fixture();f.data[TRAINING_RISK_KEY]={'1':{cid:'1',jobId:'old',session:true,activationUnknown:true,intents:[{id:'old-intent',outcome:'unknown'}]}};
 await f.runner.guard('/api/session/activate','POST',{credential_id:1});
 await f.runner.guard('/api/automation/tasks','POST',{credential_id:1});
 assert.equal(f.data[TRAINING_RISK_KEY]['1'].session,false);assert.equal(f.data[TRAINING_RISK_KEY]['1'].intents[0].id,'old-intent');
 f.config.selection.accountIds=['1'];await f.runner.queue(f.config);assert.deepEqual((await f.runner.status()).selection.accountIds,['1']);await f.runner.stop();
});
test('late old cleanup cannot log out an account that has been handed to a new task',async()=>{
 const f=fixture();let resolve,entered=false;f.api.listTasks=()=>{entered=true;return new Promise(r=>resolve=r);};
 const journal=trainingStopJournal({...f.options,timeoutMs:1000});await journal.capture({id:'old',session:{cid:'1'}},'session','job');
 const work=journal.cleanup([{cid:'1'}],async()=>{});await until(()=>entered);
 await journal.guard('/api/session/activate','POST',{credential_id:1});resolve([]);const rows=await work;
 assert.equal(rows[0].state,'released');assert.ok(!f.calls.some(c=>c[0]==='logout'));assert.equal((await journal.risks())['1'].session,false);
});
test('late capture after account reuse remains retired across restart',async()=>{
 const f=fixture(),journal=trainingStopJournal(f.options);await journal.guard('/api/session/activate','POST',{credential_id:1});
 await journal.capture({id:'old',stoppedAt:1,session:{cid:'1',phase:'activating'}},'session','job');
 const restarted=trainingStopJournal(f.options),risk=(await restarted.risks())['1'];assert.equal(risk.session,false);assert.equal(risk.activationUnknown,false);assert.ok(risk.releasedAt);
});

const jobKey='pokefleet_training_v1',sessionKey='pokefleet_training_session_v1';
function pausedSessions(f,withDebit=false){
 const ids=['1','2','3'],lanes=ids.map(cid=>{
  const pending=withDebit&&cid==='1'?{id:'once',key:'tm-1',action:{kind:'tm'},before:{instanceId:'123',credentialId:cid}}:null;
  return {values:{[jobKey]:{id:'child-'+cid,state:'paused',rows:[],index:0,accountIndex:0,selection:{accountIds:[cid]},options:{},pending},
   [sessionKey]:{phase:'activating',cid,at:Date.now()}}};
 });
 f.data[jobKey]={id:'paused-batch',state:'paused',options:{},log:[],parallel:{limit:3,accountIds:ids,lanes}};
 return f.data[jobKey].id;
}
test('manual cleanup reports each CID once and passes acknowledged-offline through the parallel controller',async()=>{
 const f=fixture(),id=pausedSessions(f);
 const first=await f.runner.cleanup({jobId:id});
 assert.equal(first.sessionCleanup.rows.length,3);
 assert.ok(first.sessionCleanup.rows.every(row=>row.state==='failed'&&row.error.includes('上线结果不确定')));
 f.api.sessionStatus=async()=>({max_sessions:54,sessions:[{credential_id:2,status:'offline'}]});
 const resolved=await f.runner.cleanup({jobId:id,acknowledge:true});
 assert.equal(resolved.session,null);
 assert.ok(resolved.sessionCleanup.rows.every(row=>row.state==='released'));
 assert.deepEqual(f.calls,[]);
});
test('clear paused batch while manual cleanup is hung, preserve its debit, allow new batch and fence late logout',async()=>{
 const f=fixture();const id=pausedSessions(f,true);
 let unblock,unblockBackground,started=false,background=false;
 const original=f.api.sessionStatus;
 f.api.sessionStatus=async()=>{if(!started){started=true;return new Promise(r=>unblock=()=>r({max_sessions:3,sessions:[]}));}return original();};
 f.api.listTasks=async()=>{background=true;return new Promise(r=>unblockBackground=()=>r([]));};
 const stale=f.runner.cleanup({jobId:id});await until(()=>started);
 await assert.rejects(f.runner.clearRecords({jobId:'other',endPaused:true}),/已更新/);
 const a=f.runner.clearRecords({jobId:id,endPaused:true}),b=f.runner.clearRecords({jobId:id,endPaused:true});
 assert.equal(await a,null);assert.equal(await b,null);assert.equal(await f.runner.status(),null);assert.equal(f.owner,null);
 const risk=f.data[TRAINING_RISK_KEY];assert.equal(risk[1].intents[0].id,'once');assert.ok(f.data[TRAINING_HISTORY_KEY][id]);
 await until(()=>background);
 f.config.selection.accountIds=['1'];f.config.options.concurrency=1;
 const next=await f.runner.queue(f.config);
 await assert.rejects(f.runner.stop({jobId:id}),/批次已变化/);
 await assert.rejects(f.runner.cleanup({jobId:id,acknowledge:true}),/批次已变化/);
 await assert.rejects(f.runner.resume({jobId:id}),/批次已变化/);
 unblock();unblockBackground();
 await stale;
 await until(()=>f.data[TRAINING_HISTORY_KEY][id]?.cleanup?.finishedAt);
 assert.equal((await f.runner.status()).id,next.id);
 assert.equal(f.data[TRAINING_RISK_KEY][1].intents.length,1);
 assert.ok(!f.calls.some(([action,cid])=>action==='logout'&&cid===1));
 await f.runner.stop();
});
test('restart finishes archived cleanup without resuming a cleared batch or losing the prior debit',async()=>{
 const f=fixture(),id='already-cleared',owned={cid:'1',phase:'online'};
 f.data[TRAINING_RISK_KEY]={'1':{cid:'1',jobId:id,session:true,intents:[{id:'abc'}]}};
 f.data[TRAINING_HISTORY_KEY]={[id]:{id,stoppedSessions:[owned],stoppedAt:1,cleanup:{rows:[]}}};
 f.data.pokefleet_training_background_cleanup_v1={[id]:{id,stoppedSessions:[owned]}};
 f.online.add(1);await f.runner.recover();
 await until(()=>f.data[TRAINING_HISTORY_KEY][id].cleanup.finishedAt);
 assert.equal(await f.runner.status(),null);assert.equal(f.data[TRAINING_RISK_KEY][1].intents[0].id,'abc');
 assert.equal(f.data[TRAINING_HISTORY_KEY][id].cleanup.rows[0].state,'offline');
 assert.equal(f.online.size,0);assert.deepEqual(f.data.pokefleet_training_background_cleanup_v1,{});
});
