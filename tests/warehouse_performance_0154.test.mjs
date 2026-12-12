import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {trainingSpeciesCounts,trainingPage} from '../extension/lib/collection_training_index.js';
import {createCapacityStatusReader} from '../extension/lib/capacity_status.js';
import {installCapacity} from '../extension/inventory/capacity.js';
import {installCollection} from '../extension/inventory/collection.js';
import {openInventoryDb,replaceAccountSnapshot,applyTrainingSnapshot,ensureTrainingSummaries,getAccounts,clearInventoryIndex} from '../extension/lib/inventory_db.js';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL||'../desktop/node_modules/fake-indexeddb/auto/index.mjs');

const pause=()=>new Promise(resolve=>setTimeout(resolve,3));
async function until(fn){
  const start=performance.now();
  while(!fn()){if(performance.now()-start>15000)throw Error('Timed out waiting for the warehouse view. '+document.querySelector('.collection-content')?.textContent.slice(0,180));await pause();}
}
function windowFor(html){
  const dom=new JSDOM(html,{pretendToBeVisual:true});
  for(const k of ['document','MutationObserver','Option','Node','Event'])globalThis[k]=dom.window[k];
  return dom;
}
const snap=(id,at,pokemon)=>({capturedAt:at,account:{credentialId:String(id),capturedAt:at,label:'玩家 '+id},pokemon:pokemon.map((p,i)=>({key:id+':'+i,instanceId:String(i),credentialId:String(id),...p})),items:{}});
test('capture, import-style replacement, legacy repair and training update share one species count',async()=>{
  await clearInventoryIndex();const input=snap(5,100,[{speciesId:384,dynamax:1},{speciesId:150,gigantamax:1},{speciesId:150}]);
  await replaceAccountSnapshot(input);
  assert.deepEqual((await getAccounts())[0].trainingSpeciesCounts,{'150':1,'384':1});
  const db=await openInventoryDb(),tx=db.transaction('accounts','readwrite');
  tx.objectStore('accounts').put(input.account);
  await new Promise((ok,bad)=>{tx.oncomplete=ok;tx.onabort=bad;});db.close();
  assert.deepEqual(await ensureTrainingSummaries([5]),[{id:'5',stamp:100,counts:{'150':1,'384':1}}]);
  await applyTrainingSnapshot({...snap(5,200,[{speciesId:144,dynamax:1}]),stockVerified:true},[]);
  await replaceAccountSnapshot(snap(5,150,[]));
  assert.deepEqual((await getAccounts())[0].trainingSpeciesCounts,{'144':1});
  // The debit only changed items: the caller need not supply a second Pokémon list.
  await applyTrainingSnapshot({...snap(5,210,[]),pokemon:undefined},[],{itemsOnly:true,baseAt:200});
  assert.deepEqual((await getAccounts())[0].trainingSpeciesCounts,{'144':1});
  await applyTrainingSnapshot(snap(5,220,[{speciesId:150,gigantamax:1}]),[],{oldKey:'5:0',newKey:'5:0',baseAt:210});
  assert.deepEqual((await getAccounts())[0].trainingSpeciesCounts,{'150':1});
});

test('indexed groups follow the original account order, overlap and search; totals include all pages',()=>{
  const accounts=Array.from({length:80},(_,i)=>({id:i,counts:{150:3,384:2}}));
  const page=trainingPage(accounts,a=>a.counts,a=>a.id===0,id=>id===384,2);
  assert.equal(page.total,163);assert.equal(page.pages,3);
  assert.equal(page.groups[0].account.id,28);assert.equal(page.groups[0].from,1);
  assert.deepEqual(trainingSpeciesCounts([{speciesId:150,dynamax:1,gigantamax:1}]),{'150':1});
});

test('capacity list requests only visible pages; equal payloads skip repaint',async()=>{
  const rows=Array.from({length:140},(_,i)=>({id:i+1,state:'success'}));
  let calls=0;
  const read=createCapacityStatusReader({fleet:{getRawFleet:async()=>({id:'r',cfg:{capacityCleanup:true}})},cleanup:{status:async()=>({active:true,total:150,results:rows})},candy:{status:async()=>{calls++;}}});
  const a=await read({command:'inventoryCandyCapacity',page:2});
  assert.equal(a.results.length,50);assert.equal(a.results[0].id,51);assert.equal(a.processed,140);
  assert.equal(a.command,'inventoryCleanup');assert.deepEqual(await read({command:'inventoryCandyCapacity',page:2,known:a.revision}),{unchanged:true});
  rows[56].reason='changed';assert.notEqual((await read({command:'inventoryCandyCapacity',page:2,known:a.revision})).revision,a.revision);
  assert.equal(calls,0);
});

