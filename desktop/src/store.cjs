'use strict';
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');

class ProfileStore {
  constructor(file, crypto) {
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    this.crypto=crypto;
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS kv (profile TEXT NOT NULL, area TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(profile,area,key));');
    fs.chmodSync(file,0o600);
    this.read=this.db.prepare('SELECT key,value FROM kv WHERE profile=? AND area=?');
    this.readKeys=this.db.prepare('SELECT key FROM kv WHERE profile=? AND area=?');
    this.readOne=this.db.prepare('SELECT value FROM kv WHERE profile=? AND area=? AND key=?');
    this.write=this.db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?,?,?)');
    this.del=this.db.prepare('DELETE FROM kv WHERE profile=? AND area=? AND key=?');
    this.session=new Map();
  }
  encode(value) {return this.crypto.encryptString(JSON.stringify(value)).toString('base64');}
  decode(value) {return JSON.parse(this.crypto.decryptString(Buffer.from(value,'base64')));}
  get(profile,area,keys=null) {
    if(area!=='session'&&keys!=null){
      const names=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys);
      const out={};for(const key of names){const row=this.readOne.get(profile,area,key);if(row)out[key]=this.decode(row.value);else if(!Array.isArray(keys)&&typeof keys==='object')out[key]=keys[key];}
      return out;
    }
    const all=area==='session' ? {...this.session.get(profile)}
      : Object.fromEntries(this.read.all(profile,area).map(r=>[r.key,this.decode(r.value)]));
    if(keys==null)return all;
    if(typeof keys==='string')keys=[keys];
    if(Array.isArray(keys))return Object.fromEntries(keys.filter(k=>Object.hasOwn(all,k)).map(k=>[k,all[k]]));
    return Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,Object.hasOwn(all,k)?all[k]:v]));
  }
  getMatching(profile,area,accept) {
    const keys=this.readKeys.all(profile,area).map(row=>row.key).filter(accept);
    return this.get(profile,area,keys);
  }
  set(profile,area,values) {
    if(!values||typeof values!=='object'||Array.isArray(values))throw new Error('Invalid storage values');
    if(area==='session'){this.session.set(profile,{...this.session.get(profile),...structuredClone(values)});return;}
    this.db.exec('BEGIN IMMEDIATE');
    try {for(const [key,value] of Object.entries(values))this.write.run(profile,area,key,this.encode(value));this.db.exec('COMMIT');}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  remove(profile,area,keys) {
    for(const key of Array.isArray(keys)?keys:[keys]) {
      if(area==='session'){const v=this.session.get(profile);if(v)delete v[key];}
      else this.del.run(profile,area,key);
    }
  }
  deleteProfile(profile) { if(profile==='__application__')throw Error('Cannot delete catalog');this.db.prepare('DELETE FROM kv WHERE profile=?').run(profile);this.session.delete(profile); }
  close(){this.db.close();}
}
module.exports={ProfileStore};
