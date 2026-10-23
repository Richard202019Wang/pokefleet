import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
// Execute the production functions with API/DOM boundaries stubbed.
const parallelSource=read('extension/lib/account_parallel.js');
const parallelCount=vm.runInNewContext('('+parallelSource.slice(parallelSource.indexOf('function parallelCount'),parallelSource.indexOf('export function createAccountParallel'))+')');
const background=read('extension/background.js');
const handler=background.slice(background.indexOf('  async batchActivate('),background.indexOf('  async batchDeactivate('));
function batch(status){const jobs=[];const fn=vm.runInNewContext('({'+handler+'}).batchActivate',{
 restoreToken:async()=>{},stripKeepIds:async ids=>ids,parallelCount,
 api:{sessionStatus:async()=>{if(status instanceof Error)throw status;return status;}},
 startJob:async(...args)=>{jobs.push(args);return{id:'ok'};}
});return {fn,jobs};}
const ids=n=>Array.from({length:n},(_,i)=>i+1);
test('user concurrency accepts 30, 50 and 150; rejects invalid counts',()=>{
 for(const n of [1,20,30,50,150])assert.equal(parallelCount({concurrency:n}),n);
 for(const n of [0,-1,1.5,Infinity,NaN,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>parallelCount({concurrency:n}));
});
test('30-slot Apex runs 30; a 20-slot Apex bounds requested 30 without rewriting it',async()=>{
 for(const limit of [20,30,50]){const b=batch({max_sessions:limit,sessions:[]});const args={credentialIds:ids(limit),concurrency:50};await b.fn(args);assert.equal(b.jobs[0][2].concurrency,limit);assert.equal(args.concurrency,50);}
});
test('existing sessions consume capacity; offline records do not; read failure never guesses quota',async()=>{
 const b=batch({max_sessions:30,sessions:ids(10).map(i=>({credential_id:i+100,status:'online'}))});await assert.rejects(b.fn({credentialIds:ids(21),concurrency:30}),/槽位不足/);assert.equal(b.jobs.length,0);
 const offline=batch({max_sessions:30,sessions:[{credential_id:99,status:'offline'}]});await offline.fn({credentialIds:ids(30),concurrency:30});assert.equal(offline.jobs.length,1);
 for(const status of [new Error('network'),{max_sessions:null,sessions:[]},{max_sessions:30}]){const x=batch(status);await assert.rejects(x.fn({credentialIds:[1],concurrency:30}));assert.equal(x.jobs.length,0);}
});
test('loading a plan preserves 50 despite cached user quota 20',()=>{
 const popup=read('extension/popup/popup.js'),start=popup.indexOf('function fleetLoginConcurrencyLimit()'),end=popup.indexOf('\n/**',popup.indexOf('function renderFleetLoginConcurrency()',start));
 const input={value:'50',max:'20',removeAttribute(key){delete this[key];}};
 const context={S:{user:{max_sessions:20}},$:()=>input};vm.runInNewContext(popup.slice(start,end)+';renderFleetLoginConcurrency();',context);
 assert.equal(input.value,'50');assert.equal(input.max,undefined);
 for(const id of ['concurrency','fleet-batch-size','fleet-refill-concurrency','fleet-reserve'])assert.doesNotMatch(read('extension/popup/popup.html').match(new RegExp('<input[^>]*id="'+id+'"[^>]*>'))[0],/\bmax=/);
});
test('refill normalizer retains counts beyond old ceiling',()=>{
 const s=read('extension/lib/fleet_refill.js');const start=s.indexOf('const number ='),end=s.indexOf('export function validateRefill');
 const normalize=vm.runInNewContext(s.slice(start,end).replace('export function','function')+';normalizeRefill;');
 for(const n of [30,50,150])assert.equal(normalize({concurrency:n}).concurrency,n);
});
test('refill actually admits 30 slots, respects 20 slots and reserves other online accounts',async()=>{
 const {createRefill,normalizeRefill,tickRefill}=await import('../extension/lib/fleet_refill.js');
 for(const [max,other,reserve,expected] of [[30,0,0,30],[20,0,0,20],[30,5,2,23]]){
  const cfg={poolIds:ids(60),taskTypes:['max_battler'],activateConcurrency:50,reserve,refill:normalizeRefill({enabled:true,concurrency:50})};
  const fleet={cfg,refill:createRefill(cfg,1000),batch:{},stats:{accountsRun:0,failed:0,tasksStarted:0}},activated=[];
  await tickRefill(fleet,{now:()=>2000,save:async()=>{},assertActive:async()=>{},allowed:()=>true,protectedIds:async()=>new Set(),auth:()=>{},uncertain:()=>false,name:String,log:async()=>{},config:async()=>({}),read:async()=>({sessions:{max_sessions:max,sessions:ids(other).map(i=>({credential_id:100+i}))},tasks:[]}),activate:async cid=>activated.push(cid)});
  assert.equal(activated.length,expected);assert.equal(fleet.refill.limit,expected);assert.equal(cfg.refill.concurrency,50);
 }
});
