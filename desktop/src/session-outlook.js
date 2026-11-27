import {forecast} from '/core/lib/session_outlook.js';

const make=(tag,text,cls)=>{
  const element=document.createElement(tag);
  if(text!=null)element.textContent=text;
  if(cls)element.className=cls;
  return element;
};
const button=(text,fn)=>{
  const b=make('button',text,'btn ghost');b.type='button';b.addEventListener('click',fn);return b;
};
const stamp=ms=>new Date(ms).toLocaleString([], {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const timeInput=ms=>{
  const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
const range=(a,b)=>a===b?String(a):a+'–'+b;

export function installSessionOutlook(call) {
  const dialog=make('dialog',null,'session-outlook');dialog.id='session-outlook';dialog.setAttribute('aria-labelledby','session-outlook-title');
  const sheet=document.createElement('link');sheet.rel='stylesheet';sheet.href=new URL('./session-outlook.css',import.meta.url).href;document.head.append(sheet);
  dialog.innerHTML=`<header><div><h2 id="session-outlook-title">名额去向与预约试算</h2><span data-pool="space"></span></div><button type="button" class="btn" data-pool="close">关闭</button></header>
    <p data-pool="status" role="status"></p><div data-pool="metrics" class="pool-metrics"></div>
    <details data-pool="owners"><summary>名额明细</summary><div class="pool-table"><table><thead><tr><th>账号</th><th>用途</th><th>会话</th></tr></thead><tbody></tbody></table></div></details>
    <section><h3>预约试算</h3><div class="pool-inputs">
      <label>使用情景<select data-pool="reservation"></select></label><label>工作组<select data-pool="group"></select></label>
      <label>预计开始（本机时间）<input data-pool="time" type="datetime-local"></label>
      <label>需要名额<input data-pool="demand" type="number" min="1" step="1"></label></div>
      <div data-pool="result" role="status"></div><div data-pool="groups"></div></section>
    <footer><span>改动试算数字仅用于预览。</span><button type="button" class="btn" data-pool="refresh">刷新名额</button></footer>`;
  document.body.append(dialog);
  const el=key=>dialog.querySelector('[data-pool="'+key+'"]'), choices=el('reservation'),time=el('time'),group=el('group'),wanted=el('demand');
  const entry=button('名额去向与预约试算',()=>open(false));entry.id='run-session-outlook';
  document.querySelector('#tab-run .heading-actions')?.prepend(entry);
  const planEntry=button('查看名额去向',()=>open(false));planEntry.id='plan-session-outlook';document.querySelector('#plan-batch h3')?.after(planEntry);
  const scheduleEntry=button('预约名额试算',()=>open(true));scheduleEntry.id='schedule-session-outlook';
  document.querySelector('#schedule-panel .reservation-queue .feature-section-head')?.append(scheduleEntry);
  let model=null,epoch=0,timer=null,loading=false,wantDraft=false,preferCurrent=false,followNow=true;

  document.addEventListener('pokefleet:groups',event=>{
    const max=event.detail?.capacity?.max;
    if(Number.isSafeInteger(max)&&(!model||Date.now()-model.at>60000)){
      entry.textContent='名额去向 · 上限 '+max;
      entry.title='查看当前占用账号和未来 24 小时预约';
    }
  });

  function renderForecast(){
    if(!model)return;
    const dest=el('result');dest.replaceChildren();
    const when=new Date(time.value).getTime();
    if(!Number.isFinite(when)||when<model.at-60000||when>model.at+86400000+60000){dest.textContent='请选择从现在起 24 小时内的时间。';return;}
    let pred;
    try{pred=forecast(model,{time:when,count:Number(wanted.value),groupId:group.value,skipId:choices.value||null});}
    catch(e){dest.textContent=e.message;return;}
    const text=pred.shortHigh===0?'预计名额够用':pred.shortLow===0?'视收队进度，可能缺 '+pred.shortHigh+' 个':'预计缺 '+range(pred.shortLow,pred.shortHigh)+' 个';
    dest.append(make('strong',text),make('p','按现有任务继续运行估算，可新增 '+range(pred.low,pred.high)+' 个；本次需要 '+wanted.value+' 个。'));
    if(pred.possible.length)dest.append(make('p','在此时刻可能已轮到的预约：'+pred.possible.slice(0,4).join('、')+(pred.possible.length>4?' 等 '+pred.possible.length+' 项':'')+'。队列顺序执行，已将可能占用计入区间。'));
    const r=model.reservations.find(x=>x.id===choices.value);
    if(r){
      const target=model.groups.find(g=>g.id===group.value);
      // A saved appointment is admitted only after the scheduler hands over.
      const ceiling=Math.max(0,Math.min(target.slots,model.max-model.kept));
      dest.append(make('p',(r.preempt?'预约到点先请求旧组收队。':'预约等待当前工作组结束。')+'完全收队后的配置上限 '+ceiling+' 个，实际放行仍取决于当时在线会话。'+(r.snapshotAt?' 方案快照 '+stamp(r.snapshotAt)+'。':'')));
      const handover=model.groups.filter(g=>g.active);
      if(handover.length)dest.append(make('p',(r.preempt?'到时需先收队：':'调度会等待这些工作组完成：')+handover.map(g=>g.name).join('、')+'。具体释放时间见下方分组。'));
      if(r.mode==='time'&&r.at<model.at)dest.append(make('p','此预约原定 '+stamp(r.at)+'，已到期。错过规则：'+({skip:'跳过',expire:'超过有效期跳过',run:'恢复后执行'}[r.missed]||'恢复后执行')+'。'));
    }
    if(model.paused||model.pauseAfter)dest.append(make('p',model.paused?'预约队列已暂停。':'当前作业结束后将暂停调度。'));
    if(model.operation)dest.append(make('p','当前会话作业：'+model.operation+'。实际启动还需满足作业交接规则。'));
  }
  function useScenario(){
    const r=model?.reservations.find(x=>x.id===choices.value);
    group.disabled=!!r;
    if(r){followNow=!r.at||r.at<=model.at;group.value=r.groupId;time.value=timeInput(Math.max(model.at,r.at||model.at));wanted.value=r.demand==null?'':String(r.demand);}
    renderForecast();
  }
  function update(m){
    const previous=choices.value,oldGroup=group.value;model=m;
    entry.textContent='名额去向 · 可新增 '+m.available+' / '+m.max;
    entry.title='快照 '+stamp(m.at)+'，打开可读取最新名额与预约';
    el('metrics').replaceChildren(...[['订阅上限',m.max],['LPM 在线',m.online],['保留账号',m.kept],['可新增会话',m.available]].map(([label,n])=>{
      const item=make('div');item.append(make('span',label),make('strong',n));return item;
    }));
    el('owners').querySelector('summary').textContent='名额明细 · '+m.rows.length+' 个账号（按 CID 去重）';
    const rows=m.rows.slice().sort((a,b)=>Number(b.closing)-Number(a.closing)||Number(b.retained)-Number(a.retained)||a.cid-b.cid);
    const body=el('owners').querySelector('tbody');body.replaceChildren(...rows.map(r=>{
      const row=make('tr'),owners=[...(r.retained?['保留账号']:[]),...r.owners];
      row.append(make('td',(r.name?r.name+' · ':'')+'CID '+r.cid),make('td',owners.join(' / ')||'LPM 在线，归属未知'),
        make('td',r.online?(r.closing?'正在下线，仍占位':r.status):r.retained?'离线保留':'准备上线，已预留'));return row;
    }));if(!rows.length){const tr=make('tr'),td=make('td','当前没有会话或保留位。');td.colSpan=3;tr.append(td);body.append(tr);}
    const grp=el('groups');grp.replaceChildren();
    for(const g of m.groups){
      const own=m.rows.filter(r=>r.groupIds.includes(g.id)&&!r.retained).length;
      const info=make('p');info.append(make('strong',g.name+'  '),document.createTextNode((m.fixed?'固定名额 ':'可用上限 ')+g.slots+' · 已占 '+own+(g.reserve?' · 手动留空 '+g.reserve:'')+' · '+(g.active?g.closing?'收队中':'运行中':'空闲')));
      if(g.active)info.append(make('small',g.estimate?'预计结束 '+stamp(g.estimate.earliestAt)+' 至 '+stamp(g.estimate.latestAt):g.reason||'结束时间未知'));grp.append(info);
    }
    if(m.fixed)grp.append(make('small','固定分组名额分别保留，其他组的空闲配额不会自动借用。'));
    group.replaceChildren(...m.groups.map(g=>new Option(g.name,g.id)));
    const current=new URL(location.href).searchParams.get('group')||'default';
    group.value=m.groups.some(g=>g.id===oldGroup)?oldGroup:m.groups.some(g=>g.id===current)?current:'default';
    choices.replaceChildren(new Option('自定义试算',''),...m.reservations.map(r=>new Option(r.name+' · '+(r.mode==='time'?stamp(r.at):'前项结束后'),r.id)));
    choices.value=m.reservations.some(r=>r.id===previous)?previous:'';
    if(preferCurrent){preferCurrent=false;group.value=m.groups.some(g=>g.id===current)?current:'default';choices.value='';}
    if(!wanted.value)wanted.value='1';if(followNow||!time.value)time.value=timeInput(m.at);
    if(wantDraft){
      wantDraft=false;
      const matches=m.reservations.filter(r=>r.name===document.querySelector('#sd-name')?.value);
      if(matches.length===1){choices.value=matches[0].id;useScenario();}
      else {const draftTime=document.querySelector('#sd-at')?.value;if(draftTime){followNow=false;time.value=draftTime;}}
    }
    group.disabled=!!choices.value;
    renderForecast();
  }
  async function refresh(){
    if(loading||!dialog.open)return;
    const run=epoch;loading=true;el('refresh').disabled=true;
    const oldStatus=model?'正在刷新 · 上次读取 '+stamp(model.at):'正在读取此 LPM 的会话与保留位…';
    el('status').textContent=oldStatus;
    try{
      const m=await call('sessionOutlook');if(epoch!==run)return;update(m);el('status').textContent='LPM 实时快照 · '+stamp(m.at)+' · 在线保留号只计算一次。';
    }catch(e){if(epoch===run)el('status').textContent=(model?'刷新失败，显示 '+stamp(model.at)+' 的旧快照。':'当前名额未知。')+e.message+' · 可点「刷新名额」重试。';}
    finally{if(epoch===run){loading=false;el('refresh').disabled=false;}}
  }
  function open(fromSchedule){
    if(dialog.open)return;
    epoch++;loading=false;el('refresh').disabled=false;wantDraft=fromSchedule;preferCurrent=!fromSchedule;followNow=true;
    const space=document.querySelector('#desktop-space-select')?.selectedOptions?.[0]?.textContent;
    el('space').textContent=space||'当前 LPM 空间';
    dialog.showModal();void refresh();timer=setInterval(()=>{if(!document.hidden)void refresh();},30000);
  }
  el('close').onclick=()=>dialog.close();el('refresh').onclick=()=>void refresh();
  dialog.addEventListener('close',()=>{epoch++;clearInterval(timer);loading=false;});
  time.addEventListener('input',()=>{followNow=false;});choices.onchange=useScenario;for(const input of [time,group,wanted])input.addEventListener('input',renderForecast);
}
