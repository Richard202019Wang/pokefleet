import test from 'node:test';import assert from 'node:assert/strict';
import {accountSuffix,buildRenameRows,renameOutcome,createTrainerRename,RENAME_KEY} from '../extension/lib/trainer_rename.js';
const clone=structuredClone;
function harness({claim,players,creds=[{id:1,label:'One',auth_username:'yaJW00718'}]}={}){
 const values={},calls=[],names=new Map(creds.map(c=>[c.id,'Old'+c.id]));let sessions=[],writes=0,held=false;
 const storage={get:async k=>({[k]:clone(values[k])}),set:async o=>Object.assign(values,clone(o)),remove:async k=>{delete values[k];}};
 const api={listCredentials:async()=>clone(creds),sessionStatus:async()=>({max_sessions:5,sessions:clone(sessions)}),listTasks:async()=>[],activate:async cid=>{sessions.push({credential_id:cid,status:'online'});},deactivate:async cid=>{sessions=sessions.filter(s=>s.credential_id!==cid);},getPlayer:async cid=>players?players(cid,names):{name:names.get(cid)},claimCodename:async(cid,name)=>{calls.push({cid,name});writes++;if(claim)return claim(cid,name,names,writes);names.set(cid,name);return {status:'SUCCESS',codename:name};}};
 const lock={acquireOperation:async()=>{held=true;},releaseOperation:async()=>{held=false;}};
 const saved=[];const io={api,storage,lock,saveName:async(cid,name)=>saved.push({cid,name}),sessionIO:{delay:async()=>{}}};
 const worker=createTrainerRename(io);return {worker,io,storage,values,calls,names,saved,get held(){return held;}};
}
const args={selection:{mode:'all'},options:{attempts:3,skipRenamed:false}};
async function start(h){const d=await h.worker.preview(args);await h.worker.start({draftId:d.id});return d;}
test('preserve full numeric suffix including zeros; never derive from label',()=>{assert.equal(accountSuffix('yaJW00718'),'00718');assert.equal(accountSuffix('ya12ABC'),'');const rows=buildRenameRows([{id:1,auth_username:'yaJW00718',label:'fake99'},{id:2,auth_username:'noSuffix'}],{attempts:10});assert.ok(rows[0].candidates.every(n=>n.endsWith('00718')&&n.length<=15));assert.equal(rows[1].status,'skipped');assert.equal(new Set(rows[0].candidates).size,10);});
test('prefixes unique across all accounts and retries; no stored known prefix reuse',()=>{const rows=buildRenameRows(Array.from({length:600},(_,i)=>({id:i,auth_username:'Account'+i})),{attempts:10},['Maple12']);const names=rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d+$/,'')));assert.equal(names.length,6000);assert.equal(new Set(names.map(n=>n.toLowerCase())).size,6000);});
test('explicit unavailable only; timeout and generic error never mean taken',()=>{assert.equal(renameOutcome({status:'CODENAME_NOT_AVAILABLE'}),'unavailable');assert.equal(renameOutcome({code:'INVALID_TOKEN'}),'unknown');assert.equal(renameOutcome({status:'ERROR'}),'unknown');});
test('taken name retries, success updates mapping, done releases own session/lock',async()=>{const h=harness({claim:async(cid,name,names,n)=>{if(n===1)return {status:'CODENAME_NOT_AVAILABLE'};names.set(cid,name);return {status:'SUCCESS'};}});const d=await start(h);await h.worker.tick();assert.equal(h.calls.length,1);await h.worker.tick();await h.worker.tick();assert.equal(h.calls.length,2);assert.equal(h.saved[0].name,d.rows[0].candidates[1]);assert.equal((await h.worker.status()).state,'done');assert.equal(h.held,false);});
test('timeout after successful write reconciles without a second write',async()=>{const h=harness({claim:async(cid,name,names)=>{names.set(cid,name);throw Error('timeout');}});await start(h);await h.worker.tick();assert.equal((await h.worker.status()).rows[0].status,'success');assert.equal(h.calls.length,1);});
test('uncertain write pauses and remains pending on restart; no automatic resend',async()=>{const h=harness({claim:async()=>{throw Error('timeout');}});await start(h);await h.worker.tick();assert.equal((await h.worker.status()).state,'review');await h.worker.reconcile();await assert.rejects(h.worker.resume(),/先核对/);const recovered=createTrainerRename(h.io);await recovered.recover();await recovered.tick();assert.equal(h.calls.length,1);assert.ok((await recovered.status()).pending);});
test('verified late success resumes next account only',async()=>{const h=harness({claim:async()=>{throw Error('timeout');},creds:[{id:1,auth_username:'u1'},{id:2,auth_username:'u2'}]});await start(h);await h.worker.tick();const q=await h.worker.status();h.names.set(1,q.pending.candidate);await h.worker.reconcile();assert.equal((await h.worker.status()).rows[0].status,'success');await h.worker.resume();await h.worker.tick();assert.deepEqual(h.calls.map(c=>c.cid),[1,2]);});
test('definite account denial skips; does not consume remaining names',async()=>{const h=harness({claim:async()=>({status:'NAME_CHANGE_LIMIT_REACHED'})});await start(h);await h.worker.tick();await h.worker.tick();assert.equal(h.calls.length,1);assert.equal((await h.worker.status()).rows[0].status,'failed');});
test('changed account identity blocks stale preview',async()=>{const creds=[{id:1,auth_username:'u42502'}],h=harness({creds});const d=await h.worker.preview(args);creds[0].auth_username='other123';await assert.rejects(h.worker.start({draftId:d.id}),/变化/);assert.equal(h.calls.length,0);});
test('pause and resume preserve completed rows',async()=>{const h=harness({creds:[{id:1,auth_username:'u1'},{id:2,auth_username:'u2'}]});await start(h);await h.worker.tick();await h.worker.stop();await h.worker.resume();await h.worker.tick();assert.deepEqual(h.calls.map(c=>c.cid),[1,2]);});
test('stop during read prevents a new rename write',async()=>{let release;const gate=new Promise(r=>release=r);const h=harness({players:async(cid,names)=>{await gate;return {name:names.get(cid)};}});await start(h);const tick=h.worker.tick();await new Promise(r=>setTimeout(r,5));const stopped=h.worker.stop();release();await tick;await stopped;assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).state,'paused');});
test('stop during submitted write retains pending state without retry',async()=>{let release;const gate=new Promise(r=>release=r);const h=harness({claim:async()=>{await gate;throw Error('timeout');}});await start(h);const tick=h.worker.tick();while(!h.calls.length)await new Promise(r=>setTimeout(r,1));const stopped=h.worker.stop();release();await tick;await stopped;assert.ok((await h.worker.status()).pending);assert.equal(h.calls.length,1);});

