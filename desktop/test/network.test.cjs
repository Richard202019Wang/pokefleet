const {test}=require('node:test');const assert=require('node:assert/strict');const {allowedRequest,NetworkGateway}=require('../src/network.cjs');
test('network permissions separate UI assets from engine mutations',()=>{
 assert.equal(allowedRequest('https://raw.githubusercontent.com/a/b/main/icon.png','GET','ui'),true);
 assert.equal(allowedRequest('https://play.livepokemap.com/api/auth/login','POST','engine'),true);
 for(const url of ['http://127.0.0.1/admin','https://example.com','https://play.livepokemap.com.evil/api/x','https://u:p@play.livepokemap.com/api/x'])assert.throws(()=>allowedRequest(url,'GET','engine'));
 assert.throws(()=>allowedRequest('https://play.livepokemap.com/api/game/items/use','POST','ui'));
});
test('gateway performs one mutation attempt and supports owner-scoped abort',async()=>{
 let n=0;const g=new NetworkGateway(async(_u,o)=>{n++;return new Promise((_resolve,reject)=>o.signal.addEventListener('abort',()=>reject(new Error('aborted'))));});
 const request=g.request(5,'engine',{id:'r',url:'https://play.livepokemap.com/api/game/items/use',method:'POST',body:'{}'});
 g.abort(6,'r');assert.equal(g.active.size,1);g.abort(5,'r');await assert.rejects(request,/aborted/);assert.equal(n,1);assert.equal(g.active.size,0);
});
