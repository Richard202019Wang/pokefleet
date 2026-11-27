import test from 'node:test';
import assert from 'node:assert/strict';
import {belowScore,qualifies} from '../extension/inventory/selection-review.js';
test('selected score filter uses a strict cutoff and distinguishes missing or partial inventory',()=>{
  for(const [score,expected] of [[0,true],[9.5,true],[10,false],[10.01,false],[undefined,false]]){
    assert.equal(belowScore({complete:true,collectionScore:score},10),expected);
  }
  assert.equal(belowScore({complete:false,collectionScore:0},10),false);
});
test('rule qualification includes required categories, all/any mode and resources independently of selection',()=>{
  const row={satisfied:[true,false],groups:1,requiredMissing:[],requiredUnknown:[]};
  const rules=[{},{}];
  assert.equal(qualifies(row,rules,false,true),true);
  assert.equal(qualifies(row,rules,true,true),false);
  assert.equal(qualifies(row,rules,false,false),false);
  assert.equal(qualifies({...row,requiredMissing:['背景闪']},rules,false,true),false);
});
