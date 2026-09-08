const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');const crypto=require('node:crypto');
const {ElectronHttpExecutor}=require('electron-updater/out/electronHttpExecutor');
const {NsisUpdater}=require('electron-updater');const {NodeHttpExecutor}=require('builder-util/out/nodeHttpExecutor');
const {UpdateService}=require('../src/updater.cjs');const {verifyRelease}=require('../scripts/verify-update-release.cjs');
test('real updater reads a feed, verifies bytes, rejects corruption, retries and does not execute installers',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pf-update-'));const bytes=Buffer.from('QA fixture only; not executable');let corrupt=true;
 const manifest={version:'0.1.5',files:[{url:'update.exe',size:bytes.length,sha512:crypto.createHash('sha512').update(bytes).digest('base64')}]};
 const server=http.createServer((req,res)=>{if(req.url.startsWith('/latest'))res.end(JSON.stringify(manifest));else res.end(corrupt?Buffer.from('corrupted response'):bytes);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}`;
 const config=path.join(dir,'app-update.yml');fs.writeFileSync(config,JSON.stringify({provider:'generic',url,updaterCacheDirName:'qa-updates'}));
 const app={version:'0.1.4',name:'QA',isPackaged:true,appUpdateConfigPath:config,userDataPath:dir,baseCachePath:dir,whenReady:async()=>{},onQuit:()=>assert.fail('No install-on-quit hook'),quit:()=>assert.fail('Must not quit'),relaunch:()=>assert.fail('Must not relaunch')};
 const updater=new NsisUpdater(null,app);
 // The only network destination in this test is the in-process loopback server.
 class LocalExecutor extends NodeHttpExecutor{createRequest(options,callback){assert.equal(options.hostname,'127.0.0.1');return http.request(options,callback);}download(url,file,options){return ElectronHttpExecutor.prototype.download.call(this,url,file,options);}}
 updater.httpExecutor=new LocalExecutor();updater.disableDifferentialDownload=true;
 const service=new UpdateService({updater,packaged:true,platform:'win32',config:{repository:'qa/releases'},version:'0.1.4'});
 try{
  await service.check();assert.equal(service.snapshot().phase,'available');await service.download();assert.equal(service.snapshot().phase,'error');assert.match(service.snapshot().message,/checksum/i);
  corrupt=false;await service.download();assert.equal(service.snapshot().phase,'downloaded');assert.equal(updater.autoInstallOnAppQuit,false);
  fs.writeFileSync(path.join(dir,'latest.yml'),JSON.stringify(manifest));fs.writeFileSync(path.join(dir,'update.exe'),bytes);verifyRelease(dir,'0.1.5',false);
  fs.writeFileSync(path.join(dir,'update.exe'),'wrong');assert.throws(()=>verifyRelease(dir,'0.1.5',false),/integrity/);
 }finally{service.stop();await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});
