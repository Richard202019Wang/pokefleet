'use strict';
const READ_HOSTS=new Set(['api.github.com','raw.githubusercontent.com','cdn.jsdelivr.net','icons.pogomap.fr']);
function allowedRequest(url,method='GET',role='ui') {
 const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.port)throw new Error('不允许的请求地址');
 const m=method.toUpperCase();
 if(m==='GET'&&u.hostname==='play.livepokemap.com'&&/^\/assets\/UICONS_OS_128\/(pokemon|background)\/index\.json$/.test(u.pathname)&&!u.search)return true;
 if(u.hostname==='pogoapi.net'&&m==='GET'&&['/api/v1/released_pokemon.json','/api/v1/shiny_pokemon.json'].includes(u.pathname)&&!u.search)return true;
 if(m==='GET'&&u.hostname==='leekduck.com'&&u.pathname==='/shiny/pms.json'&&!u.search)return true;
 if(m==='GET'&&u.hostname==='pogotrades.com'&&/^\/images\/BgImage\/[A-Za-z0-9_.% -]+\.png$/.test(u.pathname)&&!u.search)return true;
 if(m==='GET'&&u.hostname==='pogotrades.com'&&u.pathname==='/api/pokemon/search'&&u.search==='?is_background_only=1')return true;
 if(READ_HOSTS.has(u.hostname)&&['GET','HEAD'].includes(m))return true;
 if(role!=='engine')throw new Error('只有任务引擎可以调用业务接口');
 if(u.hostname==='play.livepokemap.com'&&u.pathname.startsWith('/api/'))return true;
 if(u.hostname==='www.googleapis.com'&&/^\/(upload\/)?drive\/v3\//.test(u.pathname))return true;
 if(u.hostname==='discord.com'&&u.pathname.startsWith('/api/webhooks/'))return true;
 if(u.hostname==='www.pushplus.plus'&&u.pathname==='/send'&&m==='POST')return true;
 throw new Error('请求不在允许范围');
}
class NetworkGateway {
 constructor(fetcher=fetch){this.fetcher=fetcher;this.active=new Map();}
 abort(owner,id){this.active.get(owner+':'+id)?.abort();}
 abortOwner(owner){for(const [key,c] of this.active)if(key.startsWith(owner+':'))c.abort();}
 async request(owner,role,args) {
  const {id,url,method='GET',body}=args;allowedRequest(url,method,role);
  if(typeof id!=='string'||id.length>100)throw new Error('Invalid request id');
  const headers=new Headers(args.headers??{});
  for(const key of ['host','cookie','origin','referer','connection'])headers.delete(key);
  const controller=new AbortController(),key=owner+':'+id;this.active.set(key,controller);
  const timeout=setTimeout(()=>controller.abort(new DOMException('Desktop request timed out','TimeoutError')),180000);
  let onAbort;
  const cancelled=new Promise((_,reject)=>{onAbort=()=>reject(controller.signal.reason);controller.signal.addEventListener('abort',onAbort,{once:true});});
  try {
   // No automatic mutation retry here. Core reconciliation owns unknown outcomes.
   return await Promise.race([(async()=>{
    const r=await this.fetcher(url,{method,headers,body:body??undefined,signal:controller.signal,redirect:'error',cache:args.cache==='no-store'?'no-store':undefined});
    if(controller.signal.aborted)throw controller.signal.reason;
    const bytes=new Uint8Array(await r.arrayBuffer());
    if(controller.signal.aborted)throw controller.signal.reason;
    return {status:r.status,statusText:r.statusText,headers:Object.fromEntries(r.headers),body:bytes};
   })(),cancelled]);
  }finally{clearTimeout(timeout);controller.signal.removeEventListener('abort',onAbort);this.active.delete(key);}
 }
}
module.exports={allowedRequest,NetworkGateway};
