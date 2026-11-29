'use strict';
const {EventEmitter}=require('node:events');
const fs=require('node:fs');const path=require('node:path');

function updateSupport({packaged,platform,config={}}){
 if(!packaged)return '开发版本不检查更新，请使用安装版。';
 if(!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(config.repository??''))return '此安装包尚未接入更新发布渠道。';
 if(!['win32','darwin'].includes(platform))return '此系统暂不支持软件内安装更新。';
 return '';
}
function idleForUpdate({fleet,jobs,capture,requests,shopPurchase,healthRotation,training,trainingSession,rename,renameSession,adventureTasks,dailyGifts,dailyGiftSessions,dailyNameJob,dailySession,dailyNameSessions,dailyLists,relayPlans}){
 if(relayPlans?.some(p=>p.enabled||p.active))throw new Error('请先停止地区接力并完成收队，再更新或移除空间。');
 if(adventureTasks?.some(t=>!['completed','stopped','failed'].includes(t.status)))throw Error('请先停止冒险效果自动开启并完成清理。');
 if(dailyGifts?.state==='running'||Object.keys(dailyGiftSessions??{}).length)throw Error('请先停止每日互动大号补礼物并清理临时会话。');
 if(dailyNameJob?.state==='running'||dailySession||Object.keys(dailyNameSessions??{}).length>0||dailyLists?.some(l=>l.state==='reading'||['starting','running','verify'].includes(l.activeRun?.state)))throw new Error('请先停止每日互动读取／轮换并完成复核或清理会话。');
 if(renameSession||rename?.pending||['running','review'].includes(rename?.state))throw new Error('请先停止批量改名并核对结果、清理会话，再重启安装。');
 if(['running','stopping'].includes(healthRotation?.state))throw new Error('请先停止轮换回血并等待收队，再重启安装。');
 if(['running','stopping'].includes(shopPurchase?.state))throw new Error('请先停止轮换购买并等待自动收队，再重启安装。');
 if(trainingSession)throw new Error('请先清理培养轮换的会话，再重启安装。');
 if(training&&(['running','waiting','queued'].includes(training.state)||training.pending))throw new Error('请先停止精灵培养并核对已提交的请求，再重启安装。');
 // Persisted Fleet stores teardownDone; stopCleanup is its public UI projection.
 if(fleet&&!(fleet.state==='done'||(fleet.state==='stopped'&&(fleet.teardownDone===true||fleet.stopCleanup?.done===true))))throw new Error('请先停止轮换并等待收队完成，再重启安装。');
 if(Object.values(jobs??{}).some(j=>['running','waiting','paused'].includes(j.state)))throw new Error('还有独立作业，请先在任务页结束作业。');
 if(capture?.currentId||(capture?.pending>0&&!capture?.paused))throw new Error('库存采集尚未结束，请先停止采集。');
 if(requests)throw new Error('还有请求正在处理，请稍后再重启安装。');
}
// Only the main process owns the provider and installer. Renderer input never
// chooses a feed, download URL, token or file to execute.
class UpdateService extends EventEmitter{
 constructor({updater,packaged,platform,config={},version,logFile,prepareInstall=async()=>{},releaseInstall=()=>{},beginInstall=()=>{},openInstaller=async()=>{},checkTimeoutMs=90000,downloadTimeoutMs=30*60*1000}){
  super();Object.assign(this,{updater,prepareInstall,releaseInstall,beginInstall,openInstaller,logFile,checkTimeoutMs,downloadTimeoutMs});
  const reason=updateSupport({packaged,platform,config});
  this.state={phase:reason?'disabled':'idle',message:reason||'启动后自动检查更新，也可手动检查。',currentVersion:version,version:null,percent:0,lastCheckedAt:null,
   enabled:!reason,canDownload:!reason,manualInstall:platform==='darwin'&&config.macSigned!==true,canInstall:!reason&&(platform!=='darwin'||config.macSigned===true),installHint:platform==='darwin'&&config.macSigned!==true?'下载 DMG 后，先结束任务并退出 PokeFleet，再将新版拖入“应用程序”替换。':''};
  if(!updater||reason)return;
  updater.autoDownload=false;updater.autoInstallOnAppQuit=false;updater.allowPrerelease=false;updater.allowDowngrade=false;updater.disableWebInstaller=true;
  updater.logger={info:m=>this.log(m),warn:m=>this.log(m),error:m=>this.log(m),debug:()=>{}};
  updater.on('update-available',info=>{if(this.operation==='check'&&!this.expired)this.set({phase:'available',version:info.version,message:`发现新版本 ${info.version}`,percent:0});});
  updater.on('update-not-available',()=>{if(this.operation==='check'&&!this.expired)this.set({phase:'current',version:null,message:'当前已是最新版本。',percent:0});});
  updater.on('download-progress',p=>{if(this.operation==='download'&&!this.expired)this.set({phase:'downloading',percent:Math.max(0,Math.min(100,Number(p.percent)||0)),message:'正在下载安装包…'},false);});
  updater.on('update-downloaded',info=>{if(this.operation==='download'&&!this.expired)this.set({phase:'downloaded',version:info.version,percent:100,message:this.state.manualInstall?'DMG 下载完成，点击打开安装包。':'下载完成，结束任务后可重启安装。'});});
  updater.on('error',e=>{if(!this.expired)this.fail(e);});
 }
 snapshot(){return {...this.state,busy:!!this.operation};}
 log(value){
  if(!this.logFile)return;
  // Do not persist signed download URLs or authorization query strings.
  const line=String(value?.message??value).replace(/https?:\/\/\S+/g,'[download URL]').slice(0,2000);
  try{fs.mkdirSync(path.dirname(this.logFile),{recursive:true});if(fs.existsSync(this.logFile)&&fs.statSync(this.logFile).size>512*1024)fs.renameSync(this.logFile,this.logFile+'.old');fs.appendFileSync(this.logFile,`${new Date().toISOString()} ${line}\n`);}catch{}
 }
 set(patch,record=true){Object.assign(this.state,patch);if(record)this.log(`${this.state.phase}: ${this.state.message}`);this.emit('change',this.snapshot());}
 fail(error){
  const text=String(error?.message??error).replace(/https?:\/\/\S+/g,'[下载地址]').slice(0,500);
  if(this.installing){this.installing=false;this.releaseInstall();}
  this.set({phase:'error',message:`更新失败：${text}`});
 }
 async run(kind,fn){
  if(this.operation)return this.snapshot();
  this.operation=kind;this.expired=false;
  let timer;
  const task=Promise.resolve().then(fn);
  // Keep the lock until the actual operation settles, even after the UI deadline.
  // This prevents a late response from overwriting a subsequent download/check.
  task.finally(()=>{this.operation=null;this.emit('change',this.snapshot());}).catch(()=>{});
  try{return await Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>{this.expired=true;this.cancellation?.cancel();reject(new Error('连接超时，请稍后重试；若仍显示忙碌，请重新打开软件。'));},kind==='check'?this.checkTimeoutMs:this.downloadTimeoutMs);})]);}
  catch(e){this.fail(e);return null;}finally{clearTimeout(timer);}
 }
 async check(){
  if(!this.state.enabled||this.operation||['downloaded','installing'].includes(this.state.phase))return this.snapshot();
  this.set({phase:'checking',message:'正在检查新版本…'});
  await this.run('check',()=>this.updater.checkForUpdates());
  if(!this.expired)this.set({lastCheckedAt:Date.now()},false);
  return this.snapshot();
 }
 async download(){
  if(this.operation)return this.snapshot();
  if(!this.state.canDownload)throw new Error(this.state.message);
  if(!this.state.version||!['available','error'].includes(this.state.phase))throw new Error('请先检查新版本。');
  const {CancellationToken}=require('builder-util-runtime');this.cancellation=new CancellationToken();
  this.set({phase:'downloading',message:'正在下载安装包…',percent:0});
  await this.run('download',()=>this.updater.downloadUpdate(this.cancellation));
  return this.snapshot();
 }
 async openDownloaded(){
  if(this.operation||this.state.phase!=='downloaded'||!this.state.manualInstall)throw new Error('DMG 安装包尚未下载完成。');
  try{await this.openInstaller(this.updater.dmgPath);}catch(error){this.fail(error);}
  return this.snapshot();
 }
 async install(){
  if(this.operation||this.installing)return this.snapshot();
  if(!this.state.canInstall||this.state.phase!=='downloaded')throw new Error('安装包尚未下载完成。');
  this.operation='install';
  try{
   if(await this.prepareInstall()!==false){
    this.installing=true;this.set({phase:'installing',message:'正在重启并安装更新…'});
    this.beginInstall();this.updater.quitAndInstall(false,true);
   }
  }catch(e){this.installing=false;this.releaseInstall();this.set({phase:'downloaded',message:e.message});}
  finally{this.operation=null;this.emit('change',this.snapshot());}
  return this.snapshot();
 }
 start(){if(!this.state.enabled)return;this.initial=setTimeout(()=>void this.check(),30000);this.interval=setInterval(()=>void this.check(),6*60*60*1000);this.initial.unref?.();this.interval.unref?.();}
 stop(){clearTimeout(this.initial);clearInterval(this.interval);this.cancellation?.cancel();}
}
module.exports={UpdateService,updateSupport,idleForUpdate};
