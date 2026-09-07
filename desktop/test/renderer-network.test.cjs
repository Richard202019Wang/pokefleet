const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
function renderer(bridge){
 const window={fetch:async()=>{},pfChrome:{}};
 const context={window,pfDesktop:bridge,Request,Response,URL,DOMException,Uint8Array,crypto,location:{href:'app://pokefleet/src/engine.html'}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/renderer-adapter.js'),'utf8'),context);
 return window.fetch;
}
test('renderer releases cancelled IPC even if main never responds',async()=>{
 let calls=0,aborts=0;
 const fetcher=renderer({fetch:()=>{calls++;return new Promise(()=>{});},abort:()=>{aborts++;}});
 const c=new AbortController();const p=fetcher('https://play.livepokemap.com/api/automation/tasks',{signal:c.signal});
 c.abort();await assert.rejects(p,{name:'AbortError'});assert.equal(calls,1);assert.equal(aborts,1);
});
test('cancellation during body serialization does not send a mutation afterwards',async()=>{
 let calls=0;
 const fetcher=renderer({fetch:async()=>{calls++;},abort:()=>{}});
 const c=new AbortController();const p=fetcher('https://play.livepokemap.com/api/game/items/use',{method:'POST',body:'{}',signal:c.signal});
 c.abort();await assert.rejects(p,{name:'AbortError'});
 await new Promise(setImmediate);assert.equal(calls,0);
});
