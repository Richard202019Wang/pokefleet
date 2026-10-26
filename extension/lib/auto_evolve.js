import {TRAINING_DEFAULTS,evolutionBranches,evolutionBlock,evolutionCost,planPokemon} from './training_plan.js';
export function autoEvolveOptions(input={}) {
 return {...TRAINING_DEFAULTS,execution:input.execution||'rotation',concurrency:input.concurrency||1,unattended:input.unattended===true,evolve:'target',power:'keep',partial:false,useRareCandy:false,useRareXL:false};
}
export function autoEvolveProtected(row,catalog,buddyId=null){
 const p=catalog.pokemon?.[row.speciesId];
 return !p||!!(row.shiny||row.lucky||row.favorite||row.buddy||row.gigantamax||p.legendary||p.mythical||Number(row.iv)>=100||(Number(row.attackIv)===15&&Number(row.defenseIv)===15&&Number(row.staminaIv)===15)||(buddyId&&String(row.instanceId)===String(buddyId)));
}
export function autoEvolutionCandidates(rows,catalog,resourcesFor,options={},attempted=[],buddyId=null){
 const skipped=new Set(attempted),result=[];
 for(const row of rows){
  if(skipped.has(row.key)||autoEvolveProtected(row,catalog,buddyId))continue;
  for(const branch of evolutionBranches(catalog,row)){
   if(branch.item_required||evolutionBlock(catalog,row,branch))continue;
   try{
    const cost=evolutionCost(catalog,row,branch),planOptions={...autoEvolveOptions(options),targetDex:branch.target_dex_id,targetForm:branch.target_form||0};
    const plan=planPokemon(catalog,row,resourcesFor(row),planOptions);
    if(plan.path.length!==1||plan.path[0].target_dex_id!==branch.target_dex_id)continue;
    result.push({...row,autoPlanOptions:planOptions,autoCandy:cost.candy});
   }catch{/* Cannot fund or verify this branch; consider the next candidate. */}
  }
 }
 const num=v=>Number.isFinite(v)?v:-1;
 result.sort((a,b)=>a.autoCandy-b.autoCandy||num(b.iv)-num(a.iv)||num(b.cp)-num(a.cp)||String(a.key).localeCompare(String(b.key))||a.autoPlanOptions.targetDex-b.autoPlanOptions.targetDex);
 return result;
}

export function buddyPokemonId(payload){const p=payload?.data??payload;return p?.buddy_pokemon?.id??p?.buddy_pokemon?.pokemon_id??p?.buddy_pokemon_id??p?.buddy?.pokemon_id??p?.buddy?.id??null;}
