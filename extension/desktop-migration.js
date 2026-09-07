import {PORTABLE_KEYS,exportPortableSettings} from './lib/portable_settings.js';
document.querySelector('#export').addEventListener('click',async()=>{
 try{const fleet=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
  if(fleet&&(['running','waiting'].includes(fleet.state)||(fleet.state==='stopped'&&!fleet.teardownDone)))throw new Error('请先停止轮换并完成收队后导出');
  const body=exportPortableSettings(await chrome.storage.local.get(PORTABLE_KEYS));
  const url=URL.createObjectURL(new Blob([JSON.stringify(body)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='PokeFleetSettings.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
  document.querySelector('#result').textContent='配置已导出。仓库数据请另外导出原有备份 ZIP。';
 }catch(e){document.querySelector('#result').textContent=e.message;}
});
