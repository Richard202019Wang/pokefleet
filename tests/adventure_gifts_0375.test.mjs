import test from 'node:test';import assert from 'node:assert/strict';
import {LpmApi} from '../extension/lib/api.js';
import {installAdventureTasks,effectPokemon,ADVENTURE_KEY} from '../extension/lib/adventure_effect.js';
import {createDailyGifts,outgoingGifts} from '../extension/lib/daily_gifts.js';
import {GIFT_JOURNAL_INDEX} from '../extension/lib/daily_gift_journal.js';
// Inspect and mutate the actual persisted partition, not a snapshot returned
// from the journal cache. These checks still exercise concurrent claims.
const persistedJournal=s=>Object.assign({},...s.db[GIFT_JOURNAL_INDEX].pages.map(name=>s.db[name]));
import {dailyFriends} from '../extension/lib/daily_interaction.js';
const storage=()=>{const db={};return {db,get:async k=>({[k]:structuredClone(db[k])}),set:async v=>Object.assign(db,structuredClone(v))};};
function effects(){const s=storage(),api=new LpmApi(),calls=[];let held=false;
 api.request=async(p,o={})=>{calls.push({p,...o});if(p==='/api/automation/tasks')return [];if(p==='/api/automation/configs?credential_id=1')return [];throw Error(p);};
 api.getAdventureEffect=async()=>({active:null,settings:[{bonus_type:1,move_id:394,move_name:'ROAR_OF_TIME',enabled:true,duration_ms:360000}]});
 api.syncPokemon=async()=>({pokemon:[{id:'6736148197207587391',pokemon_id:483,move2:394}]});
 api.activateAdventureEffect=async(cid,b)=>{calls.push({activate:cid,body:b});return {bonus_type:1,expires_at_ms:Date.now()+360000};};
 api.setAdventureAuto=async(cid,b)=>{calls.push({auto:cid,body:b});return b;};
 const service=installAdventureTasks(api,s,{allow:async()=>{if(held)throw Error('held');}});return {api,s,calls,service,set held(v){held=v;}};
}
test('uint64 Pokémon IDs stay strings, enabled setting alone is not ownership, unverified charged slot is skipped',()=>{const setting={move_id:394};assert.equal(effectPokemon({pokemon:[{id:'6736148197207587391',move2:394}]},setting,1).pokemon_id,'6736148197207587391');assert.equal(effectPokemon({pokemon:[{id:6736148197207587391,move2:394}]},setting,1),null);assert.equal(effectPokemon({pokemon:[{id:'6736148197207587391',move3:394}]},setting,1),null);});
test('once is a local completed task and never dispatches an invented automation type',async()=>{const h=effects(),t=await h.api.createTask(1,'adventure_effect',{bonus_type:1,mode:'once'});assert.equal(t.status,'completed');assert.equal(h.calls.filter(c=>c.activate).length,1);assert.equal(h.calls.filter(c=>c.auto).length,0);assert.ok((await h.api.listTasks()).some(r=>r.id===t.id));assert.ok(!h.calls.some(c=>c.p==='/api/automation/tasks'&&c.method==='POST'));});
test('times=3 sends one activation then two remaining; stop disables auto without new spending',async()=>{const h=effects(),t=await h.api.createTask(1,'adventure_effect',{bonus_type:1,mode:'times',times:3});assert.equal(t.status,'running');assert.equal(h.calls.find(c=>c.auto).body.max_activations,2);await h.api.stopTask(t.id);assert.equal(h.calls.filter(c=>c.auto).at(-1).body.enabled,false);assert.equal(h.calls.filter(c=>c.activate).length,1);assert.equal((await h.service.read())[0].status,'stopped');});
test('Switch On omits max_activations; missing mon or explicit resource rejection skips safely',async()=>{const h=effects();let t=await h.api.createTask(1,'adventure_effect',{bonus_type:1,mode:'auto'});assert.ok(!Object.hasOwn(h.calls.find(c=>c.auto).body,'max_activations'));await h.api.stopTask(t.id);h.api.syncPokemon=async()=>({pokemon:[]});t=await h.api.createTask(2,'adventure_effect',{bonus_type:1});assert.equal(t.outcome,'skipped');h.api.syncPokemon=async()=>({pokemon:[{id:'6736148197207587391',move2:394}]});h.api.activateAdventureEffect=async()=>{throw Object.assign(Error('not enough stardust'),{code:'GAME_ERROR',status:400});};t=await h.api.createTask(3,'adventure_effect',{bonus_type:1});assert.equal(t.outcome,'skipped');});
test('unknown activation is not replayed, persists review across stop and restart',async()=>{const h=effects();let n=0;h.api.activateAdventureEffect=async()=>{n++;throw Object.assign(Error('timeout'),{name:'TimeoutError'});};const t=await h.api.createTask(1,'adventure_effect',{bonus_type:1});assert.equal(t.status,'paused');await assert.rejects(h.api.createTask(1,'adventure_effect',{bonus_type:1}));await h.api.stopTask(t.id);await h.service.recover();await assert.rejects(h.api.createTask(1,'adventure_effect',{bonus_type:1}));assert.equal(n,1);await h.service.acknowledge({ids:[t.id]});assert.equal((await h.service.read())[0].reviewActivation,undefined);});
test('uncertain auto enable is shut off on recover; failed disable remains nonterminal',async()=>{const h=effects();h.api.setAdventureAuto=async(cid,b)=>{h.calls.push({auto:cid,body:b});if(b.enabled)throw Error('lost response');return b;};const t=await h.api.createTask(1,'adventure_effect',{bonus_type:1,mode:'auto'});assert.equal(t.status,'paused');await h.service.recover();assert.equal(h.calls.at(-1).body.enabled,false);assert.equal((await h.service.read())[0].status,'stopped');const x=effects(),u=await x.api.createTask(2,'adventure_effect',{bonus_type:1,mode:'auto'});x.api.setAdventureAuto=async()=>{throw Error('offline');};await assert.rejects(x.api.stopTask(u.id));assert.equal((await x.service.read())[0].status,'paused');});
test('stop during in-flight activation prevents enabling auto afterwards',async()=>{const h=effects();let go,entered;const ready=new Promise(r=>entered=r);h.api.activateAdventureEffect=async()=>{entered();return new Promise(r=>go=r);};const run=h.api.createTask(1,'adventure_effect',{bonus_type:1,mode:'auto'});await ready;const id=h.s.db[ADVENTURE_KEY][0].id,stop=h.api.stopTask(id);go({bonus_type:1,expires_at_ms:Date.now()+1000});await run;await stop;assert.equal(h.calls.filter(c=>c.auto&&c.body.enabled).length,0);});
function gifts(){const s=storage(),calls=[],sessions=new Map(),rows=[1,2].map(mainId=>({cid:mainId,label:'Main '+mainId,username:'main'+mainId,status:'ready',rows:[{cid:3,playerId:'p3',codename:'Small3',username:'small3',match:'matched',interaction:'pending'}]}));let interacted=new Set(),owner=null;
 const api={sessionStatus:async()=>({sessions:[...sessions.values()],max_sessions:20}),listTasks:async()=>[],activate:async cid=>{sessions.set(cid,{credential_id:cid,status:'online'});calls.push({activate:cid});},deactivate:async cid=>{sessions.delete(cid);calls.push({deactivate:cid});},getFriends:async cid=>({friends:[{player_id:'p3',codename:'Small3',interacted_today:interacted.has(cid),has_gift_to_me:!interacted.has(cid),gifts_to_me:[{giftbox_id:'13169185104967803248'}],can_send_gift:true}]}),syncInventory:async()=>({gifts:[{giftbox_id:'18446744073709551614'}]}),openGift:async(cid,b)=>{calls.push({open:cid,body:b});interacted.add(cid);return {result:'SUCCESS'};},sendGift:async(cid,b)=>{calls.push({send:cid,body:b});return {result:'SUCCESS'};}};
 const io={api,storage:s,get:async()=>({id:'list',mains:rows}),credentials:async()=>[1,2,3].map(id=>({id,auth_username:'account'+id})),parse:dailyFriends,protectedIds:async()=>[],allow:async()=>{},wake:async()=>{},interruptCapture:async()=>{},refreshList:async()=>{calls.push({refresh:true});},lock:{acquireOperation:async()=>{owner='daily';},releaseOperation:async()=>{owner=null;}},sessionIO:{delay:async()=>{}}};
 const service=createDailyGifts(io);return {s,api,calls,service,io,sessions,interacted,get owner(){return owner;}};
}
const options={id:'list',mainIds:[1,2],selectedIds:[3],concurrency:2,pinPostcard:false};
test('targeted mains open then also send even if opening already produced interaction; verify, cleanup and release lock',async()=>{const h=gifts(),p=await h.service.prepare(options);await h.service.start({token:p.token});await h.service.tick();const job=await h.service.read();assert.equal(job.state,'done');assert.ok(job.rows.every(r=>r.state==='done'));assert.equal(h.calls.filter(c=>c.open).length,2);assert.equal(h.calls.filter(c=>c.send).length,2);assert.ok(h.calls.filter(c=>c.send||c.open).every(c=>c.body.player_id==='p3'&&typeof c.body.giftbox_id==='string'));assert.equal(h.sessions.size,0);assert.equal(h.owner,null);});
test('already-interacted friend, empty main selection, and main with existing task cannot write',async()=>{const h=gifts();h.interacted.add(1);h.api.listTasks=async()=>[{credential_id:2,status:'running'}];await assert.rejects(h.service.prepare({...options,mainIds:[]}));const p=await h.service.prepare(options);await h.service.start({token:p.token});await h.service.tick();assert.equal(h.calls.filter(c=>c.open||c.send).length,0);});
test('gift write timeout is not retried by a later run; persistent journal preserves uint64 strings',async()=>{const h=gifts();h.api.openGift=async(cid,b)=>{h.calls.push({open:cid});throw Error('timeout');};h.api.sendGift=async()=>({result:'SUCCESS'});for(let i=0;i<2;i++){const p=await h.service.prepare({...options,mainIds:[1]});await h.service.start({token:p.token});await h.service.tick();}assert.equal(h.calls.filter(c=>c.open).length,1);assert.ok(Object.values(persistedJournal(h.s)).some(r=>r.state==='unknown'&&r.giftId==='13169185104967803248'));});
test('pause in flight finishes pending open but sends no more gifts and cleans owned sessions',async()=>{const h=gifts();let entered,go;const ready=new Promise(r=>entered=r);h.api.openGift=async()=>{entered();return new Promise(r=>go=r);};const p=await h.service.prepare({...options,mainIds:[1]});await h.service.start({token:p.token});const run=h.service.tick();await ready;await h.service.stop();go({result:'SUCCESS'});await run;assert.equal(h.calls.filter(c=>c.send).length,0);assert.equal(h.sessions.size,0);assert.equal((await h.service.read()).state,'paused');});
test('borrowed/protected online main stays online; unknown inventory gift IDs are never fabricated',async()=>{const h=gifts();h.sessions.set(1,{credential_id:1,status:'online'});h.io.protectedIds=async()=>[1];const p=await h.service.prepare({...options,mainIds:[1]});await h.service.start({token:p.token});await h.service.tick();assert.equal(h.sessions.size,1);assert.deepEqual(outgoingGifts({items:[{id:1,count:10}],gifts:[{giftbox_id:18446744073709551614}]}),[]);});
test('all pending friends includes unmatched, ambiguous and protected friend identities; ignores old small selection',async()=>{
 const h=gifts(),l=await h.io.get();l.mains[0].rows.push(
 {cid:null,playerId:'outside',codename:'Outside',match:'unmatched',interaction:'pending'},
 {cid:null,playerId:'ambiguous',codename:'DuplicateName',match:'ambiguous',interaction:'pending'},
 {cid:2,playerId:'protected',codename:'OtherMain',match:'matched',excluded:true,interaction:'pending'},
 {cid:7,playerId:'excluded-small',codename:'Excluded',match:'matched',smallOpenExcluded:true,interaction:'pending'},
 {playerId:'done',codename:'AlreadyDone',interaction:'done'},
 {playerId:'unknown',codename:'Unknown',interaction:'unknown'},
 {playerId:'absent',codename:'Absent',interaction:'pending',absent:true});
 const p=await h.service.prepare({...options,mainIds:[1],selectedIds:[]});
 assert.equal(p.scope,'all-pending-friends');assert.deepEqual(p.rows.map(r=>r.playerId),['p3','outside','ambiguous','protected','excluded-small']);assert.ok(p.rows.every(r=>r.mainId===1));
 assert.equal(p.rows.find(r=>r.playerId==='outside').smallId,null);
});
test('unmatched external friend is opened and sent using player ID without any small-account login',async()=>{
 const h=gifts(),l=await h.io.get();l.mains[0].rows=[{cid:null,playerId:'external:friend',codename:'OutsideLPM',match:'unmatched',interaction:'pending'}];
 let done=false;h.api.getFriends=async()=>({friends:[{player_id:'external:friend',codename:'OutsideLPM',interacted_today:done,has_gift_to_me:!done,gifts_to_me:[{giftbox_id:'18446744073709551000'}],can_send_gift:true}]});
 h.api.openGift=async(cid,body)=>{h.calls.push({open:cid,body});done=true;return {result:'SUCCESS'};};
 const p=await h.service.prepare({...options,mainIds:[1],selectedIds:[]});await h.service.start({token:p.token});await h.service.tick();
 assert.deepEqual(h.calls.filter(c=>c.activate).map(c=>c.activate),[1]);assert.equal(h.calls.filter(c=>c.open).length,1);assert.equal(h.calls.filter(c=>c.send).length,1);assert.ok(h.calls.filter(c=>c.open||c.send).every(c=>c.body.player_id==='external:friend'));assert.equal((await h.service.read()).rows[0].state,'done');assert.equal(h.sessions.size,0);
});
test('live progress survives reads; paused in-flight gift cannot be cleared; completed clear preserves write journal',async()=>{
 const h=gifts();let entered,release;const ready=new Promise(r=>entered=r);h.api.openGift=async()=>{entered();return new Promise(r=>release=r);};
 const p=await h.service.prepare({...options,mainIds:[1]});await h.service.start({token:p.token});const run=h.service.tick();await ready;
 let j=await h.service.status();assert.equal(j.inFlight,true);assert.equal(j.mainProgress[1].stage,'open');assert.equal(j.logs.at(-1).friendName,'Small3');assert.ok(j.logs.some(l=>l.stage==='login'));
 await h.service.stop();assert.equal(await h.service.clearRecord(),false);assert.equal((await h.service.status()).inFlight,true);release({result:'SUCCESS'});await run;
 j=await h.service.status();assert.equal(j.inFlight,false);assert.equal(j.cleanupPending,false);assert.ok(j.logs.some(l=>l.stage==='stopping'));assert.ok(j.finishedAt>=j.startedAt);
 const journal=structuredClone(persistedJournal(h.s));assert.equal(await h.service.clearRecord(),true);assert.equal(await h.service.read(),null);assert.deepEqual(persistedJournal(h.s),journal);assert.equal(await h.service.clearRecord(),false);
});
test('gift errors appear in persisted log and legacy records remain readable',async()=>{
 const h=gifts();h.api.openGift=async()=>{throw Error('request timeout');};const p=await h.service.prepare({...options,mainIds:[1]});await h.service.start({token:p.token});await h.service.tick();const j=await h.service.status();assert.ok(j.logs.some(l=>l.level==='warning'&&l.message.includes('request timeout')));assert.equal(createDailyGifts(h.io).inFlight(),false);assert.deepEqual((await createDailyGifts(h.io).status()).logs,j.logs);
});

