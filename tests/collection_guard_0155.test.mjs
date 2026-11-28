import assert from 'node:assert/strict';
import test from 'node:test';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {AUDIT_SETTINGS_KEY,auditItemEvidence,createCollectionAuditor} from '../extension/lib/collection_audit.js';
import {getMeta,saveAuditRecord} from '../extension/lib/inventory_db.js';
import {inventoryProgress,newInventoryRun,remainingInventoryIds,runInventorySlice} from '../extension/lib/inventory_run.js';

const items = n => ({items:[{item_id:1301,count:n}]});
let sequence=0;
async function audit(before,after,players=[{level:44},{level:45}]) {
  const id='case-'+(++sequence), fleet={id,batchNo:1,cfg:{}};
  let stage=0;
  const read = value => {if(value instanceof Error)throw value;return value;};
  const run=createCollectionAuditor({
    api:{getPlayer:async()=>read(players[stage]),syncInventory:async()=>read([before,after][stage]),gameState:async()=>({})},
    storage:{get:async()=>({[AUDIT_SETTINGS_KEY]:{enabled:true}})}
  });
  await run(fleet,7,'before');stage++;await run(fleet,7,'after');
  return getMeta('audit:'+id+':1:7');
}
test('missing, rejected, not-ready or invalid stock never implies spent items; independent player statistics survive',async()=>{
  for(const incomplete of [{ready:false},{},new Error('offline'),{items:[{item_id:1301}]}]){
    for(const pair of [[items(40),incomplete],[incomplete,items(40)]]){
      const row=await audit(...pair);
      assert.equal(row.status,'incomplete');assert.equal(row.stats.level.delta,1);
      assert.equal(row.items,undefined);assert.match(auditItemEvidence(row).reason,/道具变化未知/);
    }
  }
});
test('confirmed empty collections establish zero; item comparison survives missing player statistics',async()=>{
  const zero=await audit(items(40),{items:[]});
  assert.equal(zero.status,'complete');
  assert.deepEqual(auditItemEvidence(zero).changes['1301'],{before:40,after:0,delta:-40});
  const delta=await audit(items(2),items(6),[new Error('no player'),new Error('no player')]);
  assert.equal(delta.status,'incomplete');assert.deepEqual(delta.stats,{});
  assert.deepEqual(delta.items['1301'],{before:2,after:6,delta:4});
});
test('stored legacy deltas with no reliable item lists are suppressed even on finishing an older audit',async()=>{
  const legacy={key:'old:1:7',fleetId:'old',batchNo:1,credentialId:'7',at:100,status:'complete',
    before:{stats:{level:{value:44}},items:{1301:40}},after:{stats:{level:{value:45}},items:{}},
    items:{1301:{before:40,after:0,delta:-40}}};
  assert.deepEqual(auditItemEvidence(legacy).changes,{});
  assert.match(auditItemEvidence(legacy).reason,/旧记录/);
  const pending={...legacy,items:undefined,status:'waiting',after:null};
  await saveAuditRecord(legacy.key,pending);
  const run=createCollectionAuditor({api:{getPlayer:async()=>({level:45}),syncInventory:async()=>items(5),gameState:async()=>({})},storage:{get:async()=>({[AUDIT_SETTINGS_KEY]:{enabled:true}})}});
  await run({id:'old',batchNo:1,cfg:{}},7,'after');
  const row=await getMeta('audit:old:1:7');
  assert.equal(row.status,'incomplete');assert.equal(auditItemEvidence(row).ready,false);
  assert.equal(row.stats.level.delta,1);
});

function simulation(targets,max,external,protectedIds=new Set()){
  const run=newInventoryRun('audit-run',targets,null,targets.length,0), calls=[];
  let now=0;
  const signal=new AbortController().signal;
  const io={signal,now:()=>now,pollMs:1,sleep:async()=>{now++;await new Promise(setImmediate);},
    sessions:async()=>({max_sessions:max,sessions:[...external].map(credential_id=>({credential_id,status:'online'}))}),
    protectedIds:async()=>protectedIds,paused:()=>false,check:()=>signal.throwIfAborted(),save:async()=>{},wasSaved:async()=>false,
    activate:async cid=>{calls.push('open '+cid);external.add(cid);},
    capture:async cid=>calls.push('read '+cid),
    deactivate:async cid=>{calls.push('close '+cid);external.delete(cid);},isAuth:()=>false};
  return {run,io,calls};
}
test('full vs spare capacity produces the same retryable occupied result without touching an external session',async()=>{
  for(const max of [1,2]){
    const h=simulation([10],max,new Set([10]));
    assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
    assert.deepEqual(h.calls,[]);assert.deepEqual(remainingInventoryIds(h.run),[10]);
    const p=inventoryProgress(h.run,{details:true});
    assert.equal(p.occupied,1);assert.equal(p.retryable,1);assert.equal(p.failed,0);
    assert.equal(p.failures[0].cid,10);
  }
});
test('other accounts finish and only temporary skips retry; legacy journals and pagination retain all occupied CIDs',async()=>{
  const h=simulation([10,11,12],3,new Set([10]),new Set([11]));
  assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
  assert.deepEqual(h.calls,['open 12','read 12','close 12']);assert.deepEqual(remainingInventoryIds(h.run),[10]);
  const ids=Array.from({length:27},(_,i)=>i+100);
  const old=newInventoryRun('legacy',ids,null,ids.length);
  for(const id of ids)old.results[id]={kind:'skipped',reason:'已有其他会话'};
  assert.deepEqual(remainingInventoryIds(old),ids);
  assert.deepEqual(inventoryProgress(old,{details:true,offset:25}).failures.map(i=>i.cid),[125,126]);
  const retry=simulation(remainingInventoryIds(h.run),1,new Set());
  assert.deepEqual(await runInventorySlice(retry.run,retry.io),{done:true});
  assert.deepEqual(retry.calls,['open 10','read 10','close 10']);
});
test('definitive activation rejection or rate limit never reads or closes a session opened by another owner',async()=>{
  for(const status of [409,429]){
    const external=new Set(), h=simulation([9],2,external);
    h.io.activate=async cid=>{h.calls.push('open '+cid);external.add(cid);throw Object.assign(Error('server rejected'),{status});};
    assert.deepEqual(await runInventorySlice(h.run,h.io),{done:true});
    assert.deepEqual(h.calls,['open 9']);assert.deepEqual([...external],[9]);assert.deepEqual(remainingInventoryIds(h.run),[9]);
  }
});

