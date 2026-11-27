const phaseNames={verify:'确认消耗结果',read:'读取或执行',cleanup:'下线收队'};
export function addRetryView({job,host,actions,onAction,open,onToggle}){
 const issues=job.accountIssues||[];
 if(!issues.length)return;
 const detail=document.createElement('details');detail.open=open;
 detail.ontoggle=()=>{if(detail.isConnected)onToggle(detail.open);};
 const summary=document.createElement('summary');
 const unknown=issues.filter(i=>i.outcome==='unknown'&&!i.resolvedAt).length;
 summary.textContent='失败与处理记录 · '+issues.length+' 条'+(unknown?' · '+unknown+' 条结果未知':'');
 detail.append(summary);
 let shown=0;
 function append(){
  for(const i of issues.slice().reverse().slice(shown,shown+50)){
   const row=document.createElement('p');
   const status=i.requeuedAt?'已按原计划重新排队':i.resolvedAt?(i.outcome==='session'?'会话已清理':'已核对成功'):i.outcome==='unknown'?'结果未知，原消耗不重发':
    i.outcome==='session'?'会话仍需清理，其他可用名额继续':i.retryable?'其余账号继续，可单独重跑':'已有消耗，请查看该号记录';
   row.textContent='CID '+i.cid+' · '+new Date(i.at).toLocaleTimeString()+' · '+(phaseNames[i.phase]||i.phase)+' · '+i.reason+
    (i.status?' (HTTP '+i.status+')':'')+' · 自动重试 '+i.attempts+' 次 · '+status+
    (i.nextAllowedAt>Date.now()?' · 最早重试 '+new Date(i.nextAllowedAt).toLocaleTimeString():'');
   if(i.checkError)row.append(document.createTextNode(' · 最近核对：'+i.checkError));
   if((i.outcome==='unknown'&&i.canInspect||i.outcome==='session')&&!i.resolvedAt&&!job.stoppedAt){
    const inspect=document.createElement('button');inspect.type='button';inspect.className='ghost';inspect.textContent=i.outcome==='session'?'重试本号收队':'只读核对本号';
    inspect.onclick=async()=>{inspect.disabled=true;try{await onAction('trainingInspectIssue',{jobId:job.id,id:i.id});}finally{if(inspect.isConnected)inspect.disabled=false;}};
    row.append(' ',inspect);
   }
   detail.append(row);
  }
  shown+=50;
  if(shown<issues.length){const more=document.createElement('button');more.type='button';more.className='ghost';more.textContent='再看 50 条';more.onclick=()=>{more.remove();append();};detail.append(more);}
 }
 append();host.append(detail);
 const excluded=new Set(issues.filter(i=>i.outcome==='unknown'||i.outcome==='session'&&!i.resolvedAt).map(i=>i.cid));
 const ready=[...new Set(issues.filter(i=>i.retryable&&!i.requeuedAt&&!excluded.has(i.cid)&&!(i.nextAllowedAt>Date.now())).map(i=>i.cid))];
 if(ready.length&&['done','paused'].includes(job.state)&&!job.stoppedAt&&!job.pending){
  const retry=document.createElement('button');retry.type='button';retry.className='ghost';
  retry.textContent='仅重跑明确失败的 '+ready.length+' 个账号';
  retry.onclick=async()=>{retry.disabled=true;try{await onAction('trainingRetryFailures',{jobId:job.id,cids:ready});}finally{if(retry.isConnected)retry.disabled=false;}};
  actions.append(retry);
 }
}
