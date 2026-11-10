import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {createTrainingUI} from '../extension/inventory/training.js';

test('retry after transient initialization error retains exactly one account picker and same selected IDs',async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://local.test'});
 for(const k of ['document','Option','FormData','Event'])globalThis[k]=dom.window[k];
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const timers=[],oldSetInterval=globalThis.setInterval;
 globalThis.setInterval=(fn,ms)=>{const id=oldSetInterval(fn,ms);timers.push(id);return id;};
 globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}},runtime:{onMessage:{addListener:()=>{}}}};
 const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
 let statuses=0;
 const ui=createTrainingUI({container:document.querySelector('main'),getSnapshot:async()=>null,
  send:async req=>{
   if(req.cmd==='trainingStatus'&&++statuses===1)return {ok:false,error:'temporary initialization error'};
   const values={trainingCatalog:catalog,rosterLists:{power:[]},trainingAccounts:{credentials:Array.from({length:7},(_,i)=>({id:i+1,auth_username:'trainer'+(i+1)})),protectedIds:[]},trainingStatus:null,maxReferenceStatus:{version:'test'}};
   return {ok:true,data:values[req.cmd]};
  }
 });
 try{
  await ui.open();
  await ui.open();
  const pickers=()=>[...document.querySelectorAll('.training-settings-panel > details')].filter(d=>d.querySelector('.training-picker'));
  assert.equal(pickers().length,1,'reopening after a partial failure must not duplicate the selector');
  const buttons=[...document.querySelectorAll('button')];
  const apply=buttons.find(b=>b.textContent.includes('应用选号'));
  for(let i=0;i<30&&apply.disabled;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(apply.disabled,false,'picker must remain usable');
  apply.click();await new Promise(resolve=>setTimeout(resolve,40));
  assert.match(pickers()[0].querySelector('summary').textContent,/已选 7 个账号/);
  await ui.open();assert.equal(pickers().length,1);
  assert.match(pickers()[0].querySelector('summary').textContent,/已选 7 个账号/);
 }finally{timers.forEach(clearInterval);globalThis.setInterval=oldSetInterval;dom.window.close();}
});
