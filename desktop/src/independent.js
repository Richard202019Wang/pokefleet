export const INDEPENDENT_GROUP='g_00000000000000000000000000000094';
const call=async(cmd,args={})=>{const r=await chrome.runtime.sendMessage({cmd,...args});if(!r.ok)throw Error(r.error||'操作失败');return r.data;};
export async function openIndependent(){
  if(new URL(location.href).searchParams.get('group')===INDEPENDENT_GROUP){document.querySelector('#tabs [data-tab=fleet]')?.click();return;}
  const dialog=document.createElement('dialog');dialog.style.cssText='max-width:520px;width:90%;padding:28px;border-radius:16px;border:1px solid #8195ad;background:var(--desktop-panel,#fff);color:var(--desktop-text,#18283b)';
  dialog.innerHTML='<h2>独立小号轮换</h2><p>单独的账号池、预设、运行状态与启停。普通轮换继续使用原来的方案。</p><p role="status">正在读取分组…</p><div style="display:flex;gap:12px;margin-top:20px"><button class="btn primary" type="button" disabled>创建并打开</button><button class="btn" type="button">关闭</button></div>';
  document.body.append(dialog);dialog.showModal();dialog.addEventListener('close',()=>dialog.remove());
  const status=dialog.querySelector('[role=status]'),[open,close]=dialog.querySelectorAll('button');close.onclick=()=>dialog.close();
  const enter=async()=>{sessionStorage.setItem('pf-desktop-console-tab','fleet');sessionStorage.setItem('pf-plan-step','accounts');await pfDesktop.call('groups.select',{id:INDEPENDENT_GROUP});dialog.close();};
  try{
    const catalog=await call('listFleetGroups');
    if(catalog.groups.some(g=>g.id===INDEPENDENT_GROUP)){await enter();return;}
    if(catalog.capacity.error)throw Error(catalog.capacity.error);
    const room=catalog.enabled?catalog.capacity.available:catalog.capacity.max-catalog.capacity.reserved-1;
    if(room<1)throw Error('没有空闲名额。请在运行页的「车头分组 → 管理固定名额」减少普通组名额，留出至少 1 个，再打开此页。');
    status.textContent=catalog.enabled?'首次创建预留 1 个独立位置；以后可在本页调整固定名额。':'首次创建将为普通轮换保留 '+(catalog.capacity.max-catalog.capacity.reserved-1)+' 个名额，为独立小号预留 1 个名额。已有方案不变。';
    open.disabled=false;open.onclick=async()=>{open.disabled=true;status.textContent='正在创建独立工作组…';try{
      if(!catalog.enabled)await call('saveFleetGroup',{id:'default',name:'普通轮换',slots:catalog.capacity.max-catalog.capacity.reserved-1});
      await call('saveFleetGroup',{id:INDEPENDENT_GROUP,name:'独立小号轮换',slots:1});await enter();
    }catch(e){status.textContent=e.message+'。创建不会停止正在运行的普通轮换；首次分配名额需等原单组收队完成。';open.disabled=false;}};
  }catch(e){status.textContent=e.message;}
}
export function installIndependent(){
  if(new URL(location.href).searchParams.get('group')!==INDEPENDENT_GROUP)return;
  document.body.classList.add('independent-workspace');
  const heading=document.querySelector('#tab-fleet .desktop-page-heading');
  if(heading){heading.querySelector('h1').textContent='独立小号轮换';heading.querySelector('p').textContent='本页单独保存、单独启动；普通轮换和固定大号继续运行。';}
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