test('audit screen and CSV conceal unsupported historic spend and show valid item deltas',async t=>{
  const {JSDOM}=await import('../desktop/node_modules/jsdom/lib/api.js');
  const {installCollection}=await import('../extension/inventory/collection.js');
  const dom=new JSDOM('<section id="view-collection"></section><button data-view="collection"></button>');
  for(const k of ['document','MutationObserver','Option','Node','Event'])globalThis[k]=dom.window[k];
  globalThis.chrome={storage:{local:{get:async()=>({})}}};
  const base={credentialId:'700',fleetId:'proof',batchNo:1,at:1000,status:'complete',before:{at:1,stats:{},items:{1301:40}},after:{at:2,stats:{},items:{}},items:{1301:{before:40,after:0,delta:-40}}};
  await saveAuditRecord('old-ui',{...base,key:'old-ui'});
  const good={...base,key:'confirmed-ui',batchNo:2,at:2000,before:{...base.before,itemsVerified:true},after:{...base.after,itemsVerified:true},stats:{level:{before:44,after:45,delta:1}}};
  await saveAuditRecord('confirmed-ui',good);
  const blobs=[];
  t.mock.method(URL,'createObjectURL',blob=>{blobs.push(blob);return 'blob:test';});
  t.mock.method(dom.window.HTMLAnchorElement.prototype,'click',()=>{});
  try{
    installCollection({getAccounts:()=>[{credentialId:'700',label:'模拟账号'}],send:async()=>({ok:true}),toast(){}});
    document.querySelector('[data-collection-tab=audits]').click();
    for(let i=0;i<100&&!document.querySelector('.collection-change');i++)await new Promise(r=>setTimeout(r,5));
    const cards=[...document.querySelectorAll('.collection-change')];
    assert.equal(cards.length,2);
    const [oldCard,completeCard]=[1,2].map(n=>cards.find(c=>c.textContent.includes('第 '+n+' 批')));
    assert.match(oldCard.textContent,/数据不完整/);assert.match(oldCard.textContent,/道具变化未知/);
    assert.doesNotMatch(oldCard.textContent,/-40/);assert.match(completeCard.textContent,/-40/);
    [...document.querySelectorAll('button')].find(b=>b.textContent==='导出当前结果').click();
    const csv=await blobs[0].text();
    const old=csv.split('\n').filter(line=>line.includes('"proof","1"')).join('\n');
    const fresh=csv.split('\n').filter(line=>line.includes('"proof","2"')).join('\n');
    assert.match(old,/道具变化未知/);assert.doesNotMatch(old,/-40/);
    assert.match(fresh,/道具 1301/);assert.match(fresh,/-40/);
  }finally{dom.window.close();}
});

test('full dashboard offers retry for occupied-only legacy run and shows its account and reason',async t=>{
  const {JSDOM}=await import('../desktop/node_modules/jsdom/lib/api.js');
  const {readFile}=await import('node:fs/promises');
  const {installCaptureProgress}=await import('../extension/inventory/capture-progress.js');
  const html=await readFile(new URL('../extension/inventory/dashboard.html',import.meta.url),'utf8');
  const dom=new JSDOM(html,{url:'https://pokefleet.test'}), win=dom.window;
  globalThis.window=win;globalThis.document=win.document;globalThis.localStorage=win.localStorage;
  globalThis.chrome={runtime:{onMessage:{addListener(){}}}};
  const run=newInventoryRun('legacy',[1,2],null,2);
  run.state='done';run.results={1:'saved',2:{kind:'skipped',reason:'已有其他会话'}};
  const sent=[],messages=[];
  try{
    installCaptureProgress({toast:s=>messages.push(s),send:async msg=>{
      sent.push(msg);
      return {ok:true,data:msg.cmd==='getInventoryOnlyProgress'?inventoryProgress(run,msg):{}};
    }});
    await new Promise(setImmediate);
    const q=id=>document.getElementById('capture-'+id);
    assert.equal(q('retry').hidden,false);
    assert.match(q('summary').textContent,/临时占用 1/);
    q('errors').open=true;await q('errors').ontoggle();
    assert.match(q('error-list').textContent,/CID 2 · 已有其他会话/);
    await q('retry').onclick();
    assert.equal(sent.find(m=>m.cmd==='startInventoryOnly').retryRunId,'legacy');
    assert.ok(messages.includes('后台采集已启动'));
  }finally{win.dispatchEvent(new win.Event('pagehide'));win.close();}
});
