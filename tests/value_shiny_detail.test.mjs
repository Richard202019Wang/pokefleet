import test from 'node:test';
import assert from 'node:assert/strict';
import {shinyDetail} from '../extension/inventory/shiny-detail.js';

test('zero hits still lists captured shinies, with counts by species and variant',()=>{
  const row={hits:[],complete:true,traits:[[25,'normal',1,0,0,2],[25,'dmax',1,1,0,1],[793,'normal',1,0,0,1],[1,'normal',0,0,0,15]]};
  const list=shinyDetail(row,new Map([[25,'皮卡丘']]));
  assert.equal(list.title,'2 种 / 4 只');
  assert.deepEqual(new Set(list.entries),new Set(['皮卡丘 ×2','皮卡丘（极巨化、背景） ×1','#793 ×1']));
});

test('unknown and incomplete inventories do not claim a confirmed absence',()=>{
  const catalog=new Map();
  assert.match(shinyDetail({},catalog).title,/未知/);
  assert.match(shinyDetail({traits:[]},catalog).title,/不完整/);
  assert.match(shinyDetail({traits:[],complete:true},catalog).title,/没有闪光/);
  assert.match(shinyDetail({traits:[[25,'normal',1,0,0,2]]},catalog).title,/已读取部分.*2 只/);
});
