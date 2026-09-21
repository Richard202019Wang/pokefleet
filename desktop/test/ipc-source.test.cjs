const {test}=require('node:test');const assert=require('node:assert/strict');const {sameDocumentSource}=require('../src/ipc-source.cjs');
test('IPC accepts fragment-only navigation but rejects changed workspace, document, group and malformed sources',()=>{
 const url='app://pokefleet/core/inventory/dashboard.html?detached=inventory&group=a';
 assert.equal(sameDocumentSource(url,url+'#training'),true);assert.equal(sameDocumentSource(url+'#training',url),true);
 for(const other of [url.replace('pokefleet','space-other'),url.replace('dashboard.html','help.html'),url.replace('group=a','group=b'),url.replace('app:','https:'),'not a URL',''])assert.equal(sameDocumentSource(url,other),false,other);
});
