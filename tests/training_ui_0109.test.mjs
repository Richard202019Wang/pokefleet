import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';import {createTrainingUI} from '../extension/inventory/training.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('uniform edits, per-row skills, exact preview, reopen and missing fields',async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://local.test'});for(const k of ['document','Option','FormData','Event','getComputedStyle'])globalThis[k]=dom.window[k];dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const timers=[],old=setInterval;globalThis.setInterval=(fn,ms)=>{const id=old(fn,ms);timers.push(id);return id;};const saved={};globalThis.chrome={storage:{local:{get:async k=>({[k]:saved[k]}),set:async v=>Object.assign(saved,structuredClone(v)),remove:async()=>{}}},runtime:{onMessage:{addListener:()=>{}}}};
 const catalog=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));let request,submissions=0,fail=false;
 const ui=createTrainingUI({container:document.querySelector('main'),getSnapshot:async()=>{throw Error('no real account access');},send:async m=>{if(m.cmd==='trainingQueue'){request=m;submissions++;return {ok:false,error:'test capture'};}if(m.cmd==='trainingAccounts'&&fail){fail=false;return {ok:false,error:'temporary unavailable'};}const values={trainingCatalog:catalog,trainingAccounts:{credentials:[{id:1,auth_username:'a'}],protectedIds:[]},trainingStatus:null,rosterLists:{power:[]},maxReferenceStatus:{version:'test'}};return {ok:true,data:values[m.cmd]};}});
 const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(t));const field=n=>document.querySelector(`[name=${n}]`);const change=(n,v)=>{const e=field(n);if(e.type==='checkbox')e.checked=v;else e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));};
 try{await ui.open();button('应用选号').click();await sleep(20);const box=[...document.querySelectorAll('section')].find(s=>s.querySelector('h3')?.textContent==='批量目标');box.querySelector('textarea').value='884,1,100\n888,1,100\n889,1,100';button('解析并替换清单').click();
 change('power','level');change('targetLevel','40');
 button('具体设置').click();const fast=field('fastTargets');const target=Number(fast.options[0].value);fast.options[0].selected=true;fast.dispatchEvent(new Event('change',{bubbles:true}));
 button('按规则开始培养').click();assert.equal(submissions,0,'preview never sends mutations');assert.match(document.body.textContent,/最终执行预览/);assert.match(document.body.textContent,/强化 Lv.40/);button('确认执行以上配置').click();await sleep(20);assert.equal(submissions,1);assert.ok(request.smart.smart.batch.goals.every(g=>g.options.power==='level'&&g.options.targetLevel===40));assert.ok(request.smart.smart.batch.goals[0].options.fastTargets.includes(target));assert.deepEqual(request.smart.smart.batch.goals[1].options.fastTargets,[]);
 await Promise.all([ui.open(),ui.open(),ui.open()]);assert.equal([...document.querySelectorAll('summary')].filter(s=>s.textContent.includes('修改选号')).length,1);
 change('trainingWorkMode','candy');change('trainingWorkMode','manual');assert.equal([...document.querySelectorAll('summary')].filter(s=>s.textContent.includes('修改选号')).length,1);
 field('fastTargets').remove();button('按规则开始培养').click();assert.equal(submissions,1);assert.match(document.body.textContent,/表单不完整/);assert.ok(!button('确认执行以上配置'));
 }finally{await sleep(300);timers.forEach(clearInterval);globalThis.setInterval=old;dom.window.close();}
});

test('emergency stop and release require no confirmation and a hanging refresh cannot disable release',async()=>{
 const dom=new JSDOM('<nav></nav>',{url:'https://local.test',runScripts:'outside-only'}),w=dom.window,calls=[];let held=false,hang=false;
 w.confirm=()=>{throw Error('confirmation must not be requested');};w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.pfDesktop={call:async(method,args)=>{calls.push([method,args]);if(method==='emergency.start'){held=true;hang=true;}if(method==='emergency.release'){assert.equal(args.force,true);held=false;hang=false;}if(method==='emergency.status'&&hang)return new Promise(()=>{});return {held,profiles:[]};}};
 const code=fs.readFileSync(new URL('../desktop/src/emergency-ui.js',import.meta.url),'utf8').replace('export function','function');
 try{w.eval(code+'\ninstallEmergencyStop(document.querySelector("nav"));');await sleep(0);w.document.querySelector('#run-emergency-stop').click();await sleep(0);const release=w.document.querySelector('[data-release]');assert.equal(release.disabled,false);release.click();await sleep(0);assert.equal(held,false);assert.ok(calls.some(([m])=>m==='emergency.release'));}finally{w.close();}
});
