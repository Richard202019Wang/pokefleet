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
test('preserve full numeric suffix including zeros; never derive from label',()=>{assert.equal(accountSuffix('yaJW00718'),'00718');assert.equal(accountSuffix('ya12ABC'),'');const rows=buildRenameRows([{id:1,auth_username:'yaJW00718',label:'fake99'},{id:2,auth_username:'noSuffix'}],{attempts:10});assert.ok(rows[0].candidates.every(n=>n.replace(/\D/g,'')==='00718'&&n.length<=15));assert.equal(rows[1].status,'skipped');assert.equal(new Set(rows[0].candidates).size,10);});
test('prefixes unique across all accounts and retries; no stored known prefix reuse',()=>{const rows=buildRenameRows(Array.from({length:600},(_,i)=>({id:i,auth_username:'Account'+i})),{attempts:10},['Maple12']);const names=rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d/g,'')));assert.equal(names.length,6000);assert.equal(new Set(names.map(n=>n.toLowerCase())).size,6000);});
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
 const prefixes=draft.rows.flatMap(r=>r.candidates.map(n=>n.replace(/\d/g,'').toLowerCase()));assert.equal(new Set(prefixes).size,prefixes.length);
 await assert.rejects(h.worker.start({draftId:draft.id}),/network unavailable/);assert.equal(h.calls.length,0);
});

test('old name survives unavailable candidates, pause, resume and late reconciliation',async()=>{
 const h=harness({claim:async(cid,name,names,n)=>{if(n===1)return {status:'CODENAME_NOT_AVAILABLE'};names.set(cid,name);return {status:'SUCCESS'};}});
 await start(h);await h.worker.tick();await h.worker.stop();assert.equal((await h.worker.status()).rows[0].beforeName,'Old1');
 await h.worker.resume();await h.worker.tick();const row=(await h.worker.status()).rows[0];assert.equal(row.beforeName,'Old1');assert.equal(row.currentName,h.calls[1].name);assert.equal(row.username,'yaJW00718');
 const late=harness({claim:async()=>{throw Error('timeout');}});await start(late);await late.worker.tick();const q=await late.worker.status();late.names.set(1,q.pending.candidate);await late.worker.reconcile();assert.equal((await late.worker.status()).rows[0].beforeName,'Old1');
});

