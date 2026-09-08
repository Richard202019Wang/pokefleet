'use strict';
const {AppUpdater}=require('electron-updater/out/AppUpdater');
// Use the pinned updater's provider, cache, progress, cancellation and SHA-512
// verification, but never stage an unsigned app through Squirrel.Mac.
class DmgUpdater extends AppUpdater{
 constructor(options,app,arch=process.arch){super(options,app);this.arch=arch;}
 createProviderRuntimeOptions(){return {...super.createProviderRuntimeOptions(),platform:'darwin'};}
 doDownloadUpdate(downloadUpdateOptions){
  const {provider}=downloadUpdateOptions.updateInfoAndProvider;
  const candidates=provider.resolveFiles(downloadUpdateOptions.updateInfoAndProvider.info).filter(file=>file.url.pathname.toLowerCase().endsWith('.dmg'));
  const matches=candidates.filter(file=>this.arch==='arm64'?/arm64/i.test(file.url.pathname):!/arm64/i.test(file.url.pathname));
  if(matches.length!==1)throw new Error(`更新清单缺少或包含重复的 ${this.arch} DMG 安装包`);
  const fileInfo=matches[0];
  if(!fileInfo.info.sha512||fileInfo.packageInfo)throw new Error('DMG 更新清单缺少 SHA-512 校验信息');
  return this.executeDownload({fileExtension:'dmg',fileInfo,downloadUpdateOptions,
   task:(destination,options)=>this.httpExecutor.download(fileInfo.url,destination,options),
   done:async event=>{this.dmgPath=event.downloadedFile;this.dispatchUpdateDownloaded(event);}});
 }
 quitAndInstall(){throw new Error('此 Mac 版本请打开 DMG 后手动替换应用。');}
}
module.exports={DmgUpdater};
