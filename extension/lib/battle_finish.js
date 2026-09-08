// Read-only decisions for one frozen batch. Unknown/failed tasks never count as done.
export const BATTLE_TYPES = new Set(['raider', 'max_battler']);
const integer = (value, min, max, fallback) => Number.isFinite(Number(value))
  ? Math.max(min, Math.min(max, Math.trunc(Number(value)))) : fallback;

export function normalizeBattleFinish(raw = {}) {
  return {
    mode: raw?.mode === 'status' ? 'status' : 'timer',
    timeoutEnabled: raw?.timeoutEnabled !== false,
    timeoutMs: integer(raw?.timeoutMs, 1000, 86_400_000, 900_000),
    thresholdEnabled: raw?.thresholdEnabled === true,
    thresholdKind: raw?.thresholdKind === 'percent' ? 'percent' : 'count',
    thresholdValue: integer(raw?.thresholdValue, 1, raw?.thresholdKind === 'percent' ? 100 : 10000, 1),
    pollMs: integer(raw?.pollMs, 5000, 300_000, 15_000),
    confirmMs: integer(raw?.confirmMs, 1000, 60_000, 3000),
    observeOnly: raw?.observeOnly === true,
    waitForBattle: raw?.waitForBattle === true,
  };
}

export function battleThreshold(total, cfg) {
  if (!total) return 0;
  if (!cfg.thresholdEnabled) return total;
  return cfg.thresholdKind === 'percent'
    ? Math.max(1, Math.ceil(total * cfg.thresholdValue / 100))
    : Math.min(total, cfg.thresholdValue); // a short final batch cannot wait for absent accounts
}

export function classifyBattleTask(task, type) {
  const status = String(task.status ?? '').toLowerCase();
  const message = String(task.progress?.message ?? '').trim();
  const lower = message.toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  if (['failed', 'error', 'aborted', 'expired'].includes(status)) return { state: 'error', reason: message || status };
  // "Stopped by user" may also be the result of the site's stop endpoint. It is
  // evidence of a stopped current task, not evidence of winning a battle.
  if (['completed', 'stopped', 'done', 'finished', 'success', 'cancelled', 'canceled'].includes(status)) {
    return { state: 'done', reason: message || status };
  }
  if (status === 'paused' || (status === 'running' && lower === 'paused')) return { state: 'done', reason: message || 'Paused' };
  if (status === 'running') {
    if (type === 'raider' && lower === 'no raid pass available - paused') return { state: 'done', reason: message };
    if (type === 'max_battler' && (/^max battles reached \(\d+\/\d+\) - paused$/.test(lower)
      || lower === 'insufficient max particles (daily loot cap reached) - paused')) return { state: 'done', reason: message };
    // New messages, lobbies, cooldowns, Listen mode and scanning all keep waiting.
    return { state: 'active', reason: message || '运行中，尚未确认暂停' };
  }
  if (['pending', 'stopping', 'queued'].includes(status)) return { state: 'active', reason: message || status };
  return { state: 'unknown', reason: message || '未知任务状态' };
}

export function evaluateBattleBatch(batch, tasks, cfg, now = Date.now(), readError = '') {
  const monitor = batch.battleMonitor;
  const prior = monitor?.bindings ?? {};
  const bindings = { ...prior };
  const baseline = new Set((monitor?.baselineIds ?? []).map(String));
  const floor = Math.floor((monitor?.startedAt ?? batch.activatedAt ?? now) / 1000) * 1000;
  const rows = (monitor?.targets ?? []).map(target => {
    const cid = String(target.cid);
    const pinned = prior[cid] ?? monitor?.ownedTaskIds?.[cid];
    if (readError) return { ...target, state: 'unknown', reason: readError, taskId: pinned ?? null };
    const candidates = tasks.filter(task => {
      if (String(task.credential_id) !== cid || String(task.type ?? task.task_type) !== monitor.type) return false;
      if (task.id == null) return false;
      if (pinned != null && String(task.id) === String(pinned)) return true;
      const at = Date.parse(task.started_at);
      return !baseline.has(String(task.id)) && Number.isFinite(at) && at >= floor && at <= now + 1000;
    });
    // Multiple current runners are ambiguous; never just choose a convenient Paused one.
    if (candidates.length !== 1 || (pinned != null && String(candidates[0]?.id) !== String(pinned))) {
      return { ...target, state: 'unknown', taskId: pinned ?? null,
        reason: candidates.length > 1 ? '存在多个本批同类任务，等待核对' : '未找到本批任务记录' };
    }
    const task = candidates[0];
    bindings[cid] = String(task.id);
    return { ...target, taskId: String(task.id), ...classifyBattleTask(task, monitor.type) };
  });
  const done = rows.filter(r => r.state === 'done').length;
  const battling = rows.filter(r => r.state === 'active' && /^(battle in progress\.{0,3}|rejoining battle \(\d+\)\.{0,3})$/i.test(String(r.reason).trim())).length;
  const catching = monitor?.type === 'raider' ? rows.filter(r => r.state === 'active'
    && /^catching raid boss\.{0,3}$/i.test(String(r.reason).trim())).length : 0;
  const uncertain = rows.filter(r => r.state === 'unknown' || r.state === 'error').length;
  const required = battleThreshold(rows.length, cfg);
  const qualifies = required > 0 && done >= required;
  const ready = qualifies && (!cfg.waitForBattle || (battling === 0 && catching === 0 && uncertain === 0));
  const previousDone = new Map((monitor?.summary?.rows ?? []).filter(r => r.state === 'done').map(r => [String(r.cid), String(r.taskId)]));
  const stableDone = rows.filter(r => r.state === 'done' && previousDone.get(String(r.cid)) === String(r.taskId)).length;
  const candidateSince = ready ? (monitor?.candidateSince ?? now) : null;
  const confirmed = ready && stableDone >= required && monitor?.candidateSince != null
    && now - monitor.candidateSince >= cfg.confirmMs;
  // If the qualifying set changed, begin a fresh confirmation window.
  const since = ready && monitor?.candidateSince != null && stableDone < required ? now : candidateSince;
  const summary = { type: monitor?.type, total: rows.length, done, required,
    active: rows.filter(r => r.state === 'active').length,
    unknown: rows.filter(r => r.state === 'unknown').length,
    errors: rows.filter(r => r.state === 'error').length,
    rows, checkedAt: now, qualifies, ready, confirmed, battling, catching, uncertain,
    waitingForBattle: cfg.waitForBattle && qualifies && !ready,
    checkCount: (monitor?.summary?.checkCount ?? 0) + 1,
    lastSuccessAt: readError ? monitor?.summary?.lastSuccessAt ?? null : now,
    observeOnly: cfg.observeOnly };
  return { ...monitor, bindings, candidateSince: since, summary };
}

export function battleProgressText(summary) {
  return `战斗状态：已满足 ${summary.done}/${summary.total}（门槛 ${summary.required}）· 进行中 ${summary.active} · 未知 ${summary.unknown} · 异常 ${summary.errors}`
    + ` · 抓奖励 ${summary.catching ?? 0}`
    + (summary.waitingForBattle ? ` · 等待收尾：${summary.battling} 个战斗中，${summary.catching ?? 0} 个抓奖励，${summary.uncertain} 个状态待确认` : '');
}
