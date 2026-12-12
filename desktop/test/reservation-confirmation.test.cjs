const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');

test('schedule editor saves without enabling, reviews affected work, cancels and confirms',async t=>{
 const root=path.resolve(__dirname,'../../extension/popup');
 const dom=new JSDOM(fs.readFileSync(path.join(root,'popup.html'),'utf8'),{pretendToBeVisual:true});
 const old={};
 for(const key of ['document','MutationObserver','requestAnimationFrame','setInterval']){
   old[key]=global[key];global[key]=key==='setInterval'?()=>0:key==='requestAnimationFrame'?fn=>fn():dom.window[key];
 }
 t.after(()=>{Object.assign(global,old);dom.window.close();});
 const {Reservations,RESERVATION_KEY}=await import('../../extension/lib/reservations.js');
 const {installReservationsUI}=await import('../../extension/popup/reservations_ui.js');
 const store={[RESERVATION_KEY]:{paused:true,pauseAfter:true,items:[]}};
 const queue=new Reservations({
  storage:{get:async()=>structuredClone(store),set:async v=>Object.assign(store,structuredClone(v))},
  scheme:async id=>({id,name:'收队',snapshot:{_resolvedCfg:{}}}),
  fleets:async()=>[],jobsBusy:async()=>false
 });
 const $=id=>document.getElementById(id);
 const result=await installReservationsUI({send:async msg=>{
   const {cmd,item,approval}=msg;
   let data;
   if(cmd==='scheduleQueueStatus')data=await queue.list();
   else if(cmd==='saveSchedule')data=await queue.save(item,{approval,requireApproval:true});
   else if(cmd==='scheduleImpact')data=await queue.preview(msg);
   else if(cmd==='scheduleQueueControl')data=await queue.control(msg,{requireApproval:true});
   else throw Error('Unexpected command '+cmd);
   return {ok:true,data};
 }});
 $('sd-scheme').innerHTML='<option value="s">收队</option>';
 await result.refresh();$('schedule-panel').hidden=false;
 await new Promise(resolve=>setImmediate(resolve));
 $('sd-name').value='跑完一次';
 await $('sd-save-only').onclick();
 assert.equal(store[RESERVATION_KEY].items[0].enabled,false);
 assert.equal(store[RESERVATION_KEY].paused,true);
 assert.equal($('sd-save-only').hidden,true);
 document.querySelector('.reservation-tabs button:last-child').click();
 $('sd-name').value='第二项';
 await result.save();
 assert.equal($('sd-impact').hidden,false);
 assert.match($('sd-impact').textContent,/第二项/);assert.match($('sd-impact').textContent,/可立即启动/);
 assert.match($('sd-impact').textContent,/取消「当前预约结束后暂停调度」/);
 assert.doesNotMatch($('sd-impact').textContent,/跑完一次/);
 assert.equal($('sd-confirm').hidden,false);
 $('sd-back').click();
 assert.equal($('sd-impact').hidden,true);assert.equal($('sd-name').value,'第二项');
 assert.equal(store[RESERVATION_KEY].items.length,1);
 await result.save();await $('sd-confirm').onclick();
 assert.equal($('sd-impact').hidden,true);assert.equal($('sd-save-only').hidden,true);
 assert.equal(store[RESERVATION_KEY].items.length,2);assert.equal(store[RESERVATION_KEY].paused,false);
 await $('sd-pause').onclick();assert.equal(store[RESERVATION_KEY].paused,true);
 await $('sd-pause').onclick();assert.match($('sd-impact').textContent,/恢复整个队列/);
 assert.equal(store[RESERVATION_KEY].paused,true);
 await $('sd-confirm').onclick();assert.equal(store[RESERVATION_KEY].paused,false);
});
