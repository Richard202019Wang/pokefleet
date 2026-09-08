import './renderer-adapter.js';
const heartbeat=setInterval(()=>pfDesktop.call('engine.heartbeat').catch(()=>{}),5000);
await pfDesktop.call('engine.heartbeat');
await import('../core/background.js');
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
 if(message.cmd!=='desktopBackupAll'||sender.url?.split(/[?#]/)[0]!==location.protocol+'//'+location.host+'/desktop.html')return false;
 import('../core/lib/inventory_db.js').then(m=>m.backupAll()).then(count=>respond({ok:true,data:{count}}),e=>respond({ok:false,error:e.message}));return true;
});
await pfDesktop.ready();
