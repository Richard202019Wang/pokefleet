import './renderer-adapter.js';
await import('../core/background.js');
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
 if(message.cmd!=='desktopBackupAll'||sender.url!=='app://pokefleet/desktop.html')return false;
 import('../core/lib/inventory_db.js').then(m=>m.backupAll()).then(count=>respond({ok:true,data:{count}}),e=>respond({ok:false,error:e.message}));return true;
});
await pfDesktop.ready();
