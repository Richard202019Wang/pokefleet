'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
// Renderer receives short-lived capabilities for user-picked files, never an
// unrestricted filesystem path. Inventory transfers remain one account/chunk.
class DesktopFiles {
 constructor(dialog,identity){this.dialog=dialog;this.identity=identity;this.readers=new Map();this.writers=new Map();}
 async saveDiagnostic({filename,text}){
  if(typeof text!=='string'||Buffer.byteLength(text)>20*1024*1024)throw new Error('诊断内容无效或超过 20MB');
  JSON.parse(text);
  const result=await this.dialog.showSaveDialog({title:'保存改名诊断',defaultPath:path.basename(filename||'pokefleet-rename-diagnostic.json'),filters:[{name:'JSON 诊断',extensions:['json']}]});if(result.canceled)return {saved:false};
  const bytes=Buffer.from(text),temp=result.filePath+'.'+crypto.randomUUID()+'.tmp';let handle;
  try{
   handle=await fs.open(temp,'wx',0o600);
   for(let offset=0;offset<bytes.length;){const {bytesWritten}=await handle.write(bytes,offset,Math.min(65536,bytes.length-offset),offset);if(!bytesWritten)throw new Error('诊断文件写入中断');offset+=bytesWritten;}
   await handle.sync();await handle.close();handle=null;
   const actual=await fs.readFile(temp);if(!actual.equals(bytes))throw new Error('诊断文件完整性校验失败，请重新导出');JSON.parse(actual.toString('utf8'));
   await fs.rename(temp,result.filePath);return {saved:true,bytes:bytes.length};
  }catch(e){await handle?.close().catch(()=>{});await fs.unlink(temp).catch(()=>{});throw e;}
 }
 async chooseRestore(owner){
  const identity=this.identity(owner);if(!identity)throw new Error('请先登录要恢复库存的 LPM 账号');
  const selected=await this.dialog.showOpenDialog({title:'选择包含 accounts 的账号备份目录',properties:['openDirectory']});if(selected.canceled)return null;
  const root=await fs.realpath(selected.filePaths[0]);let folder=root;
  for(const name of ['accounts','PokeFleetBackup/accounts']){try{const candidate=await fs.realpath(path.join(root,name));if(candidate.startsWith(root+path.sep)&&(await fs.stat(candidate)).isDirectory()){folder=candidate;break;}}catch{}}
  const identityFile=path.join(folder===root?root:path.dirname(folder),'identity.json');
  try{const record=JSON.parse(await fs.readFile(identityFile,'utf8'));if(record.identity!==identity)throw new Error('此备份属于其他 LPM 账号，已停止恢复');}catch(e){if(e.code!=='ENOENT')throw e;}
  const names=(await fs.readdir(folder,{withFileTypes:true})).filter(e=>e.isFile()&&/^\d+\.json$/.test(e.name)).map(e=>e.name).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(!names.length)throw new Error('没有找到账号 JSON，请选择包含 accounts 的备份目录');
  const id=crypto.randomUUID();this.readers.set(id,{owner,folder,names:new Set(names)});return {id,names};
 }
 async read(owner,id,name){const r=this.readers.get(id);if(!r||r.owner!==owner||!r.names.has(name))throw new Error('无效的备份读取请求');
  const file=await fs.realpath(path.join(r.folder,name));if(path.dirname(file)!==r.folder)throw new Error('拒绝备份目录以外的文件');
  if((await fs.stat(file)).size>64*1024*1024)throw new Error('单账号备份超过 64MB');
  const value=JSON.parse(await fs.readFile(file,'utf8'));if(String(value?.account?.credentialId)!==name.slice(0,-5))throw new Error('文件名与账号不符');return value;
 }
 release(owner,id){const r=this.readers.get(id);if(r?.owner===owner)this.readers.delete(id);}
 async chooseArchive(owner,name){
  const result=await this.dialog.showSaveDialog({title:'保存库存备份 ZIP',defaultPath:path.basename(name||'PokeFleetBackup.zip'),filters:[{name:'库存备份',extensions:['zip']}]});if(result.canceled)return null;
  const id=crypto.randomUUID(),temp=result.filePath+'.'+id+'.tmp',handle=await fs.open(temp,'wx',0o600);
  this.writers.set(id,{owner,temp,file:result.filePath,handle});return {id,name:path.basename(result.filePath)};
 }
 async write(owner,id,bytes){const w=this.writers.get(id);if(!w||w.owner!==owner)throw new Error('无效的备份写入请求');if(!(bytes instanceof Uint8Array)||bytes.byteLength>64*1024*1024)throw new Error('无效的备份数据块');await w.handle.writeFile(bytes);}
 async finish(owner,id,abort=false){const w=this.writers.get(id);if(!w||w.owner!==owner)throw new Error('无效的备份写入请求');this.writers.delete(id);
  try{if(!abort)await w.handle.sync();await w.handle.close();if(abort)await fs.unlink(w.temp);else await fs.rename(w.temp,w.file);}catch(e){await w.handle.close().catch(()=>{});await fs.unlink(w.temp).catch(()=>{});throw e;}
 }
 async closeOwner(owner){for(const [id,r] of this.readers)if(r.owner===owner)this.readers.delete(id);for(const [id,w] of this.writers)if(w.owner===owner)await this.finish(owner,id,true).catch(()=>{});}
}
module.exports={DesktopFiles};
