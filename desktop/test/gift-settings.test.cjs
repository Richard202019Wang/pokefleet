const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
test('restores the gift sender, range, concurrency and names when reopening',async()=>{
 const {mainGiftPage}=await import('../../extension/ui/main_gift_page.js');
 const dom=new JSDOM('<body></body>'),db={};
 global.document=dom.window.document;global.Option=dom.window.Option;
 global.chrome={storage:{local:{get:async()=>db,set:async value=>Object.assign(db,structuredClone(value))}}};
 const credentials=Array.from({length:5400},(_,i)=>({id:i+1,auth_username:'account'+(i+1)}));
 async function open(){
  const view=mainGiftPage({accounts:()=>credentials,call:async()=>({credentials,protectedIds:[]}),say:assert.fail});
  await view.open();return label=>view.host.querySelector('[aria-label="'+label+'"]');
 }
 const set=(control,value,event='input')=>{control.value=value;control.dispatchEvent(new dom.window.Event(event));};
 let field=await open();
 set(field('查找大号'),'account5400');set(field('小号并发'),'27');
 set(field('账号池（与轮换一致）'),'range','change');
 set(field('起始序号'),'35');set(field('结束序号'),'70');
 field=await open();
 assert.equal(field('送礼大号').value,'5400');assert.equal(field('小号并发').value,'27');
 assert.equal(field('账号池（与轮换一致）').value,'range');
 assert.equal(field('起始序号').value,'35');assert.equal(field('结束序号').value,'70');
 set(field('账号池（与轮换一致）'),'names','change');
 set(field('账号范围（账号 / LPM 名称）'),'account1\naccount2');
 field=await open();
 assert.equal(field('账号范围（账号 / LPM 名称）').value,'account1\naccount2');
 dom.window.close();
});

test('gift results provide a direct retry for failed and uncertain rows only',async()=>{
 const {mainGiftPage}=await import('../../extension/ui/main_gift_page.js');
 const dom=new JSDOM('<body></body>'),calls=[];
 global.document=dom.window.document;global.Option=dom.window.Option;
 const view=mainGiftPage({accounts:()=>[],call:async(...args)=>calls.push(args),refresh:async()=>{},say:assert.fail});
 const job={token:'batch',state:'done',interactionFirst:true,rows:[
  {giftOutcome:'skipped',receipt:'rejected',mainName:'互动56'},
  {giftOutcome:'unknown',receipt:'unknown',mainName:'互动555'},
  {giftOutcome:'interacted',dayDone:true},{giftOutcome:'empty'},{giftOutcome:'unknown',confirmedOpen:true}
 ]};
 view.update(job);
 const retry=[...view.bar.children].find(b=>b.textContent.includes('复核并补开未成功'));
 assert.equal(retry.hidden,false);assert.match(retry.textContent,/（2）/);
 await retry.onclick();assert.deepEqual(calls,[['dailyGiftRecheck',{token:'batch',retryMissed:true}]]);
 view.update({...job,inFlight:true});assert.equal(retry.hidden,true);
 view.update({...job,rows:job.rows.slice(2)});assert.equal(retry.hidden,true);
 dom.window.close();
});

test('gift search, single action, multi-filter selection and battle handoff keep the requested scope',async()=>{
 const {mainGiftPage}=await import('../../extension/ui/main_gift_page.js');
 const dom=new JSDOM('<body></body>'),calls=[],battle=[];
 global.document=dom.window.document;global.Option=dom.window.Option;
 const view=mainGiftPage({accounts:()=>[],call:async(...args)=>calls.push(args),refresh:async()=>{},say:assert.fail,
  handoff:async(...args)=>battle.push(args)});
 dom.window.document.body.append(view.host,view.bar);
 const job={token:'a',senderId:777,state:'done',interactionFirst:true,rows:[56,560,555,22].map(mainId=>({
  mainId,mainName:'互动'+mainId,mainInteracted:mainId===22,giftOutcome:mainId===22?'interacted':'rejected',receipt:'rejected'
 }))};
 view.update(job);
 const button=(el,label)=>[...el.querySelectorAll('button')].find(b=>b.textContent.includes(label));
 const find=view.host.querySelector('[aria-label="搜索本批开礼账号"]');
 const search=value=>{find.value=value;find.dispatchEvent(new dom.window.Event('input'));};
 const visible=()=>[...view.host.querySelectorAll('.gift-scoped-row')].map(el=>el.dataset.pfCid);
 const select=id=>view.host.querySelector('[data-pf-cid="'+id+'"] input').click();
 search('互动56');assert.deepEqual(visible(),['56','560']);
 button(view.host,'精确匹配').click();assert.deepEqual(visible(),['56']);
 await button(view.bar,'复核并补开').onclick();
 assert.deepEqual(calls.pop(),['dailyGiftRecheck',{token:'a',retryMissed:true,targetKeys:['56']}]);
 select(56);search('互动555');select(555);
 await button(view.host.querySelector('.gift-scoped-row'),'只复核').onclick();
 assert.deepEqual(calls.pop(),['dailyGiftRecheck',{token:'a',targetKeys:['555']}]);
 await button(view.bar,'复核并补开').onclick();
 assert.deepEqual(calls.pop(),['dailyGiftRecheck',{token:'a',retryMissed:true,targetKeys:['56','555']}]);
 search('互动22');select(22);
 await button(view.bar,'未互动转对战').onclick();
 assert.deepEqual(battle[0].slice(0,3),[777,[56,555],'pending']);
 button(view.host,'恢复整批').click();search('missing');
 assert.equal(button(view.bar,'复核并补开').hidden,true);
 view.update({...job,token:'b'});assert.equal(find.value,'');
 await button(view.bar,'只复核').onclick();
 assert.deepEqual(calls.pop(),['dailyGiftRecheck',{token:'b'}]);dom.window.close();
});
