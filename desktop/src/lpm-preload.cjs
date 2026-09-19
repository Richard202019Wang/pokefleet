'use strict';
// Deliberately separate from preload.cjs: no desktop API, tokens or form values.
const {ipcRenderer}=require('electron');
let dirty=false,focused=false,lastSent=0;
const editable=node=>!!node?.closest?.('input:not([type=button]):not([type=submit]),textarea,select,[contenteditable]:not([contenteditable=false])');
function report(){ipcRenderer.send('pf:lpm-interaction',{dirty,focused});lastSent=Date.now();}
addEventListener('input',event=>{if(event.isTrusted&&editable(event.target)){dirty=true;report();}},true);
addEventListener('change',event=>{if(event.isTrusted&&editable(event.target)){dirty=true;report();}},true);
addEventListener('focusin',event=>{focused=editable(event.target);report();},true);
addEventListener('focusout',()=>{focused=false;report();},true);
for(const type of ['pointerdown','keydown','wheel'])addEventListener(type,event=>{if(event.isTrusted&&Date.now()-lastSent>1000)report();},{capture:true,passive:true});
addEventListener('DOMContentLoaded',report,{once:true});
