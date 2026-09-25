// Reuse the unchanged Electron runtime from the previous release. No source or
// version is taken from that runtime: src/core/package metadata are replaced.
// Usage: node scripts/package-from-runtimes.mjs <prior-win-directory> <app-stage> <output-asar>
import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';import crypto from 'node:crypto';
const require=createRequire(import.meta.url),asar=require('@electron/asar');
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));const [win,stage,output]=process.argv.slice(2).map(p=>path.resolve(p));
if(!win||!stage||!output)throw Error('Provide prior runtime directory, empty staging directory and output app.asar');
if(fs.existsSync(stage))throw Error('Staging directory must be new');
asar.extractAll(path.join(win,'resources/app.asar'),stage);
for(const part of ['src','core']){fs.rmSync(path.join(stage,part),{recursive:true,force:true});fs.cpSync(path.join(root,part),path.join(stage,part),{recursive:true});}
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json')));delete pkg.devDependencies;delete pkg.scripts;delete pkg.build;fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n');
await asar.createPackage(stage,output);const hash=crypto.createHash('sha256').update(asar.getRawHeader(output).headerString).digest('hex');
// Check the complete archive length before copying: a partial copy can retain
// a valid header while silently dropping the final renderer module.
const complete=fs.readFileSync(output),headerBytes=complete.readUInt32LE(4),header=JSON.parse(complete.subarray(16,16+complete.readUInt32LE(12)));
let payloadEnd=0;const visit=files=>{for(const entry of Object.values(files)){if(entry.files)visit(entry.files);else if(!entry.unpacked&&entry.offset!=null)payloadEnd=Math.max(payloadEnd,Number(entry.offset)+entry.size);}};visit(header.files);
if(complete.length!==8+headerBytes+payloadEnd)throw Error('ASAR write incomplete; refuse to package');
fs.writeFileSync(path.join(win,'resources/app.asar'),complete);
if(!fs.readFileSync(path.join(win,'resources/app.asar')).equals(complete))throw Error('ASAR runtime copy differs');
const patch=spawnSync('python3',[path.join(root,'scripts/windows-metadata.py'),path.join(win,'PokeFleet Desktop.exe'),pkg.version,hash],{stdio:'inherit'});if(patch.status!==0)throw Error('Windows metadata patch failed');
fs.writeFileSync(output+'.integrity.json',JSON.stringify({version:pkg.version,hash,algorithm:'SHA256'},null,2)+'\n');
console.log('Created application',pkg.version,'ASAR header SHA256',hash);
