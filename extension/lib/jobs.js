/**
 * 作业模型与持久化。
 *
 * MV3 的 service worker 随时会被回收，所以作业状态**必须**落在 chrome.storage.local，
 * 内存里只做缓存。批量导入 1327 个号 × 60s ≈ 22 小时，中途 SW 会被杀掉几百次，
 * 全靠这里的持久化 + alarms 唤醒续跑。
 *
 * 存储分层（F9：明文与元数据分离，元数据才广播给 UI）：
 *   pokefleet_jobs            —— 作业元数据 map（计数/状态/游标等），会被 emit/getState 广播
 *   pokefleet_jobitems_<id>   —— items 明文（账号密码 / credential id / task id），一次写入、逐步读取，绝不广播
 *   pokefleet_jobfail_<id>    —— 失败明细（含明文），仅 getJobFailures 显式拉取，绝不广播
 *   pokefleet_log             —— 环形运行日志
 */

const STORE_KEY = 'pokefleet_jobs';
const ITEMS_PREFIX = 'pokefleet_jobitems_';
const FAIL_PREFIX = 'pokefleet_jobfail_';
const LOG_KEY = 'pokefleet_log';
const MAX_LOG = 500;

/** @typedef {'running'|'waiting'|'done'|'stopped'|'error'} JobState */

/** UI 契约里 job 的字段集合（§1）。emit / getState / listJobs 一律只暴露这些。 */
const PUBLIC_FIELDS = ['id', 'kind', 'state', 'total', 'done', 'ok', 'failed', 'message', 'startedAt', 'lastProgressAt', 'finishedAt'];
const TERMINAL_STATES = new Set(['done', 'stopped', 'error']);

// ——— 作业元数据缓存（F3：single-flight，杜绝冷启动并发覆盖） ———

let cache = null;
let loadPromise = null;

async function load() {
  if (cache) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      const got = await chrome.storage.local.get(STORE_KEY);
      cache = got[STORE_KEY] ?? {};
      loadPromise = null;
      return cache;
    })();
  }
  return loadPromise;
}

async function persist() {
  await chrome.storage.local.set({ [STORE_KEY]: cache });
}

