import { classifyRaidCount, isRaidFollowWaiting } from './raid_count.js';
// Read-only decisions for one frozen batch. Unknown/failed tasks never count as done.
export const BATTLE_TYPES = new Set(['raider', 'max_battler']);
const integer = (value, min, max, fallback) => Number.isFinite(Number(value))
  ? Math.max(min, Math.min(max, Math.trunc(Number(value)))) : fallback;

export function normalizeBattleFinish(raw = {}) {
  return {
    raidCountEnabled: raw?.raidCountEnabled === true,
    raidCountMode: raw?.raidCountMode === 'wins' ? 'wins' : 'finished',
    mode: raw?.mode === 'status' ? 'status' : 'timer',
    timeoutEnabled: raw?.timeoutEnabled !== false,
    timeoutMs: integer(raw?.timeoutMs, 1000, 86_400_000, 900_000),
    thresholdEnabled: raw?.thresholdEnabled === true,
    thresholdKind: raw?.thresholdKind === 'percent' ? 'percent' : 'count',
    thresholdValue: integer(raw?.thresholdValue, 1, raw?.thresholdKind === 'percent' ? 100 : 10000, 1),
    pollMs: integer(raw?.pollMs, 100, 300_000, 15_000),
    confirmMs: integer(raw?.confirmMs, 100, 60_000, 3000),
    observeOnly: raw?.observeOnly === true,
    waitForBattle: raw?.waitForBattle === true,
    tailEnabled: raw?.tailEnabled === true,
    tailThresholdKind: raw?.tailThresholdKind === 'percent' ? 'percent' : 'count',
    tailThresholdValue: integer(raw?.tailThresholdValue, 1, raw?.tailThresholdKind === 'percent' ? 100 : 10000, 18),
    tailMaxMs: integer(raw?.tailMaxMs, 0, 86_400_000, 300_000),
  };
}

