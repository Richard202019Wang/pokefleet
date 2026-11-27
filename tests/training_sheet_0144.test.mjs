import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compileSheet,parseTargets,migrateDraft} from '../extension/lib/training_sheet_plan.js';
import {planBatchCandy} from '../extension/lib/training_batch_targets.js';
import {createTraining} from '../extension/lib/training.js';
import {createAccountParallel} from '../extension/lib/account_parallel.js';

const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const ids=['1','2','3','4'],scope={accountIds:ids,speciesId:529,policy:'iv',perAccount:2};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function plan(){
  const state=migrateDraft();state.targets=parseTargets('529,2',catalog);state.concurrency=2;
  Object.assign(state.targets[0].options,{evolve:'target',targetDex:530,targetForm:0});
  return state;
}
test('dual candy is allocated per account, top to bottom including repeated species; missing recipients keep stock available',()=>{
  const state=plan();state.mode='candy';state.targets=parseTargets('529,2,50%,4\n529,1,全部,全部',catalog);state.targets[1].xlReserve=2;
  const payload=compileSheet(state,scope,catalog);const batch=payload.smart.smart.batch;assert.equal(batch.goals.length,0);
  const rows=[{speciesId:529,familyId:catalog.pokemon[529].family,instanceId:'12345',name:'Drilbur',shiny:0}];
  const read=()=>planBatchCandy({catalog,rows,batch,limits:payload.smart,inventory:{items:[{item_id:1301,count:100},{item_id:1302,count:10}]}});
  assert.deepEqual(read().actions.map(x=>x.count),[50,50,4,4]);batch.entries[0].selection.shinyOnly=true;assert.deepEqual(read().actions.map(x=>x.count),[100,8]);
});
test('one row can give candy, evolve, power and select moves without changing the next row',()=>{
  const state=plan(),r=state.targets[0];r.regular='100';r.xl='全部';r.options.power='level';r.options.targetLevel=40;
  r.options.fastTargets=[catalog.pokemon[530].quick_moves[0]];state.targets.push(...parseTargets('529,1,4',catalog));
  const {smart}=compileSheet(state,scope,catalog);
  assert.equal(smart.smart.batch.goals.length,1);assert.equal(smart.smart.batch.goals[0].options.targetLevel,40);assert.equal(smart.smart.batch.goals[0].options.fastTargets.length,1);
  assert.equal(smart.smart.batch.entries[1].regular.amount,4);assert.equal(smart.smart.batch.goals[0].quantity,2);
});
function fixture(){
  const data={},calls=[],online=new Set(),boxes=new Map(),writes=new Set();let capacity=2,blocked=null,unblock=null;
  const at=(kind,cid)=>calls.push([kind,cid]);
  const box=cid=>{if(!boxes.has(cid))boxes.set(cid,[1,2].map(i=>({id:String(1000000000000000n+BigInt(cid)*10n+BigInt(i)),pokedex_id:529,form:catalog.pokemon[529].default_form_id,level:20,cp:610,family_id:catalog.pokemon[529].family,move_fast:220,move_charged_1:26})));return boxes.get(cid);};
  const storage={get:async k=>({[k]:structuredClone(data[k])}),set:async v=>Object.assign(data,structuredClone(v)),remove:async k=>delete data[k]};
  const api={sessionStatus:async()=>({max_sessions:capacity,sessions:[...online].map(credential_id=>({credential_id,status:'online'}))}),listTasks:async()=>[],
    activate:async cid=>{at('login',cid);assert.ok(online.size<capacity);online.add(cid);},deactivate:async cid=>{at('logout',cid);online.delete(cid);},
    syncInventory:async cid=>{at('bag',cid);return {stardust:10000,candy:[{family_id:catalog.pokemon[529].family,candy:150,xl_candy:0}],items:[]};},
    syncPokemon:async cid=>{at('box',cid);return {pokemon:structuredClone(box(cid))};},getPlayer:async cid=>{at('player',cid);return {level:40};},
    evolvePokemon:async(cid,id,b)=>{at('evolve',cid);assert.ok(!writes.has(id));writes.add(id);
      if(cid===blocked){blocked=null;await new Promise(r=>unblock=r);}
      const mon=box(cid).find(p=>p.id===id);mon.pokedex_id=b.target_dex_id;mon.form=b.target_form||catalog.pokemon[530].default_form_id;mon.cp+=100;return {status:'SUCCESS',evolved_pokemon:{...mon}};}};
  const engine=createAccountParallel({kind:'training',makeWorker:createTraining,options:{api,storage,lock:{acquireOperation:async()=>{},renewOperation:async()=>true,releaseOperation:async()=>{}},loadCatalog:async()=>catalog}});
  return {engine,calls,online,capacity:n=>capacity=n,block:cid=>blocked=cid,release:()=>unblock?.()};
}
test('one initial bag and box per CID for two acknowledged evolutions; free lane drains remaining CIDs while first is blocked',async()=>{
  const h=fixture();h.block(1);await h.engine.queue(compileSheet(plan(),scope,catalog));const running=h.engine.tick();
  try{for(let i=0;i<400&&!h.calls.some(([k,c])=>k==='logout'&&c===4);i++)await sleep(10);
    assert.ok(h.calls.some(([k,c])=>k==='logout'&&c===4),'fourth account finishes before first unblocks');
  }finally{h.release();await running;}
  assert.equal((await h.engine.status()).state,'done');assert.equal(h.online.size,0);
  for(const kind of ['bag','box','login','logout'])assert.equal(h.calls.filter(([k])=>kind===k).length,4,kind);
  assert.equal(h.calls.filter(([k])=>k==='player').length,0);assert.equal(h.calls.filter(([k])=>k==='evolve').length,8);
});
test('a full LPM can queue; newly available seats join the same batch',async()=>{
  const h=fixture();h.capacity(0);await h.engine.queue(compileSheet(plan(),scope,catalog));await h.engine.tick();assert.equal(h.calls.length,0);
  h.capacity(2);await h.engine.tick();const job=await h.engine.status();assert.equal(job.concurrentAccounts,2);assert.equal(job.accountIndex,4);assert.equal(job.state,'done');
});

