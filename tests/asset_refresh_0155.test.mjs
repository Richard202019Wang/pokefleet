import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { JSDOM } from '../desktop/node_modules/jsdom/lib/api.js';
import gateway from '../desktop/src/network.cjs';
import { artworkCandidates, artworkStatus, loadLocationCardAssets } from '../extension/inventory/assets.js';
import { createBackgroundArtwork } from '../extension/inventory/match-backgrounds.js';

const lpm = 'https://play.livepokemap.com/assets/UICONS_OS_128';
const mirror = 'https://icons.pogomap.fr/wwm-uicons';

test('warehouse force after cached lookup runs once, sends only the two allowed LPM GETs and uses their published background IDs', async t => {
  const prior={};
  for(const prefix of ['wwm','lpm']) for(const type of ['pokemon','background']){
    prior[prefix+'/'+type]={names:['1.png'],at:Date.now()};
  }
  let unblock;
  const hold=new Promise(r=>{unblock=r;});
  const saved={pokefleet_art_catalogs_v4:prior};
  t.after(()=>{delete globalThis.chrome;});
  globalThis.chrome={storage:{local:{async get(){await hold;return structuredClone(saved);},
    async set(patch){Object.assign(saved,patch);}}}};
  const calls=[];
  const net=new gateway.NetworkGateway(async (url,options)=>{
    calls.push([url,options]);const isBackground=url.endsWith('/background/index.json');
    return Response.json(isBackground && url.startsWith(lpm) ? ['8123.png'] : ['25.png']);
  });
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const r=await net.request(9,'ui',{id:crypto.randomUUID(),url,method:'GET',cache:opts.cache});
    return new Response(r.body,{status:r.status});
  });
  const warm=loadLocationCardAssets(), manual=loadLocationCardAssets({force:true});
  assert.equal(loadLocationCardAssets({force:true}),manual);
  unblock();assert.equal((await warm)[0].id,'1');
  const assets=await manual;
  assert.deepEqual(calls.map(([u])=>u).sort(),[lpm,mirror].flatMap(url=>['background','pokemon'].map(kind=>url+'/'+kind+'/index.json')).sort());
  assert.ok(calls.every(([,o])=>o.cache==='no-store'));
  assert.deepEqual(artworkStatus().errors,[]);
  for(const [u,method] of [[lpm+'/background/index.json','POST'],[lpm+'/background/index.json?x=y','GET'],[lpm+'/background/misc.json','GET'],['https://play.livepokemap.com/api/game/items','GET']]){
    assert.throws(()=>gateway.allowedRequest(u,method,'ui'));
  }
  const preview=await import('../extension/inventory/location-card-preview.js?gateway');
  preview.updateCardPreviewCatalog(assets,true);
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(url,/^file:/);return Response.json(url.endsWith('names.json')?{}:[]);
  });
  assert.deepEqual((await preview.resolveCardPreview('8123')).urls,[lpm+'/background/8123.png']);
});

test('visible thumbnail recovers after refresh; offscreen thumbnails wait; stale requests cannot replace the new exact picture',async t=>{
  const {window}=new JSDOM('<main></main>'), host=window.document.querySelector('main');
  let observer;
  class MockObserver {
    constructor(fn){this.fn=fn;this.nodes=new Set();observer=this;}
    observe(b){this.nodes.add(b);}
    unobserve(b){this.nodes.delete(b);}
    disconnect(){this.nodes.clear();}
    reveal(b){assert.ok(this.nodes.has(b));this.fn([{target:b,isIntersecting:true}]);}
  }
  globalThis.document=window.document;globalThis.IntersectionObserver=MockObserver;
  t.after(()=>{delete globalThis.document;delete globalThis.IntersectionObserver;window.close();});
  let finish, outcome={urls:[],unavailable:true};const requested=[];
  const art=createBackgroundArtwork(async id=>{requested.push(id);return outcome;});
  const thumbnail=art.thumbnail('44','皮卡丘'),other=art.thumbnail('45','超梦');host.append(thumbnail,other);
  observer.reveal(thumbnail);await turn();assert.match(thumbnail.textContent,/目录未连接/);
  outcome=new Promise(r=>{finish=r;});
  art.refresh(host);observer.reveal(thumbnail);await turn();
  const exact=lpm+'/background/44.png';outcome={urls:[exact]};
  art.refresh(host);observer.reveal(thumbnail);await turn();
  finish({urls:[]});await turn();
  assert.equal(thumbnail.querySelector('img').src,exact);
  assert.deepEqual(requested,['44','44','44']);
  thumbnail.querySelector('img').dispatchEvent(new window.Event('error'));assert.equal(thumbnail.textContent,'加载失败');
  outcome={urls:[]};observer.reveal(other);await turn();assert.equal(other.textContent,'暂未收录');
});

test('a manual refresh shares an overlapping cold-start check instead of repeating four slow network reads',async t=>{
  const source=await import('../extension/inventory/assets.js?cold');
  const releases=[];
  globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{}}}};
  t.after(()=>{delete globalThis.chrome;});
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{releases.push(()=>resolve(Response.json(['1.png'])));}));
  const initial=source.loadLocationCardAssets();await turn();assert.equal(releases.length,4);
  const manual=source.loadLocationCardAssets({force:true});releases.forEach(done=>done());
  assert.deepEqual(await manual,await initial);assert.equal(releases.length,4);
});

test('a stale unknown-ID index request cannot postpone or overwrite its successor after manual refresh', async t=>{
  let resolveOld, attempts=0, now=Date.now();
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.startsWith('file:')) return Response.json(url.endsWith('names.json')?{}:[]);
    attempts++;
    if(attempts===1)return new Promise(resolve=>{resolveOld=resolve;});
    if(attempts===2)throw Error('temporarily offline');
    return Response.json(['34567.png']);
  });
  const api=await import('../extension/inventory/location-card-preview.js?race');
  const before=api.resolveCardPreview(34567);await turn();
  api.updateCardPreviewCatalog([],true);
  assert.equal((await api.resolveCardPreview(34567)).unavailable,true);
  resolveOld(Response.json(['1.png']));await before;
  now+=61000;
  assert.match((await api.resolveCardPreview(34567)).urls[0],/\/34567\.png$/);
});

test('exact and fallback artwork identify missing gender, shadow and purification',()=>{
  const base={source:{base:mirror},keys:new Set(['25_g2_a1','25_a1','25_g2','25'])};
  const pick=(row,key)=>artworkCandidates({speciesId:25,...row},[base]).find(v=>v.url===mirror+'/pokemon/'+key+'.png').missing;
  assert.deepEqual(pick({gender:2,shadow:true},'25_g2_a1'),[]);
  assert.deepEqual(pick({gender:2,shadow:true},'25_a1'),['性别']);
  assert.deepEqual(pick({gender:2,shadow:true},'25_g2'),['暗影']);
  assert.deepEqual(pick({gender:2,purified:true},'25'),['性别','净化']);
  const basic=artworkCandidates({speciesId:25,shiny:true,gender:2,alignment:2},[])[0];
  assert.deepEqual(basic.missing,['性别','净化']);
  assert.match(basic.url,/shiny\/25\.png$/);
});
