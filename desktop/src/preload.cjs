'use strict';
const {contextBridge,ipcRenderer}=require('electron');
const events=new Map();
const event=name=>({addListener(fn){if(!events.has(name))events.set(name,new Set());events.get(name).add(fn);},removeListener(fn){events.get(name)?.delete(fn);}});
const source=location.href;
const origin=location.protocol+'//'+location.host;
const call=(method,args)=>ipcRenderer.invoke('pf:call',{method,args,source});
function callback(p,cb){if(!cb)return p;p.then(cb,e=>cb({ok:false,error:e.message}));}
ipcRenderer.on('pf:event',(_e,{name,args=[]})=>{for(const fn of events.get(name)??[])fn(...args);});
ipcRenderer.on('pf:command',(_e,{id,message,sender})=>{
  let answered=false,handled=false;
  const respond=value=>{if(!answered){answered=true;ipcRenderer.send('pf:response',{id,value});}};
  for(const fn of events.get('message')??[]){try{if(fn(message,sender,respond)===true)handled=true;}catch(e){respond({ok:false,error:e.message});}}
  if(!handled&&!answered)respond({ok:false,error:'未知桌面命令'});
});
const storage=area=>({get:keys=>call('storage.get',{area,keys}),set:values=>call('storage.set',{area,values}),remove:keys=>call('storage.remove',{area,keys})});
contextBridge.exposeInMainWorld('pfChrome',{
 storage:{local:storage('local'),session:storage('session')},
 runtime:{getURL:p=>origin+'/core/'+p.replace(/^\//,''),getPlatformInfo:()=>call('platform'),
  sendMessage:(message,cb)=>callback(call('message',message),cb),onMessage:event('message'),onInstalled:event('installed'),onStartup:event('startup')},
 alarms:{create:(name,info)=>call('alarm.create',{name,info}),get:name=>call('alarm.get',{name}),getAll:()=>call('alarm.all'),clear:name=>call('alarm.clear',{name}),onAlarm:event('alarm')},
 tabs:{query:async()=>[],sendMessage:async()=>{throw new Error('桌面版使用直接登录');},reload:async()=>{},create:args=>call('open',args)},
 identity:{getRedirectURL:()=> 'http://127.0.0.1/drive',launchWebAuthFlow:args=>call('oauth',args)}
});
contextBridge.exposeInMainWorld('pfDesktop',{
 call,open:page=>call('open',{page}),ready:()=>call('ready'),fetch:args=>call('fetch',args),abort:id=>ipcRenderer.send('pf:abort',id),
 on:event('desktop'),
});
