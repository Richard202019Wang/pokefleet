import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL || '../desktop/node_modules/fake-indexeddb/auto/index.mjs');
import * as capture from '../extension/lib/inventory_capture.js';
import {LpmApi} from '../extension/lib/api.js';
import {AUDIT_SETTINGS_KEY,createCollectionAuditor} from '../extension/lib/collection_audit.js';
import {normalizeCompleteInventorySnapshot, completeInventoryItemCounts} from '../extension/lib/inventory_normalize.js';
import {captureRankKey, INVENTORY_RUN_KEY} from '../extension/lib/inventory_run.js';
import {getMeta,setMeta,replaceAccountSnapshot,clearInventoryIndex,publishCaptureRanking,getAccountSnapshot,
  savePickerScan,INVENTORY_CLEAR_KEY} from '../extension/lib/inventory_db.js';
import {indexPokemon} from '../extension/inventory/cultivation-picker.js';

const credential=id=>({id,label:'测试'+id,auth_username:'QA'+id});
const contents=(c,time)=>normalizeCompleteInventorySnapshot({credential:c,capturedAt:time,player:{name:'QA',pokemon_count:1},
  pokemon:{pokemon:[{id:'1',pokedex_id:381,shiny:true,location_card_id:224}]},inventory:{items:[{item_id:1301,count:35}]}});
const row=s=>({id:s.account.credentialId,stamp:s.capturedAt,runId:'fixture',complete:true,traits:indexPokemon(s.pokemon,{})});

test('both collectors and task evidence reject missing, partial, unrelated, duplicate and malformed bag collections',()=>{
  const bag=[{item_id:1301,count:1}];
  for(const bad of [{},{rewards:{items:bag}},{data:{items:bag},pagination:{has_more:true}},{ready:false,data:bag},{items:[...bag,...bag]},
    {items:[{id:' ',quantity:0}]},{items:[{id:1,count:false}]},{items:[{id:0,quantity:1}]},{items:[{id:1,quantity:-1}]}])
    assert.throws(()=>completeInventoryItemCounts(bad),e=>e.captureRetry);
  assert.deepEqual(completeInventoryItemCounts({inventory:{items:{a:{itemId:'1301',amount:'3'}}}}),{1301:3});
  assert.deepEqual(completeInventoryItemCounts({data:[]}),{});
  const empty={credential:credential(1),player:{name:'QA',pokemon_count:0},pokemon:{pokemon:[]},inventory:{items:{}}};
  assert.equal(normalizeCompleteInventorySnapshot(empty).account.pokemonComplete,true);
  for(const bad of [{pokemon:{other:{pokemon:[]}}},{pokemon:{complete:false,pokemon:[]}},
    {inventory:{data:{items:[]},hasMore:true}},{player:{name:'QA',pokemon_count:1}},
    {player:{name:'QA',pokemon_count:0,item_count:4}},{pokemon:[null]}])
    assert.throws(()=>normalizeCompleteInventorySnapshot({...empty,...bad}),e=>e.captureRetry);
});