test('empty training actions identify the original target row with a repair matching its mode',()=>{
  const state=migrateDraft();state.targets=parseTargets('529,1,10\n884,3',catalog);
  for(const mode of ['manual','candy']){
    state.mode=mode;
    if(mode==='candy')state.targets[1].options.power='level';
    assert.throws(()=>compileSheet(state,scope,catalog),error=>{
      assert.equal(error.rowIndex,1);
      assert.match(error.message,/第 2 行 #884/);
      assert.match(error.message,mode==='candy'?/普通彩糖或 XL 彩糖/:/强化等级或目标技能/);
      return true;
    });
    state.targets[1].xl='全部';
    const payload=compileSheet(state,scope,catalog);
    assert.equal(payload.smart.smart.batch.entries[1].xl.mode,'all');
    assert.deepEqual(payload.smart.smart.batch.goals,[]);
    state.targets[1].xl='0%';
  }
});

test('sheet validation identifies the incorrect candy amount and global setting without changing valid actions',()=>{
  const state=migrateDraft();state.targets=parseTargets('884,1',catalog);state.targets[0].regular='200%';
  assert.throws(()=>compileSheet(state,scope,catalog),error=>error.rowIndex===0&&/普通彩糖请填/.test(error.message));
  state.targets[0].regular='10%';state.concurrency=0;
  assert.throws(()=>compileSheet(state,scope,catalog),error=>error.field==='concurrency');
  state.concurrency=53;
  assert.throws(()=>compileSheet(state,{accountIds:[]},catalog),error=>error.field==='accounts');
  const payload=compileSheet(state,scope,catalog);assert.deepEqual(payload.smart.smart.batch.entries[0].regular,{mode:'percent',amount:10});
  assert.equal(payload.options.concurrency,53);
});
