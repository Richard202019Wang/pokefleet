import {readFile} from 'node:fs/promises';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL || '../desktop/node_modules/fake-indexeddb/auto/index.mjs');
import {normalizePokemon, normalizeInventorySnapshot} from '../extension/lib/inventory_normalize.js';
import {compilePicker, indexPokemon} from '../extension/inventory/cultivation-picker.js';
import {enrichBackgroundTraits, needsBackgroundIndex} from '../extension/lib/picker_background.js';
import {getMeta, openInventoryDb, savePickerScan, getPickerBackgroundBoxes, mergePickerBackgroundIds, publishCaptureRanking, replaceAccountSnapshot, setMeta} from '../extension/lib/inventory_db.js';
import {captureRankKey} from '../extension/lib/inventory_run.js';

const rule={name:'全部',pool:'any',min:1};
const evaluate=rules=>compilePicker(rules,new Map());
const mon=(dex,props={})=>({speciesId:dex,maxTraitsKnown:true,...props});
const keyed=(result,ruleIndex,dex)=>Object.fromEntries(result.categoryBackgrounds[ruleIndex].get(dex)??[]);

test('preserves exact game IDs and quantity; evidence without an ID and no background remain distinct',()=>{
  const dex=381, raw=(fields,i)=>normalizePokemon({pokedex_id:dex,id:String(i),...fields},'CID',i);
  const box=[
    {location_card_id:'005'}, {location_card_data:{id:'005'}}, {pokemon_display:{locationCardId:'90071992547409931237'}},
    {location_card_name:'活动背景'}, {location_card_asset:'banner-99.png'}, {}, {location_card_id:0},
  ].map(raw);
  const traits=indexPokemon(box,{}), old=traits.map(t=>t.slice(0,6));
  assert.equal(traits.length,2);
  assert.equal(needsBackgroundIndex(traits),false);
  assert.equal(needsBackgroundIndex(old),true);
  const score=evaluate([rule]), fresh=score(traits,true), legacy=score(old,true);
  assert.deepEqual(keyed(fresh,0,dex),{'id:005':2,'id:90071992547409931237':1,unknown:2,none:2});
  assert.deepEqual(keyed(legacy,0,dex),{legacy:5,none:2});
  assert.strictEqual(fresh.categoryBackgrounds,fresh.categoryBackgrounds);
  for(const key of ['satisfied','categorySpecies','categoryEvidence','collectionScore','rankQuantity','rankSpecies','breakdown','groups','quantity']){
    assert.deepEqual(fresh[key],legacy[key],key);
  }
});

test('background buckets use only each category’s matching specimens after thresholds and multi-species rules',()=>{
  const box=[mon(150,{shiny:true,locationCardId:'5'}),mon(150,{dynamax:true,locationCardId:'9'}),
    mon(150,{shiny:true,dynamax:true,locationCardId:'9'}),mon(384,{shiny:true,locationCardId:'2'})];
  const rules=[{...rule,shiny:true},{...rule,form:'dmax'},
    {...rule,shiny:true,speciesFilter:{mode:'omit',ids:[150]}},
    {...rule,form:'dmax',min:3}];
  const indexed=indexPokemon(box,{}), result=evaluate(rules)(indexed,true);
  assert.deepEqual(keyed(result,0,150),{'id:5':1,'id:9':1});
  assert.deepEqual(keyed(result,1,150),{'id:9':2});
  assert.deepEqual(keyed(result,2,384),{'id:2':1});
  assert.deepEqual(keyed(result,2,150),{});
  assert.equal(result.categoryBackgrounds[3].size,0);
  assert.equal(result.quantity,4);
  assert.deepEqual(result.breakdown,evaluate(rules)(indexed.map(t=>t.slice(0,6)),true).breakdown);
});

test('local backfill checks identity and timestamp and preserves scores, order, report markers, and newer rows',async()=>{
  const dex=381;
  const snap=(id,stamp)=>normalizeInventorySnapshot({credential:{id},player:{},capturedAt:stamp,
    pokemon:{data:[{id:'a',pokedex_id:dex,shiny:true,location_card_id:5},{id:'b',pokedex_id:384,location_card_id:9}]},inventory:{data:[]}});
  const snapshot=snap('A',100);
  await replaceAccountSnapshot(snapshot);
  await replaceAccountSnapshot(snap('B',201));
  const indexed=indexPokemon(snapshot.pokemon,{}),old=indexed.map(t=>t.slice(0,6)).reverse();
  const row=(id,stamp)=>({id,stamp,complete:true,candy:7,traits:old});
  const report={at:400,failed:2,inventoryRunId:'existing',rows:[row('A',100),row('B',200),row('C',300)]};
  const key='cultivation-picker-index-v1';
  await setMeta(key,report);
  const boxes=await getPickerBackgroundBoxes(report.rows);
  assert.deepEqual(boxes.map(box=>box.id),['A']);
  const updates=boxes.map(({id,stamp,pokemon})=>({id,stamp,traits:indexPokemon(pokemon,{})}));
  assert.equal(enrichBackgroundTraits(old,[[...indexed[0].slice(0,5),7,indexed[0][6]],indexed[1]]),null);
  assert.equal((await mergePickerBackgroundIds([{id:'C',stamp:300,traits:[indexed[0]]}])).updated,0);
  const result=await mergePickerBackgroundIds([...updates,{...updates[0],id:'B',stamp:201}]);
  assert.equal(result.updated,1);
  assert.deepEqual(result.report,{...report,rows:[{...report.rows[0],traits:[...indexed].reverse()},...report.rows.slice(1)]});
  assert.deepEqual(await getMeta(key),result.report);
  assert.equal((await mergePickerBackgroundIds(updates)).updated,0);
  // Re-publishing a pre-upgrade run receipt cannot regress an enriched row.
  await setMeta(captureRankKey('A'),{...row('A',100),runId:'recovery'});
  await publishCaptureRanking('recovery');
  const published=await getMeta(key);
  assert.equal(published.rows[0].runId,'recovery');
  assert.deepEqual(published.rows[0].traits,result.report.rows[0].traits);
  const parallelScan = await savePickerScan(report,Date.now());
  assert.deepEqual(parallelScan.rows[0].traits,result.report.rows[0].traits);
  await setMeta(key,{...report,rows:[row('A',900)]});
  assert.equal((await mergePickerBackgroundIds(updates)).updated,0);
  assert.equal((await getMeta(key)).rows[0].stamp,900);
});

