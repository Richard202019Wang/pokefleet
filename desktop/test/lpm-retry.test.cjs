const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {LpmBrowser}=require('../src/lpm-browser.cjs');
const {LPM_HOME}=require('../src/lpm-sync.cjs');

test('failed, stalled and superseded LPM navigations remain recoverable in the same session',async t=>{
 const requests=[],session=new EventEmitter();
 session.setPermissionRequestHandler=session.setPermissionCheckHandler=()=>{};
 const wc=Object.assign(new EventEmitter(),{
  getURL:()=>LPM_HOME,isCrashed:()=>false,isDestroyed:()=>false,
  navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
  setWindowOpenHandler(){},close(){},stop(){this.stops=(this.stops||0)+1;},
  loadURL(url){return new Promise((resolve,reject)=>requests.push({url,resolve,reject}));}
 });
 const partitions=[];
 class View{constructor(){this.webContents=wc;}setVisible(){}}
 const browser=new LpmBrowser({
  electron:{WebContentsView:View,session:{fromPartition:id=>{partitions.push(id);return session;}}},
  profiles:{get:()=>({name:'Test'}),identity:()=>''},store:{get:()=>({})},notify(){}
 });
 t.after(()=>browser.close());
 const profile='one',state=()=>browser.state(profile),target=LPM_HOME+'map';
 browser.mode(profile,'full');
 wc.emit('did-start-navigation',{url:target,isMainFrame:true,isSameDocument:false});
 wc.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED',target,true);
 wc.emit('did-finish-load');
 assert.match(state().error,/ERR_NAME_NOT_RESOLVED/);
 assert.equal(state().lastLoadedAt,0);
 await browser.action(profile,'reload');
 assert.equal(requests[1].url,target);
 assert.equal(state().loading,true);
 await browser.action(profile,'reload');
 assert.equal(wc.stops,1);
 assert.equal(requests[2].url,target);
 requests[0].reject(Error('old request failed'));
 requests[1].reject(Object.assign(Error('aborted'),{errno:-3}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state().error,'');
 assert.equal(state().loading,true);
 wc.emit('did-start-navigation',{url:target,isMainFrame:true,isSameDocument:false});
 wc.emit('did-fail-load',{},-105,'subframe failure',target,false);
 wc.emit('did-navigate',{},target,200);
 wc.emit('did-finish-load');requests[2].resolve();
 assert.equal(state().loading,false);assert.equal(state().error,'');assert.ok(state().lastLoadedAt);
 wc.emit('did-start-loading');
 assert.equal(state().loading,false);
 wc.emit('render-process-gone');
 wc.isCrashed=()=>true;
 await browser.action(profile,'reload');assert.equal(requests[3].url,target);
 assert.deepEqual(partitions,['persist:lpm-one']);
});
