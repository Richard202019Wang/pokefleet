import test from 'node:test';
import assert from 'node:assert/strict';
import {rosterDirectory,resolveRosterText,diagnoseRoster,comparePriority} from '../extension/inventory/value-roster.js';
import {sortAccountCredentials} from '../extension/lib/account_selection.js';
import {compilePicker,shortcuts} from '../extension/inventory/cultivation-picker.js';

const credentials=[
  {id:91,label:'001',auth_username:'one'},{id:5,label:'Alpha',auth_username:'five'},
  {id:12,label:'Alpha',auth_username:'twelve'},{id:41,label:'02',auth_username:'four'},
  {id:9,label:'Banned',auth_username:'banned'},{id:3,label:'Z',auth_username:'last'}
];
const directory=rosterDirectory(credentials,new Set(['91','5','12','41','3']));
test('ordinals match the full rotation list including excluded rows and use CID tie-breaks',()=>{
  assert.deepEqual(directory.rows.map(r=>r.id),sortAccountCredentials(credentials).map(c=>String(c.id)));
  const rows=resolveRosterText('6, #1, 4-2\n#5\n999',directory);
  assert.deepEqual(rows.slice(0,5).map(r=>r.options[0].id),['3','91','12','5','41']);
  assert.equal(rows[5].reason,'账号状态异常');assert.match(rows[6].reason,/超出/);
});
test('numeric names, explicit CID and ambiguous labels never silently substitute a different account',()=>{
  const r=resolveRosterText('12\nCID:12\n名称:001\nAlpha\none',directory);
  assert.equal(r[0].options.length,0);assert.deepEqual(r.slice(1).map(x=>x.options.map(r=>r.id)),[['12'],['91'],['5','12'],['91']]);
});
test('incomplete inventory only proves positive matches; required-only rules never add rank points',()=>{
  const c=[{rule:{name:'背景'},required:true,scored:false},{rule:{name:'稀有'},scored:true}];
  const r=diagnoseRoster({satisfied:[true,false],complete:true},c);
  assert.equal(r.points,0);assert.equal(r.total,1);assert.deepEqual(r.missing,['稀有']);
  for(const row of [null,{complete:false,satisfied:[false,false]}]){
    const u=diagnoseRoster(row,c);assert.equal(u.zero,false);assert.deepEqual(u.requiredMissing,[]);assert.deepEqual(u.requiredUnknown,['背景']);
  }
  assert.equal(diagnoseRoster({satisfied:[false,false],complete:true},c).zero,true);
});
test('quantity sorting ignores unscored-only specimens and counts overlapping specimens once',()=>{
  const evaluate=compilePicker([shortcuts[0],shortcuts[4]],new Map(),[false,true]);
  const r=evaluate([[383,'normal',1,1,0,10],[144,'normal',1,1,1,2]]);
  assert.equal(r.quantity,12);assert.equal(r.rankQuantity,2);assert.deepEqual(r.satisfied,[true,true]);
});

test('priority outranks combined lower hits, follows reordered rules and ignores unscored traits',()=>{
  const first=[true,false,false],others=[false,true,true];
  assert.ok(comparePriority(first,others,[0,1,2])<0);
  assert.ok(comparePriority(first,others,[1,0,2])>0);
  assert.ok(comparePriority(first,others,[1,2])>0);
  assert.equal(comparePriority([true,true],[true,false],[0]),0);
  assert.equal(comparePriority(first,others,[]),0);
});

test('collection scores combine distinct species, diminishing duplicates and user weights',()=>{
  const rules=[shortcuts[2],shortcuts[0],shortcuts[4]];
  const gengar=[94,'gmax',1,1,0,1],charizard=[6,'gmax',1,1,0,1],mewtwo=[150,'normal',1,1,0,1];
  const score=weights=>compilePicker(rules,new Map(),[true,true,true],weights);
  const atDefault=score([10,8,6]);
  assert.equal(atDefault([gengar,charizard]).collectionScore,20);
  assert.equal(atDefault([gengar,mewtwo]).collectionScore,18);
  const copies=atDefault([[94,'gmax',1,1,0,3]]);
  assert.equal(copies.collectionScore,17.5);assert.equal(copies.rankSpecies,1);assert.equal(copies.rankQuantity,3);
  const overlap=[144,'normal',1,1,1,1];
  assert.equal(atDefault([overlap]).collectionScore,8);
  const edited=score([6,8,10])([overlap]);
  assert.equal(edited.collectionScore,10);assert.equal(edited.breakdown[0].rule,2);
  assert.equal(score([6,10,6])([gengar,mewtwo]).collectionScore,16);
  assert.equal(compilePicker(rules,new Map(),[true,false,false],[10,8,6])([overlap]).collectionScore,0);
  const minimum=compilePicker([{...rules[0],min:2}],new Map(),[true],[10]);
  assert.equal(minimum([gengar]).collectionScore,0);
});
