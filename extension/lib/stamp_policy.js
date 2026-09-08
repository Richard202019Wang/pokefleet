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
  if (cfg.stampRallyId && !selected.length) {
    const present = list.find(r => String(r.id) === String(cfg.stampRallyId));
    const expired = present && (present.expired === true || Number(present.expires_at_ms) > 0 && Number(present.expires_at_ms) <= now);
    return { unavailable: true, temporary: !expired, expired: !!expired,
      error: expired ? `活动 ${cfg.stampRallyId} 已明确标记过期` : `本次列表未找到活动 ${cfg.stampRallyId}，状态待确认` };
  }
  const excludedSet = new Set(excluded.map(String));
  const candidates = [], invalid = [];
  for (const r of selected) {
    if (excludedSet.has(String(r.id))) continue;
    const goal = stampGoal(r, cfg.stampScope);
    if (goal.error) invalid.push(`「${r.name || r.id}」${goal.error}`);
    else if (!goal.done) candidates.push({ pick: r, goal });
  }
  candidates.sort((a,b) => Number(a.pick.stop_count ?? Infinity) - Number(b.pick.stop_count ?? Infinity));
  if (!candidates.length) return invalid.length ? { temporary: true, error: invalid.join('；') } : { done: true };
  const { pick, goal } = candidates[0];
  return { pick, goal, config: { rally_id: pick.id, catch_only_shiny: cfg.stampCatchOnlyShiny === true,
    send_notification: cfg.stampSendNotification === true } };
}

// The submitted ID is durable and authoritative for this task. List/history
// responses may omit config or expose a different internal ID; names are never IDs.
export function stampTaskIdentity(batch, task, cid, policy = {}) {
  const saved = batch.stampTasks?.[String(task.id)];
  if (saved?.rallyId) return saved;
  const intent = Object.values(batch.taskIntents ?? {}).find(i => String(i.taskId) === String(task.id)
    && Number(i.cid) === Number(cid) && i.type === 'stamp_rally');
  const rallyId = String(intent?.config?.rally_id || task.config?.rally_id || policy.stampRallyId || '');
  return { rallyId, name: saved?.name || '', at: intent?.at ?? 0 };
}

export function stampFailureKind(reason) {
  if (/(?:network|timeout|timed out|connection|unauthori[sz]ed|token|HTTP\s*(?:401|429|50[234])|网络|认证|超时|服务维护)/i.test(reason)) return 'service';
  if (/(?:not registered|no participat|0 open stop|no open stop|expired|not eligible|cannot participat|已过期|不可参加|无法参加|没有开放站点)/i.test(reason)) return 'unavailable';
  return 'temporary';
}
