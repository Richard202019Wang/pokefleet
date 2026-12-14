// Deliberately export only selected runtime fields; never task configs or credentials.
export const outcomeLabels={done:'达标完成',resource:'没票／没粒子结束',ended:'任务正常结束',timeout:'到时间退出',idle:'无进展退出',failed:'执行失败',startup_failed:'登录／启动失败',disconnected:'连接中断',unknown:'状态待确认',processed:'已处理，未验证目标',stopped:'手动停止',protected:'保留号',pending:'待执行',skipped:'跳过／未执行',unrecorded:'未记录单号结果',active:'仍在执行',unconfirmed:'下线未确认'};
export function safeText(value){
 // Redact complete quoted values (including spaces), then whole auth/cookie
 // lines. Never leave a second cookie or the tail of a multiword secret.
 return String(value??'')
  .replace(/((?:password|passwd|pwd|token|authorization|cookie|secret|api[_-]?key)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,'$1"[已隐藏]"')
  .replace(/((?:authorization|cookie)\s*[:=]\s*)[^\r\n]+/gi,'$1[已隐藏]')
  .replace(/((?:password|passwd|pwd|token|secret|api[_-]?key)["']?\s*[:=]\s*)[^\s,;}]+/gi,'$1[已隐藏]')
  .replace(/(Bearer\s+)[^\s,;]+/gi,'$1[已隐藏]')
  .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,'[已隐藏令牌]').slice(0,1600);
}
export function refillRuleText(r={}){const min=n=>Math.round(Number(n??0)/6000)/10;return `开启新号初始化时，先独立等待最多 ${min(r.onboardMs??180000)} 分钟并读回确认；已初始化账号跳过。战斗任务启动后，每号最多运行 ${min(r.maxMs)} 分钟；无有效进展 ${min(r.idleMs)} 分钟后复核。仍在战斗、抓奖励或状态未知时，最多再等 ${min(r.protectMs)} 分钟，随后${r.protectAction==='pause'?'暂停该位置等你处理':'强制收队，确认下线后补位'}。启动失败重试 ${r.retryStartup??r.retries??1} 次；运行超时 ${r.retryTimeout??0} 次；无进展 ${r.retryIdle??0} 次；其他失败 ${r.retries??1} 次。`;}
export const scopeKey=f=>`${f.symbiosis?.outerLoop??0}:${f.symbiosis?.pageIndex??0}:${f.loop??0}`;
const recordKey=(f,cid)=>`${scopeKey(f)}:${cid}`;
const resourceReason=r=>r.particles==='depleted'||/no raid pass|insufficient max particles|没票|没粒子/i.test(r.reason??'');
function category(f,result){if(result.outcome!=='done')return result.outcome;if(resourceReason(result))return 'resource';return f.cfg.refill?.completion==='task'?'ended':'done';}
function label(f,cid){const r=f.accountRefs?.[cid];return safeText(r?.username||r?.label||String(cid));}
export function captureRunInsights(f,now=Date.now()){
 const d=f.insights??={results:{},events:[],last:{},truncated:false,captureStartedAt:now};
 const context={page:(f.symbiosis?.pageIndex??0)+1,pageName:safeText(f.symbiosis?.pages?.[f.symbiosis?.pageIndex]?.name??'当前配置'),loop:(f.loop??0)+1,outerLoop:(f.symbiosis?.outerLoop??0)+1};
 let resultCount=Object.keys(d.results).length;
 const put=(cid,value)=>{const key=recordKey(f,cid);if(!d.results[key]&&resultCount>=20000){d.truncated=true;d.resultsTruncated=true;return;}if(!d.results[key])resultCount++;d.results[key]={cid:Number(cid),ordinal:f.accountRefs?.[cid]?.index??null,label:label(f,cid),...context,...value};};
 if(f.refill){
  for(const r of Object.values(f.refill.results??{}))put(r.cid,{outcome:category(f,r),reason:safeText(r.reason),attempt:r.attempt,at:r.at,offlineConfirmed:r.offlineConfirmed!==false,lastStage:r.lastStage??null,lastActivity:r.lastActivity??null,lastProgressAt:r.lastProgressAt??null,lastReadAt:r.lastReadAt??null,countProgress:r.countProgress??null,retryQueued:f.refill.retry.includes(r.cid)});
  for(const j of Object.values(f.refill.active??{})){
   const key=recordKey(f,j.cid);if(d.results[key]){delete d.results[key];resultCount--;}
   const row={cid:j.cid,...context,stage:j.stage,activity:j.activity??j.row?.activity,lastProgressAt:j.progressAt,reason:safeText(j.reason),taskId:j.taskId??null,attempt:j.attempt,startedAt:j.startedAt??null,deadline:j.protectUntil??j.deadline??null,cleanupTries:j.cleanupTries??0,countProgress:j.row?.countProgress??j.displayCounts??null};
   const sig=JSON.stringify(row);if(d.last[j.cid]!==sig){d.events.push({...row,at:now});d.last[j.cid]=sig;}
  }
 }else{
  const observed=f.batch?.battleMonitor?.summary?.rows??[];
  const rows=observed.length?observed:(f.batch?.ids??[]).map(cid=>({cid,reason:f.message}));
  for(const r of rows){const row={cid:Number(r.cid),...context,stage:f.phase,reason:safeText(r.reason),taskId:r.taskId??null,countProgress:r.countProgress??null};const sig=JSON.stringify(row);if(d.last[r.cid]!==sig){d.events.push({...row,at:now});d.last[r.cid]=sig;}}
  if(f.batch?.accounted&&!f.batch.insightsRecorded&&f.batch?.ids?.length)for(const cid of f.batch.ids){
   const r=rows.find(r=>Number(r.cid)===Number(cid));const failure=f.batchFailure;
   const inventory=f.batch.inventoryResults?.[cid];
   const out=inventory?.outcome??(failure?'failed':r?.state==='done'?(resourceReason(r)?'resource':'done'):r?.state==='unknown'?'unknown':r?.state==='error'?'failed':f.batch.battleMonitor?'processed':f.batch.completionVerified?'done':'processed');
   put(cid,{outcome:out,reason:safeText(inventory?.reason??failure?.reason??r?.reason??'批次已处理；未取得单号目标完成证据'),at:now,attempt:f.batchAttempt??1,offlineConfirmed:!!f.batch.cleanupSnapshot&&!f.batch.cleanupSnapshot.ids.includes(Number(cid)),countProgress:r?.countProgress??null});
  }
  if(f.batch?.accounted)f.batch.insightsRecorded=true;
 }
 if(d.events.length>5000){d.events=d.events.slice(-5000);d.truncated=true;}
 // Bound transient signatures as well as history.
 if(Object.keys(d.last).length>5000)d.last={};
 return f;
}
const rowKey=r=>`${r.outerLoop}:${r.page}:${r.loop}:${r.cid}`;
const diagnosticRules=f=>({refill:f.cfg.refill??null,battleFinish:f.cfg.battleFinish??null,soakMs:f.cfg.soakMs,onboardEnabled:!!f.cfg.onboardEnabled});
export function runReport(f,now=Date.now()){
 if(!f)return null;
 const rows=Object.values(f.insights?.results??{}).map(r=>({...r}));
 const context={page:(f.symbiosis?.pageIndex??0)+1,pageName:safeText(f.symbiosis?.pages?.[f.symbiosis?.pageIndex]?.name??'当前配置'),loop:(f.loop??0)+1,outerLoop:(f.symbiosis?.outerLoop??0)+1};
 const terminal=['done','stopped','error'].includes(f.state);
 const active=f.refill?Object.values(f.refill.active??{}):(f.phase!=='gap'&&!f.batch?.accounted?(f.batch?.ids??[]).map(cid=>({cid})):[]);
 for(const j of active){const offline=f.teardownDone===true;rows.push({cid:Number(j.cid),label:label(f,j.cid),...context,outcome:terminal?(offline?'stopped':'unconfirmed'):'active',reason:safeText(j.reason??f.message),offlineConfirmed:offline,attempt:j.attempt,countProgress:j.row?.countProgress??j.displayCounts??null});}
 for(const r of rows)if(r.offlineConfirmed===false&&terminal)r.outcome='unconfirmed';
 const counts={};for(const r of rows)counts[r.outcome]=(counts[r.outcome]??0)+1;
 const pages=f.symbiosis?.enabled?f.symbiosis.pages:[{name:'当前配置',cfg:f.cfg}];
 const plans=pages.map(p=>({name:p.name,pool:new Set((p.cfg.poolIds??[]).map(Number)),loops:Math.max(1,p.cfg.loops??1)}));
 const outerLoops=f.symbiosis?.enabled?Math.max(1,f.symbiosis.outerLoops??1):1;
 const totalPlanned=outerLoops*plans.reduce((n,p)=>n+p.pool.size*p.loops,0);
 let omitted=0;
 if(terminal){
  const seen=new Set(rows.map(rowKey));
  const covered=new Set(rows.filter(r=>r.outerLoop>=1&&r.outerLoop<=outerLoops&&r.loop>=1&&r.loop<=(plans[r.page-1]?.loops??0)&&plans[r.page-1].pool.has(Number(r.cid))).map(rowKey)).size;
  const missing=Math.max(0,totalPlanned-covered);
  const legacy=(f.insights?.captureStartedAt??now)>(f.startedAt??now)+5000;
  const missingOutcome=f.insights?.resultsTruncated||legacy?'unrecorded':f.state==='done'?'skipped':'pending';
  counts[missingOutcome]=(counts[missingOutcome]??0)+missing;
  let added=0;
  // Counts cover the entire plan; only the expanded detail rows are capped.
  expand:for(let outer=1;outer<=outerLoops;outer++)for(let p=0;p<plans.length;p++)for(let loop=1;loop<=plans[p].loops;loop++)for(const cid of plans[p].pool){
   if(rows.length>=20000)break expand;
   const row={cid,page:p+1,loop,outerLoop:outer};if(seen.has(rowKey(row)))continue;
   rows.push({...row,label:label(f,cid),pageName:safeText(plans[p].name),outcome:missingOutcome,reason:missingOutcome==='pending'?'停止时尚未执行完成':'没有保留该账号的执行结果记录'});added++;
  }
  omitted=missing-added;
 }
 const queued=f.refill?[...f.refill.pending,...f.refill.retry]:[
  ...(f.deferred??[]), ...(f.cfg.poolIds??[]).slice(f.cursor??0),
 ];
 return {version:2,schemeVersion:f.schemeVersion??null,runId:f.id,state:f.state,startedAt:f.startedAt,endedAt:terminal?(f.insights?.endedAt??now):null,generatedAt:now,group:f.group?.name??'默认组',counts,rows,totalPlanned,omittedRows:omitted,pending:terminal?(counts.pending??0):queued.length,truncated:!!f.insights?.truncated||omitted>0,stats:f.stats,
 diagnostic:terminal?{events:(f.insights?.events??[]).slice(-5000),rules:diagnosticRules(f)}:undefined,
 note:'按共生外层轮次／任务页／页内轮次／账号统计；重试后更新同一条。总数覆盖完整计划；明细最多 20000 条，超出保留范围的结果标为未记录。仅保留最近 3 次总结，诊断事件最多 5000 条。'};
}
export function accountDiagnosticFromReport(report,cid,now=Date.now()){
 const results=report.rows.filter(r=>Number(r.cid)===Number(cid));
 return {schema:2,runId:report.runId,generatedAt:now,account:{cid:Number(cid),label:results[0]?.label??String(cid)},state:report.state,
 rules:report.diagnostic?.rules??null,current:null,taskIds:[],events:(report.diagnostic?.events??[]).filter(r=>Number(r.cid)===Number(cid)),results,
 limitation:'历史诊断仅包含当时保留的状态。旧版本总结可能没有诊断事件；超过保留上限的明细无法恢复。不重新请求游戏状态。'};
}
export function accountDiagnostic(f,cid,now=Date.now()){
 if(!f)throw Error('没有可导出的运行');
 const r=f.refill?.active?.[Number(cid)];
 const taskIds=Object.entries(f.batch?.taskOwners??{}).filter(([,owner])=>Number(owner)===Number(cid)).map(([id])=>id);
 return {schema:1,runId:f.id,generatedAt:now,account:{cid:Number(cid),label:label(f,cid)},state:f.state,phase:f.phase,
 rules:diagnosticRules(f),
 current:r?{stage:r.stage,reason:safeText(r.reason),taskId:r.taskId,attempt:r.attempt,startedAt:r.startedAt,lastProgressAt:r.progressAt,deadline:r.deadline,protectUntil:r.protectUntil,cleanupTries:r.cleanupTries,cleanupError:safeText(r.cleanupError),lastRead:r.checkedAt,countProgress:r.row?.countProgress??r.displayCounts}:null,
 taskIds,events:(f.insights?.events??[]).filter(x=>Number(x.cid)===Number(cid)),results:runReport(f,now).rows.filter(x=>Number(x.cid)===Number(cid)),
 limitation:'导出的是软件已观察到的状态与错误，不主动请求 LPM。不包含密码、令牌或完整预设；较早事件可能已被限量清理。'};
}
