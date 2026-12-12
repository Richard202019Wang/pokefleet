import {MANUAL_RENAME_CONFIRMATIONS} from '../lib/rename_names.js';
import {createPagination} from '../ui/pagination.js';
import '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {preserveView} from '../inventory/preserve-view.js';
import {selectRotationAccounts,lookupRotationAccounts,rotationSearchIndex,rotationSelectionFromSaved} from '../lib/account_selection.js';
async function downloadText(filename,text,mime='text/plain'){if(globalThis.pfDesktop&&mime==='application/json')return pfDesktop.call('files.saveDiagnostic',{filename,text});const url=URL.createObjectURL(new Blob([text],{type:mime}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const labels={running:'改名中',paused:'已暂停',done:'已结束',review:'待核对',success:'成功',failed:'失败',skipped:'跳过',queued:'待处理',checking:'待核对'};
let data=null,draft=null,current=null,selectedIds=[],working=false,previewPage=0,resultPage=0,resultIdentity=null,lastRows='',lastEvents='';
let pane='settings',paneChosen=false,selectionVersion=0;
function showPane(name){
 pane=name;const setup=name==='settings';
 $('rename-settings').hidden=!setup;$('rename-records').hidden=setup;
 $('preview-box').hidden=!setup||!draft;
 $('rename-setup-tab').setAttribute('aria-pressed',String(setup));$('rename-results-tab').setAttribute('aria-pressed',String(!setup));
}
$('rename-setup-tab').onclick=()=>{paneChosen=true;showPane('settings');};
$('rename-results-tab').onclick=()=>{paneChosen=true;showPane('records');};
if(new URLSearchParams(globalThis.location?.search).get('overview')==='records')$('rename-results-tab').click();
async function send(cmd,args={},timeoutMs=300000){
 let timer;try{const r=await Promise.race([chrome.runtime.sendMessage({cmd,...args}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('等待引擎响应超时（'+cmd+'）。预览未确认，请重试；执行中的改名请先核对结果。')),timeoutMs);})]);if(!r?.ok)throw Error(r?.error||'引擎返回了空响应');return r.data;}finally{clearTimeout(timer);}
}
const previewLogKey='pokefleet_rename_page_log';let pageLog=[];
try{pageLog=JSON.parse(sessionStorage.getItem(previewLogKey)||'[]');if(!Array.isArray(pageLog))pageLog=[];}catch{}
function renderPageLog(){$('preview-log').replaceChildren(...pageLog.map(e=>node('p',e)));}
function note(message){pageLog.unshift(new Date().toLocaleTimeString()+' · '+message);pageLog=pageLog.slice(0,40);renderPageLog();try{sessionStorage.setItem(previewLogKey,JSON.stringify(pageLog));}catch{}}
renderPageLog();
function reportError(error,{scroll=true}={}){const message=error?.message||String(error);$('error').textContent=message;$('action-status').textContent='操作未完成，请查看下面的错误。';$('preview-log-box').open=true;note('失败：'+message);if(scroll)$('error').scrollIntoView({block:'center'});}
window.addEventListener('error',e=>reportError(e.error||e.message));
window.addEventListener('unhandledrejection',e=>reportError(e.reason));
function settings(){return {mode:$('pool').value,from:Number($('from').value),to:Number($('to').value),order:$('order').value,text:$('names').value,field:'auto',skipMissing:$('skip').checked,selectedIds};}
function options(){return {nameMode:$('name-mode').value,concurrency:Number($('rename-concurrency').value),attempts:Number($('attempts').value),nameLayout:$('name-layout').value,letterStyle:$('letter-style').value,featureSource:$('feature-source').value.trim(),prefixes:$('name-mode').value!=='random'&&$('prefix-mode').value==='custom'?$('prefixes').value:''};}
function discardPreview(id){
 if(id)void send('renameCancelPreview',{draftId:id}).catch(e=>note('清理旧预览失败，生成新预览会替换旧预览。'+e.message));
}
function invalidate(){selectionVersion++;discardPreview(draft?.id);draft=null;$('preview-box').hidden=true;renderSelection();}
function renderSelection(){
 const random=$('name-mode').value==='random';for(const el of document.querySelectorAll('[data-numbered-rule]'))el.hidden=random;$('random-name-help').hidden=!random;
 $('names-box').hidden=$('pool').value!=='names';$('prefix-box').hidden=random||$('prefix-mode').value!=='custom';
 $('from').disabled=$('to').disabled=$('pool').value!=='range';
 if(!data)return;
 try{const rows=selectRotationAccounts(settings(),data.credentials,data.protectedIds);$('selection-info').textContent=`完整列表 ${data.credentials.length} 个 · 已选 ${rows.length} 个 · #${rows[0].ordinal} → #${rows.at(-1).ordinal}（保留账号自动排除）`;}catch(e){$('selection-info').textContent=e.message;}
}
async function action(fn,label='正在处理操作'){
 if(working){$('action-status').textContent='当前操作仍在进行，请等待下方计时结束。';return;}
 working=true;$('error').textContent='';const started=Date.now();note(label);
 const update=()=>{$('action-status').textContent=label+' · 已等待 '+Math.floor((Date.now()-started)/1000)+' 秒';};update();
 $('preview').textContent='处理中…';renderResults();const timer=setInterval(update,1000);
 try{await fn();$('action-status').textContent=current?.state==='running'?'改名正在后台执行，请在下方查看进度。':current?.state==='paused'?'改名已暂停，点击“继续改名”处理剩余账号。':current?.state==='review'?'后续改名已暂停，仍有结果或会话待核对，请查看下方原因。':label.replace(/^正在/,'')+'完成';note(label+'：完成');}
 catch(e){reportError(e);}finally{clearInterval(timer);working=false;$('preview').textContent='生成改名预览';renderResults();}
}
async function refreshAccounts(){data=await send('renameAccounts',{},45000);const manual=MANUAL_RENAME_CONFIRMATIONS.filter(r=>data.credentials.some(c=>Number(c.id)===r.cid&&c.auth_username===r.username));
 $('manual-rename-note').hidden=!manual.length;
 $('manual-rename-note').textContent=manual.map(r=>'已确认排除改名 · CID '+r.cid+' · '+r.username+' · '+r.beforeName+' → '+r.currentName).join('，');
 accountIndex=rotationSearchIndex(data.credentials);searchAccounts();selectedIds=rotationSelectionFromSaved(data.saved).selectedIds;renderSelection();}
