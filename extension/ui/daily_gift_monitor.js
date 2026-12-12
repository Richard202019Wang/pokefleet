import {giftCategory,giftLabels,needsGiftCheck,mainGiftNeedsCheck,mainGiftRetryable} from '../lib/daily_target_gifts.js';
const node=(tag,text,cls='')=>{const n=document.createElement(tag);n.className=cls;if(text!=null)n.textContent=text;return n;};
const label={running:'运行中',verifying:'复核收尾中',paused:'已暂停',review:'需要检查',done:'已结束'};
export function createDailyGiftMonitor({stop,recheck}){
 const host=node('section',null,'daily-gift-monitor roster-card');host.id='daily-gift-monitor';host.hidden=true;
 const heading=node('h3','大号开送礼物 · 运行状态'),status=node('p'),counts=node('p'),progress=node('progress'),mains=node('div',null,'daily-gift-mains'),actions=node('div',null,'roster-actions'),logs=node('pre',null,'daily-gift-log'),notice=node('p',null,'muted');
 status.setAttribute('role','status');progress.setAttribute('aria-label','大号补礼物处理进度');logs.setAttribute('aria-label','大号补礼物运行日志');
 const filter=node('select');filter.setAttribute('aria-label','日志筛选');filter.append(new Option('全部日志','all'),new Option('仅异常日志','errors'));
 const follow=node('input');follow.type='checkbox';follow.checked=true;const followLabel=node('label','跟随最新日志 ');followLabel.prepend(follow);
 const copy=node('button','复制日志','btn ghost'),stopButton=node('button','停止大号补礼物','btn ghost');copy.type=stopButton.type='button';
 let job=null,stamp=null,scopeArgs=()=>({});
 const lines=()=>{const list=(job?.logs||[]).filter(l=>filter.value==='all'||l.level!=='info');return list.map(l=>`${new Date(l.at).toLocaleTimeString()} ${l.level==='error'?'[错误] ':l.level==='warning'?'[注意] ':''}${l.mainName?l.mainName+(l.mainUsername?'（'+l.mainUsername+'）':'')+' → '+(l.friendName||'')+' · ':''}${l.message}`).join('\n');};
 const renderLogs=()=>{const text=lines();if(text===stamp)return;const top=logs.scrollTop;logs.textContent=text||'暂无此类日志。';stamp=text;logs.scrollTop=follow.checked?logs.scrollHeight:top;};
 filter.onchange=()=>{stamp=null;renderLogs();};follow.onchange=()=>{if(follow.checked)logs.scrollTop=logs.scrollHeight;};
 copy.onclick=async()=>{try{await navigator.clipboard.writeText(lines());notice.textContent='日志已复制。';}catch(e){notice.textContent='复制失败：'+e.message;}};
 stopButton.onclick=async()=>{stopButton.disabled=true;try{await stop();}catch(e){notice.textContent=e.message;}finally{stopButton.disabled=false;}};
 const verify=node('button','只复核未确认账号','btn ghost');verify.type='button';
 verify.onclick=async()=>{verify.disabled=true;try{await recheck(job.token,false,scopeArgs());}catch(e){notice.textContent=e.message;}finally{verify.disabled=false;}};
 const retry=node('button','复核并重试明确失败','btn primary');retry.type='button';
 retry.onclick=async()=>{retry.disabled=true;try{await recheck(job.token,true,scopeArgs());}catch(e){notice.textContent=e.message;}finally{retry.disabled=false;}};
 const policy=node('p','重试会逐一核对好友和原礼物编号。已互动、编号变化或回执不明的操作不会重发。','muted');
 const recovery=node('div',null,'roster-actions gift-recovery-actions');recovery.append(verify,retry,policy);
 actions.append(filter,followLabel,copy,stopButton);host.append(heading,status,progress,counts,mains,actions,logs,notice,recovery);
 function update(value){scopeArgs=()=>({});job=value;host.hidden=!job;if(!job)return;const rows=job.rows||[],done=rows.filter(r=>!['pending','running'].includes(r.state)).length,confirmed=rows.filter(r=>r.state==='done').length,review=rows.filter(r=>['review','pending-result'].includes(r.state)).length;
  const targeted=job.scope==='small-open-from-main';
  heading.textContent=targeted?'小号开指定大号礼物 · 运行状态':'大号开送礼物 · 运行状态';
  stopButton.textContent=targeted?'停止开指定礼物':'停止大号补礼物';
  const active=job.inFlight||['running','verifying'].includes(job.state)||job.cleanupPending;
  status.textContent=(job.state==='paused'&&active?'正在停止／清理':label[job.state]||job.state)+' · '+(job.message||'')+(job.cleanupError?' · 清理异常：'+job.cleanupError:'');
  progress.max=Math.max(1,rows.length);progress.value=done;counts.textContent=`已处理 ${done}/${rows.length} · 确认互动 ${confirmed} · 待检查／仍未互动 ${review} · 开礼成功 ${rows.filter(r=>r.open==='请求成功').length} · 送礼成功 ${rows.filter(r=>r.send==='请求成功').length}`;
  if(targeted){
    const amounts={};for(const r of rows){const key=giftCategory(r);amounts[key]=(amounts[key]||0)+1;}
    counts.textContent='已处理 '+done+'/'+rows.length+' · 确认已开 '+(amounts.opened||0)+' 个号'+
      Object.entries(giftLabels).filter(([k])=>k!=='opened'&&amounts[k]).map(([k,title])=>' · '+title+' '+amounts[k]).join('');
  }
  verify.hidden=active||!rows.some(targeted?needsGiftCheck:mainGiftNeedsCheck);
  verify.textContent=targeted?'只复核未确认账号':'只复核互动状态';
  const failed=targeted?0:rows.filter(mainGiftRetryable).length;
  retry.hidden=active||!failed;
  retry.textContent='复核并重试明确失败（'+failed+'）';
  policy.hidden=targeted||active||verify.hidden&&retry.hidden;
  stopButton.hidden=!active;mains.replaceChildren();for(const id of (targeted?[]:new Set(rows.map(r=>r.mainId)))){const own=rows.filter(r=>r.mainId===id),r=own[0],p=job.mainProgress?.[id];mains.append(node('p',`${r.mainName}${r.mainUsername?'（'+r.mainUsername+'）':''} · ${own.filter(r=>!['pending','running'].includes(r.state)).length}/${own.length} · ${p?.message||'等待处理'}${p?.friendName&& !['finished','cleanup'].includes(p.stage)?' → '+p.friendName:''}`));}
  notice.textContent=`开始：${new Date(job.startedAt).toLocaleString()} · 更新：${new Date(job.updatedAt||job.startedAt).toLocaleTimeString()} · 保留最近 1000 条日志${job.logsDropped?'，更早 '+job.logsDropped+' 条已省略':''}`;renderLogs();
 }
 function setScope({mode,targets},args){
  if(!job||job.scope!=='all-pending-friends')return;
  scopeArgs=args;
  const active=job.inFlight||['running','verifying'].includes(job.state)||job.cleanupPending;
  const check=targets.filter(mainGiftNeedsCheck).length,failed=targets.filter(mainGiftRetryable).length;
  verify.hidden=active||!check;retry.hidden=active||!failed;
  verify.textContent=mode+'只复核（'+check+'）';
  retry.textContent=mode+'重试明确失败（'+failed+'）';
  policy.hidden=verify.hidden&&retry.hidden;
 }
 return {host,recovery,update,setScope};
}
