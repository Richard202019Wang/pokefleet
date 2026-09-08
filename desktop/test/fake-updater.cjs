'use strict';
const {EventEmitter}=require('node:events');
// Loaded only behind !app.isPackaged && POKEFLEET_TEST_MODE. Never installed.
module.exports=class extends EventEmitter{
 async checkForUpdates(){this.emit('update-available',{version:'0.99.0'});return {};}
 async downloadUpdate(){this.emit('download-progress',{percent:50});await new Promise(r=>setTimeout(r,200));this.emit('update-downloaded',{version:'0.99.0'});return ['test-only'];}
 quitAndInstall(){this.installs=(this.installs||0)+1;this.emit('error',new Error('QA installer failure: app must remain usable'));}
};