test('selected small accounts open only the named main gift, even after interaction, never send or replay',async()=>{
 const h=gifts();
 h.io.smallExclusions=async()=>[];
 h.api.getPlayer=async cid=>{assert.equal(cid,1);return {name:'TrainerOne'};};
 h.api.getFriends=async cid=>({friends:[
   {player_id:'other',codename:'TrainerTwo',has_gift_to_me:true,gifts_to_me:[{giftbox_id:'1'}]},
   {player_id:'target',codename:'TrainerOne',interacted_today:true,can_send_gift:true,has_gift_to_me:cid===3,gifts_to_me:[{giftbox_id:'18446744073709551614'}]}]});
 h.io.verifyDelay=async()=>{};
 const args={scope:'small-open-from-main',mainId:1,selectedIds:[1,2,3,3],concurrency:5};
 for(let i=0;i<2;i++){
   const p=await h.service.prepare(args);assert.deepEqual(p.rows.map(r=>r.mainId),[2,3]);assert.equal(p.skipped,1);
   await h.service.start({token:p.token});await h.service.tick();
   const job=await h.service.read();assert.equal(job.state,'done');assert.equal(job.rows[0].state,'skipped');
   assert.equal(job.rows[1].state,'review');assert.equal(job.rows[1].giftOutcome,'remaining');
 }
 assert.deepEqual(h.calls.filter(c=>c.open||c.send),[{open:3,body:{player_id:'target',giftbox_id:'18446744073709551614',pin_postcard:false}}]);
 assert.equal(h.sessions.size,0);
});

