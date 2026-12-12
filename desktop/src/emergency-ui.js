const el=(tag,text,cls='')=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;n.className=cls;return n;};
export function installEmergencyStop(bar){
 const button=el('button','紧急停止全部','btn danger'),banner=el('section',null,'workbench-card');button.id='run-emergency-stop';button.style.border='2px solid #df4545';button.style.fontWeight='700';const area=el('div',null,'run-global-stop');
 const scope=el('span','所有已登录 LPM · 含车头和保留号');
 scope.id='emergency-scope';button.setAttribute('aria-describedby',scope.id);
 area.append(scope,button);bar.append(area);bar.after(banner);banner.hidden=true;
 const summary=el('p'),details=el('button','查看停止结果','btn');banner.append(summary,details);let snapshot=null,dialog=null,busy=false;
 async function refresh(){try{snapshot=await pfDesktop.call('emergency.status');banner.hidden=!snapshot.held;summary.textContent=snapshot.held?'紧急停止已发出 · 本地禁止新操作；后台清理不再阻止强制解除':'';if(dialog?.open)draw();}catch(e){summary.textContent=e.message;}}
 function draw(){if(!dialog)return;const content=dialog.querySelector('[data-results]');content.replaceChildren();
  content.append(el('p',snapshot?.held?'已立即阻止本地新操作，后台正在尝试停止服务器任务。培养或引擎卡住时可直接解除本地保护，不需复查。':'本机保护已解除。服务器尚未确认的请求不保证撤销，请避免重复扣糖；预约和接力不会自动恢复。'));
  for(const p of snapshot?.profiles||[]){const r=p.result,box=el('section',null,'workbench-card');box.append(el('h3',p.name),el('p',p.error||r?.message||'本机已拦截新操作，正在通知任务引擎停止'));
   if(p.delivering)box.append(el('p','正在通知任务引擎；引擎未响应也不影响本机停止保护。'));
   for(const e of r?.sourceErrors||[])box.append(el('p',e.source+'：'+e.error));
   if(r?.waitingRequests)box.append(el('p','仍有已发出的请求待确认，当前不会恢复新操作。'));
   for(const note of r?.reviewNeeded||[])box.append(el('p',note));
   for(const t of r?.remainingTasks||[])box.append(el('p','服务器任务未确认停止：'+t.id));
   const rows=r?.rows||[],unconfirmed=rows.filter(x=>x.state!=='disconnected');box.append(el('p',`已确认离线 ${rows.length-unconfirmed.length} 个 · 待确认 ${unconfirmed.length} 个`));
   const list=el('div');for(const row of unconfirmed.slice(0,100))list.append(el('p',(row.username||row.label||'账号 '+row.id)+(row.label&&row.username?'（'+row.label+'）':'')+' · '+(row.error||'待确认离线')));box.append(list);if(unconfirmed.length>100)box.append(el('p','其余结果请导出查看'));content.append(box);
  }
  dialog.querySelector('[data-release]').disabled=!snapshot?.held;
 }
 async function act(method,args){if(busy&&method!=='emergency.release')return;busy=true;draw();try{snapshot=await pfDesktop.call(method,args);draw();void refresh();}catch(e){if(dialog)dialog.querySelector('[data-feedback]').textContent=e.message;}finally{busy=false;draw();}}
 function open(){if(dialog?.open){draw();return;}dialog=el('dialog',null,'pf-dialog');dialog.style.maxWidth='850px';dialog.style.width='min(850px, 92vw)';const close=el('button','关闭','btn'),content=el('div'),release=el('button','立即解除本地保护','btn danger'),report=el('button','导出停止结果','btn'),feedback=el('p');content.dataset.results='';release.dataset.release='';feedback.dataset.feedback='';close.onclick=()=>dialog.close();release.onclick=()=>{void act('emergency.release',{force:true});};report.onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'})),a=el('a');a.href=url;a.download='pokefleet-emergency-stop.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);};dialog.append(el('h2','紧急停止全部'),close,content,feedback,release,report);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();draw();}
 details.onclick=open;button.onclick=async()=>{open();summary.textContent='停止信号已发出；可直接解除本地保护，无需核对';await act('emergency.start',{acknowledge:true});};
 let polling=false;setInterval(async()=>{if(polling)return;polling=true;try{await refresh();}finally{polling=false;}},2000);void refresh();
}
