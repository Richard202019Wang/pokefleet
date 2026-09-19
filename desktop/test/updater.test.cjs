const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {UpdateService,idleForUpdate}=require('../src/updater.cjs');
class FakeUpdater extends EventEmitter{
 async checkForUpdates(){this.checks=(this.checks||0)+1;this.emit('update-available',{version:'0.1.5'});return {};}
 async downloadUpdate(){this.downloads=(this.downloads||0)+1;this.emit('download-progress',{percent:42});this.emit('update-downloaded',{version:'0.1.5'});return ['verified-installer'];}
 quitAndInstall(...args){this.installs=(this.installs||0)+1;this.installArgs=args;}
}
function setup(options={}){const updater=new FakeUpdater();return {updater,service:new UpdateService({updater,packaged:true,platform:'win32',version:'0.1.4',config:{repository:'owner/releases'},...options})};}
test('checks do not download or install; verified download waits for explicit install',async()=>{
 let prepared=0,begun=0;const {service:s,updater:u}=setup({prepareInstall:async()=>{prepared++;},beginInstall:()=>{begun++;}});
 assert.equal(u.autoDownload,false);assert.equal(u.autoInstallOnAppQuit,false);assert.equal(u.allowDowngrade,false);assert.equal(u.disableWebInstaller,true);
 await s.check();assert.equal(s.snapshot().phase,'available');assert.equal(u.downloads,undefined);assert.equal(u.installs,undefined);
 const progress=[];s.on('change',state=>progress.push(state.percent));await s.download();assert.ok(progress.includes(42));assert.equal(s.snapshot().phase,'downloaded');assert.equal(u.installs,undefined);
 await s.check();assert.equal(u.checks,1);await s.install();assert.equal(prepared,1);assert.equal(begun,1);assert.equal(u.installs,1);assert.deepEqual(u.installArgs,[false,true]);
});
test('missing feed/dev builds cannot check, unsigned Mac downloads a DMG for manual installation',async()=>{
 for(const options of [{packaged:false},{config:{}},{platform:'linux'}]){const {service:s,updater:u}=setup(options);await s.check();assert.equal(s.snapshot().phase,'disabled');assert.equal(u.checks,undefined);await assert.rejects(s.download());}
 const {service:s,updater:u}=setup({platform:'darwin'});await s.check();assert.equal(s.snapshot().phase,'available');await s.download();assert.equal(u.downloads,1);assert.equal(s.snapshot().manualInstall,true);await assert.rejects(s.install());let opened;s.openInstaller=async file=>{opened=file;};u.dmgPath='/cached/update.dmg';await s.openDownloaded();assert.equal(opened,u.dmgPath);assert.equal(u.installs,undefined);
});
test('error without throw becomes visible and download can retry; no duplicate downloads',async()=>{
 const {service:s,updater:u}=setup();await s.check();let release;u.downloadUpdate=()=>new Promise(resolve=>{release=resolve;});
 const p=s.download();await new Promise(r=>setImmediate(r));await s.download();assert.equal(s.snapshot().busy,true);
 u.emit('error',new Error('checksum mismatch'));release();await p;assert.match(s.snapshot().message,/checksum/);assert.equal(s.snapshot().phase,'error');
 u.downloadUpdate=FakeUpdater.prototype.downloadUpdate;await s.download();assert.equal(s.snapshot().phase,'downloaded');
});
test('check deadline is visible and late events cannot turn a timeout into success',async()=>{
 const {service:s,updater:u}=setup({checkTimeoutMs:10});let release;u.checkForUpdates=()=>new Promise(resolve=>{release=resolve;});
 await s.check();assert.match(s.snapshot().message,/超时/);assert.equal(s.snapshot().busy,true);u.emit('update-available',{version:'99.0.0'});assert.equal(s.snapshot().version,null);
 release();await new Promise(r=>setImmediate(r));assert.equal(s.snapshot().busy,false);u.checkForUpdates=FakeUpdater.prototype.checkForUpdates;await s.check();assert.equal(s.snapshot().phase,'available');
});
test('active work or failed idle check preserves downloaded update and releases install lock',async()=>{
 let released=0;const {service:s,updater:u}=setup({prepareInstall:async()=>{throw new Error('轮换运行中');},releaseInstall:()=>released++});
 await s.check();await s.download();await s.install();assert.equal(s.snapshot().phase,'downloaded');assert.match(s.snapshot().message,/轮换/);assert.equal(u.installs,undefined);assert.equal(released,1);
 s.prepareInstall=async()=>false;assert.equal((await s.install()).busy,false);assert.equal(u.installs,undefined);s.prepareInstall=async()=>{};await s.install();u.emit('error',new Error('install failed'));assert.equal(released,2);assert.equal(s.snapshot().phase,'error');
});
test('idle check handles persisted job map, cleanup, capture and outstanding requests',()=>{
 for(const state of [{trainingSession:{cid:'1',phase:'activating'}},{training:{state:'review',pending:{}}},{training:{state:'running'}},{fleet:{state:'running'}},{fleet:{state:'stopped',stopCleanup:{done:false}}},{jobs:{one:{state:'waiting'}}},{jobs:{one:{state:'running'}}},{capture:{currentId:1}},{capture:{pending:1,paused:false}},{requests:1}])assert.throws(()=>idleForUpdate(state));
 idleForUpdate({fleet:{state:'stopped',teardownDone:true},jobs:{one:{state:'done'}},capture:{pending:1,paused:true},requests:0});
 idleForUpdate({fleet:{state:'stopped',stopCleanup:{done:true}}});idleForUpdate({});
});
