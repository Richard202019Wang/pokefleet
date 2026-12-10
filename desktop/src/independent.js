export const INDEPENDENT_GROUP='g_00000000000000000000000000000094';
const call=async(cmd,args={})=>{const r=await chrome.runtime.sendMessage({cmd,...args});if(!r.ok)throw Error(r.error||'操作失败');return r.data;};
export async function openIndependent(){
  if(new URL(location.href).searchParams.get('group')===INDEPENDENT_GROUP){document.querySelector('#tabs [data-tab=fleet]')?.click();return;}
  const existing=document.querySelector('dialog.independent-create[open]');if(existing){existing.focus();return;}
  const dialog=document.createElement('dialog');dialog.className='pf-dialog independent-create';dialog.setAttribute('aria-labelledby','independent-create-title');
  dialog.innerHTML='<h2 id="independent-create-title">独立小号轮换</h2><p>为这批小号分配名额，然后单独选择账号和任务预设。</p><p class="independent-budget" role="status">正在读取可用名额…</p><div class="dialog-actions"><button class="btn ghost" type="button">返回</button><button class="btn primary" type="button" disabled>创建独立轮换</button></div>';
  document.body.append(dialog);dialog.showModal();dialog.addEventListener('close',()=>dialog.remove());
  const status=dialog.querySelector('[role=status]'),[close,open]=dialog.querySelectorAll('button');close.onclick=()=>dialog.close();
  const enter=async()=>{sessionStorage.setItem('pf-desktop-console-tab','fleet');sessionStorage.setItem('pf-plan-step','accounts');await pfDesktop.call('groups.select',{id:INDEPENDENT_GROUP});dialog.close();};
  try{
    const catalog=await call('listFleetGroups');
    if(!dialog.open)return;
    if(catalog.groups.some(g=>g.id===INDEPENDENT_GROUP)){await enter();return;}
    if(catalog.capacity.error)throw Error(catalog.capacity.error);
    const room=catalog.enabled?catalog.capacity.available:catalog.capacity.max-catalog.capacity.reserved-1;
    if(room<1&&!(catalog.groups.find(g=>g.id==='default')?.slots>1))throw Error('没有空闲名额。请在运行页的「车头分组 → 管理固定名额」减少普通组名额，留出至少 1 个，再打开此页。');
    status.textContent=catalog.enabled?'启用后预留 1 个独立位置；没有空闲名额时从普通组划出 1 个（普通组需已收队）。已保存的选号和预设会保留。':'首次创建将为普通轮换保留 '+(catalog.capacity.max-catalog.capacity.reserved-1)+' 个名额，为独立小号预留 1 个名额。已有方案不变。';
    open.disabled=false;open.onclick=async()=>{open.disabled=true;status.textContent='正在创建独立工作组…';try{
      if(catalog.enabled&&room<1){const normal=catalog.groups.find(g=>g.id==='default');await call('saveFleetGroup',{id:'default',name:normal.name,autoRemaining:normal.autoRemaining===true,manualBudget:normal.manualBudget===true,slots:normal.slots-1});}
      if(!catalog.enabled)await call('saveFleetGroup',{id:'default',name:'普通轮换',autoRemaining:true,slots:catalog.capacity.max-catalog.capacity.reserved-1});
      await call('saveFleetGroup',{id:INDEPENDENT_GROUP,name:'独立小号轮换',slots:1});await enter();
    }catch(e){status.textContent=e.message+'。创建不会停止正在运行的普通轮换；首次分配名额需等原单组收队完成。';open.disabled=false;}};
  }catch(e){status.textContent=e.message;}
}
export function installIndependent(){
  if(new URL(location.href).searchParams.get('group')!==INDEPENDENT_GROUP)return;
  document.body.classList.add('independent-workspace');
  const heading=document.querySelector('#tab-fleet .desktop-page-heading');
  if(heading){heading.querySelector('h1').textContent='独立小号轮换';heading.querySelector('p').textContent='本页单独保存、单独启动；普通轮换和固定大号继续运行。';}
  const management=document.createElement('section');management.className='workbench-card independent-management';management.innerHTML='<div class="independent-managed-head"><h3>本组名额</h3><strong data-capacity>正在读取…</strong></div><details><summary>管理与释放名额</summary><p>关闭后本组自动收队。下线确认后归还名额，下次启动普通组时生效。选号与预设会保留。</p><button type="button" class="btn danger">关闭独立轮换并释放名额</button><p role="status"></p></details>';
  heading?.after(management);
  const sparring=document.createElement('details');sparring.className='workbench-card';
  const title=document.createElement('summary');title.textContent='对战互动 · 固定 Winner，逐个轮换小号';sparring.append(title);
  management.after(sparring);
  let mounted=false;
  sparring.addEventListener('toggle',async()=>{
    if(!sparring.open||mounted)return;mounted=true;
    try{const {mountSparring}=await import('./sparring-panel.js');await mountSparring(sparring,call,INDEPENDENT_GROUP);}
    catch(e){sparring.append(document.createTextNode(e.message));}
  });
  const revealGiftSelection=async()=>{
    const key='pokefleet_gift_battle_selection',storage=globalThis.chrome?.storage?.local;
    if(!storage)return;
    const selection=(await storage.get(key))[key];
    if(selection?.ids?.length&&Date.now()-selection.at<600000){
      sparring.open=true;sparring.dispatchEvent(new Event('gift-selection'));sparring.scrollIntoView?.({block:'start'});
    }
  };
  document.addEventListener('pokefleet:gift-battle',()=>void revealGiftSelection().catch(()=>{}));
  void revealGiftSelection().catch(()=>{});
  const button=management.querySelector('button'),status=management.querySelector('[role=status]');
  call('listFleetGroups').then(data=>{const group=data.groups.find(g=>g.id===INDEPENDENT_GROUP);management.querySelector('[data-capacity]').textContent=`当前预留 ${group?.slots??0} 个名额`;}).catch(e=>{management.querySelector('[data-capacity]').textContent='名额读取失败';management.querySelector('details').open=true;status.textContent=e.message;});
  button.onclick=async()=>{
    button.disabled=true;status.textContent='正在停止独立小号，等待确认下线；其他组继续运行…';
    try{
      await call('stopFleetGroup',{id:INDEPENDENT_GROUP});
      for(let attempt=0;attempt<120;attempt++){
        const data=await call('listFleetGroups');const group=data.groups.find(g=>g.id===INDEPENDENT_GROUP),f=group?.fleet;
        if(!group||!f||f.state==='done'||f.state==='stopped'&&f.stopCleanup?.done===true){
          if(group)await call('removeFleetGroup',{id:INDEPENDENT_GROUP});
          status.textContent='已关闭，名额已归还普通组；选号与预设已保留。';
          await pfDesktop.call('groups.select',{id:'default'});return;
        }
        status.textContent='正在收队，仍保留名额直到确认下线。请稍候…';
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
      throw Error('下线尚未确认，未释放名额。可检查本组运行状态后再次点击关闭');
    }catch(e){status.textContent=e.message;button.disabled=false;}
  };
  const runHeading=document.querySelector('#tab-run h1');if(runHeading)runHeading.textContent='独立小号 · 运行状态';
  const mode=document.getElementById('fleet-refill-mode');mode.value='independent';
  for(const id of ['fleet-tether','fleet-anchor-own','fleet-solo-on'])document.getElementById(id).checked=false;
  const preset=document.querySelector('[name=\"fleet-cfg-src\"][value=preset]');preset.checked=true;preset.dispatchEvent(new Event('change',{bubbles:true}));
  document.getElementById('fleet-reserve').value='0';
  const options=document.getElementById('fleet-refill-options');options.hidden=true;
  const settings=document.getElementById('fleet-independent-settings');settings.hidden=false;
  const style=document.createElement('style');style.textContent='.independent-workspace #fleet-refill-options,.independent-workspace #plan-roles,.independent-workspace #plan-anchors,.independent-workspace #plan-solo,.independent-workspace #plan-leader,.independent-workspace #plan-batch{display:none!important}.independent-workspace #fleet-independent-settings{margin-bottom:20px;background:var(--desktop-panel);border-color:var(--desktop-line)!important}.independent-workspace #fleet-independent-settings input{font:inherit}.independent-workspace #fleet-independent-settings .dp-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.independent-workspace #fleet-independent-settings label{display:flex;flex-direction:column;gap:8px}.independent-workspace #fleet-independent-settings input{width:100%;box-sizing:border-box}.independent-workspace #fleet-independent-settings h3{margin-top:0}';document.head.append(style);
  const highlight=()=>{for(const b of document.querySelectorAll('.desktop-navigation [data-open]'))b.removeAttribute('aria-current');document.querySelector('[data-open=independent]')?.setAttribute('aria-current','page');};
  document.getElementById('tabs')?.addEventListener('click',()=>queueMicrotask(highlight));highlight();
  const start=document.getElementById('btn-fleet-start');if(start)start.textContent='启动独立小号';
  const stop=document.getElementById('run-stop');if(stop)stop.textContent='停止独立小号';
}