test('any original name is eligible regardless of prefix, suffix or login equality',async()=>{
 for(const name of ['000shadow00718','Other00718','OriginalName','DifferentNumber99','yaJW00718']){
  const h=harness();h.names.set(1,name);const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:2,originalPrefixes:'unused'}});await h.worker.start({draftId:d.id});await h.worker.tick();assert.equal(h.calls.length,1,name);assert.equal((await h.worker.status()).rows[0].beforeName,name);
 }
});
test('success always protected across batches even when old options disabled protection',async()=>{
 const h=harness();await start(h);await h.worker.tick();await h.worker.tick();const d=await h.worker.preview(args);assert.equal(d.rows[0].status,'skipped');assert.equal(d.rows[0].renameEvidence,'success');assert.equal(h.calls.length,1);await assert.rejects(h.worker.start({draftId:d.id}),/没有可改名/);
});
test('history is identity-bound and successful accounts do not consume custom prefixes',async()=>{
 const creds=[{id:1,auth_username:'u1'},{id:2,auth_username:'u2'}],h=harness({creds});h.values.pokefleet_trainer_rename_history_v1={'1':{username:'u1',currentName:'Changed1',source:'success'}};
 const d=await h.worker.preview({selection:{mode:'all'},options:{attempts:1,prefixes:'Maple',nameLayout:'suffix',skipRenamed:false}});assert.equal(d.rows[0].status,'skipped');assert.deepEqual(d.rows[1].candidates,['Maple2']);creds[0].auth_username='replacement1';const fresh=await h.worker.preview(args);assert.equal(fresh.rows[0].status,'queued');
});
function legacySkip(h,{empty=false,state='done',source='name-different',cid=1,username='yaJW00718',name='AnyOriginalName'}={}){
 const row={cid,username,label:'old',suffix:accountSuffix(username),candidates:empty?[]:['Maple'+accountSuffix(username)],attempt:0,status:'skipped',previouslyRenamed:true,renameEvidence:source,beforeName:name,currentName:name};
 h.values[RENAME_KEY]={id:'old-batch',state,options:{attempts:2,skipRenamed:false,originalPrefixes:'000shadow'},rows:[row],events:[],pending:null};h.values.pokefleet_trainer_rename_history_v1={[cid]:{username,currentName:name,source}};return row;
}
test('all false name-based protection clears and completed batch waits for explicit continue',async()=>{
 for(const source of ['name-different','name-rule']){
  const h=harness();legacySkip(h,{source});await h.worker.recover();await h.worker.tick();const q=await h.worker.status();assert.equal(q.state,'paused');assert.equal(q.rows[0].status,'queued');assert.equal(h.calls.length,0);assert.equal(h.values.pokefleet_trainer_rename_history_v1['1'],undefined);await h.worker.resume();await h.worker.tick();assert.equal(h.calls.length,1);
 }
});
test('empty candidates regenerated without collisions and success rows preserved',async()=>{
 const h=harness();legacySkip(h,{empty:true,state:'paused'});h.values[RENAME_KEY].rows.push({cid:2,username:'u2',status:'success',candidates:['Maple2'],currentName:'River2'});await h.worker.recover();const q=await h.worker.status();assert.equal(q.rows[0].candidates.length,2);assert.ok(q.rows[0].candidates.every(n=>!['Maple','River'].includes(n.replace(/\d/g,''))));assert.equal(q.rows[1].status,'success');
});
test('real success history overrides contradictory old skipped or failed row',async()=>{
 for(const status of ['skipped','failed']){const h=harness();legacySkip(h);h.values[RENAME_KEY].rows[0].status=status;h.values.pokefleet_trainer_rename_history_v1['1'].source='success';await h.worker.recover();assert.notEqual((await h.worker.status()).rows[0].status,'queued');const d=await h.worker.preview(args);assert.equal(d.rows[0].status,'skipped');assert.equal(h.calls.length,0);}
});
test('false history never reimports on repeated previews without user settings',async()=>{
 const h=harness();legacySkip(h);for(let i=0;i<2;i++){const d=await h.worker.preview(args);assert.equal(d.rows[0].status,'queued');assert.equal(h.values.pokefleet_trainer_rename_history_v1['1'],undefined);}
});
test('migration preserves unresolved request and never queues or resends it',async()=>{
 const h=harness();legacySkip(h);h.values[RENAME_KEY].pending={cid:1,candidate:'Maple00718',before:'AnyOriginalName',at:Date.now()};await h.worker.recover();await h.worker.tick();assert.equal((await h.worker.status()).state,'review');assert.ok((await h.worker.status()).pending);assert.equal(h.calls.length,0);await assert.rejects(h.worker.resume(),/先核对/);
});
test('changed account identity blocks resume and unreadable game name blocks writes',async()=>{
 const creds=[{id:1,auth_username:'yaJW00718'}],h=harness({creds});legacySkip(h);await h.worker.recover();creds[0].auth_username='replacement00718';await assert.rejects(h.worker.resume(),/变化/);assert.equal(h.calls.length,0);
 const missing=harness({players:async()=>({})});await start(missing);await missing.worker.tick();assert.equal(missing.calls.length,0);assert.equal((await missing.worker.status()).state,'review');
});
test('legacy failures regenerate candidates once on upgrade and remain paused',async()=>{
 const h=harness();const row=legacySkip(h);row.status='failed';row.attempt=1;delete row.previouslyRenamed;delete row.renameEvidence;delete h.values.pokefleet_trainer_rename_history_v1;await h.worker.recover();const q=await h.worker.status();assert.equal(q.rows[0].status,'queued');assert.equal(q.rows[0].attempt,0);assert.ok(q.rows[0].candidates.every(n=>n!=='Maple00718'));assert.equal(q.state,'paused');await h.worker.recover();assert.deepEqual((await h.worker.status()).rows[0].candidates,q.rows[0].candidates);assert.equal(h.calls.length,0);
});
test('explicit retry of failed batch uses fresh candidates and never retries successes',async()=>{
 let deny=true;const h=harness({creds:[{id:1,auth_username:'u1'},{id:2,auth_username:'u2'}],claim:async(cid,name,names)=>{if(cid===2&&deny)return {status:'NAME_CHANGE_LIMIT_REACHED'};names.set(cid,name);return {status:'SUCCESS'};}});await start(h);await h.worker.tick();await h.worker.tick();await h.worker.tick();assert.equal((await h.worker.status()).state,'done');const rejected=h.calls[1].name;
 const recovered=createTrainerRename(h.io);await recovered.recover();await recovered.tick();assert.equal(h.calls.length,2);deny=false;await recovered.resume();await recovered.tick();await recovered.tick();assert.deepEqual(h.calls.map(c=>c.cid),[1,2,2]);assert.notEqual(h.calls[2].name,rejected);assert.equal((await recovered.status()).rows[1].status,'success');
});
test('failed and untouched accounts are eligible in a new all-account preview',async()=>{
 const h=harness({claim:async()=>({status:'NAME_CHANGE_LIMIT_REACHED'})});await start(h);await h.worker.tick();await h.worker.tick();const d=await h.worker.preview(args);assert.equal(d.rows[0].status,'queued');assert.equal(d.rows[0].attempt,0);
});
test('stale queued row is stopped by successful history even if old opt-out is false',async()=>{
 const h=harness();await start(h);h.values.pokefleet_trainer_rename_history_v1={'1':{username:'yaJW00718',currentName:'Changed00718',source:'success'}};await h.worker.tick();assert.equal(h.calls.length,0);assert.equal((await h.worker.status()).rows[0].renameEvidence,'success');
});
test('exhausted custom prefix list is explicit and does not restore false protection',async()=>{
 const h=harness();legacySkip(h,{empty:true});h.values[RENAME_KEY].options.prefixes='Maple';h.values[RENAME_KEY].rows.push({cid:2,username:'u2',status:'success',candidates:['Maple2'],currentName:'Maple2'});await h.worker.recover();const q=await h.worker.status();assert.equal(q.rows[0].status,'skipped');assert.equal(q.rows[0].previouslyRenamed,undefined);assert.match(q.rows[0].message,/前缀不足/);assert.equal(h.calls.length,0);
});

