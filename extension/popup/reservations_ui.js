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
  const dateFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const pauseAfter=$('sd-pause-after').closest('label');
  const nav=node('nav','reservation-tabs');nav.setAttribute('aria-label','预约视图');
  const viewButton=label=>{const b=node('button','',label);b.type='button';return b;};
  const queueTab=viewButton('执行队列'),editTab=viewButton('新增预约');
  nav.append(queueTab,editTab);panel.querySelector('.feature-modal-header').after(nav);
  let view='queue',count=0,visited=false,refreshing=null,previous=null;
  function showView(next){
    view=next;
    const editing=next==='editor';
    queue.hidden=editing;editor.hidden=!editing;$('sd-save').hidden=$('sd-save-only').hidden=!editing;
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
    const details=node('div','reservation-details');
    const info=node('dl','reservation-meta');
    const add=(label,text)=>info.append(node('dt','',label),node('dd','',text));
    add('方案快照',(r.schemeName||'未命名方案')+(r.schemeRevision?' · v'+r.schemeRevision:' · 旧快照')+' · '+(r.snapshotSummary?.pages||1)+' 个任务页'+(r.snapshotAt?' · '+new Date(r.snapshotAt).toLocaleDateString():''));
    if(r.snapshotSummary?.frozen)add('账号顺序','按预约保存的账号和顺序执行');
    add('切换',r.preempt?'到点先收队，再启动。未完成部分留在记录中。':'等待现有任务结束');
    if(r.mode==='time')add('错过时间',r.missed==='skip'?'超过 1 分钟即跳过':r.missed==='expire'?'允许延迟 '+r.expiryMs/60000+' 分钟':'恢复后执行');
    details.append(info);row.append(details);
    if(r.message)row.append(node('p','reservation-message',r.message));
    if(!['running','launching','preempting'].includes(r.status)){
      const actions=node('div','reservation-actions');
      const editButton=viewButton('编辑预约');editButton.className='btn ghost tiny';editButton.onclick=()=>edit(r);
      const controls=node('div','reservation-controls');
      const up=action('上移',()=>call('scheduleQueueControl',{id:r.id,action:'move',value:-1})),down=action('下移',()=>call('scheduleQueueControl',{id:r.id,action:'move',value:1}));
      up.disabled=i===0;down.disabled=i===total-1;
      controls.append(up,down,action('删除',()=>{if(confirm('确认删除预约「'+r.name+'」？'))return call('deleteSchedule',{id:r.id});},'danger-text'));
      actions.append(editButton,action(r.enabled?'停用':'启用',async()=>{
        if(r.enabled)return call('toggleSchedule',{id:r.id,enabled:false});
        await confirmImpact({action:'toggle',id:r.id},'确认启用',async approval=>{
          await call('toggleSchedule',{id:r.id,enabled:true,approval});status('已启用「'+r.name+'」。');
        });
      }),controls);row.append(actions);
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
  const review=$('sd-impact'),accept=$('sd-confirm'),back=$('sd-back');
  let pending=null,loading=false,request=0;
  function reviewMode(active){
    nav.hidden=active;review.hidden=!active;
    panel.querySelector('.reservation-layout').hidden=active;
    $('sd-cancel').hidden=active;accept.hidden=back.hidden=!active;
    if(active){
      $('sd-save').hidden=$('sd-save-only').hidden=$('sd-queue-state').hidden=pauseAfter.hidden=true;
    }else showView(view);
  }
  function cancelImpact(){
    request++;pending=null;reviewMode(false);status('未启用，原队列未变更。');
    (view==='queue'?queueTab:$('sd-save')).focus();
  }
  async function confirmImpact(change,label,execute){
    if(loading||pending)return;
    loading=true;const current=++request,origin=view;
    try{
      status('正在核对执行队列…');
      const info=await call('scheduleImpact',change);
      if(panel.hidden||current!==request||origin!==view)return;
      if(change.item&&JSON.stringify(change.item)!==JSON.stringify(readItem(true)))throw Error('预约配置已修改，请重新核对');
      const blocks=[node('h3','','核对执行影响')];
      if(info.resuming)blocks.push(node('p','','将恢复整个队列，所有已启用的预约都将参与调度。'));
      if(info.paused)blocks.push(node('p','','队列仍将暂停，恢复调度前不会启动新预约。'));
      if(info.clearsPauseAfter)blocks.push(node('p','','将取消「当前预约结束后暂停调度」。'));
      if(info.pauseAfter)blocks.push(node('p','','保留「当前预约结束后暂停调度」。'));
      if(info.running.length||info.training||info.busy||info.relays?.length){
        blocks.push(node('h4','','当前任务'));
        for(const r of info.running)blocks.push(node('p','',r.name+' · '+r.task+'　'+(info.preempt?'抢断时停止并收队':'继续运行')));
        if(info.training)blocks.push(node('p','','精灵培养　'+(info.preempt?'抢断时中止并核对在途操作':'继续运行')));
        const takesOver=!info.paused&&info.tasks.some(t=>!['执行中','过期跳过'].includes(t.state));
        for(const relay of info.relays||[])blocks.push(node('p','','地区接力「'+relay.name+'」　'+
          (takesOver?'预约接管时暂停'+(relay.resume?'，预约后恢复':'，需手动恢复'):'保持现状')));
        if(info.busy)blocks.push(node('p','feature-help',info.busy));
      }
      blocks.push(node('h4','','参与调度的预约 · '+info.tasks.length+' 项'));
      if(!info.tasks.length)blocks.push(node('p','','无待运行预约。'));
      info.tasks.forEach((task,i)=>{
        const row=node('div','reservation-impact-row');
        const time=task.mode==='time'?dateFormat.format(task.at):'当前全部任务结束后';
        row.append(node('strong','',(i+1)+' · '+task.name),node('b','',task.state),
          node('small','',[task.schemeName,time,repeats[task.repeat],task.preempt?'抢断轮换和培养':''].filter(Boolean).join(' · ')));
        blocks.push(row);
      });
      blocks.push(node('p','feature-help','以上顺序和状态按当前时间估算。执行前仍需通过账号和方案检查。'));
      review.replaceChildren(...blocks);pending=()=>execute(info.approval);put(accept,label);
      reviewMode(true);status('核对无误后再确认。');
      panel.querySelector('.feature-modal-body').scrollTop=0;back.focus();
    }finally{loading=false;}
  }
  back.onclick=cancelImpact;
  accept.onclick=async()=>{
    if(!pending||loading)return;
    const execute=pending;pending=null;accept.disabled=back.disabled=loading=true;
    try{await execute();reviewMode(false);await refresh();}
    catch(e){reviewMode(false);status(e.message,true);}
    finally{accept.disabled=back.disabled=loading=false;}
  };
  function readItem(activate){
    return {id:$('sd-id').value||undefined,name:$('sd-name').value,schemeId:$('sd-scheme').value,mode:$('sd-mode').value,
      at:$('sd-at').value?new Date($('sd-at').value).getTime():NaN,repeat:$('sd-repeat').value,preempt:$('sd-preempt').checked,
      missed:$('sd-missed').value,expiryMs:Number($('sd-expiry').value)*60000,activate,enabled:activate};
  }
  async function save(activate=true){
    if(loading||pending||$('sd-save').disabled)return;
    $('sd-save').disabled=$('sd-save-only').disabled=true;
    try{
      const item=readItem(activate);
      if(!item.schemeId)throw Error('请选择已保存的方案');
      if(item.mode==='time'&&!Number.isFinite(item.at))throw Error('请设置启动时间');
      const commit=async approval=>{
        const r=await call('saveSchedule',{item,approval});
        $('sd-id').value='';$('sd-editor-title').textContent='新增预约';showView('queue');
        status(!activate?'已保存为停用状态。队列和暂停安排保持不变。':r.queuePaused?'已保存。调度保持暂停。':'已保存并启用，按当前队列自动调度。');
        await refresh();
      };
      if(activate)await confirmImpact({action:'save',item},'确认保存并启用',commit);
      else {
        loading=true;
        try{await commit();}finally{loading=false;}
      }
    }catch(e){status(e.message,true);}finally{$('sd-save').disabled=$('sd-save-only').disabled=false;}
  }
  $('sd-save-only').onclick=()=>save(false);
  $('sd-mode').onchange=mode;$('sd-missed').onchange=mode;
  $('sd-clear').addEventListener('click',()=>{$('sd-editor-title').textContent='新增预约';put(editTab,'新增预约');mode();});
  $('sd-pause').onclick=async()=>{
    try{
      if($('sd-pause').dataset.paused==='true'){
        await confirmImpact({action:'resume'},'确认恢复调度',async approval=>{
          await call('scheduleQueueControl',{action:'pause',value:false,approval});status('已恢复调度。');
        });
      }else {await call('scheduleQueueControl',{action:'pause',value:true});status('调度已暂停。');await refresh();}
    }catch(e){status(e.message,true);}
  };
  $('sd-pause-after').onchange=async()=>{
    try{
      if(!$('sd-pause-after').checked){
        $('sd-pause-after').checked=true;
        await confirmImpact({action:'continue'},'确认取消暂停安排',async approval=>{
          await call('scheduleQueueControl',{action:'pauseAfter',value:false,approval});status('已取消暂停安排。');
        });
      }else {await call('scheduleQueueControl',{action:'pauseAfter',value:true});status('已安排收队后暂停。');await refresh();}
    }catch(e){status(e.message,true);await refresh();}
  };
  const backdrop=node('div','feature-backdrop');backdrop.hidden=true;document.body.append(backdrop);
  const close=()=>{panel.hidden=true;};$('sd-close-top').onclick=close;backdrop.onclick=close;
  new MutationObserver(()=>{
    backdrop.hidden=panel.hidden;
    if(!panel.hidden){previous=document.activeElement;showView(!visited&&!count?'editor':view);visited=true;requestAnimationFrame(()=>(view==='editor'?$('sd-name'):queueTab).focus());}
    else {request++;pending=null;reviewMode(false);previous?.focus?.();}
  }).observe(panel,{attributes:true,attributeFilter:['hidden']});
  panel.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();if(pending)cancelImpact();else close();}
    if(e.key==='Tab'){
      const focusable=[...panel.querySelectorAll('button,input,select,textarea,summary')].filter(x=>!x.disabled&&x.getClientRects().length),first=focusable[0],last=focusable.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    }
  });
  setInterval(()=>{if(!document.hidden&&!panel.hidden)void refresh().catch(e=>status('读取预约状态失败：'+e.message,true));},2000);
  panel.querySelector('.feature-heading p').textContent='查看执行顺序，或为已保存的方案安排启动时间。';
  showView(view);mode();return {refresh,save};
}
