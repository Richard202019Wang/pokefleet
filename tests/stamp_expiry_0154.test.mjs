import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stampAvailability, chooseStampRally } from '../extension/lib/stamp_policy.js';
import { LpmApi } from '../extension/lib/api.js';
import { restoreStampPin, updateStampOptions } from '../extension/popup/stamp_options.js';

const now = Date.parse('2026-11-28T05:00:00Z');
const base = {id:'old',name:'Rally',stop_count:1,stamped:0,rewards_possible:1,rewards_claimed:0};
const good = {...base,id:'good',stop_count:20};
const cfg = {stampScope:'all'};
const state = fields => stampAvailability({...base,...fields},now).state;
const tasksPath = '/api/automation/tasks', listPath = '/api/game/stamp_rallies';

test('clock boundary, seconds, ISO with offsets, expiry/availability markers and conflicting dates', () => {
  for (const fields of [
    {expires_at_ms:now},{expires_at:now/1000},{end_timestamp: String(now/1000)},
    {endTimeMs:now-1},{expiresAt:'2026-11-28T00:00:00-05:00'},
    {expired:'true'},{isExpired:1},{status:'EXPIRED'},{state:'ENDED'},
    {is_active:true,end_time_ms:now},{expires_at_ms:now+1,end_time_ms:now}
  ]) assert.equal(state(fields),'expired',JSON.stringify(fields));
  assert.equal(state({start_time_ms:now+1}),'upcoming');
  assert.equal(state({status:'closed'}),'closed');
  assert.equal(state({is_available:false}),'closed');
  for (const fields of [{end_time:'next Tuesday'}, {end_time:'2026-11-28T12:00:00'}, {start_time_ms:now+10,end_time_ms:now+1}])
    assert.equal(state(fields),'unknown');
  for (const fields of [{expires_at_ms:now+1},{start_time:now/1000},{expired:'false'}, {}, {expires_at_ms:0}, {expires_at_ms:null}])
    assert.equal(state(fields),'available');
});

test('automatic selection ignores expired shorter rallies, pinned IDs cannot fall back, ambiguous records never dispatch', () => {
  for(const status of [{expired:true},{end_time:'not a date'},{end_time_ms:now},{is_active:false},{start_time_ms:now+1}]){
    const list=[{...base,...status},good];
    assert.equal(chooseStampRally(list,cfg,{now}).pick.id,'good');
    const fixed=chooseStampRally(list,{...cfg,stampRallyId:'old'},{now});
    assert.equal(fixed.pick,undefined);assert.equal(fixed.unavailable,true);assert(fixed.error);
  }
  assert.equal(chooseStampRally([base,{...base,expired:true},good],cfg,{now}).pick.id,'good');
  assert(chooseStampRally([{...base,end_time_ms:'?' }],cfg,{now}).error);
});

async function fixture(run, handler) {
  const api=new LpmApi(),previous=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options)=>{
    const call={path:new URL(url).pathname,method:options.method,cid:new Headers(options.headers).get('X-Credential-ID'),
      body:options.body?JSON.parse(options.body):undefined,cache:options.cache};
    calls.push(call);
    const value=await handler(call,calls);
    return value instanceof Response ? value : Response.json({success:true,data:value});
  };
  try {await run(api,calls);} finally {globalThis.fetch=previous;}
}

test('fixed, independent and saved server configurations share a fresh per-CID eligibility check', async () => {
  const config={rally_id:'old',catch_only_shiny:true};
  await fixture(async(api,calls)=>{
    await assert.rejects(api.createTask(1,'stamp_rally',config),/过期/);
    await assert.rejects(api.createTask(1,'stamp_rally',null),/过期/);
    await api.createTask(2,'stamp_rally',null);
    assert.deepEqual(calls.filter(c=>c.path===listPath).map(c=>[c.cid,c.cache]),[['1','no-store'],['1','no-store'],['2','no-store']]);
    assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>[c.cid,c.body]),[['2',{type:'stamp_rally',credential_id:2,config}]]);
  }, c => {
    if(c.path==='/api/automation/configs')return [{task_type:'stamp_rally',config}];
    if(c.path===listPath)return [{...base,expired:c.cid==='1'}];
    if(c.path===tasksPath)return {id:17};
    throw Error(c.path);
  });
});

test('missing, malformed or ambiguous list/config never falls through to an implicit stamp task',async()=>{
  for(const [list,config] of [[[],{rally_id:'old'}],[{}, {rally_id:'old'}],[[base,base],{rally_id:'old'}],[[base],{}],[[base],null]]){
    await fixture(async(api,calls)=>{
      await assert.rejects(api.createTask(1,'stamp_rally',config), e=>e.stampNotSent===true);
      assert.equal(calls.some(c=>c.method==='POST'),false);
    }, c=>c.path==='/api/automation/configs'?[]:list);
  }
});

