// Task-scoped completion evidence. Entry/pass counts are not battle results.
const count = value => {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
};
// Captured LPM follower idle message; do not accept arbitrary Follow mode text.
export function isRaidFollowWaiting(message) {
  return /^follow\s+mode\s*[—–-]\s*waiting\s+for\s+raid\s+leader(?:\.{3}|…)?$/i.test(String(message??'').trim());
}
export function raidCountPolicy(cfg) {
  return cfg?.battleFinish?.raidCountEnabled === true
    && (cfg.soloEnabled === true || !!cfg.anchorPlans?.length || !!cfg.anchorTaskTypes?.length);
}

export function classifyRaidCount(task, previous, mode = 'finished') {
  const details = task.progress?.details ?? {};
  const won = count(details.battles_won), lost = count(details.battles_lost);
  const supplied = count(task.config?.max_raids);
  const target = previous?.target ?? supplied;
  const message = String(task.progress?.message ?? '').trim();
  const status = String(task.status ?? '').toLowerCase();
  const stopped = ['completed','stopped','done','finished','success','cancelled','canceled','paused','failed','error','aborted','expired'].includes(status)
    || /^(paused|no raid pass available\s*[—–-]\s*paused)$/i.test(message);
  const activity = /^(battle in progress\.{0,3}|rejoining battle \(\d+\)\.{0,3})$/i.test(message) ? 'battle'
    : /^catching raid boss\.{0,3}$/i.test(message) ? 'catching'
    : stopped || isRaidFollowWaiting(message) || /^(in lobby\b|listen mode\b|raid complete\s*[—–-]\s*scanning\b|waiting for .+\(CD\s|scanning\b)/i.test(message) ? 'settled' : 'unknown';
  const retained = { target, won: previous?.won ?? won, lost: previous?.lost ?? lost };
  const unknown = reason => ({ state:'unknown', activity, reason, rawMessage:message, countProgress:retained, evidence:previous });
  if (target == null || target === 0) return unknown(target === 0 ? 'max_raids 为 0，没有有限场次目标；请设置预设或使用 Timer' : '等待本任务的 max_raids 配置');
  if (supplied != null && supplied !== target) return unknown('本任务 max_raids 已变化，等待核实');
  if (won == null || lost == null) return unknown('胜负计数缺失，保留上次进度并等待复查');
  if (previous && (won < previous.won || lost < previous.lost)) return unknown('胜负计数回退，保留上次进度并等待复查');
  const completed = mode === 'wins' ? won : won + lost;
  const achieved = completed >= target;
  const evidence = { target, won, lost, completed, achieved };
  const outcome = `${mode === 'wins' ? '胜利' : '已结束'} ${completed}/${target} · 胜 ${won}／负 ${lost}`;
  const action = activity === 'battle' ? '战斗中，保护收尾' : activity === 'catching' ? '捕捉中，保护收尾'
    : isRaidFollowWaiting(message) ? '正在等待团战车头' : /^listen mode/i.test(message) ? '正在等待邀请' : stopped ? '任务已停止' : message || '等待状态';
  return { state:achieved ? 'done' : stopped ? 'error' : 'active', activity,
    reason:`${outcome} · ${achieved ? '已达标' : stopped ? '目标未达成' : '未达标'} · ${action}`,
    rawMessage:message, countProgress:evidence, evidence };
}
