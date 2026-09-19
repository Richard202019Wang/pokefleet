const {test}=require('node:test');const assert=require('node:assert/strict');const {allowedRequest,NetworkGateway}=require('../src/network.cjs');
test('network permissions separate UI assets from engine mutations',()=>{
 assert.equal(allowedRequest('https://raw.githubusercontent.com/a/b/main/icon.png','GET','ui'),true);
 assert.equal(allowedRequest('https://play.livepokemap.com/api/auth/login','POST','engine'),true);
 for(const url of ['http://127.0.0.1/admin','https://example.com','https://play.livepokemap.com.evil/api/x','https://u:p@play.livepokemap.com/api/x'])assert.throws(()=>allowedRequest(url,'GET','engine'));
 assert.throws(()=>allowedRequest('https://play.livepokemap.com/api/game/items/use','POST','ui'));
});
test('owner abort releases a hung transport or response body without a mutation retry',async()=>{
 for(const headersReturned of [false,true]){
  let calls=0,signal;
  const g=new NetworkGateway(async(_u,o)=>{calls++;signal=o.signal;return headersReturned?{arrayBuffer:()=>new Promise(()=>{})}:new Promise(()=>{});});
  const request=g.request(7,'engine',{id:'hung',url:'https://play.livepokemap.com/api/game/items/use',method:'POST',body:'{}'});
  await Promise.resolve();g.abortOwner(7);
  await assert.rejects(request,{name:'AbortError'});
  assert.equal(signal.aborted,true);assert.equal(g.active.size,0);assert.equal(calls,1);
 }
});
test('gateway performs one mutation attempt and supports owner-scoped abort',async()=>{
 let n=0;const g=new NetworkGateway(async(_u,o)=>{n++;return new Promise((_resolve,reject)=>o.signal.addEventListener('abort',()=>reject(new Error('aborted'))));});
 const request=g.request(5,'engine',{id:'r',url:'https://play.livepokemap.com/api/game/items/use',method:'POST',body:'{}'});
 g.abort(6,'r');assert.equal(g.active.size,1);g.abort(5,'r');await assert.rejects(request,/aborted/);assert.equal(n,1);assert.equal(g.active.size,0);
});
test('background mapping reads only catalog PNGs, never account APIs or mutations',()=>{
 assert.equal(allowedRequest('https://pogotrades.com/images/BgImage/gofest2026tokyo.png','GET','ui'),true);
 for(const [u,m]of [['https://pogotrades.com/images/BgImage/a.png','POST'],['https://pogotrades.com/api/private','GET'],['https://pogotrades.com/images/BgImage/a.png?token=x','GET']])assert.throws(()=>allowedRequest(u,m,'ui'));
});
