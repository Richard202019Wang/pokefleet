'use strict';
const LPM_HOME='https://play.livepokemap.com/';
function isLpmURL(value){try{const u=new URL(value);return u.origin===new URL(LPM_HOME).origin&&!u.username&&!u.password;}catch{return false;}}
function isSyncMutation(url,method='GET'){
 if(!isLpmURL(url)||!['POST','PUT','PATCH','DELETE'].includes(method.toUpperCase()))return false;
 const p=new URL(url).pathname;
 return /^\/api\/session\/(activate|deactivate|focus|tether|untether)$/.test(p)||/^\/api\/automation\/tasks(?:\/[^/]+\/stop)?$/.test(p);
}
function succeeded(response){
 if(!response||response.status<200||response.status>=300)return false;
 try{const value=JSON.parse(new TextDecoder().decode(response.body));return value?.ok!==false&&value?.success!==false&&!value?.error;}catch{return true;}
}
function sessionFingerprint(response){
 if(!succeeded(response))return null;
 try{const value=JSON.parse(new TextDecoder().decode(response.body));if(!Array.isArray(value.sessions))return null;
  return JSON.stringify([value.focused_credential_id??null,value.sessions.map(s=>[String(s.credential_id),s.status??s.state??null,s.tethered_to??null]).sort((a,b)=>a[0].localeCompare(b[0]))]);
 }catch{return null;}
}
// One pending generation per workspace. Events received during a load remain pending.
class SyncQueue {
 constructor({quiet=5000,minGap=15000,maxWait=30000}={}){Object.assign(this,{quiet,minGap,maxWait,generation:0,ack:0,firstAt:0,changedAt:0,lastStart:null});}
 change(now){if(!this.pending)this.firstAt=now;this.changedAt=now;this.generation++;}
 get pending(){return this.generation>this.ack;}
 due(now){return this.pending&&(this.lastStart===null||now-this.lastStart>=this.minGap)&&(now-this.changedAt>=this.quiet||now-this.firstAt>=this.maxWait);}
 start(now){this.lastStart=now;return this.generation;}
 complete(generation){this.ack=Math.max(this.ack,generation);}
}
module.exports={LPM_HOME,isLpmURL,isSyncMutation,succeeded,sessionFingerprint,SyncQueue};
