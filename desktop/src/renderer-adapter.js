// Installed before any core module. Same-origin assets keep native fetch;
// approved remote calls go through the main process without disabling CORS.
const nativeFetch=window.fetch.bind(window);
// Chromium may already define window.chrome; publish under a unique bridge
// name and extend the renderer object instead of replacing that binding.
Object.assign(window.chrome??(window.chrome={}),window.pfChrome);
window.fetch=async(input,options={})=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href);
 if(!/^https?:$/.test(url.protocol))return nativeFetch(input,options);
 const request=new Request(input instanceof Request?input:url,options);
 const method=request.method,signal=request.signal;
 const id=crypto.randomUUID();if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
 let rejectAbort;
 const cancelled=new Promise((_,reject)=>{rejectAbort=reject;});
 const abort=()=>{pfDesktop.abort(id);rejectAbort(signal.reason??new DOMException('Aborted','AbortError'));};
 signal?.addEventListener('abort',abort,{once:true});
 try{
  // Request serializes JSON, URLSearchParams, Blob and multipart FormData with
  // the correct content-type/boundary before crossing the isolated IPC bridge.
  const r=await Promise.race([(async()=>{
   const body=['GET','HEAD'].includes(method)?undefined:new Uint8Array(await request.arrayBuffer());
   // A cancellation during serialization may arrive before main registered id.
   // Do not dispatch an already-cancelled mutation after that early abort.
   if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
   return pfDesktop.fetch({id,url:url.href,method,headers:Object.fromEntries(request.headers),body,cache:request.cache});
  })(),cancelled]);
  if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
  return new Response([204,205,304].includes(r.status)?null:r.body,{status:r.status,statusText:r.statusText,headers:r.headers});
 }catch(e){if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');throw e;}
 finally{signal?.removeEventListener('abort',abort);}
};
