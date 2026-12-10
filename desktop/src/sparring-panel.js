import {createRotationAccountPicker} from '/core/ui/rotation_account_picker.js';
import {sparringConfig} from '/core/lib/sparring.js';

export async function mountSparring(panel,call,groupId){
  const body=document.createElement('div');
  body.innerHTML='<p>先在 LPM 开启一个 Friendship Winner。小号逐个上场，确认今日互动后收号。</p><label>指定大号 <select aria-label="指定 Winner"></select></label> <button type="button" class="btn ghost" data-refresh>刷新 Winner</button><label> 单号等待上限（分钟） <input type="number" min="1" max="60" value="3" style="width:5em"></label><div data-pool></div><div class="roster-actions"><button type="button" class="btn primary" data-start>启动对战互动</button><button type="button" class="btn ghost" data-stop hidden>停止对战互动</button><button type="button" class="btn ghost" data-retry hidden>载入待重试小号</button></div><p role="status"></p><p data-progress></p>';
  panel.append(body);
  const el=s=>body.querySelector(s),winner=el('select'),msg=el('[role=status]');
  const picker=createRotationAccountPicker({load:()=>call('rosterAccountSelection'),title:'对战小号'});
  picker.set({mode:'selected'});el('[data-pool]').append(picker.host);
  let last=null,busy=false,timer=null,reading=false,requestedWinner=null;
  const refresh=async()=>{
    const old=winner.value,rows=await call('sparringWinners');
    winner.replaceChildren(new Option('请选择已启动的大号',''));
    for(const row of rows)winner.add(new Option(row.name+' · CID '+row.id,row.id));
    if(requestedWinner)winner.value=String(requestedWinner);
    else if(rows.some(r=>String(r.id)===old))winner.value=old;
    else if(rows.length===1)winner.value=String(rows[0].id);
    msg.textContent=rows.length===0?'尚未读到运行中的 Friendship Winner。':rows.length>1?'当前有多个 Winner，请在 LPM 只保留目标大号后刷新。':'';
  };
  winner.onchange=()=>{requestedWinner=null;};
  const update=async()=>{
    if(reading)return;
    reading=true;
    try{
      last=await call('getFleet',{groupId});
      const isBattle=!!last?.refillRules?.sparringWinner;
      const active=last && (!['done','stopped','error'].includes(last.state)||last.state==='stopped'&&!last.stopCleanup?.done);
      const s=last?.sparringResult;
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
  el('[data-refresh]').onclick=run(refresh);
  el('[data-start]').onclick=run(async()=>{
    const cfg=sparringConfig(winner.value,picker.read().accountIds,Number(el('input[type=number]').value));
    el('[data-start]').disabled=true;msg.textContent='正在核对 Winner 和好友名单…';
    await call('startFleet',{groupId,cfg});msg.textContent='已启动对战互动。';
  });
  el('[data-stop]').onclick=run(async()=>{await call('stopFleetGroup',{id:groupId});msg.textContent='正在收当前小号。';});
  el('[data-retry]').onclick=run(async()=>{
    winner.value=String(last.refillRules.sparringWinner);picker.set({mode:'selected',selectedIds:last.sparringResult.reviewIds});
    msg.textContent='已载入待重试账号，核对后可再次启动。';
  });
  panel.addEventListener('toggle',()=>{clearTimeout(timer);if(panel.open)void update();});
  const reads=await Promise.allSettled([refresh(),picker.refresh()]);
  for(const r of reads)if(r.status==='rejected')msg.textContent=r.reason.message;
  async function applyGiftSelection(){
    const key='pokefleet_gift_battle_selection',storage=globalThis.chrome?.storage?.local;
    if(!storage)return;
    const selection=(await storage.get(key))[key];
    if(!selection?.ids?.length||Date.now()-selection.at>=600000)return;
    picker.set({mode:'selected',selectedIds:selection.ids});requestedWinner=selection.senderId;winner.value=String(requestedWinner);
    msg.textContent='已载入 '+selection.ids.length+' 个无礼物账号。'+(winner.value?'确认后可启动对战互动。':'请先在 LPM 启动对应的大号 Winner，再点刷新。');
    await storage.remove(key);
  }
  panel.addEventListener('gift-selection',()=>void applyGiftSelection().catch(e=>{msg.textContent=e.message;}));
  await applyGiftSelection();await update();
}
