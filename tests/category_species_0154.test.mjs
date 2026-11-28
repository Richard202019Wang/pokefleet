import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from '../desktop/node_modules/jsdom/lib/api.js';
import { compilePicker } from '../extension/inventory/cultivation-picker.js';
import { categorySelection, readSpeciesRule } from '../extension/inventory/category-species.js';
import { installMatchSummary } from '../extension/inventory/match-summary.js';

const any = { name: '闪光', min:1, form:'', shiny:true, pool:'any' };
const birds = { ...any, name:'闪伽勒尔三鸟', pool:'birds' };
const evaluate = compilePicker([any,birds], new Map());
const trait = (dex,count=1,galar=0) => [dex,'normal',1,0,galar,count];
function row(id, traits, complete=true) {
  return { id, complete, ...evaluate(traits,complete) };
}
const opts = (mode,ids) => ({ mode,ids:new Set(ids) });

test('species multi-selection unions owners and counts only selected species, on current category and rows', () => {
  const rows=[row('a',[trait(384,2),trait(150,3)]),row('b',[trait(150)]),row('c',[trait(144)])];
  const got=categorySelection(rows,0,opts('include',[150,384]));
  assert.deepEqual(got.owners,[{id:'a',count:5},{id:'b',count:1}]);assert.equal(got.quantity,6);
  assert.deepEqual(categorySelection(rows.slice(1),0,opts('include',[150,384])).owners,[{id:'b',count:1}]);
  assert.deepEqual(categorySelection(rows,1,opts('include',[150,384])).owners,[]);
});

test('omit keeps mixed owners; strict filters only the matching form, and isolates unknown negatives', () => {
  const rows=[
    row('only',[trait(144,1,1)]),
    row('mixed',[trait(144,1,1),trait(145,1,1)]),
    row('ordinary',[trait(144),trait(146,2,1)]),
    row('partial',[trait(146,1,1)],false),
    row('known-exclusion',[trait(144,1,1)],false),
    {id:'missing',complete:false}
  ];
  const omit=categorySelection(rows,1,opts('omit',[144]));
  assert.deepEqual(omit.owners.map(r=>r.id),['mixed','ordinary','partial']);
  const strict=categorySelection(rows,1,opts('strict',[144]));
  assert.deepEqual(strict.owners,[{id:'ordinary',count:2}]);
  assert.deepEqual(strict.unknown.map(r=>r.id),['partial','missing']);
  assert.deepEqual(rows[1].categorySpecies[1],new Map([[144,1],[145,1]]));
});

test('saved filters recompute per-category minimums and weights without blocking other categories', () => {
  const high={...birds,min:2,speciesFilter:{mode:'omit',ids:[144]}};
  const score = compilePicker([any,high],new Map(),[true,true],[3,9]);
  const low = score([trait(144,1,1),trait(145,1,1)],true);
  assert.deepEqual(low.satisfied,[true,false]);assert.equal(low.collectionScore,6);
  const highMatch = score([trait(144,1,1),trait(145,2,1)],true);
  assert.deepEqual(highMatch.satisfied,[true,true]);assert.equal(highMatch.collectionScore,16.5);assert.equal(highMatch.quantity,3);
  const only = compilePicker([{...any,speciesFilter:{mode:'include',ids:[384,150]}}],new Map());
  assert.equal(only([trait(384),trait(150),trait(144)],true).quantity,2);
  const strict = compilePicker([{...birds,speciesFilter:{mode:'strict',ids:[144]}},any],new Map());
  for (const r of [strict([trait(144,1,1),trait(145,1,1)],true),strict([trait(145,1,1)],false)]) {
    assert.deepEqual(r.satisfied,[false,true]);
  }
  assert.throws(()=>readSpeciesRule({mode:'strict',ids:['144']}),/无效/);
});