for(const reply of ['SUCCESS','timeout']){
 test('selected gift readback and read-only recheck keep original receipt for '+reply,async()=>{
  const h=gifts();h.io.smallExclusions=async()=>[];h.io.giftDelay=async()=>{};h.io.verifyDelay=async()=>{};
  let box='111';h.api.getPlayer=async()=>({name:'Main'});
  h.api.getFriends=async()=>({friends:[{player_id:'m',codename:'Main',interacted_today:true,has_gift_to_me:true,gifts_to_me:[{giftbox_id:box}]}]});
  let posts=0;h.api.openGift=async()=>{posts++;if(reply==='timeout')throw Error('timeout');return {result:reply};};
  const p=await h.service.prepare({scope:'small-open-from-main',mainId:1,selectedIds:[3]});await h.service.start({token:p.token});await h.service.tick();
  const before=await h.service.read();assert.equal(before.rows[0].giftOutcome,'remaining');
  box='222';await h.service.recheck({token:p.token});await h.service.tick();
  const result=await h.service.read();assert.equal(result.rows[0].giftOutcome,reply==='SUCCESS'?'opened':'gone');assert.equal(posts,1);
 });
}

function mainSideGifts(){
 const h=gifts(),ids=[1,2,3,4,5],done=new Set([2]),empty=new Set([3]),posts=[],reads=[];
 h.io.credentials=async()=>ids.map(id=>({id,auth_username:'account'+id,playerName:'Trainer'+id}));
 h.io.smallExclusions=async()=>[];h.io.giftDelay=async()=>{};h.io.verifyDelay=ms=>new Promise(r=>setTimeout(r,ms===120?6:1));
 h.api.getPlayer=async id=>({name:'Trainer'+id});
 h.api.getFriends=async id=>{
  reads.push(id);
  const friends=id===1?ids.slice(1).map(i=>({player_id:'p'+i,codename:'Trainer'+i,interacted_today:done.has(i),has_gift_from_me:!empty.has(i)})):
    [{player_id:'p1',codename:'Trainer1',has_gift_to_me:true,interacted_today:false,gifts_to_me:[{giftbox_id:String(100+id)}]}];
  return {friends};
 };
 h.api.openGift=async id=>{posts.push(id);done.add(id);empty.add(id);return {result:'SUCCESS'};};
 const args={scope:'small-open-from-main',interactionFirst:true,mainId:1,selectedIds:ids.slice(1),concurrency:2};
 return {...h,done,empty,posts,reads,args};
}
test('prefilter skips ineligible accounts and spaces concurrent starts',async()=>{
 const h=mainSideGifts(),p=await h.service.prepare(h.args);
 assert.deepEqual(p.rows.map(r=>r.giftOutcome),['interacted','empty','pending','pending']);
 assert.deepEqual(h.reads,[1]);
 const pauses=[];h.io.giftDelay=async ms=>pauses.push(ms);

 h.api.openGift=async id=>{h.posts.push(id);
  await new Promise(resolve=>setImmediate(resolve));
  h.done.add(id);h.empty.add(id);return {result:'SUCCESS'};};
 await h.service.start({token:p.token});await h.service.tick();
 const j=await h.service.read();assert.equal(j.state,'done');assert.deepEqual(h.posts.sort(),[4,5]);
 assert.deepEqual(j.rows.map(r=>r.giftOutcome),['interacted','empty','interacted','interacted']);
 assert.equal(j.rows.filter(r=>r.confirmedOpen).length,2);
 assert.deepEqual(h.reads.filter(i=>i!==1).sort(),[4,5]);assert.ok(h.reads.filter(i=>i===1).length>=3);
 assert.deepEqual(pauses.slice(0,2),[1000,1000]);assert.ok(pauses[2]>0&&pauses[2]<=200);
 assert.equal(h.sessions.size,0);
});
test('stop and resume keeps uncertain writes read-only and continues untouched accounts',async()=>{
 const h=mainSideGifts();let entered,release;const sent=new Promise(r=>entered=r);
 h.api.openGift=async id=>{h.posts.push(id);if(id===4){entered();await new Promise(r=>release=r);h.done.add(id);throw Error('timeout');}
  h.done.add(id);h.empty.add(id);return {result:'SUCCESS'};};
 const p=await h.service.prepare({...h.args,concurrency:1});await h.service.start({token:p.token});
 const run=h.service.tick();await sent;await h.service.stop();release();await run;
 assert.equal((await h.service.read()).state,'paused');assert.deepEqual(h.posts,[4]);assert.equal(h.sessions.size,0);
 await h.service.recheck({token:p.token,resume:true});await h.service.tick();
 const rows=(await h.service.read()).rows;assert.deepEqual(h.posts,[4,5]);assert.equal(rows[2].dayDone,true);assert.equal(rows[2].confirmedOpen,false);
 assert.equal(rows[3].confirmedOpen,true);
});
test('missing main flags stay unknown and only a read-only confirmation follows a delayed reply',async()=>{
 const h=mainSideGifts();const base=h.api.getFriends;
 h.api.getFriends=async id=>{const x=await base(id);if(id===1)delete x.friends[3].interacted_today;return x;};
 h.api.openGift=async id=>{h.posts.push(id);return {result:'SUCCESS'};};
 const p=await h.service.prepare(h.args);await h.service.start({token:p.token});await h.service.tick();
 let rows=(await h.service.read()).rows;assert.equal(rows[2].giftOutcome,'unknown');assert.equal(rows[2].confirmedOpen,false);assert.equal(rows[3].giftOutcome,'unknown');
 h.done.add(4);h.empty.add(4);await h.service.recheck({token:p.token});await h.service.tick();
 rows=(await h.service.read()).rows;assert.equal(rows[2].confirmedOpen,true);assert.deepEqual(h.posts,[4]);assert.ok(!h.reads.includes(5));
});
test('a missing gift on the small side is confirmed on the main before battle handoff',async()=>{
 const h=mainSideGifts(),base=h.api.getFriends;
 h.api.getFriends=async id=>{const x=await base(id);if(id===4){x.friends[0].has_gift_to_me=false;h.empty.add(4);}return x;};
 const p=await h.service.prepare({...h.args,selectedIds:[4]});await h.service.start({token:p.token});await h.service.tick();
 const [row]=(await h.service.read()).rows;assert.equal(row.giftOutcome,'empty');assert.deepEqual(h.posts,[]);assert.equal(h.reads.filter(i=>i===1).length,3);
});
test('at full capacity online recipients finish and offline recipients remain resumable',async()=>{
 const h=mainSideGifts();h.sessions.set(1,{credential_id:1,status:'online'});h.sessions.set(4,{credential_id:4,status:'online'});
 const base=h.api.sessionStatus;h.api.sessionStatus=async()=>({...await base(),max_sessions:2});
 const p=await h.service.prepare({...h.args,selectedIds:[4,5]});await h.service.start({token:p.token});await h.service.tick();
 const j=await h.service.read();assert.equal(j.state,'review');assert.deepEqual(h.posts,[4]);assert.deepEqual(j.rows.map(r=>r.giftOutcome),['interacted','pending']);
 h.sessions.delete(4);await h.service.recheck({token:p.token,resume:true});await h.service.tick();assert.deepEqual(h.posts,[4,5]);assert.deepEqual([...h.sessions.keys()],[1]);
});
test('140 recipients retain eight concurrent open slots while main verification is slow',async()=>{
 const h=gifts(),smalls=Array.from({length:140},(_,i)=>i+2),posts=new Set(),done=new Set(smalls.slice(0,40)),empty=new Set(smalls.slice(40,80));
 const active=[],reads=[];let preparing=0,peak=0,inFlight=0,mainReads=0,releaseRead,waiting=false,continued=false;
 const later=ms=>new Promise(r=>setTimeout(r,ms));
 h.io.credentials=async()=>[1,...smalls].map(id=>({id,auth_username:'a'+id,playerName:'Trainer'+id}));
 h.io.smallExclusions=async()=>[];h.io.giftDelay=async()=>{};h.io.verifyDelay=()=>later(1);
 h.api.getPlayer=async()=>({name:'Main'});h.api.getFriends=async id=>{
  if(id!==1){reads.push(id);peak=Math.max(peak,++preparing);await later(4);preparing--;return {friends:[{player_id:'m',codename:'Main',interacted_today:false,has_gift_to_me:true,gifts_to_me:[{giftbox_id:String(10000+id)}]}]};}
  const rows=smalls.map(i=>({player_id:'p'+i,codename:'Trainer'+i,interacted_today:done.has(i),has_gift_from_me:!empty.has(i)}));
  if(++mainReads===3){waiting=true;await new Promise(r=>releaseRead=r);waiting=false;}
  return {friends:rows};
 };
 h.api.openGift=async id=>{
  active.push(++inFlight);await later(2);inFlight--;assert.ok(!posts.has(id));posts.add(id);done.add(id);empty.add(id);
  if(waiting){continued=true;releaseRead();}return {result:'SUCCESS'};
 };
 const p=await h.service.prepare({scope:'small-open-from-main',interactionFirst:true,mainId:1,selectedIds:smalls,concurrency:8});
 await h.service.start({token:p.token});await h.service.tick();
 const j=await h.service.read();assert.equal(j.state,'done');assert.equal(j.rows.length,140);
 assert.ok(Math.max(...active)>1&&Math.max(...active)<=8);assert.equal(peak,8);assert.equal(continued,true);assert.equal(posts.size,60);
 assert.equal(new Set(reads).size,60);assert.equal(reads.length,60);assert.ok(mainReads>=3);
 assert.equal(j.rows.filter(r=>r.dayDone).length,100);assert.equal(j.rows.filter(r=>r.confirmedOpen).length,60);assert.equal(h.sessions.size,0);
});

