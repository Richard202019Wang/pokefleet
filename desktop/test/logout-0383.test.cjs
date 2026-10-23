'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {clearProfileLogin,AUTH_KEYS}=require('../src/profile_logout.cjs');
const {assertRemovable}=require('../src/profile_removal.cjs');
function fixture(){const data={a:{local:{...Object.fromEntries(AUTH_KEYS.map(k=>[k,'secret'])),pokefleet_presets:{saved:true},pokefleet_reservations_v2:{items:[{id:1}],paused:false}},session:{token:'temp'},alarms:{pokefleet_auth_recovery:{},pokefleet_auth_watchdog:{}},desktop:{identity:'alice'}},b:{local:{pokefleet_token:'other'}}};return{data,get:(p,a)=>data[p][a]||{},set:(p,a,v)=>Object.assign(data[p][a],v),remove:(p,a,ks)=>{for(const k of [].concat(ks))delete(data[p][a]||{})[k];}};}
test('logout removes credentials, pauses reservations and preserves data, identity and other LPM',()=>{
 const s=fixture();clearProfileLogin(s,'a');for(const k of AUTH_KEYS)assert.equal(s.data.a.local[k],undefined);
 assert.deepEqual(s.data.a.session,{});assert.deepEqual(s.data.a.alarms,{});assert.equal(s.data.a.local.pokefleet_reservations_v2.paused,true);assert.equal(s.data.a.local.pokefleet_reservations_v2.items.length,1);
 assert.equal(s.data.a.desktop.identity,'alice');assert.equal(s.data.a.local.pokefleet_presets.saved,true);assert.equal(s.data.b.local.pokefleet_token,'other');
 clearProfileLogin(s,'a');assert.equal(s.data.a.desktop.identity,'alice');
});
test('active jobs, unsettled fleets and pending login block logout',()=>{
 assert.throws(()=>assertRemovable({pokefleet_jobs:{j:{state:'running'}}}));
 assert.throws(()=>assertRemovable({pokefleet_fleet:{state:'stopped',teardownDone:false}}));
 assert.throws(()=>assertRemovable({}, {loginPending:true}));
 assert.doesNotThrow(()=>assertRemovable({pokefleet_fleet:{state:'stopped',teardownDone:true}}));
});
test('legacy pending schedules cannot restart after logout',()=>{
 const s=fixture();delete s.data.a.local.pokefleet_reservations_v2;s.data.a.local.pokefleet_schedules_v1=[{id:1,enabled:true}];s.data.a.local.pokefleet_schedule_pending_v1=[{id:1}];clearProfileLogin(s,'a');assert.equal(s.data.a.local.pokefleet_schedules_v1[0].enabled,false);assert.equal(s.data.a.local.pokefleet_schedule_pending_v1,undefined);
});
test('logout IPC stops its engine, clears only embedded-browser storage and reopens login',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');const source=fs.readFileSync(require.resolve('../src/main.cjs'),'utf8');const start=source.indexOf("    if(method==='profiles.logout')"),end=source.indexOf("    if(method==='profiles.remove')",start);const store=fixture(),calls=[],contents={id:7};const contexts=new Map([[7,{profile:'a'}]]),engines=new Map([['a',{ready:true,window:{webContents:{id:8},destroy(){calls.push('engine stopped');}}}]]),scheduler={profiles:new Set(['a']),enable(){}};
 const sandbox={method:'profiles.logout',p:'a',e:{sender:contents},consoleWindow:{webContents:contents},emergency:{state:()=>({held:false})},profiles:{logins:new Map()},store,network:{active:new Map(),abortOwner(){}},contexts,pending:new Map(),dialog:{showMessageBox:async()=>({response:1})},removingProfiles:new Set(),scheduler,engines,sendEngine:async()=>({ok:true,data:{pending:0}}),idleForUpdate:require('../src/updater.cjs').idleForUpdate,inventoryWindows:new Map(),lpm:{remove:id=>calls.push('browser closed '+id)},startEngine:id=>calls.push('engine restarted '+id),showWorkspace:async page=>calls.push(page),selectedGroups:new Map(),require:p=>p==='electron'?{session:{fromPartition:partition=>({clearStorageData:async()=>calls.push(partition)})}}:require('../src/'+p.replace('./',''))};
 const result=await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})()',sandbox);
 assert.equal(result.loggedOut,true);assert.ok(calls.includes('persist:lpm-a'));assert.ok(!calls.some(x=>x.startsWith('persist:profile')));assert.ok(calls.includes('engine restarted a'));assert.ok(calls.includes('core/popup/popup.html'));assert.equal(sandbox.removingProfiles.size,0);assert.equal(store.data.b.local.pokefleet_token,'other');
});
