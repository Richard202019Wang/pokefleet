import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyFriends,pendingBattleAccounts} from '../extension/lib/daily_interaction.js';

test('loads only confirmed pending friends and preserves the previous gift batch boundary',()=>{
 const directory=['Main','One','Two','Three','Locked','Keep','Renamed','Twin','Twin','Done'].map((playerName,i)=>({id:i+1,playerName,auth_username:'login'+i,locked:i===4}));
 const raw=['Main','One','Two','Three','Locked','Keep','BeforeRename','Twin','Outside','Done'].map((codename,i)=>({codename,player_id:'p'+i,interacted_today:i===2?null:i===9}));
 const friends=dailyFriends({friends:raw});
 const query=batch=>pendingBattleAccounts(friends,directory,1,[6],batch);
 assert.deepEqual(query(null).rows.map(r=>r.cid),[2,4]);
 const items=[
  {mainId:2,mainUsername:'login1',smallPlayerId:'p1'},
  {mainId:7,mainUsername:'login6',smallPlayerId:'p6'},
  {mainId:4,mainUsername:'old-login',smallPlayerId:'p3'},
  {mainId:3,mainUsername:'login2',smallPlayerId:'p2'},
  {mainId:5,mainUsername:'login4',smallPlayerId:'p4'}];
 const result=query({rows:items});assert.deepEqual(result.rows.map(r=>r.cid),[2,7]);assert.equal(result.unresolved,1);
 assert.deepEqual(query({rows:[]}).rows,[]);
 assert.throws(()=>dailyFriends({friends:raw,has_more:true}),/不完整/);
});
