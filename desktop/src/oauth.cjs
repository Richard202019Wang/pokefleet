'use strict';
const http=require('node:http');const crypto=require('node:crypto');
const SCOPE='https://www.googleapis.com/auth/drive.appdata';
class GoogleOAuth {
 constructor(store,openExternal,fetcher=fetch){this.store=store;this.openExternal=openExternal;this.fetcher=fetcher;this.pending=null;}
 async token(profile,clientId,interactive=false){
  if(!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId))throw new Error('请填写 Desktop app 类型的 Google OAuth Client ID');
  if(this.pending)return this.pending;
  this.pending=this.obtain(profile,clientId,interactive).finally(()=>{this.pending=null;});return this.pending;
 }
 async exchange(profile,clientId,fields){
  const secret=this.store.get(profile,'desktop','googleClientSecret').googleClientSecret;
  const r=await this.fetcher('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({client_id:clientId,...(secret?{client_secret:secret}:{}),...fields}),signal:AbortSignal.timeout(30000)});
  const data=await r.json();if(!r.ok)throw new Error(`Google 授权失败：${data.error??r.status}`);
  if(!data.access_token||!Number.isFinite(Number(data.expires_in)))throw new Error('Google Token 返回格式不正确');
  return data;
 }
 async obtain(profile,clientId,interactive){
  const saved=this.store.get(profile,'desktop','googleToken').googleToken;
  if(!interactive&&saved?.clientId===clientId){
   if(saved.expiresAt>Date.now()+60000)return saved;
   if(saved.refresh_token){const data=await this.exchange(profile,clientId,{grant_type:'refresh_token',refresh_token:saved.refresh_token});
    const result={...saved,...data,expiresAt:Date.now()+data.expires_in*1000};this.store.set(profile,'desktop',{googleToken:result});return result;}
  }
  if(!interactive)throw new Error('请先连接 Google Drive；桌面版需重新授权');
  const state=crypto.randomBytes(32).toString('base64url'),verifier=crypto.randomBytes(48).toString('base64url');
  const challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
  let finish,fail;
  const received=new Promise((r,j)=>{finish=r;fail=j;});received.catch(()=>{});
  const server=http.createServer((req,res)=>{
   const u=new URL(req.url,'http://127.0.0.1');
   if(u.pathname!=='/drive'||u.searchParams.get('state')!==state){res.writeHead(400);res.end('Invalid authorization response');return;}
   const code=u.searchParams.get('code');
   res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<meta charset="utf-8"><p>授权结果已接收，可以关闭此页面并返回 PokeFleet。</p>');
   if(!code||u.searchParams.has('error'))fail(new Error('Google 授权被取消或拒绝'));else finish(code);
  });
  let timeout;
  try{
   await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
   timeout=setTimeout(()=>fail(new Error('Google 授权等待超时，请重新连接')),180000);
   const redirect=`http://127.0.0.1:${server.address().port}/drive`;
   const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:SCOPE,state,code_challenge:challenge,code_challenge_method:'S256',access_type:'offline',prompt:'consent'}).toString();
   await this.openExternal(url.href);
   const code=await received;
   const data=await this.exchange(profile,clientId,{code,code_verifier:verifier,redirect_uri:redirect,grant_type:'authorization_code'});
   if(!data.scope?.split(' ').includes(SCOPE))throw new Error('未授予 Drive 应用备份权限');
   const result={...data,clientId,expiresAt:Date.now()+data.expires_in*1000};this.store.set(profile,'desktop',{googleToken:result});return result;
  }finally{clearTimeout(timeout);server.closeAllConnections();await new Promise(r=>server.close(r));}
 }
}
module.exports={GoogleOAuth,SCOPE};