test('short names vary length, preserve zeros, enforce total cap and exclude known prefixes',()=>{
 const rows=buildRenameRows(Array.from({length:3430},(_,i)=>({id:i+1,auth_username:'u'+String(i).padStart(5,'0')})),{attempts:10});
 const all=new Set(),lengths=new Set();
 for(const r of rows){assert.equal(r.candidates.length,10);let previous=null;for(const n of r.candidates){assert.match(n,/^[A-Z][a-z0-9]+$/);assert.ok(n.replace(/\D/g,'')===r.suffix);assert.ok(n.length>=10&&n.length<=12);assert.notEqual(n.length,previous);previous=n.length;lengths.add(n.length);const p=n.replace(/\d/g,'').toLowerCase();assert.ok(!all.has(p));all.add(p);}}
 assert.deepEqual([...lengths].sort(),[10,11,12]);
 const edge=buildRenameRows([{id:1,auth_username:'u000000001'},{id:2,auth_username:'u0000000001'}]);assert.ok(edge[0].candidates.every(n=>n.length===12&&n.replace(/\D/g,'')==='000000001'));assert.equal(edge[1].status,'skipped');
 const custom=buildRenameRows([{id:1,auth_username:'u00718'}],{prefixes:'Longprefix Short',nameLayout:'suffix',attempts:1});assert.deepEqual(custom[0].candidates,['Short00718']);
});
test('old paused batch refreshes untouched and failed automatic candidates but preserves success',async()=>{
 const h=harness({creds:[{id:1,auth_username:'u00718'},{id:2,auth_username:'u00719'},{id:3,auth_username:'u00720'}]});await start(h);await h.worker.tick();await h.worker.stop();
 const q=h.values[RENAME_KEY],success=structuredClone(q.rows[0]);delete q.nameGeneratorVersion;
 q.rows[1].candidates=['Oldlongword00719'];q.rows[1].attempt=1;q.rows[1].status='failed';q.rows[2].candidates=['Otherlongone00720'];
 await h.worker.resume();const next=await h.worker.status();assert.deepEqual(next.rows[0],success);assert.equal(next.nameGeneratorVersion,57);for(const r of next.rows.slice(1)){assert.equal(r.attempt,0);assert.equal(r.status,'queued');assert.ok(r.candidates.every(n=>n.length<=12&&!n.startsWith('Oldlong')&&!n.startsWith('Otherlong')));}
 assert.equal(h.calls.length,1);
});
test('old running batch pauses on recovery; pending request is never regenerated or replayed',async()=>{
 const h=harness();await start(h);delete h.values[RENAME_KEY].nameGeneratorVersion;await h.worker.recover();assert.equal((await h.worker.status()).state,'paused');assert.equal(h.calls.length,0);
 const q=h.values[RENAME_KEY];q.state='running';q.pending={cid:1,candidate:'Existinglong00718',before:'Old1'};const candidates=structuredClone(q.rows[0].candidates);await h.worker.recover();assert.equal((await h.worker.status()).state,'review');await assert.rejects(h.worker.resume(),/核对/);assert.deepEqual((await h.worker.status()).rows[0].candidates,candidates);assert.equal(h.calls.length,0);
});
test('old preview requires regeneration before writes',async()=>{
 const h=harness(),d=await h.worker.preview(args);delete h.values.pokefleet_trainer_rename_draft_v1.nameGeneratorVersion;await assert.rejects(h.worker.start({draftId:d.id}),/重新预览/);assert.equal(h.calls.length,0);
});

