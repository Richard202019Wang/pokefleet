const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function environment(t){
 const dom=new JSDOM('<body><footer id="statusbar"><span id="status-jobs"></span></footer></body>',{
  url:'https://pokefleet.test/?group=second',pretendToBeVisual:true
 });
 const {window}=dom;
 Object.assign(global,{window,document:window.document,Option:window.Option,location:window.location});
 window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new window.Event('close'));};
 t.after(()=>{window.dispatchEvent(new window.Event('pagehide'));window.close();});
 return selector=>window.document.querySelector(selector);
}
test('status, details, navigation and filtering stay scoped to current LPM',async t=>{
 const $=environment(t);
 const {installTaskHub,summarizeHub}=await import('../src/task-hub.js');
 const snapshot={at:Date.now(),capacity:{online:3,max:10,free:5,at:Date.now()},closing:[56],
  fleets:[{name:'普通轮换',groupId:'default',active:true,state:'等待中',runId:'a',waiting:5,resumed:7,done:2,total:7}],
  activities:[{kind:'dailyGifts',active:true,runId:'a',sessions:[{cid:56,phase:'closing'}]}],jobs:[],warnings:[]};
 assert.equal(summarizeHub(snapshot).tasks.length,1);
 assert.deepEqual(summarizeHub(snapshot).closing,[56]);
 const gifts=Array.from({length:33},(_,i)=>({kind:'dailyGifts',source:'每日互动',category:'互动被拒',cid:i+1,
  giftFilter:'rejected',label:'互动'+(i+1),reason:'<script>failed()</script>'}));
 const failed={kind:'fleet',source:'普通轮换',groupId:'default',runId:'previous',cid:56,category:'超时',reason:'已下线',code:'timeout',replay:true};
 const calls=[];window.pfDesktop={call:async(method,params)=>{
  calls.push([method,params]);
  if(method==='overview.taskHub')return {...snapshot,issues:params.details?[...gifts,failed]:[]};
  assert.equal(method,'overview.navigate');
 }};
 $('#statusbar').onclick=()=>assert.fail('task strip should not trigger the old footer');
 installTaskHub(null,'console');installTaskHub(null,'console');await tick();
 assert.equal(calls.length,1);assert.equal(calls[0][1].details,false);
 assert.match($('#task-hub-bar').textContent,/顺延 5 · 已补上 7/);
 $('.hub-exceptions').click();await tick();
 assert.equal(calls[1][1].details,true);
 assert.equal(document.querySelectorAll('.hub-row').length,30);
 assert.equal(document.querySelector('script'),null);
 $('.hub-foot button:last-child').click();assert.equal(document.querySelectorAll('.hub-row').length,4);
 const category=$('.hub-filters select:nth-child(2)');category.value='超时';category.onchange();
 assert.equal(document.querySelectorAll('.hub-row').length,1);
 assert.equal($('.hub-row').dataset.pfCid,'56');
 $('.hub-primary').click();await tick();
 assert.deepEqual(calls.at(-1),['overview.navigate',{groupId:'default',tab:'run',followupRunId:'previous',cid:56,outcome:'timeout'}]);
 $('.hub-exceptions').click();await tick();
 $('.hub-row button').click();await tick();
 assert.equal(calls.at(-1)[1].giftFilter,'rejected');
 assert.equal(calls.at(-1)[1].groupId,'second');
 assert.equal(calls.at(-1)[1].activity,'dailyGifts');
 const panel=document.createElement('section');panel.id='desktop-lpm-panel';document.body.append(panel);
 document.body.dataset.lpmMode='full';await tick();assert.ok(panel.querySelector('#task-hub-bar'));
 document.body.dataset.lpmMode='split';await tick();assert.ok($('#statusbar #task-hub-bar'));
});
test('stale callback cannot replace newer exceptions and partial coverage is disclosed',async t=>{
 const $=environment(t);const {installTaskHub}=await import('../src/task-hub.js');
 let late;window.pfDesktop={call:async(_,args)=>args.details?{warnings:['仓库采集无法读取'],issues:[]}:new Promise(r=>{late=r;})};
 installTaskHub(null,'inventory');$('.hub-exceptions').click();await tick();
 late({fleets:[],jobs:[],issues:[],warnings:[]});await tick();
 assert.match($('.hub-note').textContent,/仓库采集无法读取/);
});
test('the follow-up shortcut limits source selection to the original account and run',async t=>{
 const $=environment(t);
 const {createFollowupWorkspace}=await import('../../extension/ui/followup_workspace.js');
 const current={runId:'source',state:'done',rows:[
  {cid:56,outcome:'failed',offlineConfirmed:true},{cid:555,outcome:'failed',offlineConfirmed:true},
  {cid:56,outcome:'unknown',offlineConfirmed:true}
 ]};
 global.chrome={runtime:{sendMessage:async({cmd})=>({ok:true,data:cmd==='getRunReports'?{current}:{}})}};
 for(const id of ['source','gone']){
  const host=document.createElement('div');document.body.append(host);
  await createFollowupWorkspace(host,{groupId:'default',runId:id,focus:{cid:56,outcome:'failed'}}).ready;
  const rows=host.querySelectorAll('.workflow-record');
  assert.equal(rows.length,id==='source'?1:0);
  if(rows.length)assert.equal(rows[0].dataset.pfCid,'56');
  else assert.match($('.roster-status').textContent,/失效/);
  host.remove();
 }
});
