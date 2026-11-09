import assert from 'node:assert/strict';
import {selectTrainingPokemon,trainingSelection} from '../extension/lib/training_selection.js';
import {smartCandyOptions} from '../extension/lib/smart_candy.js';
import {tmStep,trainingOptions} from '../extension/lib/training_plan.js';
const rows=[{key:'g',gigantamax:1,iv:1},{key:'d',dynamax:1,iv:10},{key:'n',iv:100}].map(r=>({...r,speciesId:94,credentialId:1,form:0}));
for(const [maxPriority,expected] of [['gigantamax','g'],['dynamax','d'],['none','n']]){
 const selection=trainingSelection({accountIds:[1],speciesId:94,perAccount:1,policy:'iv',maxPriority});
 assert.equal(selectTrainingPokemon(rows,selection).chosen[0].key,expected);
 assert.equal(smartCandyOptions({maxPriority}).maxPriority,maxPriority);
}
const catalog={pokemon:{94:{quick_moves:[1],charged_moves:[3],forms:{9:{quick_moves:[2],charged_moves:[4]}}}},moves:{}};
for(const [form,move]of [[0,1],[9,2]]){
 const step=tmStep(catalog,{speciesId:94,form,moveFast:99},trainingOptions({evolve:'keep',power:'keep',fastTargets:[move]}),{fast:0,charged:0},{1201:5});
 assert.equal(step.kind,'tm');assert.deepEqual(step.targets,[move]);
}
console.log('Both priority directions persist; skill-only works for base and alternate forms');