test('interleaved feature names retain digits in order, split five-digit runs, and preserve letter identity',()=>{
 const rows=buildRenameRows(Array.from({length:300},(_,i)=>({id:i+1,auth_username:'yaJW'+String(i).padStart(5,'0'),label:'000shadowk'+i})),{attempts:10});
 const letters=[];for(const r of rows)for(const n of r.candidates){assert.equal(n.replace(/\D/g,''),r.suffix);assert.ok(!/\d{3}/.test(n));assert.ok(n.length>=10&&n.length<=12);const key=n.replace(/\d/g,'').toLowerCase();assert.ok([...key].filter(c=>'shadowk'.includes(c)).length>=2);letters.push(key);}
 assert.equal(new Set(letters).size,letters.length);
 const customized=buildRenameRows([{id:1,auth_username:'u00718',label:'other'}],{featureSource:'shadowk',attempts:20});assert.ok(customized[0].candidates.every(n=>[...n.toLowerCase()].filter(c=>'shadowk'.includes(c)).length>=2));
});
test('user-confirmed manual rename is excluded with mapping, exact CID and login binding',async()=>{
 const creds=[{id:24902,auth_username:'yaJW42600',label:'000shadowk42600'},{id:24903,auth_username:'yaJW42601'}],h=harness({creds});
 const d=await h.worker.preview(args),r=d.rows.find(r=>r.cid===24902);assert.equal(r.status,'skipped');assert.deepEqual(r.candidates,[]);assert.equal(r.beforeName,'000shadow42600');assert.equal(r.currentName,'M4a2c600');assert.match(r.message,/用户已确认/);assert.equal(h.values.pokefleet_trainer_rename_history_v1['24902'].source,'user-confirmed');
 await h.worker.start({draftId:d.id});await h.worker.tick();assert.deepEqual(h.calls.map(c=>c.cid),[24903]);await h.worker.stop();
 creds[0].auth_username='different42600';const again=await h.worker.preview(args);assert.equal(again.rows.find(r=>r.cid===24902).status,'queued');
});
test('manual exclusion migrates failed old row; never blocks remaining accounts or replays pending write',async()=>{
 const creds=[{id:24902,auth_username:'yaJW42600'},{id:24903,auth_username:'yaJW42601'}],h=harness({creds});await start(h);await h.worker.stop();const q=h.values[RENAME_KEY];delete q.nameGeneratorVersion;q.rows[0].status='failed';q.rows[0].renameEvidence=null;q.rows[0].candidates=['Old42600'];
 await h.worker.resume();assert.equal((await h.worker.status()).rows[0].status,'skipped');await h.worker.tick();assert.deepEqual(h.calls.map(c=>c.cid),[24903]);await h.worker.stop();
});
test('pending request on manually confirmed account is retained for reconciliation',async()=>{
 const h=harness({creds:[{id:24902,auth_username:'yaJW42600'},{id:24903,auth_username:'yaJW42601'}]});await start(h);const q=h.values[RENAME_KEY];q.pending={cid:24902,candidate:'Old42600',before:'000shadow42600',at:Date.now()};q.rows[0].status='checking';delete q.nameGeneratorVersion;
 await h.worker.recover();const next=await h.worker.status();assert.equal(next.state,'review');assert.equal(next.pending.candidate,'Old42600');assert.equal(next.rows[0].status,'checking');await assert.rejects(h.worker.resume(),/核对/);assert.equal(h.calls.length,0);
});

