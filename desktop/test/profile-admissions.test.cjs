const assert=require('node:assert/strict');
const {assertRemovable}=require('../src/profile_removal.cjs');
const key='pokefleet_fleet_group_g_00000000000000000000000000000094';
for(const metadata of [{},[],{pending:[123]}]){
 assert.doesNotThrow(()=>assertRemovable({[key+'_admissions']:metadata,[key]:{state:'stopped',teardownDone:true}}));
 assert.throws(()=>assertRemovable({[key+'_admissions']:metadata,[key]:{state:'running'}}));
 assert.throws(()=>assertRemovable({[key]:{state:'stopped',teardownDone:false}}));
}
const fs=require('node:fs');
assert.ok(!fs.readFileSync(require.resolve('../src/main.cjs'),'utf8').includes("key.startsWith('pokefleet_fleet_group_')"));
console.log('Admissions metadata excluded; real running and unfinished cleanup still block.');
