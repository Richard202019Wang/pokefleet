import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {createTrainingUI} from '../extension/inventory/training.js';

export async function trainingPage(t,snapshotForAccount) {
  const dom=new JSDOM('<main></main>',{url:'https://local.test'});
  const previousGlobals=new Map();
  for(const key of ['document','Option','FormData','Event','getComputedStyle']){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:dom.window[key]});
    previousGlobals.set(key,previous);
  }
  const {HTMLDialogElement,HTMLElement}=dom.window;
  HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  HTMLDialogElement.prototype.close=function(){this.open=false;};
  HTMLElement.prototype.scrollIntoView=()=>{};
  t.mock.method(globalThis,'setInterval',()=>0);
  previousGlobals.set('chrome',Object.getOwnPropertyDescriptor(globalThis,'chrome'));
  const saved={},requests=[],calls=[];
  let reads=0;
  globalThis.chrome={storage:{local:{
    get:async keys=>Object.fromEntries([keys].flat().filter(k=>k in saved).map(k=>[k,saved[k]])),
    set:async obj=>Object.assign(saved,structuredClone(obj)),remove:async key=>delete saved[key],
  }},runtime:{onMessage:{addListener(){}}}};
  const catalog=JSON.parse(await readFile(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
  const values={trainingCatalog:catalog,rosterLists:{power:[]},trainingAccounts:{credentials:[{id:1,auth_username:'a'}],protectedIds:[]},trainingStatus:null,maxReferenceStatus:{version:'test'}};
  const ui=createTrainingUI({container:document.querySelector('main'),getAccounts:async()=>[],
    getSnapshot:async cid=>{reads++;if(snapshotForAccount)return snapshotForAccount(cid);throw Error('unexpected warehouse read');},send:async msg=>{
      calls.push(msg.cmd);
      if(msg.cmd==='trainingQueue'){
        requests.push(structuredClone(msg));
        return {ok:false,error:'fixture captured the submitted batch'};
      }
      assert.ok(Object.hasOwn(values,msg.cmd),'unexpected IPC '+msg.cmd);
      return {ok:true,data:values[msg.cmd]};
    }});
  const dialog=document.querySelector('dialog');
  const button=(text,root=document)=>{
    const result=[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
    assert.ok(result,'missing button: '+text);
    return result;
  };
  const field=text=>{
    const label=[...dialog.querySelectorAll('label')].find(l=>[...l.children].some(n=>n.tagName==='SPAN'&&n.textContent===text));
    assert.ok(label,'missing field: '+text);
    return label.querySelector('input,select,textarea');
  };
  const set=(el,value)=>{
    if(el.type==='checkbox')el.checked=value;
    else el.value=String(value);
    el.dispatchEvent(new Event(el.type==='checkbox'||el.tagName==='SELECT'?'change':'input',{bubbles:true}));
  };
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  async function choose(){
    button('选择账号').click();
    set(dialog.querySelector('[name=trainingAccountTo]'),1);
    button('应用选号（执行时读取最新库存）',dialog).click();await tick();
    button('修改选号 · 1 个账号');
    button('关闭',dialog).click();
  }
  function paste(text){
    button('批量粘贴').click();dialog.querySelector('textarea').value=text;
    button('添加到清单',dialog).click();
    assert.equal(dialog.open,false,'valid target list must close the editor');
  }
  const edit=n=>button('编辑',document.querySelector('[data-training-target-row="'+n+'"]')).click();
  const mode=v=>set(document.querySelector('[name=trainingWorkMode]'),v);
  function preview(){
    const n=requests.length;button('预览本批 →').click();
    assert.equal(dialog.open,true,'expected an executable preview: '+document.querySelector('.sheet-validation-summary').textContent);
    assert.equal(dialog.querySelector('h3').textContent,'本批执行清单');
    assert.equal(requests.length,n,'preview must be read-only');return dialog.querySelector('.sheet-confirm');
  }
  async function submit(){
    const n=requests.length;button('开始培养',dialog).click();await tick();assert.equal(requests.length,n+1);
    button('关闭',dialog).click();return requests.at(-1);
  }
  await ui.open();t.after(async()=>{await new Promise(resolve=>setTimeout(resolve,180));dom.window.close();
    for(const [key,previous] of previousGlobals){if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];}
  });
  return {ui,choose,button,dialog,field,set,paste,edit,mode,preview,submit,requests,
    assertNoReads(){assert.equal(reads,0);assert.ok(!calls.includes('trainingReadAccounts'));}};
}
