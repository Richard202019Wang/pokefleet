import {test} from 'node:test';
import assert from 'node:assert/strict';
// Test-only DOM: npm install --no-save --prefix tools jsdom
import {JSDOM} from '../../tools/node_modules/jsdom/lib/api.js';
import {installTrainingPicker} from '../extension/inventory/training-batch.js';
const pause=()=>new Promise(r=>setTimeout(r,5));
async function setup(n=3439,getSnapshot=async()=>null){
 const dom=new JSDOM('<main></main>');globalThis.document=dom.window.document;globalThis.Option=dom.window.Option;
 let current;const host=document.querySelector('main');
 const picker=installTrainingPicker({host,catalog:{pokemon:{150:{name:'Mewtwo',default_form_id:135,forms:{133:{name:'A'},135:{name:'Normal'}}}}},getSnapshot,getSelection:async()=>({credentials:Array.from({length:n},(_,i)=>({id:i+1,auth_username:'a'+i})),protectedIds:[]}),listDynamic:async()=>({power:[]}),onChange:(rows,ctx)=>{current={rows,...ctx};}});
 await picker.setSettings({accounts:{mode:'range',from:1,to:n},pokemon:{speciesId:150,policy:'attack',perAccount:1}});
 return {picker,host,current:()=>current,button:text=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)};
}
test('3439 accounts apply and configure without reading a single inventory; catalog forms available',async()=>{
 let calls=0;const ui=await setup(3439,async()=>{calls++;throw Error('must not read')});
 assert.equal(calls,0);assert.equal(ui.current().selection.accountIds.length,3439);assert.equal(ui.current().selection.speciesId,150);
 assert.ok([...ui.host.querySelector('[name=batchForm]').options].some(o=>o.value==='133'));
 await ui.picker.refreshLocal();assert.equal(calls,0);assert.equal(ui.current().selection.accountIds.length,3439);
});
test('explicit preview bounded to eight reads; cancellation prevents more reads and stale publication',async()=>{
 let calls=0,releases=[];const ui=await setup(3439,()=>{calls++;return new Promise(r=>releases.push(r));});
 ui.button('预览本地候选').click();await pause();assert.equal(calls,8);
 ui.button('取消预览').click();for(const r of releases)r(null);await pause();await pause();
 assert.equal(calls,8);assert.equal(ui.current().selection.accountIds.length,3439);assert.equal(ui.current().rows.length,0);assert.equal(ui.button('预览本地候选').disabled,false);
});
test('preview paginates candidates and yields while computing; errors do not lock controls',async()=>{
 let calls=0;const ui=await setup(120,async id=>{calls++;if(id==='2')throw Error('bad snapshot');return {account:{credentialId:id},pokemon:[{credentialId:id,key:id+':1',speciesId:150,attackIv:15,cp:2000,form:135}],capturedAt:Date.now()};});
 ui.button('预览本地候选').click();
 for(let i=0;i<200&&ui.button('预览本地候选').disabled;i++)await pause();
 assert.equal(calls,120);assert.equal(ui.current().rows.length,119);assert.equal(ui.host.querySelectorAll('.training-candidate').length,50);
 ui.button('下一页').click();assert.equal(ui.host.querySelectorAll('.training-candidate').length,50);
 ui.button('下一页').click();assert.equal(ui.host.querySelectorAll('.training-candidate').length,19);
 assert.equal(ui.button('预览本地候选').disabled,false);
});
