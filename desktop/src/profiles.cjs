'use strict';
const {randomUUID}=require('node:crypto');
const CATALOG='__application__';
class Profiles {
 constructor(store){
  this.store=store;this.logins=new Map();
  this.rows=store.get(CATALOG,'desktop','profiles').profiles??[{id:'primary',name:'默认 LPM',host:'pokefleet'}];
  this.active=store.get(CATALOG,'desktop','active').active??'primary';
  if(!this.rows.length)this.rows=[{id:'primary',name:'默认 LPM',host:'pokefleet'}];
  if(!this.rows.some(p=>p.id===this.active))this.active=this.rows[0].id;
 }
 get(id){const row=this.rows.find(p=>p.id===id);if(!row)throw new Error('LPM 空间不存在');return row;}
 origin(id){return 'app://'+this.get(id).host;}
 fromHost(host){return this.rows.find(p=>p.host===host);}
 save(){this.store.set(CATALOG,'desktop',{profiles:this.rows,active:this.active});}
 select(id){this.get(id);this.active=id;this.save();}
 create(name){
  const id='p-'+randomUUID().replaceAll('-','');const row={id,host:id,name:String(name||'新 LPM').trim().slice(0,40)};
  this.rows.push(row);this.save();return row;
 }
 rename(id,name){const row=this.get(id);row.name=String(name||'LPM').trim().slice(0,40);this.save();return row;}
 identity(id){return this.store.get(id,'desktop','identity').identity??'';}
 reserveLogin(id,username){
  this.get(id);username=String(username).trim().toLowerCase();
  const bound=this.identity(id);
  if(bound&&bound!==username)throw new Error('此空间已绑定 '+bound+'，请在左侧添加另一个 LPM 空间');
  const existing=this.rows.find(row=>row.id!==id&&this.identity(row.id)===username);
  if(existing)throw new Error('此 LPM 已在「'+existing.name+'」中，请切换到该空间，避免重复运行');
  if(this.logins.has(username)&&this.logins.get(username).id!==id)throw new Error('此 LPM 正在另一个空间登录，请稍后切换');
  const entry=this.logins.get(username)??{id,count:0};entry.count++;this.logins.set(username,entry);
  return success=>{if(success&&username)this.store.set(id,'desktop',{identity:username});if(--entry.count===0)this.logins.delete(username);};
 }
 remove(id){
  this.get(id);
  if([...this.logins.values()].some(row=>row.id===id))throw Error('此空间正在登录，请等待登录结束');
  if(this.rows.length===1)throw Error('至少保留一个空间；如需更换账号，请先添加新空间');
  this.rows=this.rows.filter(row=>row.id!==id);if(this.active===id)this.active=this.rows[0].id;this.save();return this.active;
 }
 list(){return this.rows.map(row=>({...row,identity:this.identity(row.id)}));}
}
const groupKeys=new Set(['pokefleet_fleet_form','pokefleet_symbiosis_pages_v1']);
function groupKey(key,group){return group&&group!=='default'&&groupKeys.has(key)?`${key}_group_${group}`:key;}
function scopedStorage(store,profile,area,group,method,args){
 if(method==='storage.get'){
  const keys=args.keys;
  if(keys==null){const values=store.get(profile,area);for(const k of groupKeys){const scoped=groupKey(k,group);if(scoped===k)continue;delete values[k];if(Object.hasOwn(values,scoped))values[k]=values[scoped];}return values;}
  const names=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys);
  const data=store.get(profile,area,names.map(k=>groupKey(k,group)));
  return Object.fromEntries(names.filter(k=>Object.hasOwn(data,groupKey(k,group))||(!Array.isArray(keys)&&typeof keys==='object')).map(k=>[k,Object.hasOwn(data,groupKey(k,group))?data[groupKey(k,group)]:keys[k]]));
 }
 if(method==='storage.set')return store.set(profile,area,Object.fromEntries(Object.entries(args.values).map(([k,v])=>[groupKey(k,group),v])));
 return store.remove(profile,area,(Array.isArray(args.keys)?args.keys:[args.keys]).map(k=>groupKey(k,group)));
}
module.exports={Profiles,scopedStorage};
