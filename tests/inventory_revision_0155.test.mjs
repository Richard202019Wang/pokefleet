import test from 'node:test';
import assert from 'node:assert/strict';
import '../desktop/node_modules/fake-indexeddb/auto/index.mjs';
import {
  clearInventoryIndex, getAccountRevision, getAccountsWithRevision, openInventoryDb,
  replaceAccountSnapshot, updateAccountItems, applyTrainingSnapshot,
} from '../extension/lib/inventory_db.js';

test('warehouse polls detect cross-window changes without loading all accounts, even with identical timestamps', async () => {
  const seed = await openInventoryDb();
  const tx = seed.transaction('accounts','readwrite');
  for (const cid of ['10','2']) tx.objectStore('accounts').put({credentialId:cid,label:'账号'+cid,capturedAt:1,items:{}});
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);}); seed.close();
  const legacy = await getAccountsWithRevision();
  assert.equal(legacy.revision,null);
  assert.deepEqual(legacy.rows.map(a=>a.credentialId),['2','10']);

  const first = {account:{credentialId:'2',label:'账号2',capturedAt:1000},pokemon:[],items:{1301:5}};
  await replaceAccountSnapshot(first);
  const saved=await getAccountsWithRevision();assert.ok(saved.revision);
  const original=IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.getAll=function(...args){
    assert.notEqual(this.name,'accounts','status polling must not load the directory');
    return original.apply(this,args);
  };
  try {
    assert.equal(await getAccountRevision(),saved.revision);
    await updateAccountItems('2',{1301:3},999);
    assert.equal(await getAccountRevision(),saved.revision,'an ignored stale write does not dirty the display');
    await updateAccountItems('2',{1301:4},1000);
    const items=await getAccountRevision();assert.notEqual(items,saved.revision);
    await applyTrainingSnapshot({...first,capturedAt:1000,stockVerified:true},[]);
    const trained=await getAccountRevision();assert.notEqual(trained,items);
    await clearInventoryIndex();
    assert.notEqual(await getAccountRevision(),trained);
  } finally { IDBObjectStore.prototype.getAll=original; }
  const cleared=await getAccountsWithRevision();
  assert.deepEqual(cleared.rows,[]); assert.equal(cleared.revision,await getAccountRevision());
});

test('overlapping snapshot writes share a connection, isolate a failed transaction and close on drain', async () => {
  const snapshot = (id, capturedAt) => ({
    account:{credentialId:id, label:id, capturedAt},
    pokemon:[{key:id+'/1', credentialId:id, speciesId:1}],
    items:{},
  });
  const originalOpen = indexedDB.open;
  const originalClose = IDBDatabase.prototype.close;
  let opens = 0, closes = 0;
  indexedDB.open = function (...args) {
    opens++;
    return originalOpen.apply(this,args);
  };
  IDBDatabase.prototype.close = function () {
    closes++;
    return originalClose.call(this);
  };
  try {
    const bad = snapshot('failed',10);
    bad.pokemon[0].uncloneable = () => {};
    const writes = await Promise.allSettled([
      replaceAccountSnapshot(snapshot('first',10)),
      replaceAccountSnapshot(bad),
      replaceAccountSnapshot(snapshot('second',20)),
      replaceAccountSnapshot(snapshot('first',15)),
    ]);
    assert.deepEqual(writes.map(r=>r.status),['fulfilled','rejected','fulfilled','fulfilled']);
    assert.equal(writes[1].reason.name,'DataCloneError');
    assert.deepEqual([opens,closes],[1,1]);
    await replaceAccountSnapshot(snapshot('third',30));
    assert.deepEqual([opens,closes],[2,2]);
  } finally {
    indexedDB.open = originalOpen;
    IDBDatabase.prototype.close = originalClose;
  }
  const {rows} = await getAccountsWithRevision();
  assert.equal(rows.find(a=>a.credentialId==='first').capturedAt,15);
  assert.ok(rows.some(a=>a.credentialId==='second'));
  assert.ok(rows.some(a=>a.credentialId==='third'));
  assert.ok(!rows.some(a=>a.credentialId==='failed'));
});