test('specified sender history keeps ten started batches across reload and result cleanup',async()=>{
 const h=mainSideGifts(),tokens=[];
 for(let i=0;i<12;i++){
  const preview=await h.service.prepare(h.args);
  assert.equal((await h.service.history()).length,Math.min(i,10));
  tokens.unshift(preview.token);
  await h.service.start({token:preview.token});
  await h.service.tick();
 }
 const service=createDailyGifts(h.io);
 assert.deepEqual((await service.history()).map(r=>r.token),tokens.slice(0,10));
 await service.clearRecord();
 const records=await service.history();
 assert.equal(records.length,10);
 assert.equal(records[0].rows.length,4);
 assert.equal(records[0].senderLogin,'account1');
});

for(const mode of ['resume','new','already','timeout']){
 test('specified sender revalidates old gift receipts before '+mode,async()=>{
  const h=mainSideGifts(),args={...h.args,selectedIds:[4]};
  const open=h.api.openGift;
  h.api.openGift=async id=>{
   h.posts.push(id);
   if(mode==='timeout')throw Error('timeout');
   return {result:'DAILY_LIMIT_REACHED'};
  };
  const preview=await h.service.prepare(args);
  await h.service.start(preview);await h.service.tick();
  const first=await h.service.read();
  assert.equal(first.rows[0].giftOutcome,mode==='timeout'?'unknown':'rejected');
  // Old desktop versions tagged definite rejections as skipped.
  if(mode==='resume'){
   first.rows[0].giftOutcome='skipped';
   await h.s.set({pokefleet_daily_gifts_v1:first});
  }
  h.api.openGift=open;
  if(mode==='already')h.done.add(4);
  if(mode==='new')await h.service.start(await h.service.prepare(args));
  else await h.service.recheck({token:preview.token,resume:true});
  await h.service.tick();
  const row=(await h.service.read()).rows[0];
  assert.deepEqual(h.posts,['already','timeout'].includes(mode)?[4]:[4,4]);
  assert.equal(row.giftOutcome,mode==='timeout'?'unknown':'interacted');
  assert.equal(row.confirmedOpen===true,['new','resume'].includes(mode));
 });
}