test('large preview uses loaded catalog without another API read, protects accounts and still checks identity on start',async()=>{
 const creds=Array.from({length:3430},(_,i)=>({id:i+1,auth_username:'yaJW'+String(40400+i)})),h=harness({creds});
 h.io.api.listCredentials=async()=>{throw Error('network unavailable');};
 const draft=await h.worker.preview({...args,options:{attempts:10},credentials:creds,protectedIds:[3430]});
 assert.equal(draft.rows.length,3429);assert.equal(draft.rows.flatMap(r=>r.candidates).length,34290);
 const prefixes=draft.rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d+$/,'').toLowerCase()));assert.equal(new Set(prefixes).size,prefixes.length);
 await assert.rejects(h.worker.start({draftId:draft.id}),/network unavailable/);assert.equal(h.calls.length,0);
});

test('old name survives unavailable candidates, pause, resume and late reconciliation',async()=>{
 const h=harness({claim:async(cid,name,names,n)=>{if(n===1)return {status:'CODENAME_NOT_AVAILABLE'};names.set(cid,name);return {status:'SUCCESS'};}});
 await start(h);await h.worker.tick();await h.worker.stop();assert.equal((await h.worker.status()).rows[0].beforeName,'Old1');
 await h.worker.resume();await h.worker.tick();const row=(await h.worker.status()).rows[0];assert.equal(row.beforeName,'Old1');assert.equal(row.currentName,h.calls[1].name);assert.equal(row.username,'yaJW00718');
 const late=harness({claim:async()=>{throw Error('timeout');}});await start(late);await late.worker.tick();const q=await late.worker.status();late.names.set(1,q.pending.candidate);await late.worker.reconcile();assert.equal((await late.worker.status()).rows[0].beforeName,'Old1');
});

