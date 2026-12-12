// These are workspace-wide maxima, not a guarantee that every account was
// refreshed. Per-account timestamps and warnings remain in the warehouse.
function stamp(raw, now) {
  const date = new Date(Number(raw));
  if (!(raw > 0) || !Number.isFinite(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  const year = date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + '/';
  const day = date.toDateString() === now.toDateString() ? '' :
    year + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ';
  return day + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function inventoryStatusText(status, now = new Date()) {
  const {paused, enabled, currentId, currentManual, manualPending = 0, pending = 0, waiting,
    completed = 0, failed = 0, lastPokemonAt, lastItemsAt} = status;
  const parts = [];
  if (paused || enabled === false) parts.push(paused ? '自动采集已暂停' : '自动采集已关闭');
  if (currentId != null) parts.push((currentManual ? '手动刷新 ' : paused ? '正在结束 ' : '正在采集 ') + 'CID ' + currentId);
  else if (waiting && pending) parts.push('等待任务或服务恢复');
  else if (!parts.length && !pending) parts.push('采集空闲');
  const queued = Math.max(0, (paused ? manualPending : pending) - (currentId != null && (!paused || currentManual) ? 1 : 0));
  if (queued) parts.push((paused ? '手动待采 ' : '待采 ') + queued);
  if (completed || failed) parts.push('累计成功 ' + completed + ' 次，失败 ' + failed + ' 次');
  const pokemon = stamp(lastPokemonAt, now), items = stamp(lastItemsAt, now);
  if (pokemon && pokemon === items) parts.push('最新快照 ' + pokemon);
  else {
    if (pokemon) parts.push('最近精灵快照 ' + pokemon);
    if (items) parts.push('最近道具快照 ' + items);
  }
  return parts.join(' · ');
}
