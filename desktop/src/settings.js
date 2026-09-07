import './renderer-adapter.js';
const platform=await pfDesktop.call('platform');
document.querySelector('#update-steps').innerHTML=platform.os==='darwin'
 ? '<li>结束当前任务并完成收队，从 PokeFleet 应用菜单选择退出。</li><li>打开新版 DMG，将 PokeFleet Desktop 拖入“应用程序”，选择“替换”。</li><li>从“应用程序”重新打开 PokeFleet，在本页核对版本号。不要一直从 DMG 内运行。</li>'
 : '<li>结束当前任务并完成收队，从应用菜单退出 PokeFleet。</li><li>运行新版安装器，安装到原来的位置，完成覆盖更新。</li><li>重新打开 PokeFleet，在本页核对版本号。</li>';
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