test('after read-only network failure there is no POST or unknown write intent', async()=>{
  await fixture(async(api,calls)=>{
    await assert.rejects(api.createTask(1,'stamp_rally',{rally_id:'old'}),e=>e.stampNotSent&&e.transport);
    assert.equal(calls.length,1);
  }, ()=>{throw Error('network offline');});
});

test('rally expiring while the global request guard is pending is rejected at send time', async()=>{
  const previous=Date.now;let clock=now;Date.now=()=>clock;
  try{
    await fixture(async(api,calls)=>{
      api.setRequestGuard(async(path,method)=>{if(method==='POST')clock=now+2;});
      await assert.rejects(api.createTask(3,'stamp_rally',{rally_id:'old'}),e=>e.stampNotSent&&e.stampState==='expired');
      assert.deepEqual(calls.map(c=>c.method),['GET']);
    },()=>[{...base,expires_at_ms:now+1}]);
  }finally{Date.now=previous;}
});

test('retry after 412 checks the same pinned activity again after login',async()=>{
  let reads=0;
  await fixture(async(api,calls)=>{
    await assert.rejects(api.createTaskEnsured(8,'stamp_rally',{rally_id:'old'}),/过期/);
    assert.equal(reads,2);
    assert.equal(calls.filter(c=>c.path===tasksPath&&c.method==='POST').length,1);
  }, c=>{
    if(c.path===listPath)return [{...base,expired:++reads>1}];
    if(c.path===tasksPath)return Response.json({success:false,error:{code:'NO_SESSION',message:'offline'}},{status:412});
    if(c.path==='/api/session/activate')return {};
    throw Error(c.path);
  });
});

test('restored expired pin stays explicit; a fresh list offers only live options',()=>{
  const prev=globalThis.Option;
  globalThis.Option=class {constructor(text,value){this.text=text;this.value=value;this.disabled=false;}};
  try{
    const select={options:[], value:'',append(o){this.options.push(o);},replaceChildren(...items){this.options=items;}};
    restoreStampPin(select,'old');
    assert.equal(select.value,'old');
    assert.deepEqual(updateStampOptions(select,[{...base,expired:true},good]),{available:1,expired:1,other:0});
    assert.equal(select.value,'old');assert(select.options.find(x=>x.value==='old').disabled);
    select.value=''; updateStampOptions(select,[{...base,expired:true},good]);
    assert.deepEqual(select.options.map(o=>o.value),['','good']);
  }finally{globalThis.Option=prev;}
});

test('a manual driver stopped while its list read is pending cannot POST after that read settles',async()=>{
  const gate=Promise.withResolvers(), entered=Promise.withResolvers(),driver=new AbortController();
  await fixture(async(api,calls)=>{
    const work=api.createTaskEnsured(8,'stamp_rally',{rally_id:'old'},{beforeSend:()=>driver.signal.throwIfAborted()});
    await entered.promise;driver.abort();gate.resolve([base]);
    await assert.rejects(work,{name:'AbortError'});
    assert.equal(calls.filter(c=>c.method==='POST').length,0);
  },c=>{if(c.path!==listPath)throw Error(c.path);entered.resolve();return gate.promise;});
});

test('only explicit auth/session rejections clear a sent stamp, while uncertain POST outcomes require reconciliation',async()=>{
  for(const [status,code,known] of [[401,'UNAUTHORIZED',true],[403,'FORBIDDEN',true],[412,'NO_SESSION',true],[503,'MAINTENANCE',false],[0,'NETWORK',false]]){
    await fixture(async(api,calls)=>{
      await assert.rejects(api.createTask(1,'stamp_rally',{rally_id:'old'}),e=>(e.stampNotSent===true)===known);
      assert.equal(calls.filter(c=>c.method==='POST').length,1);
    }, c=>{
      if(c.path===listPath)return [base];
      if(!status)throw Error('connection closed');
      return Response.json({success:false,error:{code,message:code}},{status});
    });
  }
});

test('a server-backed stamp keeps the verified ID across a 412 and never switches to newly changed server defaults',async()=>{
  let configReads=0,posts=0;const saved={rally_id:'old',send_notification:true};
  await fixture(async(api,calls)=>{
    await api.createTaskEnsured(1,'stamp_rally',null);
    assert.equal(configReads,1);
    assert.deepEqual(calls.filter(c=>c.path===tasksPath).map(c=>c.body.config),[saved,saved]);
  }, c=>{
    if(c.path==='/api/automation/configs')return [{task_type:'stamp_rally',config:++configReads===1?saved:{rally_id:'good'}}];
    if(c.path===listPath)return [base,good];
    if(c.path==='/api/session/activate')return {};
    if(c.path===tasksPath)return ++posts===1?Response.json({success:false,error:{code:'NO_SESSION'}},{status:412}):{id:42};
    throw Error(c.path);
  });
});
