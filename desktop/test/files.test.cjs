const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');const {DesktopFiles}=require('../src/files.cjs');
test('file capabilities restrict owner, directory and account identity; aborted exports preserve existing ZIP',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pf-files-'));const file=path.join(dir,'output.zip');
 try{await fs.mkdir(path.join(dir,'accounts'));await fs.writeFile(path.join(dir,'identity.json'),JSON.stringify({identity:'mine'}));await fs.writeFile(path.join(dir,'accounts/1.json'),JSON.stringify({account:{credentialId:'1'}}));await fs.writeFile(file,'original');
  const d=new DesktopFiles({showOpenDialog:async()=>({canceled:false,filePaths:[dir]}),showSaveDialog:async()=>({canceled:false,filePath:file})},()=> 'mine');
  const selected=await d.chooseRestore(10);assert.equal((await d.read(10,selected.id,'1.json')).account.credentialId,'1');
  await assert.rejects(d.read(11,selected.id,'1.json'));await assert.rejects(d.read(10,selected.id,'../identity.json'));
  d.identity=()=> 'someone-else';await assert.rejects(d.chooseRestore(10),/其他 LPM/);
  const writer=await d.chooseArchive(10,'inventory.zip');await assert.rejects(d.write(11,writer.id,new Uint8Array([1])));await d.write(10,writer.id,new Uint8Array([1,2]));await d.closeOwner(10);assert.equal(await fs.readFile(file,'utf8'),'original');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
