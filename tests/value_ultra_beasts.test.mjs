import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePicker,indexPokemon,shortcuts} from '../extension/inventory/cultivation-picker.js';
import {matchGroups,prepareGroups} from '../extension/inventory/value-groups.js';

test('background shiny Ultra Beasts match both categories and count once in the total',()=>{
  const beasts=[793,794,795,796,797,798,799,803,804,805,806];
  const specimen=speciesId=>({speciesId,shiny:true,locationCardId:1});
  const pokemon=[...beasts.map(specimen),specimen(800),specimen(25),
    {...specimen(793),shiny:false},{...specimen(799),locationCardId:0}];
  const combined=shortcuts.find(rule=>rule.pool==='legendaryOrUltra');
  const rules=[combined,shortcuts.find(rule=>rule.pool==='ultra'),{...combined,pool:'legendary'}];
  const result=compilePicker(rules,new Map())(indexPokemon(pokemon,{}));
  assert.deepEqual(result.categorySpecies.map(m=>m.size),[12,11,1]);
  assert.equal(result.quantity,12);
  assert.equal(result.rankQuantity,12);
  assert.deepEqual(matchGroups(pokemon,prepareGroups(rules,new Map())).map(p=>p.length),[12,11,1]);
});
