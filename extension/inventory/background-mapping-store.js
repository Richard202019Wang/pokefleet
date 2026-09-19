import {getMeta,setMeta} from '../lib/inventory_db.js';
import {resolveBackgroundMappings,MAPPING_SCHEMA} from '../lib/background_mapping.js';
const KEY='collection-background-mapping-v1';
const INDEX='https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/index.json';
const GAME='https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/';
const CATALOG='https://pogotrades.com/images/BgImage/';
let state,loading,flight;
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const validKey=s=>typeof s==='string'&&/^[A-Za-z0-9_. -]+\.png$/.test(s);
export async function fingerprintBackground(blob){
 if(blob.size>5*1024*1024)throw Error('背景图片过大');
 const sha256=await digest(await blob.arrayBuffer());
 const bitmap=await createImageBitmap(blob);
 try{
  if(bitmap.width>4096||bitmap.height>4096)throw Error('背景图片尺寸异常');
  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const pixelHash=await digest(pixels);
  // Use the same integer pixel bins as the bundled evidence builder. Browser
  // canvas resize filters vary across platforms and must not change ownership.
  const sample=size=>{const out=[];for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const x0=Math.ceil(x*canvas.width/size),x1=Math.ceil((x+1)*canvas.width/size),y0=Math.ceil(y*canvas.height/size),y1=Math.ceil((y+1)*canvas.height/size),sum=[0,0,0];let count=0;
   for(let sy=y0;sy<y1;sy++)for(let sx=x0;sx<x1;sx++){const i=(sy*canvas.width+sx)*4,a=pixels[i+3]/255;for(let c=0;c<3;c++)sum[c]+=pixels[i+c]*a+255*(1-a);count++;}
   out.push(...sum.map(n=>Math.round(n/Math.max(1,count))));
  }return out;};const preview=sample(16),detail=sample(32);
  return {sha256,pixelHash,width:bitmap.width,height:bitmap.height,preview,detail};
 }finally{bitmap.close();}
}
export function loadBackgroundMapping(){
 if(state)return Promise.resolve(state);if(loading)return loading;
 loading=(async()=>{
  const [bundle,saved]=await Promise.all([fetch('catalogs/background-mapping.json').then(r=>{if(!r.ok)throw Error('背景对应目录读取失败');return r.json();}),getMeta(KEY)]);
  const cache=saved?.schema===MAPPING_SCHEMA?saved:{};
  // A newer bundle refreshes old fingerprints, so upgrades repair stale cached matches.
  const fresh=Date.parse(bundle.updatedAt??0)>Date.parse(cache.bundleAt??0);
  state={...bundle,...cache,schema:MAPPING_SCHEMA,game:fresh?{...cache.game,...bundle.game}:{...bundle.game,...cache.game},catalog:fresh?{...cache.catalog,...bundle.catalog}:{...bundle.catalog,...cache.catalog},verified:{...cache.verified,...bundle.verified},bundleAt:bundle.updatedAt};
  return state;
 })().finally(()=>{loading=null;});return loading;
}
export async function backgroundResolution(targets,legacy={}){
 const data=await loadBackgroundMapping();return resolveBackgroundMappings(targets.map(t=>t.backgroundKey).filter(Boolean),data,legacy);
}
export async function refreshBackgroundMapping(targets,{force=false,onProgress=()=>{}}={}){
 await loadBackgroundMapping();if(flight)return flight;
 const keys=[...new Set(targets.map(t=>t.backgroundKey).filter(validKey))];
 if(!force&&Date.now()-(state.checkedAt??0)<86400000&&keys.every(k=>state.catalog[k]))return state;
 flight=(async()=>{
  const next={...state,game:{...state.game},catalog:{...state.catalog},checkedAt:Date.now(),errors:[]};
  let names=[];
  try{const r=await fetch(INDEX,{cache:'no-cache',credentials:'omit',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error();const data=await r.json();if(!Array.isArray(data)||data.length>4096)throw Error();names=data.filter(x=>/^[1-9]\d{0,4}\.png$/.test(x));if(!names.length)throw Error();next.indexAt=Date.now();}
  catch{next.errors.push('编号背景索引更新失败，保留已有对应');names=Object.keys(next.game).map(id=>id+'.png');}
  // Ordinary checks only fetch new/missing images; explicit repair also verifies changed bytes.
  const revalidate=force||Date.now()-(state.imagesCheckedAt??(Date.parse(state.updatedAt)||0))>7*86400000;
  const jobs=[...names.filter(n=>revalidate||!next.game[n.slice(0,-4)]).map(n=>({kind:'game',key:n.slice(0,-4),url:GAME+n})),...keys.filter(k=>revalidate||!next.catalog[k]).map(k=>({kind:'catalog',key:k,url:CATALOG+encodeURIComponent(k)}))];
  let cursor=0,done=0,failed=0;
  const started=Date.now();onProgress({done,total:jobs.length,failed});
  await Promise.all(Array.from({length:4},async()=>{while(cursor<jobs.length&&Date.now()-started<240000){const job=jobs[cursor++];try{
   const r=await fetch(job.url,{cache:force?'no-cache':'default',credentials:'omit',signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error();const blob=await r.blob();const sha=await digest(await blob.arrayBuffer());
   if(sha!==next[job.kind][job.key]?.sha256)next[job.kind][job.key]=await fingerprintBackground(blob);
  }catch{failed++;}done++;onProgress({done,total:jobs.length,failed});}}));
  if(cursor<jobs.length){failed+=jobs.length-cursor;next.errors.push('本次检查达到时间上限，剩余图片下次继续');}
  if(failed)next.errors.push(`${failed} 张背景原图未完成读取，沿用已验证对应`);
  if(revalidate&&!failed)next.imagesCheckedAt=Date.now();
  next.lastCheck={done,total:jobs.length,failed,at:Date.now()};
  await setMeta(KEY,next);state=next;return state;
 })().finally(()=>{flight=null;});return flight;
}
