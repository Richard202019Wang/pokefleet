export function installLpmPanel(sidebar,{detached=false}={}){
 if(detached)return;
 const style=document.createElement('link');style.rel='stylesheet';style.href='/lpm-panel.css';document.head.append(style);
 const button=document.createElement('button');button.type='button';button.id='desktop-lpm-open';
 button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 6.5h.1M10 6.5h.1M12 12v5m-3-2.5h6"/></svg><span>LPM 网页</span>';
 sidebar.querySelector('.desktop-navigation').append(button);
 const panel=document.createElement('section');panel.id='desktop-lpm-panel';panel.hidden=true;panel.setAttribute('aria-label','内置 LPM 网页');
 panel.innerHTML=`<header class="lpm-heading"><div><strong>LPM 网页</strong><span id="lpm-space"></span></div><div class="lpm-mode-actions"><button type="button" id="lpm-split" aria-pressed="false">左右分屏</button><button type="button" id="lpm-close" title="收起 LPM，保留页面" aria-label="收起 LPM">×</button></div></header>
 <div class="lpm-toolbar"><div class="lpm-history"><button type="button" id="lpm-back" title="后退" aria-label="后退">←</button><button type="button" id="lpm-forward" title="前进" aria-label="前进">→</button><button type="button" id="lpm-home">首页</button></div><button type="button" id="lpm-refresh">立即刷新</button><label class="lpm-auto-label"><input type="checkbox" id="lpm-auto" checked>自动同步</label><button type="button" id="lpm-external" title="在系统浏览器中打开">浏览器打开 ↗</button></div>
 <div class="lpm-info"><span id="lpm-load-state" role="status"></span><span id="lpm-last-sync"></span></div>
 <p class="lpm-login-note">网页登录与 PokeFleet 登录独立；首次请登录此工作空间的 LPM 账号。</p>
 <div id="lpm-view-slot"><div class="lpm-placeholder">正在打开 LPM…</div></div>`;
 document.body.append(panel);
 const divider=document.createElement('div');divider.id='lpm-divider';divider.tabIndex=0;divider.setAttribute('role','separator');divider.setAttribute('aria-orientation','vertical');divider.setAttribute('aria-label','调整 PokeFleet 与 LPM 分屏宽度');divider.title='拖动调整宽度；双击恢复 50:50；方向键微调';divider.innerHTML='<span></span><output></output>';document.body.append(divider);
 let ratio=.5,dragging=false,ratioTouched=false;
 const ratioKey='pokefleet_lpm_split_ratio';
 chrome.storage.local.get(ratioKey).then(saved=>{const n=saved[ratioKey];if(!ratioTouched && Number.isFinite(n) && n>0 && n<1){ratio=n;schedule();}}).catch(()=>{});
 function resizeRatio(x){ratioTouched=true;ratio=x/innerWidth;schedule();}
 function saveRatio(){chrome.storage.local.set({[ratioKey]:ratio}).catch(()=>{});}
 function endDrag(){if(!dragging)return;dragging=false;document.body.classList.remove('lpm-resizing');saveRatio();schedule();}
 divider.onpointerdown=event=>{if(event.button!==0)return;event.preventDefault();dragging=true;divider.setPointerCapture(event.pointerId);document.body.classList.add('lpm-resizing');schedule();};
 divider.onpointermove=event=>{if(dragging)resizeRatio(event.clientX);};
 divider.onpointerup=divider.onpointercancel=divider.onlostpointercapture=endDrag;
 divider.ondblclick=()=>{resizeRatio(innerWidth/2);saveRatio();};
 divider.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home'].includes(event.key))return;event.preventDefault();resizeRatio(event.key==='Home'?innerWidth/2:ratio*innerWidth+(event.key==='ArrowLeft'?-20:20));saveRatio();};
 addEventListener('blur',endDrag);
 const $=id=>panel.querySelector('#'+id);let state={mode:'off'},layoutScheduled=false,lastLayout='',disposed=false;
 const call=(method,args)=>pfDesktop.call(method,args);
 async function run(action){try{render(await action());}catch(error){$('lpm-load-state').textContent=error.message;}}
 function isDialogOpen(){return !![...document.querySelectorAll('dialog[open],.pop-panel:not([hidden])')].find(node=>node.getClientRects().length);}
 function layout(){
  layoutScheduled=false;if(disposed)return;
  const split=state.mode==='split'&&innerWidth>=1160;
  const side=parseFloat(getComputedStyle(document.body).getPropertyValue('--desktop-sidebar'))||240;
  const leftMin=Math.max(600,side+350),rightMin=420;
  const left=Math.round(Math.max(leftMin,Math.min(innerWidth-rightMin,innerWidth*ratio)));
  if(split){ratio=left/innerWidth;document.body.style.setProperty('--lpm-width',(innerWidth-left)+'px');}
  divider.hidden=!split;divider.style.left=(left-5)+'px';divider.setAttribute('aria-valuemin',String(Math.round(leftMin/innerWidth*100)));divider.setAttribute('aria-valuemax',String(Math.round((innerWidth-rightMin)/innerWidth*100)));divider.setAttribute('aria-valuenow',String(Math.round(ratio*100)));divider.setAttribute('aria-valuetext',`左侧 ${Math.round(ratio*100)}%，右侧 ${100-Math.round(ratio*100)}%`);divider.querySelector('output').textContent=`${Math.round(ratio*100)} : ${100-Math.round(ratio*100)}`;
  document.body.dataset.lpmMode=state.mode==='off'?'off':split?'split':'full';
  $('lpm-split').textContent=state.mode==='split'?'单页显示':'左右分屏';$('lpm-split').setAttribute('aria-pressed',String(state.mode==='split'));
  $('lpm-split').title=state.mode==='split'&&!split?'窗口较窄，已显示单页；放大窗口后恢复分屏':'';
  const rect=$('lpm-view-slot').getBoundingClientRect(),visible=state.mode!=='off'&&!document.hidden&&!isDialogOpen()&&!dragging;
  // Hide the native child only during dragging so pointer capture spans both panes; no navigation or reload.
  // A native child view is above HTML. Suspend it while local dialogs are open.
  const args={visible,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
  const key=JSON.stringify(args);if(key!==lastLayout){lastLayout=key;call('lpm.layout',args).catch(()=>{lastLayout='';});}
  const cover=state.mode!=='off'&&!split;
  for(const node of document.body.children){if(node===panel||node===divider||node===sidebar||node.tagName==='SCRIPT'||node.tagName==='DIALOG'||node.classList.contains('pop-panel'))continue;
   if(cover&&!node.inert){node.inert=true;node.dataset.lpmInert='true';}else if(!cover&&node.dataset.lpmInert){node.inert=false;delete node.dataset.lpmInert;}}
 }
 function schedule(){if(!layoutScheduled){layoutScheduled=true;requestAnimationFrame(layout);}}
 function render(next){if(!next||disposed)return;const wasOff=state.mode==='off';state=next;if(wasOff&&state.mode!=='off')observeDialogs();else if(!wasOff&&state.mode==='off')dialogs.disconnect();panel.hidden=state.mode==='off';button.classList.toggle('lpm-active',!panel.hidden);
  panel.dataset.load=state.error?'error':state.loading?'loading':'ready';button.setAttribute('aria-expanded',String(!panel.hidden));$('lpm-auto').checked=state.auto;$('lpm-space').textContent=[state.profileName,state.identity].filter(Boolean).join(' · ');
  $('lpm-back').disabled=!state.canBack;$('lpm-forward').disabled=!state.canForward;$('lpm-refresh').textContent=state.error||state.loading?'重新加载':'立即刷新';
  $('lpm-load-state').textContent=state.error||(state.loading?'正在加载 LPM…':state.pending?(state.dirty?'待同步 · 页面有输入，保存后可点立即刷新':state.focused?'待同步 · 正在输入':state.auto?'账号或任务已变化，等待合并同步':'有新变化 · 自动同步已关闭'):(state.auto?'自动同步已开启':'自动同步已关闭'));
  $('lpm-last-sync').textContent=state.lastLoadedAt?'最近加载 '+new Date(state.lastLoadedAt).toLocaleTimeString():'尚未加载';
  $('lpm-view-slot').dataset.error=String(!!state.error);schedule();
 }
 button.onclick=()=>run(()=>call('lpm.mode',{mode:state.mode==='off'?'full':state.mode}));
 $('lpm-close').onclick=()=>run(()=>call('lpm.mode',{mode:'off'}));
 $('lpm-split').onclick=()=>run(()=>call('lpm.mode',{mode:state.mode==='split'?'full':'split'}));
 $('lpm-auto').onchange=()=>run(()=>call('lpm.auto',{value:$('lpm-auto').checked}));
 for(const [id,action]of [['lpm-refresh','reload'],['lpm-back','back'],['lpm-forward','forward'],['lpm-home','home'],['lpm-external','external']])$(id).onclick=()=>run(()=>call('lpm.action',{action}));
 sidebar.addEventListener('click',event=>{if(event.target.closest('[data-open],[data-warehouse]')&&state.mode==='full')void run(()=>call('lpm.mode',{mode:'off'}));},true);
 const receive=event=>{if(event.type==='lpm')render(event.state);};pfDesktop.on.addListener(receive);
 const resize=new ResizeObserver(schedule);resize.observe(panel);resize.observe($('lpm-view-slot'));resize.observe(sidebar);
 const dialogs=new MutationObserver(records=>{if(state.mode==='off')return;if(records.some(r=>r.target.tagName==='DIALOG'||r.target.classList?.contains('pop-panel')||[...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1&&(n.matches('dialog,.pop-panel')||n.querySelector('dialog,.pop-panel')))))schedule();});
 function observeDialogs(){dialogs.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden']});}
 addEventListener('resize',schedule);document.addEventListener('visibilitychange',schedule);
 addEventListener('beforeunload',()=>{disposed=true;resize.disconnect();dialogs.disconnect();pfDesktop.on.removeListener(receive);},{once:true});
 void run(()=>call('lpm.status'));
}
