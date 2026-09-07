'use strict';
const {app,BrowserWindow,ipcMain,protocol,net,Menu,dialog,shell,safeStorage,powerSaveBlocker}=require('electron');
const fs=require('node:fs');const path=require('node:path');const {pathToFileURL}=require('node:url');
const {ProfileStore}=require('./store.cjs');const {DurableScheduler}=require('./scheduler.cjs');const {NetworkGateway}=require('./network.cjs');
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
if(process.env.POKEFLEET_TEST_DATA)app.setPath('userData',process.env.POKEFLEET_TEST_DATA);
const root=path.resolve(__dirname,'..');const PROFILE='primary';
let store,scheduler,engine,consoleWindow,quitting=false,restarts=0,ready=false,blocker;
const contexts=new Map(),pending=new Map();let sequence=0;
const network=new NetworkGateway();
function sendEngine(message,sender={url:'app://pokefleet/desktop.html'}) {
 if(!engine||engine.isDestroyed()||!ready)return Promise.resolve({ok:false,error:'任务引擎正在启动，请稍后重试'});
 const id=++sequence;
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('引擎请求超时；请检查日志，勿重复提交扣糖等操作'));},300000);
 pending.set(id,{resolve,reject,timer});engine.webContents.send('pf:command',{id,message,sender});});
}
function failPending(){for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('引擎已重启，请查看断点恢复状态'));}pending.clear();}
function secureWindow(role,page,show=true) {
 const w=new BrowserWindow({width:1400,height:940,minWidth:840,minHeight:600,show,title:'PokeFleet Desktop',
  webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,backgroundThrottling:false,partition:'persist:profile-'+PROFILE}});
 contexts.set(w.webContents.id,{profile:PROFILE,role});
 w.webContents.setWindowOpenHandler(({url})=>{openURL(url);return {action:'deny'};});
 w.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith('app://pokefleet/')){e.preventDefault();openURL(url);}});
 w.webContents.on('will-redirect',(e,url)=>{if(!url.startsWith('app://pokefleet/'))e.preventDefault();});
 const owner=w.webContents.id;w.on('closed',()=>{contexts.delete(owner);network.abortOwner(owner);});
 w.loadURL('app://pokefleet/'+page);return w;
}
function openURL(url) {
 const u=new URL(url);
 if(u.protocol==='app:'&&u.host==='pokefleet'){if(u.pathname.startsWith('/core/inventory/'))secureWindow('ui',u.pathname.slice(1));return;}
 if(u.protocol==='https:')shell.openExternal(url);
}
function showConsole(){if(!consoleWindow||consoleWindow.isDestroyed()){
 consoleWindow=secureWindow('ui','core/popup/popup.html');
 consoleWindow.on('close',e=>{if(!quitting){e.preventDefault();consoleWindow.hide();}});
 }consoleWindow.show();consoleWindow.focus();}
