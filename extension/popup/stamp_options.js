import { indexStampRallies } from '../lib/stamp_policy.js';

// A disabled selected option preserves a saved pin. A missing pin must never
// silently turn into "pick any" when restoring a task page or refreshing it.
export function restoreStampPin(select, id, reason = '待当前账号核对') {
  if (!id || [...select.options].some(option => option.value === String(id))) return;
  const pin = new Option(`已指定 ${id}（${reason}）`, String(id));
  pin.disabled = true;
  select.append(pin);
  select.value = String(id);
}
export function updateStampOptions(select, list) {
  const entries = indexStampRallies(list);
  const pinned = select.value;
  select.replaceChildren(new Option('— 自动挑（按上面的规则）—', ''));
  let available = 0, expired = 0;
  for (const { state, rally } of entries.values()) {
    if (state === 'expired') expired++;
    if (state !== 'available') continue;
    const rewards = rally.type === 'interval' && Number(rally.rewards_possible) === 0
      ? '奖励进度未知' : [rally.rewards_claimed,rally.rewards_possible].every(v=>v!=null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0) ? `奖励 ${rally.rewards_claimed}/${rally.rewards_possible}` : '奖励进度待核对';
    select.append(new Option(`${rally.name || rally.id}（${rally.stop_count??'未知'} 站，${rewards}）`, String(rally.id)));
    available++;
  }
  restoreStampPin(select, pinned, entries.get(pinned)?.reason || '当前账号列表中未找到');
  select.value = pinned;
  return { available, expired, other: entries.size - available - expired };
}
