import {deferSearchRedraw} from '/core/ui/search-input.js';
import {allowedElapsed,inAnyWindow} from '/core/lib/windows.js';
import {installRunTools,queueView,rememberQueueState,diagnosticButton,exportAccountDiagnostic,command} from './run-tools.js';
import { avatar } from './pokemon-identity.js';
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const phaseNames={refill:'独立补位',connect:'上号',await_window:'待开工',onboard:'初始化',candy:'喂糖果',tether:'编队',dispatch:'派发',soak:'执行',teardown:'下号',gap:'换批'};
const stateNames={done:'已满足',battle:'战斗中',catching:'抓奖励',active:'进行中',error:'异常',unknown:'待确认',waiting:'待执行',connecting:'上号中',online:'已上线',initializing:'初始化',forming:'编队中',dispatching:'派发中',following:'跟随中',retry:'待复查',recovering:'恢复中',stopping:'收队中',offline:'已下线'};
const glyphs={online:'◎',done:'✓',battle:'⚔',catching:'◇'};
const terminal=new Set(['done','stopped','error']);
export function createLiveBoard(host,{compact=false}={}){
  host.classList.add('live-board');if(compact)host.classList.add('compact-board');
  const heading=node('div','live-heading'),title=node('h2',null,'本批运行'),phase=node('span','live-phase','准备就绪');heading.append(title,phase);
  const metrics=node('div','live-metrics'),values={},metricLabels={};
  for(const [key,label]of [['online','在线'],['done','已满足'],['battle','战斗中'],['catching','抓奖励']]){
    const card=node('div','live-metric metric-'+key);card.append(node('span','metric-icon',glyphs[key]));const copy=node('div');values[key]=node('strong',null,'—');metricLabels[key]=node('span',null,label);copy.append(metricLabels[key],values[key]);card.append(copy);metrics.append(card);
  }
  const pool=node('div','live-pool'),poolText=node('span'),progress=node('progress');progress.max=100;pool.append(node('span',null,'账号池已处理'),poolText,progress);
  const banner=node('div','live-banner'),bannerText=node('strong'),countdown=node('span');banner.append(bannerText,countdown);
  const layout=node('div','live-layout'),accountPanel=node('section','live-accounts'),head=node('div','live-section-heading'),accountTitle=node('h3',null,'账号状态'),details=node('span','muted');head.append(accountTitle,details);const tiles=node('div','live-tiles');const columns=node('div','live-columns');for(const text of ['序号 / 角色','账号','当前活动与进度','状态','最近读取'])columns.append(node('span',null,text));const inspector=node('div','live-account-inspector');inspector.hidden=true;accountPanel.append(head,columns,tiles,inspector);
  const timeline=node('ol','live-timeline');for(const [key,label]of [['connect','上号'],['tether','编队'],['dispatch','派发'],['soak','执行'],['tail','收尾'],['teardown','下号']]){const li=node('li',null,label);li.dataset.phase=key;timeline.append(li);}layout.append(accountPanel,timeline);
  const check=node('div','live-check'),deferred=node('div','live-deferred');deferred.hidden=true;const battleIssues=node('details','live-battle-issues'),issueTitle=node('summary'),issueBody=node('div');battleIssues.append(issueTitle,issueBody);battleIssues.hidden=true;host.append(heading,metrics,pool,banner,battleIssues,deferred,layout,check);
  const refillActions=node('section','workbench-card refill-runtime');refillActions.hidden=true;banner.after(refillActions);
  const batchQueue=node('section','workbench-card');banner.after(batchQueue);let batchQueueSignature='';
  let current=null,signature='',generation='',refillSignature='';const tileMap=new Map();
  const refillAction=async(f,action,cid,button)=>{
    if(action==='cleanup'&&!window.confirm('重新收队此账号，可能结束当前战斗／抓奖励。确认下线后才会补位，是否继续？'))return;
    if(action==='page'&&!window.confirm('保留未完成记录，并按共生设置继续下一页／下一轮，是否继续？'))return;
    button.disabled=true;
    try{const result=await chrome.runtime.sendMessage({cmd:'controlRefill',groupId:f.group?.id||'default',key:f.refill.key,action,cid});if(!result.ok)throw Error(result.error);}
    catch(error){button.textContent=error.message;button.disabled=false;}
  };

  const renderInspector=()=>{const selected=[...tileMap.values()].find(t=>t.open);inspector.hidden=!selected;if(selected){inspector.replaceChildren(avatar(selected.dataset.cid,'inspector-art'),node('p',null,selected.querySelector('.account-detail').textContent));
    const exportButton=node('button','btn','导出这个号的诊断');exportButton.type='button';exportButton.onclick=async()=>{exportButton.disabled=true;try{await exportAccountDiagnostic(current,selected.dataset.cid);exportButton.textContent='已导出诊断';}catch(e){exportButton.textContent=e.message;}finally{exportButton.disabled=false;}};inspector.append(exportButton);
    if(current&&!terminal.has(current.state)){
      const check=current.batch?.relationshipCheck;const evidence=node('p','muted',check?`关系复核：${new Date(check.at).toLocaleTimeString()} · 待确认 ${check.unknown.length} · 明确异常 ${check.mismatch.length}`:'关系复核：尚无读回记录');inspector.append(evidence);
      for(const [label,action]of [['立即复核','recheck'],['仅修复此号跟随','repairFollower']]){const b=node('button','btn',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await command(current,'controlRun',{id:current.id,action,cid:selected.dataset.cid});b.textContent='已请求';}catch(e){b.textContent=e.message;}finally{b.disabled=false;}};inspector.append(b);}
    }
    if(current?.refill&&!terminal.has(current.state)){const end=node('button','btn danger','结束这个号');end.type='button';end.onclick=async()=>{const f=current,cid=selected.dataset.cid;if(!confirm('结束此号当前任务并下线，本页不再重试。可能中断战斗，继续？'))return;end.disabled=true;try{await command(f,'controlRun',{id:f.id,action:'endAccount',cid});}catch(e){end.textContent=e.message;end.disabled=false;}};inspector.append(end);}
}};
  const timer=()=>{if(!current)return;const bp=current.battleProgress,tail=bp?.tail,until=tail?.deadline??current.soakUntil;
    countdown.textContent=until?`${tail?'收尾上限':'剩余时间'} ${Math.max(0,Math.ceil((until-Date.now())/1000))} 秒`:'';
    if(terminal.has(current.state)||current.phase!=='soak')countdown.textContent='';
    for(const row of current.accountProgress?.rows??[]){const tile=tileMap.get(String(row.cid)),clock=tile?.querySelector('.account-clock');if(!clock)continue;
      const window = row.timerWindow, at = Date.now(), from = row.clockUpdatedAt;
      const remaining = window && Number.isFinite(from) ? row.deadline - from - allowedElapsed(window,from,at) : row.deadline - at;
      const resting = window && (window.windowMode === 'skip' ? !!inAnyWindow(window.windows,at) : !inAnyWindow(window.windows,at));
      const active=!terminal.has(current.state)&&['initializing','running','protect'].includes(row.stage);clock.textContent=active&&row.deadline?`${row.stage==='initializing'?'初始化剩余':row.protectUntil?'保护剩余':resting?'休息中 · 剩余':'运行剩余'} ${Math.max(0,Math.ceil(remaining/1000))} 秒`:row.stage==='stopping'&&!current.stopCleanup?.done?'收队中，等待确认下线':'';
    }
  };setInterval(()=>{if(!document.hidden)timer();},1000);
  function renderInventory(p){
    title.textContent='后台仓库采集';
    const stopping=current.state==='stopped'&&!current.stopCleanup?.done;
    phase.textContent=stopping?'正在收队':terminal.has(current.state)?({done:'已结束',stopped:'已停止',error:'需处理'}[current.state]):'并发采集';
    const metricsByStage={online:['正在读取',p.reading],done:['已保存',p.saved],battle:['待采',p.pending],catching:['失败',p.failed]};
    for(const [key,[label,value]] of Object.entries(metricsByStage)){
      metricLabels[key].textContent=label;values[key].textContent=value;
    }
    const processed=p.saved+p.failed+p.skipped;
    poolText.textContent=processed+' / '+p.total;
    progress.value=p.total?processed/p.total*100:0;
    host.dataset.running=String(!terminal.has(current.state));banner.dataset.tail='false';
    bannerText.title=bannerText.textContent=(stopping||current.state==='error'||current.canResume?current.message:
      (p.requested==null?'用满可用名额':'固定并发 '+p.requested)+' · 当前可用 '+p.limit+' · 上号 '+p.opening+' · 同时读取 '+p.reading+' · 下线 '+p.closing+(p.occupied?' · 临时占用 '+p.occupied:'')+(p.reason?' · '+p.reason:''));
    countdown.textContent='';
    for(const section of [layout,check,batchQueue,battleIssues,deferred,refillActions])section.hidden=true;
  }
  globalThis.chrome?.runtime?.onMessage?.addListener(msg=>{
    if(msg?.evt==='inventoryOnlyProgress' && current?.inventoryProgress && current.id===msg.progress.id && !terminal.has(current.state))
      renderInventory(msg.progress);
  });
  return function updateBoard(f){
    if(deferSearchRedraw(host,()=>updateBoard(f)))return;
    current=f;host.hidden=!f;if(!f)return;
    if(f.inventoryProgress){renderInventory(f.inventoryProgress);return;}
    layout.hidden=check.hidden=false;metricLabels.online.textContent='在线';
    const bp=f.battleProgress,tail=bp?.tail,finished=terminal.has(f.state);title.textContent=`第 ${f.batchNo} 批 · ${f.group?.name||f.taskSummary||'轮换'}`;
    phase.textContent=finished?({done:'已结束',stopped:'已停止',error:'需处理'}[f.state]):tail?'收尾中':phaseNames[f.phase]||f.phase;
    const ar=f.accountProgress?.rows??[],count=states=>ar.filter(r=>states.includes(r.state)).length;
    host.dataset.running=String(!finished);values.online.textContent=`${f.accountProgress?.onlineCount??(finished?0:f.batch.activatedCount)}/${f.batch.size}`;
    metricLabels.done.textContent=bp?'已满足':'已完成';metricLabels.battle.textContent=bp?'战斗中':'执行中';metricLabels.catching.textContent=bp?'抓奖励':'待确认';
    values.done.textContent=bp?`${bp.done}/${bp.total}`:`${count(['done'])}/${f.batch.size}`;values.battle.textContent=bp?.battling??count(['active','following']);values.catching.textContent=bp?.type==='max_battler'?'待识别':bp?.catching??count(['unknown','retry','recovering']);
    const processed=Math.max(0,Math.min(f.poolTotal??0,(f.cursor??0)-(finished||f.phase==='gap'?0:f.batch.size??0)));
    poolText.textContent=`${processed} / ${f.poolTotal} · 第 ${f.loop}/${f.loops} 轮`;progress.value=f.poolTotal?processed/f.poolTotal*100:0;
    banner.dataset.tail=String(!!tail&&!finished);bannerText.textContent=finished?phase.textContent:f.phase==='teardown'?'正在收队 · 等待确认下线':tail?`已到时 · 等待 ${tail.targets?.filter(r=>!r.released).length??'—'} 个账号收尾`:bp?.waitingForBattle?'已达门槛 · 等待战斗与抓奖励':f.message||'任务运行中';
    bannerText.title=f.message||'';timer();
    const uncertain=(bp?.rows??[]).filter(r=>r.state==='unknown'||r.state==='error');
    battleIssues.hidden=!uncertain.length;
    const issueSignature=JSON.stringify(uncertain.map(r=>[r.cid,r.taskId,r.reason]));
    issueTitle.textContent=`状态待核对 ${uncertain.length} 个账号${bp?.qualifies?' · 不单独阻止达标收队':''}`;
    if(battleIssues.dataset.signature!==issueSignature){battleIssues.dataset.signature=issueSignature;issueBody.replaceChildren(...uncertain.map(r=>node('p',null,`${r.display||''} · CID ${r.cid} · 任务 ${r.taskId??'未绑定'}：${r.reason}`)));}

    const issues=(f.stampProgress?.issues??[]).filter(i=>i.status==='pending'), limited=(f.stampProgress?.polling?.backoffUntil??0)>Date.now();deferred.hidden=!issues.length&&!limited;
    const pendingText=(limited?'限速暂停至 '+new Date(f.stampProgress.polling.backoffUntil).toLocaleTimeString()+'\n':'')+issues.map(i=>`${i.rallyId} · ${i.reason}`).join('\n');if(deferred.title!==pendingText){deferred.title=pendingText;deferred.textContent=limited?'跟随进度读取遇到 LPM 限速，自动暂停至 '+new Date(f.stampProgress.polling.backoffUntil).toLocaleTimeString():`${issues.length} 个活动待补做 · 后台分批复查，恢复后在下次活动切换时优先处理`;}
    refillActions.hidden=!f.refill;batchQueue.hidden=!!f.refill;
    if(!f.refill){const qs=JSON.stringify([f.id,f.executionQueue,finished]);if(qs!==batchQueueSignature){batchQueueSignature=qs;rememberQueueState(batchQueue);batchQueue.replaceChildren();queueView(batchQueue,f,refillAction);}}
    if(f.refill){
      const r=f.refill;title.textContent='独立补位 · '+(f.symbiosis?.pageName||f.taskSummary);
      values.online.textContent=`${ar.filter(row=>row.online).length}/${r.slots}`;
      metricLabels.done.textContent='已完成';values.done.textContent=String(r.completed);
      metricLabels.battle.textContent='待执行';values.battle.textContent=String(r.pending);
      metricLabels.catching.textContent='暂停位置';values.catching.textContent=String(r.paused);
      poolText.textContent=`${r.processed} / ${f.poolTotal} · 未完成 ${r.failed} · 第 ${f.loop}/${f.loops} 轮`;progress.value=f.poolTotal?r.processed/f.poolTotal*100:0;
      const sig=JSON.stringify([r.key,r.paused,r.awaitingPage,r.rows.filter(row=>row.stage==='paused'),r.recent,r.queue,finished]);
      if(sig!==refillSignature){refillSignature=sig;rememberQueueState(refillActions);refillActions.replaceChildren(node('h3',null,'补位与处理结果'));
        refillActions.append(node('p','muted','每个账号独立计时；确认旧号已下线才补位。'));
        for(const row of r.rows.filter(row=>row.stage==='paused')){const line=node('div','refill-action-row');line.append(node('span',null,`#${row.cid} · ${row.reason}`));const b=node('button','btn','重试收队并释放位置');b.type='button';b.disabled=finished;b.onclick=()=>refillAction(f,'cleanup',row.cid,b);line.append(b);refillActions.append(line);}
        if(r.awaitingPage&&!finished){const b=node('button','btn','确认未完成结果并继续');b.type='button';b.onclick=()=>refillAction(f,'page',null,b);refillActions.append(b);}
        queueView(refillActions,f,refillAction);
        const recent=node('details');recent.append(node('summary',null,'最近处理结果（完整记录见运行日志）'));
        for(const row of r.recent){const line=node('p',null,`#${row.cid} · ${row.outcome==='done'?'已完成':row.outcome==='protected'?'保留号':'未完成'} · ${row.reason}`);line.append(diagnosticButton(f,row.cid));recent.append(line);}refillActions.append(recent);
      }
    }
    details.textContent=f.refill?`独立运行 ${f.refill.running} · 等待 ${f.refill.pending} · 未完成 ${f.refill.failed}`:bp?`已满足门槛 ${bp.required} · 异常 ${bp.errors} · 待确认 ${bp.unknown}`:`${f.batch.taskCount} 个任务 · ${f.batch.tetheredCount} 个跟随`;
    const byId=new Map((ar.length?ar:bp?.rows??[]).map(r=>[String(r.cid),r]));
    const accounts=f.batch.accounts??[],sig=JSON.stringify([f.state,f.phase,accounts,ar,bp?.rows,tail?.targets]);
    const nextGeneration=`${f.id}:${f.batchNo}:${f.loop}`;if(generation!==nextGeneration){generation=nextGeneration;tileMap.clear();tiles.replaceChildren();}
    if(sig!==signature){signature=sig;const live=new Set(accounts.map(a=>String(a.id)));for(const [id,tile]of tileMap)if(!live.has(id)){tile.remove();tileMap.delete(id);}
      for(const a of accounts){const id=String(a.id),row=byId.get(id);const state=!finished&&['battle','catching'].includes(row?.activity)?row.activity:row?.state||'unknown';
        let tile=tileMap.get(id);if(!tile){tile=node('details','account-tile');tile.dataset.cid=id;const summary=node('summary');summary.append(node('span','account-index'),avatar(id,'account-art'),node('span','account-name'),node('span','account-state'),node('span','account-progress'),node('span','account-clock'),node('time','account-read')); tile.append(summary,node('div','account-detail'));tileMap.set(id,tile);tiles.append(tile);tile.addEventListener('toggle',()=>{if(tile.open){for(const other of tileMap.values())if(other!==tile)other.open=false;}renderInspector();});}
        tile.dataset.state=state;tile.querySelector('.account-index').textContent=`#${a.index??a.id}${String(a.id)===String(f.batch.leaderId)?' · 车头':''}`;
        const name=tile.querySelector('.account-name');name.textContent=a.username||a.label||id;name.title=a.display||a.label||a.username||id;
        const verifyingParticles = row?.particles==='depleted' && state==='done' && !finished && f.refill;
        tile.querySelector('.account-state').textContent=verifyingParticles?'粒子不足 · 复核中'
          :row?.particles==='uncertain' && state==='active'?'粒子不足 · 待确认':stateNames[state]||'待确认';
        const progress=tile.querySelector('.account-progress');progress.replaceChildren(node('strong','account-activity',row?.name||row?.rallyId||'当前任务'),node('span',null,row?.reason||'等待本批任务状态'));
        if(f.refill){const c=row?.countProgress;progress.append(node('span','account-count',c?`本次已结束 ${c.won+c.lost} 场 · 胜 ${c.won} / 负 ${c.lost}${c.target>0?' · 目标 '+c.target+'（'+(f.refillRules?.completion==='wins'?'只算胜':'胜负都算')+'）':' · 直到任务结束／没票／没粒子'}`:'等待本次场次数据'));progress.append(node('span','account-policy',`第 ${row?.attempt??1} 次执行 · 超时${f.refillRules?.retryTimeout?'最多重试 '+f.refillRules.retryTimeout+' 次':'不重试'}`));}
        const read=tile.querySelector('.account-read');read.textContent=row?.checkedAt?new Date(row.checkedAt).toLocaleTimeString([], {hour12:false}):'等待读取';read.title=row?.checkedAt?new Date(row.checkedAt).toLocaleString():'尚未读取当前活动';
        tile.querySelector('.account-detail').textContent=`${a.display||a.username||id}\n${row?.name?row.name+'\n':''}${row?.rallyId?'活动 '+row.rallyId+'\n':''}${row?.reason||'等待状态'}${row?.startedAt?'\n任务启动 '+new Date(row.startedAt).toLocaleTimeString():''}${row?.lastProgressAt?'\n最近有效进展 '+new Date(row.lastProgressAt).toLocaleTimeString():''}${row?.deadline?'\n当前阶段上限 '+new Date(row.deadline).toLocaleTimeString():''}${row?.checkedAt?'\n最近读取 '+new Date(row.checkedAt).toLocaleTimeString():''}`;
      }
    }
    renderInspector();timer();
    timeline.hidden=!!f.refill;
    const phases=['connect','tether','dispatch','soak','tail','teardown'];
    const mapped=tail?'tail':({onboard:'connect',candy:'connect',await_window:'connect',gap:'teardown'}[f.phase]||f.phase);
    const activeIndex=phases.indexOf(mapped);
    for(const [index,li]of [...timeline.children].entries()){
      const skipped=li.dataset.phase==='tail'&&!tail&&activeIndex>4;
      const complete=!skipped&&(f.state==='done'||f.phase==='gap'||activeIndex>=0&&index<activeIndex);
      const active=index===activeIndex&&!finished&&f.phase!=='gap';
      li.dataset.current=String(active);li.dataset.complete=String(complete);li.dataset.skipped=String(skipped);
      li.setAttribute('aria-label',`${li.textContent}：${active?'进行中':skipped?'未进入':complete?'已完成':finished?'未执行':'等待中'}`);
    }
    const last=bp?.lastSuccessAt??f.accountProgress?.checkedAt;
    check.textContent=`${bp?'已检查 '+(bp.checkCount??0)+' 次 · ':''}最近读取 ${last?new Date(last).toLocaleTimeString():'等待状态'} · 点击账号展开详情${bp?.type==='max_battler'?' · Max 抓奖励状态待识别':''}`;
  };
}
export function installLiveDashboard(){
  installRunTools();
  const groupSelect=node('select');groupSelect.id='run-group-select';groupSelect.setAttribute('aria-label','当前工作组');
  const initial=node('option',null,'默认组');initial.value='default';groupSelect.append(initial);$('run-edit').before(groupSelect);
  document.addEventListener('pokefleet:groups',e=>{const {current,groups}=e.detail;const signature=JSON.stringify(groups.map(g=>[g.id,g.name]));if(groupSelect.dataset.signature!==signature){groupSelect.dataset.signature=signature;groupSelect.replaceChildren(...groups.map(g=>{const option=node('option',null,g.name);option.value=g.id;return option;}));}groupSelect.value=current;});
  groupSelect.onchange=()=>pfDesktop.call('groups.select',{id:groupSelect.value});

  const host=node('section');host.id='live-dashboard';$('run-current').prepend(host);const update=createLiveBoard(host);
  // Recovery actions stay above the account grid, including at narrow widths.
  const checkpoint=$('fleet-checkpoint');if(checkpoint)$('run-current').prepend(checkpoint);
  document.addEventListener('pokefleet:fleet',e=>update(e.detail));
  const original=$('fleet-status'),fold=node('details','run-technical');fold.append(node('summary',null,'批次详情与完整诊断'));original.before(fold);fold.append(original);
  const events=node('section','workbench-card live-events');events.innerHTML='<div class="live-section-heading"><h2>运行事件</h2><button type="button" class="btn" id="live-events-export">导出日志</button></div><nav class="event-filters" aria-label="事件筛选"><button type="button" data-events="key" aria-pressed="true">关键事件</button><button type="button" data-events="error" aria-pressed="false">异常</button><button type="button" data-events="all" aria-pressed="false">完整日志</button></nav><div id="live-events-list"></div>';
  $('run-current').after(events);$('live-events-export').onclick=()=>$('btn-export-log').click();let logs=[],mode='key';
  function render(){
    const list=$('live-events-list'),atBottom=list.scrollHeight-list.scrollTop-list.clientHeight<40,oldScroll=list.scrollTop;
    const rows=mode==='error'?logs.filter(l=>['warn','error'].includes(l.level)):logs;
    const merged=[];for(const l of rows){if(mode!=='all'&&/^(战斗状态：|到时收尾：)/.test(l.text??'')){let prior=merged.at(-1);if(prior?.poll){prior.line=l;prior.count++;continue;}merged.push({line:l,count:1,poll:true});}else merged.push({line:l,count:1});}
    list.replaceChildren(...merged.slice(-120).map(({line,count,poll})=>{const d=node('details','event-row');d.dataset.level=line.level||'info';const s=node('summary');const time=node('time',null,new Date(line.ts||Date.now()).toLocaleTimeString());const text=String(line.text||'');
      const brief=poll?`战斗状态检查 · ${count} 次`:text.length>100?text.slice(0,100)+'…':text;s.append(time,node('span','event-dot',line.level==='error'?'!':line.level==='warn'?'!':'·'),node('span','event-title',brief));d.append(s,node('p',null,text));return d;}));
    if(!merged.length)list.append(node('p','event-empty',mode==='error'?'当前没有异常':'运行后显示关键事件'));
    list.scrollTop=atBottom?list.scrollHeight:oldScroll;
  }
  events.querySelectorAll('[data-events]').forEach(b=>b.onclick=()=>{mode=b.dataset.events;events.querySelectorAll('[data-events]').forEach(n=>n.setAttribute('aria-pressed',String(n===b)));render();});
  document.addEventListener('pokefleet:logs',e=>{logs=e.detail;render();});
  const head=$('tab-jobs').querySelector('.section-head');head.classList.add('jobs-heading');
  const goto=node('button','btn','运行总览');goto.onclick=()=>document.querySelector('[data-tab="run"]').click();head.append(goto);
}
export function installWarehouseConsole(){
  const main=document.querySelector('main'),heading=main.querySelector('.desktop-page-heading');const controls=node('div','heading-actions');const button=node('button','btn','控制台分屏');button.id='warehouse-split-toggle';button.setAttribute('aria-pressed','false');controls.append(button);heading.append(controls);
  const side=node('aside','warehouse-console');side.hidden=true;side.id='warehouse-console';const top=node('div','live-section-heading');top.append(node('h2',null,'控制台'));const close=node('button','btn','关闭');top.append(close);const groups=node('select');groups.setAttribute('aria-label','查看工作组');const board=node('div'),error=node('p','warn-text');side.append(top,groups,board,error);main.after(side);const update=createLiveBoard(board,{compact:true});
  let selected='default',loading=false,catalog=null;
  async function refresh(){if(side.hidden||loading)return;loading=true;try{
    if(!catalog){catalog=await chrome.runtime.sendMessage({cmd:'listFleetGroups'});if(!catalog.ok)throw Error(catalog.error);}
    const snapshots=await chrome.runtime.sendMessage({cmd:'getAllFleets'});if(!snapshots.ok)throw Error(snapshots.error);
    const result={ok:true,data:{groups:catalog.data.groups.map(group=>({...group,fleet:snapshots.data.find(row=>row.id===group.id)?.fleet}))}};
    if(result.ok){const entries=result.data.groups??result.data;if(Array.isArray(entries)){const sig=JSON.stringify(entries.map(g=>[g.id,g.name]));if(groups.dataset.sig!==sig){groups.dataset.sig=sig;groups.replaceChildren(...entries.map(g=>{const o=node('option',null,g.name||g.id);o.value=g.id;return o;}));if(!entries.some(g=>g.id===selected))selected=entries[0]?.id??'default';groups.value=selected;}}}
    if(!result.ok)throw Error(result.error);const f=result.data.groups?.find(g=>g.id===selected)?.fleet;update(f);error.textContent=f?'':'该工作组尚未运行';
  }catch(e){error.textContent=e.message;}finally{loading=false;}}
  const toggle=on=>{if(!on){const d=document.querySelector('#account-dialog.split-account-dialog');if(d){d.close();d.classList.remove('split-account-dialog');document.body.append(d);}}side.hidden=!on;document.body.classList.toggle('warehouse-split',on);button.setAttribute('aria-pressed',String(on));void refresh();};button.onclick=()=>toggle(side.hidden);close.onclick=()=>toggle(false);groups.onchange=()=>{selected=groups.value;void refresh();};setInterval(()=>{if(!document.hidden)void refresh();},3000);
}
