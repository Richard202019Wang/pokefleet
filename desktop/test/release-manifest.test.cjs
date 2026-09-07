const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const crypto=require('node:crypto');
const {stageRelease,verifyRelease}=require('../scripts/verify-update-release.cjs');
test('release staging matches GitHub safe filenames and validates both Mac architectures',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pf-release-'));
 try{
  for(const [manifest,names] of [['latest.yml',['PokeFleet Desktop Setup 0.1.5.exe']],['latest-mac.yml',['PokeFleet Desktop-0.1.5.dmg','PokeFleet Desktop-0.1.5-arm64.dmg','PokeFleet Desktop-0.1.5-mac.zip','PokeFleet Desktop-0.1.5-arm64-mac.zip']]]){
   const files=names.map(name=>{const bytes=Buffer.from(name);fs.writeFileSync(path.join(directory,name),bytes);return {url:name.replace(/ /g,'-'),size:bytes.length,sha512:crypto.createHash('sha512').update(bytes).digest('base64')};});
   fs.writeFileSync(path.join(directory,manifest),JSON.stringify({version:'0.1.5',files}));
  }
  assert.throws(()=>verifyRelease(directory,'0.1.5',true),/ENOENT/);
  stageRelease(directory);assert.deepEqual(verifyRelease(directory,'0.1.5',true),['latest.yml','latest-mac.yml']);
  fs.writeFileSync(path.join(directory,'PokeFleet Desktop-0.1.5.dmg'),'collision');assert.throws(()=>stageRelease(directory),/Duplicate/);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