test('default protection skips a changed live name without submitting a rename',async()=>{
 const h=harness();const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});await h.worker.start({draftId:d.id});await h.worker.tick();assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).rows[0].status,'skipped');assert.equal((await h.worker.status()).rows[0].currentName,'Old1');
 await h.worker.tick();const second=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});assert.equal(second.rows[0].status,'skipped');assert.equal(second.rows[0].previouslyRenamed,true);
});
test('default protection allows original name, records success and skips it in a new batch',async()=>{
 const h=harness();h.names.set(1,'yaJW00718');const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});await h.worker.start({draftId:d.id});await h.worker.tick();await h.worker.tick();assert.equal(h.calls.length,1);
 const fresh=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});assert.equal(fresh.rows[0].status,'skipped');assert.equal(fresh.rows[0].beforeName,'yaJW00718');assert.equal(fresh.rows[0].currentName,h.calls[0].name);
});
test('legacy paused batch defaults to protection and unreadable name never submits',async()=>{
 const h=harness();await start(h);await h.worker.stop();delete h.values[RENAME_KEY].options.skipRenamed;await h.worker.resume();await h.worker.tick();assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).rows[0].status,'skipped');
 const missing=harness({players:async()=>({})});const d=await missing.worker.preview({selection:{mode:'all'},options:{}});await missing.worker.start({draftId:d.id});await missing.worker.tick();assert.equal(missing.calls.length,0);assert.equal((await missing.worker.status()).state,'review');
});

test('history is identity-bound and does not consume custom prefixes for skipped accounts',async()=>{
 const creds=[{id:1,auth_username:'u1'},{id:2,auth_username:'u2'}],h=harness({creds});
 h.values.pokefleet_trainer_rename_history_v1={'1':{username:'u1',currentName:'Changed1',source:'success'}};
 const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:1,prefixes:'Maple'}});assert.equal(d.rows[0].status,'skipped');assert.deepEqual(d.rows[1].candidates,['Maple2']);
 creds[0].auth_username='replacement1';const fresh=await h.worker.preview({selection:{mode:'all'},options:{attempts:1}});assert.equal(fresh.rows[0].status,'queued');
});

