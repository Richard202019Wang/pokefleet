const {test}=require('node:test'),assert=require('node:assert/strict');
const {stalledReason,restartAllowance}=require('../src/engine-watchdog.cjs');
test('independent heartbeat, bounded restart and manual stop protection',()=>{
 const entry={lastHeartbeat:100000,work:new Map([['pokefleet_fleet',{busy:true,at:0}]])};
 assert.match(stalledReason(entry,{},200000),/心跳/);
 entry.lastHeartbeat=400000;
 assert.match(stalledReason(entry,{pokefleet_fleet:{state:'running',cfg:{}}},400000),/断点/);
 assert.equal(stalledReason(entry,{pokefleet_fleet:{state:'stopped',cfg:{}}},400000),null);
 assert.equal(stalledReason(entry,{pokefleet_fleet:{state:'running',cfg:{coordDwellMs:600000}}},400000),null);
 assert.equal(restartAllowance([0,1,2],3).allowed,false);assert.equal(restartAllowance([0,1,2],1200003).allowed,true);
});
