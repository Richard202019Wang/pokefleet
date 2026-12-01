import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePicker,indexPokemon} from '../extension/inventory/cultivation-picker.js';
import {matchesPokemon,inventoryTraits} from '../extension/lib/inventory_normalize.js';
import {diagnoseRoster} from '../extension/inventory/value-roster.js';

const base={name:'耿鬼',pool:'list',species:'94',min:1};
const evaluate=(rules,mons)=>compilePicker(rules,new Map([['94',94]]))(indexPokemon(mons,{}),true,{sizeIndexed:true});
const gengar=fields=>({speciesId:94,maxTraitsKnown:true,...fields});

test('XXL and XXS match independent specimens; either size respects the per-rule minimum',()=>{
  const mons=[gengar({dynamax:1,xxl:1,shiny:1}),gengar({gigantamax:1,xxs:1}),gengar({size:3,shiny:1,gigantamax:1})];
  const rules=[{...base,size:'XXL',shiny:true,form:'gmax'},{...base,size:'XXS',form:'gmax'},
    {...base,size:'either',min:2},{...base,size:'XXL',min:2}];
  const result=evaluate(rules,mons);
  assert.deepEqual(result.satisfied,[false,true,true,false]);
  assert.equal(result.quantity,2);
});

test('a missing size on an eligible specimen remains unknown; another species does not affect the result',()=>{
  const rule={...base,size:'XXL'};
  for(const [mons,known] of [[[gengar({xxs:0,xxl:0})],false],[[gengar({size:3}),{speciesId:25}],true],[[],true]]){
    const row=evaluate([rule],mons);
    assert.equal(row.ruleComplete[0],known);
    assert.equal(diagnoseRoster({...row,complete:true},[{rule}]).unknown.length,known?0:1);
  }
});
test('size-only snapshots and size flags use the same matching in both warehouse views',()=>{
  const rules=[{...base,size:'XXL'},{...base,size:'XXS'}];
  for(const [fields,expected] of [[{size:5},[true,false]],[{size:1},[false,true]],[{size:3},[false,false]],[inventoryTraits({is_xxs:true}),[false,true]]]){
    const row=gengar(fields);
    assert.deepEqual(evaluate(rules,[row]).satisfied,expected);
    assert.deepEqual([matchesPokemon(row,{xxl:true}),matchesPokemon(row,{xxs:true})],expected);
  }
  const both=gengar({dynamax:1,gigantamax:1});
  assert.equal(matchesPokemon(both,{dynamax:true}),false);
  assert.equal(matchesPokemon(both,{gigantamax:true}),true);
});
