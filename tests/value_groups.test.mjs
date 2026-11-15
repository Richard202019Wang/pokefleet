import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultGroups,prepareGroups,matchGroups,accepts,activeDirectory} from '../extension/inventory/value-groups.js';
const catalog=new Map([['94',94],['耿鬼',94]]);
const rules=prepareGroups(defaultGroups,catalog);
const base={shiny:true,locationCardId:1},d={...base,dynamax:true,speciesId:888},g={...base,gigantamax:true,speciesId:94};
const counts=(arr,groups=rules)=>matchGroups(arr,groups).map(h=>h.length);
test('both groups in one account; one specimen meets all constraints',()=>{
 assert.deepEqual(counts([d,g]),[1,1]);assert.ok(accepts(counts([d,g]),'all'));
 assert.ok(accepts(counts([g]),'any'));assert.equal(accepts(counts([g]),'all'),false);
 assert.deepEqual(counts([{...d,shiny:false},{...d,locationCardId:0},{...d,speciesId:94}]),[0,0]);
 assert.deepEqual(counts([{...g,dynamax:true}]),[0,1]);
});
test('custom species list and minimum',()=>{
 const custom=prepareGroups([{...defaultGroups[1],pool:'list',species:'耿鬼,94',min:2}],catalog);
 assert.deepEqual(counts([g],custom),[0]);assert.deepEqual(counts([g,g],custom),[2]);
 assert.throws(()=>prepareGroups([{...defaultGroups[1],pool:'list',species:'bad'}],catalog));
});
test('directory excludes banned and abnormal credentials',()=>{
 assert.deepEqual([...activeDirectory([{id:1,account_status:'ok'},{id:2,account_status:'banned'},{id:3,account_status:'suspended'}])],['1']);
});
