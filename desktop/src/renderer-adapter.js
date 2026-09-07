// Installed before any core module. Same-origin assets keep native fetch;
// approved remote calls go through the main process without disabling CORS.
const nativeFetch=window.fetch.bind(window);
window.fetch=async(input,options={})=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href);
 if(!/^https?:$/.test(url.protocol))return nativeFetch(input,options);
 const request=new Request(url,input instanceof Request?input:undefined);
 const method=options.method??request.method,signal=options.signal??request.signal;
 const id=crypto.randomUUID();if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
 const abort=()=>pfDesktop.abort(id);signal?.addEventListener('abort',abort,{once:true});
 try{
  let body=options.body;
  if(body instanceof Blob)body=new Uint8Array(await body.arrayBuffer());
  if(body===undefined&&!['GET','HEAD'].includes(method))body=new Uint8Array(await request.arrayBuffer());
  const r=await pfDesktop.fetch({id,url:url.href,method,headers:Object.fromEntries(new Headers(options.headers??request.headers)),body});
  if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
  return new Response([204,205,304].includes(r.status)?null:r.body,{status:r.status,statusText:r.statusText,headers:r.headers});
 }catch(e){if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');throw e;}
 finally{signal?.removeEventListener('abort',abort);}
};
