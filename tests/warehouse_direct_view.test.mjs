import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {installInventoryViewState} from '../extension/inventory/view-state.js';

test('warehouse restores the scroll depth only for the requested view',async()=>{
  for(const hash of ['#heal','#finder','']){
    const {window}=new JSDOM('<main><button class="nav" data-view="finder"></button><button class="nav" data-view="heal"></button></main>',{url:'https://example.invalid/inventory/'+hash});
    const {document,localStorage:storage}=window;
    globalThis.location=window.location;
    globalThis.requestAnimationFrame=fn=>fn();
    globalThis.addEventListener=window.addEventListener.bind(window);
    let y=0;
    globalThis.scrollTo=(_,top)=>{y=top;};
    storage.setItem('view',JSON.stringify({view:'finder',scroll:980,windowScroll:620}));
    const state=installInventoryViewState({document,storage,key:'view',readSearch:()=>({}),restoreSearch:()=>{}});
    await state.restored;
    assert.equal(document.querySelector('main').scrollTop,hash==='#heal'?0:980);
    assert.equal(y,hash==='#heal'?0:620);
    delete globalThis.pfDesktopBeforeNavigate;
    window.close();
  }
});
