import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as next} from 'node:timers/promises';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {compilePicker,indexPokemon} from '../extension/inventory/cultivation-picker.js';
import {installMatchSummary,summarizeMatches} from '../extension/inventory/match-summary.js';

const any={name:'闪光',shiny:true,form:'',min:1,pool:'any'};
const card=(speciesId,id,count=1)=>Array.from({length:count},()=>({speciesId,shiny:true,
  ...(id===null?{locationCardName:'未提供编号'}:id===0?{}:{locationCardId:id})}));
const evaluate=compilePicker([any],new Map());
function fixture(){
  const dom=new JSDOM('<div id="anchor"></div>',{url:'http://localhost'}),{window}=dom;
  globalThis.document=window.document;globalThis.Option=window.Option;globalThis.localStorage=window.localStorage;
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  window.HTMLDialogElement.prototype.close=function(){this.open=false;this.onclose?.();};
  const catalog=new Map([[384,'烈空坐'],[150,'超梦']]);
  const make=(id,...pokemon)=>evaluate(indexPokemon(pokemon.flat(),{}),true,{id,complete:true});
  const rows=[make('a',card(384,224,2),card(384,17),card(384,0)),make('b',card(384,224),card(384,null),card(150,17)),
    make('c',card(384,17,2)),evaluate([[384,'normal',1,1,0,1]],true,{id:'d',complete:true})];
  const selected=new Set(['b']),dir=new Map(rows.map(r=>[r.id,r])),calls=[],filled=[],choice={rule:any};
  const args={before:document.querySelector('#anchor'),speciesName:dex=>catalog.get(dex),
    identity:id=>({ordinal:id.charCodeAt(0)-96,label:'账号 '+id,username:id}),
    select:ids=>{for(const id of ids)selected.add(id);summary.selection(selected);},
    cardPreview:async id=>{calls.push(id);return {name:'预览图',urls:['https://example.test/'+id+'.png']};},
    fillBackgroundIds:async ids=>{filled.push(ids);render();return {updated:0,unavailable:ids.length};}};
  const summary=installMatchSummary(args),host=document.querySelector('.vf-match');host.open=true;
  const render=()=>summary.update(['闪光'],rows,dir,(a,b)=>a.id.localeCompare(b.id),[choice]);
  render();summary.selection(selected);
  const button=(prefix,from=host)=>[...from.querySelectorAll('button')].find(b=>b.textContent.startsWith(prefix));
  const variant=(dex,key)=>host.querySelector('[data-dex="'+dex+'"][data-background="'+key+'"]');
  return {dom,host,selected,rows,dir,render,summary,args,calls,filled,button,variant,toggle:host.querySelector('#vf-match-backgrounds'),
    cleanup(){dom.window.close();delete globalThis.localStorage;}};
}

test('pooled default does not touch background evidence or load artwork; checked mode splits by exact ID and persists',async()=>{
  const u=fixture();
  try {
    const pooled={...u.rows[0],get categoryBackgrounds(){throw Error('background evidence was read');}};
    assert.equal(summarizeMatches([pooled],['闪光']).unique,4);
    assert.equal(u.toggle.checked,false);assert.equal(u.host.querySelector('.vf-background-row'),null);
    assert.match(u.host.textContent,/烈空坐 · 4 个号 · 9 只/);assert.deepEqual(u.calls,[]);
    const totals=u.host.querySelector('.vf-match>p').textContent;
    u.toggle.click();assert.equal(u.host.querySelector('.vf-match>p').textContent,totals);
    u.button('查看全部 6 组').click();
    assert.match(u.variant(384,'id:224').textContent,/背景 #224.*2 个号 · 3 只/);
    assert.match(u.variant(384,'id:17').textContent,/2 个号 · 3 只/);
    assert.match(u.variant(384,'unknown').textContent,/有背景 · 编号未知/);assert.match(u.variant(384,'none').textContent,/无背景/);
    assert.match(u.variant(384,'legacy').textContent,/旧索引 · 编号待读取/);
    assert.equal(u.variant(384,'unknown').querySelector('.vf-background-preview'),null);
    const search=u.host.querySelector('.vf-background-bar input');search.value='裂空座';search.oninput();
    assert.equal(u.host.querySelectorAll('.vf-background-row').length,5);assert.equal(u.variant(150,'id:17'),null);
    search.value='';search.oninput();u.button('从本地快照补齐编号').click();await next();assert.deepEqual(u.filled,[['d']]);assert.match(u.host.textContent,/已从本地补齐 0 个号 · 1 个号需刷新仓库快照/);
    u.render();assert(u.toggle.checked);assert.equal(u.host.querySelectorAll('.vf-background-row').length,6);
    assert.equal(globalThis.localStorage.getItem('vf-match-background-ids-v1'),'1');
    u.toggle.click();assert.match(u.host.textContent,/烈空坐 · 4 个号 · 9 只/);assert.equal(u.host.querySelector('.vf-background-row'),null);
    assert.deepEqual(u.calls,[]);
  } finally {u.cleanup();}
});

test('exact-ID account owners, additive selection and multi-variant union stay in scope; large preview resolves only observed ID',async()=>{
  const u=fixture();
  try {
    u.toggle.click();u.button('查看全部 6 组').click();
    u.variant(384,'id:224').querySelector('.vf-background-inspect').click();
    const owner=u.host.querySelector('.vf-match-owners');assert.match(owner.textContent,/烈空坐 · 背景 #224 · 2 个账号/);
    assert.match(owner.textContent,/CID a.*命中 2 只/);assert.match(owner.textContent,/CID b.*命中 1 只/);assert.doesNotMatch(owner.textContent,/CID c|CID d/);
    u.variant(384,'id:224').querySelector('.vf-background-preview').click();await next();
    assert.deepEqual(u.calls,['224']);const dialog=document.querySelector('dialog');assert(dialog.open);
    assert.match(dialog.querySelector('img').src,/\/224\.png$/);dialog.querySelector('button').click();assert.equal(document.querySelector('dialog'),null);
    u.variant(384,'id:224').querySelector('input').click();u.variant(384,'id:17').querySelector('input').click();
    u.button('选中勾选分组的账号（新增 2 个）').click();assert.deepEqual([...u.selected],['b','a','c']);
    u.button('仅看已选账号').click();assert.equal(u.variant(384,'legacy'),null);
    assert.equal(u.variant(384,'id:224').querySelector('.vf-background-row-actions button:last-child').disabled,true);
    u.toggle.click();assert.deepEqual([...u.selected],['b','a','c']);
  } finally {u.cleanup();}
});