test('fully random mode needs no digits and ignores numbered-rule leftovers',()=>{
 const creds=[{id:1,auth_username:'NoDigits',label:'FixedFeature'},{id:2,auth_username:'u12345678901234567890'},{id:3,auth_username:'has12middle'}];
 const rows=buildRenameRows(creds,{nameMode:'random',attempts:20,prefixes:'bad123',featureSource:'zzzz',nameLayout:'obsolete',letterStyle:'obsolete'});
 const seen=new Set();for(const r of rows){assert.equal(r.status,'queued');assert.equal(r.candidates.length,20);let last=null;for(const n of r.candidates){assert.match(n,/^[A-Z][a-z]{9,11}$/);assert.notEqual(n.length,last);last=n.length;assert.ok(!seen.has(n.toLowerCase()));seen.add(n.toLowerCase());}}
 assert.equal(buildRenameRows(creds)[0].status,'skipped');assert.throws(()=>buildRenameRows(creds,{nameMode:'invalid'}),/模式无效/);
 let features=[];buildRenameRows(creds,{nameMode:'random',attempts:2,featureSource:'fixed'},[],(length,variant,feature)=>{features.push(feature);return crypto.randomUUID().replace(/[^a-z]/g,'').padEnd(length,'x').slice(0,length);});assert.ok(features.every(f=>f===''));
});
test('random names execute, retry taken candidates and protect successful no-digit accounts',async()=>{
 const h=harness({creds:[{id:1,auth_username:'LettersOnly'}],claim:async(cid,name,names,n)=>{if(n===1)return {status:'CODENAME_NOT_AVAILABLE'};names.set(cid,name);return {status:'SUCCESS'};}});
 const d=await h.worker.preview({selection:{mode:'all'},options:{nameMode:'random',attempts:3}});await h.worker.start({draftId:d.id});await h.worker.tick();await h.worker.stop();const recovered=createTrainerRename(h.io);await recovered.recover();await recovered.resume();await recovered.tick();await recovered.tick();
 assert.equal(h.calls.length,2);assert.ok(h.calls.every(c=>/^[A-Z][a-z]{9,11}$/.test(c.name)));assert.equal((await recovered.status()).rows[0].status,'success');assert.equal(h.saved[0].name,h.calls[1].name);
 const again=await recovered.preview({selection:{mode:'all'},options:{nameMode:'random'}});assert.equal(again.rows[0].status,'skipped');
});
test('random failed retry preserves mode and generates fresh names',async()=>{
 let deny=true;const h=harness({creds:[{id:1,auth_username:'LettersOnly'}],claim:async(cid,name,names)=>{if(deny)return {status:'NAME_CHANGE_LIMIT_REACHED'};names.set(cid,name);return {status:'SUCCESS'};}});
 const d=await h.worker.preview({selection:{mode:'all'},options:{nameMode:'random',attempts:2}});await h.worker.start({draftId:d.id});await h.worker.tick();await h.worker.tick();deny=false;await h.worker.resume();await h.worker.tick();assert.equal(h.calls.length,2);assert.notEqual(h.calls[0].name,h.calls[1].name);assert.match(h.calls[1].name,/^[A-Z][a-z]{9,11}$/);
});
