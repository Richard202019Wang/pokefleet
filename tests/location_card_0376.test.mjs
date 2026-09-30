import {test} from 'node:test';import assert from 'node:assert/strict';
import {matchesPokemon,normalizeInventorySnapshot} from '../extension/lib/inventory_normalize.js';
test('exact location-card ID is independent of species, text, name and asset identifiers',()=>{
 const row={speciesId:150,locationCardId:332,name:'Mewtwo',shiny:true,cp:4000};
 assert.equal(matchesPokemon(row,{locationCardId:'332'}),true);assert.equal(matchesPokemon({...row,locationCardId:'332'},{locationCardId:332,shiny:true,speciesId:150}),true);
 for(const other of [{...row,locationCardId:1332},{...row,locationCardId:null,locationCardName:'332'},{...row,locationCardId:33,locationCardAsset:'332.png'},{...row,locationCardId:null,speciesId:332}])assert.equal(matchesPokemon(other,{locationCardId:332}),false);
 assert.equal(matchesPokemon({...row,shiny:false},{locationCardId:332,shiny:true}),false);
 for(const invalid of ['abc',0,-1,3.32])assert.equal(matchesPokemon(row,{locationCardId:invalid}),false);
 assert.equal(matchesPokemon(row,{locationCardId:''}),true);
});
