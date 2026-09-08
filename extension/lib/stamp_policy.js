// Pure stamp decisions. An empty successful list differs from missing progress.
const count = value => value !== null && value !== undefined && value !== ''
  && Number.isFinite(Number(value)) && Number(value) >= 0;

export function stampGoal(rally, scope = 'rewarded') {
  const stampsValid = count(rally.stamped) && count(rally.stop_count) && Number(rally.stop_count) > 0;
  if (scope === 'all') {
    if (!stampsValid) return { error: '缺少有效的 stamped/stop_count，无法判断完成情况' };
    return { done: Number(rally.stamped) >= Number(rally.stop_count), label: `盖章 ${rally.stamped}/${rally.stop_count}` };
  }
  if (!count(rally.rewards_claimed) || !count(rally.rewards_possible)) {
    return { error: '缺少有效的 rewards_claimed/rewards_possible，无法判断奖励是否完成' };
  }
  if (Number(rally.rewards_possible) > 0) {
    return { done: Number(rally.rewards_claimed) >= Number(rally.rewards_possible), label: `奖励 ${rally.rewards_claimed}/${rally.rewards_possible}` };
  }
  // Interval collections can expose 0/0 before their first reward milestone.
  // Do not invent a reward interval, or call 0/0 a completed reward collection.
  if (rally.type === 'interval') {
    if (!stampsValid) return { error: '奖励进度未知，且缺少有效的盖章进度' };
    return { done: Number(rally.stamped) >= Number(rally.stop_count), rewardUnknown: true,
      label: `奖励进度未知 · 盖章 ${rally.stamped}/${rally.stop_count}` };
  }
  return { done: true, label: '当前没有可领取的奖励' };
}

export function chooseStampRally(list, cfg, { excluded = [], now = Date.now() } = {}) {
  if (!Array.isArray(list)) return { error: '集章列表格式无效，不能判定为没有活动' };
  if (list.some(r => !r || typeof r !== 'object' || !r.id)) return { error: '集章列表包含无效活动记录，不能判定为没有活动' };
  const available = list.filter(r => r.expired !== true && !(Number(r.expires_at_ms) > 0 && Number(r.expires_at_ms) <= now));
  const selected = cfg.stampRallyId ? available.filter(r => String(r.id) === String(cfg.stampRallyId)) : available;
  if (cfg.stampRallyId && !selected.length) return { unavailable: true, error: `指定集章 ${cfg.stampRallyId} 不存在或已过期` };
  const excludedSet = new Set(excluded.map(String));
  const candidates = [], invalid = [];
  for (const r of selected) {
    if (excludedSet.has(String(r.id))) continue;
    const goal = stampGoal(r, cfg.stampScope);
    if (goal.error) invalid.push(`「${r.name || r.id}」${goal.error}`);
    else if (!goal.done) candidates.push({ pick: r, goal });
  }
  candidates.sort((a,b) => Number(a.pick.stop_count ?? Infinity) - Number(b.pick.stop_count ?? Infinity));
  if (!candidates.length) return invalid.length ? { error: invalid.join('；') } : { done: true };
  const { pick, goal } = candidates[0];
  return { pick, goal, config: { rally_id: pick.id, catch_only_shiny: cfg.stampCatchOnlyShiny === true,
    send_notification: cfg.stampSendNotification === true } };
}
