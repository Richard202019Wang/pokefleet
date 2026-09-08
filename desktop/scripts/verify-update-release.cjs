'use strict';
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const yaml=require('js-yaml');
function stageRelease(directory){
 for(const name of fs.readdirSync(directory)){
  if(!name.startsWith('PokeFleet Desktop')||!name.includes(' '))continue;
  const safe=name.replace(/ /g,'-');
  if(fs.existsSync(path.join(directory,safe)))throw new Error(`Duplicate release asset: ${safe}`);
  fs.renameSync(path.join(directory,name),path.join(directory,safe));
 }
}
function verifyRelease(directory,version,includeMac){
 const manifests=['latest.yml',...(includeMac?['latest-mac.yml']:[])];
 for(const name of manifests){
  const info=yaml.load(fs.readFileSync(path.join(directory,name),'utf8'));
  if(info.version!==version||!Array.isArray(info.files)||!info.files.length)throw new Error(`Invalid update manifest ${name}`);
  for(const file of info.files){
   const filename=decodeURIComponent(file.url);
   if(filename!==path.basename(filename)||filename.includes('\\')||filename.includes(':'))throw new Error('Update must use local release assets');
   const bytes=fs.readFileSync(path.join(directory,filename));
   if(crypto.createHash('sha512').update(bytes).digest('base64')!==file.sha512||(file.size!=null&&file.size!==bytes.length))throw new Error(`Update asset integrity mismatch: ${filename}`);
  }
  if(!info.files.some(f=>f.url.endsWith(name==='latest.yml'?'.exe':'.zip')))throw new Error(`Missing installable asset: ${name}`);
  if(name==='latest-mac.yml'&&!info.files.some(f=>/arm64.*\.zip$/.test(f.url)))throw new Error('Missing Apple Silicon update ZIP');
  if(name==='latest-mac.yml'&&!info.files.some(f=>!/arm64/.test(f.url)&&f.url.endsWith('.zip')))throw new Error('Missing Intel update ZIP');
  if(name==='latest-mac.yml')for(const arm of [true,false])if(!info.files.some(f=>f.url.endsWith('.dmg')&&/arm64/.test(f.url)===arm))throw new Error('Missing architecture-specific DMG');
 }
 return manifests;
}
if(require.main===module){if(process.argv.includes('--stage'))stageRelease(process.argv[2]);verifyRelease(process.argv[2],require('../package.json').version,process.argv.includes('--mac'));console.log('Update manifests, platform ZIPs and SHA-512 checksums verified');}
module.exports={verifyRelease,stageRelease};