for(const mode of ['recover','429','already','changed','repeat','stop']){
 test('temporary rejection rechecks both accounts before a single retry: '+mode,async()=>{
  const h=mainSideGifts(),open=h.api.openGift,read=h.api.getFriends,pauses=[];
  h.io.giftDelay=async ms=>{
   pauses.push(ms);
   if(ms>2000&&mode==='stop')await h.service.stop();
  };
  h.api.getFriends=async id=>{
   const value=await read(id);
   if(id===4&&mode==='changed'&&h.posts.length)value.friends[0].gifts_to_me[0].giftbox_id='888';
   return value;
  };
  h.api.openGift=async (id,body)=>{
   assert.deepEqual(body,{player_id:'p1',giftbox_id:'104',pin_postcard:false});
   if(h.posts.length&&mode!=='repeat')return open(id);
   h.posts.push(id);
   if(mode==='already')h.done.add(id);
   if(mode==='429')throw Object.assign(Error('slow down'),{status:429,retryAfterMs:6000});
   return {result:'FAILED'};
  };
  const p=await h.service.prepare({...h.args,selectedIds:[4]});
  await h.service.start(p);await h.service.tick();
  const j=await h.service.read(),row=j.rows[0];
  assert.equal(h.sessions.size,0);
  assert.ok(pauses[1]>(mode==='429'?5800:2800));
  assert.equal(h.posts.length,['stop','already','changed'].includes(mode)?1:2);
  if(mode==='stop'){assert.equal(j.state,'paused');return;}
  assert.equal(h.reads.filter(id=>id===4).length,mode==='already'?1:2);
  assert.equal(row.giftOutcome,['repeat','changed'].includes(mode)?'rejected':'interacted');
  assert.equal(row.confirmedOpen,['recover','429'].includes(mode));
  if(mode==='repeat')assert.match(row.message,/FAILED.*重试结果.*FAILED/);
 });
}

