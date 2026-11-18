import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
// Install test-only DOM: npm install --no-save --prefix tools jsdom
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {createTrainingUI} from '../extension/inventory/training.js';
test('user-selected concurrency above 20 reaches automatic evolution request',async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://local.test'});for(const k of ['document','Option','FormData','Event','getComputedStyle'])globalThis[k]=dom.window[k];dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const timers=[];const old=setInterval;globalThis.setInterval=(fn,ms)=>{const id=old(fn,ms);timers.push(id);return id;};
 globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}},runtime:{onMessage:{addListener:()=>{}}}};
 const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));let request,reads=0;
 const ui=createTrainingUI({container:document.querySelector('main'),getSnapshot:async()=>{reads++;throw Error('no scan');},send:async m=>{const values={trainingCatalog:catalog,rosterLists:{power:[]},trainingAccounts:{credentials:[{id:1,auth_username:'a'}],protectedIds:[]},trainingStatus:null,maxReferenceStatus:{version:'test'}};if(m.cmd==='trainingQueue'){request=m;return {ok:false,error:'captured request'};}return {ok:true,data:values[m.cmd]};}});
 try{await ui.open();const mode=document.querySelector('[name=trainingWorkMode]');mode.value='autoEvolve';mode.dispatchEvent(new Event('change'));
 const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(t));button('应用选号').click();await new Promise(r=>setTimeout(r,20));
 const input=document.querySelector('[name=autoEvolveConcurrency]');assert.equal(input.type,'number');assert.equal(input.hasAttribute('max'),false);input.value='30';assert.equal(document.querySelector('.training-form').hidden,true);const start=button('每号进化一只');assert.equal(start.disabled,false);start.click();button('确认执行以上配置').click();await new Promise(r=>setTimeout(r,20));assert.ok(request);assert.equal(request.options.concurrency,30);assert.equal(request.selection.autoEvolve,true);assert.equal(request.selection.perAccount,1);assert.equal(request.options.execution,'rotation');assert.equal(request.goals,undefined);assert.equal(reads,0);mode.value='manual';mode.dispatchEvent(new Event('change'));const manual=document.querySelector('[name=concurrency]');assert.equal(manual.type,'number');assert.equal(manual.hasAttribute('max'),false);mode.value='smart';mode.dispatchEvent(new Event('change'));const smart=document.querySelector('[name=trainingSmart-concurrency]');assert.equal(smart.type,'number');assert.equal(smart.hasAttribute('max'),false);
 }finally{timers.forEach(clearInterval);globalThis.setInterval=old;dom.window.close();}
});