function renderPreview(){const rows=draft.rows;$('preview-box').hidden=false;$('preview-summary').textContent=`${draft.options?.nameMode==='random'?'完全随机名字':'保留数字编号'} · ${rows.length} 个账号，${rows.filter(r=>r.status==='queued').length} 个可执行。确认后会修改游戏内名字；已有改名记录将在下方替换为新批次。`;$('preview-rows').replaceChildren();
 $('preview-page').textContent=`第 ${previewPage+1} / ${Math.max(1,Math.ceil(rows.length/100))} 页 · 每页最多 100 个`;$('preview-prev').disabled=previewPage===0;$('preview-next').disabled=(previewPage+1)*100>=rows.length;
 for(const r of rows.slice(previewPage*100,(previewPage+1)*100)){const tr=node('tr');tr.dataset.pfCid=r.cid;for(const v of [`#${r.ordinal} / ${r.cid}`,r.username,r.candidates[0]||r.currentName||'—',r.message||`${r.candidates.length} 个`])tr.append(node('td',v));$('preview-rows').append(tr);}
 $('start').disabled=!rows.some(r=>r.status==='queued');$('preview-box').scrollIntoView({block:'start'});$('preview-box').focus({preventScroll:true});
}
function renderResults(){return preserveView($('rename-records'),renderResultsContent);}
function renderResultsContent(){
 const q=current,active=['running','review'].includes(q?.state);$('cancel-preview').disabled=working;$('preview').disabled=working||!data||active;$('start').disabled=working||!draft||active||!draft?.rows.some(r=>r.status==='queued');
 $('stop').disabled=!q||q.state==='done'||q.state==='paused';$('resume').disabled=working||!q||!(q.state==='paused'||q.state==='done'&&q.rows.some(r=>r.status==='failed'));$('resume').textContent=q?.state==='done'?'重试失败账号':'继续改名';$('reconcile').disabled=!q||q.state==='running';$('ack').hidden=!q?.pending||q.state==='running';$('report').disabled=!q;
 $('archive').disabled=working||!q;$('diagnostic').disabled=working;
 $('blockers').replaceChildren(...(q?.blockers||[]).map(b=>node('p',b.account+'：'+b.message)));
 if(!q){
  resultIdentity=null;lastRows=lastEvents='';resultPage=0;
  $('result-page').textContent='暂无记录';$('result-prev').disabled=$('result-next').disabled=true;
  $('progress').textContent='没有进行中的改名批次';$('result-rows').replaceChildren();$('events').replaceChildren();return;}
 const counts={};for(const r of q.rows)counts[r.status]=(counts[r.status]||0)+1;
 $('progress').textContent=`${labels[q.state]||q.state} · ${q.rows.length} 个账号 · ${q.concurrentAccounts>1?`并发 ${q.concurrentAccounts}`:'串行'} · 成功 ${counts.success||0} · 失败 ${counts.failed||0} · 跳过 ${counts.skipped||0} · ${q.message||''}`;
 if(q.id!==resultIdentity){resultIdentity=q.id;resultPage=0;lastRows=lastEvents='';}
 const query=accountSearchKey($('result-search').value);
 const rows=q.rows.filter(r=>($('filter').value==='all'||r.status===$('filter').value)&&(!query||[r.cid,r.username,r.label,r.beforeName,r.currentName].some(v=>accountSearchKey(v).includes(query))));
 resultPage=Math.min(resultPage,Math.max(0,Math.ceil(rows.length/100)-1));
 $('result-page').textContent=`第 ${resultPage+1} / ${Math.max(1,Math.ceil(rows.length/100))} 页 · ${rows.length} 个账号`;
 $('result-prev').disabled=resultPage===0;$('result-next').disabled=(resultPage+1)*100>=rows.length;
 const visible=rows.slice(resultPage*100,(resultPage+1)*100),signature=JSON.stringify(visible);
 if(signature!==lastRows){lastRows=signature;const fragment=document.createDocumentFragment();
  for(const r of visible){const tr=node('tr');tr.dataset.pfCid=r.cid;tr.dataset.state=r.status;tr.dataset.viewKey='rename-'+r.cid;for(const v of [r.cid+(r.label?' · '+r.label:''),r.username,r.beforeName||(r.status==='success'?'旧版本未记录':'尚未读取'),r.status==='success'||r.previouslyRenamed?r.currentName:'尚未确认',labels[r.status]||r.status,r.message])tr.append(node('td',v));fragment.append(tr);}$('result-rows').replaceChildren(fragment);
 }
 const eventsKey=JSON.stringify(q.events);if(eventsKey!==lastEvents){lastEvents=eventsKey;$('events').replaceChildren(...q.events.map(e=>{const p=node('p',`${new Date(e.at).toLocaleTimeString()} · CID ${e.cid} · ${e.message}`);p.dataset.viewKey='rename-event-'+e.at+'-'+e.cid+'-'+e.message;return p;}));}

}
async function refreshArchives(){const list=await send('renameArchives');$('archives').replaceChildren(...list.map(a=>{const box=node('div'),button=node('button','导出归档诊断');box.append(node('p',new Date(a.at).toLocaleString()+' · 成功 '+a.success+' · 结果未确认 '+a.unresolved.length+(a.unresolved.length?'：'+a.unresolved.map(r=>r.username||r.label).join('、'):'')),button);button.onclick=()=>action(async()=>{const d=await send('renameDiagnostic',{archiveId:a.id});await downloadText('pokefleet-rename-archive-diagnostic.json',JSON.stringify(d,null,2),'application/json');});return box;}));}
async function refreshStatus(){current=await send('renameStatus',{},15000);renderResults();}
$('archive').onclick=()=>action(async()=>{if(!confirm('结束本批次，成功记录保留，未核对账号隔离且不会再次改名。软件会清理自己建立的会话；若有上线结果不明，请先在 LPM 确认账号离线。确认结束？'))return;await send('renameArchive',{acknowledgeOffline:true});await refreshStatus();await refreshArchives();},'正在结束并归档批次');
for(const id of ['pool','from','to','order','names','skip','name-mode','attempts','prefix-mode','prefixes','rename-concurrency','name-layout','letter-style','feature-source'])$(id).addEventListener('input',invalidate);
$('refresh').onclick=()=>action(async()=>{invalidate();await refreshAccounts();});
$('reuse').onclick=()=>{if(!data)return;const s=rotationSelectionFromSaved(data.saved);for(const [id,key]of [['pool','mode'],['from','from'],['to','to'],['names','text'],['order','order']])$(id).value=s[key];$('skip').checked=s.skipMissing;selectedIds=s.selectedIds;invalidate();};
let accountIndex=[],searchHits=[],searchPage=1;
const searchPager=createPagination({label:'改名账号搜索分页',onPage:p=>{searchPage=p;renderHits();}});
$('hits').before(searchPager);
function searchAccounts(){
 searchHits=$('search').value.trim()&&data?lookupRotationAccounts(data.credentials,$('search').value,accountIndex):[];
 searchPage=1;renderHits();
}
function renderHits(){
 $('hits').replaceChildren();searchPager.hidden=!$('search').value.trim();
 searchPager.update({page:searchPage,pages:Math.ceil(searchHits.length/30),total:searchHits.length});
 for(const c of searchHits.slice((searchPage-1)*30,searchPage*30)){const line=node('div');line.dataset.pfCid=c.id;line.append(node('span',`#${c.ordinal} · CID ${c.id} · ${c.label||c.auth_username} `));for(const [label,which] of [['设为起始','from'],['设为结束','to'],['只选此号','both']]){const b=node('button',label);b.onclick=()=>{$('pool').value='range';if(which==='both')$('from').value=$('to').value=c.ordinal;else $(which).value=c.ordinal;invalidate();};line.append(b);}$('hits').append(line);}
}
$('search').oninput=searchAccounts;searchAccounts();
$('cancel-preview').onclick=()=>{invalidate();$('action-status').textContent='已取消预览，候选名字未占用。';$('preview').focus();};
$('preview').onclick=()=>action(async()=>{discardPreview(draft?.id);draft=null;previewPage=0;$('preview-box').hidden=true;const version=selectionVersion,selection=settings(),opts=options();const count=selectRotationAccounts(selection,data.credentials,data.protectedIds).length;note(`生成 ${count} 个账号的候选名字，每号最多 ${opts.attempts} 个；使用已加载列表，无需重新请求账号`);const next=await send('renamePreview',{selection,options:opts,snapshotId:data.snapshotId},45000);
 if(version!==selectionVersion){discardPreview(next.id);throw Error('生成预览期间修改了账号或命名规则，请按新设置重新预览。');}
 draft=next;if(pane==='settings')renderPreview();else{discardPreview(next.id);$('preview-box').hidden=true;draft=null;}},'正在生成改名预览');