test('legacy rejection displays the original server result and resume skips a manual interaction',async()=>{
 const h=mainSideGifts(),p=await h.service.prepare({...h.args,selectedIds:[4]});
 h.api.openGift=async id=>{h.posts.push(id);return {result:'INVENTORY_FULL'};};
 await h.service.start(p);await h.service.tick();
 const old=await h.service.read();
 Object.assign(old.rows[0],{giftOutcome:'skipped',message:'同一礼物已有操作记录（rejected）'});
 await h.s.set({pokefleet_daily_gifts_v1:old});
 assert.match((await h.service.status()).rows[0].message,/INVENTORY_FULL/);
 assert.match((await h.service.history())[0].rows[0].message,/INVENTORY_FULL/);
 h.done.add(4);await h.service.recheck({token:p.token,resume:true});await h.service.tick();
 assert.deepEqual(h.posts,[4]);assert.equal((await h.service.read()).rows[0].giftOutcome,'interacted');
});

test('stopping during the gap cancels queued opens and releases owned accounts',async()=>{
 const h=mainSideGifts();
 h.io.giftDelay=async ms=>{if(ms<1000)await h.service.stop();};
 await h.service.start(await h.service.prepare(h.args));await h.service.tick();
 assert.equal(h.posts.length,1);assert.equal((await h.service.read()).state,'paused');assert.equal(h.sessions.size,0);
});

test('real clock: starts are staggered but do not wait for earlier replies',async t=>{
 const h=mainSideGifts(),open=h.api.openGift;
 delete h.io.giftDelay;
 let first,elapsed,active=0,peak=0;
 h.api.openGift=async id=>{
  if(first)elapsed=performance.now()-first;else first=performance.now();peak=Math.max(peak,++active);
  await new Promise(resolve=>setTimeout(resolve,480));
  const result=await open(id);active--;return result;
 };
 await h.service.start(await h.service.prepare(h.args));await h.service.tick();
 assert.equal(h.posts.length,2);assert.ok(elapsed>=199);assert.equal(peak,2);t.diagnostic('gap between starts (ms): '+elapsed);
});
test('ambiguous server result is not resubmitted during an ordinary resume',async()=>{
 const h=mainSideGifts(),p=await h.service.prepare({...h.args,selectedIds:[4]});
 h.api.openGift=async id=>{h.posts.push(id);return {result:'UNKNOWN'};};
 await h.service.start(p);await h.service.tick();
 await h.service.recheck({token:p.token,resume:true});await h.service.tick();
 assert.deepEqual(h.posts,[4]);assert.equal((await h.service.read()).rows[0].giftOutcome,'unknown');
});

for(const mode of ['rejected','timeout','interacted','missing','changed','still-present','unclear','newer-claim']){
 test('manual batch retry only opens verified misses: '+mode,async()=>{
  const h=mainSideGifts(),open=h.api.openGift,read=h.api.getFriends;
  h.api.openGift=async id=>{
   if(id===5)return open(id);
   h.posts.push(id);
   if(mode==='rejected')return {result:'INVENTORY_FULL'};
   if(mode==='still-present')return {result:'SUCCESS'};
   throw Error('request timeout');
  };
  const p=await h.service.prepare(h.args);
  await h.service.start(p);await h.service.tick();
  const old=(await h.service.read()).rows;
  assert.ok(!old[2].confirmedOpen);assert.equal(old[3].confirmedOpen,true);
  if(mode==='interacted')h.done.add(4);
  if(mode==='missing')h.empty.add(4);
  h.api.openGift=open;
  h.api.getFriends=async id=>{
   const result=await read(id);
   if(id===4){
    if(mode==='changed')result.friends[0].gifts_to_me[0].giftbox_id='999';
    if(mode==='unclear')delete result.friends[0].interacted_today;
    if(mode==='newer-claim')persistedJournal(h.s)['4|p1|open|104'].at+=1;
   }
   return result;
  };
  await h.service.recheck({token:p.token,retryMissed:true});await h.service.tick();
  const j=await h.service.read(),retry=['rejected','timeout','still-present'].includes(mode);
  assert.equal(j.state,'done');assert.equal(h.sessions.size,0);
  assert.equal(h.posts.filter(id=>id===5).length,1);assert.equal(h.posts.filter(id=>id===4).length,retry?2:1);
  assert.equal(j.rows[2].confirmedOpen===true,retry);
  if(mode==='interacted'||retry)assert.equal(j.rows[2].giftOutcome,'interacted');
  if(mode==='missing')assert.equal(j.rows[2].giftOutcome,'empty');
 });
}

