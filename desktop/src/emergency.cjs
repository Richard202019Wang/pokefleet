'use strict';
const KEY='emergencyStop',LOCAL='pokefleet_disconnect_all_v1';
const adventureCleanup=(p,method,body)=>{if(p!=='/api/game/adventure_effect/auto'||method!=='POST')return false;try{const b=typeof body==='string'?JSON.parse(body):body instanceof Uint8Array?JSON.parse(new TextDecoder().decode(body)):body;return b?.enabled===false;}catch{return false;}};
const cleanup=p=>/^\/api\/session\/(deactivate|untether)$/.test(p)||/^\/api\/automation\/tasks\/[^/]+\/stop$/.test(p);
class EmergencyStop {
 constructor(io){this.io=io;this.delivering=new Set();this.errors=new Map();this.releasing=false;}
 state(){return this.io.store.get('_app','desktop',KEY)[KEY]||{held:false,targets:[]};}
 save(value){this.io.store.set('_app','desktop',{[KEY]:value});}
 guard(url,method='GET',body){
  if(!this.state().held)return;const u=new URL(url);if(u.hostname==='play.livepokemap.com'&&!/^(GET|HEAD)$/i.test(method)&&!cleanup(u.pathname)&&!adventureCleanup(u.pathname,method,body)&&u.pathname!=='/api/auth/login')throw Error('紧急停止保护中：所有 LPM 空间禁止新操作，请在运行中心手动解除保护');
 }
 start({acknowledge=false}={}){
  if(!acknowledge)throw Error('请确认紧急停止所有已登录 LPM 空间（含车头和保留账号）');
  if(this.releasing)throw Error('正在解除保护，请等待');
  const previous=this.state(),targets=[...new Map([...(previous.held?previous.targets:[]),...this.io.targets()].map(r=>[r.id,r])).values()];
  this.save({held:true,startedAt:previous.held?previous.startedAt:Date.now(),targets});
  // Durable global gate is active before aborting client waits or asking engines.
  this.io.abort();this.errors.clear();for(const target of targets)void this.deliver(target.id);return this.status();
 }
 async deliver(id){
  if(this.delivering.has(id)||!this.state().held)return;this.delivering.add(id);
  try{const r=await this.io.send(id,{cmd:'disconnectAllStart',acknowledge:true,emergency:true});if(!r?.ok)throw Error(r?.error||'引擎未响应');this.errors.delete(id);}catch(e){this.errors.set(id,e.message);}finally{this.delivering.delete(id);}
 }
 engineReady(id){const s=this.state();if(!s.held&&s.forcedReleaseAt){
  if(s.targets.some(t=>t.id===id))void Promise.resolve().then(()=>this.io.send(id,{cmd:'disconnectAllRelease',force:true})).catch(e=>this.errors.set(id,e.message));return;
 }if(s.held){if(!s.targets.some(t=>t.id===id)){const t=this.io.targets().find(t=>t.id===id);if(t){s.targets.push(t);this.save(s);}}if(this.state().targets.some(t=>t.id===id))void this.deliver(id);}}
 status(){const s=this.state();return {...s,profiles:(s.targets||[]).map(t=>({...t,result:this.io.store.get(t.id,'local',LOCAL)[LOCAL]||null,error:this.errors.get(t.id)||'',delivering:this.delivering.has(t.id)}))};}
 guardCommand(args){
  if(!this.state().held)return;const cmd=args.cmd||'';
  const starts=/^(start|resume|dispatch|restart|retryFailed|shopStart|rename(Start|Resume|Reconcile)|training(Start|Queue|Resume|ReadAccounts|Reconcile)|inventoryCandy(Use|Prepare|CapacityStart)|inventoryCleanupStart|daily(Start|Scan|NameStart|NameResume|GiftStart)|rosterFollowupStart|captureOnlineInventory|configureInventoryCapture|importAccounts|saveSchedule)/.test(cmd)||cmd==='batchActivate';
  const resumes=(cmd==='controlRun'||cmd==='controlRefill')&&!['pauseAdmissions','pause','stop','skip'].includes(args.action)||cmd==='relayControl'&&args.action==='start'||cmd==='toggleSchedule'&&args.enabled||cmd==='scheduleQueueControl'&&!(args.action==='pause'&&args.value===true)&&args.action!=='delete';
  if(starts||resumes||cmd==='disconnectAllRelease')throw Error('紧急停止保护中，请先在运行中心手动解除保护');
 }
 async refresh(){
  const s=this.state();if(s.held&&!this.releasing&&s.targets.length&&s.targets.every(t=>{const r=this.io.store.get(t.id,'local',LOCAL)[LOCAL];return !this.delivering.has(t.id)&&r?.emergency&&r.state==='done'&&r.sourcesStopped;})){try{await this.release({force:true});}catch(e){this.errors.set('release',e.message);}}
  return this.status();
 }
 async release({force=false}={}){
  const s=this.state();if(!s.held)return this.status();
  if(force){
   // Unlock immediately. Per-engine releases are dispatched but never block the desktop UI.
   const at=Date.now();this.save({...s,held:false,releasedAt:at,forcedReleaseAt:at});
   for(const t of s.targets)void Promise.resolve().then(()=>this.io.send(t.id,{cmd:'disconnectAllRelease',force:true})).then(r=>{if(!r?.ok)this.errors.set(t.id,r?.error||'引擎未响应，重启引擎后将再次解除');else this.errors.delete(t.id);}).catch(e=>this.errors.set(t.id,e.message));
   return this.status();
  }
  if(this.releasing)throw Error('正在解除保护');
  if(s.targets.some(t=>this.delivering.has(t.id)))throw Error('正在通知引擎停止，请稍后核对');
  for(const t of s.targets){const r=this.io.store.get(t.id,'local',LOCAL)[LOCAL];if(!r?.emergency||r.state!=='done'||!r.sourcesStopped)throw Error(t.name+' 尚未确认停止，请先重试清理');}
  this.releasing=true;try{for(const t of s.targets){const r=await this.io.send(t.id,{cmd:'disconnectAllRelease'});if(!r?.ok)throw Error(t.name+'：'+(r?.error||'未能确认停止'));}
   const current=this.state();if(current.targets.some(t=>!s.targets.some(old=>old.id===t.id))||this.io.targets().some(t=>!s.targets.some(old=>old.id===t.id)))throw Error('有新登录的 LPM 空间，请等待停止结果后再解除保护');
   this.save({...current,held:false,releasedAt:Date.now()});return this.status();
  }finally{this.releasing=false;}
 }
}
module.exports={EmergencyStop,adventureCleanup};
