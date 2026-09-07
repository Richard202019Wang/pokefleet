const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');const crypto=require('node:crypto');
const {NodeHttpExecutor}=require('builder-util/out/nodeHttpExecutor');const {ElectronHttpExecutor}=require('electron-updater/out/electronHttpExecutor');
const {DmgUpdater}=require('../src/dmg-updater.cjs');const {UpdateService}=require('../src/updater.cjs');
test('Mac updater downloads only the correct DMG, checks SHA-512 and never invokes native installation',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pf-dmg-'));const files={'update-x64.dmg':Buffer.from('Intel fixture'),'update-arm64.dmg':Buffer.from('ARM fixture'),'update-mac.zip':Buffer.from('ZIP must not download')};let corrupt=true;const requests=[];
 const manifest={version:'0.1.6',files:Object.entries(files).map(([url,bytes])=>({url,size:bytes.length,sha512:crypto.createHash('sha512').update(bytes).digest('base64')}))};
 const server=http.createServer((req,res)=>{requests.push(req.url.split('?')[0]);if(req.url.startsWith('/latest-mac.yml'))res.end(JSON.stringify(manifest));else res.end(corrupt?Buffer.from('broken'):files[req.url.slice(1).split('?')[0]]);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const config=path.join(dir,'app-update.yml');fs.writeFileSync(config,JSON.stringify({provider:'generic',url:`http://127.0.0.1:${server.address().port}`,updaterCacheDirName:'qa'}));
 class LocalExecutor extends NodeHttpExecutor{createRequest(options,callback){assert.equal(options.hostname,'127.0.0.1');return http.request(options,callback);}download(...args){return ElectronHttpExecutor.prototype.download.apply(this,args);}}
 try{for(const arch of ['arm64','x64']){
  const adapter={version:'0.1.5',name:'QA',isPackaged:true,appUpdateConfigPath:config,userDataPath:dir,baseCachePath:path.join(dir,arch),whenReady:async()=>{},onQuit:()=>assert.fail('No quit hook'),quit:()=>assert.fail('Must not quit')};
  const updater=new DmgUpdater(null,adapter,arch);updater.httpExecutor=new LocalExecutor();let opened;
  const s=new UpdateService({updater,packaged:true,platform:'darwin',version:'0.1.5',config:{repository:'qa/releases'},openInstaller:async file=>{opened=file;}});
  await s.check();assert.equal(s.snapshot().phase,'available');
  if(corrupt){await s.download();assert.equal(s.snapshot().phase,'error');assert.match(s.snapshot().message,/checksum/i);corrupt=false;}
  await s.download();assert.equal(s.snapshot().phase,'downloaded');assert.equal(s.snapshot().canInstall,false);
  await s.openDownloaded();assert.equal(path.basename(opened),`update-${arch}.dmg`);assert.deepEqual(fs.readFileSync(opened),files[`update-${arch}.dmg`]);await assert.rejects(s.install());assert.throws(()=>updater.quitAndInstall());
  s.openInstaller=async()=>{throw Error('DMG removed');};await s.openDownloaded();assert.equal(s.snapshot().phase,'error');await s.download();assert.equal(s.snapshot().phase,'downloaded');s.stop();
 }
 assert.ok(requests.includes('/latest-mac.yml'));assert.equal(requests.includes('/update-mac.zip'),false);
 }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});