// An unfamiliar running message is deliberately NOT evidence of safe cleanup.
// Max has no captured catching phrase yet, so such messages remain uncertain.
export function battleActivity(row, type) {
  if (row.activity) return row.activity;
  if (row.state === 'done') return 'settled';
  if (row.state !== 'active') return 'unknown';
  const message = String(row.reason ?? '').trim();
  if (/^(battle in progress\.{0,3}|rejoining battle \(\d+\)\.{0,3})$/i.test(message)) return 'battle';
  if (type === 'raider' && /^catching raid boss\.{0,3}$/i.test(message)) return 'catching';
  if (type === 'raider' && isRaidFollowWaiting(message)) return 'settled';
  if (/^(in lobby\b|listen mode\b|raid complete\s*[—–-]\s*scanning\b|waiting for .+\(CD\s|scanning\b)/i.test(message)) return 'settled';
  return 'unknown';
}

/** A bounded, durable wait set. Once released, an account never joins it again. */
export function evaluateBattleTail(previous, summary, cfg, now = Date.now()) {
  const first = !previous?.initialized;
  const required = battleThreshold(summary.total, { thresholdEnabled: true,
    thresholdKind: cfg.tailThresholdKind, thresholdValue: cfg.tailThresholdValue });
  // Do not decide that the threshold failed just because the first read failed.
  const reliable = summary.unknown === 0 && summary.errors === 0;
  const waitForBattle = cfg.protectAllBattles ? true : previous?.waitForBattle ?? (reliable ? summary.done < required : null);
  const rows = new Map(summary.rows.map(row => [String(row.cid), row]));
  let targets = first ? summary.rows.filter(row => {
    const activity = battleActivity(row, summary.type);
    return activity === 'catching' || activity === 'unknown' && !summary.qualifies || activity === 'battle' && waitForBattle !== false;
  }).map(row => ({ cid: row.cid, taskId: row.taskId, released: false })) : previous.targets;
  targets = targets.map(target => {
    if (target.released) return target;
    const row = rows.get(String(target.cid));
    const sameTask = row && (target.taskId == null || String(target.taskId) === String(row.taskId));
    const activity = sameTask ? battleActivity(row, summary.type) : 'unknown';
    // Below the frozen threshold, a battle -> catching transition stays protected.
    const clear = activity === 'settled' || activity === 'unknown' && summary.qualifies || activity === 'battle' && waitForBattle === false;
    const clearSince = clear ? target.clearSince ?? now : null;
    return { ...target, taskId: target.taskId ?? row?.taskId ?? null, activity,
      reason: row?.reason || '未找到本批任务记录', clearSince,
      released: clear && now - clearSince >= cfg.confirmMs };
  });
  const startedAt = previous?.startedAt ?? now;
  const deadline = previous?.deadline ?? startedAt + cfg.tailMaxMs;
  return { signature: previous?.signature, startedAt, deadline, initialized: true, waitForBattle, required,
    doneAtStart: previous?.doneAtStart ?? (reliable ? summary.done : null), targets,
    ready: targets.every(target => target.released), expired: now >= deadline };
}

export function battleThreshold(total, cfg) {
  if (!total) return 0;
  if (!cfg.thresholdEnabled) return total;
  return cfg.thresholdKind === 'percent'
    ? Math.max(1, Math.ceil(total * cfg.thresholdValue / 100))
    : Math.min(total, cfg.thresholdValue); // a short final batch cannot wait for absent accounts
}

// LPM sometimes leaves status=running while its Max worker is paused. Read
// independent signals instead of matching a complete English sentence. A
// shortage alone may still be recoverable by collecting or using a pack.
function particlePause(message, status) {
  const words = message.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const shortage = /\b(?:insufficient|not enough|out of|no more|no remaining|lack of) (?:max )?particles?\b/.test(words)
    || /\bno max particles? (?:left|remaining|available)\b/.test(words)
    || /\bmax particles? (?:are |is )?(?:insufficient|depleted|exhausted)\b/.test(words);
  const cap = /\bdaily (?:(?:max )?particles? )?(?:loot |collection )?(?:cap|limit) (?:has been |was |is )?(?:reached|hit|exhausted)\b/.test(words)
    || /\b(?:reached|hit|exhausted) (?:the )?daily (?:(?:max )?particles? )?(?:loot |collection )?(?:cap|limit)\b/.test(words);
  if (!shortage && !cap) return null;

  // A historical shortage in a live activity, a user pause, or a negated
  // statement is not a reason to release a position.
  if (/\b(?:collecting|gathering|farming|scanning|searching|retrying|resuming|resumed|rejoining|lobby|catching|capture|capturing|encounter|fighting)\b/.test(words)
    || /\b(?:battle in progress|in battle|using (?:a )?(?:max )?particle pack|trying to collect|paused by|user paused|manually paused|manual pause|paused manually)\b/.test(words)
    || /\b(?:not|never|no longer) (?:yet )?(?:paused|reached|insufficient|depleted|exhausted)\b/.test(words)) return null;

  const paused = status === 'paused' || /\bpaused\b/.test(words);
  const reset = /\b(?:until|waiting for|awaiting) (?:the )?(?:next )?(?:daily )?reset\b/.test(words);
  if (shortage && (paused || cap || reset)) return 'depleted';
  // A generic daily cap can also refer to other limits. Without an explicit
  // shortage, require a pause and either particle context or a reset wait.
  if (cap && paused && (/\bparticles?\b/.test(words) || reset && /\bdaily loot\b/.test(words))) return 'depleted';
  return shortage ? 'uncertain' : null;
}

export function classifyBattleTask(task, type) {
  const status = String(task.status ?? '').trim().toLowerCase();
  const message = String(task.progress?.message ?? '').trim();
  const lower = message.toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  if (['failed', 'error', 'aborted', 'expired'].includes(status)) return { state: 'error', reason: message || status };
  // "Stopped by user" may also be the result of the site's stop endpoint. It is
  // evidence of a stopped current task, not evidence of winning a battle.
  if (['completed', 'stopped', 'done', 'finished', 'success', 'cancelled', 'canceled'].includes(status)) {
    return { state: 'done', reason: message || status };
  }
  if (status === 'running' || status === 'paused') {
    if (type === 'raider' && lower === 'no raid pass available - paused') return { state: 'done', reason: message };
    // A bare pause is ambiguous. A positive current-task target plus actual
    // result counters can independently prove that this task reached its limit.
    if (type === 'raider' && (status === 'paused' || lower === 'paused')) {
      const counted = classifyRaidCount(task, null, 'finished');
      if (counted.state === 'done' && counted.activity === 'settled') return {state:'done',reason:counted.reason};
    }
    const reached = /^max battles reached \((\d+)\/(\d+)\) - paused$/.exec(lower);
    if (type === 'max_battler') {
      if (reached && Number(reached[2]) > 0 && Number(reached[1]) >= Number(reached[2])) return { state: 'done', reason: message };
      const particles = particlePause(message, status);
      if (particles) return { state: particles === 'depleted' ? 'done' : 'active', reason: message, particles };
    }
    // New messages, lobbies, cooldowns, Listen mode and scanning all keep waiting.
    return { state: 'active', reason: message || '任务尚未确认结束；暂停不等于完成' };
  }
  if (['pending', 'stopping', 'queued'].includes(status)) return { state: 'active', reason: message || status };
  return { state: 'unknown', reason: message || '未知任务状态' };
}

export function evaluateBattleBatch(batch, tasks, cfg, now = Date.now(), readError = '') {
  const monitor = batch.battleMonitor;
  const counting = cfg.raidCountEnabled && monitor?.type === 'raider';
  const evidence = { ...monitor?.countEvidence };
  const prior = monitor?.bindings ?? {};
  const bindings = { ...prior };
  const baseline = new Set((monitor?.baselineIds ?? []).map(String));
  const floor = Math.floor((monitor?.startedAt ?? batch.activatedAt ?? now) / 1000) * 1000;
  const rows = (monitor?.targets ?? []).map(target => {
    const cid = String(target.cid);
    const rawPinned = prior[cid] ?? monitor?.ownedTaskIds?.[cid];
    const pinned = rawPinned == null || ['null','undefined',''].includes(String(rawPinned)) ? null : rawPinned;
    if (readError) return { ...target, state: 'unknown', reason: readError, taskId: pinned ?? null, countProgress: evidence[pinned] ?? null };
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
        reason: candidates.length > 1 ? `存在多个本批同类任务（${candidates.map(t=>t.id).join('、')}），等待核对` : pinned != null ? `任务列表中未找到本批绑定任务 ${pinned}；可能未包含在返回列表中` : '未找到账号、任务类型及本批启动时间均匹配的任务记录' };
    }
    const task = candidates[0];
    bindings[cid] = String(task.id);
    const countedTask = task.config?.max_raids != null || target.targetRaids == null ? task : { ...task, config:{ ...task.config, max_raids:target.targetRaids } };
    const classified = counting && !target.guardOnly ? classifyRaidCount(countedTask, evidence[String(task.id)], cfg.raidCountMode) : classifyBattleTask(task, monitor.type);
    if (counting && classified.evidence) evidence[String(task.id)] = classified.evidence;
    return { ...target, taskId: String(task.id), ...classified, diagnostic: {status:String(task.status??''),target:countedTask.config?.max_raids??null,won:task.progress?.details?.battles_won??null,lost:task.progress?.details?.battles_lost??null}, activity: battleActivity(classified, monitor.type) };
  });
  const countedRows = rows.filter(r => !r.guardOnly);
  const done = countedRows.filter(r => r.state === 'done').length;
  const battling = rows.filter(r => r.activity === 'battle').length;
  const catching = rows.filter(r => r.activity === 'catching').length;
  const uncertain = rows.filter(r => r.state === 'unknown' || r.state === 'error' || counting && r.activity === 'unknown').length;
  const required = battleThreshold(countedRows.length, cfg);
  const qualifies = required > 0 && done >= required;
  const ready = qualifies && (!(cfg.waitForBattle || counting) || (battling === 0 && catching === 0));
  const previousDone = new Map((monitor?.summary?.rows ?? []).filter(r => r.state === 'done').map(r => [String(r.cid), r]));
  const stableDone = countedRows.filter(r => {
    const last = previousDone.get(String(r.cid));
    if (r.state !== 'done' || !last || String(last.taskId) !== String(r.taskId)) return false;
    if (r.particles !== 'depleted') return true;
    // If a battle just finished while the server still reports a shortage,
    // start confirmation again. The precise message may change between reads.
    return last.particles === 'depleted' && ['won', 'lost'].every(key =>
      last.diagnostic?.[key] === r.diagnostic?.[key]);
  }).length;
  const candidateSince = ready ? (monitor?.candidateSince ?? now) : null;
  const confirmed = ready && stableDone >= required && monitor?.candidateSince != null
    && now - monitor.candidateSince >= cfg.confirmMs;
  // If the qualifying set changed, begin a fresh confirmation window.
  const since = ready && monitor?.candidateSince != null && stableDone < required ? now : candidateSince;
  const summary = { type: monitor?.type, total: countedRows.length, done, required,
    active: countedRows.filter(r => r.state === 'active').length,
    unknown: countedRows.filter(r => r.state === 'unknown').length,
    errors: countedRows.filter(r => r.state === 'error').length,
    rows, checkedAt: now, qualifies, ready, confirmed, battling, catching, uncertain,
    raidCountMode: counting ? cfg.raidCountMode : null,
    waitingForBattle: (cfg.waitForBattle || counting) && qualifies && !ready,
    checkCount: (monitor?.summary?.checkCount ?? 0) + 1,
    lastSuccessAt: readError ? monitor?.summary?.lastSuccessAt ?? null : now,
    observeOnly: cfg.observeOnly };
  return { ...monitor, countEvidence: evidence, bindings, candidateSince: since, summary };
}

export function battleProgressText(summary) {
  return (summary.raidCountMode ? `团战场次（${summary.raidCountMode === 'wins' ? '仅胜利' : '胜负都算'}）：` : '') + `战斗状态：已满足 ${summary.done}/${summary.total}（门槛 ${summary.required}）· 进行中 ${summary.active} · 未知 ${summary.unknown} · 异常 ${summary.errors}`
    + ` · 抓奖励 ${summary.catching ?? 0}`
    + (summary.qualifies && summary.uncertain ? ` · ${summary.uncertain} 个状态未确认，不计完成，不单独阻止达标收队` : '')
    + (summary.waitingForBattle ? ` · 等待收尾：${summary.battling} 个战斗中，${summary.catching ?? 0} 个抓奖励，实际战斗与捕捉结束后收队` : '');
}
