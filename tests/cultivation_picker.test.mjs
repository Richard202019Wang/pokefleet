import test from 'node:test';
import assert from 'node:assert/strict';
import {indexPokemon, compilePicker, shortcuts, meetsResources, snapshotEligible, readResources} from '../extension/inventory/cultivation-picker.js';
import {listedLabels} from '../extension/lib/value_actions.js';

const catalog=new Map([['808',808]]), forms={ARTICUNO_GALARIAN:2801};
const mon=(id,traits={})=>({speciesId:id,maxTraitsKnown:true,...traits});
const evaluate=(pokemon,rules=shortcuts)=>compilePicker(rules,catalog)(indexPokemon(pokemon,forms));
test('features belong to the same specimen; overlapping rules count an individual once',()=>{
  const r=evaluate([mon(144,{form:2801,locationCardId:9,shiny:1}),mon(94,{gigantamax:true,locationCardId:7}),mon(94,{shiny:1})]);
  assert.equal(r.groups,2);assert.equal(r.quantity,1);
  assert.equal(evaluate([mon(144,{form:716,shiny:1}),mon(145,{shiny:1})]).groups,0);
  assert.equal(evaluate([mon(808,{shiny:1,dynamax:true}),mon(808,{shiny:1})]).quantity,1);
});
test('per-rule minimum counts individuals across all eligible species and ignores unmet groups',()=>{
  const rule={...shortcuts[2],min:2}, m=mon(94,{gigantamax:true,locationCardId:7,shiny:true});
  assert.equal(evaluate([m],[rule]).quantity,0);
  const r=evaluate([m,m,mon(6,{...m,speciesId:6})],[rule]);assert.equal(r.groups,1);assert.equal(r.quantity,3);assert.equal(r.hits.length,2);
});
test('balances distinguish unread values and zero; exclude flagged snapshots but allow full bags',()=>{
  const values=readResources({rareCandy:0,rareCandyXl:6});assert.equal(values.dust,null);
  assert.equal(meetsResources(values,{candy:0}),true);assert.equal(meetsResources(values,{dust:0}),false);
  assert.equal(meetsResources(values,{xl:7}),false);assert.equal(snapshotEligible({suspended:1}),false);
  assert.equal(snapshotEligible({health:'banned'}),false);assert.equal(snapshotEligible({health:'unhealthy'}),true);
});
test('line input preserves frozen account order, leading zeroes and Unicode; validates blanks and count',()=>{
  const a=[{id:42},{id:5}];
  assert.deepEqual(listedLabels(a,'\uFEFF007\r\n青空 A\r\n'),[{id:42,label:'007'},{id:5,label:'青空 A'}]);
  assert.throws(()=>listedLabels(a,'only one'),/2 个名称/);assert.throws(()=>listedLabels(a,'\na'),/第 1 行/);
});
