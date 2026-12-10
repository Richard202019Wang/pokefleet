import {createRotationAccountPicker} from '/core/ui/rotation_account_picker.js';
import {sparringConfig} from '/core/lib/sparring.js';

export async function mountSparring(panel,call,groupId){
  const body=document.createElement('div');
  body.innerHTML='<p>先在 LPM 手动开启一个 Friendship Winner。启动时自动识别大号，小号逐个上场。</p><label>单号等待上限（分钟） <input type="number" min="1" max="60" value="3" style="width:5em"></label><label><input type="checkbox" data-release> 轮换结束后释放大小号位置</label><div data-pool></div><div class="roster-actions"><button type="button" class="btn primary" data-start>启动对战互动</button><button type="button" class="btn ghost" data-stop hidden>停止对战互动</button><button type="button" class="btn ghost" data-retry hidden>载入待重试小号</button></div><p role="status"></p><p data-progress></p>';
  panel.append(body);
  const el=s=>body.querySelector(s),msg=el('[role=status]');
  const picker=createRotationAccountPicker({load:()=>call('rosterAccountSelection'),title:'对战小号'});
  picker.set({mode:'selected'});el('[data-pool]').append(picker.host);
  let last=null,busy=false,timer=null,reading=false,requestedWinner=null;
  const update=async()=>{
    if(reading)return;
    reading=true;
    try{
      last=await call('getFleet',{groupId});
      const isBattle=!!last?.refillRules?.sparringWinner;
      const active=last && (!['done','stopped','error'].includes(last.state)||last.state==='stopped'&&!last.stopCleanup?.done);
      const s=last?.sparringResult;
      if(isBattle&&last.group){
        const capacity=panel.previousElementSibling?.querySelector('[data-capacity]');
        if(capacity)capacity.textContent='当前预留 '+last.group.slots+' 个名额';
      }
      const release=el('[data-release]');
      release.disabled=!!active;
      if(active&&isBattle)release.checked=last.refillRules.releasePair===true;
      el('[data-start]').disabled=busy||!!active;
      el('[data-stop]').hidden=!(active&&isBattle);
      el('[data-retry]').hidden=!!active||!isBattle||!s?.reviewIds.length;
      el('[data-progress]').textContent=isBattle?[last.message,last.refill?.rows?.[0]?.reason,
        s&&('新完成 '+s.newly+' · 开始前已互动 '+s.already+' · 跳过 '+s.skipped+' · 待重试 '+s.reviewIds.length)].filter(Boolean).join('　'):'';
    }catch(e){msg.textContent=e.message;}finally{
      reading=false;clearTimeout(timer);
      if(panel.open&&panel.isConnected)timer=setTimeout(update,4000);
    }
  };
  const run=fn=>async()=>{
    if(busy)return;busy=true;
    try{await fn();}catch(e){msg.textContent=e.message;}finally{busy=false;await update();}
  };
  el('[data-start]').onclick=run(async()=>{
    const rows=await call('sparringWinners');
    if(rows.length!==1)throw Error(rows.length?'有多个 Winner，请在 LPM 只保留本轮的大号。':'请先在 LPM 手动开启 Friendship Winner。');
    if(requestedWinner!=null&&Number(requestedWinner)!==rows[0].id)throw Error('在线 Winner 与这份小号名单对应的大号不同，请核对 LPM。');
    const cfg=sparringConfig(rows[0].id,picker.read().accountIds,Number(el('input[type=number]').value),el('[data-release]').checked);
    el('[data-start]').disabled=true;msg.textContent='正在核对 Winner 和好友名单…';
    await call('startFleet',{groupId,cfg});requestedWinner=null;msg.textContent='已启动对战互动。';
  });
  el('[data-stop]').onclick=run(async()=>{await call('stopFleetGroup',{id:groupId});msg.textContent='正在收当前小号。';});
  el('[data-retry]').onclick=run(async()=>{
    requestedWinner=last.refillRules.sparringWinner;picker.set({mode:'selected',selectedIds:last.sparringResult.reviewIds});
    msg.textContent='已载入待重试账号，核对后可再次启动。';
  });
  panel.addEventListener('toggle',()=>{clearTimeout(timer);if(panel.open)void update();});
  try{await picker.refresh();}catch(e){msg.textContent=e.message;}
  async function applyGiftSelection(){
    const key='pokefleet_gift_battle_selection',storage=globalThis.chrome?.storage?.local;
    if(!storage)return;
    const selection=(await storage.get(key))[key];
    if(!selection?.ids?.length||Date.now()-selection.at>=600000)return;
    picker.set({mode:'selected',selectedIds:selection.ids});requestedWinner=selection.senderId;
    msg.textContent='已载入 '+selection.ids.length+' 个无礼物账号。请在 LPM 开启对应大号的 Winner 后启动。';
    await storage.remove(key);
  }
  panel.addEventListener('gift-selection',()=>void applyGiftSelection().catch(e=>{msg.textContent=e.message;}));
  await applyGiftSelection();await update();
}
