import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';import {fileURLToPath,pathToFileURL} from 'node:url';import path from 'node:path';
const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../..',import.meta.url));
const env={...process.env,FAKE_INDEXEDDB_AUTO_URL:pathToFileURL(require.resolve('fake-indexeddb/auto')).href};
const files=fs.readdirSync(path.join(root,'tests')).filter(f=>f.endsWith('.mjs')&&!/playwright|puppeteer/.test(fs.readFileSync(path.join(root,'tests',f),'utf8'))).sort();
for(const file of files){const result=spawnSync(process.execPath,[path.join(root,'tests',file)],{cwd:root,env,stdio:'inherit',timeout:100000});if(result.error)throw result.error;if(result.status!==0)process.exit(result.status||1);}
for(const mode of ['--pause','--pause-login','--fail-capture']){const r=spawnSync(process.execPath,[path.join(root,'tests/scheduler_0321.test.mjs'),mode],{cwd:root,env,stdio:'inherit',timeout:100000});if(r.status!==0)process.exit(r.status||1);}
console.log(`Core regression: ${files.length} files passed`);
