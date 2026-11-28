import assert from 'node:assert/strict';
import test from 'node:test';
import {warehouseAccountIndex,warehouseAccountMatcher} from '../extension/inventory/warehouse-account-search.js';
import {withDirectoryNames} from '../extension/lib/account_search.js';

const credentials=[
  {id:91,label:'互动03',auth_username:'Login C'},
  {id:38,label:'互动01',auth_username:'a'},
  {id:72,label:'互动02',auth_username:'b'}
];
const snapshots=[{credentialId:'91',label:'旧名',playerName:'Trainer C'},{credentialId:'80',label:'已移除'},{credentialId:'72',label:'互动02'}];
const rows=warehouseAccountIndex(snapshots,credentials,withDirectoryNames(snapshots,credentials));
const find=input=>rows.filter(warehouseAccountMatcher(input,credentials.length)).map(r=>r.id);

test('full directory ordinals are stable across missing snapshots and multiple identifiers',()=>{
  assert.deepEqual(find('＃１'),['38']);
  assert.deepEqual(find('#3–#2, CID:38'),['91','72','38']);
  assert.deepEqual(find('#1-999999999999999, #3–#1'),['91','72','38']);
  assert.equal(rows.find(r=>r.id==='38').snapshot,null);
  assert.equal(rows.find(r=>r.id==='80').ordinal,null);
});
test('search accepts single substrings, exact paste lists, old names and full-width CIDs',()=>{
  assert.deepEqual(find('互动'),['91','72','38']);
  assert.deepEqual(find('训'),[]);
  assert.deepEqual(find('旧名、login c\nTRAINER C，cid：０７２'),['91','72']);
  assert.deepEqual(find('互动0,无此号'),[]);
  assert.deepEqual(find('CID:80'),['80']);
  assert.equal(rows[0].snapshot.label,'互动03');
  assert.equal(warehouseAccountMatcher('，  ',3),null);
});