test('140-account batch: retry the 76 rejected rows, excluding two opened manually',async()=>{
 const h=gifts(),ids=Array.from({length:140},(_,i)=>i+2),done=new Set(ids.slice(0,59)),empty=new Set(ids.slice(59,64));
 const posts=[];
 h.io.credentials=async()=>[1,...ids].map(id=>({id,auth_username:'a'+id,playerName:'T'+id}));
 h.io.smallExclusions=async()=>[];h.io.giftDelay=h.io.verifyDelay=async()=>{};
 h.api.getPlayer=async()=>({name:'Main'});
 h.api.getFriends=async id=>({friends:id===1?ids.map(i=>({player_id:'p'+i,codename:'T'+i,interacted_today:done.has(i),has_gift_from_me:!empty.has(i)})):
  [{player_id:'main',codename:'Main',interacted_today:false,has_gift_to_me:true,gifts_to_me:[{giftbox_id:String(10000+id)}]}]});
 h.api.openGift=async()=>({result:'REJECTED'});
 const p=await h.service.prepare({scope:'small-open-from-main',interactionFirst:true,mainId:1,selectedIds:ids,concurrency:5});
 await h.service.start(p);await h.service.tick();
 const j=await h.service.read();assert.equal(j.rows.filter(r=>r.giftOutcome==='rejected').length,76);
 for(const row of j.rows)if(row.receipt==='rejected')row.giftOutcome='skipped';
 await h.s.set({pokefleet_daily_gifts_v1:j});
 done.add(ids[64]);done.add(ids[65]);
 h.api.openGift=async id=>{posts.push(id);done.add(id);empty.add(id);return {result:'SUCCESS'};};
 await h.service.recheck({token:p.token,retryMissed:true});await h.service.tick();
 assert.deepEqual(posts.sort((a,b)=>a-b),ids.slice(66));
 const rows=(await h.service.read()).rows;
 assert.equal(rows.filter(r=>r.confirmedOpen).length,74);
 assert.equal(rows.filter(r=>r.dayDone).length,135);
 assert.equal(rows.filter(r=>r.giftOutcome==='empty').length,5);
 assert.equal(h.sessions.size,0);
});

for(const action of ['open','send']){
 for(const mode of ['retry','new','manual','changed','timeout','unknown','429','disabled','reassigned']){
  test('main '+action+' recovery only submits fresh eligible requests: '+mode,async()=>{
   const h=gifts(),opts={...options,mainIds:[1]},posts=[],incoming='18146744073709551611',outgoing='17446744073709551611';
   let done=false,second=false;
   h.api.getFriends=async()=>({friends:[{player_id:'p3',codename:'Small3',
    interacted_today:done,has_gift_to_me:action==='open'&&!done,
    gifts_to_me:[{giftbox_id:second&&mode==='changed'?'321':incoming}],
    can_send_gift:action==='send'&&!done&&!(second&&mode==='disabled')}]});
   h.api.syncInventory=async()=>({gifts:[{giftbox_id:second&&mode==='changed'?'456':outgoing}]});
   const post=async(cid,body)=>{
    posts.push(body);
    if(second){done=true;return {result:'SUCCESS'};}
    if(mode==='429')throw Object.assign(Error('busy'),{status:429});
    if(mode==='timeout')throw Error('timeout');
    return {result:mode==='unknown'?'UNKNOWN':'REJECTED'};
   };
   h.api.openGift=action==='open'?post:async()=>{throw Error('unexpected open')};
   h.api.sendGift=action==='send'?post:async()=>{throw Error('unexpected send')};
   const p=await h.service.prepare(opts);
   await h.service.start(p);await h.service.tick();
   const first=(await h.service.read()).rows[0];
   const uncertain=['timeout','unknown'].includes(mode);
   assert.equal(first[action+'Receipt'],uncertain?'unknown':'rejected');
   assert.equal(first[action+'GiftId'],action==='open'?incoming:outgoing);
   assert.equal(first.state,'pending-result');
   const restart=createDailyGifts(h.io);
   await restart.recheck({token:p.token});await restart.tick();
   assert.equal(posts.length,1,'read-only check must not write');
   second=true;
   if(mode==='manual')done=true;
   if(mode==='disabled'&&action==='open')h.api.getFriends=async()=>({friends:[{player_id:'p3',codename:'Small3',interacted_today:false,has_gift_to_me:false}]});
   if(mode==='reassigned')h.io.credentials=async()=>[{id:1,auth_username:'different'}];
   if(uncertain)await assert.rejects(restart.recheck({token:p.token,retryMissed:true}));
   if(uncertain||mode==='new')await restart.start(await restart.prepare(opts));
   else await restart.recheck({token:p.token,retryMissed:true});
   await restart.tick();
   const row=(await restart.read()).rows[0];
   const retry=['retry','new','429'].includes(mode);
   assert.equal(posts.length,retry?2:1);
   if(retry){assert.deepEqual(posts[0],posts[1]);assert.equal(row[action+'Receipt'],'confirmed');}
   if(uncertain)assert.equal(row[action+'Receipt'],'unknown');
   if(retry||mode==='manual')assert.equal(row.state,'done');
   assert.equal(h.sessions.size,0);
   assert.equal(h.owner,null);
  });
 }
}

test('an uncertain send blocks changing the box for the same friend or sending that box to another friend',async()=>{
 const h=gifts(),list=await h.io.get(),posts=[];
 const row=list.mains[0].rows[0];
 list.mains[0].rows.push({...row,playerId:'p4',codename:'Small4'});
 h.api.getFriends=async()=>({friends:[3,4].map(id=>({player_id:'p'+id,codename:'Small'+id,interacted_today:false,has_gift_to_me:false,can_send_gift:true}))});
 h.api.syncInventory=async()=>({gifts:posts.length<1?[{giftbox_id:'101'}]:[{giftbox_id:'101'},{giftbox_id:'102'}]});
 h.api.sendGift=async(cid,b)=>{posts.push([b.player_id,b.giftbox_id]);throw Error('timeout');};
 for(let i=0;i<2;i++){
  const service=createDailyGifts(h.io);
  await service.start(await service.prepare({...options,mainIds:[1]}));await service.tick();
 }
 assert.deepEqual(posts,[['p3','101'],['p4','102']]);
});
test('a recovered failed open does not retry a failed send after interaction has already succeeded',async()=>{
 const h=gifts(),calls=[];
 let retry=false;
 h.api.openGift=async cid=>{calls.push('open');if(retry)h.interacted.add(cid);return {result:retry?'SUCCESS':'FAILED'};};
 h.api.sendGift=async()=>{calls.push('send');return {result:'FAILED'};};
 const p=await h.service.prepare({...options,mainIds:[1]});
 await h.service.start(p);await h.service.tick();retry=true;
 await h.service.recheck({token:p.token,retryMissed:true});await h.service.tick();
 assert.deepEqual(calls,['open','send','open']);
 assert.equal((await h.service.read()).rows[0].state,'done');
});

