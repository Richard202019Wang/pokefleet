import {getMeta,setMeta} from '../lib/inventory_db.js';
import {normalizeLeek,normalizeBackgrounds} from '../lib/collection_catalog.js';
import {remapBackgroundTargets} from '../lib/background_mapping.js';
import {backgroundResolution,refreshBackgroundMapping,loadBackgroundMapping} from './background-mapping-store.js';
const KEY='collection-variants-v4';let current,identity,backgroundMap,pending,pendingForce,loading;
async function applyMapping(value){
 const resolution=await backgroundResolution(value.backgrounds,backgroundMap),mapping=await loadBackgroundMapping();
 return {...value,backgrounds:remapBackgroundTargets(value.backgrounds,resolution),mappingSummary:{total:Object.keys(resolution.mappings).length+Object.keys(resolution.pending).length,matched:Object.keys(resolution.mappings).length,pending:Object.keys(resolution.pending).length,checkedAt:mapping.lastCheck?.at??mapping.updatedAt,errors:mapping.errors??[]}};
}
export async function loadVariantCatalog(){
 if(current)return current;if(loading)return loading;
 loading=(async()=>{
  const [ids,bgs,bundle,saved]=await Promise.all([fetch('catalogs/identity.json').then(r=>r.json()),fetch('catalogs/background-map.json').then(r=>r.json()),fetch('catalogs/variants-source.json').then(r=>r.json()),getMeta(KEY)]);
  identity=ids;backgroundMap=bgs;
  const base=saved?.schema===4?saved:{schema:4,checkedAt:0,updatedAt:bundle.updatedAt,leek:normalizeLeek(bundle.leek,ids),backgrounds:normalizeBackgrounds(bundle.backgrounds,ids,bgs),errors:[]};
  // Re-evaluate persisted targets against the new mapping instead of trusting old `unmapped` flags.
  if(saved?.schema===4&&Date.parse(bundle.updatedAt)>(saved.backgroundsUpdatedAt??(Date.parse(saved.updatedAt)||0))){base.backgrounds=normalizeBackgrounds(bundle.backgrounds,ids,bgs);base.updatedAt=bundle.updatedAt;}
  current=await applyMapping(base);await setMeta(KEY,current);return current;
 })().finally(()=>{loading=null;});return loading;
}
export async function refreshVariantCatalog(force=false,{onProgress=()=>{}}={}){
 await loadVariantCatalog();
 if(pending){
  if(force&&!pendingForce){await pending;return refreshVariantCatalog(true,{onProgress});}
  return pending;
 }
 if(!force&&Date.now()-(current.checkedAt??0)<10*60*1000)return current;
 pendingForce=force;
 pending=(async()=>{let next={...current,errors:[],checkedAt:Date.now()};
  const sources=[['leek','https://leekduck.com/shiny/pms.json',d=>normalizeLeek(d,identity)],['backgrounds','https://pogotrades.com/api/pokemon/search?is_background_only=1',d=>normalizeBackgrounds(d.results,identity,backgroundMap)]];
  await Promise.all(sources.map(async([key,url,normalize])=>{try{const response=await fetch(url,{signal:AbortSignal.timeout(12000),cache:'no-cache'});if(!response.ok)throw Error();const rows=normalize(await response.json());if(rows.length<10)throw Error();next[key]=rows;next[key+'UpdatedAt']=Date.now();}catch{next.errors.push(key==='leek'?'形态与装扮目录更新失败，保留上次版本':'背景目录更新失败，保留上次版本');}}));
  await refreshBackgroundMapping(next.backgrounds,{force,onProgress});next=await applyMapping(next);
  await setMeta(KEY,next);current=next;return next;
 })().finally(()=>{pending=null;});return pending;
}
