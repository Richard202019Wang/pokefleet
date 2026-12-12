import test from 'node:test';
import assert from 'node:assert/strict';
import {runHealth,inspectHealth,healthSessionProblem,healingKey} from '../extension/lib/healing.js';
import {createShopPurchase} from '../extension/lib/shop_purchase.js';
import {LpmApi} from '../extension/lib/api.js';

const turn=()=>new Promise(r=>setImmediate(r));
const mons=[{pokemon_id:'18446744073709551615',pokedex_id:888,hp:0,max_hp:101,cp:3765},
  {pokemon_id:'20002',pokedex_id:849,hp:23,max_hp:100},{id:'20003',hp:99,max_hp:99},{id:'20004',max_hp:145}];
function memory(){const data={};return {data,get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,data[k]])),set:async x=>Object.assign(data,structuredClone(x))};}
function fixture(){
  const storage=memory(),reads=[],posts=[],api={syncPokemon:async cid=>{reads.push(cid);return {credential_id:cid,pokemon:mons};},
    smartHealBulk:async(cid,targets,opts)=>{opts.beforeSend();assert.equal(storage.data[healingKey(cid)].state,'pending');posts.push(targets);return {healed:1,failed:0,no_items:true};}};
  return {storage,api,reads,posts,cid:1,token:'abc'};
}
test('complete bag retains fainted, injured, missing HP, and exact instance IDs',()=>{
  const r=inspectHealth({data:{pokemon:mons}},9);
  assert.equal(r.total,4);assert.equal(r.unknown,1);assert.deepEqual(r.injured.map(p=>p.hp),[0,23]);
  assert.throws(()=>inspectHealth({data:{pokemon:[],has_more:true}},9));assert.throws(()=>inspectHealth({credential_id:8,pokemon:mons},9));
  assert.throws(()=>inspectHealth({pokemon:[mons[1],mons[1]]},9));
  const older=inspectHealth([{id:'9999999',pokemon_id:25,hp:3,max_hp:9}],1);
  assert.equal(older.injured[0].id,'9999999');
});
test('inspection and full health do not spend items; empty or invalid HP cannot create a write',async()=>{
  const f=fixture();await runHealth(f);assert.equal(f.reads.length,1);assert.equal(f.posts.length,0);
  f.api.syncPokemon=async()=>[mons[2],mons[3]];
  await runHealth({...f,token:'new',write:true});assert.equal(f.posts.length,0);
});
test('one bulk write per CID, no-item reports and cached checkpoints',async()=>{
  const f=fixture(),result=await runHealth({...f,write:true});assert.equal(result.healed,1);assert.match(result.reason,/药品不足/);
  assert.deepEqual(f.posts[0].map(p=>p.pokemon_id),['18446744073709551615','20002']);
  await runHealth({...f,write:true});assert.equal(f.reads.length,1);assert.equal(f.posts.length,1);
});
test('timeout or restart only reconciles prior intent; stopping before POST prevents spending',async()=>{
  const f=fixture();let sent=0;
  f.api.smartHealBulk=async(cid,t,o)=>{o.beforeSend();sent++;throw Error('timeout');};
  assert.equal((await runHealth({...f,write:true})).state,'unknown');
  await runHealth({...f,token:'new job',write:true});assert.equal(sent,1);
  f.api.syncPokemon=async()=>[];assert.equal((await runHealth({...f,token:'inspect'})).uncertain,undefined);
  const g=fixture();let stopped=false;
  g.api.smartHealBulk=async(cid,t,o)=>{stopped=true;o.beforeSend();throw Error('unreachable');};
  const skip=await runHealth({...g,write:true,check:()=>{if(stopped)throw Error('stopped');}});
  assert.equal(skip.uncertain,false);assert.equal(skip.state,'skipped');
});
test('LPM API preserves uint64 and uses CID-specific exactly-once smart-heal JSON',async()=>{
  const prev=global.fetch,api=new LpmApi(),calls=[];
  try {global.fetch=async(url,options)=>{calls.push({url,options});return new Response(url.includes('sync=true')?'{"data":{"pokemon":[{"pokemon_id":18446744073709551615,"hp":0,"max_hp":12}]}}':'{"data":{"healed":1}}');};
    const data=await api.syncPokemon(18,{exactPokemonIds:true});assert.equal(data.pokemon[0].pokemon_id,'18446744073709551615');
    await api.smartHealBulk(18,data.pokemon);assert.equal(calls[1].options.headers['X-Credential-ID'],'18');assert.equal(calls[1].options.method,'POST');
    assert.match(calls[1].url,/smart_heal_bulk$/);assert.deepEqual(JSON.parse(calls[1].options.body),{pokemon:data.pokemon});
  }finally{global.fetch=prev;}
});
test('a 54-slot rotation checks all 54 bags concurrently and never opens, closes or heals in inspection mode',async()=>{
  const f=fixture(),ids=Array.from({length:54},(_,i)=>i+1);
  const sessions=ids.map(credential_id=>({credential_id,status:'online'}));
  let release;const gate=new Promise(r=>release=r);let peak=0;
  Object.assign(f.api,{activate:()=>assert.fail(),deactivate:()=>assert.fail(),sessionStatus:async()=>({max_sessions:54,sessions}),listTasks:async()=>[],
    syncPokemon:async cid=>{f.reads.push(cid);peak++;await gate;return mons;}});
  const engine=createShopPurchase({...f,health:true,lock:{acquireOperation:async()=>{},releaseOperation:async()=>{}},directory:async()=>({credentials:ids.map(id=>({id,auth_username:'test-'+id})),protectedIds:[],onlineRetained:[1]}),isProtected:async cid=>cid===1,isProtectedNow:cid=>cid===1,wake(){}});
  const draft=await engine.prepare({ids,count:1,concurrency:54});await engine.start(draft);await engine.tick();
  for(let i=0;i<40&&peak!==54;i++)await turn();assert.equal(peak,54);release();
  for(let i=0;i<70&&(await engine.status()).state!=='done';i++){await turn();await engine.tick();}
  assert.equal((await engine.status()).state,'done');assert.equal(new Set(f.reads).size,54);assert.equal(f.posts.length,0);
  assert.equal(healthSessionProblem({...sessions[0],tethered_to:3},[],1),'账号仍跟随车头');
  assert.ok(healthSessionProblem(sessions[0],[{credential_id:1,status:'running'}],1));
});

