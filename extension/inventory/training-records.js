import {addRetryView} from './training-retry-view.js';
import {deferSearchRedraw} from '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {preserveView} from './preserve-view.js';
import {createGoalReportView} from './training-goal-report.js';
import {moveLabel,speciesLabel} from '../lib/training_plan.js';
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const button=(label,fn)=>{const b=node('button','ghost',label);b.type='button';b.onclick=fn;return b;};
const finished=new Set(['done','partial','failed','skipped','unknown']);
const stateNames={stopped:'批次已停止',queued:'已排队',running:'培养中',waiting:'等待空闲',paused:'已暂停',review:'结果待核对',done:'已结束',closed:'已结束'};
const rowNames={done:'成功',partial:'部分完成',failed:'失败',skipped:'跳过',unknown:'结果未知',running:'培养中',queued:'待执行'};
const time=value=>value?new Date(value).toLocaleString():'—';
const resources=c=>`星尘 ${Number(c?.dust||0).toLocaleString()} · 糖果 ${c?.candy||0} · XL ${c?.xl||0}${Object.entries(c?.items||{}).map(([id,n])=>` · ${{1301:'普通彩糖',1302:'彩糖 XL'}[id]||'道具 #'+id} ×${n}`).join('')}`;
function accountReason(cid,reason){
  const text=String(reason||'').trim(),prefix='CID '+cid;
  if(cid==null)return text;
  if(text===prefix||text.startsWith(prefix+' ')||text.startsWith(prefix+'：')||text.startsWith(prefix+' ·'))return text;
  return text?prefix+' · '+text:prefix;
}
export function createTrainingRecords({host,getAccounts=()=>[],getCatalog,onAction,onClear,onSettings,onRetry}){
  let job=null,identity=null,filter='all',query='',limit=50,hiddenKeys=new Set(),afterLog=null,expanded=new Set(),logOpen=false,accountsOpen=false,searchTimer=null,diagnosticLimit=50,smartExpanded=new Set();
  const reportHost=node('section','training-goal-reports'),reportView=createGoalReportView({host:reportHost,getCatalog,onRetry});
  const isLater=e=>!afterLog||(afterLog.sequence==null&&e.sequence!=null)||(afterLog.sequence!=null&&e.sequence!=null?e.sequence>afterLog.sequence:e.at>afterLog.at);
  let lastRender=null,retryOpen=false,maintenanceOpen=true,clearingId=null,cleaningId=null,stoppingId=null,ackScope='',ackChecked=false;
  const openPanels=new Set(),panelPages=new Map();
  // Large batches can return hundreds of session failures at once. Only render the opened page.
  function diagnosticPanel(key,title,rows,describe){
    const panel=node('details','training-diagnostics');
    panel.dataset.trainingDetail=key;
    panel.append(node('summary','',title));
    const body=node('div','training-diagnostic-body');
    panel.append(body);panel.open=openPanels.has(key);
    function fill(){
      const size=12,pages=Math.max(1,Math.ceil(rows.length/size));
      const page=Math.min(panelPages.get(key)||0,pages-1);
      panelPages.set(key,page);body.replaceChildren();
      for(const row of rows.slice(page*size,(page+1)*size))body.append(node('p','training-diagnostic-row',describe(row)));
      if(pages<2)return;
      const pager=node('div','training-diagnostic-pager');
      const move=n=>{panelPages.set(key,page+n);fill();};
      const prev=button('上一页',()=>move(-1)),next=button('下一页',()=>move(1));
      prev.disabled=page===0;next.disabled=page===pages-1;
      pager.append(prev,node('span','muted',`第 ${page+1} / ${pages} 页`),next);body.prepend(pager);
    }
    if(panel.open)fill();
    panel.ontoggle=()=>{
      if(!panel.isConnected)return;
      if(panel.open){openPanels.add(key);fill();}else{openPanels.delete(key);body.replaceChildren();}
    };
    return panel;
  }
  function render(next){
    const signature=next?.updatedAt?JSON.stringify([next.id,next.updatedAt,next.state,next.logSequence,next.cleanup?.updatedAt,
      next.sessionCleanup?.updatedAt,next.activeAccounts,next.accountIndex,next.session?.owned??next.session,
      next.recoveries?.length,next.pendingRequests?.length,next.performance]):JSON.stringify(next);
    if(signature===lastRender)return;lastRender=signature;
    const nextId=next?.id??null;
    if(nextId!==identity){identity=nextId;filter='all';query='';limit=50;hiddenKeys.clear();afterLog=null;expanded.clear();smartExpanded.clear();diagnosticLimit=50;logOpen=false;accountsOpen=false;maintenanceOpen=true;retryOpen=false;openPanels.clear();panelPages.clear();ackScope='';ackChecked=false;}
    job=next;draw();
  }
  function draw(){if(deferSearchRedraw(host,draw))return;return preserveView(host,drawContent);}
  function drawContent(){
    const focused=host.contains(document.activeElement)&&document.activeElement?.name==='trainingRecordSearch';
    const cursor=focused?document.activeElement.selectionStart:null;
    const oldLog=host.querySelector('.training-event-list'),logScroll=oldLog?.scrollTop??0;
    host.replaceChildren();
    const top=node('div','training-record-top');top.append(node('h3','',job?.smart?'本次糖果与培养记录':'本次培养记录'),button('返回培养设置',onSettings));host.append(top);
    if(!job){host.append(node('div','training-empty','暂无培养记录。开始新的培养后，这里会显示当前账号、每只精灵的结果和操作明细。'));return;}
    const cat=getCatalog(),rows=job.rows||[],active=['queued','running','waiting'].includes(job.state),counts={done:0,partial:0,failed:0,skipped:0,unknown:0};
    for(const r of rows)if(finished.has(r.state))counts[r.state]++;
    const total=Object.values(counts).reduce((a,b)=>a+b,0),running=rows.find(r=>job.pending&&r.key===job.pending.key)||rows.find(r=>r.state==='running')||rows[job.index];
    const overview=node('section','training-record-overview');
    const heading=node('div','training-record-top');heading.append(node('strong','',stateNames[job.state]||job.state),node('span','muted',`开始 ${time(job.createdAt)}${job.finishedAt&&['done','closed'].includes(job.state)?' · 结束 '+time(job.finishedAt):''}`));overview.append(heading);
    const terminal=['stopped','done','closed'].includes(job.state)||!!job.stoppedAt;
    const pendingOperations=job.pendingRequests?.length??(job.pending?1:0);
    const sessionRows=job.session?.owned||(job.session?[job.session]:[]);
    const recovery=job.recoveries??(job.recovery?[job.recovery]:[]);
    const ids=active?[...new Set((job.activeAccounts??[job.session?.cid??job.selection?.accountIds?.[job.accountIndex]]).filter(v=>v!=null).map(String))]:[];
    if(job.selection){
      const accountTotal=job.selection.accountIds.length,done=Math.min(accountTotal,Math.max(0,job.accountIndex||0)),remaining=accountTotal-done;
      const stage=node('div','training-progress-summary');
      const rest=terminal&&remaining?'结束时未处理':'未完成';
      stage.append(node('strong','',`已处理 ${done} / ${accountTotal} 个账号`),node('span','',`${rest} ${remaining} 个`));
      const progress=node('progress','training-account-progress');progress.max=accountTotal||1;progress.value=done;
      progress.setAttribute('aria-label','账号处理进度');progress.setAttribute('aria-valuetext',`${done} / ${accountTotal} 个账号已处理，剩余 ${remaining} 个`);
      overview.append(stage,progress);
      const grid=node('div','training-result-stats sheet-account-stats');
      const activating=sessionRows.filter(s=>s.phase==='activating').length;
      for(const [name,value] of [['调度中 / 并发上限',ids.length+' / '+(job.concurrentAccounts??1)],['账号重试队列',recovery.length],['待确认的上线会话',activating],['操作结果待确认',pendingOperations]]){
        const cell=node('div','training-stat');cell.append(node('small','muted',name),node('strong','',value));grid.append(cell);
      }
      overview.append(grid);
      const batch=job.smart?.smart?.batch,skips=(job.accountResults||[]).filter(a=>a.outcome==='skipped').length;
      const plan=batch?.entries?`按清单顺序 · ${batch.entries.length} 项目标`:job.smart?`智能分配 · 每属性 ${job.smart.smart.quantity} 只`:job.selection.policy==='all'?'每号全部匹配精灵':`每号 ${job.selection.perAccount??1} 只`;
      const nonShiny=job.smart?.smart?.nonShiny??job.selection.nonShinyOnly;
      const maxType=({either:'极巨化 / 超极巨化',dynamax:'仅极巨化',gigantamax:'仅超极巨化'}[job.smart?.smart?.maxType])||(job.selection.maxOnly?'仅极巨化 / 超极巨化':'');
      overview.append(node('p','muted training-plan-summary',[plan,nonShiny?'仅非闪光':'',maxType,skips?`跳过账号 ${skips} 个`:''].filter(Boolean).join(' · ')));
    }
    if(job.performance&&active){
      const m=job.performance;
      const section=node('section','training-speed');
      section.setAttribute('aria-label','培养速度');
      const bar=node('div','training-speed-heading');
      bar.append(node('strong','','培养速度'),node('span','muted',`近 10 分钟已处理 ${m.completed10m} 个账号`));
      const strip=node('div','training-speed-stages');
      const labels={opening:'上号',reading:'读取',writing:'执行操作',closing:'下线',backoff:'工作位退避',preparing:'准备中'};
      for(const [key,name] of Object.entries(labels)){
        const count=m.stages[key]||0;if(!count)continue;
        const chip=node('span',count?'has-work':'');chip.append(node('b','',count),document.createTextNode(name));strip.append(chip);
      }
      if(!strip.childElementCount)strip.append(node('span','muted','当前没有工作位在执行操作'));
      section.append(bar,strip,node('small','muted',`自 ${new Date(m.startedAt).toLocaleTimeString()} 起 · 读精灵盒 ${m.boxReads} 次（其中同号补读 ${m.extraBoxes} 次） · 操作或库存接口限流 ${m.rateLimits} 次`));
      overview.append(section);
    }
    if(ids.length)overview.append(diagnosticPanel('active',`调度中的账号 · ${ids.length} 个`,ids,cid=>'CID '+cid));
    const unresolvedSessions=new Set((job.accountIssues||[]).filter(i=>i.outcome==='session'&&!i.resolvedAt).map(i=>i.cid));
    const pauseReason=unresolvedSessions.size?`有 ${unresolvedSessions.size} 个账号的会话尚未完成收队。可直接结束并清空本批。`:'本批已暂停。可继续剩余计划，或结束并清空本批。';
    const step=job.stoppedAt||job.pausePending?job.message:job.pending?`CID ${job.pending.before?.credentialId||running?.credentialId||'?'} · ${running?.name||'培养操作'} · 请求结果待确认`:active&&running?`正在处理 CID ${running.credentialId} · ${running.name||running.key} · ${running.phase||'读取与计划'}`:job.state==='paused'?pauseReason:job.message;
    if(step&&stoppingId!==job.id&&!/^并发上限 \d+ ·/.test(step))overview.append(node('p','training-live-step',step));
    if(recovery.length)overview.append(diagnosticPanel('recovery',`账号重试队列 · ${recovery.length} 条`,recovery,r=>{
      const cid=r.credentialId??r.cid,attempt=r.attempt==null?'':`第 ${r.attempt} 次`;
      return [accountReason(cid,r.reason),attempt,r.nextAt?'计划重试 '+time(r.nextAt):''].filter(Boolean).join(' · ');
    }));
    overview.append(node('h4','training-result-heading',`培养明细 · 已处理 ${total} 项`));
    const stats=node('div','training-result-stats');
    for(const [key,label]of [['done','成功'],['partial','部分完成'],['skipped','跳过'],['failed','失败'],['unknown','已结束 · 结果未知']]){if(key==='unknown'&&!counts.unknown)continue;const s=node('div','training-stat');s.dataset.state=key;s.append(node('strong','',counts[key]),node('span','',label));stats.append(s);}overview.append(stats);
    const sum={dust:0,candy:0,xl:0,items:{}};for(const r of rows){const c=r.confirmedSpent;if(!c)continue;for(const k of ['dust','candy','xl'])sum[k]+=Number(c[k]||0);for(const [id,n]of Object.entries(c.items||{}))sum.items[id]=(sum.items[id]||0)+Number(n);}
    overview.append(node('p','muted','已核对消耗：'+resources(sum)));
    if(job.pending)overview.append(node('p','muted',job.stoppedAt?'未确认操作已保留审计，旧操作不会重发；记录不再拦截账号上号或新任务。':'有尚未确认的请求，不会重发；可随时停止整个批次。'));
    const cleanup=job.stoppedAt?job.cleanup:job.sessionCleanup;
    if(cleanup){
      const rs=cleanup.rows||[],failed=rs.filter(r=>r.state==='failed'),offline=rs.filter(r=>r.state==='offline').length;
      const pending=rs.filter(r=>r.state==='pending').length,released=rs.filter(r=>r.state==='released').length;
      const cleanupSummary=['会话清理',pending?`正在下线 ${pending} 个`:'',offline?`已离线 ${offline} 个`:'',released?`已释放 ${released} 个`:'',failed.length?`异常 ${failed.length} 个`:'',job.stoppedAt&&cleanup.finishedAt?'收队已结束':''].filter(Boolean).join(' · ');
      const detailRows=cleanup.error?[{error:cleanup.error},...failed]:failed;
      if(detailRows.length)overview.append(diagnosticPanel('cleanup',cleanupSummary,detailRows,r=>accountReason(r.cid,r.error||'下线结果未知')));
      else overview.append(node('p','training-cleanup-summary',cleanupSummary));
    }
    if(rows.some(r=>r.spent&&!r.confirmedSpent&&r.confirmedActions))overview.append(node('p','muted','旧版记录未保存逐步已核对消耗，明细保留原提交预算。'));
    host.append(overview);
    const actions=node('div','training-actions training-primary-actions');
    addRetryView({job,host,actions,onAction,open:retryOpen,onToggle:value=>{retryOpen=value;}});
    const jobId=job.id;
    if(active||job.state==='review'){
      const waiting=stoppingId===jobId||job.pausePending;
      const stop=button(waiting?'正在收队…':'停止培养并收队',async()=>{
        if(stoppingId===jobId||job?.id!==jobId)return;
        stoppingId=jobId;draw();
        try{await onAction('trainingStop',{jobId});}finally{
          if(stoppingId===jobId){stoppingId=null;if(job?.id===jobId)draw();}
        }
      });
      stop.className='training-stop-action';stop.disabled=!!waiting;actions.prepend(stop);
      if(stoppingId===jobId){heading.firstChild.textContent='已停止新操作，正在自动收队';stop.textContent='已停止派发，正在收队…';}
    }
    if(job.id&&!job.pausePending&&['paused','waiting'].includes(job.state)&&!job.pending)actions.append(button('继续剩余计划',()=>onAction('trainingResume')));
    const more=node('details','training-record-more'),toolsPanel=node('div','training-record-more-tools');
    more.open=maintenanceOpen;more.ontoggle=()=>{if(more.isConnected)maintenanceOpen=more.open;};
    more.append(node('summary','','记录与会话工具'),toolsPanel);
    if(job.pending&&!job.stoppedAt)actions.append(button('重新读取并核对结果',()=>onAction('trainingReconcile')));
    if(job.pending?.checkedAt&&!job.stoppedAt){const ack=node('label','training-toggle'),input=node('input');input.type='checkbox';const close=button('结束此计划',()=>onAction('trainingCloseReviewed',{acknowledge:true}));close.disabled=true;input.onchange=()=>close.disabled=!input.checked;ack.append(input,node('span','','我已在 LPM 核对本次结果'));actions.append(ack,close);}
    const orderedSessionIds=sessionRows.map(s=>(s.cid??'')+'/'+(s.phase??'')).sort().join('|');
    if(ackScope!==orderedSessionIds){ackChecked=false;ackScope=orderedSessionIds;}
    function cleanupButton(label,acknowledge=false){
      const control=button(cleaningId===jobId?'正在清理…':label,async()=>{
        if(job?.id!==jobId||cleaningId===jobId||clearingId===jobId||acknowledge&&(!ackChecked||ackScope!==orderedSessionIds))return;
        cleaningId=jobId;draw();
        try{await onAction('trainingCleanup',acknowledge?{jobId,acknowledge:true}:{jobId});}finally{
          if(cleaningId===jobId){cleaningId=null;if(job?.id===jobId)draw();}
        }
      });
      control.disabled=cleaningId===jobId||clearingId===jobId||acknowledge&&!ackChecked;return control;
    }
    if(job.stoppedAt&&(job.cleanup?.error||job.cleanup?.rows?.some(r=>r.state==='failed')))actions.append(cleanupButton('重试异常账号下线'));
    if(job.session&&!job.stoppedAt){
      toolsPanel.append(cleanupButton('清理培养会话'));
      if(job.session.phase==='activating'){
        const ack=node('label','training-toggle'),input=node('input');input.type='checkbox';
        const resolve=cleanupButton('解除会话待核对',true);
        input.checked=ackChecked;input.disabled=cleaningId===jobId||clearingId===jobId;
        input.onchange=()=>{ackChecked=input.checked;resolve.disabled=!ackChecked||cleaningId===jobId||clearingId===jobId;};
        const count=sessionRows.filter(s=>s.phase==='activating').length;
        ack.append(input,node('span','',count>1?`已在 LPM 确认这 ${count} 个上线待确认账号均已离线`:'已在 LPM 确认待核对账号离线'));
        toolsPanel.append(ack,resolve);
      }
    }
    const paused=job.state==='paused',clearable=paused||terminal;
    const clearLabel=job.stoppedAt?'释放本次培养并返回设置':paused?'结束并清空本批':'清空本次记录';
    const clear=button(clearLabel,async()=>{
      if(job?.id!==jobId||clearingId===jobId)return;
      clearingId=jobId;draw();
      try{await onClear({jobId,endPaused:paused});}finally{
        if(clearingId===jobId){clearingId=null;if(job?.id===jobId)draw();}
      }
    });
    clear.dataset.trainingAction='end-clear';clear.disabled=!jobId||!clearable||clearingId===jobId;
    if(clearingId===jobId)clear.textContent='正在释放…';
    if(clearable)actions.prepend(clear);else toolsPanel.append(clear);
    if(active||job.state==='paused'||job.state==='review')toolsPanel.append(button('只看后续记录',()=>{for(const r of rows)if(finished.has(r.state))hiddenKeys.add(r.key);const last=job.log?.at(-1);afterLog=last?{at:last.at,sequence:last.sequence}:null;draw();}));
    if(hiddenKeys.size||afterLog)toolsPanel.append(button('显示本批全部',()=>{hiddenKeys.clear();afterLog=null;draw();}));
    if(toolsPanel.childElementCount)actions.append(more);
    host.insertBefore(actions,overview);host.append(node('p','muted training-record-note',hiddenKeys.size||afterLog?`已隐藏 ${hiddenKeys.size} 条旧结果，只显示后续记录；本批统计仍完整保留。`:'清空后返回培养设置。尚未确认的消耗会保留防重记录。'));

    if(job.goalReports?.length){host.append(reportHost);reportView.render(job.goalReports,{canRetry:!active&&!job.pending&&!job.session&&['done','closed'].includes(job.state)});}
    const journal=node('details','training-journal'),log=job.log||[];
    journal.open=logOpen;
    const count=afterLog?log.reduce((n,e)=>n+Number(isLater(e)),0):log.length;
    journal.append(node('summary','',`操作记录 · 最近 ${count} 条（最新在前）`));
    const events=node('div','training-event-list');events.dataset.scrollKey='training-log';events.setAttribute('aria-label','本次培养操作记录');journal.append(events);
    const drawEvents=()=>{
      if(events.childElementCount)return;
      const fragment=document.createDocumentFragment();
      for(let i=log.length-1;i>=0;i--){
        const entry=log[i];if(!isLater(entry))continue;
        const line=node('div','training-event');line.dataset.kind=entry.kind||'info';line.dataset.viewKey='event-'+(entry.sequence??entry.at+'-'+entry.text);
        line.append(node('time','',new Date(entry.at).toLocaleTimeString()),node('span','',entry.text));fragment.append(line);
      }
      if(!count)fragment.append(node('p','muted','等待新的操作记录…'));events.append(fragment);
    };
    if(logOpen)drawEvents();
    journal.ontoggle=()=>{if(!journal.isConnected)return;logOpen=journal.open;if(logOpen)drawEvents();else events.replaceChildren();};
    host.append(journal);events.scrollTop=logScroll;

    const tools=node('div','training-record-tools'),filters=node('div','training-record-filters');
    for(const [value,label]of [['all','全部'],['done','成功'],['partial','部分完成'],['skipped','跳过'],['failed','失败'],['unknown','结果未知']]){if(value==='unknown'&&!counts.unknown&&filter!=='unknown')continue;const b=button(label,()=>{filter=value;limit=50;draw();});b.dataset.recordFilter=value;b.setAttribute('aria-pressed',String(filter===value));filters.append(b);}
    const search=node('input');search.type='search';search.name='trainingRecordSearch';search.placeholder='搜索 LPM 名称 / 登录账号 / CID / 精灵';search.setAttribute('aria-label','搜索培养记录');search.value=query;search.oninput=()=>{query=search.value;limit=50;clearTimeout(searchTimer);searchTimer=setTimeout(draw,180);};tools.append(filters,search);host.append(tools);
    const q=accountSearchKey(query);
    const names=new Map(q?getAccounts().map(a=>[String(a.credentialId),[a.label,a.gameAccount,a.playerName].filter(Boolean).join(' ')]):[]);
    const matching=rows.filter(r=>!hiddenKeys.has(r.key)&&(filter==='all'||r.state===filter)&&(!q||accountSearchKey([r.credentialId,names.get(String(r.credentialId)),r.name,r.original?.name,r.current?.name,r.instanceId,r.original?.instanceId,r.message].join(' ')).includes(q))).slice().reverse();
    if(job.smartAccounts){
      const report=node('section','training-smart-diagnostics');report.append(node('h3','','每账号糖果分配明细'));
      const accounts=Object.entries(job.smartAccounts).filter(([cid,a])=>a.diagnostics&&(!q||accountSearchKey([cid,names.get(String(cid)),...a.diagnostics.allocations.map(d=>d.name)].join(' ')).includes(q))).reverse();
      for(const[cid,a]of accounts.slice(0,diagnosticLimit)){
        const d=a.diagnostics,card=node('details','training-account-results'),summary=node('summary','',`CID ${cid} · 普通计划 ${a.actions.filter(x=>x.itemId===1301).reduce((n,x)=>n+x.count,0)} / XL 计划 ${a.actions.filter(x=>x.itemId===1302).reduce((n,x)=>n+x.count,0)} · 预计背包剩余 普通 ${d.stockAfterPlan?.regular??d.remaining.regular} / XL ${d.stockAfterPlan?.xl??d.remaining.xl}`),body=node('div');card.dataset.smartAccount=cid;card.dataset.viewKey='smart-'+cid;card.append(summary,body);
        const fill=()=>{body.replaceChildren();const confirmed=rows.filter(r=>String(r.credentialId)===String(cid)).reduce((a,r)=>({regular:a.regular+Number(r.confirmedSpent?.items?.[1301]||0),xl:a.xl+Number(r.confirmedSpent?.items?.[1302]||0)}),{regular:0,xl:0});body.append(node('p','',`已确认实际给糖：普通 ${confirmed.regular} / XL ${confirmed.xl}`));body.append(node('p','muted',`这是读取时的分配计划；实际扣除以成功记录为准。背包彩糖：普通 ${d.stock?.regular??'?'} / XL ${d.stock?.xl??'?'}`));
          body.append(node('p','',`候选过滤：${Object.entries(d.filtered||{}).map(([k,v])=>k+' '+v+' 只').join('；')||'无'}`));
          for(const t of d.attributes||[])body.append(node('p','muted',`${({normal:'一般',fire:'火',water:'水',electric:'电',grass:'草',ice:'冰',fighting:'格斗',poison:'毒',ground:'地面',flying:'飞行',psychic:'超能力',bug:'虫',rock:'岩石',ghost:'幽灵',dragon:'龙',dark:'恶',steel:'钢',fairy:'妖精'})[t.type]}系：${t.reason}`));
          for(const x of d.allocations)body.append(node('p','',x.level==null?`${x.type==='xl'?'XL':'普通'} · ${x.name} · 计划分配 ${x.count} 颗 · ${x.reason}`:`${x.type==='xl'?'XL':'普通'} · ${x.name} · Lv.${x.level} → ${x.targetLevel} · 同族已有 ${x.owned??'未知'}，扣除前序需求后可用 ${x.available??'未知'}；需要 ${x.need}，缺口 ${x.gap??'未知'}，计划分配 ${x.count} · ${x.reason}`));
          for(const x of d.fallback||[])body.append(node('p','muted',`${x.type==='xl'?'XL':'普通'}兜底 · ${x.name} #${x.speciesId}：${x.reason}`));
        };
        card.open=smartExpanded.has(cid);if(card.open)fill();card.ontoggle=()=>{if(!card.isConnected)return;if(card.open){smartExpanded.add(cid);fill();}else{smartExpanded.delete(cid);body.replaceChildren();}};report.append(card);
      }
      if(accounts.length>diagnosticLimit)report.append(button(`再显示 50 个账号明细（共 ${accounts.length} 个）`,()=>{diagnosticLimit+=50;draw();}));host.append(report);
    }
    const list=node('div','training-record-list');
    const visibleRows=matching.slice(0,limit);for(const r of matching.slice(limit))if(expanded.has(r.key))visibleRows.push(r);
    for(const r of visibleRows){
      const card=node('details','training-record-row');if(r.credentialId!=null)card.dataset.pfCid=r.credentialId;card.dataset.state=r.state;card.dataset.recordKey=r.key;card.dataset.viewKey='record-'+r.key;card.open=expanded.has(r.key);card.ontoggle=()=>{if(card.isConnected){if(card.open){expanded.add(r.key);fillDetail();}else{expanded.delete(r.key);detail.replaceChildren();}}};
      const summary=node('summary'),line=node('div','training-record-row-title');line.append(node('strong','',`CID ${r.credentialId} · ${r.name||r.original?.name||r.key}`),node('span','training-result-badge',rowNames[r.state]||r.state));summary.append(line,node('span','training-record-reason',r.message||r.error||r.phase||'等待执行'),node('small','muted',`ID …${String(r.original?.instanceId||r.instanceId||'').slice(-8)} · ${time(r.finishedAt||r.startedAt)}`));card.append(summary);
      const detail=node('div','training-record-detail');
      const fillDetail=()=>{if(detail.childElementCount)return;const before=r.original,after=r.current;
      if(before)detail.append(node('p','',`培养前：${speciesLabel(cat,before.speciesId,before.form)} · Lv.${before.level??'?'} · CP ${before.cp??'?'}`));
      if(after){detail.append(node('p','',`当前：${speciesLabel(cat,after.speciesId,after.form)} · Lv.${after.level??'?'} · CP ${after.cp??'?'}`));detail.append(node('p','muted',`Fast：${moveLabel(cat,after.moveFast)}；Charge：${moveLabel(cat,after.moveCharged1)}${after.moveCharged2?' / '+moveLabel(cat,after.moveCharged2):''}`));}
      detail.append(node('p','muted',`${r.confirmedSpent?'已核对消耗':'提交预算（旧记录可能未区分结果）'}：${resources(r.confirmedSpent||r.spent)} · Fast 提交 ${r.used?.fast||0} 次 · Charge 提交 ${r.used?.charged||0} 次`));
      if((job.pendingRequests||[job.pending]).some(p=>p?.key===r.key))detail.append(node('p','error','本只存在待核对请求，尚未计入已核对消耗。'));
      for(const e of r.events||[])detail.append(node('p','training-step-event',`${new Date(e.at).toLocaleTimeString()} · ${e.text}`));
      };if(card.open)fillDetail();card.append(detail);list.append(card);
    }
    if(!matching.length)list.append(node('div','training-empty',rows.length?'当前筛选没有记录。':'本批尚未选择到需要培养的精灵。'));host.append(list);
    if(matching.length>limit)host.append(button(`再显示 50 条（共 ${matching.length} 条）`,()=>{limit+=50;draw();}));
    if(job.accountResults?.length){const details=node('details','training-account-results');details.open=accountsOpen;details.ontoggle=()=>{if(details.isConnected)accountsOpen=details.open;};details.append(node('summary','',`账号处理结果 · ${job.accountResults.length} 个`));for(const a of job.accountResults.slice(-100).reverse())details.append(node('p','muted',`CID ${a.credentialId} · 已培养 ${a.completed} ${job.smart?'项':'只'} · ${a.reason}`));host.append(details);}
    if(focused){search.focus({preventScroll:true});try{search.setSelectionRange(cursor,cursor);}catch{}}
  }
  return {render};
}