function startEngine(){ready=false;engine=secureWindow('engine','engine.html',false);
 engine.webContents.on('render-process-gone',()=>{ready=false;failPending();if(quitting)return;
  if(restarts++<3)setTimeout(()=>{engine.destroy();startEngine();},3000);
  else dialog.showErrorBox('任务引擎异常','引擎连续崩溃，已停止自动重启。断点仍保留，请重启桌面程序并检查日志。');});
}
function verify(event) {
 const ctx=contexts.get(event.sender.id),url=event.senderFrame?.url;
 if(!ctx||event.senderFrame!==event.sender.mainFrame||!url?.startsWith('app://pokefleet/'))throw new Error('拒绝未授权的桌面调用');
 return {...ctx,url,owner:event.sender.id};
}
async function quitSafely(){
 const answer=await dialog.showMessageBox({type:'question',buttons:['取消','停止任务并退出','保存断点并退出'],defaultId:0,cancelId:0,
  message:'退出 PokeFleet Desktop',detail:'关闭窗口会继续后台运行。退出程序后无法再调度或监控；保存断点退出时，服务端已派任务可能继续运行。'});
 if(answer.response===0)return;
 if(answer.response===1){const r=await sendEngine({cmd:'stopFleet'});if(!r.ok){dialog.showErrorBox('收队失败',r.error);return;}
  const jobs=await sendEngine({cmd:'getState'});if(jobs.data?.jobs?.some(j=>j.state==='running')){dialog.showErrorBox('还有作业运行','请先在任务页停止剩余作业，再退出。');return;}}
 quitting=true;app.quit();
}
if(!app.requestSingleInstanceLock())app.quit();else {
 app.on('second-instance',()=>{if(store)showConsole();});
 app.whenReady().then(async()=>{
  if(!safeStorage.isEncryptionAvailable()&&!process.env.POKEFLEET_TEST_MODE)throw new Error('系统凭据加密不可用，无法安全保存登录信息。请先启用系统钥匙串/凭据存储。');
  const crypto=process.env.POKEFLEET_TEST_MODE?{encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}:safeStorage;
  store=new ProfileStore(path.join(app.getPath('userData'),'pokefleet.sqlite'),crypto);
  const ses=require('electron').session.fromPartition('persist:profile-'+PROFILE);
  ses.setPermissionRequestHandler((wc,permission,cb)=>cb(!!contexts.has(wc.id)&&['clipboard-read','clipboard-sanitized-write','fileSystem'].includes(permission)));
  await ses.protocol.handle('app',async request=>{
   const u=new URL(request.url);const rel=decodeURIComponent(u.pathname);const base=rel.startsWith('/core/')?root:__dirname;
   const file=path.resolve(base,'.'+rel);
   if(u.host!=='pokefleet'||!(file.startsWith(base+path.sep))||!fs.existsSync(file)||!fs.statSync(file).isFile())return new Response('Not found',{status:404});
   const response=await net.fetch(pathToFileURL(file).href);
   const headers=new Headers(response.headers);headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'");
   return new Response(response.body,{status:response.status,headers});
  });
  scheduler=new DurableScheduler(store,async(profile,alarm)=>{if(!ready)return;engine.webContents.send('pf:event',{name:'alarm',args:[alarm]});});
  scheduler.start();blocker=powerSaveBlocker.start('prevent-app-suspension');
  ipcMain.handle('pf:call',async(e,{method,args={}})=>{
   const c=verify(e),p=c.profile;
   if(method.startsWith('storage.')){if(!['local','session'].includes(args.area))throw new Error('Invalid storage area');
    return method==='storage.get'?store.get(p,args.area,args.keys):method==='storage.set'?store.set(p,args.area,args.values):store.remove(p,args.area,args.keys);}
   if(method.startsWith('alarm.')){if(c.role!=='engine')throw new Error('Only engine schedules work');
    if(method==='alarm.create')return scheduler.create(p,args.name,args.info);if(method==='alarm.clear')return scheduler.clear(p,args.name);if(method==='alarm.get')return scheduler.get(p,args.name);return scheduler.all(p);}
   if(method==='platform')return {os:process.platform,arch:process.arch};
   if(method==='ready'){if(c.role!=='engine')throw new Error('Only engine');ready=true;scheduler.enable(p);engine.webContents.send('pf:event',{name:'startup'});return true;}
   if(method==='message'){
    if(c.role==='engine'){for(const [id,ctx] of contexts)if(ctx.profile===p&&ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'message',args:[args]});return;}
    return sendEngine(args,{url:c.url});
   }
   if(method==='fetch')return network.request(c.owner,c.role,args);
   if(method==='open'){if(args.page==='console'){showConsole();return;}if(args.page==='settings'){secureWindow('ui','desktop.html');return;}
    openURL(args.url??'app://pokefleet/core/inventory/dashboard.html');return;}
   if(method==='oauth')throw new Error('Google Drive 桌面授权尚未配置');
   if(method==='desktop.status')return {version:app.getVersion(),core:'1.11.10',dataPath:app.getPath('userData'),ready,profile:p};
   throw new Error('Unknown desktop method');
  });
  ipcMain.on('pf:response',(e,{id,value})=>{if(verify(e).role!=='engine')return;const p=pending.get(id);if(p){pending.delete(id);clearTimeout(p.timer);p.resolve(value);}});
  ipcMain.on('pf:abort',(e,id)=>{verify(e);network.abort(e.sender.id,id);});
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'PokeFleet',submenu:[{label:'控制台',click:showConsole},{label:'仓库中心',click:()=>secureWindow('ui','core/inventory/dashboard.html')},{label:'桌面设置与迁移',click:()=>secureWindow('ui','desktop.html')},{type:'separator'},{label:'退出…',click:()=>quitSafely()}]},{role:'editMenu'},{role:'viewMenu'},{role:'windowMenu'}]));
  startEngine();showConsole();
 }).catch(e=>{dialog.showErrorBox('PokeFleet 启动失败',e.message);quitting=true;app.quit();});
 app.on('activate',()=>{if(store)showConsole();});
 app.on('window-all-closed',()=>{});
 app.on('before-quit',e=>{if(!quitting){e.preventDefault();void quitSafely();}});
 app.on('will-quit',()=>{scheduler?.stop();if(blocker!=null)powerSaveBlocker.stop(blocker);store?.close();});
}