test('hidden capacity stops polling, revisiting refreshes and selecting a second search preserves the first',async()=>{
  const count=Number(process.env.PF_WAREHOUSE_BENCH_ACCOUNTS||80);
  const dom=windowFor('<button id="capacity-warning"><span id="capacity-warning-text"></span></button><section id="view-capacity" hidden></section><button data-view="capacity"></button>');
  const accounts=Array.from({length:count},(_,i)=>({credentialId:String(i+1),label:'账户-'+String(i+1).padStart(4,'0'),itemCount:100,itemCountReliable:true,maxItemStorage:100,capturedAt:1}));
  const calls=[];const host=document.querySelector('#view-capacity');
  const send=async m=>{calls.push(m.cmd);return {ok:true,data:m.cmd==='listPresets'||m.cmd==='listPresetPages'?[]:m.cmd==='inventoryCapacityStatusPage'?{page:1,pages:1,resultCount:0,results:[],revision:'x'}:{}};};
  try{
    installCapacity({getAccounts:()=>accounts,send,showAccount(){},refresh:async()=>{}});
    assert.deepEqual(calls,[]);
    const clock=performance.now();host.hidden=false;await until(()=>calls.includes('inventoryCapacityStatusPage'));
    const first=Math.round(performance.now()-clock);
    const query=document.querySelector('#capacity-query'),select=document.querySelector('#capacity-select');
    const mark=performance.now();query.value='账户-0001';query.dispatchEvent(new Event('input'));select.click();
    query.value='账户-0002';query.dispatchEvent(new Event('input'));select.click();
    assert.match(document.querySelector('#capacity-count').textContent,/已选 2 个 · 当前结果外 1 个/);
    const search=Math.round(performance.now()-mark);
    host.hidden=true;await pause();document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(calls.filter(c=>c==='inventoryCapacityStatusPage').length,1);
    host.hidden=false;await until(()=>calls.filter(c=>c==='inventoryCapacityStatusPage').length===2);
    if(process.env.PF_WAREHOUSE_BENCH_ACCOUNTS)console.log({capacityAccounts:count,capacityFirstMs:first,twoSearchAndSelectMs:search});
  }finally{host.hidden=true;await pause();dom.window.close();}
});

test('warehouse training and diagnostics load the visible page; one refresh updates only the changed snapshot',async()=>{
  const count=Number(process.env.PF_WAREHOUSE_BENCH_ACCOUNTS||85);
  await clearInventoryIndex();
  const samples=[{speciesId:150,dynamax:1,level:40},{speciesId:384,gigantamax:1,level:40},{speciesId:25}];
  const db=await openInventoryDb(),tx=db.transaction(['accounts','pokemon'],'readwrite');
  for(let id=1;id<=count;id++){
    const s=snap(id,100,samples);
    tx.objectStore('accounts').put({...s.account,trainingSpeciesCounts:trainingSpeciesCounts(s.pokemon)});
    for(const p of s.pokemon)tx.objectStore('pokemon').put(p);
  }
  await new Promise((ok,bad)=>{tx.oncomplete=ok;tx.onabort=bad;});db.close();
  let accounts=await getAccounts();const originalFetch=globalThis.fetch;
  globalThis.fetch=async url=>Response.json(url.endsWith('collection.json')?{species:[{id:150,en:'Mewtwo',zh:'超梦'},{id:384,en:'Rayquaza',zh:'裂空座'}]}:{});
  const dom=windowFor('<section id="view-collection"></section><button data-view="collection"></button>');
  try{
    const c=installCollection({getAccounts:()=>accounts,showAccount(){},showPokemon(){},send:async()=>({ok:true}),toast(){},openFinder(){}});
    const q=s=>document.querySelector(s),status=()=>q('#view-collection [role=status]').textContent,clock=performance.now();
    q('[data-collection-tab=training]').click();await until(()=>status().includes('共 2 只匹配'));
    const scope=q('#collection-account');scope.value='';scope.dispatchEvent(new Event('input'));
    await until(()=>status().includes('共 '+count*2+' 只匹配'));const first=Math.round(performance.now()-clock);
    assert.equal(document.querySelectorAll('.collection-training').length,60);
    const switchAt=performance.now();
    [...document.querySelectorAll('.pf-page-buttons button')].find(b=>b.textContent==='下一页').click();
    await until(()=>q('.collection-training .collection-link')?.textContent.includes('超梦')&&q('.pf-page-info')?.textContent.includes('2 /'));
    const switching=Math.round(performance.now()-switchAt);
    q('#collection-query').value='裂空座';q('#collection-query').dispatchEvent(new Event('input'));await until(()=>status().includes('共 '+count+' 只匹配'));
    await replaceAccountSnapshot(snap(1,200,[]));accounts=await getAccounts();await c.refresh();assert.match(status(),new RegExp('共 '+(count-1)+' 只匹配'));
    q('[data-collection-tab=diagnostics]').click();await until(()=>status().includes('显示本页 60 个诊断'));
    assert.equal(document.querySelectorAll('.collection-training').length,60);
    if(process.env.PF_WAREHOUSE_BENCH_ACCOUNTS)console.log({warehouseAccounts:count,pokemon:count*3,indexedFirstMs:first,switchPageMs:switching});
  }finally{dom.window.close();globalThis.fetch=originalFetch;}
});