test('old rejected timeout remains a barrier, old explicit denial becomes retryable on a fresh main batch',async()=>{
 const h=gifts(),stamp=Date.now();
 const legacy={};
 for(const i of [1,2]){
   const row={mainId:i,kind:'open',playerId:'p3',giftId:'13169185104967803248',state:'rejected',at:stamp,
    message:i===1?'LPM 返回：TIMED_OUT':'LPM 返回：DAILY_LIMIT_REACHED'};
   legacy[[i,row.playerId,row.kind,row.giftId].join('|')]=row;
 }
 await h.s.set({pokefleet_daily_gift_writes_v1:legacy});
 await h.service.start(await h.service.prepare(options));await h.service.tick();
 assert.deepEqual(h.calls.filter(c=>c.open).map(c=>c.open),[2]);
 const j=await h.service.read();assert.deepEqual(j.rows.map(r=>r.openReceipt),['unknown','confirmed']);
});

async function rejectedRecipients(){
 const h=mainSideGifts(),open=h.api.openGift,p=await h.service.prepare(h.args);
 h.api.openGift=async()=>({result:'REJECTED'});
 await h.service.start(p);await h.service.tick();
 h.api.openGift=open;h.reads.length=0;
 return {...h,token:p.token,original:(await h.service.read()).rows};
}

test('recipient subset survives worker restart, refuses invalid targets and clears scope on whole-batch retry',async()=>{
 const h=await rejectedRecipients(),token=h.token;
 for(const targetKeys of [null,[],['4','4'],['4','45'],[4],['2']])
  await assert.rejects(h.service.recheck({token,retryMissed:true,targetKeys}));
 await assert.rejects(h.service.recheck({token:'old',targetKeys:['4']}));
 await h.service.recheck({token,retryMissed:true,targetKeys:['4']});
 const restart=createDailyGifts(h.io);await restart.tick();
 const rows=(await restart.read()).rows;
 assert.deepEqual(h.posts,[4]);assert.ok(rows[2].confirmedOpen);
 assert.deepEqual(h.reads.filter(id=>id!==1),[4]);
 for(const i of [0,1,3])assert.deepEqual(rows[i],h.original[i]);
 await assert.rejects(restart.recheck({token,retryMissed:true,targetKeys:['4']}));
 await restart.recheck({token,retryMissed:true});await restart.tick();
 assert.deepEqual(h.posts,[4,5]);assert.equal(h.sessions.size,0);
 assert.equal((await restart.history()).length,1);
});

test('scoped read-only check retains the rejected gift identity and cannot retry a changed or manually opened gift',async()=>{
 const h=await rejectedRecipients(),request={token:h.token,targetKeys:['4','5']};
 await h.service.recheck(request);await h.service.tick();
 const rows=(await h.service.read()).rows;
 assert.equal(rows[2].giftId,'104');assert.equal(rows[2].receipt,'rejected');
 assert.deepEqual(h.posts,[]);h.done.add(5);
 const read=h.api.getFriends;
 h.api.getFriends=async id=>{
  const response=await read(id);
  if(id===4)response.friends[0].gifts_to_me[0].giftbox_id='999';
  return response;
 };
 await h.service.recheck({...request,retryMissed:true});await h.service.tick();
 const result=(await h.service.read()).rows;
 assert.deepEqual(h.posts,[]);assert.equal(result[3].giftOutcome,'interacted');
 assert.deepEqual(result.slice(0,2),h.original.slice(0,2));assert.equal(h.sessions.size,0);
});

test('main retry scopes a friendship, not every friend of that main or the same friend of another main',async()=>{
 const h=gifts(),list=await h.io.get(),writes=[],updates=[];
 for(const main of list.mains)main.rows.push({...main.rows[0],cid:4,playerId:'p4',codename:'Small4'});
 const done=new Set();
 h.api.getFriends=async id=>({friends:[3,4].map(n=>({
  player_id:'p'+n,codename:'Small'+n,interacted_today:done.has(id+'p'+n),
  has_gift_to_me:true,gifts_to_me:[{giftbox_id:String(100+n)}],can_send_gift:false
 }))});
 h.api.openGift=async()=>({result:'REJECTED'});
 const p=await h.service.prepare(options);await h.service.start(p);await h.service.tick();
 const original=(await h.service.read()).rows;assert.equal(original.length,4);
 h.calls.length=0;
 h.io.updateGiftTargets=async(id,rows)=>updates.push([id,rows.map(r=>[r.mainId,r.playerId])]);
 h.api.openGift=async(id,body)=>{writes.push([id,body.player_id]);done.add(id+body.player_id);return {result:'SUCCESS'};};
 await assert.rejects(h.service.recheck({token:p.token,retryMissed:true,targetKeys:['1']}));
 await h.service.recheck({token:p.token,retryMissed:true,targetKeys:[JSON.stringify([1,'p4'])]});await h.service.tick();
 assert.deepEqual(writes,[[1,'p4']]);assert.deepEqual(updates,[['list',[[1,'p4']]]]);
 assert.deepEqual(h.calls.filter(c=>c.activate||c.refresh),[{activate:1}]);
 const rows=(await h.service.read()).rows;
 for(const [i,row] of rows.entries()){
  if(row.mainId===1&&row.playerId==='p4')assert.equal(row.state,'done');
  else assert.deepEqual(row,original[i]);
 }
 assert.equal(h.sessions.size,0);
});

test('scoped resume cannot open a replacement gift or replay an older confirmed receipt',async()=>{
 const h=await rejectedRecipients(),job=await h.service.read(),read=h.api.getFriends;
 Object.assign(job.rows[3],{confirmedOpen:true,giftId:null,receipt:null});
 await h.s.set({pokefleet_daily_gifts_v1:job});
 h.api.getFriends=async id=>{
  const response=await read(id);
  if(id===4)response.friends[0].gifts_to_me[0].giftbox_id='888';
  return response;
 };
 await h.service.recheck({token:h.token,resume:true,targetKeys:['4','5']});await h.service.tick();
 const rows=(await h.service.read()).rows;
 assert.deepEqual(h.posts,[]);assert.equal(rows[3].confirmedOpen,true);
 assert.match(rows[2].message,/礼物编号已变化/);assert.equal(h.sessions.size,0);
});