function newId() {
  return `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** F13：进入终态就打 finishedAt，createJob 与 patchJob 复用同一处逻辑，避免空 job 永不 prune。 */
function stampFinished(job) {
  if (TERMINAL_STATES.has(job.state) && !job.finishedAt) job.finishedAt = Date.now();
}

/** F9：把内部作业对象投影成 UI 契约字段，剥掉 items/游标/gap 等内部/明文数据。 */
export function publicJob(job) {
  if (!job) return null;
  const out = {};
  for (const key of PUBLIC_FIELDS) out[key] = job[key];
  return out;
}

export async function createJob(kind, fields = {}, items = null) {
  const jobs = await load();
  const job = {
    id: newId(),
    kind,
    state: 'running',
    total: 0,
    done: 0,
    ok: 0,
    failed: 0,
    message: '',
    startedAt: Date.now(),
    finishedAt: null,
    ...fields,
  };
  stampFinished(job);
  jobs[job.id] = job;
  await persist();
  if (Array.isArray(items)) {
    await chrome.storage.local.set({ [ITEMS_PREFIX + job.id]: items });
  }
  return job;
}

export async function getJob(id) {
  const jobs = await load();
  return jobs[id] ?? null;
}

/** 返回完整内部元数据（供 background 调度 / rehydrate 用），排序后由调用方决定是否 publicJob 投影。 */
export async function listJobs() {
  const jobs = await load();
  return Object.values(jobs).sort((a, b) => b.startedAt - a.startedAt);
}

export async function patchJob(id, patch) {
  const jobs = await load();
  const job = jobs[id];
  if (!job) return null;
  // Polling and internal bookkeeping must not make a stalled job look fresh.
  if (['done','ok','failed','state','message'].some(key => Object.hasOwn(patch, key) && job[key] !== patch[key])) {
    job.lastProgressAt = Date.now();
  }
  Object.assign(job, patch);
  stampFinished(job);
  await persist();
  return job;
}

export async function removeJob(id) {
  const jobs = await load();
  delete jobs[id];
  await persist();
  await chrome.storage.local.remove([ITEMS_PREFIX + id, FAIL_PREFIX + id]);
}

/** 清掉已结束且超过 24h 的作业（连同 items/failures 明文），避免 storage 无限增长。 */
export async function pruneJobs(maxAgeMs = 86_400_000) {
  const jobs = await load();
  const cutoff = Date.now() - maxAgeMs;
  const dead = [];
  for (const [id, job] of Object.entries(jobs)) {
    if (job.finishedAt && job.finishedAt < cutoff) dead.push(id);
  }
  if (!dead.length) return;
  for (const id of dead) delete jobs[id];
  await persist();
  await chrome.storage.local.remove(dead.flatMap((id) => [ITEMS_PREFIX + id, FAIL_PREFIX + id]));
}

// ——— items（明文，独立 key，一次写入逐步读取） ———

export async function readJobItems(id) {
  const key = ITEMS_PREFIX + id;
  const got = await chrome.storage.local.get(key);
  return got[key] ?? [];
}

/**
 * 作业进终态就立刻抹掉明文 items（账号+密码）。
 *
 * 原来靠 pruneJobs 的 24 小时兜底，等于 1327 行账号密码在 chrome.storage.local
 * 明文躺一天。浏览器配置目录被拷走就全泄了。作业跑完之后这份数据没有任何用处
 * （续跑靠 cursor，重试靠 failures），没有理由留着。
 */
export async function dropJobItems(id) {
  await chrome.storage.local.remove(ITEMS_PREFIX + id);
}

/**
 * 抹掉失败明细里的密码，只留账号名和原因。
 * 重试时用不到密码 —— retryFailed 会提示用户重新载入源文件，
 * 这比让密码在 storage 里留一天划算。
 */
/**
 * 失败记录的保留策略。
 *
 * 我之前把失败记录里的密码也一并抹掉了 —— **那是过度收缩，把重试功能废了。**
 * 权衡应该是这样：
 *
 * · items（整份源表格，可能 1327 行密码）→ 作业一结束就删。
 *   它的唯一用途是驱动本次导入，跑完就是纯负担。
 * · failures（失败的几十行）→ **保留密码**。它正是"重试"唯一需要的东西，
 *   量小得多，而且不留着的话你就得重新翻源文件手动挑出失败的那几个 ——
 *   这才是真实成本。
 *
 * 兜底：超过保留期自动脱敏，界面上也能一键清。
 */
const FAILURE_SECRET_TTL_MS = 7 * 24 * 60 * 60_000;

/** 按时间兜底脱敏：过了保留期的失败记录，密码自动抹掉。 */
export async function expireFailureSecrets(id, ttlMs = FAILURE_SECRET_TTL_MS) {
  const key = FAIL_PREFIX + id;
  const cur = await readJobFailures(id);
  if (!cur.length) return 0;
  const cutoff = Date.now() - ttlMs;
  let changed = 0;
  for (const f of cur) {
    if (f.password && Number(f.at ?? 0) > 0 && Number(f.at) < cutoff) {
      delete f.password;
      f.secretExpired = true;
      changed += 1;
    }
  }
  if (changed) await chrome.storage.local.set({ [key]: cur });
  return changed;
}

/** 用户主动清除某个作业失败记录里的密码。 */
export async function redactJobFailures(id) {
  const key = FAIL_PREFIX + id;
  const cur = await readJobFailures(id);
  if (!cur.length) return 0;
  let changed = 0;
  for (const f of cur) {
    if (f.password) { delete f.password; f.secretCleared = true; changed += 1; }
  }
  if (changed) await chrome.storage.local.set({ [key]: cur });
  return changed;
}

// ——— failures（明文，独立 key，逐步追加） ———

export async function readJobFailures(id) {
  const key = FAIL_PREFIX + id;
  const got = await chrome.storage.local.get(key);
  return got[key] ?? [];
}

/**
 * 追加失败明细。每个作业每步只从**单一调用点**写一次（import 串行、batch 每 chunk 汇总后一次写），
 * 因此不存在同 key 并发写竞态。
 */
export async function appendJobFailures(id, newFailures) {
  if (!newFailures?.length) return readJobFailures(id);
  const key = FAIL_PREFIX + id;
  const cur = await readJobFailures(id);
  // 打时间戳：密码的 7 天兜底过期要靠它。没有 at 的旧记录不会被误清。
  const now = Date.now();
  cur.push(...newFailures.map((f) => (f.at ? f : { ...f, at: now })));
  await chrome.storage.local.set({ [key]: cur });
  return cur;
}

// ——— 运行日志（F10：模块级 cache，push 同步入内存，杜绝并发读改写丢日志） ———

let logCache = null;
let logLoadPromise = null;

async function loadLog() {
  if (logCache) return logCache;
  if (!logLoadPromise) {
    logLoadPromise = (async () => {
      const got = await chrome.storage.local.get(LOG_KEY);
      logCache = got[LOG_KEY] ?? [];
      logLoadPromise = null;
      return logCache;
    })();
  }
  return logLoadPromise;
}

export async function appendLog(level, text) {
  const lines = await loadLog();
  const line = { ts: Date.now(), level, text };
  lines.push(line);
  if (lines.length > MAX_LOG) lines.splice(0, lines.length - MAX_LOG);
  await chrome.storage.local.set({ [LOG_KEY]: lines });
  return line;
}

export async function readLog() {
  return loadLog();
}

export async function clearLog() {
  logCache = [];
  await chrome.storage.local.remove(LOG_KEY);
}