test('healing rejects changed identity, lock and online retention at confirmation, then rechecks after HP read',async()=>{
  const f=fixture(),credential={id:1,auth_username:'original'};
  let retained=true;
  Object.assign(f.api,{
    sessionStatus:async()=>({max_sessions:1,sessions:[{credential_id:1,status:'online'}]}),
    listTasks:async()=>[],
    syncPokemon:async()=>{credential.auth_username='newlogin';return mons;},
    activate:()=>assert.fail(),deactivate:()=>assert.fail(),
  });
  const engine=createShopPurchase({...f,health:true,lock:{acquireOperation:async()=>{},releaseOperation:async()=>{}},
    directory:async()=>({credentials:[credential],protectedIds:[],onlineRetained:retained?[1]:[]}),
    isProtected:async()=>retained,isProtectedNow:()=>retained,wake(){}});
  const preview=()=>engine.prepare({ids:[1],count:1,concurrency:1,treatment:true});
  let draft=await preview();retained=false;
  await assert.rejects(engine.start(draft),/保留或在线状态/);
  draft=await preview();credential.locked=true;
  await assert.rejects(engine.start(draft),/锁定/);
  credential.locked=false;
  draft=await preview();credential.auth_username='newlogin';
  await assert.rejects(engine.start(draft),/original.*newlogin/);
  credential.auth_username='original';
  await engine.start(await preview());
  for(let i=0;i<20&&(await engine.status()).state!=='done';i++){await engine.tick();await turn();}
  const result=await engine.status();
  assert.equal(result.state,'done');assert.equal(result.rows[0].state,'skipped');
  assert.match(result.rows[0].reason,/original.*newlogin/);assert.equal(f.posts.length,0);
  assert.equal(f.storage.data[healingKey(1)].uncertain,false);
});
