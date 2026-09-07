'use strict';
const {app,BrowserWindow,ipcMain,protocol,net,Menu,dialog,shell,safeStorage,powerSaveBlocker,Tray,nativeImage}=require('electron');
const fs=require('node:fs');const path=require('node:path');const {pathToFileURL}=require('node:url');
const {ProfileStore}=require('./store.cjs');const {DurableScheduler}=require('./scheduler.cjs');const {NetworkGateway}=require('./network.cjs');
const {GoogleOAuth,SCOPE}=require('./oauth.cjs');const {LocalBackup,atomicJSON}=require('./backup.cjs');
const {stopAndWait}=require('./shutdown.cjs');
const {DesktopFiles}=require('./files.cjs');
const {UpdateService,idleForUpdate}=require('./updater.cjs');
const {DmgUpdater}=require('./dmg-updater.cjs');
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
const root=path.resolve(__dirname,'..');const PROFILE='primary';
const coreVersion=JSON.parse(fs.readFileSync(path.join(root,'core','manifest.json'),'utf8')).version;
const TEST_MODE=!app.isPackaged&&process.env.POKEFLEET_TEST_MODE==='1';
app.setName('PokeFleet Desktop');
if(TEST_MODE&&process.env.POKEFLEET_TEST_DATA)app.setPath('userData',process.env.POKEFLEET_TEST_DATA);
let store,scheduler,engine,consoleWindow,quitting=false,restarts=0,ready=false,blocker,oauth,backup,backupTimer,tray,quitBusy=false,closingForCleanup=false,closingForUpdate=false,files,updates,navigation=Promise.resolve(),workspacePage;
const contexts=new Map(),pending=new Map();let sequence=0;
const network=new NetworkGateway();
if(TEST_MODE&&process.env.POKEFLEET_FAKE_API){network.fetcher=require('../test/fake-api.cjs').fetch;}
function sendEngine(message,sender={url:'app://pokefleet/desktop.html'}) {
 if(!engine||engine.isDestroyed()||!ready)return Promise.resolve({ok:false,error:'任务引擎正在启动，请稍后重试'});
 const id=++sequence;
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('引擎请求超时；请检查日志，勿重复提交扣糖等操作'));},300000);
 pending.set(id,{resolve,reject,timer});engine.webContents.send('pf:command',{id,message,sender});});
}
function failPending(){for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('引擎已重启，请查看断点恢复状态'));}pending.clear();}
function secureWindow(role,page,show=true) {
 const w=new BrowserWindow({width:1400,height:940,minWidth:840,minHeight:600,show,title:'PokeFleet Desktop',
  webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:!TEST_MODE,webSecurity:true,backgroundThrottling:false,partition:'persist:profile-'+PROFILE}});
 contexts.set(w.webContents.id,{profile:PROFILE,role});
 w.webContents.setWindowOpenHandler(({url})=>{openURL(url);return {action:'deny'};});
 w.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith('app://pokefleet/')){e.preventDefault();openURL(url);}});
 w.webContents.on('will-redirect',(e,url)=>{if(!url.startsWith('app://pokefleet/'))e.preventDefault();});
 const owner=w.webContents.id;w.on('closed',()=>{contexts.delete(owner);network.abortOwner(owner);void files?.closeOwner(owner);});
 w.loadURL('app://pokefleet/'+page);return w;
}
function openURL(url) {
 const u=new URL(url);
 if(u.protocol==='app:'&&u.host==='pokefleet'){if(u.pathname==='/core/inventory/dashboard.html'||u.pathname==='/desktop.html')return showWorkspace(u.pathname.slice(1)+u.search+u.hash);return;}
 if(u.protocol==='https:')shell.openExternal(url);
}
function showWorkspace(page='core/popup/popup.html'){
 const run=async()=>{
  if(!consoleWindow||consoleWindow.isDestroyed()){
   consoleWindow=secureWindow('ui',page);workspacePage=page;
   consoleWindow.on('close',e=>{if(!quitting){e.preventDefault();consoleWindow.hide();}});
  }else if(workspacePage!==page){
   await consoleWindow.webContents.executeJavaScript('globalThis.pfDesktopBeforeNavigate?.()');
   const owner=consoleWindow.webContents.id;
   await files?.closeOwner(owner);
   await consoleWindow.loadURL('app://pokefleet/'+page);workspacePage=page;
  }
  consoleWindow.show();consoleWindow.focus();
 };
 const request=navigation.then(run);navigation=request.catch(error=>{console.error('Workspace navigation failed:',error.message);});return request;
}
function showConsole(){return showWorkspace();}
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
 if(quitBusy||closingForUpdate)return;quitBusy=true;
 try{
 const answer=await dialog.showMessageBox({type:'question',buttons:['取消','停止任务并退出','保存断点并退出'],defaultId:0,cancelId:0,
  message:'退出 PokeFleet Desktop',detail:'关闭窗口会继续后台运行。退出程序后无法再调度或监控；保存断点退出时，服务端已派任务可能继续运行。'});
 if(answer.response===0)return;
 if(answer.response===1){closingForCleanup=true;showConsole();await stopAndWait(sendEngine);}
 quitting=true;app.quit();
 }catch(e){dialog.showErrorBox('尚未退出',e.message);}
 finally{quitBusy=false;closingForCleanup=false;}
}
if(!TEST_MODE&&!app.requestSingleInstanceLock())app.quit();else {
 app.on('second-instance',()=>{if(store)showConsole();});
 app.whenReady().then(async()=>{
  if(!TEST_MODE&&(!safeStorage.isEncryptionAvailable()||(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text')))throw new Error('系统凭据加密不可用，无法安全保存登录信息。请先启用系统钥匙串/凭据存储。');
  const crypto=TEST_MODE?{encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}:safeStorage;
  store=new ProfileStore(path.join(app.getPath('userData'),'pokefleet.sqlite'),crypto);
  oauth=new GoogleOAuth(store,url=>shell.openExternal(url));backup=new LocalBackup(store);
  files=new DesktopFiles(dialog,()=>store.get(PROFILE,'desktop','identity').identity);
  const portable=await import(pathToFileURL(path.join(root,'core/lib/portable_settings.js')).href);
  const ses=require('electron').session.fromPartition('persist:profile-'+PROFILE);
  ses.setPermissionRequestHandler((wc,permission,cb)=>cb(!!contexts.has(wc.id)&&['clipboard-read','clipboard-sanitized-write','fileSystem','persistent-storage'].includes(permission)));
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
  async function assertUpdateIdle(){
   const capture=await sendEngine({cmd:'getInventoryOverview'});if(!capture.ok)throw new Error(capture.error||'无法确认库存采集状态');
   const data=store.get(PROFILE,'local',['pokefleet_fleet','pokefleet_jobs']);
   idleForUpdate({fleet:data.pokefleet_fleet,jobs:data.pokefleet_jobs,capture:capture.data,requests:network.active.size+pending.size});
  }
  function releaseUpdate(){if(!closingForUpdate)return;closingForUpdate=false;quitting=false;if(ready)scheduler.enable(PROFILE);}
  const fakeUpdates=TEST_MODE&&process.env.POKEFLEET_FAKE_UPDATES==='1';
  const updateConfig=require('../package.json').pokefleetUpdates??{};
  updates=new UpdateService({updater:fakeUpdates?new (require('../test/fake-updater.cjs'))():TEST_MODE?null:process.platform==='darwin'&&updateConfig.macSigned!==true?new DmgUpdater():require('electron-updater').autoUpdater,packaged:fakeUpdates||app.isPackaged,platform:process.platform,
   config:fakeUpdates?{repository:'qa/releases',macSigned:process.env.POKEFLEET_FAKE_DMG!=='1'}:updateConfig,version:app.getVersion(),logFile:path.join(app.getPath('userData'),'logs','updater.log'),
   openInstaller:async file=>{
    if(!file||path.extname(file).toLowerCase()!=='.dmg'||!fs.existsSync(file))throw new Error('下载的 DMG 已被移动或删除，请重新检查下载。');
    const error=await shell.openPath(file);if(error)throw new Error(error);
   },
   prepareInstall:async()=>{
    if(quitBusy||closingForCleanup||!ready)throw new Error('后台尚未就绪或正在退出，请稍后再试。');
    await assertUpdateIdle();
    const answer=await dialog.showMessageBox({type:'question',buttons:['稍后','重启安装'],defaultId:0,cancelId:0,message:'重启安装 PokeFleet 更新？',detail:'请先停止任务并完成收队。软件将检查运行状态，确认空闲后安装；本机配置和仓库继续保留。'});
    if(answer.response!==1)return false;
    if(quitBusy||closingForCleanup||!ready)throw new Error('后台状态已变化，请稍后再试。');
    closingForUpdate=true;scheduler.profiles.delete(PROFILE);
    // Freeze new work before checking final local state; never replay mutations.
    await assertUpdateIdle();
   },releaseInstall:releaseUpdate,beginInstall:()=>{quitting=true;}});
  updates.on('change',state=>{for(const [id,ctx] of contexts)if(ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'desktop',args:[{type:'update',state}]});});
  ipcMain.handle('pf:call',async(e,{method,args={}})=>{
   const c=verify(e),p=c.profile;
   if(method.startsWith('update.')){
    if(c.role!=='ui')throw new Error('请从桌面设置操作软件更新');
    if(method==='update.status')return updates.snapshot();
    if(method==='update.check')return updates.check();
    if(method==='update.download')return updates.download();
    if(method==='update.install')return updates.install();
    if(method==='update.open')return updates.openDownloaded();
    throw new Error('Unknown update method');
   }
   if(closingForUpdate&&(method==='fetch'||(c.role==='ui'&&!['desktop.status','platform','storage.get','open'].includes(method))))throw new Error('正在准备安装更新，请稍候。');

   if(['storage.get','storage.set','storage.remove'].includes(method)){if(!['local','session'].includes(args.area))throw new Error('Invalid storage area');
    const result=method==='storage.get'?store.get(p,args.area,args.keys):method==='storage.set'?store.set(p,args.area,args.values):store.remove(p,args.area,args.keys);
    if(method==='storage.set'&&args.area==='local'&&Object.keys(args.values).some(k=>portable.PORTABLE_KEYS.includes(k))){clearTimeout(backupTimer);backupTimer=setTimeout(()=>backup.settings(p,portable.exportPortableSettings(store.get(p,'local',portable.PORTABLE_KEYS))).catch(()=>{}),2000);}
    return result;}
   if(method.startsWith('alarm.')){if(c.role!=='engine')throw new Error('Only engine schedules work');
    if(method==='alarm.create')return scheduler.create(p,args.name,args.info);if(method==='alarm.clear')return scheduler.clear(p,args.name);if(method==='alarm.get')return scheduler.get(p,args.name);return scheduler.all(p);}
   if(method==='platform')return {os:process.platform,arch:process.arch};
   if(method==='ready'){if(c.role!=='engine')throw new Error('Only engine');ready=true;scheduler.enable(p);engine.webContents.send('pf:event',{name:'startup'});return true;}
   if(method==='message'){
    if(c.role==='engine'){for(const [id,ctx] of contexts)if(ctx.profile===p&&ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'message',args:[args]});return;}
    if(closingForCleanup&&!['getState','getFleet','getInventoryOverview'].includes(args.cmd))throw new Error('正在收队准备退出，请等待完成');
    return sendEngine(args,{url:c.url});
   }
   if(method==='fetch'){
    if(closingForCleanup&&new URL(args.url).hostname==='play.livepokemap.com'&&!['GET','HEAD'].includes(String(args.method).toUpperCase())&&!/\/session\/(deactivate|untether)$|\/automation\/tasks\/[^/]+\/stop$/.test(new URL(args.url).pathname))throw new Error('程序正在收队退出，已暂停新操作');
    const login=new URL(args.url).pathname==='/api/auth/login'&&new URL(args.url).hostname==='play.livepokemap.com';
    const bodyText=login?(typeof args.body==='string'?args.body:new TextDecoder().decode(args.body)):null;
    const username=login?String(JSON.parse(bodyText||'{}').username??'').trim().toLowerCase():null;
    const bound=store.get(p,'desktop','identity').identity;
    if(login&&bound&&username!==bound)throw new Error('当前桌面空间已绑定另一个 LPM 账号，请使用对应账号登录，避免混合仓库数据');
    const r=await network.request(c.owner,c.role,args);
    if(login&&r.status>=200&&r.status<300&&username)store.set(p,'desktop',{identity:username});
    return r;
   }
   if(method==='open'){if(args.page==='console')return showConsole();if(args.page==='settings')return showWorkspace('desktop.html');
    return openURL(args.url??'app://pokefleet/core/inventory/dashboard.html');}
   if(method==='oauth'){
    if(c.role!=='engine')throw new Error('请从仓库中心连接 Google Drive');
    const u=new URL(args.url);if(u.origin!=='https://accounts.google.com'||u.searchParams.get('scope')!==SCOPE)throw new Error('无效的 Google 授权请求');
    const token=await oauth.token(p,u.searchParams.get('client_id'),args.interactive);
    return 'http://127.0.0.1/drive#'+new URLSearchParams({state:u.searchParams.get('state'),access_token:token.access_token,expires_in:String(Math.max(1,Math.floor((token.expiresAt-Date.now())/1000))),scope:SCOPE}).toString();
   }
   if(method==='desktop.status')return {version:app.getVersion(),core:coreVersion,dataPath:app.getPath('userData'),ready,profile:p,
    identity:store.get(p,'desktop','identity').identity??'',backup:backup.config(p),backupFolder:await backup.folder(p).catch(()=>null),hasGoogleSecret:!!store.get(p,'desktop','googleClientSecret').googleClientSecret};
   if(method==='google.secret'){store.set(p,'desktop',{googleClientSecret:String(args.value??'')});store.remove(p,'desktop','googleToken');store.remove(p,'session','pokefleet_drive_token_v1');return true;}
   if(method==='backup.choose'){const r=await dialog.showOpenDialog({title:'选择本地 / WPS / Google Drive 同步文件夹',properties:['openDirectory','createDirectory']});if(r.canceled)return false;await backup.configure(p,r.filePaths[0]);await backup.settings(p,portable.exportPortableSettings(store.get(p,'local',portable.PORTABLE_KEYS)));return true;}
   if(method==='backup.disable'){await backup.configure(p,null);return true;}
   if(method==='backup.snapshot')return backup.snapshot(p,args);
   if(method.startsWith('files.')){
    if(c.role!=='ui'||!c.url.startsWith('app://pokefleet/core/inventory/dashboard.html'))throw new Error('请从仓库备份页面操作');
    if(method==='files.restoreChoose')return files.chooseRestore(c.owner);
    if(method==='files.restoreRead')return files.read(c.owner,args.id,args.name);
    if(method==='files.restoreRelease')return files.release(c.owner,args.id);
    if(method==='files.archiveChoose')return files.chooseArchive(c.owner,args.name);
    if(method==='files.archiveWrite')return files.write(c.owner,args.id,args.bytes);
    if(method==='files.archiveFinish')return files.finish(c.owner,args.id,args.abort);
   }
   if(method==='settings.export'||method==='settings.import'){
    if(method==='settings.export'){const value=portable.exportPortableSettings(store.get(p,'local',portable.PORTABLE_KEYS));
     const r=await dialog.showSaveDialog({title:'导出桌面配置',defaultPath:'PokeFleetSettings.json',filters:[{name:'PokeFleet 配置',extensions:['json']}]});
     if(r.canceled)return false;await atomicJSON(r.filePath,value);return true;}
    const f=store.get(p,'local','pokefleet_fleet').pokefleet_fleet,jobs=store.get(p,'local','pokefleet_jobs').pokefleet_jobs??[];
    if((f&&(['running','waiting'].includes(f.state)||(f.state==='stopped'&&!f.teardownDone)))||Object.values(jobs).some(j=>['running','waiting'].includes(j.state)))throw new Error('请先停止所有轮换和作业后导入配置');
    const r=await dialog.showOpenDialog({title:'导入插件/桌面配置',properties:['openFile'],filters:[{name:'PokeFleet 配置',extensions:['json']}]});if(r.canceled)return false;
    const st=await fs.promises.stat(r.filePaths[0]);if(st.size>32*1024*1024)throw new Error('配置文件超过 32MB；库存请从仓库恢复 ZIP');
    const values=portable.importPortableSettings(JSON.parse(await fs.promises.readFile(r.filePaths[0],'utf8')));
    store.set(p,'local',values);scheduler.profiles.delete(p);ready=false;failPending();engine.destroy();startEngine();
    for(let i=0;i<100&&!ready;i++)await new Promise(r=>setTimeout(r,100));
    for(const w of BrowserWindow.getAllWindows())if(contexts.get(w.webContents.id)?.role==='ui'&&w!==BrowserWindow.fromWebContents(e.sender))w.reload();
    return {count:Object.keys(values).length};
   }
   throw new Error('Unknown desktop method');
  });
  ipcMain.on('pf:response',(e,{id,value})=>{try{if(verify(e).role!=='engine')return;const p=pending.get(id);if(p){pending.delete(id);clearTimeout(p.timer);p.resolve(value);}}catch{}});
  ipcMain.on('pf:abort',(e,id)=>{try{verify(e);network.abort(e.sender.id,id);}catch{}});
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'PokeFleet',submenu:[{label:'控制台',click:showConsole},{label:'仓库中心',click:()=>showWorkspace('core/inventory/dashboard.html')},{label:'桌面设置与迁移',click:()=>showWorkspace('desktop.html')},{type:'separator'},{label:'退出…',click:()=>quitSafely()}]},{role:'editMenu'},{role:'viewMenu'},{role:'windowMenu'}]));
  if(!TEST_MODE){tray=new Tray(nativeImage.createFromPath(path.join(root,'core/icons/icon128.png')).resize({width:20,height:20}));tray.setToolTip('PokeFleet Desktop');tray.setContextMenu(Menu.buildFromTemplate([{label:'打开控制台',click:showConsole},{label:'仓库中心',click:()=>showWorkspace('core/inventory/dashboard.html')},{label:'退出…',click:()=>quitSafely()}]));tray.on('double-click',showConsole);}
  startEngine();await showConsole();updates.start();
  if(TEST_MODE)global.__pfTest={sendEngine,store,showConsole,getEngine:()=>engine,getConsole:()=>consoleWindow,
    quit:()=>{quitting=true;app.quit();},crash:()=>engine.webContents.forcefullyCrashRenderer()};
 }).catch(e=>{console.error('PokeFleet startup failed:',e);if(!TEST_MODE)dialog.showErrorBox('PokeFleet 启动失败',e.message);quitting=true;app.quit();});
 app.on('activate',()=>{if(store)showConsole();});
 app.on('window-all-closed',()=>{});
 app.on('before-quit',e=>{if(!quitting){e.preventDefault();void quitSafely();}});
 app.on('will-quit',()=>{updates?.stop();scheduler?.stop();if(blocker!=null)powerSaveBlocker.stop(blocker);store?.close();});
}
