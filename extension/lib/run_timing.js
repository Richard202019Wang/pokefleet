import {safeText} from './run_insights.js';
const done=f=>f?.state==='done'||f?.state==='stopped'&&f.teardownDone===true||f?.state==='error'&&f.teardownDone===true;
const phases={connect:'上线',await_window:'等待执行时段',onboard:'初始化',candy:'使用糖果',tether:'编队',dispatch:'派发任务',soak:'执行任务',teardown:'收队',gap:'批次间隔',refill:'独立补位'};
const paused=f=>!!(f.state==='error'||f.admissionsPaused||f.authHalt||f.maintenanceHalt||f.refill?.awaitingPage||Object.values(f.refill?.active??{}).some(r=>r.stage==='paused'));
const waitingForRelease=f=>f.state==='waiting' && f.avoidance?.waiting>0 && !f.windowPaused &&
  (f.phase==='connect' && !f.batch?.ids?.length && f.cursor>=f.cfg?.poolIds?.length ||
   f.phase==='refill' && !Object.keys(f.refill?.active??{}).length && f.avoidance.waiting===(f.refill?.pending?.length??0)+(f.refill?.retry?.length??0));
function stable(v){if(Array.isArray(v))return v.map(stable);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>!['poolIds','accountSelection','_reservationId','_scheduleName','anchorIds','soloIds','accountRefs'].includes(k)).map(k=>[k,stable(v[k])]));return v;}
// Compact non-secret signature. Task presets, timer rules and concurrency changes separate samples.
export function timingKey(f){const pages=f.symbiosis?.enabled?f.symbiosis.pages:[{cfg:f.cfg??{}}];const text=JSON.stringify(pages.map(p=>stable(p.cfg)));let h=2166136261;for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619);return (h>>>0).toString(16);}
function planned(f){const pages=f.symbiosis?.enabled?f.symbiosis.pages:[{cfg:f.cfg??{}}];return (f.symbiosis?.enabled?Math.max(1,f.symbiosis.outerLoops??1):1)*pages.reduce((n,p)=>n+new Set(p.cfg?.poolIds??[]).size*Math.max(1,p.cfg?.loops??1),0);}
export function captureTiming(f,now=Date.now()){
 const t=f.timing??={version:1,startedAt:now,lastAt:now,phase:f.phase,phaseSince:now,phases:{},pausedMs:0,unobservedMs:0,observedMs:0,completed:0,lastCompletionAt:now,lastSampleObserved:0,samples:[],key:timingKey(f),wasPaused:paused(f),finished:false};
 if(t.finished)return;
 const delta=Math.max(0,now-t.lastAt),gap=delta>Math.max(300000,Number(f.cfg?.stampPollMs??0)*3);
 if(gap)t.unobservedMs+=delta;else{t.observedMs+=delta;t.phases[t.phase||'unknown']=(t.phases[t.phase||'unknown']??0)+delta;if(t.wasPaused)t.pausedMs+=delta;}
 if(t.phase!==f.phase){t.phase=f.phase;t.phaseSince=now;}t.lastAt=now;t.wasPaused=paused(f);
 const completed=Object.keys(f.insights?.results??{}).length;
 if(completed>t.completed){const units=completed-t.completed,elapsed=t.observedMs-t.lastSampleObserved;const interrupted=t.sampleInterrupted||gap||paused(f);if(!interrupted&&units>0&&elapsed>0)t.samples.push({units,elapsedMs:elapsed,at:now});t.samples=t.samples.slice(-60);t.completed=completed;t.lastCompletionAt=now;t.lastSampleObserved=t.observedMs;t.sampleInterrupted=false;}else if(gap||paused(f))t.sampleInterrupted=true;
 if(done(f)){t.finished=true;t.endedAt=now;}
}
export function timingHistoryRow(f){const t=f.timing;if(!t?.finished||f.state!=='done'||t.unobservedMs>0||t.pausedMs>0||t.samples.length<1)return null;return {runId:f.id,key:t.key,endedAt:t.endedAt,units:t.completed,elapsedMs:t.observedMs,samples:t.samples.slice(-30)};}
const quantile=(values,q)=>{const a=[...values].sort((x,y)=>x-y);return a[Math.floor((a.length-1)*q)]??0;};
export function timingReport(f,history=[],now=Date.now()){
 if(!f)return null;const t=f.timing,total=planned(f),completed=t?.completed??Object.keys(f.insights?.results??{}).length,remaining=Math.max(0,total-completed);const end=t?.endedAt??(done(f)?f.insights?.endedAt??now:now);
 const report={elapsedMs:Math.max(0,end-(f.startedAt??t?.startedAt??end)),observedMs:t?.observedMs??0,pausedMs:t?.pausedMs??0,unobservedMs:t?.unobservedMs??0,phaseMs:Object.entries(t?.phases??{}).map(([phase,ms])=>({phase,label:phases[phase]??phase,ms})),total,completed,remaining,samples:0,basis:'暂无样本',estimate:null,reason:'样本不足；完成至少两个批次后估算'};
 if(done(f)){report.reason='本次运行已结束';return report;}
 if(f.state==='stopped'){report.reason='已请求停止，正在等待收队确认';return report;}
 if(!t){report.reason='旧运行未记录耗时；从新一轮开始累计';return report;}
 if(paused(f)||f.phase==='await_window'){report.reason=f.phase==='await_window'?'等待执行时段，暂不估算结束时间':'已暂停或等待处理，恢复后重新估算';return report;}
 if(waitingForRelease(f)){report.reason='等待其他任务释放账号，补跑后重新估算';return report;}
 if(f.insights?.resultsTruncated||total>20000){report.reason='账号明细超过统计范围，暂不提供完整结束估算';return report;}
 if(now-t.lastAt>300000){report.reason='运行状态较久未更新，等待新的进度再估算';return report;}
 const key=timingKey(f),current=t.key===key?t.samples:[],past=history.filter(r=>r.key===key&&r.runId!==f.id&&now-r.endedAt<30*86400000).slice(0,10).flatMap(r=>r.samples??[]);
 const samples=[...current,...past].filter(r=>r.units>0&&r.elapsedMs>0),rates=samples.map(r=>r.elapsedMs/r.units);report.samples=samples.length;report.basis=current.length>=2?'本次实际处理速度':past.length?'相同配置的历史与本次记录':'本次记录';
 if(samples.length<2||remaining<=0){report.reason=remaining<=0?'账号已处理，等待最后收队确认':report.reason;return report;}
 const sum=samples.reduce((n,r)=>n+r.elapsedMs,0),units=samples.reduce((n,r)=>n+r.units,0);report.averageAccountMs=sum/units;report.averageSampleMs=sum/samples.length;
 const since=t.sampleInterrupted?0:Math.max(0,t.observedMs-t.lastSampleObserved+now-t.lastAt),lowRate=Math.min(report.averageAccountMs,quantile(rates,.2))*.8,highRate=Math.max(report.averageAccountMs,quantile(rates,.8))*1.35;
 let low=Math.max(0,remaining*lowRate-since),high=Math.max(0,remaining*highRate-since);
 if(high<15000&&remaining){report.reason='本批已超出历史耗时范围，等待新进度后重估';return report;}
 high=Math.max(low+15000,high);report.estimate={lowMs:Math.round(low),highMs:Math.round(high),earliestAt:now+Math.round(low),latestAt:now+Math.round(high)};report.reason='估算包含剩余账号、配置内轮次和共生页；不包含之后的预约，重试与接口延迟会改变结果';return report;
}
export function runtimeReason(f,now=Date.now()){
 if(!f)return {kind:'idle',title:'尚未启动',reason:'等待选择方案并启动',since:null,nextAt:null,lastReadAt:null};
 const b=f.batch??{},monitor=b.battleMonitor??{},summary=monitor.summary??{},active=Object.values(f.refill?.active??{}),knownTimes=[summary.lastSuccessAt,b.sessionSnapshot?.at,b.cleanupSnapshot?.at,f.sessionCheckedAt,...active.map(r=>r.checkedAt),...Object.values(b.stampRows??{}).map(r=>r.checkedAt)].filter(x=>Number.isFinite(x)&&x>0&&x<=now);
 const wakes=f.state==='stopped'?[f.stopRetryAt]:f.maintenanceHalt?[f.serviceRetryAt]:[monitor.nextCheckAt,b.stampLiveRound?.backoffUntil,b.stampLiveRound?.nextAt,f.nextWakeAt];
 const next=wakes.filter(x=>Number.isFinite(x)&&x>now);let kind='running',title=phases[f.phase]??'运行中',reason=safeText(f.message||'正在处理当前任务');
 if(done(f)){kind='ended';title=f.state==='done'?'本次已结束':'任务已停止';}
 else if(f.state==='error'){kind='blocked';title='运行异常，等待处理';}
 else if(f.authHalt){kind='blocked';title='等待恢复登录';}
 else if(f.maintenanceHalt){kind='blocked';title='等待服务恢复';}
 else if(f.state==='stopped'||f.phase==='teardown'){kind='cleanup';title='正在收队';reason=safeText(f.message||'等待任务停止、解除编队和下线确认');}
 else if(active.some(r=>r.stage==='paused')||f.refill?.awaitingPage){kind='blocked';title='等待手动处理';reason=safeText(active.find(r=>r.stage==='paused')?.reason||f.message);}
 else if(f.admissionsPaused){kind='paused';title='已暂停上新号';reason='已上线账号仍继续运行与收队；恢复后才会派发新账号。';}
 else if(waitingForRelease(f)){kind='waiting';title='等待释放账号';}
 else if(b.stampLiveRound?.backoffUntil>now){kind='waiting';title='接口限速，等待重查';}
 else if(monitor.failures>0){kind='waiting';title='状态读取失败，等待重查';}
 else if(monitor.tail||summary.waitingForBattle){kind='waiting';title=monitor.tail?'等待战斗／捕捉收尾':'已达门槛，等待战斗结束';}
 else if(f.phase==='await_window'||f.phase==='gap'){kind='waiting';title=phases[f.phase];}
 return {kind,title,reason,since:f.phaseStartedAt??f.timing?.phaseSince??f.startedAt??null,lastReadAt:knownTimes.length?Math.max(...knownTimes):null,nextAt:next.length?Math.min(...next):null,updatedAt:f.timing?.lastAt??null};
}