test('a paused queue performs just the manual request; partial HTTP success retains the warehouse and stop cancels late admissions',async()=>{
  const mem={},oldNow=Date.now, now=oldNow();let advance=0, allow=false, invalid=true, cancelled=false;
  Date.now=()=>now+advance;
  globalThis.chrome={storage:{local:{get:async key=>({[key]:structuredClone(mem[key])}),set:async obj=>Object.assign(mem,structuredClone(obj))}},
    alarms:{create:async()=>{},clear:async()=>{}}};
  const reads=[],backups=[];
  const c=credential(51),old=contents(c,1);
  await replaceAccountSnapshot(old);
  capture.initInventoryCapture({policy:async()=>({allow}),api:{
    getPlayer:async id=>{reads.push(id);if(cancelled)await capture.stopInventoryCapture();return {name:'QA',pokemon_count:invalid?1:0};},
    syncPokemon:async()=>invalid?{}:{pokemon:[]},syncInventory:async()=>invalid?{}:{items:[]}},
    backup:async s=>backups.push(s),saveDiagnostic:async()=>{},log:async()=>{}});
  try{
    await capture.configureCapture({gapMs:250});await capture.stopInventoryCapture();
    const oldEpoch=capture.captureGeneration();
    assert.equal((await capture.enqueueInventoryCapture([credential(97)],'fleet-running')).queued,0);
    assert.equal((await capture.enqueueInventoryCapture([c],'manual-online')).queued,1);
    await new Promise(r=>setTimeout(r,5));advance+=3000;allow=true;
    await capture.processInventoryQueue();
    assert.equal((await getAccountSnapshot(c.id)).account.rareCandy,35);
    assert.equal((await getAccountSnapshot(c.id)).pokemon.length,1);
    assert.equal(backups.length,0);
    assert.equal(mem.pokefleet_inventory_capture_settings_v1.paused,true);
    invalid=false;advance+=4000;await capture.processInventoryQueue();
    assert.deepEqual(reads,[51,51]);
    assert.equal((await getAccountSnapshot(c.id)).pokemon.length,0);
    assert.equal(mem.pokefleet_inventory_capture_stats_v1.completed,1);
    assert.equal(mem.pokefleet_inventory_capture_settings_v1.paused,true);
    allow=false;await capture.enqueueInventoryCapture([c],'manual-online');await new Promise(r=>setTimeout(r,5));
    allow=true;cancelled=true;advance+=3000;await capture.processInventoryQueue();
    assert.equal(mem.pokefleet_inventory_capture_stats_v1.completed,1);
    assert.equal((await capture.enqueueInventoryCapture([c],'manual-online',{generation:oldEpoch})).queued,0);
    assert.equal((await capture.captureStatus()).pending,0);
  }finally{await capture.stopInventoryCapture();Date.now=oldNow;}
});

