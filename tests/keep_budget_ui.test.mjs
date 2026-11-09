import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../extension/popup/popup.js',import.meta.url),'utf8');
const refresh=src.slice(src.indexOf('async function refreshFleetBudget()'),src.indexOf('/** 图钉切换保留账号。'));
const toggle=src.slice(src.indexOf('async function toggleKeep(id)'),src.indexOf('\n}\n',src.indexOf('async function toggleKeep(id)'))+3);
let saved=[1,2,3],renders=0;
const context={URL,location:{href:'https://local/popup'},S:{keepIds:new Set(saved),user:{max_sessions:35}},isKeptByNameOnly:()=>false,recomputeKeepProtected:()=>{},renderKeepChip:()=>{},updatePool:()=>{},renderFleetForm:()=>renders++,toast:()=>{},Event,document:{dispatchEvent:()=>{}},send:async m=>{
 if(m.cmd==='setKeepIds'){saved=m.credentialIds;return {ok:true};}
 return {ok:true,data:{capacity:{max:35},groups:[{id:'default',slots:35-saved.length}]}};
}};
vm.createContext(context);vm.runInContext(refresh+'\n'+toggle,context);
for(const id of [1,2,3])await context.toggleKeep(id);
assert.equal(context.pfDesktopGroupBudget.slots,35);assert.equal(saved.length,0);assert.ok(renders>=3);
assert.match(src,/await refreshFleetBudget\(\); } catch\(error\)/);
console.log('Diamond unprotect 3→0 refreshes budget 32→35; startup also refreshes');
