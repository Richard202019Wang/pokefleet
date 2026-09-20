// Reuse the unchanged Electron runtime from the previous release. No source or
// version is taken from that runtime: src/core/package metadata are replaced.
// Usage: node scripts/package-from-runtimes.mjs <prior-win-directory> <app-stage> <output-asar>
import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';import crypto from 'node:crypto';
const require=createRequire(import.meta.url),asar=require('@electron/asar'),{NtExecutable,NtExecutableResource,Resource}=require('resedit');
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
const exePath=path.join(win,'PokeFleet Desktop.exe'),exe=NtExecutable.from(fs.readFileSync(exePath)),resources=NtExecutableResource.from(exe);const versions=Resource.VersionInfo.fromEntries(resources.entries);if(versions.length!==1)throw Error('Ambiguous PE version resource');const version=versions[0];version.setFileVersion(pkg.version+'.0');version.setProductVersion(pkg.version+'.0');version.outputToResourceEntries(resources.entries);
resources.entries=resources.entries.filter(r=>!(r.type==='INTEGRITY'&&r.id==='ELECTRONASAR'));
const language=version.getAllLanguagesForStringValues()[0];resources.entries.push({type:'INTEGRITY',id:'ELECTRONASAR',lang:language.lang,codepage:language.codepage,bin:Buffer.from(JSON.stringify([{file:'resources\\app.asar',alg:'SHA256',value:hash}]))});resources.outputResource(exe);
const generated=Buffer.from(exe.generate()),fd=fs.openSync(exePath,'w');
try{let offset=0;while(offset<generated.length){const written=fs.writeSync(fd,generated,offset,Math.min(1024*1024,generated.length-offset));if(!written)throw Error('PE write made no progress');offset+=written;}}finally{fs.closeSync(fd);}
if(!fs.readFileSync(exePath).equals(generated))throw Error('PE runtime write incomplete; refuse to package');
fs.writeFileSync(output+'.integrity.json',JSON.stringify({version:pkg.version,hash,algorithm:'SHA256'},null,2)+'\n');
console.log('Created application',pkg.version,'ASAR header SHA256',hash);
