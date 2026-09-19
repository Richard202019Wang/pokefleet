'use strict';
const path=require('node:path');
const {LPM_HOME,isLpmURL,isSyncMutation,succeeded,sessionFingerprint,SyncQueue}=require('./lpm-sync.cjs');
class LpmBrowser {
 constructor({electron,store,profiles,getWindow,notify,testPage}){
  Object.assign(this,{electron,store,profiles,getWindow,notify,testPage});this.entries=new Map();this.active=null;
  this.timer=setInterval(()=>{for(const entry of this.entries.values())this.tick(entry);},1000);this.timer.unref();
 }
 prefs(profile){return {auto:true,...this.store.get(profile,'desktop','lpmBrowser').lpmBrowser};}
 entry(profile){
  this.profiles.get(profile);
  if(!this.entries.has(profile))this.entries.set(profile,{profile,mode:'off',queue:new SyncQueue(),inflight:0,dirty:false,focused:false,interactionAt:0,loading:false,lastLoadedAt:0,error:'',blockedURL:'',visible:false});
  return this.entries.get(profile);
 }
 state(profile){const e=this.entry(profile),wc=e.view?.webContents;return {mode:e.mode,auto:this.prefs(profile).auto,pending:e.queue.pending,loading:e.loading,dirty:e.dirty,focused:e.focused,lastLoadedAt:e.lastLoadedAt,error:e.error,blockedURL:e.blockedURL,url:wc&&!wc.isDestroyed()?wc.getURL():LPM_HOME,canBack:!!wc&&!wc.isDestroyed()&&wc.navigationHistory.canGoBack(),canForward:!!wc&&!wc.isDestroyed()&&wc.navigationHistory.canGoForward(),profileName:this.profiles.get(profile).name,identity:this.profiles.identity(profile)};}
 emit(e){if(!e.removing&&!this.closed)this.notify(e.profile,this.state(e.profile));}
 ensure(e){
  if(e.view&&!e.view.webContents.isDestroyed())return;
  const {WebContentsView,session}=this.electron;
  const ses=session.fromPartition('persist:lpm-'+e.profile);
  if(this.testPage&&!e.testInstalled){ses.protocol.handle('https',request=>this.testPage(request,e.profile));e.testInstalled=true;}
  ses.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
  ses.setPermissionCheckHandler(()=>false);
  if(!e.sessionConfigured){ses.on('will-download',event=>{event.preventDefault();e.error='请使用「浏览器打开」下载 LPM 文件';this.emit(e);});e.sessionConfigured=true;}
  // The root-only local fixture runner cannot launch Chromium's sandbox. This
  // exception requires the injected test handler; packaged apps never receive it.
  e.view=new WebContentsView({webPreferences:{session:ses,preload:path.join(__dirname,'lpm-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:!this.testPage,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,backgroundThrottling:true}});
  const wc=e.view.webContents;e.view.setVisible(false);
  const blocked=url=>{e.blockedURL=url.startsWith('https:')?url:'';e.error='此链接需要在系统浏览器中打开';this.emit(e);};
  wc.setWindowOpenHandler(({url})=>{if(isLpmURL(url)){void this.navigate(e,url);}else blocked(url);return {action:'deny'};});
  for(const event of ['will-navigate','will-redirect'])wc.on(event,(ev,url)=>{if(!isLpmURL(url)){ev.preventDefault();blocked(url);}});
  wc.on('will-attach-webview',event=>event.preventDefault());
  wc.on('did-start-navigation',(_ev,_url,inPlace,isMainFrame)=>{if(isMainFrame&&!inPlace){e.dirty=false;e.focused=false;e.error='';e.navigationError='';e.loading=true;this.emit(e);}});
  wc.on('did-start-loading',()=>{e.loading=true;this.emit(e);});
  wc.on('did-navigate',(_ev,url,code)=>{e.documentRoute=new URL(url).pathname+new URL(url).search;e.navigationError=code>=400?'LPM 返回 HTTP '+code+'，请检查网页登录或稍后重试':'';});
  wc.on('did-finish-load',()=>{e.loading=false;e.error=e.navigationError||'';if(!e.error){e.lastLoadedAt=Date.now();e.queue.complete(e.loadGeneration??0);}this.emit(e);});
  wc.on('did-stop-loading',()=>{e.loading=false;this.emit(e);});
  wc.on('did-navigate-in-page',(_ev,url,isMainFrame)=>{if(!isMainFrame)return;const route=new URL(url).pathname+new URL(url).search;if(route!==e.documentRoute){e.dirty=false;e.focused=false;e.documentRoute=route;}this.emit(e);});
  wc.on('did-fail-load',(_ev,code,_description,_url,isMainFrame)=>{if(!isMainFrame||code===-3)return;e.loading=false;e.error='LPM 页面加载失败（'+code+'），请检查网络后点「立即刷新」';this.emit(e);});
  wc.on('render-process-gone',()=>{e.loading=false;e.error='LPM 页面已停止响应，请点「立即刷新」重新打开';this.emit(e);});
  void this.navigate(e,LPM_HOME);
 }
 async navigate(e,url){
  e.loadGeneration=e.queue.start(Date.now());e.error='';e.blockedURL='';
  try{await e.view.webContents.loadURL(url);}catch{if(!e.error)e.error='LPM 页面未能打开，请点「立即刷新」重试';this.emit(e);}
 }
 mode(profile,mode){
  if(!['off','full','split'].includes(mode))throw new Error('无效的 LPM 显示方式');
  const e=this.entry(profile);e.mode=mode;
  if(mode==='off'){e.visible=false;e.view?.setVisible(false);}else this.ensure(e);
  this.emit(e);return this.state(profile);
 }
 detach(){if(this.active){this.active.visible=false;this.active.view?.setVisible(false);}this.active=null;}
 layout(profile,owner,{visible,rect}){
  const win=this.getWindow();if(!win||win.isDestroyed()||win.webContents.id!==owner)throw new Error('请从主窗口打开 LPM');
  const e=this.entry(profile);if(this.active&&this.active!==e){this.active.visible=false;this.active.view?.setVisible(false);}
  this.active=e;
  if(e.mode==='off'||!visible||!rect){e.visible=false;e.view?.setVisible(false);return;}
  this.ensure(e);if(!win.contentView.children.includes(e.view))win.contentView.addChildView(e.view);
  const [width,height]=win.getContentSize(),zoom=win.webContents.getZoomFactor();
  const v=Object.fromEntries(['x','y','width','height'].map(k=>[k,Math.round(Number(rect[k])*zoom)]));
  if(Object.values(v).some(n=>!Number.isFinite(n))||v.x<0||v.y<0||v.width<100||v.height<100||v.x+v.width>width+2||v.y+v.height>height+2){e.visible=false;e.view.setVisible(false);return;}
  e.view.setBounds(v);e.visible=true;e.view.setVisible(true);
 }
 observe(profile,args){
  if(!isSyncMutation(args.url,args.method)){
   if(!isLpmURL(args.url)||!['GET',undefined].includes(args.method)||!/^\/api\/sessions?\/status$/.test(new URL(args.url).pathname))return ()=>{};
   return response=>{const fingerprint=sessionFingerprint(response);if(fingerprint===null)return;const e=this.entry(profile);if(e.sessions!==undefined&&e.sessions!==fingerprint){e.queue.change(Date.now());this.emit(e);}e.sessions=fingerprint;};
  }
  const e=this.entry(profile);e.inflight++;
  return response=>{e.inflight=Math.max(0,e.inflight-1);if(succeeded(response)){e.queue.change(Date.now());this.emit(e);}};
 }
 interaction(event,args){
  const e=[...this.entries.values()].find(row=>row.view?.webContents===event.sender);
  if(!e||event.senderFrame!==event.sender.mainFrame||!isLpmURL(event.senderFrame.url))return;
  e.dirty=e.dirty||args.dirty===true;e.focused=args.focused===true;e.interactionAt=Date.now();this.emit(e);
 }
 tick(e){
  if(!this.prefs(e.profile).auto||!e.visible||e.mode==='off'||e.loading||e.error||e.inflight||e.dirty||e.focused||Date.now()-e.interactionAt<5000||!e.queue.due(Date.now()))return;
  this.reload(e);
 }
 reload(e){
  this.ensure(e);e.loadGeneration=e.queue.start(Date.now());e.error='';e.blockedURL='';e.dirty=false;e.focused=false;
  const wc=e.view.webContents;if(wc.isCrashed()||!isLpmURL(wc.getURL()))void this.navigate(e,LPM_HOME);else wc.reload();this.emit(e);
 }
 async action(profile,action){
  const e=this.entry(profile);this.ensure(e);
  if(action==='external'){
   const url=e.blockedURL||e.view.webContents.getURL()||LPM_HOME;
   const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)throw new Error('不允许的链接');
   await this.electron.shell.openExternal(url);return this.state(profile);
  }
  if(!['reload','home','back','forward'].includes(action))throw new Error('无效的 LPM 操作');
  if(e.dirty){
   // Native LPM content sits above HTML; use a native dialog for this one confirmation.
   const answer=await this.electron.dialog.showMessageBox(this.getWindow(),{type:'question',buttons:['保留输入','继续'],defaultId:0,cancelId:0,message:'LPM 页面有未确认保存的输入',detail:'刷新或离开此页可能丢失输入。请确认已保存后继续。'});
   if(answer.response!==1)return this.state(profile);
  }
  if(action==='reload')this.reload(e);
  if(action==='home')await this.navigate(e,LPM_HOME);
  const history=e.view.webContents.navigationHistory;
  if(action==='back'&&history.canGoBack())history.goBack();
  if(action==='forward'&&history.canGoForward())history.goForward();
  return this.state(profile);
 }
 automatic(profile,value){if(typeof value!=='boolean')throw new Error('无效的同步设置');this.store.set(profile,'desktop',{lpmBrowser:{...this.prefs(profile),auto:value}});const e=this.entry(profile);this.emit(e);return this.state(profile);}
 remove(profile){const e=this.entries.get(profile);if(!e)return;e.removing=true;if(this.active===e)this.detach();if(e.view&&!e.view.webContents.isDestroyed())e.view.webContents.close();this.entries.delete(profile);}
 close(){this.closed=true;clearInterval(this.timer);for(const e of this.entries.values())if(e.view&&!e.view.webContents.isDestroyed())e.view.webContents.close();this.entries.clear();}
}
module.exports={LpmBrowser};