$('preview-prev').onclick=()=>{if(previewPage>0){previewPage--;renderPreview();}};
$('preview-next').onclick=()=>{if(draft&&(previewPage+1)*100<draft.rows.length){previewPage++;renderPreview();}};
$('start').onclick=()=>action(async()=>{if(!draft||pane!=='settings')throw Error('请重新预览');current=await send('renameStart',{draftId:draft.id});draft=null;showPane('records');renderResults();$('rename-records').scrollIntoView({block:'start'});},'正在启动改名批次');
$('stop').onclick=()=>action(async()=>{current=await send('renameStop');},'正在暂停：等待当前请求核对并清理会话');$('resume').onclick=()=>action(async()=>{current=await send('renameResume');},'正在继续剩余账号');$('reconcile').onclick=()=>action(async()=>{current=await send('renameReconcile');},'正在核对改名结果');
$('ack').onclick=()=>action(async()=>{if(confirm('仅在你已到 LPM 确认该账号没有改名后使用。此操作跳过该号，不再次提交改名。'))await send('renameReconcile',{acknowledgeUnchanged:true});});
$('filter').onchange=$('result-search').oninput=()=>{resultPage=0;renderResults();};
$('result-prev').onclick=()=>{resultPage=Math.max(0,resultPage-1);renderResults();};$('result-next').onclick=()=>{resultPage++;renderResults();};
const csv=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
$('export').onclick=()=>action(async()=>{const r=await send('exportProfileCsv');await downloadText(r.filename,r.content,'text/csv;charset=utf-8');});
$('diagnostic').onclick=()=>action(async()=>{const d=await send('renameDiagnostic');await downloadText('pokefleet-rename-diagnostic.json',JSON.stringify(d,null,2),'application/json');},'正在导出异常诊断');
$('report').onclick=()=>action(async()=>{if(!current)return;const rows=[['CID','LPM 标签','登录账号','改名前','改名后 / 保留名字','结果','原因'],...current.rows.map(r=>[r.cid,r.label||'',r.username,r.beforeName||(r.status==='success'?'旧版本未记录':''),r.status==='success'||r.previouslyRenamed?r.currentName:'',labels[r.status],r.message])];await downloadText('pokefleet-rename-results.csv','\uFEFF'+rows.map(r=>r.map(csv).join(',')).join('\r\n'),'text/csv;charset=utf-8');});
await action(async()=>{await refreshAccounts();await refreshStatus();if(!paneChosen&&['running','review','paused'].includes(current?.state))showPane('records');await refreshArchives();},'正在读取账号与改名状态');
let polling=false;
async function pollVisible(){
 if(document.hidden||working||polling)return;polling=true;
 try{await refreshStatus();}catch(e){reportError(e,{scroll:false});}finally{polling=false;}
}
setInterval(pollVisible,2500);document.addEventListener('visibilitychange',()=>{if(!document.hidden)void pollVisible();});
