import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
// Install test-only DOM: npm install --no-save --prefix tools jsdom
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {createTrainingUI} from '../extension/inventory/training.js';
test('goal skill toggles and unsaved edits reach the submitted plan',async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://local.test'});for(const k of ['document','Option','FormData','Event'])globalThis[k]=dom.window[k];dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const timers=[];const old=setInterval;globalThis.setInterval=(fn,ms)=>{const id=old(fn,ms);timers.push(id);return id;};
 globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}},runtime:{onMessage:{addListener:()=>{}}}};
 const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));let request,reads=0;
 const ui=createTrainingUI({container:document.querySelector('main'),getSnapshot:async()=>{reads++;throw Error('no scan');},send:async m=>{const values={trainingCatalog:catalog,rosterLists:{power:[]},trainingAccounts:{credentials:[{id:1,auth_username:'a'}],protectedIds:[]},trainingStatus:null,maxReferenceStatus:{version:'test'}};if(m.cmd==='trainingQueue'){request=m;return {ok:false,error:'captured request'};}return {ok:true,data:values[m.cmd]};}});
 try{await ui.open();const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(t));button('应用选号').click();await new Promise(r=>setTimeout(r,25));
 const box=[...document.querySelectorAll('section')].find(s=>s.querySelector('h3')?.textContent==='批量目标');box.querySelector('textarea').value='888, 1, 350\n889, 2, 350\n900, 3, 10%';button('解析并替换清单').click();
 const mode=document.querySelector('[name=trainingWorkMode]');mode.value='candy';mode.dispatchEvent(new Event('change'));
 const kind=document.querySelector('[name=batchCandyType]');kind.value='both';kind.dispatchEvent(new Event('change'));const all=document.querySelector('[name=batchUseAll]');all.checked=true;all.dispatchEvent(new Event('change'));document.querySelector('[name=concurrency]').value='35';button('按规则开始培养').click();await new Promise(r=>setTimeout(r,20));assert.ok(request);assert.equal(request.options.concurrency,35);assert.equal(request.smart.regular.enabled,true);assert.equal(request.smart.xl.enabled,true);assert.equal(request.smart.smart.batch.useAll,true);assert.equal(request.smart.smart.continueTraining,false);assert.equal(request.smart.smart.batch.goals.length,0);assert.match(request.smart.smart.batch.text,/900, 3, 10%/);assert.equal(reads,0);
 mode.value='manual';mode.dispatchEvent(new Event('change'));
 const commonPower=document.querySelector('[name=power]');commonPower.value='level';commonPower.dispatchEvent(new Event('change',{bubbles:true}));
 const commonLevel=document.querySelector('[name=targetLevel]');commonLevel.value='40';commonLevel.dispatchEvent(new Event('change',{bubbles:true}));
 button('按规则开始培养').click();await new Promise(r=>setTimeout(r,20));
 assert.equal(request.smart.smart.batch.goals.length,3);assert.equal(request.smart.smart.batch.goals[1].selection.perAccount,2);
 assert.ok(request.smart.smart.batch.goals.every(g=>g.options.power==='level'&&Number(g.options.targetLevel)===40),'all default goals inherit updated common power');
 assert.match(document.querySelector('.training-plan-summary').textContent,/Lv.40/);
 button('具体设置').click();const power=document.querySelector('[name=power]');power.value='level';power.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[name=targetLevel]').value='22';button('保存这条目标的修改').click();
 const input=[...document.querySelectorAll('section')].find(s=>s.querySelector('h3')?.textContent==='批量目标').querySelector('textarea');input.value='888, 1, 150\n889, 2, 350\n900, 3, 10%';button('解析并替换清单').click();button('按规则开始培养').click();await new Promise(r=>setTimeout(r,20));assert.equal(Number(request.smart.smart.batch.goals[0].options.targetLevel),22);assert.equal(request.smart.smart.batch.goals[0].options.power,'level');assert.equal(request.smart.smart.batch.goals[1].options.power,'level');assert.equal(Number(request.smart.smart.batch.goals[1].options.targetLevel),40);assert.match(request.smart.smart.batch.text,/888, 1, 150/);assert.equal(reads,0);

 const rowButtons=[...document.querySelectorAll('button')].filter(x=>x.textContent==='具体设置');rowButtons[1].click();
 const inheritedFast=document.querySelector('[name=fastTargets]');if(inheritedFast.options.length){inheritedFast.options[0].selected=true;inheritedFast.dispatchEvent(new Event('change',{bubbles:true}));}
 button('保存这条目标的修改').click();
 const newCommonLevel=document.querySelector('[name=targetLevel]');newCommonLevel.value='45';newCommonLevel.dispatchEvent(new Event('change',{bubbles:true}));
 button('按规则开始培养').click();await new Promise(r=>setTimeout(r,20));
 assert.equal(Number(request.smart.smart.batch.goals[0].options.targetLevel),22,'explicit first-row power is retained');
 assert.equal(Number(request.smart.smart.batch.goals[1].options.targetLevel),45,'skill-only edits still inherit global power changes');

 button('具体设置').click();
 const fast=document.querySelector('[name=fastTargets]');assert.ok(fast.options.length);const target=Number(fast.options[0].value);fast.options[0].selected=true;fast.dispatchEvent(new Event('change',{bubbles:true}));
 const only=document.querySelector('[name=maxOnly]');only.checked=true;only.dispatchEvent(new Event('change',{bubbles:true}));
 const shiny=document.querySelector('[name=nonShinyOnly]');shiny.checked=true;shiny.dispatchEvent(new Event('change',{bubbles:true}));
 const off=document.querySelector('[data-goal-skills="1"]');off.checked=false;off.dispatchEvent(new Event('change',{bubbles:true}));
 button('按规则开始培养').click();await new Promise(r=>setTimeout(r,25));
 let goals=request.smart.smart.batch.goals;assert.ok(goals[0].options.fastTargets.includes(target));assert.equal(goals[1].skillsEnabled,false);assert.deepEqual(goals[1].options.fastTargets,[]);
 assert.ok(goals.every(g=>g.selection.maxOnly&&g.selection.nonShinyOnly&&g.maxType!=='any'));
 }finally{timers.forEach(clearInterval);globalThis.setInterval=old;dom.window.close();}
});

