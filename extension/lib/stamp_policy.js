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

// A collection can remain in an account's list after the event has ended.
// Older active/permanent collections may have progress but no time fields.
const stampStartFields = new Set(['starts_at', 'start_time', 'start_timestamp', 'start_date', 'start_at']);
const stampEndFields = new Set(['expires_at', 'expiration_time', 'expiration_timestamp', 'ends_at', 'end_time', 'end_timestamp', 'end_date', 'end_at']);
const flag = value => {
  if ([true, 1, '1', 'true'].includes(typeof value === 'string' ? value.trim().toLowerCase() : value)) return true;
  if ([false, 0, '0', 'false'].includes(typeof value === 'string' ? value.trim().toLowerCase() : value)) return false;
  return null;
};
function stampTime(value, milliseconds) {
  if (value == null || value === 0 || value === '0') return null;
  if (typeof value === 'number' || typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const v = Number(value);
    const timestamp = !milliseconds && v < 1e11 ? v * 1000 : v;
    return timestamp > 0 && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : NaN;
  }
  // A local time without an offset cannot be compared in the operator's time zone.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) return NaN;
  return Date.parse(value.trim());
}
export function stampAvailability(rally, now = Date.now()) {
  let ends = Infinity, starts = -Infinity;
  let expired = false, closed = false, upcoming = false, malformed = false;
  for (const [key, value] of Object.entries(rally)) {
    if (value == null) continue;
    const field = key.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    const base = field.replace(/_ms$/, '');
    if (stampEndFields.has(base) || stampStartFields.has(base)) {
      const at = stampTime(value, field.endsWith('_ms'));
      if (at === null) continue;
      if (!Number.isFinite(at)) malformed = true;
      else if (stampEndFields.has(base)) ends = Math.min(ends, at);
      else starts = Math.max(starts, at);
    } else if (['expired', 'is_expired', 'ended', 'is_ended', 'is_active', 'is_available'].includes(field)) {
      const enabled = flag(value);
      if (enabled === null) malformed = true;
      else if (field === 'is_active' || field === 'is_available') closed ||= !enabled;
      else expired ||= enabled;
    } else if (field === 'status' || field === 'state' || field === 'event_status') {
      const status = String(value).trim().toLowerCase();
      expired ||= ['expired', 'ended', '已过期', '已结束'].includes(status);
      closed ||= ['inactive', 'closed', 'disabled', 'cancelled', 'canceled'].includes(status);
      upcoming ||= ['upcoming', 'scheduled', 'not_open'].includes(status);
    }
  }
  if (expired || ends <= now) return { state: 'expired', reason: '已过期' };
  if (malformed || starts >= ends) return { state: 'unknown', reason: '开放时间或状态无法确认' };
  if (upcoming || starts > now) return { state: 'upcoming', reason: '尚未开始' };
  if (closed) return { state: 'closed', reason: '当前未开放' };
  return { state: 'available' };
}

export function indexStampRallies(list, now = Date.now()) {
  if (!Array.isArray(list)) throw Error('集章列表格式无效，不能判定为没有活动');
  const index = new Map();
  for (const rally of list) {
    if (!rally || typeof rally !== 'object' || !rally.id) throw Error('集章列表包含无效活动记录，不能判定为没有活动');
    const id = String(rally.id);
    const status = index.has(id) ? { state: 'unknown', reason: '活动编号重复，无法核对' } : stampAvailability(rally, now);
    index.set(id, { ...status, rally });
  }
  return index;
}

export function chooseStampRally(list, cfg, { excluded = [], now = Date.now() } = {}) {
  let entries;
  try { entries = indexStampRallies(list, now); } catch (error) { return { error: error.message }; }
  const wanted = cfg.stampRallyId ? String(cfg.stampRallyId) : '';
  const fixed = entries.get(wanted);
  if (wanted && fixed?.state !== 'available') {
    return { unavailable: true, temporary: !fixed || fixed.state === 'unknown', expired: fixed?.state === 'expired',
      error: fixed ? `活动 ${wanted} ${fixed.reason}` : `本次列表未找到活动 ${wanted}，状态待确认` };
  }
  const excludedSet = new Set(excluded.map(String));
  const candidates = [], invalid = [];
  for (const entry of wanted ? [fixed] : entries.values()) {
    const r = entry.rally;
    if (excludedSet.has(String(r.id))) continue;
    if (entry.state !== 'available') {
      if (entry.state === 'unknown') invalid.push(`「${r.name || r.id}」${entry.reason}`);
      continue;
    }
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
  if (/(?:^expired$|(?:rally|event|collection)(?:\s+["'“][^"'”]*["'”])?\s+(?:(?:has|is|already)\s+)*(?:expired|ended)\b|(?:活动|集章)(?:已|已经)?(?:过期|结束))/i.test(String(reason).trim())) return 'expired';
  if (/(?:not registered|no participat|0 open stop|no open stop|expired|not eligible|cannot participat|已过期|不可参加|无法参加|没有开放站点)/i.test(reason)) return 'unavailable';
  return 'temporary';
}
