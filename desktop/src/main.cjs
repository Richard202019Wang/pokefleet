'use strict';
const {app,BrowserWindow,ipcMain,protocol,net,Menu,dialog,shell,safeStorage,powerSaveBlocker,Tray,nativeImage}=require('electron');
const fs=require('node:fs');const path=require('node:path');const {pathToFileURL}=require('node:url');
const {sameDocumentSource}=require('./ipc-source.cjs');
const {Profiles,scopedStorage}=require('./profiles.cjs');
const {ProfileStore}=require('./store.cjs');const {DurableScheduler}=require('./scheduler.cjs');const {NetworkGateway}=require('./network.cjs');
const {GoogleOAuth,SCOPE}=require('./oauth.cjs');const {LocalBackup,atomicJSON}=require('./backup.cjs');
const {stopAndWait}=require('./shutdown.cjs');
const {DesktopFiles}=require('./files.cjs');
const {EmergencyStop}=require('./emergency.cjs');
const {UpdateService,idleForUpdate}=require('./updater.cjs');
const {DmgUpdater}=require('./dmg-updater.cjs');
const {stalledReason,restartAllowance}=require('./engine-watchdog.cjs');
const {LpmBrowser}=require('./lpm-browser.cjs');
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
const root=path.resolve(__dirname,'..');const PROFILE='primary';
const coreVersion=JSON.parse(fs.readFileSync(path.join(root,'core','manifest.json'),'utf8')).version;
const TEST_MODE=!app.isPackaged&&process.env.POKEFLEET_TEST_MODE==='1';
app.setName('PokeFleet Desktop');
if(TEST_MODE&&process.env.POKEFLEET_TEST_DATA)app.setPath('userData',process.env.POKEFLEET_TEST_DATA);
let store,profiles,scheduler,consoleWindow,lpm,quitting=false,blocker,oauth,backup,tray,quitBusy=false,closingForCleanup=false,closingForUpdate=false,files,updates,emergency,navigation=Promise.resolve(),workspacePage;
const inventoryWindows=new Map();
const contexts=new Map(),pending=new Map(),engines=new Map(),backupTimers=new Map();let sequence=0;
const selectedGroups=new Map(),removingProfiles=new Set(),overviewTargets=new Map();
const allReady=()=>[...engines.values()].every(entry=>entry.ready);
const network=new NetworkGateway();
const {createBatchOverviewCache}=require('./batch-overview-cache.cjs');
const batchOverview=createBatchOverviewCache(async(profile,kinds)=>{
 const result=await sendEngine({cmd:'overviewActivities',kinds},undefined,profile,7000);
 if(!result?.ok)throw Error(result?.error||'任务引擎未响应');
 return result.data;
});
if(TEST_MODE&&process.env.POKEFLEET_FAKE_API){network.fetcher=require('../test/fake-api.cjs').fetch;}
function sendEngine(message,sender,profile=profiles?.active??PROFILE,timeoutMs=300000) {
 const entry=engines.get(profile),engine=entry?.window;
 if(!engine||engine.isDestroyed()||!entry.ready)return Promise.resolve({ok:false,error:'任务引擎正在启动，请稍后重试'});
 sender??={url:profiles.origin(profile)+'/desktop.html'};
 const id=++sequence;
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('引擎请求超时；请检查日志，勿重复提交扣糖等操作'));},timeoutMs);
 pending.set(id,{resolve,reject,timer,profile});engine.webContents.send('pf:command',{id,message,sender});});
}
function failPending(profile){for(const [id,p] of pending)if(p.profile===profile){clearTimeout(p.timer);p.reject(new Error('此 LPM 引擎已重启，请查看断点恢复状态'));pending.delete(id);}}
function secureWindow(role,page,show=true,profile=profiles.active) {
 const w=new BrowserWindow({width:1400,height:940,minWidth:840,minHeight:600,show,title:'PokeFleet Desktop',
  webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:!TEST_MODE,webSecurity:true,backgroundThrottling:false,partition:'persist:profile-'+PROFILE}});
 contexts.set(w.webContents.id,{profile,role});
 w.webContents.on('did-start-navigation',(_e,_url,inPlace,isMainFrame)=>{if(w===consoleWindow&&isMainFrame&&!inPlace)lpm?.detach();});
 w.webContents.on('render-process-gone',()=>{if(w===consoleWindow)lpm?.detach();});
 w.webContents.setWindowOpenHandler(({url})=>{openURL(url,contexts.get(w.webContents.id)?.profile);return {action:'deny'};});
 w.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith(profiles.origin(contexts.get(w.webContents.id).profile)+'/')){e.preventDefault();openURL(url,contexts.get(w.webContents.id).profile);}});
 w.webContents.on('will-redirect',(e,url)=>{if(!url.startsWith(profiles.origin(contexts.get(w.webContents.id).profile)+'/'))e.preventDefault();});
 const owner=w.webContents.id;w.on('closed',()=>{contexts.delete(owner);network.abortOwner(owner);void files?.closeOwner(owner);});
 w.loadURL(profiles.origin(profile)+'/'+page);return w;
}
function openURL(url,profile=profiles.active) {
 const u=new URL(url);
 if(u.protocol==='app:'&&u.host===profiles.get(profile).host){if(u.pathname==='/core/inventory/dashboard.html'||u.pathname==='/core/rename/index.html'||u.pathname==='/desktop.html'||u.pathname==='/activities.html')return showWorkspace(u.pathname.slice(1)+u.search+u.hash,profile);return;}
 if(u.protocol==='https:')shell.openExternal(url);
}
function showWorkspace(page='core/popup/popup.html',profile=profiles.active,group=selectedGroups.get(profile)??'default'){
 const run=async()=>{
  profiles.get(profile);
  if(!engines.has(profile))startEngine(profile);
  const url=new URL(profiles.origin(profile)+'/'+page);
  if(group!=='default')url.searchParams.set('group',group);
  const target=url.href;
  if(!consoleWindow||consoleWindow.isDestroyed()){
   consoleWindow=secureWindow('ui',url.pathname.slice(1)+url.search+url.hash,true,profile);workspacePage=target;
   consoleWindow.on('close',e=>{if(!quitting){e.preventDefault();consoleWindow.hide();}});
  }else if(workspacePage!==target){
   if(!removingProfiles.has(contexts.get(consoleWindow.webContents.id)?.profile))await consoleWindow.webContents.executeJavaScript('globalThis.pfDesktopBeforeNavigate?.()');
   lpm?.detach();
   const owner=consoleWindow.webContents.id;
   await files?.closeOwner(owner);network.abortOwner(owner);
   contexts.set(owner,{profile,role:'ui'});
   await consoleWindow.loadURL(target);workspacePage=target;
  }
  profiles.select(profile);selectedGroups.set(profile,group);store.set(profile,'desktop',{selectedGroup:group,workspacePage:url.pathname.slice(1)+url.search+url.hash});
  if(!engines.has(profile))startEngine(profile);
  consoleWindow.show();consoleWindow.focus();
 };
 const request=navigation.then(run);navigation=request.catch(error=>{console.error('Workspace navigation failed:',error.message);});return request;
}
function showInventoryWindow(profile){
 profiles.get(profile);
 let w=inventoryWindows.get(profile);
 if(!w||w.isDestroyed()){
  w=secureWindow('ui','core/inventory/dashboard.html?detached=inventory',true,profile);
  inventoryWindows.set(profile,w);
  w.on('closed',()=>{if(inventoryWindows.get(profile)===w)inventoryWindows.delete(profile);});
 }
 w.setTitle('PokeFleet 仓库 · '+profiles.get(profile).name);
 if(w.isMinimized())w.restore();w.show();w.focus();
}
function showConsole(){return showWorkspace();}
function restoreConsole(){
 if(consoleWindow&&!consoleWindow.isDestroyed()){
  if(consoleWindow.isMinimized())consoleWindow.restore();
  consoleWindow.show();consoleWindow.focus();return Promise.resolve();
 }
 const saved=store.get(profiles.active,'desktop').workspacePage;
 const allowed=/^(core\/(popup\/popup|inventory\/dashboard|rename\/index)\.html|(?:desktop|activities)\.html)([?#].*)?$/;
 return showWorkspace(typeof saved==='string'&&allowed.test(saved)?saved:'core/popup/popup.html');
}
function restartEngine(profile,entry,reason){
 if(removingProfiles.has(profile)||!profiles.rows.some(r=>r.id===profile)||quitting||closingForUpdate||closingForCleanup||engines.get(profile)!==entry||entry.restarting)return;
 entry.restarting=true;entry.ready=false;scheduler.profiles.delete(profile);failPending(profile);
 const allowance=restartAllowance(entry.restartHistory??[]);entry.restartHistory=allowance.history;
 const owner=entry.window.webContents.id;
 network.abortOwner(owner);entry.window.destroy();
 // The old renderer cannot write anymore. Preserve all task intents and manual stops.
 const data=store.get(profile,'local');
 for(const [key,fleet] of Object.entries(data)){
  if((key==='pokefleet_fleet'||/^pokefleet_fleet_group_g_[a-f0-9]{32}$/.test(key))&&fleet&&!['done','error','stopped'].includes(fleet.state)){
   store.set(profile,'local',{[key]:{...fleet,sessionCheckedAt:0,sessionRecovery:fleet.sessionRecovery??{startedAt:Date.now(),lastProgressAt:Date.now(),seen:[],attempts:{}},message:'任务引擎已重启：'+reason+'；复核原批账号与任务后继续'}});
  }
 }
 fs.mkdirSync(path.join(app.getPath('userData'),'logs'),{recursive:true});
 fs.appendFileSync(path.join(app.getPath('userData'),'logs','engine-recovery.log'),JSON.stringify({at:new Date().toISOString(),profile,reason,restart:allowance.allowed})+'\n');
 if(allowance.allowed)setTimeout(()=>{if(!quitting)startEngine(profile);},3000);
 else dialog.showErrorBox('任务引擎已暂停',profiles.get(profile).name+' 在 20 分钟内连续异常 3 次，已停止重启。断点已保存，其他 LPM 继续运行。请重新打开软件后检查此空间。');
}
function startEngine(profile=profiles.active){
 const previous=engines.get(profile);const entry={ready:false,restartHistory:previous?.restartHistory??[],lastHeartbeat:Date.now(),work:new Map()};
 scheduler?.profiles.delete(profile);
 const engine=secureWindow('engine','engine.html',false,profile);entry.window=engine;engines.set(profile,entry);
 engine.webContents.on('render-process-gone',()=>restartEngine(profile,entry,'后台进程退出'));
}
function verify(event,source) {
 const ctx=contexts.get(event.sender.id),url=event.senderFrame?.url;
 if(!ctx||event.senderFrame!==event.sender.mainFrame||!url?.startsWith(profiles.origin(ctx.profile)+'/')||(source&&!sameDocumentSource(source,url)))throw new Error('拒绝过期页面或未授权的桌面调用');
 return {...ctx,url,group:new URL(url).searchParams.get('group')??'default',owner:event.sender.id};
}
async function quitSafely(){
 if(quitBusy||closingForUpdate)return;quitBusy=true;
 try{
 const answer=await dialog.showMessageBox({type:'question',buttons:['取消','停止任务并退出','保存断点并退出'],defaultId:0,cancelId:0,
  message:'退出 PokeFleet Desktop',detail:'关闭窗口会继续后台运行。退出程序后无法再调度或监控；保存断点退出时，服务端已派任务可能继续运行。'});
 if(answer.response===0)return;
 if(answer.response===1){closingForCleanup=true;showConsole();for(const profile of engines.keys())await stopAndWait(message=>sendEngine(message,undefined,profile),{allGroups:true});}
 quitting=true;app.quit();
 }catch(e){dialog.showErrorBox('尚未退出',e.message);}
 finally{quitBusy=false;closingForCleanup=false;}
}
if(!TEST_MODE&&!app.requestSingleInstanceLock())app.quit();else {
 app.on('second-instance',()=>{if(store)restoreConsole();});
 app.whenReady().then(async()=>{
  const activityFeed=require('./activity-feed.cjs').createFeed({
   file:path.join(app.getPath('userData'),'activity-feed-v1.json'),
   fetchText:async url=>{
    const response=await net.fetch(url,{credentials:'omit',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('HTTP '+response.status);
    return response.text();
   }
  });
  const updateActivities=()=>activityFeed.refresh().catch(()=>{});
  setTimeout(updateActivities,30000).unref();
  setInterval(updateActivities,600000).unref();
  if(!TEST_MODE&&(!safeStorage.isEncryptionAvailable()||(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text')))throw new Error('系统凭据加密不可用，无法安全保存登录信息。请先启用系统钥匙串/凭据存储。');
  const crypto=TEST_MODE?{encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}:safeStorage;
  store=new ProfileStore(path.join(app.getPath('userData'),'pokefleet.sqlite'),crypto);
  profiles=new Profiles(store);
  emergency=new EmergencyStop({store,targets:()=>profiles.rows.filter(r=>profiles.identity(r.id)).map(r=>({id:r.id,name:r.name})),abort:()=>{for(const [owner,c] of contexts)if(c.role==='engine')network.abortOwner(owner);},send:(id,message)=>sendEngine(message,undefined,id,message.cmd==='disconnectAllStart'?8000:message.force===true?2500:45000)});
  lpm=new LpmBrowser({electron:require('electron'),store,profiles,getWindow:()=>consoleWindow,
   notify:(profile,state)=>{if(consoleWindow&&!consoleWindow.isDestroyed()&&contexts.get(consoleWindow.webContents.id)?.profile===profile)consoleWindow.webContents.send('pf:event',{name:'desktop',args:[{type:'lpm',state}]});},
   testPage:TEST_MODE&&process.env.POKEFLEET_FAKE_LPM==='1'?require('../test/fake-lpm.cjs').page:undefined});
  for(const row of profiles.rows){const id=store.get(row.id,'desktop','selectedGroup').selectedGroup;const catalog=store.get(row.id,'local','pokefleet_groups_v1').pokefleet_groups_v1??[];selectedGroups.set(row.id,catalog.some(g=>g.id===id)?id:'default');}
  oauth=new GoogleOAuth(store,url=>shell.openExternal(url));backup=new LocalBackup(store);
  files=new DesktopFiles(dialog,owner=>profiles.identity(contexts.get(owner)?.profile));
  const portable=await import(pathToFileURL(path.join(root,'core/lib/portable_settings.js')).href);
  const {projectWorkspace,overviewKeys,projectCurrentRun,runOverviewKeys}=await import(pathToFileURL(path.join(root,'core/lib/overview_projection.js')).href);
  const ses=require('electron').session.fromPartition('persist:profile-'+PROFILE);
  ses.setPermissionRequestHandler((wc,permission,cb)=>cb(!!contexts.has(wc.id)&&['clipboard-read','clipboard-sanitized-write','fileSystem','persistent-storage'].includes(permission)));
  await ses.protocol.handle('app',async request=>{
   const u=new URL(request.url);const rel=decodeURIComponent(u.pathname);const base=rel.startsWith('/core/')?root:__dirname;
   const file=path.resolve(base,'.'+rel);
   if(!profiles.fromHost(u.host)||!(file.startsWith(base+path.sep))||!fs.existsSync(file)||!fs.statSync(file).isFile())return new Response('Not found',{status:404});
   const response=await net.fetch(pathToFileURL(file).href);
   const headers=new Headers(response.headers);headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'");
   return new Response(response.body,{status:response.status,headers});
  });
  scheduler=new DurableScheduler(store,async(profile,alarm)=>{const entry=engines.get(profile);if(!entry?.ready)return;entry.window.webContents.send('pf:event',{name:'alarm',args:[alarm]});});
  const engineWatchdog=setInterval(()=>{if(quitting||closingForUpdate||closingForCleanup)return;for(const [profile,entry]of engines){if(entry.restarting)continue;const reason=stalledReason(entry,store.get(profile,'local',Array.from(entry.work??[]).filter(([,lease])=>lease.busy && Date.now()-lease.at>360000).map(([key])=>key)));if(reason)restartEngine(profile,entry,reason);}},15000);
  engineWatchdog.unref();
  scheduler.start();blocker=powerSaveBlocker.start('prevent-app-suspension');
  async function assertUpdateIdle(){
   // Check every saved worker before incidental UI reads or capture polling.
   for(const profile of engines.keys()){
    const data=store.get(profile,'local');
    const fleets=Object.entries(data).filter(([key])=>key==='pokefleet_fleet'||/^pokefleet_fleet_group_g_[a-f0-9]{32}$/.test(key)).map(([,value])=>value);
    for(const fleet of fleets.length?fleets:[null])idleForUpdate({fleet,jobs:data.pokefleet_jobs,shopPurchase:data.pokefleet_shop_purchase_v1,healthRotation:data.pokefleet_health_rotation_v1,training:data.pokefleet_training_v1,trainingSession:data.pokefleet_training_session_v1,rename:data.pokefleet_trainer_rename_v1,renameSession:data.pokefleet_rename_session_v1,adventureTasks:data.pokefleet_adventure_tasks_v1,dailyGifts:data.pokefleet_daily_gifts_v1,dailyGiftSessions:data.pokefleet_daily_gift_sessions_v1,dailyNameJob:data.pokefleet_daily_names_job_v1,dailySession:data.pokefleet_daily_session_v1,dailyNameSessions:data.pokefleet_daily_name_sessions_v1,dailyLists:data.pokefleet_daily_interaction_v1,relayPlans:data.pokefleet_region_relay_v1});
   }
   for(const profile of engines.keys()){
    const capture=await sendEngine({cmd:'getInventoryOverview'},undefined,profile);if(!capture.ok)throw new Error(capture.error||'无法确认库存采集状态');
    idleForUpdate({capture:capture.data});
   }
   idleForUpdate({requests:network.active.size+pending.size});
  }
  function releaseUpdate(){if(!closingForUpdate)return;closingForUpdate=false;quitting=false;for(const [profile,entry] of engines)if(entry.ready)scheduler.enable(profile);}
  const fakeUpdates=TEST_MODE&&process.env.POKEFLEET_FAKE_UPDATES==='1';
  const updateConfig=require('../package.json').pokefleetUpdates??{};
  updates=new UpdateService({updater:fakeUpdates?new (require('../test/fake-updater.cjs'))():TEST_MODE?null:process.platform==='darwin'&&updateConfig.macSigned!==true?new DmgUpdater():require('electron-updater').autoUpdater,packaged:fakeUpdates||app.isPackaged,platform:fakeUpdates&&process.platform==='linux'?'win32':process.platform,
   config:fakeUpdates?{repository:'qa/releases',macSigned:process.env.POKEFLEET_FAKE_DMG!=='1'}:updateConfig,version:app.getVersion(),logFile:path.join(app.getPath('userData'),'logs','updater.log'),
   openInstaller:async file=>{
    if(!file||path.extname(file).toLowerCase()!=='.dmg'||!fs.existsSync(file))throw new Error('下载的 DMG 已被移动或删除，请重新检查下载。');
    const error=await shell.openPath(file);if(error)throw new Error(error);
   },
   prepareInstall:async()=>{
    if(quitBusy||closingForCleanup||!allReady())throw new Error('后台尚未就绪或正在退出，请稍后再试。');
    await assertUpdateIdle();
    const answer=await dialog.showMessageBox({type:'question',buttons:['稍后','重启安装'],defaultId:0,cancelId:0,message:'重启安装 PokeFleet 更新？',detail:'请先停止任务并完成收队。软件将检查运行状态，确认空闲后安装；本机配置和仓库继续保留。'});
    if(answer.response!==1)return false;
    if(quitBusy||closingForCleanup||!allReady())throw new Error('后台状态已变化，请稍后再试。');
    closingForUpdate=true;scheduler.profiles.clear();
    // Freeze new work before checking final local state; never replay mutations.
    await assertUpdateIdle();
   },releaseInstall:releaseUpdate,beginInstall:()=>{quitting=true;}});
  updates.on('change',state=>{for(const [id,ctx] of contexts)if(ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'desktop',args:[{type:'update',state}]});});
  ipcMain.handle('pf:call',async(e,{method,args={},source})=>{
   const c=verify(e,source),p=c.profile;
   if(removingProfiles.has(p)&&!['storage.get','engine.heartbeat','engine.progress'].includes(method))throw Error('此空间正在处理账号，请稍后');
   if(method==='activities.list' || method==='activities.article'){
    if(c.role!=='ui'||new URL(c.url).pathname!=='/activities.html')throw Error('请在活动资讯页使用');
    return method==='activities.list'?activityFeed.refresh(args.refresh===true):activityFeed.article(String(args.id),args.source);
   }
   if(method.startsWith('appearance.')){
    if(c.role!=='ui')throw new Error('外观设置仅供界面使用');
    const interfacePrefs=()=>({density:store.get('_app','desktop','density').density??'comfortable',motion:store.get('_app','desktop','motion').motion??'normal'});
    if(method==='appearance.preferences'){
      const values={...interfacePrefs(),...args};if(!['comfortable','compact'].includes(values.density)||!['normal','reduce'].includes(values.motion))throw Error('无效的界面设置');
      const prefs={density:values.density,motion:values.motion};store.set('_app','desktop',prefs);
      for(const [id,ctx]of contexts)if(ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'desktop',args:[{type:'interface-preferences',...prefs}]});
      return prefs;
    }
    if(method==='appearance.get')return {...interfacePrefs(),mode:store.get('_app','desktop','appearance').appearance??store.get(p,'local','pokefleet_theme').pokefleet_theme??'system'};
    if(method!=='appearance.set'||!['system','light','dark'].includes(args.mode))throw new Error('无效的外观模式');
    store.set('_app','desktop',{appearance:args.mode});
    for(const [id,ctx]of contexts)if(ctx.role==='ui')require('electron').webContents.fromId(id)?.send('pf:event',{name:'desktop',args:[{type:'appearance',mode:args.mode}]});
    return {mode:args.mode};
   }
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

   if(method.startsWith('lpm.')){
    if(c.role!=='ui'||e.sender!==consoleWindow?.webContents)throw new Error('请从主窗口打开 LPM');
    if(method==='lpm.status')return lpm.state(p);
    if(method==='lpm.mode')return lpm.mode(p,args.mode);
    if(method==='lpm.layout')return lpm.layout(p,c.owner,args);
    if(method==='lpm.action')return lpm.action(p,args.action);
    if(method==='lpm.auto')return lpm.automatic(p,args.value);
    throw new Error('Unknown LPM method');
   }

   if(['storage.get','storage.set','storage.remove'].includes(method)){if(!['local','session'].includes(args.area))throw new Error('Invalid storage area');
    const result=c.role==='ui'&&args.area==='local'?scopedStorage(store,p,args.area,c.group,method,args):method==='storage.get'?store.get(p,args.area,args.keys):method==='storage.set'?store.set(p,args.area,args.values):store.remove(p,args.area,args.keys);
    if(args.area==='local'&&method!=='storage.get')batchOverview.invalidate(engines.get(p),method==='storage.set'?Object.keys(args.values):[args.keys].flat());
    if(method==='storage.set'&&args.area==='local'&&Object.keys(args.values).some(k=>portable.isPortableKey(k))&&backup.config(p).directory){clearTimeout(backupTimers.get(p));backupTimers.set(p,setTimeout(()=>backup.settings(p,portable.exportPortableSettings(store.getMatching(p,'local',portable.isPortableKey))).catch(()=>{}),2000));}
    return result;}
   if(method.startsWith('alarm.')){if(c.role!=='engine')throw new Error('Only engine schedules work');
    if(method==='alarm.create')return scheduler.create(p,args.name,args.info);if(method==='alarm.clear')return scheduler.clear(p,args.name);if(method==='alarm.get')return scheduler.get(p,args.name);return scheduler.all(p);}
   if(method.startsWith('profiles.')||method==='groups.select'){
    if(c.role!=='ui')throw new Error('请从左侧工作空间管理账号');
    if(method==='profiles.create'){const row=profiles.create(args.name);startEngine(row.id);return row;}
    if(method==='profiles.logout'){
     if(e.sender!==consoleWindow?.webContents)throw Error('请从主窗口管理账号');
     if(emergency.state().held)throw Error('请先完成紧急停止核对，再退出登录');
     const id=p;
     const assertIdle=()=>{
      require('./profile_removal.cjs').assertRemovable(store.get(id,'local'),{
       loginPending:[...profiles.logins.values()].some(r=>r.id===id),
       requests:[...network.active.keys()].filter(k=>[...contexts].some(([owner,ctx])=>ctx.profile===id&&k.startsWith(owner+':'))).length+[...pending.values()].filter(r=>r.profile===id).length
      });
      if((store.get(id,'local','pokefleet_reservations_v2').pokefleet_reservations_v2?.items??[]).some(r=>['running','launching','preempting'].includes(r.status)))throw Error('请先停止正在执行的预约并完成收队');
     };
     // Retry cleanup only for rotations the user already stopped.
     const stoppedRows=Object.entries(store.get(id,'local')).filter(([key,f])=>(key==='pokefleet_fleet'||/^pokefleet_fleet_group_g_[a-f0-9]{32}$/.test(key))&&f?.state==='stopped'&&!f.teardownDone&&!f.stopCleanup?.done);
     for(const [key] of stoppedRows){
      const groupId=key==='pokefleet_fleet'?'default':key.slice('pokefleet_fleet_group_'.length);
      const result=await sendEngine({cmd:'stopFleetGroup',id:groupId},undefined,id);
      if(!result.ok)throw Error('退出登录前重试收队失败：'+result.error);
     }
     for(let attempt=0;attempt<20&&stoppedRows.length;attempt++){
      const latest=store.get(id,'local');
      if(stoppedRows.every(([key])=>!latest[key]||latest[key].state==='done'||latest[key].teardownDone||latest[key].stopCleanup?.done))break;
      await new Promise(resolve=>setTimeout(resolve,500));
     }
     assertIdle();
     const answer=await dialog.showMessageBox(consoleWindow,{type:'question',buttons:['取消','Logout'],defaultId:0,cancelId:0,
      message:'退出当前 LPM 登录？',detail:'清除本机登录及自动登录凭据，同时退出内嵌 LPM 网页。保留此空间的账号绑定、配置、预设和仓库；预约将暂停。此操作不会给服务端游戏账号下号。'});
     if(answer.response!==1)return {cancelled:true};
     if(removingProfiles.has(id))throw Error('此空间正在处理');
     removingProfiles.add(id);scheduler.profiles.delete(id);
     let stopped=false;
     try{
      assertIdle();
      const entry=engines.get(id);
      if(!entry?.ready)throw Error('后台尚未就绪，无法确认任务状态，请稍后再试');
      const result=await sendEngine({cmd:'getInventoryOverview'},undefined,id);
      if(!result.ok)throw Error('无法确认仓库采集状态，请重试');
      idleForUpdate({capture:result.data});assertIdle();
      entry.restarting=true;entry.ready=false;engines.delete(id);
      network.abortOwner(entry.window.webContents.id);entry.window.destroy();stopped=true;
      require('./profile_logout.cjs').clearProfileLogin(store,id);
      const inventory=inventoryWindows.get(id);if(inventory&&!inventory.isDestroyed())inventory.destroy();inventoryWindows.delete(id);
      lpm.remove(id);
      const ses=require('electron').session;
      await ses.fromPartition('persist:lpm-'+id).clearStorageData();
     }finally{
      removingProfiles.delete(id);
      if(stopped){startEngine(id);await showWorkspace('core/popup/popup.html',id,selectedGroups.get(id)??'default');}
      else if(engines.get(id)?.ready)scheduler.enable(id);
     }
     return {loggedOut:true};
    }
    if(method==='profiles.remove'){
     if(emergency.state().held)throw Error('紧急停止保护中，请先完成核对并解除保护，再删除空间');
     if(e.sender!==consoleWindow?.webContents)throw Error('请从主窗口管理账号空间');
     const id=args.id??p,row=profiles.get(id);
     if(profiles.rows.length<=1)throw Error('至少保留一个空间；请先添加另一个空间再删除');
     if(removingProfiles.has(id))throw Error('此空间正在处理');
     const answer=await dialog.showMessageBox(consoleWindow,{type:'warning',buttons:['取消','删除此本地空间'],defaultId:0,cancelId:0,
      message:'删除「'+row.name+'」？',detail:'绑定账号：'+(profiles.identity(id)||'未登录')+'\n将移除此空间的本机登录、配置、预约和仓库缓存。LPM网站账号及服务端游戏账号不会删除，已导出的备份保留。需要备份时请取消并先导出。'});
     if(answer.response!==1)return {cancelled:true};
     removingProfiles.add(id);scheduler.profiles.delete(id);
     try{
      const entry=engines.get(id),owners=[...contexts].filter(([,ctx])=>ctx.profile===id).map(([owner])=>owner);
      const assertIdle=()=>require('./profile_removal.cjs').assertRemovable(store.get(id,'local'),{loginPending:[...profiles.logins.values()].some(r=>r.id===id),requests:[...network.active.keys()].filter(k=>owners.some(o=>k.startsWith(o+':'))).length+[...pending.values()].filter(r=>r.profile===id).length});
      assertIdle();
      if(entry?.ready){const result=await sendEngine({cmd:'getInventoryOverview'},undefined,id);if(!result.ok)throw Error('无法确认仓库采集状态，请重试');idleForUpdate({capture:result.data});}
      assertIdle();
      if(entry){entry.restarting=true;entry.ready=false;engines.delete(id);network.abortOwner(entry.window.webContents.id);entry.window.destroy();}
      clearTimeout(backupTimers.get(id));backupTimers.delete(id);
      await Promise.allSettled([...backup.queues].filter(([key])=>key.startsWith(id+':')).map(([,work])=>work));
      const inventory=inventoryWindows.get(id);if(inventory&&!inventory.isDestroyed())inventory.destroy();inventoryWindows.delete(id);
      lpm.remove(id);
      const fallback=profiles.rows.find(r=>r.id!==id).id;
      const switchAfter=contexts.get(consoleWindow?.webContents.id)?.profile===id;
      const ses=require('electron').session;
      await ses.fromPartition('persist:profile-'+PROFILE).clearStorageData({origin:profiles.origin(id)});
      await ses.fromPartition('persist:lpm-'+id).clearStorageData();
      profiles.remove(id);store.deleteProfile(id);selectedGroups.delete(id);
      if(switchAfter)await showWorkspace('desktop.html',fallback);
      return {removed:true,id};
     }finally{removingProfiles.delete(id);if(engines.get(id)?.ready)scheduler.enable(id);}
    }
    if(method==='profiles.rename')return profiles.rename(p,args.name);
    if(method==='profiles.select')return showWorkspace('core/popup/popup.html',args.id,selectedGroups.get(args.id)??'default');
    if(method==='groups.select'){
     const result=await sendEngine({cmd:'listFleetGroups'},undefined,p);
     if(!result.ok||!result.data.groups.some(g=>g.id===args.id))throw new Error('分组不存在');
     return showWorkspace('core/popup/popup.html',p,args.id);
    }
   }
   if(method.startsWith('overview.')){
    if(c.role!=='ui')throw Error('总览仅供桌面界面使用');
    if(method==='overview.taskHub'){
     const engine=engines.get(p),details=args.details===true;
     if(!engine?.ready||closingForCleanup)throw Error('当前 LPM 任务引擎尚未就绪');
     const [reply,batches]=await Promise.all([
      sendEngine({cmd:'taskHubSummary',details,force:args.force===true},undefined,p,details?30000:10000),
      batchOverview.read(p,engine)
     ]);
     if(!reply?.ok||engines.get(p)!==engine)throw Error(reply?.error||'请刷新当前 LPM 任务状态');
     return {...reply.data,...batches};
    }
    if(method==='overview.read'){
     const now=Date.now(),current=args.scope==='current',rows=current?[{...profiles.get(p),identity:profiles.identity(p)}]:profiles.list();
     const spaces=await Promise.all(rows.map(async row=>{
       const engine=engines.get(row.id),info={...row,ready:!!engine?.ready};
       const projection=current?projectCurrentRun(store.get(row.id,'local',runOverviewKeys(c.group)),info,c.group,now)
         :projectWorkspace(store.get(row.id,'local',overviewKeys(store.get(row.id,'local','pokefleet_groups_v1').pokefleet_groups_v1)),info,now);
       return {...projection,...await batchOverview.read(row.id,engine)};
     }));
     return {at:now,scope:current?'current':'all',spaces};
    }
    if(method==='overview.target'){const target=overviewTargets.get(p);overviewTargets.delete(p);return target??null;}
    if(method==='overview.navigate'){
     const profile=String(args.profileId??p),group=String(args.groupId??'default');profiles.get(profile);
     const catalog=store.get(profile,'local','pokefleet_groups_v1').pokefleet_groups_v1??[];
     if(group!=='default'&&!catalog.some(g=>g.id===group))throw Error('工作组已被删除，请刷新总览');
     const destinations={capture:'core/inventory/dashboard.html#backup',heal:'core/inventory/dashboard.html#heal',training:'core/inventory/dashboard.html?overview=records#training',purchase:'core/inventory/dashboard.html?overview=records#purchase',rename:'core/rename/index.html?overview=records'};
     if(Object.hasOwn(destinations,args.activity)){
       await showWorkspace(destinations[args.activity],profile,group);
       consoleWindow.webContents.send('pf:event',{name:'desktop',args:[{type:'overview-activity',kind:args.activity}]});
       return true;
     }
     const target={groupId:group,daily:['daily','dailyGifts','dailyNames'].includes(args.activity)?{kind:args.activity,listId:typeof args.listId==='string'?args.listId.slice(0,200):null}:null,tab:['run','fleet','jobs'].includes(args.tab)?args.tab:'fleet',pageId:typeof args.pageId==='string'?args.pageId:null,field:/^fleet-[a-z0-9-]+$/.test(args.field??'')?args.field:null,step:['accounts','formation','finish','tasks'].includes(args.step)?args.step:'tasks',taskType:/^[a-z0-9_]+$/.test(args.taskType??'')?args.taskType:null,role:['main','solo','leader','primary','secondary'].includes(args.role)?args.role:null,message:String(args.message??'').slice(0,600),fix:String(args.fix??'').slice(0,600),openQueue:!!args.openQueue,openSlots:!!args.openSlots};
     if(target.daily&&['rejected','unknown'].includes(args.giftFilter))target.daily.giftFilter=args.giftFilter;
     if(typeof args.followupRunId==='string'&&Number.isSafeInteger(args.cid)&&args.cid>0&&
        ['failed','startup_failed','timeout','idle','disconnected'].includes(args.outcome)){
      target.followup={groupId:group,runId:args.followupRunId.slice(0,150),focus:{cid:args.cid,outcome:args.outcome}};
     }
     overviewTargets.set(profile,target);await showWorkspace('core/popup/popup.html',profile,group);
     consoleWindow.webContents.send('pf:event',{name:'desktop',args:[{type:'overview-target'}]});return true;
    }
    throw Error('未知总览操作');
   }
   if(method==='platform')return {os:process.platform,arch:process.arch};
   if(method==='engine.heartbeat'||method==='engine.progress'){
    if(c.role!=='engine')throw new Error('Only engine');const entry=engines.get(p);
    if(method==='engine.heartbeat')entry.lastHeartbeat=Date.now();
    else if(typeof args.key==='string'&&args.key.startsWith('pokefleet_fleet'))entry.work.set(args.key,{busy:args.busy===true,at:Date.now()});
    return true;
   }
   if(method.startsWith('emergency.')){if(c.role!=='ui')throw Error('请从运行中心操作紧急停止');if(method==='emergency.start')return emergency.start(args);if(method==='emergency.status')return emergency.refresh();if(method==='emergency.release')return emergency.release(args);throw Error('未知紧急停止操作');}
   if(method==='ready'){if(c.role!=='engine')throw new Error('Only engine');const entry=engines.get(p);entry.ready=true;scheduler.enable(p);entry.window.webContents.send('pf:event',{name:'startup'});emergency.engineReady(p);return true;}
   if(method==='message'){
    if(c.role==='engine'){for(const [id,ctx] of contexts)if(ctx.profile===p&&ctx.role==='ui'){const wc=require('electron').webContents.fromId(id);if(args.evt!=='fleet'||(args.groupId??'default')===(new URL(wc.getURL()).searchParams.get('group')??'default'))wc?.send('pf:event',{name:'message',args:[args]});}return;}
    if(closingForCleanup&&!['getState','getFleet','getAllFleets','listFleetGroups','getInventoryOverview'].includes(args.cmd))throw new Error('正在收队准备退出，请等待完成');
    emergency.guardCommand(args);
    return sendEngine({...args,groupId:c.group},{url:c.url},p);
   }
   if(method==='fetch'){
    emergency.guard(args.url,args.method||'GET',args.body);
    if(closingForCleanup&&new URL(args.url).hostname==='play.livepokemap.com'&&!['GET','HEAD'].includes(String(args.method).toUpperCase())&&!require('./emergency.cjs').adventureCleanup(new URL(args.url).pathname,String(args.method).toUpperCase(),args.body)&&!/\/session\/(deactivate|untether)$|\/automation\/tasks\/[^/]+\/stop$/.test(new URL(args.url).pathname))throw new Error('程序正在收队退出，已暂停新操作');
    const login=new URL(args.url).pathname==='/api/auth/login'&&new URL(args.url).hostname==='play.livepokemap.com';
    const bodyText=login?(typeof args.body==='string'?args.body:new TextDecoder().decode(args.body)):null;
    const username=login?String(JSON.parse(bodyText||'{}').username??'').trim().toLowerCase():null;
    const finish=login?profiles.reserveLogin(p,username):null;
    let success=false,response;const finishSync=c.role==='engine'?lpm.observe(p,args):()=>{};
    try{const r=await network.request(c.owner,c.role,args);response=r;success=r.status>=200&&r.status<300&&(!login||!!JSON.parse(new TextDecoder().decode(r.body)).token);return r;}finally{finish?.(success);finishSync(response);if(login&&success&&emergency.state().held)emergency.engineReady(p);}

   }
   if(method==='inventory.openWindow'){if(c.role!=='ui')throw new Error('请从工作空间打开仓库');return showInventoryWindow(p);}
   if(method==='open'){if(args.page==='console')return showWorkspace('core/popup/popup.html',p,c.group);if(args.page==='settings')return showWorkspace('desktop.html',p,c.group);
    return openURL(args.url??profiles.origin(p)+'/core/inventory/dashboard.html',p);}
   if(method==='oauth'){
    if(c.role!=='engine')throw new Error('请从仓库中心连接 Google Drive');
    const u=new URL(args.url);if(u.origin!=='https://accounts.google.com'||u.searchParams.get('scope')!==SCOPE)throw new Error('无效的 Google 授权请求');
    const token=await oauth.token(p,u.searchParams.get('client_id'),args.interactive);
    return 'http://127.0.0.1/drive#'+new URLSearchParams({state:u.searchParams.get('state'),access_token:token.access_token,expires_in:String(Math.max(1,Math.floor((token.expiresAt-Date.now())/1000))),scope:SCOPE}).toString();
   }
   if(method==='desktop.status')return {version:app.getVersion(),core:coreVersion,dataPath:app.getPath('userData'),ready:!!engines.get(p)?.ready,profile:p,group:c.group,spaces:profiles.list().map(row=>({...row,ready:!!engines.get(row.id)?.ready})),
    identity:store.get(p,'desktop','identity').identity??'',backup:backup.config(p),backupFolder:await backup.folder(p).catch(()=>null),hasGoogleSecret:!!store.get(p,'desktop','googleClientSecret').googleClientSecret};
   if(method==='google.secret'){store.set(p,'desktop',{googleClientSecret:String(args.value??'')});store.remove(p,'desktop','googleToken');store.remove(p,'session','pokefleet_drive_token_v1');return true;}
   if(method==='backup.choose'){const r=await dialog.showOpenDialog({title:'选择本地 / WPS / Google Drive 同步文件夹',properties:['openDirectory','createDirectory']});if(r.canceled)return false;await backup.configure(p,r.filePaths[0]);await backup.settings(p,portable.exportPortableSettings(store.getMatching(p,'local',portable.isPortableKey)));return true;}
   if(method==='backup.disable'){await backup.configure(p,null);return true;}
   if(method==='backup.snapshot')return backup.snapshot(p,args);
   if(method==='files.saveDiagnostic'){if(c.role!=='ui'||new URL(c.url).pathname!=='/core/rename/index.html')throw new Error('请从批量改名页面导出诊断');return files.saveDiagnostic(args);}
   if(method.startsWith('files.')){
    if(c.role!=='ui'||new URL(c.url).pathname!=='/core/inventory/dashboard.html')throw new Error('请从仓库备份页面操作');
    if(method==='files.restoreChoose')return files.chooseRestore(c.owner);
    if(method==='files.restoreRead')return files.read(c.owner,args.id,args.name);
    if(method==='files.restoreRelease')return files.release(c.owner,args.id);
    if(method==='files.archiveChoose')return files.chooseArchive(c.owner,args.name);
    if(method==='files.archiveWrite')return files.write(c.owner,args.id,args.bytes);
    if(method==='files.archiveFinish')return files.finish(c.owner,args.id,args.abort);
   }
   if(method==='settings.export'||method==='settings.import'){
    if(method==='settings.import'&&emergency.state().held)throw Error('紧急停止保护中，请先解除保护再导入配置');
    if(method==='settings.export'){const value=portable.exportPortableSettings(store.getMatching(p,'local',portable.isPortableKey));
     const r=await dialog.showSaveDialog({title:'导出桌面配置',defaultPath:'PokeFleetSettings.json',filters:[{name:'PokeFleet 配置',extensions:['json']}]});
     if(r.canceled)return false;await atomicJSON(r.filePath,value);return true;}
    const data=store.get(p,'local'),fleets=Object.entries(data).filter(([key])=>key==='pokefleet_fleet'||/^pokefleet_fleet_group_g_[a-f0-9]{32}$/.test(key)).map(([,value])=>value),jobs=data.pokefleet_jobs??[];
    if(fleets.some(f=>f&&f.state!=='done'&&!(f.state==='stopped'&&f.teardownDone))||Object.values(jobs).some(j=>['running','waiting'].includes(j.state))||['running','stopping'].includes(data.pokefleet_shop_purchase_v1?.state)||['running','stopping'].includes(data.pokefleet_health_rotation_v1?.state)||['running','waiting','queued'].includes(data.pokefleet_training_v1?.state)||data.pokefleet_training_v1?.pending||data.pokefleet_training_session_v1||['running','review'].includes(data.pokefleet_trainer_rename_v1?.state)||data.pokefleet_trainer_rename_v1?.pending||data.pokefleet_rename_session_v1)throw new Error('请先停止所有轮换、培养和作业后导入配置');
    const r=await dialog.showOpenDialog({title:'导入插件/桌面配置',properties:['openFile'],filters:[{name:'PokeFleet 配置',extensions:['json']}]});if(r.canceled)return false;
    const st=await fs.promises.stat(r.filePaths[0]);if(st.size>32*1024*1024)throw new Error('配置文件超过 32MB；库存请从仓库恢复 ZIP');
    const values=portable.importPortableSettings(JSON.parse(await fs.promises.readFile(r.filePaths[0],'utf8')));
    store.set(p,'local',values);scheduler.profiles.delete(p);engines.get(p).ready=false;failPending(p);engines.get(p).window.destroy();startEngine(p);
    for(let i=0;i<100&&!engines.get(p)?.ready;i++)await new Promise(r=>setTimeout(r,100));
    for(const w of BrowserWindow.getAllWindows())if(contexts.get(w.webContents.id)?.role==='ui'&&w!==BrowserWindow.fromWebContents(e.sender))w.reload();
    return {count:Object.keys(values).length};
   }
   throw new Error('Unknown desktop method');
  });
  ipcMain.on('pf:response',(e,{id,value})=>{try{const c=verify(e);if(c.role!=='engine')return;const p=pending.get(id);if(p&&p.profile===c.profile){pending.delete(id);clearTimeout(p.timer);p.resolve(value);}}catch{}});
  ipcMain.on('pf:abort',(e,id)=>{try{verify(e);network.abort(e.sender.id,id);}catch{}});
  ipcMain.on('pf:lpm-interaction',(e,args)=>lpm.interaction(e,args??{}));
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'PokeFleet',submenu:[{label:'控制台',click:showConsole},{label:'仓库中心',click:()=>showWorkspace('core/inventory/dashboard.html')},{label:'桌面设置与迁移',click:()=>showWorkspace('desktop.html')},{type:'separator'},{label:'退出…',click:()=>quitSafely()}]},{role:'editMenu'},{role:'viewMenu'},{role:'windowMenu'}]));
  if(!TEST_MODE){tray=new Tray(nativeImage.createFromPath(path.join(root,'core/icons/icon128.png')).resize({width:20,height:20}));tray.setToolTip('PokeFleet Desktop');tray.setContextMenu(Menu.buildFromTemplate([{label:'打开控制台',click:showConsole},{label:'仓库中心',click:()=>showWorkspace('core/inventory/dashboard.html')},{label:'退出…',click:()=>quitSafely()}]));tray.on('double-click',restoreConsole);}
  for(const row of profiles.rows)if(row.id===PROFILE||row.id===profiles.active||profiles.identity(row.id))startEngine(row.id);await restoreConsole();updates.start();
  if(TEST_MODE)global.__pfTest={sendEngine,store,showConsole,restoreConsole,profiles,lpm,getEngine:(profile=profiles.active)=>engines.get(profile)?.window,getConsole:()=>consoleWindow,
    quit:()=>{quitting=true;app.quit();},crash:(profile=profiles.active)=>engines.get(profile).window.webContents.forcefullyCrashRenderer()};
 }).catch(e=>{console.error('PokeFleet startup failed:',e);if(!TEST_MODE)dialog.showErrorBox('PokeFleet 启动失败',e.message);quitting=true;app.quit();});
 app.on('activate',()=>{if(store)restoreConsole();});
 app.on('window-all-closed',()=>{});
 app.on('before-quit',e=>{if(!quitting){e.preventDefault();void quitSafely();}});
 app.on('will-quit',()=>{lpm?.close();updates?.stop();scheduler?.stop();if(blocker!=null)powerSaveBlocker.stop(blocker);store?.close();});
}