test('screenshot old game name differs from login and label but is eligible',async()=>{
 const h=harness({creds:[{id:24902,label:'000shadowk42600',auth_username:'yaJW42600'}]});h.names.set(24902,'000shadow42600');
 const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});await h.worker.start({draftId:d.id});await h.worker.tick();
 assert.equal(h.calls.length,1);const r=(await h.worker.status()).rows[0];assert.equal(r.status,'success');assert.equal(r.beforeName,'000shadow42600');assert.ok(r.currentName.endsWith('42600'));
});
test('old prefix match requires exact full suffix and never derives prefix from label',async()=>{
 for(const name of ['000shadow718','000shadow00719','000shadowk00718','New000shadow00718']){
  const h=harness();h.names.set(1,name);const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2}});await h.worker.start({draftId:d.id});await h.worker.tick();assert.equal(h.calls.length,0,name);assert.equal((await h.worker.status()).rows[0].renameEvidence,'name-rule');
 }
 const h=harness();h.names.set(1,'Other00718');const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2,originalPrefixes:'000shadow, Other'}});await h.worker.start({draftId:d.id});await h.worker.tick();assert.equal(h.calls.length,1);
});
function legacySkip(h,{empty=false,state='done',source='name-different',cid=1,username='yaJW00718',name='000shadow00718'}={}){
 const row={cid,username,label:'old',suffix:accountSuffix(username),candidates:empty?[]:['Maple'+accountSuffix(username)],attempt:0,status:'skipped',previouslyRenamed:true,renameEvidence:source,beforeName:name,currentName:name};
 h.values[RENAME_KEY]={id:'old-batch',state,options:{attempts:2},rows:[row],events:[],pending:null};
 h.values.pokefleet_trainer_rename_history_v1={[cid]:{username,currentName:name,source}};return row;
}
test('upgrade repairs completed false skip, clears history and waits for explicit continue',async()=>{
 const h=harness();legacySkip(h);h.names.set(1,'000shadow00718');await h.worker.recover();await h.worker.tick();
 let q=await h.worker.status();assert.equal(q.state,'paused');assert.equal(q.rows[0].status,'queued');assert.equal(h.calls.length,0);assert.equal(h.values.pokefleet_trainer_rename_history_v1['1'],undefined);
 await h.worker.resume();await h.worker.tick();assert.equal(h.calls.length,1);assert.equal((await h.worker.status()).rows[0].status,'success');
});
test('empty candidates from protected previews are regenerated without prefix collisions',async()=>{
 const h=harness();legacySkip(h,{empty:true,state:'paused'});h.values[RENAME_KEY].rows.push({cid:2,username:'u2',status:'success',candidates:['Maple2'],currentName:'River2'});
 await h.worker.recover();const q=await h.worker.status();assert.equal(q.rows[0].candidates.length,2);assert.ok(q.rows[0].candidates.every(n=>!['Maple','River'].includes(n.replace(/\d+$/,''))));assert.equal(q.rows[1].status,'success');
});
test('real success evidence overrides old-name match during migration and preview',async()=>{
 const h=harness();legacySkip(h);h.values.pokefleet_trainer_rename_history_v1['1'].source='success';await h.worker.recover();assert.equal((await h.worker.status()).rows[0].status,'skipped');
 const d=await h.worker.preview({selection:{mode:'all'},options:{}});assert.equal(d.rows[0].status,'skipped');assert.equal(d.rows[0].renameEvidence,'success');assert.equal(h.calls.length,0);
});
test('false legacy history never reimports on preview; new rules can release unknown-name protection',async()=>{
 const h=harness();legacySkip(h,{name:'Other00718'});let d=await h.worker.preview({selection:{mode:'all'},options:{}});assert.equal(d.rows[0].status,'skipped');
 d=await h.worker.preview({selection:{mode:'all'},options:{originalPrefixes:'Other'}});assert.equal(d.rows[0].status,'queued');assert.equal(h.values.pokefleet_trainer_rename_history_v1['1'],undefined);
 d=await h.worker.preview({selection:{mode:'all'},options:{originalPrefixes:'Other'}});assert.equal(d.rows[0].status,'queued');
});
test('migration retains unresolved pending request and never queues or resends it',async()=>{
 const h=harness();legacySkip(h);h.values[RENAME_KEY].pending={cid:1,candidate:'Maple00718',before:'000shadow00718',at:Date.now()};await h.worker.recover();await h.worker.tick();assert.equal((await h.worker.status()).state,'review');assert.ok((await h.worker.status()).pending);assert.equal(h.calls.length,0);await assert.rejects(h.worker.resume(),/先核对/);
});
test('repaired row uses fresh game name before write and changed identity blocks resume',async()=>{
 const h=harness();legacySkip(h);await h.worker.recover();h.names.set(1,'ActuallyChanged00718');await h.worker.resume();await h.worker.tick();assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).rows[0].status,'skipped');
 const creds=[{id:1,auth_username:'yaJW00718'}],h2=harness({creds});legacySkip(h2);await h2.worker.recover();creds[0].auth_username='replacement00718';await assert.rejects(h2.worker.resume(),/变化/);assert.equal(h2.calls.length,0);
});
test('no custom prefixes left clears false protection and asks for fresh preview',async()=>{
 const h=harness();legacySkip(h,{empty:true});h.values[RENAME_KEY].options.prefixes='Maple';h.values[RENAME_KEY].rows.push({cid:2,username:'u2',status:'success',candidates:['Maple2'],currentName:'Maple2'});await h.worker.recover();const q=await h.worker.status();assert.equal(q.rows[0].status,'skipped');assert.equal(q.rows[0].previouslyRenamed,undefined);assert.match(q.rows[0].message,/前缀不足/);assert.equal(h.calls.length,0);
});
