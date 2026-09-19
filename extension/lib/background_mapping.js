// Game IDs are never inferred from the community catalog's database IDs.
export const MAPPING_SCHEMA = 1;
const validId = value => Number.isSafeInteger(Number(value)) && Number(value)>0 && Number(value)<100000;
export function pixelDistance(a,b){
 if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||!a.length)return Infinity;
 return a.reduce((sum,v,i)=>sum+Math.abs(v-b[i]),0)/(a.length*255);
}
export function matchBackgroundImage(image,game){
 if(!image)return {status:'unavailable',ids:[]};
 const entries=Object.entries(game).filter(([id])=>validId(id));
 const exact=entries.filter(([,v])=>image.sha256&&v.sha256===image.sha256||image.pixelHash&&v.pixelHash===image.pixelHash&&v.width===image.width&&v.height===image.height).map(([id])=>Number(id));
 if(exact.length===1)return {status:'verified',id:exact[0],ids:exact,method:'identical-image'};
 if(exact.length>1)return {status:'ambiguous',ids:exact,method:'shared-image'};
 const candidates=entries.map(([id,v])=>({id:Number(id),distance:pixelDistance(image.preview,v.preview)})).filter(x=>x.distance<0.12).sort((a,b)=>a.distance-b.distance).slice(0,3);
 const best=candidates[0],runner=candidates[1];
 if(best&&best.distance<0.015&&(!runner||runner.distance-best.distance>0.04)){
  const other=game[best.id],detail=pixelDistance(image.detail,other.detail);
  const texture=(image.preview??[]).reduce((n,v,i,a)=>i>=3?n+Math.abs(v-a[i-3]):n,0)/(Math.max(1,(image.preview?.length??0)-3)*255);
  if(detail<0.012&&texture>0.008)return {status:'verified',id:best.id,ids:[best.id],method:'resized-image',distance:detail};
 }
 return {status:candidates.length?'candidate':'unmapped',ids:candidates.map(x=>x.id),candidates,method:'visual-candidate'};
}
export function resolveBackgroundMappings(keys,state,legacy={}){
 const mappings={},evidence={},pending={};
 for(const key of new Set(keys)){
  const image=state.catalog?.[key],result=matchBackgroundImage(image,state.game??{});
  const trusted=state.verified?.[key];
  // Explicitly reviewed mappings are tied to both files' hashes, never a name alone.
  const reviewed=trusted&&validId(trusted.id)&&image?.sha256===trusted.catalogHash&&state.game?.[trusted.id]?.sha256===trusted.gameHash;
  if(result.status==='verified'){mappings[key]=result.id;evidence[key]=result;}
  else if(reviewed){mappings[key]=Number(trusted.id);evidence[key]={status:'verified',id:Number(trusted.id),method:trusted.method??'reviewed-image'};}
  else if(validId(legacy[key])){mappings[key]=Number(legacy[key]);evidence[key]={status:'legacy',id:Number(legacy[key]),method:'bundled-mapping'};}
  else pending[key]=result;
 }
 return {mappings,evidence,pending};
}
export function remapBackgroundTargets(targets,resolution){
 return targets.map(t=>{
  if(t.category!=='background'||!t.backgroundKey)return t;
  const id=resolution.mappings[t.backgroundKey]??null;
  const {form,costume,gender,shiny,normalForms,...rest}=t;
  return {...rest,id:`background:${t.speciesId}:${t.backgroundKey}`,backgroundId:id,mapping:id==null?'unmapped':'exact',matchMode:'background-any-form',mappingEvidence:resolution.evidence[t.backgroundKey]??null,mappingCandidates:resolution.pending[t.backgroundKey]?.ids??[],mappingStatus:resolution.pending[t.backgroundKey]?.status??'verified'};
 });
}
