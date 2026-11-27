import {addRetryView} from './training-retry-view.js';
import {deferSearchRedraw} from '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {preserveView} from './preserve-view.js';
import {createGoalReportView} from './training-goal-report.js';
import {moveLabel,speciesLabel} from '../lib/training_plan.js';
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const button=(label,fn)=>{const b=node('button','ghost',label);b.type='button';b.onclick=fn;return b;};
const finished=new Set(['done','partial','failed','skipped']);
const stateNames={stopped:'批次已停止',queued:'已排队',running:'培养中',waiting:'等待空闲',paused:'已暂停',review:'结果待核对',done:'已结束',closed:'已结束'};
const rowNames={done:'成功',partial:'部分完成',failed:'失败',skipped:'跳过',running:'培养中',queued:'待执行'};
const time=value=>value?new Date(value).toLocaleString():'—';
const resources=c=>`星尘 ${Number(c?.dust||0).toLocaleString()} · 糖果 ${c?.candy||0} · XL ${c?.xl||0}${Object.entries(c?.items||{}).map(([id,n])=>` · ${{1301:'普通彩糖',1302:'彩糖 XL'}[id]||'道具 #'+id} ×${n}`).join('')}`;
export function createTrainingRecords({host,getAccounts=()=>[],getCatalog,onAction,onClear,onSettings,onRetry}){
  let job=null,identity=null,filter='all',query='',limit=50,hiddenKeys=new Set(),afterLog=null,expanded=new Set(),logOpen=false,accountsOpen=false,searchTimer=null,diagnosticLimit=50,smartExpanded=new Set();
  const reportHost=node('section','training-goal-reports'),reportView=createGoalReportView({host:reportHost,getCatalog,onRetry});
  const isLater=e=>!afterLog||(afterLog.sequence==null&&e.sequence!=null)||(afterLog.sequence!=null&&e.sequence!=null?e.sequence>afterLog.sequence:e.at>afterLog.at);
  let lastRender=null,retryOpen=false,maintenanceOpen=false;
  function render(next){
    const signature=next?.updatedAt?[next.id,next.updatedAt,next.state,next.logSequence,next.cleanup?.updatedAt,next.activeAccounts?.length,next.accountIndex,JSON.stringify(next.performance)].join('|'):JSON.stringify(next);if(signature===lastRender)return;lastRender=signature;
    const nextId=next?.id??null;
    if(nextId!==identity){identity=nextId;filter='all';query='';limit=50;hiddenKeys.clear();afterLog=null;expanded.clear();smartExpanded.clear();diagnosticLimit=50;logOpen=false;accountsOpen=false;maintenanceOpen=false;retryOpen=false;}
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
    const cat=getCatalog(),rows=job.rows||[],active=['queued','running','waiting'].includes(job.state),counts={done:0,partial:0,failed:0,skipped:0};
    for(const r of rows)if(finished.has(r.state))counts[r.state]++;
    const total=Object.values(counts).reduce((a,b)=>a+b,0),running=rows.find(r=>job.pending&&r.key===job.pending.key)||rows.find(r=>r.state==='running')||rows[job.index];
    const overview=node('section','training-record-overview');
    const heading=node('div','training-record-top');heading.append(node('strong','',stateNames[job.state]||job.state),node('span','muted',`开始 ${time(job.createdAt)}${job.finishedAt&&['done','closed'].includes(job.state)?' · 结束 '+time(job.finishedAt):''}`));overview.append(heading);
    if(job.smart?.smart?.batch?.entries){overview.append(node('p','muted',`账号 ${job.accountIndex||0} / ${job.selection.accountIds.length} 已处理 · 按清单顺序 · ${job.smart.smart.batch.entries.length} 项目标`));}
    else if(job.selection){overview.append(node('p','muted',`账号 ${job.accountIndex||0} / ${job.selection.accountIds.length} 已处理 · 跳过账号 ${(job.accountResults||[]).filter(a=>a.outcome==='skipped').length} 个 · ${job.smart?'智能分配 · 规划每属性 '+job.smart.smart.quantity+' 只':'每号'} ${job.smart?'':job.selection.policy==='all'?'全部匹配精灵':job.selection.perAccount+' 只'} · ${(job.smart?job.smart.smart.nonShiny:job.selection.nonShinyOnly)?'仅非闪光 · ':''}${job.smart?({either:'极巨化 / 超极巨化',dynamax:'仅极巨化',gigantamax:'仅超极巨化'}[job.smart.smart.maxType]||''):job.selection.maxOnly?'仅极巨化 / 超极巨化':''}`));}
    if(job.selection){
      const activeIds=new Set((job.activeAccounts||[]).map(String)),done=job.accountIndex||0;
      const grid=node('div','training-result-stats sheet-account-stats');
      const pending=Math.max(0,job.selection.accountIds.length-done-activeIds.size);
      for(const [name,value] of [['调度中的账号',activeIds.size+' / '+(job.concurrentAccounts??1)],['待处理账号',job.stoppedAt?0:pending],['已处理账号',done],['结果待确认',job.pendingRequests?.length??(job.pending?1:0)]]){
        const cell=node('div','training-stat');cell.append(node('small','muted',name),node('strong','',value));grid.append(cell);
      }
      overview.append(grid);
    }
    if(job.performance){
      const m=job.performance;
      const section=node('section','training-speed');
      section.setAttribute('aria-label','培养速度');
      const bar=node('div','training-speed-heading');
      bar.append(node('strong','','培养速度'),node('span','muted',`近 10 分钟已处理 ${m.completed10m} 个账号`));
      const strip=node('div','training-speed-stages');
      const labels={opening:'上号',reading:'读取',writing:'执行操作',closing:'下线',backoff:'等待重试',preparing:'准备中'};
      for(const [key,name] of Object.entries(labels)){
        const count=m.stages[key]||0;
        const chip=node('span',count?'has-work':'');chip.append(node('b','',count),document.createTextNode(name));strip.append(chip);
      }
      section.append(bar,strip,node('small','muted',`自 ${new Date(m.startedAt).toLocaleTimeString()} 起 · 读精灵盒 ${m.boxReads} 次（其中同号补读 ${m.extraBoxes} 次） · 操作或库存接口限流 ${m.rateLimits} 次`));
      overview.append(section);
    }
    if(job.concurrentAccounts>1){
      const ids=job.activeAccounts||[],waiting=job.recoveries?.length||0;
      overview.append(node('p','training-concurrency-summary',`调度中 ${ids.length} / ${job.concurrentAccounts} 个账号 · 等待重试 ${waiting} · 结果未确认 ${(job.pendingRequests||[]).length}`));
      const details=node('details','training-active-accounts');details.append(node('summary','',`查看当前 ${ids.length} 个账号`),node('p','muted',ids.join('、')||'无'));overview.append(details);
    }
    if(job.selection){const progress=node('progress','training-account-progress');progress.max=job.selection.accountIds.length||1;progress.value=job.accountIndex||0;progress.setAttribute('aria-label','账号处理进度');overview.append(progress);}
    overview.append(node('p','training-live-step',job.stoppedAt?job.message:job.pausePending?job.message:job.pending?`CID ${running?.credentialId||'?'} · ${running?.name||''} · 请求结果待核对`:active&&running?`正在处理 CID ${running.credentialId} · ${running.name||running.key} · ${running.phase||'读取与计划'}`:job.message||'等待处理'));
    const stats=node('div','training-result-stats');
    for(const [key,label]of [['done','成功'],['partial','部分完成'],['skipped','跳过'],['failed','失败']]){const s=node('div','training-stat');s.dataset.state=key;s.append(node('strong','',counts[key]),node('span','',label));stats.append(s);}overview.append(stats);
    const sum={dust:0,candy:0,xl:0,items:{}};for(const r of rows){const c=r.confirmedSpent;if(!c)continue;for(const k of ['dust','candy','xl'])sum[k]+=Number(c[k]||0);for(const [id,n]of Object.entries(c.items||{}))sum.items[id]=(sum.items[id]||0)+Number(n);}
    overview.append(node('p','muted',`已处理 ${total} ${job.smart?'项':'只'} · 已核对消耗：${resources(sum)}`));
    if(job.pending)overview.append(node('p','muted',job.stoppedAt?'未确认操作已保留审计，旧操作不会重发；记录不再拦截账号上号或新任务。':'有尚未确认的请求，不会重发；可随时停止整个批次。'));
    if(job.stoppedAt){const c=job.cleanup||{},rs=c.rows||[],offline=rs.filter(r=>r.state==='offline').length;overview.append(node('p','training-live-step',`停止信号 ${time(job.stoppedAt)} · 正在下线 ${rs.filter(r=>r.state==='pending').length}/${rs.length} · 已确认离线 ${offline} · 更新 ${time(c.updatedAt)}${c.finishedAt?' · 批次已停止并释放':''}`));for(const r of rs.filter(r=>r.state==='failed'))overview.append(node('p','error',`CID ${r.cid}：${r.error}`));if(c.error)overview.append(node('p','error',c.error));}
    if(rows.some(r=>r.spent&&!r.confirmedSpent&&r.confirmedActions))overview.append(node('p','muted','旧版记录未保存逐步已核对消耗，明细保留原提交预算。'));
    host.append(overview);
    if(job.concurrentAccounts>1)for(const r of job.recoveries||[])overview.append(node('p','training-recovery',`CID ${r.credentialId} · 值守恢复第 ${r.attempt} 次 · 下次 ${time(r.nextAt)} · ${r.reason}`));
    if(job.recovery&&!(job.concurrentAccounts>1))overview.append(node('p','training-recovery',`值守恢复 · 第 ${job.recovery.attempt} 次 · 下次 ${time(job.recovery.nextAt)} · ${job.recovery.reason}${job.pending?' · 仅核对，不重发消耗请求':''}`));
    const actions=node('div','training-actions training-primary-actions');
    addRetryView({job,host,actions,onAction,open:retryOpen,onToggle:value=>{retryOpen=value;}});
    if(active||job.state==='review'){const stop=button(job.pausePending?'正在收队…':'停止培养并收队',async()=>{
      stop.disabled=true;stop.textContent='已停止派发，正在收队…';const status=overview.querySelector('.training-record-top strong');if(status)status.textContent='已停止新操作，正在自动收队';
      const hint=host.querySelector('.training-live-step');if(hint)hint.textContent='停止请求已发出，正在自动收队；已发送的远端操作无法撤销，不再派发后续步骤。';
      try{await onAction('trainingStop');}finally{if(stop.isConnected){stop.disabled=false;stop.textContent='停止培养并收队';}}
    });stop.className='training-stop-action';stop.disabled=!!job.pausePending;actions.prepend(stop);} 
    if(job.id&&!job.pausePending&&['paused','waiting'].includes(job.state)&&!job.pending)actions.append(button('继续剩余计划',()=>onAction('trainingResume')));
    const more=node('details','training-record-more'),toolsPanel=node('div','training-record-more-tools');
    more.open=maintenanceOpen;more.ontoggle=()=>{if(more.isConnected)maintenanceOpen=more.open;};
    more.append(node('summary','','记录与会话工具'),toolsPanel);
    if(job.pending&&!job.stoppedAt)actions.append(button('重新读取并核对结果',()=>onAction('trainingReconcile')));
    if(job.pending?.checkedAt&&!job.stoppedAt){const ack=node('label','training-toggle'),input=node('input');input.type='checkbox';const close=button('结束此计划',()=>onAction('trainingCloseReviewed',{acknowledge:true}));close.disabled=true;input.onchange=()=>close.disabled=!input.checked;ack.append(input,node('span','','我已在 LPM 核对本次结果'));actions.append(ack,close);}
    if(job.stoppedAt&&(job.cleanup?.error||job.cleanup?.rows?.some(r=>r.state==='failed')))actions.append(button('重试异常账号下线',()=>onAction('trainingCleanup')));
    if(job.session&&!job.stoppedAt){actions.append(button('清理培养会话',()=>onAction('trainingCleanup')));if(job.session.phase==='activating'){const ack=node('label','training-toggle'),input=node('input');input.type='checkbox';const clear=button('解除会话待核对',()=>onAction('trainingCleanup',{acknowledge:true}));clear.disabled=true;input.onchange=()=>clear.disabled=!input.checked;ack.append(input,node('span','','我已在 LPM 确认该账号离线'));actions.append(ack,clear);}}
    const clear=button(job.stoppedAt?'释放本次培养并返回设置':job.state==='paused'?'结束暂停计划并清空记录':'清空本次记录',()=>onClear({jobId:job.id,endPaused:job.state==='paused'}));clear.disabled=!job.id||!job.stoppedAt&&(!!job.pending||!!job.session||!['done','closed','paused'].includes(job.state));(clear.disabled?toolsPanel:actions).append(clear);
    if(active||job.state==='paused'||job.state==='review')toolsPanel.append(button('只看后续记录',()=>{for(const r of rows)if(finished.has(r.state))hiddenKeys.add(r.key);const last=job.log?.at(-1);afterLog=last?{at:last.at,sequence:last.sequence}:null;draw();}));
    if(hiddenKeys.size||afterLog)toolsPanel.append(button('显示本批全部',()=>{hiddenKeys.clear();afterLog=null;draw();}));
    if(toolsPanel.childElementCount)actions.append(more);
    host.insertBefore(actions,overview);host.append(node('p','muted training-record-note',hiddenKeys.size||afterLog?`已隐藏 ${hiddenKeys.size} 条旧结果，只显示后续记录；本批统计仍完整保留。`:'开始新批次后，这里只显示新批次。清空仅删除培养记录，不删除背包或配置。'));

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
    for(const [value,label]of [['all','全部'],['done','成功'],['partial','部分完成'],['skipped','跳过'],['failed','失败']]){const b=button(label,()=>{filter=value;limit=50;draw();});b.dataset.recordFilter=value;b.setAttribute('aria-pressed',String(filter===value));filters.append(b);}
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
      const card=node('details','training-record-row');card.dataset.state=r.state;card.dataset.recordKey=r.key;card.dataset.viewKey='record-'+r.key;card.open=expanded.has(r.key);card.ontoggle=()=>{if(card.isConnected){if(card.open){expanded.add(r.key);fillDetail();}else{expanded.delete(r.key);detail.replaceChildren();}}};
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
