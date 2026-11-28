import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {getMeta,setMeta} from '../extension/lib/inventory_db.js';
import {resolveBackgroundMappings,remapBackgroundTargets} from '../extension/lib/background_mapping.js';
import {currentTargetStatus,historicalTargetWithStock,targetUnknownReason} from '../extension/lib/collection_catalog.js';

const catalog = name => JSON.parse(readFileSync(new URL('../extension/inventory/catalogs/'+name+'.json',import.meta.url)));
const key = 'collection-background-mapping-v1';
const bytes = Buffer.from('unchanged image');
const hash = createHash('sha256').update(bytes).digest('hex');
const image = {sha256:hash};
let counter = 0;
const openStore = () => import('../extension/inventory/background-mapping-store.js?test='+(++counter));

test('stale fallback, duplicate art and incompatible reviewed or observed IDs stay pending for both stock and history',()=>{
 const bundle=catalog('background-mapping'), legacy=catalog('background-map');
 const vegas='Location_Card_Las_Vegas.png', source=bundle.catalog[vegas];
 for (const game of [{1:bundle.game[2],245:source,246:source},{1:bundle.game[2],245:source},{1:source,245:source}]) {
  const r=resolveBackgroundMappings([vegas],{...bundle,game},legacy);
  assert.equal(r.pending[vegas].status,'conflict');
  const [target]=remapBackgroundTargets([{category:'background',speciesId:382,backgroundKey:vegas}],r);
  assert.equal(target.mappingPreviousId,1);
  assert.equal(currentTargetStatus(target,[{speciesId:382,locationCardId:1}],true),null);
  assert.equal(historicalTargetWithStock(target,{backgrounds:['1']},[{speciesId:382,locationCardId:1}]),null);
  assert.match(targetUnknownReason(target),/#1/);
 }
 const sydney='citysafarisydney.png', old=bundle.catalog[sydney];
 const observations={[sydney]:{id:162,basis:'inventory evidence',catalogHash:old.sha256}};
 const state={...bundle,observations,game:{162:{sha256:'unavailable'}}};
 assert.equal(resolveBackgroundMappings([sydney],state,legacy).evidence[sydney].method,'inventory-observation');
 const contradicted={...state,game:{...state.game,245:old}};
 assert.equal(resolveBackgroundMappings([sydney],contradicted,legacy).pending[sydney].status,'conflict');
 const oldKey='gofest2025zacian.png';
 const originalHashes={catalog:{[oldKey]:bundle.catalog[oldKey].sha256},game:{87:bundle.game[87].sha256}};
 assert.equal(resolveBackgroundMappings([oldKey],{...bundle,originalHashes},legacy).evidence[oldKey].method,'bundled-mapping');
 assert.equal(resolveBackgroundMappings([oldKey],{...bundle,originalHashes,game:{87:{sha256:'replaced'}}},legacy).pending[oldKey].status,'conflict');
});

async function mockStore(t,ids,keys,onImage) {
 await setMeta(key,null); await setMeta(key+'-progress',null);
 const game=Object.fromEntries(ids.map(id=>[id,image])), catalogRows=Object.fromEntries(keys.map(k=>[k,image]));
 const bundle={schema:1,updatedAt:'2026-01-01T00:00:00Z',game,catalog:catalogRows,verified:{}};
 t.mock.method(globalThis,'fetch',async input=>{
  const url=String(input);
  if(url.endsWith('catalogs/background-mapping.json'))return Response.json(bundle);
  if(url.endsWith('catalogs/background-mapping-notes.json'))return Response.json({verifiedAdditions:[]});
  if(url.endsWith('/index.json'))return Response.json(ids.map(i=>i+'.png'));
  const parts=url.split('/'), tag=(url.includes('/BgImage/')?'catalog/':'game/')+parts.at(-1).replace(url.includes('/BgImage/')?/$/:/\.png$/,'');
  return onImage(tag);
 });
 return (await openStore());
}

test('deadline and temporary failures resume on reopen across both sources; successful files are not reread',async t=>{
 const ids=Array.from({length:8},(_,i)=>String(i+1)), keys=['a.png','b.png'];
 let clock=Date.now(),slow=true,attempt=1;
 t.mock.method(Date,'now',()=>clock);
 const reads=[];
 let store=await mockStore(t,ids,keys,tag=>{
  reads.push(tag);if(slow)clock+=61000;
  return tag==='game/1'&&attempt<3?new Response(null,{status:503}):new Response(bytes);
 });
 const targets=keys.map(backgroundKey=>({backgroundKey}));
 const first=await store.refreshBackgroundMapping(targets,{force:true});
 assert.ok(first.remaining.length>1);assert.equal(first.remaining.at(-1),'game/1');
 assert.deepEqual(reads.slice(0,4),['game/1','catalog/a.png','game/2','catalog/b.png']);
 const checked=reads.filter(k=>k!=='game/1');reads.length=0;
 store=await openStore();slow=false;attempt++;
 const second=await store.refreshBackgroundMapping(targets,{force:true});
 assert.ok(checked.every(k=>!reads.includes(k)));assert.deepEqual(second.remaining,['game/1']);
 reads.length=0;attempt++;store=await openStore();
 const third=await store.refreshBackgroundMapping(targets);
 assert.deepEqual(reads,['game/1']);assert.deepEqual(third.remaining,[]);
 const n=reads.length;await store.refreshBackgroundMapping(targets);assert.equal(reads.length,n);
 assert.equal(await getMeta(key+'-progress'),null);
});

test('restart resumes a mid-flight checkpoint and does not hash previously completed images again',async t=>{
 // Simulate the first page process closing while four requests are in flight.
 t.mock.method(navigator.locks,'request',async(name,run)=>run());
 const ids=Array.from({length:50},(_,i)=>String(i+1));let oldPage=true;
 let pagesRead=[];
 const store=await mockStore(t,ids,[],tag=>{
  pagesRead.push(tag);
  if(oldPage && Number(tag.split('/')[1])>36)return new Promise(()=>{});
  return new Response(bytes);
 });
 void store.refreshBackgroundMapping([],{force:true});
 let journal;
 for(let i=0;i<100;i++){
  await new Promise(resolve=>setTimeout(resolve,5));
  journal=await getMeta(key+'-progress');
  if(journal && journal.remaining.length<25)break;
 }
 assert.ok(journal && journal.remaining.length<25);
 assert.equal(journal.remaining.includes('game/1'),false);
 oldPage=false;pagesRead=[];const reopened=await openStore();
 const result=await reopened.refreshBackgroundMapping([],{force:true});
 assert.deepEqual(pagesRead,journal.remaining);
 assert.deepEqual(result.remaining,[]);
});

test('loading the collection with a saved 0.3.154 catalog rechecks ownership and shows inventory observation evidence',async t=>{
 const bundled=catalog('background-mapping');
 const vegas='Location_Card_Las_Vegas.png', sydney='citysafarisydney.png';
 await setMeta(key,{...bundled,bundleAt:bundled.updatedAt,game:{...bundled.game,1:bundled.game[2],990:bundled.catalog[vegas],991:bundled.catalog[vegas]}});
 await setMeta(key+'-progress',null);
 await setMeta('collection-variants-v4',{schema:4,checkedAt:0,backgroundsUpdatedAt:Date.now(),leek:[],backgrounds:[
  {id:'old:vegas',speciesId:382,category:'background',backgroundKey:vegas,mapping:'exact',backgroundId:1},
  {id:'old:sydney',speciesId:133,category:'background',backgroundKey:sydney,mapping:'exact',backgroundId:162},
 ]});
 t.mock.method(globalThis,'fetch',async url=>{
  const name=String(url).match(/^catalogs\/([\w-]+)\.json$/)?.[1];assert.ok(name,'must reopen offline from the bundled tables');
  return Response.json(catalog(name));
 });
 const {loadVariantCatalog}=await import('../extension/inventory/collection-catalog-store.js');
 const values=await loadVariantCatalog(), [v,s]=values.backgrounds;
 assert.equal(v.mappingStatus,'conflict');assert.equal(v.backgroundId,null);
 assert.equal(s.mappingEvidence.method,'inventory-observation');assert.match(s.mappingEvidence.basis,/162/);
 assert.equal(currentTargetStatus(s,[{speciesId:133,locationCardId:'162'}],true),true);
 const saved=await getMeta('collection-variants-v4');assert.equal(saved.backgrounds[0].backgroundId,null);
 assert.equal(values.mappingSummary.matched,1);assert.equal(values.mappingSummary.pending,1);
});
