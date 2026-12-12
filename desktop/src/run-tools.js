import {openRunPresets} from './run-preset-dialog.js';
import {icon} from './ui-icons.js';
import {accountSearchKey} from '/core/lib/account_search.js';
import {installEmergencyStop} from './emergency-ui.js';
import {openRegionRelay} from '/core/ui/region_relay.js';
import {openDailyDialog} from '/core/ui/daily_interaction.js';
import {openRosterDialog} from '/core/ui/roster_center.js';
import { createPagination } from "/core/ui/pagination.js";
import {outcomeLabels} from '/core/lib/run_insights.js';
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
export async function command(f,cmd,args={}){const r=await chrome.runtime.sendMessage({cmd,groupId:f.group?.id||'default',...args});if(!r.ok)throw Error(r.error);return r.data;}
export function downloadJSON(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
export async function exportAccountDiagnostic(f,cid){const d=await command(f,'getAccountDiagnostic',{id:f.id,cid});downloadJSON(`PokeFleet-account-${cid}-${Date.now()}.json`,d);}
export function installRunTools(){
 const tab=document.getElementById('tab-run'),heading=tab.querySelector('.desktop-page-heading');
 const bar=el('section',null,'run-controlbar');bar.setAttribute('aria-label','运行操作');const pause=el('button','暂停上新号','btn'),stop=el('button','本组停止并收队','btn danger'),resume=el('button','断点继续','btn'),summary=el('button','运行结果总结','btn');
 const presetButton=el('button','下批预设','btn');
 const heal=el('button','本批回血','btn');heal.title='本批账号自动用药，任务中的账号在正常解队后处理';
 const offline=el('button','已在 LPM 全部下线，解除卡住状态','btn');offline.id='run-confirm-offline';
 const followup=el('button','未完成与补跑','btn');followup.id='run-followup';followup.onclick=()=>openRosterDialog({initialTab:'followup',groupId:current?.group?.id||'default',onSelect:ids=>document.dispatchEvent(new CustomEvent('pokefleet:roster-select',{detail:ids}))});
 const daily=el('button','每日互动','btn');daily.id='run-daily-interaction';daily.onclick=()=>openDailyDialog({groupId:current?.group?.id||'default',onSelect:ids=>document.dispatchEvent(new CustomEvent('pokefleet:roster-select',{detail:ids}))});
 document.addEventListener('pokefleet:overview-daily',event=>openDailyDialog({groupId:current?.group?.id||'default',landing:event.detail,
   onSelect:ids=>document.dispatchEvent(new CustomEvent('pokefleet:roster-select',{detail:ids}))}));
 const relay=el('button','地区接力','btn');relay.id='run-region-relay';relay.onclick=()=>openRegionRelay({groupId:current?.group?.id||'default'});
 const tools=el('section',null,'run-aux-tools');tools.setAttribute('aria-label','按需使用');tools.append(el('h2','运行工具'));
 for (const [button, glyph, detail] of [
   [followup,'retry','从运行记录选出要重做的账号'],
   [daily,'gift','查未互动好友、开礼物与送礼物'],
   [relay,'relay','按地区安排接续任务']
 ]) {
   const label=button.textContent;
   button.className='run-tool-link';
   const symbol=el('span',null,'run-tool-symbol');
   symbol.innerHTML=icon(glyph);
   const copy=el('span',null,'run-tool-copy');
   copy.append(el('strong',label),el('small',detail));
   button.replaceChildren(symbol,copy);
   tools.append(button);
 }
 const status=el('span',null,'muted');status.setAttribute('role','status');bar.append(pause,stop,resume,heal,presetButton,summary,offline,status);heading.after(bar);bar.after(tools);installEmergencyStop(bar);
 const reportCard=el('section',null,'workbench-card run-report-card');reportCard.hidden=true;reportCard.append(el('h2','本次运行结果'));const counts=el('p');reportCard.append(counts);const detail=el('button','查看账号结果／导出','btn');reportCard.append(detail);tools.after(reportCard);
 let current=null,busy=false,reportSignature='';
 const act=fn=>async()=>{if(busy||!current)return;const f=current;busy=true;render();try{const result=await fn(f);status.textContent=result?.message||'请求已提交，等待状态更新';}catch(e){status.textContent=e.message;}finally{busy=false;render();}};
 presetButton.onclick=async()=>{try{if(current)await openRunPresets(current,command);}catch(e){status.textContent=e.message;}};
 pause.onclick=act(f=>command(f,'controlRun',{id:f.id,action:f.admissionsPaused?'resumeAdmissions':'pauseAdmissions'}));
 heal.onclick=act(f=>command(f,'controlRun',{action:'healCurrent',id:f.id,batchNo:f.batchNo,activatedAt:f.batch.activatedAt}));
 stop.onclick=()=>document.getElementById('btn-fleet-stop').click();
 offline.onclick=act(async f=>{if(!confirm('仅在你已通过 LPM 确认本组相关账号全部下线、任务全部停止后使用。此操作结束本地轮换并保留记录，不发送下线指令，也不表示系统已复核离线。确认已经处理完成？'))return;await command(f,'confirmFleetOffline',{id:f.id,confirmed:true});});
 resume.onclick=()=>{if(current?.canResume)document.getElementById('btn-fleet-start').click();else document.getElementById('fleet-checkpoint-next').click();};
 function render(){const f=current,ended=!f||['done','stopped','error'].includes(f.state);presetButton.disabled=busy||ended;heal.disabled=busy||ended||!f?.batch?.activatedAt||!['tether','dispatch','onboard','candy','soak','prelogin'].includes(f.phase);pause.disabled=busy||ended;pause.textContent=f?.admissionsPaused?'继续上新号':'暂停上新号';pause.title='已启动任务继续计时与收队；暂停只阻止派发新的登录请求';stop.disabled=!f||f.state==='done'||f.state==='stopped'&&f.stopCleanup?.done;resume.disabled=busy||!(f?.canResume||f?.checkpoint?.ready);resume.textContent=f?.checkpoint?.individual?'继续未完成账号':'断点继续';summary.disabled=busy||!f;offline.hidden=!f||!(f.state==='error'||f.state==='stopped'&&!f.stopCleanup?.done);offline.disabled=busy;
 // Keep the emergency action available even when this group is idle.
 for(const button of [pause,presetButton])button.hidden=ended;
 stop.hidden=stop.disabled;
 resume.hidden=!(f?.canResume||f?.checkpoint?.ready);
 heal.hidden=ended||!f?.batch?.activatedAt;
 summary.hidden=!f;
 bar.dataset.idle=String(!f);
 if(!f)status.textContent='当前组空闲';
 else if(status.textContent==='当前组空闲')status.textContent='';
 const sig=JSON.stringify([f?.id,f?.state,f?.runSummary?.counts,f?.runSummary?.pending]);if(sig!==reportSignature){reportSignature=sig;reportCard.hidden=!f||!ended;if(f?.runSummary)counts.textContent=Object.entries(f.runSummary.counts).map(([k,v])=>`${outcomeLabels[k]??k} ${v}`).join(' · ')+` · 待执行 ${f.runSummary.pending}`;}
 }
 async function showReport(){
   if(!current)return;
   const fleet=current,groupId=fleet.group?.id||'default';
   const data=await command(fleet,'getRunReports');
   const reports=[data.current,...(data.history||[]).filter(r=>r.runId!==data.current?.runId)].filter(Boolean);
   const dialog=el('dialog',null,'pf-dialog report-dialog');
   dialog.setAttribute('aria-label','运行结果总结');
   const header=el('header',null,'report-heading'),close=el('button','关闭','btn');
   close.onclick=()=>dialog.close();header.append(el('h2','运行结果总结'),close);dialog.append(header);
   dialog.onclose=()=>dialog.remove();document.body.append(dialog);
   if(!reports.length){dialog.append(el('p','此工作组还没有可查看的运行记录。','report-note'));dialog.showModal();return;}
   const select=el('select'),filter=el('select');
   function field(label,control){const wrap=el('label',label);wrap.append(control);return wrap;}
   const controls=el('div',null,'report-controls');
   controls.append(field('运行记录',select),field('结果分类',filter));
   reports.forEach((r,i)=>select.append(new Option(new Date(r.startedAt).toLocaleString()+' · '+r.group+' · '+r.state,String(i))));
   filter.append(new Option('全部结果',''));
   for(const [key,label] of Object.entries(outcomeLabels))filter.append(new Option(label,key));
   const totals=el('p',null,'report-counts'),note=el('p',null,'report-note'),list=el('div',null,'report-rows');
   const footer=el('footer',null,'report-actions'),copy=el('button','复制筛选后的账号','btn'),download=el('button','导出完整总结','btn');
   const extract=el('button','提取未完成账号／补跑名单','btn primary'),feedback=el('span',null,'muted');
   feedback.setAttribute('role','status');footer.append(copy,download,extract,feedback);
   let page=0,rows=[];
   const pager=createPagination({label:'运行结果分页',buttonClass:'btn',onPage:next=>{page=next-1;drawPage();}});
   dialog.append(controls,totals,note,list,pager,footer);
   const selected=()=>reports[Number(select.value)||0];
   function drawPage(){
     const run=selected(),pages=Math.max(1,Math.ceil(rows.length/40));
     page=Math.min(page,pages-1);
     list.replaceChildren(...rows.slice(page*40,page*40+40).map(x=>{
       const line=el('article',null,'report-result');
       const info=el('div');
       info.append(el('strong',x.label),el('span',outcomeLabels[x.outcome]??x.outcome,'report-outcome'));
       info.append(el('small','共生第 '+(x.outerLoop??1)+' 轮 · 第 '+x.page+' 页'+(x.pageName?'（'+x.pageName+'）':'')+' · 页内第 '+x.loop+' 轮'));
       if(x.reason)info.append(el('p',x.reason));
       line.dataset.pfCid=String(x.cid);line.append(info,diagnosticButton({...fleet,id:run.runId},x.cid));return line;
     }));
     if(!rows.length)list.append(el('p','当前筛选没有账号记录。','report-note'));
     pager.update({page:page+1,pages,total:rows.length});copy.disabled=!rows.length;
   }
   function applyFilter(){
     const run=selected();page=0;feedback.textContent='';
     rows=(run.rows||[]).filter(r=>!filter.value||r.outcome===filter.value);
     totals.textContent=Object.entries(run.counts||{}).map(([k,n])=>(outcomeLabels[k]??k)+' '+n).concat('待执行 '+run.pending).join(' · ');
     note.textContent=[run.schemeVersion?run.schemeVersion.name+' v'+run.schemeVersion.revision+(run.schemeVersion.modified?'（已编辑草稿）':''):'',run.note,run.truncated?'部分较早明细已超过保留上限。':''].filter(Boolean).join(' · ');
     drawPage();
   }
   select.onchange=filter.onchange=applyFilter;
   copy.onclick=async()=>{try{await navigator.clipboard.writeText([...new Set(rows.map(r=>r.label))].join('\n'));feedback.textContent='已复制';}catch(e){feedback.textContent='复制失败：'+e.message;}};
   download.onclick=()=>downloadJSON('PokeFleet-run-'+Date.now()+'.json',selected());
   extract.onclick=()=>{const runId=selected().runId;dialog.close();openRosterDialog({initialTab:'followup',groupId,runId,onSelect:ids=>document.dispatchEvent(new CustomEvent('pokefleet:roster-select',{detail:ids}))});};
   applyFilter();dialog.showModal();
 }
 summary.onclick=detail.onclick=async()=>{try{await showReport();}catch(e){status.textContent=e.message;}};
 document.addEventListener('pokefleet:fleet',e=>{current=e.detail;render();});render();
}
export function diagnosticButton(f,cid){const b=el('button','导出诊断','btn');b.type='button';b.onclick=async()=>{b.disabled=true;try{await exportAccountDiagnostic(f,cid);b.textContent='已导出';}catch(e){b.textContent=e.message;}finally{b.disabled=false;}};return b;}
const queueStates=new Map();
export function rememberQueueState(host){const saved=host._queueState;if(!saved)return;const input=host.querySelector('input[type=search]');saved.focused=document.activeElement===input;saved.start=input?.selectionStart;saved.end=input?.selectionEnd;saved.scroll=host.querySelector('.runtime-queue-list')?.scrollTop??0;const pageInput=host.querySelector('.pf-page-input');saved.pageFocused=document.activeElement===pageInput;saved.pageDraft=pageInput?.value;saved.pageStart=pageInput?.selectionStart;saved.pageEnd=pageInput?.selectionEnd;}
export function queueView(host,f,send){
 const key=`${f.group?.id??'default'}:${f.refill?.key??f.id}`;
 const saved=queueStates.get(key)??{filter:'',search:'',page:0,open:true};queueStates.set(key,saved);host._queueState=saved;
 if(queueStates.size>12)queueStates.delete(queueStates.keys().next().value);
 const queue=f.refill?.queue??f.executionQueue??[];const pending=queue.reduce((n,r)=>n+(r.kind==='pending'?1:0),0);const fold=el('details');fold.open=saved.open;fold.ontoggle=()=>{saved.open=fold.open;};fold.append(el('summary','待执行 '+pending+' · 待重试 '+(queue.length-pending)));
 const filter=el('select');filter.setAttribute('aria-label','队列筛选');for(const [v,t]of [['','全部'],['pending','首次待执行'],['retry','待重试']]){const o=el('option',t);o.value=v;filter.append(o);}const search=el('input');search.type='search';search.placeholder='搜索账号 / CID';const list=el('div',null,'runtime-queue-list');let page=saved.page;filter.value=saved.filter;search.value=saved.search;const pager=createPagination({label:'待执行队列分页',buttonClass:'btn',onPage:next=>{page=next-1;draw();}});fold.append(filter,search,list,pager);host.append(fold);
 const draw=()=>{const keyword=accountSearchKey(search.value);const rows=queue.filter(r=>(!filter.value||r.kind===filter.value||filter.value==='retry'&&r.kind==='batchRetry')&&(!keyword||accountSearchKey(`${r.display} ${r.cid}`).includes(keyword)));page=Math.max(0,Math.min(page,Math.ceil(rows.length/20)-1));list.replaceChildren(...rows.slice(page*20,page*20+20).map(r=>{const line=el('div',null,'refill-action-row');line.dataset.pfCid=String(r.cid);line.append(el('span',`${r.display||r.cid} · ${r.kind==='batchRetry'?'整批重试':r.kind==='retry'?'待重试':'待执行'} · 第 ${r.attempt} 次${r.reason?' · '+r.reason:''}`));if(r.kind!=='pending')line.append(diagnosticButton(f,r.cid));if(r.kind==='retry'){const b=el('button','取消这次重试','btn');b.disabled=['done','stopped','error'].includes(f.state);b.onclick=()=>send(f,'cancelRetry',r.cid,b);line.append(b);}return line;}));pager.update({page:page+1,pages:Math.max(1,Math.ceil(rows.length/20)),total:rows.length});saved.page=page;saved.filter=filter.value;saved.search=search.value;};filter.onchange=search.oninput=()=>{page=0;draw();};const priorPage=page;draw();list.scrollTop=saved.scroll??0;if(saved.pageFocused&&page===priorPage){const pageInput=pager.querySelector('.pf-page-input');pageInput.value=saved.pageDraft??String(page+1);pageInput.focus({preventScroll:true});pageInput.setSelectionRange(saved.pageStart??pageInput.value.length,saved.pageEnd??pageInput.value.length);saved.pageFocused=false;}if(saved.focused){search.focus({preventScroll:true});search.setSelectionRange(saved.start??search.value.length,saved.end??search.value.length);saved.focused=false;}
}
