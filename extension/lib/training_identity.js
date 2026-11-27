import {trainingFormMatches} from './training_plan.js';
import {assertPokemonInstance} from './api.js';
export function evolutionResponseId(response){
 const value=response?.data??response;
 const mon=value?.evolved_pokemon??value?.evolvedPokemon??value?.pokemon;
 const id=value?.new_pokemon_id??mon?.id??mon?.pokemon_uid??mon?.pokemonUid??mon?.pokemon_id??mon?.pokemonId??value?.pokemon_id;
 if(id==null)return null;
 if(typeof id==='number'&&!Number.isSafeInteger(id))return null;
 try{assertPokemonInstance(String(id));return String(id);}catch{return null;}
}
export function resolveEvolvedPokemon(rows,intent,catalog=null){
 const {before,action}=intent,branch=action.branch;
 const atTarget=r=>Number(r.speciesId)===Number(branch.target_dex_id)&&trainingFormMatches(catalog,r.speciesId,r.form,branch.target_form);
 const same=rows.find(r=>String(r.instanceId)===String(before.instanceId));
 if(same)return same;
 const known=new Set(intent.beforeInstanceIds??[]);
 if(intent.resultInstanceId){
  if(intent.resultInstanceId!==String(before.instanceId)&&known.has(intent.resultInstanceId))throw Error('进化回执引用了另一只既有精灵，无法确认本次结果');
  const exact=rows.find(r=>String(r.instanceId)===intent.resultInstanceId);
  if(exact&&atTarget(exact))return exact;
 }
 // A pre-existing second-stage specimen must never replace the one just evolved.
 // Without an exact response ID, require a new unique specimen with the same IVs/level.
 const invariant=['attackIv','defenseIv','staminaIv','level'];
 if(known.size&&invariant.every(k=>Number.isFinite(before[k]))){
  const matches=rows.filter(r=>!known.has(String(r.instanceId))&&atTarget(r)&&invariant.every(k=>r[k]===before[k])&&['gender','shiny','shadow','purified','costume'].every(k=>before[k]==null||r[k]===before[k]));
  if(matches.length===1)return matches[0];
 }
 throw Error('进化后的精灵尚未同步，或无法唯一对应本次进化结果');
}
