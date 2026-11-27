export function installReservationsUI({send}) {
  const $=id=>document.getElementById(id);
  const panel=$('schedule-panel'),queue=panel.querySelector('.reservation-queue'),editor=panel.querySelector('.reservation-editor');
  const sheet=document.createElement('link');sheet.rel='stylesheet';sheet.href=new URL('./plan-workbench.css',import.meta.url).href;document.head.append(sheet);
  const node=(tag,cls='',text='')=>{const el=document.createElement(tag);if(cls)el.className=cls;el.textContent=text;return el;};
  const call=async(cmd,args={})=>{const r=await send({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  const put=(el,text)=>{if(el.textContent!==text)el.textContent=text;};
  const status=(message,error=false)=>{put($('sd-status'),message);$('sd-status').dataset.error=String(error);};
  const labels={pending:'等待执行',preempting:'正在收队',launching:'启动中',running:'运行中',done:'已完成',failed:'失败',cancelled:'取消',skipped:'已跳过',interrupted:'已中断'};
  const queueTitles={idle:'暂无待执行预约',scheduled:'调度中',paused:'已暂停',waiting:'等待任务结束',cleanup:'正在收队',running:'正在执行预约'};
  const repeats={none:'仅一次',daily:'每天',weekly:'每周'};
  const dateFormat=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const pauseAfter=$('sd-pause-after').closest('label');
  const nav=node('nav','reservation-tabs');nav.setAttribute('aria-label','预约视图');
  const viewButton=label=>{const b=node('button','',label);b.type='button';return b;};
  const queueTab=viewButton('执行队列'),editTab=viewButton('新增预约');
  nav.append(queueTab,editTab);panel.querySelector('.feature-modal-header').after(nav);
  let view='queue',count=0,visited=false,refreshing=null,previous=null;
  function showView(next){
    view=next;
    const editing=next==='editor';
    queue.hidden=editing;editor.hidden=!editing;$('sd-save').hidden=!editing;
    $('sd-queue-state').hidden=editing;pauseAfter.hidden=editing;
    queueTab.setAttribute('aria-pressed',String(!editing));editTab.setAttribute('aria-pressed',String(editing));
    put(editTab,$('sd-id').value?'编辑预约':'新增预约');
  }
  queueTab.onclick=()=>showView('queue');
  editTab.onclick=()=>{showView('editor');$('sd-name').focus();};
  function mode(){
    const time=$('sd-mode').value==='time';
    $('sd-time-fields').hidden=!time;$('sd-after-hint').hidden=time;$('sd-expiry-field').hidden=$('sd-missed').value!=='expire';
    for(const id of ['sd-at','sd-repeat','sd-preempt','sd-missed','sd-expiry'])$(id).disabled=!time;
  }
  function edit(r) {
    $('sd-editor-title').textContent='编辑预约';$('sd-id').value=r.id;$('sd-name').value=r.name;$('sd-scheme').value=r.schemeId;
    $('sd-mode').value=r.mode;$('sd-at').value=r.at?new Date(r.at-new Date(r.at).getTimezoneOffset()*60000).toISOString().slice(0,16):'';
    $('sd-repeat').value=r.repeat;$('sd-preempt').checked=r.preempt;$('sd-missed').value=r.missed;$('sd-expiry').value=r.expiryMs/60000;
    mode();showView('editor');$('sd-name').focus();status('修改时间会保留原名单。更换方案可重新选号。');
  }
  function action(label,fn,cls=''){
    const b=node('button','btn ghost tiny '+cls,label);b.type='button';
    b.onclick=async()=>{b.disabled=true;try{await fn();await refresh();}catch(e){status(e.message,true);}finally{b.disabled=false;}};
    return b;
  }
  function rowFor(r,i,total){
    const row=node('article','reservation-card');row.dataset.status=r.status;
    const head=node('div','reservation-card-head');
    head.append(node('span','reservation-order',String(i+1)),node('strong','',r.name),node('span','reservation-badge',!r.enabled&&r.status==='pending'?'已停用':labels[r.status]||r.status));
    const at=Number.isFinite(r.at)?dateFormat.format(r.at):'时间未设置';
    const when=r.mode==='after'?'当前任务结束后':at+' · '+(repeats[r.repeat]||'仅一次');
    row.append(head,node('p','reservation-when',when));
    const details=node('details','reservation-details');
    details.append(node('summary','','方案与执行规则'));
    const info=node('dl','reservation-meta');
    const add=(label,text)=>info.append(node('dt','',label),node('dd','',text));
    add('方案快照',(r.schemeName||'未命名方案')+(r.schemeRevision?' · v'+r.schemeRevision:' · 旧快照')+' · '+(r.snapshotSummary?.pages||1)+' 个任务页'+(r.snapshotAt?' · '+new Date(r.snapshotAt).toLocaleDateString():''));
    if(r.snapshotSummary?.frozen)add('账号顺序','按预约保存的账号和顺序执行');
    add('切换',r.preempt?'到点先收队，再启动。未完成部分留在记录中。':'等待现有任务结束');
    if(r.mode==='time')add('错过时间',r.missed==='skip'?'超过 1 分钟即跳过':r.missed==='expire'?'允许延迟 '+r.expiryMs/60000+' 分钟':'恢复后执行');
    details.append(info);row.append(details);
    if(r.message)row.append(node('p','reservation-message',r.message));
    if(!['running','launching','preempting'].includes(r.status)){
      const actions=node('div','reservation-actions'),tools=node('details','reservation-tools');
      const editButton=viewButton('编辑预约');editButton.className='btn ghost tiny';editButton.onclick=()=>edit(r);
      tools.append(node('summary','','管理'));const controls=node('div','reservation-controls');
      const up=action('上移',()=>call('scheduleQueueControl',{id:r.id,action:'move',value:-1})),down=action('下移',()=>call('scheduleQueueControl',{id:r.id,action:'move',value:1}));
      up.disabled=i===0;down.disabled=i===total-1;
      controls.append(up,down,action('删除',()=>call('deleteSchedule',{id:r.id}),'danger-text'));
      tools.append(controls);actions.append(editButton,action(r.enabled?'停用':'启用',()=>call('toggleSchedule',{id:r.id,enabled:!r.enabled})),tools);row.append(actions);
    }
    return row;
  }
  const cards=new Map();
  function renderQueue(items){
    const list=$('schedule-list'),alive=new Set(items.map(r=>r.id));
    for(const [id,old] of cards)if(!alive.has(id)){old.el.remove();cards.delete(id);}
    if(!items.length){
      if(!list.querySelector('.feature-empty'))list.replaceChildren(node('div','feature-empty','暂无预约，点「新增预约」选择方案和启动时间。'));
      return;
    }
    list.querySelector('.feature-empty')?.remove();
    items.forEach((r,i)=>{
      const signature=JSON.stringify([i,i===items.length-1,r.name,r.status,r.enabled,r.mode,r.at,r.repeat,r.schemeName,r.schemeRevision,r.schemeId,r.snapshotSummary?.pages,r.snapshotSummary?.frozen,r.snapshotAt,r.preempt,r.missed,r.expiryMs,r.message]);
      let cache=cards.get(r.id);
      if(cache?.signature!==signature){
        const el=rowFor(r,i,items.length);
        if(cache){
          el.querySelector('.reservation-details').open=cache.el.querySelector('.reservation-details').open;
          const tools=el.querySelector('.reservation-tools');if(tools)tools.open=!!cache.el.querySelector('.reservation-tools')?.open;
          cache.el.replaceWith(el);
        }
        cache={signature,el};cards.set(r.id,cache);
      }
      if(list.children[i]!==cache.el)list.insertBefore(cache.el,list.children[i]||null);
    });
  }
  async function refresh(){
    if(refreshing)return refreshing;
    refreshing=(async()=>{
      const s=await call('scheduleQueueStatus');count=s.items.length;
      put($('sd-pause'),s.paused?'启用调度':'暂停调度');$('sd-pause').dataset.paused=String(s.paused);$('sd-pause-after').checked=!!s.pauseAfter;
      $('sd-queue-state').dataset.state=s.queueState;put($('sd-queue-title'),queueTitles[s.queueState]||'调度中');put($('sd-queue-reason'),s.reason||'');
      put($('sd-count'),String(count));put(queueTab,'执行队列 · '+count);renderQueue(s.items);
    })();
    try{return await refreshing;}finally{refreshing=null;}
  }
  async function save(){
    const b=$('sd-save');if(b.disabled)return;b.disabled=true;
    try{
      const item={id:$('sd-id').value||undefined,name:$('sd-name').value,schemeId:$('sd-scheme').value,mode:$('sd-mode').value,at:$('sd-at').value?new Date($('sd-at').value).getTime():NaN,repeat:$('sd-repeat').value,preempt:$('sd-preempt').checked,missed:$('sd-missed').value,expiryMs:Number($('sd-expiry').value)*60000,activate:true,enabled:true};
      const r=await call('saveSchedule',{item});$('sd-id').value='';$('sd-editor-title').textContent='新增预约';showView('queue');queueTab.focus();
      status(r.queuePaused?'已保存。保存期间收到停止请求，调度保持暂停。':'已保存并启用，按当前队列自动调度。');await refresh();
    }catch(e){status(e.message,true);}finally{b.disabled=false;}
  }
  $('sd-mode').onchange=mode;$('sd-missed').onchange=mode;
  $('sd-clear').addEventListener('click',()=>{$('sd-editor-title').textContent='新增预约';put(editTab,'新增预约');mode();});
  $('sd-pause').onclick=async()=>{try{await call('scheduleQueueControl',{action:'pause',value:$('sd-pause').dataset.paused!=='true'});await refresh();}catch(e){status(e.message,true);}};
  $('sd-pause-after').onchange=async()=>{try{await call('scheduleQueueControl',{action:'pauseAfter',value:$('sd-pause-after').checked});await refresh();}catch(e){status(e.message,true);}};
  const backdrop=node('div','feature-backdrop');backdrop.hidden=true;document.body.append(backdrop);
  const close=()=>{panel.hidden=true;};$('sd-close-top').onclick=close;backdrop.onclick=close;
  new MutationObserver(()=>{
    backdrop.hidden=panel.hidden;
    if(!panel.hidden){previous=document.activeElement;showView(!visited&&!count?'editor':view);visited=true;requestAnimationFrame(()=>(view==='editor'?$('sd-name'):queueTab).focus());}
    else previous?.focus?.();
  }).observe(panel,{attributes:true,attributeFilter:['hidden']});
  panel.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();close();}
    if(e.key==='Tab'){
      const focusable=[...panel.querySelectorAll('button,input,select,textarea,summary')].filter(x=>!x.disabled&&x.getClientRects().length),first=focusable[0],last=focusable.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    }
  });
  setInterval(()=>{if(!document.hidden&&!panel.hidden)void refresh().catch(e=>status('读取预约状态失败：'+e.message,true));},2000);
  panel.querySelector('.feature-heading p').textContent='查看执行顺序，或为已保存的方案安排启动时间。';
  showView(view);mode();return {refresh,save};
}
