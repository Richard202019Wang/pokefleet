// Only independent, terminal evolutions with an ordinary family-candy debit can
// share an observation. Action chains and special costs keep their normal path.
import {normalizePokemon} from './inventory_normalize.js';
import {evolutionResponseId,resolveEvolvedPokemon} from './training_identity.js';
import {trainingFormMatches} from './training_plan.js';

export const evolutionOnly = options => !options.changeForm && options.evolve !== 'keep' && options.power === 'keep' &&
  ['fastTargets','chargedTargets','secondTargets'].every(key => !options[key]?.length);

export function evolutionReceipt(response, cid, intent, snapshot) {
  const body=response?.data??response;
  const raw=body?.evolved_pokemon??body?.evolvedPokemon??body?.pokemon;
  if(!raw)return null;
  const rawId=raw.id??raw.pokemon_uid??raw.pokemonUid??raw.pokemon_id??raw.pokemonId;
  if(typeof rawId!=='string' && !Number.isSafeInteger(rawId))return null;
  const result=normalizePokemon(raw,cid,0), id=evolutionResponseId(response);
  if(!id || String(result.instanceId)!==id || (id!==intent.before.instanceId && snapshot.pokemon.some(p=>p.instanceId===id)))return null;
  if(Number(result.speciesId)!==Number(intent.action.branch.target_dex_id) || result.form==null ||
     !(result.cp>0 && result.moveFast>0 && result.moveCharged1>0) || (intent.before.moveCharged2 && !result.moveCharged2))return null;
  return {...raw,id,pokemon_id:id,pokedex_id:result.speciesId,form:result.form,cp:result.cp,move_fast:result.moveFast,
    move_charged_1:result.moveCharged1,move_charged_2:result.moveCharged2??0,level:result.level??intent.before.level};
}

export function indistinguishableEvolution(a,b) {
  const required=['attackIv','defenseIv','staminaIv','level'];
  if(!required.every(k=>Number.isFinite(a[k])&&Number.isFinite(b[k])))return true;
  return ![...required,'gender','shiny','shadow','purified','costume'].some(k=>a[k]!=null && b[k]!=null && a[k]!==b[k]);
}

// A response ID that already belonged to another specimen can never prove
// this debit. If both IDs changed, the two results must still be distinct.
export function pairResult(rows,intent,catalog) {
  const answer=resolveEvolvedPokemon(rows,intent,catalog);
  if(answer.instanceId!==intent.before.instanceId && intent.beforeInstanceIds.includes(answer.instanceId))
    throw Error('进化结果指向原先已存在的另一只精灵');
  if(answer.speciesId!==intent.action.branch.target_dex_id ||
     !trainingFormMatches(catalog,answer.speciesId,answer.form,intent.action.branch.target_form))
    throw Error('精灵盒尚未显示本次请求的目标形态');
  return answer;
}
