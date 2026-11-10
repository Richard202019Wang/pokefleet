import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {createTrainingUI} from '../extension/inventory/training.js';

test('partial form rebuild never throws selectedOptions and training fields recover',async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://local.test'});
 for(const key of ['document','Option','FormData','Event'])globalThis[key]=dom.window[key];
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const timers=[],oldInterval=globalThis.setInterval,errors=[];
 globalThis.setInterval=(fn,ms)=>{const id=oldInterval(fn,ms);timers.push(id);return id;};
 dom.window.addEventListener('error',event=>{errors.push(event.message);event.preventDefault();});
 globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}},runtime:{onMessage:{addListener:()=>{}}}};
 const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
 const ui=createTrainingUI({container:document.querySelector('main'),getSnapshot:async()=>null,
  send:async request=>{
   const values={trainingCatalog:catalog,rosterLists:{power:[]},trainingAccounts:{credentials:[{id:1,auth_username:'trainer1'},{id:2,auth_username:'trainer2'}],protectedIds:[]},trainingStatus:null,maxReferenceStatus:{version:'test'}};
   return {ok:true,data:values[request.cmd]};
  }
 });
 try{
  await ui.open();
  const apply=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('应用选号'));
  for(let i=0;i<50&&apply.disabled;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(apply.disabled,false);
  apply.click();await new Promise(resolve=>setTimeout(resolve,30));
  const form=document.querySelector('form.training-form');
  assert.ok(form.elements.power,'power settings must load');
  assert.ok(form.querySelector('[name=fastTargets]'),'move settings must load');
  for(const name of ['fastTargets','chargedTargets','secondTargets'])form.querySelector('[name='+name+']').remove();
  const power=form.elements.power;
  power.value='level';power.dispatchEvent(new Event('change',{bubbles:true}));
  const target=form.elements.targetIdentity;target.dispatchEvent(new Event('change',{bubbles:true}));
  assert.deepEqual(errors,[],'missing move fields must not throw during change handlers');
  const mode=document.querySelector('[name=trainingWorkMode]');
  mode.value='candy';mode.dispatchEvent(new Event('change'));
  mode.value='manual';mode.dispatchEvent(new Event('change'));
  assert.ok(form.querySelector('[name=fastTargets]'),'switching mode must restore the move editor');
  assert.deepEqual(errors,[]);
 }finally{timers.forEach(clearInterval);globalThis.setInterval=oldInterval;dom.window.close();}
});
