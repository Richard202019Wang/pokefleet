import {createRotationAccountPicker} from '/core/ui/rotation_account_picker.js';
import {sparringConfig} from '/core/lib/sparring.js';

export async function mountSparring(panel,call,groupId){
  panel.innerHTML=`
    <header><h2>对战小号</h2><p>在 LPM 打开大号的 Friendship Winner，然后载入小号名单。</p></header>
    <div class="battle-body">
      <div class="battle-sources" aria-label="名单来源">
        <button type="button" class="btn" data-source="batch">载入上批开礼未互动</button>
        <button type="button" class="btn" data-source="all">全部未互动好友</button>
        <button type="button" class="btn" data-source="manual">手动选号</button>
      </div>
      <div class="battle-selection"><strong data-count>尚未载入名单</strong><span data-caption></span></div>
      <ul data-rows></ul>
      <div class="battle-paging" hidden><button type="button" class="btn" data-prev>上一页</button><span data-page></span><button type="button" class="btn" data-next>下一页</button></div>
      <div data-pool hidden></div>
      <div class="battle-options"><label>单号等待 <input type="number" aria-label="单号等待分钟" min="1" max="60" value="3"> 分钟</label>
      <label><input type="checkbox" data-release> 结束后释放大小号位置</label></div>
      <div class="battle-actions"><button type="button" class="btn primary" data-start>启动对战</button><button type="button" class="btn" data-stop hidden>停止对战</button><button type="button" class="btn" data-retry hidden>载入待重试小号</button></div>
      <p role="status"></p><p data-progress></p>
    </div>`;
  const el=s=>panel.querySelector(s),msg=el('[role=status]'),pool=el('[data-pool]');
  let selected=[],source='',winner=null,page=0,busy=false,active=false,last=null,timer,reading=false,picker=null;
  const pageSize=6;
  const waitInput=el('[aria-label="单号等待分钟"]'),release=el('[data-release]');
  const settingsKey='pokefleet_sparring_options_v1',store=globalThis.chrome?.storage?.local;
  let edited=false;
  const saveOptions=()=>{
    edited=true;
    if(!waitInput.value||!waitInput.validity.valid)return;
    store?.set({[settingsKey]:{minutes:Number(waitInput.value),release:release.checked}}).catch(e=>{msg.textContent='对战设置保存失败，'+e.message;});
  };
  waitInput.oninput=release.onchange=saveOptions;
  store?.get(settingsKey).then(data=>{
    const saved=data[settingsKey];
    if(edited||!saved||!Number.isInteger(saved.minutes)||saved.minutes<1||saved.minutes>60)return;
    waitInput.value=saved.minutes;release.checked=saved.release===true;
  }).catch(e=>{msg.textContent='对战设置读取失败，'+e.message;});
  function render(){
    const manual=source==='manual';
    pool.hidden=!manual;
    let count=selected.length;
    if(manual){try{count=picker.read().accountIds.length;}catch{count=0;}}
    for(const b of panel.querySelectorAll('[data-source]')){
      b.disabled=busy||active;b.setAttribute('aria-pressed',String(b.dataset.source===source));
    }
    el('[data-count]').textContent=source?'已选 '+count+' 个小号':'尚未载入名单';
    const list=el('[data-rows]');list.replaceChildren();
    if(!manual)for(const row of selected.slice(page*pageSize,(page+1)*pageSize)){
      const li=document.createElement('li'),name=document.createElement('strong'),label=document.createElement('span');
      li.dataset.pfCid=String(row.cid);
      name.textContent=row.name||row.label||('CID '+row.cid);
      label.textContent=row.label&&row.label!==name.textContent?row.label:'CID '+row.cid;
      li.append(name,label);list.append(li);
    }
    const pages=Math.ceil(selected.length/pageSize);
    el('.battle-paging').hidden=manual||pages<=1;
    el('[data-page]').textContent=(page+1)+' / '+pages;el('[data-prev]').disabled=page===0;el('[data-next]').disabled=page+1>=pages;
    el('[data-start]').disabled=busy||active||!count;
    el('[data-release]').disabled=active||busy;
    el('input[type=number][aria-label="单号等待分钟"]').disabled=active||busy;
    const battle=!!last?.refillRules?.sparringWinner;
    el('[data-stop]').hidden=!(active&&battle);
    el('[data-retry]').hidden=active||!last?.sparringResult?.reviewIds?.length;
  }
  function select(next,rows,cid,caption){
    source=next;selected=rows;winner=cid;page=0;el('[data-caption]').textContent=caption;render();
  }
  async function update(){
    if(reading)return;reading=true;
    try{
      if(panel.closest('[hidden]')||document.hidden)return;
      last=await call('getFleet',{groupId});
      active=!!last&&(!['done','stopped','error'].includes(last.state)||last.state==='stopped'&&!last.stopCleanup?.done);
      if(last?.refillRules?.sparringWinner){
        if(active)el('[data-release]').checked=last.refillRules.releasePair===true;
        const capacity=panel.previousElementSibling?.querySelector('[data-capacity]');
        if(capacity)capacity.textContent='预留 '+last.group.slots+' 个';
        const s=last.sparringResult;
        const avoid=last.avoidance;
        const waiting=avoid&&(avoid.waiting||avoid.resumed)?'待补跑 '+avoid.waiting+' · 已补位 '+avoid.resumed:'';
        el('[data-progress]').textContent=[last.message,waiting,last.refill?.rows?.[0]?.reason,s&&('新完成 '+s.newly+' · 之前已互动 '+s.already+' · 跳过 '+s.skipped+' · 待重试 '+s.reviewIds.length)].filter(Boolean).join('　');
      }else el('[data-progress]').textContent='';
      render();
    }catch(e){msg.textContent=e.message;}finally{
      reading=false;clearTimeout(timer);
      if(panel.isConnected)timer=setTimeout(update,4000);
    }
  }
  const run=fn=>async()=>{
    if(busy)return;busy=true;msg.textContent='';render();
    try{await fn();}catch(e){msg.textContent=e.message;}finally{busy=false;render();}
  };
  for(const b of panel.querySelectorAll('[data-source]'))b.onclick=run(async()=>{
    if(b.dataset.source==='manual'){
      if(!picker){
        picker=createRotationAccountPicker({load:()=>call('rosterAccountSelection'),compact:true,title:'选择账号',onChange:render});
        picker.set({mode:'selected'});pool.append(picker.host);
      }
      select('manual',[],null,'');await picker.refresh();return;
    }
    select('',[],null,'');msg.textContent='正在读取大号今日互动状态…';
    const data=await call('sparringPending',{scope:b.dataset.source});
    select(b.dataset.source,data.rows,data.winner,data.winnerName+(data.unresolved?' · '+data.unresolved+' 项待核对':''));
    msg.textContent=data.rows.length?'':'这个范围内没有可对战的未互动小号。';
  });
  el('[data-prev]').onclick=()=>{if(page>0)page--;render();};
  el('[data-next]').onclick=()=>{if((page+1)*pageSize<selected.length)page++;render();};
  el('[data-start]').onclick=run(async()=>{
    const rows=await call('sparringWinners');
    if(rows.length!==1)throw Error('请在 LPM 开启并只保留本轮的 Friendship Winner。');
    if(winner!=null&&Number(winner)!==rows[0].id)throw Error('在线 Winner 与名单对应的大号不同，请重新载入名单。');
    const ids=source==='manual'?picker.read().accountIds:selected.map(r=>r.cid);
    const cfg=sparringConfig(rows[0].id,ids,Number(el('[aria-label="单号等待分钟"]').value),el('[data-release]').checked);
    await call('startFleet',{groupId,cfg});msg.textContent='已启动对战。';await update();
  });
  el('[data-stop]').onclick=run(async()=>{await call('stopFleetGroup',{id:groupId});msg.textContent='正在收当前小号。';await update();});
  el('[data-retry]').onclick=run(async()=>select('retry',last.sparringResult.reviewIds.map(cid=>({cid})),last.refillRules.sparringWinner,'上轮待重试'));
  async function applyGiftSelection(){
    const key='pokefleet_gift_battle_selection',store=globalThis.chrome?.storage?.local;
    if(!store)return;
    const value=(await store.get(key))[key];
    if(!value?.ids?.length||Date.now()-value.at>=600000)return;
    const names=new Map((value.rows||[]).map(r=>[Number(r.cid),r]));
    select('handoff',[...new Set(value.ids.map(Number))].map(cid=>names.get(cid)||{cid}),value.senderId,value.source==='pending'?'来自本批未互动名单':'来自本批无礼物名单');
    await store.remove(key);
  }
  panel.addEventListener('gift-selection',()=>void applyGiftSelection().catch(e=>{msg.textContent=e.message;}));
  render();await applyGiftSelection();await update();
}
