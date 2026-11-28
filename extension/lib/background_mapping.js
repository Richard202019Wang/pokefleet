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
// A user's in-game observation is independent of a resized image match. It
// still refers to a particular catalog asset, so a replaced asset needs review.
export function resolveBackgroundMappings(keys, state, legacy = {}) {
 const mappings = {}, evidence = {}, pending = {};
 for (const key of new Set(keys)) {
  const image = state.catalog?.[key], result = matchBackgroundImage(image, state.game ?? {});
  const reviewed = state.verified?.[key], observed = state.observations?.[key];
  const previous = observed?.id ?? reviewed?.id ?? legacy[key];
  const changed = state.originalHashes && (
   image?.sha256 !== state.originalHashes.catalog[key] ||
   state.game?.[previous]?.sha256 !== state.originalHashes.game[previous]
  );
  const verifiedPair = reviewed && validId(reviewed.id) && reviewed.catalogHash && reviewed.gameHash &&
   image?.sha256 === reviewed.catalogHash && state.game?.[reviewed.id]?.sha256 === reviewed.gameHash;
  const validObservation = observed && validId(observed.id) && observed.catalogHash && image?.sha256 === observed.catalogHash;
  const disagrees = validId(previous) && (result.status === 'verified' && result.id !== Number(previous) ||
   result.ids.length > 0 && !result.ids.includes(Number(previous)));
  let accepted;
  if (!disagrees && validObservation) {
   accepted = {status:'verified', id:Number(observed.id), method:'inventory-observation', basis:observed.basis};
  } else if (!disagrees && result.status !== 'ambiguous') {
   if (result.status === 'verified') accepted = result;
   else if (verifiedPair) accepted = {status:'verified', id:Number(reviewed.id), method:reviewed.method ?? 'reviewed-image'};
   else if (!reviewed && !observed && !changed && validId(legacy[key])) {
    accepted = {status:'legacy', id:Number(legacy[key]), method:'bundled-mapping'};
   }
  }
  if (accepted) {
   mappings[key] = accepted.id;
   evidence[key] = accepted;
  } else if (validId(previous)) {
   pending[key] = {...result, status:'conflict', previousId:Number(previous)};
  } else pending[key] = result;
 }
 return {mappings, evidence, pending};
}
export function remapBackgroundTargets(targets,resolution){
 return targets.map(t=>{
  if(t.category!=='background'||!t.backgroundKey)return t;
  const id=resolution.mappings[t.backgroundKey]??null;
  const {form,costume,gender,shiny,normalForms,...rest}=t;
  return {...rest,id:`background:${t.speciesId}:${t.backgroundKey}`,backgroundId:id,mapping:id==null?'unmapped':'exact',matchMode:'background-any-form',mappingEvidence:resolution.evidence[t.backgroundKey]??null,mappingCandidates:resolution.pending[t.backgroundKey]?.ids??[],mappingPreviousId:resolution.pending[t.backgroundKey]?.previousId??null,mappingStatus:resolution.pending[t.backgroundKey]?.status??resolution.evidence[t.backgroundKey]?.status??'unmapped'};
 });
}
