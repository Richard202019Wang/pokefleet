import test from 'node:test';
import assert from 'node:assert/strict';
import {scoreOrder} from '../extension/inventory/account-order.js';
import {summarizeMatches} from '../extension/inventory/match-summary.js';

test('account ranking orders zero before unread and resolves ties before slicing',()=>{
  const rows=[undefined,0,7,14,14].map((collectionScore,id)=>({id,collectionScore,dust:id}));
  const identity=id=>({ordinal:id});
  assert.deepEqual(rows.slice().sort(scoreOrder(identity)).map(r=>r.id),[3,4,2,1,0]);
  assert.deepEqual(rows.slice().sort(scoreOrder(identity,'dust')).slice(0,2).map(r=>r.id),[4,3]);
});
test('category selection combines multiple species owned by one account',()=>{
  const rows=[{id:'a',quantity:5,categorySpecies:[new Map([[484,3],[483,2]])]},
    {id:'b',quantity:1,categorySpecies:[new Map([[484,1]])]}];
  const group=summarizeMatches(rows,['背景闪']).groups[0];
  assert.deepEqual(group.owners,[{id:'a',count:5},{id:'b',count:1}]);
  assert.deepEqual(group.species.get(484).owners,[{id:'a',count:3},{id:'b',count:1}]);
});