test('repeated empty reads cannot replace an indexed account without verification by the collector',async()=>{
  const c=credential(52);await replaceAccountSnapshot(contents(c,1));
  const empty=at=>normalizeCompleteInventorySnapshot({credential:c,capturedAt:at,player:{name:'QA'},pokemon:{pokemon:[]},inventory:{items:[]}});
  await assert.rejects(replaceAccountSnapshot(empty(100),{captureStartedAt:90}),e=>e.captureRetry);
  assert.equal((await getAccountSnapshot(52)).account.rareCandy,35);
  const tomorrow=24*60*60*1000;
  await assert.rejects(replaceAccountSnapshot(empty(tomorrow+100),{captureStartedAt:tomorrow+90}),e=>e.captureRetry);
  assert.equal((await getAccountSnapshot(52)).account.rareCandy,35);
  await assert.rejects(replaceAccountSnapshot(empty(tomorrow+205),{captureStartedAt:tomorrow+200}),e=>e.captureRetry);
  assert.equal((await getAccountSnapshot(52)).pokemon.length,1);
  const exact=normalizeCompleteInventorySnapshot({credential:c,capturedAt:tomorrow+225,player:{name:'QA',pokemonCount:0,item_count:0},pokemon:[],inventory:{items:[]}});
  // A raw snapshot with plausible totals is not a receipt from the live collector.
  await assert.rejects(replaceAccountSnapshot(exact,{captureStartedAt:tomorrow+220}),/完整性/);
  assert.equal((await getAccountSnapshot(52)).account.rareCandy,35);
  capture.initInventoryCapture({api:{getPlayer:async()=>({name:'QA',pokemonCount:0,item_count:0}),
    syncPokemon:async()=>[],syncInventory:async()=>({items:[]})},captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
  await capture.captureFullAccount(c,'verified-zero',new AbortController().signal);
  assert.equal((await getAccountSnapshot(52)).pokemon.length,0);
  assert.equal((await getAccountSnapshot(52)).account.rareCandy,0);
});

test('unready player envelopes and invalid totals cannot authorize an empty warehouse',async()=>{
  const c = credential(53);
  await replaceAccountSnapshot(contents(c, 1));
  const empty = player => normalizeCompleteInventorySnapshot({
    credential:c, player, pokemon:[], inventory:{items:[]}, capturedAt:100,
  });
  const zero = {name:'QA', pokemon_count:'0'};
  const invalid = [
    {ready:false, data:zero}, {data:{inventory:{...zero, complete:false}}},
    {data:{pagination:{has_more:true}, data:zero}},
    ...['unavailable', false, ' ', [], -1, 0.5, '9007199254740992'].map(pokemon_count=>({name:'QA',pokemon_count})),
  ];
  for (const player of invalid) assert.throws(()=>empty(player),error=>error.captureRetry===true);
  const saved = await getAccountSnapshot(c.id);
  assert.equal(saved.pokemon.length,1);
  assert.equal(saved.account.rareCandy,35);
  await assert.rejects(replaceAccountSnapshot(empty({data:zero}),{captureStartedAt:90}),/完整性/);
  capture.initInventoryCapture({api:{getPlayer:async()=>({data:zero}),syncPokemon:async()=>[],
    syncInventory:async()=>({items:[]})},captureForms:async()=>({}),backup:async()=>{},saveDiagnostic:async()=>{}});
  await capture.captureFullAccount(c,'only-pokemon-confirmed',new AbortController().signal);
  assert.equal((await getAccountSnapshot(c.id)).pokemon.length,0);
  assert.equal((await getAccountSnapshot(c.id)).account.rareCandy,35);
  assert.match((await getAccountSnapshot(c.id)).account.itemWarning,/空/);
});

test('clear is atomic with capture, removes matching and receipts, fences an older scan and preserves presets',async()=>{
  const c=credential(125),s=contents(c,Date.now()-300);
  await replaceAccountSnapshot(s,{captureRank:row(s)});await publishCaptureRanking('fixture');
  await setMeta('value-finder-presets',{keep:true});await setMeta('collection-diagnostic:125',{status:'complete'});
  await setMeta(INVENTORY_RUN_KEY,{id:'fixture',state:'running',active:{125:{cid:125}}});
  await assert.rejects(clearInventoryIndex(),/采集尚未结束/);
  assert.equal((await getAccountSnapshot(125)).pokemon[0].speciesId,381);
  const report=await getMeta('cultivation-picker-index-v1');
  assert.equal(report.rows.length,1);
  await setMeta(INVENTORY_RUN_KEY,{id:'fixture',state:'stopped',active:{}});
  await clearInventoryIndex();
  for(const key of [INVENTORY_RUN_KEY,'warehouse-rank-published','cultivation-picker-index-v1','collection-diagnostic:125',captureRankKey('125')])
    assert.equal(await getMeta(key),null,key);
  assert.equal(await getAccountSnapshot(125),null);
  await assert.rejects(replaceAccountSnapshot(s,{captureStartedAt:s.capturedAt}),/已清空/);
  await assert.rejects(replaceAccountSnapshot(s,{captureStartedAt:await getMeta(INVENTORY_CLEAR_KEY)}),e=>e.captureRetry);
  assert.equal(await savePickerScan(report,s.capturedAt),null);
  assert.deepEqual(await getMeta('value-finder-presets'),{keep:true});
});

test('currently open ranking and reopened warehouse do not retain owners or selection after clearing',async()=>{
  const c=credential(125),s=contents(c,Date.now()+10);
  await replaceAccountSnapshot(s,{captureRank:row(s)});await publishCaptureRanking('fixture');
  const app=new URL('../extension/inventory/',import.meta.url);
  const dom=new JSDOM(await readFile(new URL('dashboard.html',app),'utf8'),{url:'https://pokefleet.test/',pretendToBeVisual:true});
  const previousFetch=globalThis.fetch;
  try{
    for(const k of ['document','window','localStorage','MutationObserver','Option','Event'])globalThis[k]=dom.window[k];
    globalThis.chrome={runtime:{sendMessage(m,done){done({ok:true,data:m.cmd==='getState'?{loggedIn:true,credentials:[c]}:null});}}};
    globalThis.fetch=async path=>Response.json(JSON.parse(await readFile(new URL(path,app),'utf8')));
    localStorage.setItem('value-finder-checked-cids-v1','["125"]');
    document.getElementById('view-scores').hidden=false;
    await import('../extension/inventory/value-finder.js');
    for(let i=0;i<500 && document.getElementById('vf-run').disabled;i++)await new Promise(r=>setTimeout(r,5));
    const summary=()=>document.querySelector('.vf-match-tabs').textContent;
    assert.match(summary(),/全部匹配账号（1）仅看已选账号（1）/);
    const at=await clearInventoryIndex();localStorage.removeItem('value-finder-checked-cids-v1');
    localStorage.setItem(INVENTORY_CLEAR_KEY,String(at));window.dispatchEvent(new Event(INVENTORY_CLEAR_KEY));
    assert.match(summary(),/全部匹配账号（0）仅看已选账号（0）/);
    document.querySelector('[data-view="scores"]').click();await new Promise(r=>setTimeout(r,20));
    assert.match(summary(),/全部匹配账号（0）仅看已选账号（0）/);
  } finally {dom.window.close();globalThis.fetch=previousFetch;}
});

test('collector and auditor honor wire readiness before the real API unwraps data',async()=>{
  const api = new LpmApi(), c = credential(91), previousFetch = globalThis.fetch;
  const player = {name:'QA', level:45, pokemon_count:'0'};
  const responses = {
    player:{success:true,data:player}, pokemon:{success:true,data:[]},
    inventory:{success:true,data:{items:[]}}, state:{success:true,data:{}},
  };
  let blocked = '';
  const requests = [];
  globalThis.fetch = async input => {
    const method = new URL(input).pathname.split('/').pop();
    requests.push(method);
    const response = responses[method];
    return Response.json(method === blocked ? {...response,ready:false} : response);
  };
  try {
    await replaceAccountSnapshot(contents(c,1));
    capture.initInventoryCapture({api,captureForms:async()=>({}),saveDiagnostic:async()=>{},backup:async()=>{}});
    const read = () => capture.captureFullAccount(c,'envelope',new AbortController().signal);
    for (const method of ['player','pokemon']) {
      blocked = method;
      await assert.rejects(read(), error=>error.captureRetry===true);
      const saved = await getAccountSnapshot(c.id);
      assert.equal(saved.pokemon.length,1);
      assert.equal(saved.account.rareCandy,35);
      assert.match(saved.account.itemWarning,/空/);
    }
    blocked = 'inventory';
    await read();
    const partial = await getAccountSnapshot(c.id);
    assert.equal(partial.pokemon.length,0);
    assert.equal(partial.account.rareCandy,35);
    assert.equal(partial.account.itemsUpdatedAt,1);
    assert.match(partial.account.itemWarning,/完整同步/);
    blocked = '';
    responses.inventory.data.item_count = 0;
    requests.length = 0;
    await read();
    assert.deepEqual(requests,['player','pokemon','inventory','state']);
    assert.equal((await getAccountSnapshot(c.id)).pokemon.length,0);
    assert.equal((await getAccountSnapshot(c.id)).account.rareCandy,0);
    assert.equal((await getAccountSnapshot(c.id)).account.itemWarning,undefined);
    assert.deepEqual(await api.getPlayer(c.id),player);

    const run = createCollectionAuditor({
      api, storage:{get:async()=>({[AUDIT_SETTINGS_KEY]:{enabled:true}})},
    });
    const fleet = {id:'wire-audit',batchNo:1,cfg:{}};
    responses.inventory.data.items = [{item_id:1301,count:35}];
    await run(fleet,c.id,'before');
    responses.inventory.data.items = [];
    blocked = 'inventory';
    await run(fleet,c.id,'after');
    const audit = await getMeta('audit:wire-audit:1:91');
    assert.equal(audit.after.itemsVerified,false);
    assert.equal(audit.items,undefined);
    assert.equal(audit.status,'incomplete');
  } finally {globalThis.fetch=previousFetch;}
});
