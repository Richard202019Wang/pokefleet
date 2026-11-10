import {test} from 'node:test';import assert from 'node:assert/strict';
import {planBatchCandy,allocateBatchCandy,parseBatchTargets} from '../extension/lib/training_batch_targets.js';
const catalog={pokemon:{1:{family:1},2:{family:2},3:{family:3}}};
const rows=[1,2,3].map(i=>({speciesId:i,familyId:i,instanceId:String(i),name:String(i)}));
const plan=(overrides={})=>planBatchCandy({catalog,rows,inventory:{items:[{item_id:1301,count:320},{item_id:1302,count:65}]},limits:{regular:{enabled:true,reserve:0},xl:{enabled:true,reserve:0}},batch:{text:'1,1,250\n2,1,250\n3,1,0',useAll:true},...overrides});
test('both stocks independently follow list order when short',()=>{const p=plan();assert.deepEqual(p.actions.map(a=>[a.type,a.speciesId,a.count]),[['regular',1,250],['regular',2,70],['xl',1,65]]);assert.deepEqual(p.diagnostics.stockAfterPlan,{regular:0,xl:0});});
test('surplus goes to first eligible target, including zero quotas',()=>{const p=plan({rows:rows.slice(1),batch:{text:'1,1,10\n2,1,20\n3,1,0',useAll:true}});assert.deepEqual(p.actions.map(a=>[a.type,a.speciesId,a.count]),[['regular',2,320],['xl',2,65]]);const zero=plan({batch:{text:'1,1,0',useAll:true}});assert.deepEqual(zero.actions.map(a=>a.count),[320,65]);});
test('missing recipients retain stock and explain why',()=>{const p=plan({rows:[]});assert.equal(p.actions.length,0);assert.deepEqual(p.diagnostics.remaining,{regular:320,xl:65});assert.ok(p.skipped.some(s=>s.includes('没有可接收目标')));});
test('use all is opt in, and trial matches quotas plus surplus',()=>{assert.deepEqual(allocateBatchCandy(parseBatchTargets('1,1,20\n2,1,10'),100,5,true).map(t=>t.count),[85,10]);const p=plan({batch:{text:'1,1,20\n2,1,10'}});assert.deepEqual(p.diagnostics.stockAfterPlan,{regular:290,xl:35});});

test('separate type quotas, reserves and budgets cannot multiply per-account allowances',()=>{
 const p=plan({limits:{regular:{enabled:true,reserve:10,budget:260,accountCap:300},xl:{enabled:true,reserve:5,budget:10,accountCap:50}},batch:{text:'1,1,250\n2,1,250\n3,1,0',rules:{xl:'1,1,5\n2,1,10\n3,1,0'},disabledSpecies:[1],useAll:true}});
 assert.deepEqual(p.actions.map(a=>[a.type,a.speciesId,a.count]),[['regular',2,260],['xl',2,10]]);assert.deepEqual(p.diagnostics.stockAfterPlan,{regular:60,xl:55});
});
