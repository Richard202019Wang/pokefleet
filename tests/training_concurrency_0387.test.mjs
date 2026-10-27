import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createAccountParallel,parallelCount} from '../extension/lib/account_parallel.js';
import {createTrainerRename,RENAME_KEY,RENAME_HISTORY,renameOutcome,buildRenameRows} from '../extension/lib/trainer_rename.js';
import {createRenameNames,RENAME_NAMES} from '../extension/lib/rename_names.js';
import {createTraining} from '../extension/lib/training.js';
import {runCoordinateStops} from '../extension/lib/coordinate_parallel.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async fn=>{for(let i=0;i<300&&!fn();i++)await sleep(10);assert.ok(fn(),'condition reached');};
const gate=()=>{let release;return {promise:new Promise(r=>release=r),release:()=>release()};};
function common(n=6,max=3){
 const data={},calls=[],online=new Map(),names=new Map(),creds=Array.from({length:n},(_,i)=>({id:i+1,auth_username:'u00'+(i+1),label:'account '+(i+1)}));let owner=null,maxOnline=0;
 const storage={get:async k=>({[k]:structuredClone(data[k])}),set:async v=>{Object.assign(data,structuredClone(v));},remove:async k=>{delete data[k];}};
 const api={listCredentials:async()=>structuredClone(creds),sessionStatus:async()=>({max_sessions:max,sessions:[...online.values()]}),listTasks:async()=>[],getPlayer:async cid=>({name:names.get(cid)||'Old'+cid}),
  activate:async cid=>{assert.ok(online.size<max,'never exceed session capacity');calls.push(['activate',cid]);online.set(cid,{credential_id:cid,status:'online'});maxOnline=Math.max(maxOnline,online.size);},
  deactivate:async cid=>{calls.push(['deactivate',cid]);online.delete(cid);}};
 const lock={acquireOperation:async v=>{if(owner&&v.owner!==owner)throw Error('busy');owner=v.owner;},releaseOperation:async v=>{if(owner===v)owner=null;},renewOperation:async v=>owner===v};
 const options={api,storage,lock,sessionIO:{delay:async()=>{}},delay:async()=>{}};
 return {data,calls,online,names,creds,storage,api,lock,options,get owner(){return owner;},get maxOnline(){return maxOnline;}};
}
const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url))),pid='2422050721214595924';
function trainer(n=4,max=2){
 const h=common(n,max);h.online.set(99,{credential_id:99,status:'online'});
 h.mons=new Map(h.creds.map(c=>[c.id,[0,1].map(i=>({pokemon_id:String(BigInt(pid)+BigInt(i)),pokedex_id:111,form:846,pokemon_name:'Rhyhorn',family_id:111,level:20,cp:1000,move_fast:233,move_charged_1:95}))]));
 h.api.syncInventory=async()=>({stardust:1000000,player_level:70,candy:[{family_id:111,candy:1000,xl_candy:100}],items:[{item_id:1201,count:100}]});
 h.api.syncPokemon=async cid=>{assert.ok(h.online.has(cid));return {pokemon:structuredClone(h.mons.get(cid))};};
 let active=new Set(),peak=0;h.api.useTrainingTM=async(cid,id)=>{assert.ok(!active.has(cid),'same-account debits must be serial');active.add(cid);peak=Math.max(peak,active.size);h.calls.push(['tm',cid,id]);await sleep(20);h.mons.get(cid).find(p=>p.pokemon_id===id).move_fast=241;active.delete(cid);return {status:'SUCCESS'};};
 h.options={...h.options,loadCatalog:async()=>catalog,getPokemon:async key=>({key,credentialId:key.split(':')[0],instanceId:key.split(':')[1],name:'Rhyhorn'})};
 h.create=()=>createAccountParallel({kind:'training',makeWorker:createTraining,options:h.options});h.worker=h.create();h.peak=()=>peak;
 h.start=async()=>h.worker.queue({keys:h.creds.flatMap(c=>[`${c.id}:${pid}`,`${c.id}:${BigInt(pid)+1n}`]),options:{concurrency:20,execution:'rotation',fastTargets:[241]}});return h;
}
import {trainingOptions} from '../extension/lib/training_plan.js';
test('training validation accepts arbitrary positive safe integer concurrency',()=>{for(const n of [1,20,30,50,200])assert.equal(trainingOptions({concurrency:n}).concurrency,n);for(const n of [0,-1,1.2,'bad',Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>trainingOptions({concurrency:n}));});
async function autoParallel(requested,max,expected){
 const h=trainer(32,max);let active=0,peak=0;const g=gate();
 h.api.evolvePokemon=async(cid,id,b)=>{active++;peak=Math.max(peak,active);h.calls.push(['evolve',cid,id]);await g.promise;const m=h.mons.get(cid).find(m=>m.pokemon_id===id);m.pokedex_id=b.target_dex_id;m.form=b.target_form;active--;return {status:'SUCCESS'};};
 await h.worker.queue({selection:{autoEvolve:true,accountIds:h.creds.map(c=>String(c.id)),speciesId:111,policy:'iv',perAccount:1},options:{execution:'rotation',concurrency:requested}});
 assert.equal((await h.worker.status()).concurrentAccounts,expected);
 const running=h.worker.tick();try{await until(()=>active===expected);}finally{g.release();await running;}
 const job=await h.worker.status();assert.equal(job.state,'done',job.message);assert.equal(peak,expected);assert.equal(h.calls.filter(c=>c[0]==='evolve').length,32);assert.equal(new Set(h.calls.filter(c=>c[0]==='evolve').map(c=>c[1])).size,32);assert.deepEqual([...h.online.keys()],[99]);assert.equal(h.owner,null);
}
test('automatic evolution really overlaps 30 accounts, one evolution per account',()=>autoParallel(30,31,30));
test('requested 50 uses only 20 free slots when server capacity is 21 with one occupied',()=>autoParallel(50,21,20));
