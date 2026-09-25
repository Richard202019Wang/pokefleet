import {selectRotationAccounts,lookupRotationAccounts,rotationSelectionFromSaved} from '../lib/account_selection.js';
function downloadText(filename,text,mime='text/plain'){const url=URL.createObjectURL(new Blob([text],{type:mime}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const labels={running:'改名中',paused:'已暂停',done:'已结束',review:'待核对',success:'成功',failed:'失败',skipped:'跳过',queued:'待处理',checking:'待核对'};
let data=null,draft=null,current=null,selectedIds=[],working=false;
async function send(cmd,args={}){const r=await chrome.runtime.sendMessage({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;}
function settings(){return {mode:$('pool').value,from:Number($('from').value),to:Number($('to').value),order:$('order').value,text:$('names').value,field:'auto',skipMissing:$('skip').checked,selectedIds};}
function options(){return {attempts:Number($('attempts').value),prefixes:$('prefix-mode').value==='custom'?$('prefixes').value:''};}
function invalidate(){draft=null;$('preview-box').hidden=true;renderSelection();}
function renderSelection(){
 $('names-box').hidden=$('pool').value!=='names';$('prefix-box').hidden=$('prefix-mode').value!=='custom';
 $('from').disabled=$('to').disabled=$('pool').value!=='range';
 if(!data)return;
 try{const rows=selectRotationAccounts(settings(),data.credentials,data.protectedIds);$('selection-info').textContent=`完整列表 ${data.credentials.length} 个 · 已选 ${rows.length} 个 · #${rows[0].ordinal} → #${rows.at(-1).ordinal}（保留账号自动排除）`;}catch(e){$('selection-info').textContent=e.message;}
}
async function action(fn){if(working)return;working=true;$('error').textContent='';try{await fn();}catch(e){$('error').textContent=e.message;}finally{working=false;await refreshStatus().catch(()=>{});}}
async function refreshAccounts(){data=await send('renameAccounts');selectedIds=rotationSelectionFromSaved(data.saved).selectedIds;renderSelection();}
function renderPreview(){const rows=draft.rows;$('preview-box').hidden=false;$('preview-summary').textContent=`${rows.length} 个账号，${rows.filter(r=>r.status==='queued').length} 个可执行。确认后会修改游戏内名字；已有改名记录将在下方替换为新批次。`;$('preview-rows').replaceChildren();
 for(const r of rows){const tr=node('tr');for(const v of [`#${r.ordinal} / ${r.cid}`,r.username,r.candidates[0]||'—',r.message||`${r.candidates.length} 个`])tr.append(node('td',v));$('preview-rows').append(tr);}
 $('start').disabled=!rows.some(r=>r.status==='queued');
}
function renderResults(){
 const q=current,active=['running','review'].includes(q?.state);$('preview').disabled=!data||active;$('start').disabled=!draft||active;
 $('stop').disabled=!q||q.state==='done'||q.state==='paused';$('resume').disabled=!q||q.state!=='paused';$('reconcile').disabled=!q||q.state==='running';$('ack').hidden=!q?.pending||q.state==='running';$('report').disabled=!q;
 if(!q)return;
 const counts={};for(const r of q.rows)counts[r.status]=(counts[r.status]||0)+1;
 $('progress').textContent=`${labels[q.state]||q.state} · ${q.rows.length} 个账号 · 成功 ${counts.success||0} · 失败 ${counts.failed||0} · 跳过 ${counts.skipped||0} · ${q.message||''}`;
 $('result-rows').replaceChildren();const query=$('result-search').value.trim().toLowerCase();
 for(const r of q.rows.filter(r=>($('filter').value==='all'||r.status===$('filter').value)&&(!query||[r.cid,r.username,r.currentName].some(v=>String(v||'').toLowerCase().includes(query))))){
  const tr=node('tr');for(const v of [r.cid,r.username,r.currentName||'尚未读取',labels[r.status]||r.status,r.message])tr.append(node('td',v));$('result-rows').append(tr);
 }
 $('events').replaceChildren(...q.events.map(e=>node('p',`${new Date(e.at).toLocaleTimeString()} · CID ${e.cid} · ${e.message}`)));
}
async function refreshStatus(){current=await send('renameStatus');renderResults();}
for(const id of ['pool','from','to','order','names','skip','attempts','prefix-mode','prefixes'])$(id).addEventListener('input',invalidate);
$('refresh').onclick=()=>action(async()=>{invalidate();await refreshAccounts();});
$('reuse').onclick=()=>{if(!data)return;const s=rotationSelectionFromSaved(data.saved);for(const [id,key]of [['pool','mode'],['from','from'],['to','to'],['names','text'],['order','order']])$(id).value=s[key];$('skip').checked=s.skipMissing;selectedIds=s.selectedIds;invalidate();};
$('search').oninput=()=>{$('hits').replaceChildren();if(!data)return;for(const c of lookupRotationAccounts(data.credentials,$('search').value).slice(0,30)){const line=node('div',`#${c.ordinal} · CID ${c.id} · ${c.label||c.auth_username} `);for(const [label,which] of [['设为起始','from'],['设为结束','to'],['只选此号','both']]){const b=node('button',label);b.onclick=()=>{$('pool').value='range';if(which==='both')$('from').value=$('to').value=c.ordinal;else $(which).value=c.ordinal;invalidate();};line.append(b);}$('hits').append(line);}};
$('preview').onclick=()=>action(async()=>{draft=await send('renamePreview',{selection:settings(),options:options()});renderPreview();});
$('start').onclick=()=>action(async()=>{if(!draft)throw Error('请重新预览');current=await send('renameStart',{draftId:draft.id});draft=null;$('preview-box').hidden=true;});
$('stop').onclick=()=>action(()=>send('renameStop'));$('resume').onclick=()=>action(()=>send('renameResume'));$('reconcile').onclick=()=>action(()=>send('renameReconcile'));
$('ack').onclick=()=>action(async()=>{if(confirm('仅在你已到 LPM 确认该账号没有改名后使用。此操作跳过该号，不再次提交改名。'))await send('renameReconcile',{acknowledgeUnchanged:true});});
$('filter').onchange=$('result-search').oninput=renderResults;
const csv=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
$('export').onclick=()=>action(async()=>{const r=await send('exportProfileCsv');await downloadText(r.filename,r.content,'text/csv;charset=utf-8');});
$('report').onclick=()=>action(async()=>{if(!current)return;const rows=[['CID','登录账号','当前游戏名字','结果','原因'],...current.rows.map(r=>[r.cid,r.username,r.currentName||'',labels[r.status],r.message])];await downloadText('pokefleet-rename-results.csv','\uFEFF'+rows.map(r=>r.map(csv).join(',')).join('\r\n'),'text/csv;charset=utf-8');});
await action(async()=>{await refreshAccounts();await refreshStatus();});
setInterval(()=>{if(!working)void refreshStatus().catch(e=>{$('error').textContent=e.message;});},2500);
