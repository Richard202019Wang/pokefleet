'use strict';
const fs=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
async function atomicJSON(file,value){
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+crypto.randomUUID()+'.tmp';
 const handle=await fs.open(tmp,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
 try{await fs.rename(tmp,file);}catch(e){await fs.unlink(tmp).catch(()=>{});throw e;}
}
class LocalBackup {
 constructor(store){this.store=store;this.queues=new Map();}
 config(profile){return this.store.get(profile,'desktop','backup').backup??{};}
 async configure(profile,directory){this.store.set(profile,'desktop',{backup:{...this.config(profile),directory}});}
 async folder(profile){
  const cfg=this.config(profile);if(!cfg.directory)return null;
  const identity=this.store.get(profile,'desktop','identity').identity;if(!identity)throw new Error('请先登录 LPM 后备份，以确定库存归属');
  const scope=crypto.createHash('sha256').update(identity).digest('hex').slice(0,16);
  return path.join(cfg.directory,'PokeFleetBackup',scope);
 }
 async snapshot(profile,snapshot){
  const {validateInventoryBackup}=await import('../core/lib/inventory_backup_format.js');
  validateInventoryBackup(snapshot);const cid=String(snapshot.account.credentialId);
  const folder=await this.folder(profile);if(!folder)return false;
  const key=profile+':'+cid;
  const work=(this.queues.get(key)??Promise.resolve()).catch(()=>{}).then(async()=>{
   const file=path.join(folder,'accounts',cid+'.json');
   let previous;try{previous=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
   if(Number(previous?.account?.capturedAt)>=Number(snapshot.account.capturedAt))return false;
   await atomicJSON(file,snapshot);
   await atomicJSON(path.join(folder,'identity.json'),{format:'PokeFleetBackupIdentity',identity:this.store.get(profile,'desktop','identity').identity});
   this.store.set(profile,'desktop',{backup:{...this.config(profile),lastSuccessAt:Date.now(),lastError:''}});return true;
  }).catch(e=>{this.store.set(profile,'desktop',{backup:{...this.config(profile),lastError:e.message}});throw e;});
  this.queues.set(key,work);try{return await work;}finally{if(this.queues.get(key)===work)this.queues.delete(key);}
 }
 async settings(profile,value){const folder=await this.folder(profile);if(!folder)return false;
  const key=profile+':settings',work=(this.queues.get(key)??Promise.resolve()).catch(()=>{}).then(()=>atomicJSON(path.join(folder,'PokeFleetSettings.json'),value));
  this.queues.set(key,work);try{await work;return true;}finally{if(this.queues.get(key)===work)this.queues.delete(key);}
 }
}
module.exports={LocalBackup,atomicJSON};
