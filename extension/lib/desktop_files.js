// Native capabilities are exposed only by the desktop preload. Browser builds
// continue to use their existing File System Access / file-input paths.
export async function desktopRestoreDirectory(replace){
 const chosen=await pfDesktop.call('files.restoreChoose');if(!chosen)return null;
 const result={restored:0,skipped:0,failed:0};
 try{for(const name of chosen.names){try{const snapshot=await pfDesktop.call('files.restoreRead',{id:chosen.id,name});const changed=await replace(snapshot,{onlyNewer:true});result[changed?'restored':'skipped']++;}catch{result.failed++;}}}
 finally{await pfDesktop.call('files.restoreRelease',{id:chosen.id});}return result;
}
export async function desktopArchiveWriter(name){
 const selected=await pfDesktop.call('files.archiveChoose',{name});if(!selected)throw new DOMException('已取消','AbortError');
 return {name:selected.name,writer:{write:bytes=>pfDesktop.call('files.archiveWrite',{id:selected.id,bytes}),close:()=>pfDesktop.call('files.archiveFinish',{id:selected.id}),abort:()=>pfDesktop.call('files.archiveFinish',{id:selected.id,abort:true})}};
}
