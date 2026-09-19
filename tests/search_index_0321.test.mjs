import assert from 'node:assert/strict';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL ?? '../desktop/node_modules/fake-indexeddb/auto/index.mjs');
import {openInventoryDb,searchPokemonPage} from '../extension/lib/inventory_db.js';
const db=await openInventoryDb();
const tx=db.transaction(['accounts','pokemon'],'readwrite');
const ended=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=reject;});
tx.objectStore('accounts').put({credentialId:'1',label:'audit',capturedAt:1000});
for(let i=1;i<=6000;i++)tx.objectStore('pokemon').put({key:String(i),credentialId:'1',speciesId:i%1000+1,name:'Synthetic Pokemon'});
await ended;db.close();
let visited=0,sources=[];
for(const [proto,label] of [[IDBObjectStore.prototype,'store'],[IDBIndex.prototype,'index']]){
 const orig=proto.openCursor;
 proto.openCursor=function(...args){sources.push(label+':'+this.name);const r=orig.apply(this,args);r.addEventListener('success',()=>{if(r.result)visited++;});return r;};
}
const output=[];
for(const query of [{query:'150,384'},{query:'',speciesIds:[150],speciesId:150},{speciesId:150}]){
 visited=0;sources=[];const result=await searchPokemonPage(query);
 output.push({query,total:result.total,cursorRecordsVisited:visited,sources});
}
assert.equal(output[0].cursorRecordsVisited,12);
assert.equal(output[0].total,12);
assert.equal(output[2].cursorRecordsVisited,6);
console.log(JSON.stringify(output,null,2));
