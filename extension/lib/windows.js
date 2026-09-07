/**
 * 执行时段（每小时的分钟窗口）。
 *
 * 用途：团战之类的活动只在每小时的固定几分钟开，其他时间跑轮换是白费号。
 * 例如「每小时 15–20 分、35–45 分」才打，其余时间停在批间等待。
 *
 * 两个方向都支持，因为「只在窗口内跑」和「窗口内不跑」是两种真实需求：
 *   only  —— 只在窗口内跑，窗口外暂停（团战场景）
 *   skip  —— 窗口内暂停，其他时间跑（避开维护时段、避开自己要用号的时段）
 *
 * 关键设计：**只在批次边界拦，绝不打断进行中的批次。**
 * 一批号已经上线、任务已经派出去了，中途掐掉只会留下一堆退不掉的号。
 * 窗口关闭时任务继续，Timer 只累计允许时段；状态判断与严格收队仍继续。
 */

/** 一小时的毫秒数。窗口按"每小时第几分钟"定义，所以周期是小时不是天。 */
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

/**
 * 解析窗口文本。每行/每段一个区间，支持这些写法：
 *   15-20            每小时第 15 到 20 分钟
 *   15-20, 35-45     多个区间
 *   :15-:20          冒号前缀（和 Discord/日历习惯一致）
 *   55-05            跨小时（第 55 分到下小时第 5 分）
 *
 * @returns {{windows: Array<{start:number,end:number}>, bad: string[]}}
 */
export function parseWindows(text) {
  const windows = [];
  const bad = [];
  for (const raw of String(text ?? '').split(/[\r\n,，;；]+/)) {
    const seg = raw.trim().replace(/：/g, ':');
    if (!seg || seg.startsWith('#')) continue;
    const m = seg.match(/^:?(\d{1,2})\s*[-~—到]\s*:?(\d{1,2})$/);
    if (!m) { bad.push(seg); continue; }
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (!Number.isInteger(start) || !Number.isInteger(end)
      || start < 0 || start > 59 || end < 0 || end > 59) { bad.push(seg); continue; }
    if (start === end) { bad.push(seg); continue; } // 零长度窗口没有意义
    windows.push({ start, end });
  }
  return { windows, bad };
}

/** 把窗口渲染回文本，供表单回填。 */
export function formatWindows(windows) {
  return (windows ?? [])
    .map((w) => `${String(w.start).padStart(2, '0')}-${String(w.end).padStart(2, '0')}`)
    .join(', ');
}

/**
 * 当前时刻是否落在某个窗口里。
 * 跨小时窗口（55-05）判定成 minute >= 55 || minute < 5。
 */
export function inAnyWindow(windows, at = Date.now()) {
  const minute = new Date(at).getMinutes();
  for (const w of windows ?? []) {
    const hit = w.start < w.end
      ? (minute >= w.start && minute < w.end)
      : (minute >= w.start || minute < w.end);
    if (hit) return w;
  }
  return null;
}

/**
 * 现在能不能开新的一批。
 * @returns {{allowed: boolean, window: object|null, until: number|null}}
 *   until = 当前状态会持续到什么时候（allowed 时是窗口结束、不 allowed 时是下个窗口开始）
 */
export function checkWindow(cfg, at = Date.now()) {
  if (!cfg?.windowEnabled || !(cfg.windows ?? []).length) {
    return { allowed: true, window: null, until: null };
  }
  const hit = inAnyWindow(cfg.windows, at);
  const inside = Boolean(hit);
  const allowed = cfg.windowMode === 'skip' ? !inside : inside;
  return {
    allowed,
    window: hit,
    until: allowed ? nextBoundary(cfg, at, false) : nextBoundary(cfg, at, true),
  };
}

/**
 * 下一次状态翻转的时间戳。
 * 逐分钟往前扫最多 24 小时 —— 窗口是按分钟定义的，扫 1440 步就够，
 * 比手写边界数学好懂也不容易错（跨小时窗口的边界很容易算歪）。
 *
 * @param {boolean} wantAllowed true = 找下一次「可以跑」，false = 找下一次「要停」
 */
