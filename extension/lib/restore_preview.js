import {validateInventoryBackup} from './inventory_backup_format.js';

export function restorePreview(accounts) {
  const known=new Map(accounts.map(a=>[String(a.credentialId),a]));
  const counts={added:0,updated:0,skipped:0};
  function inspect(snapshot) {
    validateInventoryBackup(snapshot);
    const incoming=snapshot.account, id=String(incoming.credentialId),prior=known.get(id);
    const full=Number(incoming.capturedAt),items=Number(incoming.itemsUpdatedAt??full);
    const oldFull=Number(prior?.capturedAt??0),oldItems=Number(prior?.itemsUpdatedAt??oldFull);
    if(prior&&oldFull>=full&&oldItems>=items){counts.skipped++;return false;}
    counts[prior?'updated':'added']++;
    known.set(id,{capturedAt:Math.max(full,oldFull),itemsUpdatedAt:Math.max(items,oldItems)});
    return true;
  }
  return {counts,inspect};
}
export function confirmRestore({added,updated,skipped},failed=0,estimated=false) {
  return window.confirm((estimated?'按云端索引估算':'恢复预览')+' · 新增 '+added+' 个账号，更新 '+updated+' 个，跳过 '+skipped+' 个，'+(estimated?'需下载核对 ':'无效 ')+failed+' 个。继续恢复？');
}