test('2,800 unchanged legacy accounts: ordinary scan opens zero boxes; selected local backfill reads one CID without LPM',async()=>{
  const credentials=Array.from({length:2800},(_,i)=>({id:i+1,label:'玩家'+(i+1),auth_username:'p'+i}));
  const stamp=8080, key='cultivation-picker-index-v1';
  const db=await openInventoryDb(), tx=db.transaction(['accounts','pokemon'],'readwrite');
  const actual=normalizePokemon({pokedex_id:381,id:'p1',shiny:true,location_card_id:'005'},'1',0);
  tx.objectStore('pokemon').put(actual);
  const traits=indexPokemon([actual],{}).map(t=>t.slice(0,6));
  for(const c of credentials)tx.objectStore('accounts').put({...c,credentialId:String(c.id),capturedAt:stamp,pokemonComplete:true});
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
  await setMeta(key,{at:1,rows:credentials.map(c=>({id:String(c.id),stamp,complete:true,traits}))});
  const html=await readFile(new URL('../extension/inventory/dashboard.html',import.meta.url),'utf8');
  const dom=new JSDOM(html,{url:'https://pokefleet.test/',pretendToBeVisual:true});
  const chromeCalls=[], boxReads=[];
  const original=IDBIndex.prototype.getAll;
  IDBIndex.prototype.getAll=function(range,...args){
    if(this.objectStore.name==='pokemon')boxReads.push(range?.lower);
    return original.call(this,range,...args);
  };
  const previousFetch=globalThis.fetch;
  const fetchCatalog=async url=>Response.json(String(url).endsWith('identity.json')?{forms:{}}:
    {species:[{id:381,zh:'拉帝欧斯'},{id:808,zh:'美录坦'}]});
  const until=async condition=>{
    const start=Date.now();
    while(!condition()){if(Date.now()-start>10000)throw Error(document.getElementById('vf-status')?.textContent);await new Promise(resolve=>setTimeout(resolve,5));}
  };
  try{
    for(const k of ['document','window','localStorage','MutationObserver','Option','Event'])globalThis[k]=dom.window[k];
    globalThis.chrome={runtime:{sendMessage(message,reply){chromeCalls.push(message.cmd);reply({ok:true,data:message.cmd==='getState'?{loggedIn:true,credentials}:null});}}};
    globalThis.fetch=fetchCatalog;
    localStorage.setItem('value-finder-checked-cids-v1','["1"]');
    const q=selector=>document.querySelector(selector);
    q('#view-scores').hidden=false;
    await import('../extension/inventory/value-finder.js');
    await until(()=>!q('#vf-run').disabled);
    assert.equal(q('#vf-match-backgrounds').checked,false);
    assert.match(q('#vf-total').textContent,/2800/);
    q('#vf-run').click();
    await until(()=>!q('#vf-run').disabled);
    const scanned=await getMeta(key);
    assert.ok(scanned.at>1);assert.equal(scanned.rows.length,2800);
    assert.ok(scanned.rows.every(row=>needsBackgroundIndex(row.traits)));
    assert.deepEqual(boxReads,[]);
    const summary=q('.vf-match');summary.open=true;
    const selected=[...summary.querySelectorAll('button')].find(b=>b.textContent.includes('仅看已选账号'));
    selected.click();q('#vf-match-backgrounds').click();
    const fill=[...summary.querySelectorAll('button')].find(b=>b.textContent.includes('从本地快照补齐'));
    assert.ok(fill);assert.deepEqual(boxReads,[]);
    const before=chromeCalls.slice();fill.click();
    await until(()=>summary.querySelector('[data-background="id:005"]'));
    assert.deepEqual(boxReads,['1']);
    assert.deepEqual(chromeCalls,before);
    assert.equal(JSON.parse(localStorage.getItem('value-finder-checked-cids-v1')).length,1);
    assert.equal((await getMeta(key)).rows.filter(row=>needsBackgroundIndex(row.traits)).length,2799);
  }finally{
    IDBIndex.prototype.getAll=original;globalThis.fetch=previousFetch;dom.window.close();
  }
});