export function nextBoundary(cfg, at = Date.now(), wantAllowed = true) {
  if (!cfg?.windowEnabled || !(cfg.windows ?? []).length) return null;
  const base = new Date(at);
  base.setSeconds(0, 0);
  for (let i = 1; i <= 24 * 60; i += 1) {
    const t = base.getTime() + i * MIN_MS;
    const inside = Boolean(inAnyWindow(cfg.windows, t));
    const allowed = cfg.windowMode === 'skip' ? !inside : inside;
    if (allowed === wantAllowed) return t;
  }
  return null;
}

/**
 * 窗口配置的人话描述，给日志、通知和界面提示共用。
 * 界面上光看 "15-20, 35-45" 不知道下一次什么时候开，所以带上倒计时。
 */
export function describeWindow(cfg, at = Date.now()) {
  if (!cfg?.windowEnabled || !(cfg.windows ?? []).length) return '未启用';
  const list = formatWindows(cfg.windows);
  const { allowed, until } = checkWindow(cfg, at);
  const modeText = cfg.windowMode === 'skip' ? '这些时段暂停' : '只在这些时段运行';
  const when = until ? fmtCountdown(until - at) : '—';
  return `每小时 ${list} 分 · ${modeText} · 当前${allowed ? '可运行' : '暂停中'}，${allowed ? '还有' : '还需等'} ${when}`;
}

function fmtCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0秒';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const sec = total % 60;
  if (m >= 60) return `${Math.floor(m / 60)}小时${m % 60}分`;
  return m > 0 ? `${m}分${sec}秒` : `${sec}秒`;
}

/** 规范化配置，供 fleet 的 prepareCfg 调用。 */
export function normalizeWindowCfg(cfg) {
  const out = { ...cfg };
  out.windowEnabled = cfg.windowEnabled === true;
  out.windowMode = cfg.windowMode === 'skip' ? 'skip' : 'only';
  out.windowNotify = cfg.windowNotify !== false;
  out.windowPrelogin = cfg.windowPrelogin === true;
  const raw = Array.isArray(cfg.windows) ? cfg.windows : [];
  out.windows = raw
    .map((w) => ({ start: Number(w?.start), end: Number(w?.end) }))
    .filter((w) => Number.isInteger(w.start) && Number.isInteger(w.end)
      && w.start >= 0 && w.start <= 59 && w.end >= 0 && w.end <= 59 && w.start !== w.end);
  if (out.windowEnabled && !out.windows.length) out.windowEnabled = false;
  return out;
}

export { HOUR_MS, MIN_MS };

/** Count allowed time exactly, including alarms delayed across several windows. */
export function allowedElapsed(cfg, from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  if (!cfg?.windowEnabled || !cfg.windows?.length) return to - from;
  let elapsed = 0;
  // Boundaries are minute-aligned. Use real dates so local-time/DST transitions
  // follow the same rule as the existing window gate.
  for (let t = from; t < to;) {
    const end = Math.min(to, Math.floor(t / MIN_MS) * MIN_MS + MIN_MS);
    const inside = Boolean(inAnyWindow(cfg.windows, t));
    if (cfg.windowMode === 'skip' ? !inside : inside) elapsed += end - t;
    t = end;
  }
  return elapsed;
}

export function updateTimer(cfg, clock, now = Date.now()) {
  const remainingMs = Math.max(0, clock.remainingMs - allowedElapsed(cfg, clock.updatedAt, now));
  const gate = checkWindow(cfg, now);
  return { remainingMs, updatedAt: Math.max(now, clock.updatedAt), paused: !gate.allowed, until: gate.until };
}

/** A paused clock has no wall-clock deadline; boundary alarms still resume it. */
export function timerWake(cfg, clock, delayMs = Infinity, now = Date.now()) {
  const current = clock ? updateTimer(cfg, clock, now) : null;
  const gate = checkWindow(cfg, now);
  const deadline = current && !current.paused ? now + current.remainingMs : Infinity;
  return Math.max(now + 1, Math.min(now + delayMs, deadline, gate.until ?? now + 15 * MIN_MS));
}
