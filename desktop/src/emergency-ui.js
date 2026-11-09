const el=(tag,text,cls='')=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;n.className=cls;return n;};
export function installEmergencyStop(bar){
 const button=el('button','紧急停止全部','btn danger'),banner=el('section',null,'workbench-card');button.id='run-emergency-stop';button.style.border='2px solid #df4545';button.style.fontWeight='700';bar.append(button);bar.after(banner);banner.hidden=true;
 const summary=el('p'),details=el('button','查看停止结果','btn');banner.append(summary,details);let snapshot=null,dialog=null,busy=false,autoReleaseAttempt=null;
 async function refresh(){try{
 snapshot=await pfDesktop.call('emergency.status');
 if(!busy&&snapshot.held&&snapshot.profiles?.length&&snapshot.profiles.every(p=>!p.delivering&&!p.error&&p.result?.emergency&&p.result?.state==='done'&&p.result?.sourcesStopped)&&autoReleaseAttempt!==snapshot.startedAt){
  autoReleaseAttempt=snapshot.startedAt;
  try{snapshot=await pfDesktop.call('emergency.release');}
  catch(e){if(dialog?.open)dialog.querySelector('[data-feedback]').textContent='自动解锁失败：'+e.message+'，可立即解除操作限制';}
 }
 banner.hidden=!snapshot.held;
 summary.textContent=snapshot.held?'停止已下达 · 清理在后台进行；可立即解除操作限制':'';
 if(dialog?.open)draw();
 }catch(e){summary.textContent=e.message;}}
 function draw(){if(!dialog)return;const content=dialog.querySelector('[data-results]');content.replaceChildren();
  content.append(el('p',snapshot?.held?'停止指令已下达。可以立即解除操作限制，不必等待核对；但已经发出的 LPM 请求可能仍完成，请不要重复消耗同一资源。':'紧急停止保护已解除。旧任务、预约、接力不会自动恢复，请自行选择需要运行的任务。'));
  for(const p of snapshot?.profiles||[]){const r=p.result,box=el('section',null,'workbench-card');box.append(el('h3',p.name),el('p',p.error||r?.message||'本机已拦截新操作，正在通知任务引擎停止'));
   if(p.delivering)box.append(el('p','正在通知任务引擎；引擎未响应也不影响本机停止保护。'));
   for(const e of r?.sourceErrors||[])box.append(el('p',e.source+'：'+e.error));
   if(r?.waitingRequests)box.append(el('p','仍有已发出的请求待确认，当前不会恢复新操作。'));
   for(const note of r?.reviewNeeded||[])box.append(el('p',note));
   for(const t of r?.remainingTasks||[])box.append(el('p','服务器任务未确认停止：'+t.id));
   const rows=r?.rows||[],unconfirmed=rows.filter(x=>x.state!=='disconnected');box.append(el('p',`已确认离线 ${rows.length-unconfirmed.length} 个 · 待确认 ${unconfirmed.length} 个`));
   const list=el('div');for(const row of unconfirmed.slice(0,100))list.append(el('p',(row.username||row.label||'账号 '+row.id)+(row.label&&row.username?'（'+row.label+'）':'')+' · '+(row.error||'待确认离线')));box.append(list);if(unconfirmed.length>100)box.append(el('p','其余结果请导出查看'));content.append(box);
  }
  dialog.querySelector('[data-release]').disabled=busy||!snapshot?.held;
  dialog.querySelector('[data-retry]').disabled=busy||!snapshot?.held;
 }
 async function act(method,args){if(busy)return;busy=true;if(method==='emergency.start')autoReleaseAttempt=null;draw();try{snapshot=await pfDesktop.call(method,args);await refresh();}catch(e){if(dialog)dialog.querySelector('[data-feedback]').textContent=e.message;}finally{busy=false;draw();}}
 function open(){if(dialog?.open){draw();return;}dialog=el('dialog',null,'pf-dialog');dialog.style.maxWidth='850px';dialog.style.width='min(850px, 92vw)';const close=el('button','关闭','btn'),content=el('div'),retry=el('button','重试清理并核对','btn danger'),release=el('button','立即解除操作限制','btn'),report=el('button','导出停止结果','btn'),feedback=el('p');content.dataset.results='';retry.dataset.retry='';release.dataset.release='';feedback.dataset.feedback='';close.onclick=()=>dialog.close();retry.onclick=()=>act('emergency.start',{acknowledge:true});release.onclick=()=>void act('emergency.release',{force:true});report.onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'})),a=el('a');a.href=url;a.download='pokefleet-emergency-stop.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);};dialog.append(el('h2','紧急停止全部'),close,content,feedback,retry,release,report);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();draw();}
 details.onclick=open;button.onclick=async()=>{if(!confirm('立即停止本软件所有已登录 LPM 空间的任务，含车头、保留账号和所有工作组；暂停预约、接力和自动重试，并尝试停止任务、解除编队及下线。已发出的请求可能仍需核对。确认紧急停止全部？'))return;open();await act('emergency.start',{acknowledge:true});};
 let polling=false;setInterval(async()=>{if(polling)return;polling=true;try{await refresh();}finally{polling=false;}},2000);void refresh();
}
