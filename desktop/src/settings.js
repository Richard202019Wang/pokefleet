import './renderer-adapter.js';
function showUpdate(s){
 document.querySelector('#update-state').textContent=s.message+(s.phase==='downloading'?` ${(Number(s.percent)||0).toFixed(1)}%`:'');
 document.querySelector('#update-hint').textContent=s.installHint;
 document.querySelector('#update-checked').textContent=s.lastCheckedAt?`最近检查：${new Date(s.lastCheckedAt).toLocaleString()}`:'';
 const progress=document.querySelector('#update-progress');progress.hidden=s.phase!=='downloading';progress.value=Number(s.percent)||0;
 const check=document.querySelector('#update-check');check.disabled=!s.enabled||s.busy||['downloaded','installing'].includes(s.phase);
 const download=document.querySelector('#update-download');download.hidden=!s.version||!['available','error'].includes(s.phase);download.disabled=!s.canDownload||s.busy;
 const install=document.querySelector('#update-install');install.hidden=s.manualInstall||!['downloaded','installing'].includes(s.phase);install.disabled=s.busy||s.phase==='installing';
 const open=document.querySelector('#update-open');open.hidden=!s.manualInstall||s.phase!=='downloaded';open.disabled=s.busy;
}
pfDesktop.on.addListener(event=>{if(event.type==='update')showUpdate(event.state);});
for(const name of ['check','download','install','open'])document.querySelector('#update-'+name).addEventListener('click',async e=>{
 e.currentTarget.disabled=true;
 try{showUpdate(await pfDesktop.call('update.'+name));}catch(error){showUpdate(await pfDesktop.call('update.status'));document.querySelector('#update-state').textContent=error.message;}
});
showUpdate(await pfDesktop.call('update.status'));
async function refresh(){const s=await pfDesktop.call('desktop.status');
 document.querySelector('#status').textContent=`Desktop ${s.version} · Core ${s.core} · ${s.ready?'引擎就绪':'引擎启动中'}`;
 document.querySelector('#installed-version').textContent=`Desktop ${s.version} · 插件核心 ${s.core}`;
 document.querySelector('#identity').textContent=`LPM 空间：${s.identity||'首次登录后绑定'}`;
 document.querySelector('#data-path').textContent=`本机数据目录：${s.dataPath}`;
 document.querySelector('#backup-state').textContent=s.backup.directory?`自动文件备份已开启 · 最近成功：${s.backup.lastSuccessAt?new Date(s.backup.lastSuccessAt).toLocaleString():'尚未备份'}${s.backup.lastError?' · 上次失败：'+s.backup.lastError:''}`:'尚未选择自动备份目录';
 document.querySelector('#backup-path').textContent=s.backupFolder?`备份目录：${s.backupFolder}`:'';
 document.querySelector('#google-state').textContent=s.hasGoogleSecret?'客户端 secret 已加密保存':'尚未保存客户端 secret（如客户端配置未提供可留空）';}
function action(id,fn){document.querySelector('#'+id).addEventListener('click',async e=>{const b=e.currentTarget;b.disabled=true;document.querySelector('#message').textContent='处理中…';
 try{const r=await fn();document.querySelector('#message').textContent=r===false?'已取消':typeof r==='string'?r:'已完成';await refresh();}catch(e){document.querySelector('#message').textContent=e.message;}finally{b.disabled=false;}});}
action('import',async()=>{const r=await pfDesktop.call('settings.import');return r===false?false:`已导入 ${r.count} 类配置；预约已关闭，请核对后启用。`;});
action('export',()=>pfDesktop.call('settings.export'));action('folder',()=>pfDesktop.call('backup.choose'));action('backup-off',()=>pfDesktop.call('backup.disable'));
action('backup-all',async()=>{const r=await chrome.runtime.sendMessage({cmd:'desktopBackupAll'});if(!r.ok)throw new Error(r.error);return `已备份 ${r.data.count} 个账号`;});
action('save-secret',async()=>{await pfDesktop.call('google.secret',{value:document.querySelector('#google-secret').value.trim()});document.querySelector('#google-secret').value='';return '已保存，请在仓库连接 Google Drive';});
await refresh();setInterval(()=>refresh().catch(()=>{}),15000);