function summaryFixture() {
  const dom = new JSDOM('<main><div id="before"></div></main>');
  globalThis.document=dom.window.document;globalThis.Option=dom.window.Option;
  const catalog=JSON.parse(readFileSync(new URL('../extension/inventory/catalogs/collection.json',import.meta.url),'utf8'));
  const label=new Map(catalog.species.map(s=>[s.id,s.zh]));
  const rows=[row('1',[trait(384,2),trait(150)]),row('2',[trait(150)]),row('3',[trait(144)]),row('4',[trait(150)],false)];
  const dir=new Map(rows.map(r=>[r.id,r])), selected=new Set(['3']), saved=[];
  const identity=id=>({label:'号'+id,username:'user'+id,ordinal:Number(id)});
  const choice={rule:{...any}};
  const summary=installMatchSummary({before:document.querySelector('#before'),identity,speciesName:dex=>label.get(dex),
    select:ids=>{ids.forEach(id=>selected.add(id));summary.selection(selected);},
    saveSpeciesRule:(target,rule)=>{assert.equal(target,choice);saved.push(rule);}
  });
  const host=document.querySelector('.vf-match');host.open=true;
  summary.update(['闪光'],rows,dir,(a,b)=>Number(a.id)-Number(b.id),[choice]);summary.selection(selected);
  const button=prefix=>[...host.querySelectorAll('button')].find(b=>b.textContent.startsWith(prefix));
  const check=dex=>host.querySelector('input[aria-label$=" #'+dex+'"]');
  const change=(el,v,type='change')=>{el.value=v;el.dispatchEvent(new dom.window.Event(type));};
  return {host,button,check,change,selected,saved,summary,dom};
}

test('actual match-summary controls search #, select multiple species, select all matching accounts and explicitly save', () => {
  const u=summaryFixture();
  try {
    u.button('筛选精灵').click();
    const search=u.host.querySelector('input[type=search]');
    for (const name of ['裂空座','烈空坐','裂空','烈空']) {
      u.change(search,name,'input');assert(u.check(384),name);
      assert.match(u.check(384).getAttribute('aria-label'),/^烈空坐 #384$/);
    }
    u.change(search,'#384','input');assert.equal(u.host.querySelectorAll('.vf-species-choices input[type=checkbox]').length,1);
    u.button('全选搜索结果').click();u.change(search,'超梦','input');u.check(150).click();
    u.change(search,'','input');assert(u.check(384).checked);assert(u.check(150).checked);assert(!u.check(144).checked);
    assert.match(u.host.textContent,/符合 3 个号 · 5 只命中/);assert.equal(u.button('全选本类账号'),undefined);
    assert.deepEqual([...u.selected],['3']);assert.equal(u.saved.length,0);
    u.button('全选符合账号').click();assert.deepEqual([...u.selected],['3','1','2','4']);assert.equal(u.saved.length,0);
    u.button('保存到本类规则并重新评分').click();assert.deepEqual(u.saved,[{mode:'include',ids:[150,384]}]);
  } finally {u.dom.window.close();}
});

test('all species, clear, strict exclusion details and only-unselected top N use the displayed scope', () => {
  const u=summaryFixture();
  try {
    u.button('筛选精灵').click();u.button('全选物种').click();
    assert.equal(u.host.querySelectorAll('.vf-species-choices input:checked').length,3);u.button('清空勾选').click();
    assert.equal(u.button('全选符合账号').disabled,true);
    u.change(u.host.querySelector('select'),'strict');u.check(144).click();
    assert.match(u.host.textContent,/无法确认，未纳入选号（1）/);
    const detail=[...u.host.querySelectorAll('details')].find(d=>d.querySelector('summary')?.textContent.startsWith('无法确认'));
    detail.open=true;detail.ontoggle();assert.match(detail.textContent,/号4 · CID 4/);
    u.button('筛选精灵').click();u.button('查看本类账号').click();
    // User 3 was already selected; after selecting user 1 the visible top 2 must be 2 and 4.
    u.selected.add('1');u.summary.selection(u.selected);
    u.button('仅看未选').click();
    const n=u.host.querySelector('input[type=number]');assert.equal(n.max,'2');n.value='2';
    u.button('选前 N 个').click();assert.deepEqual([...u.selected],['3','1','2','4']);
  } finally {u.dom.window.close();}
});
