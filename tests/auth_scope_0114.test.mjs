import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {LpmApi,ApiError} from '../extension/lib/api.js';
import {authFailureKind,apiErrorDetails} from '../extension/lib/auth_failure.js';
import {trainingStopJournal,TRAINING_RISK_KEY} from '../extension/lib/training_stop.js';

const background=fs.readFileSync(new URL('../extension/background.js',import.meta.url),'utf8');
const classify=vm.runInNewContext('('+background.match(/function classifyFailure\(err\) \{[\s\S]*?\n\}/)[0]+')',
  {ApiError,authFailureKind,apiErrorDetails,FAILURE_KINDS:[]});
const response=(status,data={})=>new Response(JSON.stringify(status>=400?{success:false,error:{code:'SESSION_ERROR',message:'session rejected'}}:{success:true,data}),{status});
async function mocked(fetcher,run){const original=globalThis.fetch;globalThis.fetch=fetcher;try{await run(new LpmApi());}finally{globalThis.fetch=original;}}

test('403 is permission denial, never a global expired-login sentinel',async()=>{
  let calls=0,recoveries=0;
  await mocked(async()=>{calls++;return response(403);},async api=>{
    api.setAuthRecoverer(async()=>{recoveries++;return true;});
    await assert.rejects(api.activate(14753),e=>classify(e).kind==='permission'
      && /CID 14753.*POST \/api\/session\/activate.*HTTP 403.*SESSION_ERROR/.test(classify(e).message));
  });assert.equal(calls,1);assert.equal(recoveries,0);
});
test('stopped cultivation audit permits login; account 401 with healthy LPM login cannot freeze all accounts',async()=>{
  const data={[TRAINING_RISK_KEY]:{'14753':{cid:'14753',session:true,activationUnknown:true,intents:[{id:'old',outcome:'unknown'}]}}};
  const storage={get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))};
  let writes=0,reads=0,recoveries=0;
  await mocked(async url=>{if(url.endsWith('/api/auth/me')){reads++;return response(200,{id:1});}writes++;return response(401);},async api=>{
    const journal=trainingStopJournal({storage,api});api.setRequestGuard(journal.guard);
    api.setAuthRecoverer(async()=>{recoveries++;return true;});
    await assert.rejects(api.activate(14753),e=>classify(e).kind==='credential-session' && e.credentialId===14753);
  });assert.equal(writes,1);assert.equal(reads,1);assert.equal(recoveries,0);
  assert.equal(data[TRAINING_RISK_KEY]['14753'].session,false);
  assert.equal(data[TRAINING_RISK_KEY]['14753'].intents[0].id,'old');
});
test('54 account failures share one in-flight user-session read and never replay activation',async()=>{
  let writes=0,reads=0,resolveProbe;
  await mocked(async url=>{if(url.endsWith('/api/auth/me')){reads++;return new Promise(r=>resolveProbe=r);}writes++;return response(401);},async api=>{
    const pending=Array.from({length:54},(_,i)=>api.activate(i+1).catch(e=>e));
    await new Promise(r=>setTimeout(r,30));assert.equal(reads,1);resolveProbe(response(200,{id:1}));
    const errors=await Promise.all(pending);assert.ok(errors.every(e=>classify(e).kind==='credential-session'));
  });assert.equal(writes,54);
});
test('real user-session 401 retains bounded login recovery and retries once',async()=>{
  let writes=0,recoveries=0;
  await mocked(async url=>url.endsWith('/api/auth/me')?response(401):response(++writes===1?401:200),async api=>{
    api.setToken('old');api.setAuthRecoverer(async args=>{assert.equal(args.failedToken,'old');recoveries++;api.setToken('new');return true;});
    await api.activate(14753);
  });assert.equal(writes,2);assert.equal(recoveries,1);
});
test('account-specific rejection after login recovery stays account-scoped',async()=>{
  let probes=0,recoveries=0,writes=0;
  await mocked(async url=>{if(url.endsWith('/api/auth/me'))return response(++probes===1?401:200);writes++;return response(401);},async api=>{
    api.setAuthRecoverer(async()=>{recoveries++;api.setToken('fresh');return true;});
    await assert.rejects(api.activate(14753),e=>classify(e).kind==='credential-session');
  });assert.equal(writes,2);assert.equal(recoveries,1);
});
test('successful activation has no added checks; noAuthRetry consumption never replays',async()=>{
  let calls=0,recoveries=0;
  await mocked(async()=>{calls++;return response(calls===1?200:401);},async api=>{
    api.setAuthRecoverer(async()=>{recoveries++;return true;});await api.activate(14753);
    assert.equal(calls,1);
    await assert.rejects(api.request('/api/game/use_tm',{method:'POST',credentialId:14753,noAuthRetry:true}),{status:401});
  });assert.equal(calls,2);assert.equal(recoveries,0);
});
test('failed user-session probe is a service failure, not proof of bad account or expired login',async()=>{
  await mocked(async url=>response(url.endsWith('/api/auth/me')?503:401),async api=>{
    await assert.rejects(api.activate(14753),e=>classify(e).kind==='service' && e.requestPath==='/api/auth/me');
  });
});
test('stop during auth probe cannot replay a write',async()=>{
  let writes=0,resolveProbe;const controller=new AbortController();
  await mocked(async url=>{if(url.endsWith('/api/auth/me'))return new Promise(r=>resolveProbe=r);writes++;return response(401);},async api=>{
    const pending=api.activate(14753,{signal:controller.signal});
    await new Promise(r=>setTimeout(r,10));controller.abort();
    await assert.rejects(pending,{name:'AbortError'});resolveProbe(response(200));
  });assert.equal(writes,1);
});
test('late 401 recovery receives the token used by that request, not a newer token',async()=>{
  let release,writes=0;
  await mocked(async()=>++writes===1?new Promise(r=>release=r):response(200),async api=>{
    api.setToken('sent-token');api.setAuthRecoverer(async args=>{assert.equal(args.failedToken,'sent-token');return true;});
    const pending=api.listTasks();await new Promise(r=>setTimeout(r,5));api.setToken('newer-token');release(response(401));await pending;
  });
});
test('a token in storage does not resume frozen rotation when /auth/me rejects it',async()=>{
  let resumed=0;
  const fn=background.match(/async function resumeAuthPausedWork\(\) \{[\s\S]*?\n\}/)[0];
  const run=vm.runInNewContext('('+fn+')',{authResumePromise:null,groups:{raw:async()=>[{fleet:{state:'error',authHalt:true}}],resumeAuth:async()=>resumed++},
    listJobs:async()=>[],api:{request:async()=>{throw new ApiError('expired',{status:401});}},log:async()=>{},apiErrorDetails});
  assert.equal(await run(),0);assert.equal(resumed,0);
});
