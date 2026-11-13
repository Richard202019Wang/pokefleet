/**
 * 保留账号（多大号）：全局单例，跨方案、跨轮换、跨 SW 生死恒定生效。
 *
 * 语义（对齐 LPM 的 keepNames / keepSessionLabels）：
 *   被标记的号 **全程在线**，不参与普通批量操作、不会被下号/解编队。
 *   例外：当同一个号被当前轮换明确指定为互动主/副大号时，允许轮换对它派发与停止任务；
 *   “保留”保护的是在线会话，不应把互动角色本身锁死。
 *   与 session/focus 的"大号"无关 —— 服务端只认一个 focus，保留号可以有任意多个。
 *
 * 与旧版（pokefleet_keep_ids 纯 id 数组）的区别，以及为什么要改：
 *   ① 加了 names。凭据被删除重建后 credential_id 会变，纯 id 保护**静默失效**，
 *      而账号名不会变。LPM 当年为了同一个问题搞出了"冻结 username 队列"。
 *   ② 判定从"handler 入口过滤一次"下沉到 API 层守卫。入口过滤依赖每个调用点都记得调
 *      stripKeepIds，漏一处就穿。守卫下沉之后，保留号在物理上打不到。
 *
 * 名字用【精确匹配】而非子串：LPM automation.js:8982 用的是 text.includes(name)，
 * 'apex2' 会连带命中 'apex20'；strict_patch.js:220 后来收紧成 Set 精确比对。直接用收紧版。
 */

const KEEP_KEY = 'pokefleet_keep';
/** 旧键，只读一次做迁移。 */
const LEGACY_KEY = 'pokefleet_keep_ids';
/**
 * 名字 → id 的解析结果快照。
 * 存在的意义：SW 冷启动后 credentials 还没拉到，守卫此刻若只认内存就会 fail-open。
 * 落盘一份上次解析结果，保证守卫**任何时刻**都有可用的保护集合。
 */
const RESOLVED_KEY = 'pokefleet_keep_resolved';

const DEFAULTS = { ids: [], names: [], autoOnline: true };

/** 归一化：去首尾空白 + 转小写。比对前两边都要过这一道。 */
const norm = (v) => String(v ?? '').trim().toLowerCase();

// ——— 单例缓存（single-flight，与 jobs.js / presets.js 同构） ———

let cache = null;
let loadPromise = null;

/** 解析出的受保护 id 集合。credentials 每次刷新时重算。 */
let resolvedIds = new Set();
let resolvedLoaded = false;
let matchesByName = {};
let legacyNameIds = [];
let lastCredentials = null;

/** 离线测试隔离：正式运行不会调用。 */
export function resetKeepCacheForTests() {
  cache = null;
  loadPromise = null;
  resolvedIds = new Set();
  resolvedLoaded = false;
  matchesByName = {};
  legacyNameIds = [];
  lastCredentials = null;
}

async function load() {
  if (cache) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      const got = await chrome.storage.local.get([KEEP_KEY, LEGACY_KEY, RESOLVED_KEY]);

      if (got[KEEP_KEY]) {
        cache = { ...DEFAULTS, ...got[KEEP_KEY] };
      } else if (Array.isArray(got[LEGACY_KEY])) {
        // 旧版迁移：纯 id 数组 → 新结构。names 留空，用户可以后续补。
        cache = { ...DEFAULTS, ids: got[LEGACY_KEY].map(Number).filter(Number.isFinite) };
        await chrome.storage.local.set({ [KEEP_KEY]: cache });
      } else {
        cache = { ...DEFAULTS };
      }

      // 守卫的兜底集合：显式 ids 永远算数，落盘的解析结果补上按名字命中的那些。
      const snapshot = got[RESOLVED_KEY];
      matchesByName = snapshot?.byName ?? {};
      legacyNameIds = Array.isArray(snapshot)
        ? snapshot.map(Number).filter(id => !cache.ids.includes(id))
        : snapshot?.legacyNameIds ?? [];
      rebuild(cache);
      resolvedLoaded = true;

      loadPromise = null;
      return cache;
    })();
  }
  return loadPromise;
}

function rebuild(k) {
  if (!k.names.length) legacyNameIds = [];
  if (lastCredentials) {
    const wanted = new Set(k.names);
    const matches = new Map();
    for (const c of lastCredentials) {
      for (const name of new Set([norm(c.auth_username), norm(c.label)])) {
        if (!wanted.has(name)) continue;
        if (!matches.has(name)) matches.set(name, []);
        matches.get(name).push(Number(c.id));
      }
    }
    matchesByName = Object.fromEntries(matches);
    legacyNameIds = [];
  }
  resolvedIds = new Set([...k.ids.map(Number), ...legacyNameIds]);
  for (const name of k.names) {
    if (Object.hasOwn(matchesByName, name)) {
      for (const id of matchesByName[name]) resolvedIds.add(Number(id));
    }
  }
}

function persist() {
  return chrome.storage.local.set({
    [KEEP_KEY]: structuredClone(cache),
    [RESOLVED_KEY]: {byName: matchesByName, legacyNameIds},
  });
}

// ——— 读写 ———

/** @returns {Promise<{ids:number[], names:string[], autoOnline:boolean}>} */
export async function getKeep() {
  const k = await load();
  return { ids: [...k.ids], names: [...k.names], autoOnline: k.autoOnline };
}

/** 兼容旧协议：只返回显式 id 列表。popup 的图钉状态用这个。 */
export async function listKeepIds() {
  const k = await load();
  return [...k.ids];
}

export async function setKeep({ ids, names, autoOnline } = {}) {
  const k = await load();
  if (Array.isArray(ids)) {
    k.ids = [...new Set(ids.map(Number).filter(Number.isFinite))];
  }
  if (Array.isArray(names)) {
    // 归一化后去重，空串丢掉
    k.names = [...new Set(names.map(norm).filter(Boolean))];
  }
  if (typeof autoOnline === 'boolean') k.autoOnline = autoOnline;
  rebuild(k);
  await persist();
  return getKeep();
}

/** 兼容旧协议 setKeepIds。 */
export async function setKeepIds(credentialIds) {
  if (!Array.isArray(credentialIds)) throw new Error('credentialIds 必须是数组');
  const k = await setKeep({ ids: credentialIds });
  return k.ids;
}

// ——— 名字 → id 解析 ———

/**
 * 用最新的凭据列表重算受保护集合。buildState / phaseConnect 拿到 credentials 后调一次。
 * 解析结果落盘，保证 SW 冷启动时守卫不会 fail-open。
 *
 * @param {Array<{id:number, label?:string, auth_username?:string}>} credentials
 */
export async function refreshFromCredentials(credentials) {
  const k = await load();
  if (!Array.isArray(credentials)) return resolvedIds;

  // All callers supply the full credential roster. A deleted CID cannot
  // reserve a session. Keep name rules so a recreated account still matches.
  if (credentials.length && credentials.every(c => c?.id != null && Number.isFinite(Number(c.id)))) {
    const present = new Set(credentials.map(c => Number(c.id)));
    k.ids = k.ids.map(Number).filter(id => present.has(id));
  }
  lastCredentials = credentials;
  rebuild(k);
  resolvedLoaded = true;
  await persist();
  return resolvedIds;
}

/**
 * 当前受保护的 id 集合（显式 ids ∪ 按名字命中的）。
 * 同步版本，供守卫在热路径上零 await 调用；未加载时退回空集，由 ensureLoaded 兜底。
 */
export function protectedIdsSync() {
  return resolvedIds;
}

export async function protectedIds() {
  if (!resolvedLoaded) await load();
  return resolvedIds;
}

/** 单号判定。id 已知就够了，名字在 refreshFromCredentials 时已经折算进 resolvedIds。 */
export async function isKept(credentialId) {
  const set = await protectedIds();
  return set.has(Number(credentialId));
}

/**
 * 从一批 id 里剔掉保留号。
 * @returns {{ids:number[], removed:number[]}}
 */
export async function strip(credentialIds) {
  const set = await protectedIds();
  const ids = [];
  const removed = [];
  for (const raw of credentialIds ?? []) {
    const id = Number(raw);
    (set.has(id) ? removed : ids).push(id);
  }
  return { ids, removed };
}

// ——— API 层守卫 ———

/**
 * 保留号被拦截时抛这个。调用方（mapConcurrent 的结果、runTeardown 等）按普通失败处理即可，
 * 但归因上它不是"号出问题了"，不该计入 quarantine —— classifyFailure 里认 kind:'kept'。
 */
export class KeptAccountError extends Error {
  constructor(credentialId, action) {
    super(`账号 ${credentialId} 是保留账号，已阻止「${action}」`);
    this.name = 'KeptAccountError';
    this.credentialId = credentialId;
    this.action = action;
    this.kept = true;
  }
}

/**
 * 把守卫装到 LpmApi 实例上。**在 background 里创建 api 之后立刻调用一次。**
 *
 * 拦截的动作（全是"会让号掉线或掉任务"的）：
 *   deactivate / untether / stopTask / pauseTask / tether(follower) / createTask
 * 放行的：activate / focus / 各种只读查询 —— 保留号本来就该在线，上号是帮它，不是害它。
 * 当前互动主/副大号额外放行 createTask / stopTask / pauseTask；是否属于互动大号由调用方
 * 的 allowTaskControl 回调动态判定。deactivate / untether 等在线保护永远不放行。
 *
 * 特别地：deactivate() **不传 id 表示全部下线**，无法排除保留号，一律拒绝。
 * 现有 killSessions 那条路走的正是这个签名。
 *
 * @param {object} api      LpmApi 实例
 * @param {object} deps     { log, allowTaskControl }；后者仅为当前互动大号开放任务生命周期
 */
export function installKeepGuard(api, { log, allowTaskControl, allowManualDisconnect } = {}) {
  const warn = (msg) => { try { log?.('warn', msg); } catch { /* 日志挂了不能连累业务 */ } };

  const canControlTask = async (credentialId) => {
    if (typeof allowTaskControl !== 'function') return false;
    try {
      return await allowTaskControl(Number(credentialId)) === true;
    } catch {
      // 角色状态读不到时 fail closed：宁可明确拦住，也不能误放一个普通保留号。
      return false;
    }
  };

  const block = (credentialId, action) => {
    warn(`🔒 已阻止对保留账号 ${credentialId} 的「${action}」操作`);
    throw new KeptAccountError(credentialId, action);
  };

  /**
   * 包一层：第一个参数是 credentialId 的方法。
   * 方法不存在就跳过 —— 守卫是安全层，绝不能因为某个方法改名/被删就让整个扩展起不来。
   */
  const guardByCred = (name, action, { taskControl = false } = {}) => {
    if (typeof api[name] !== 'function') return;
    const orig = api[name].bind(api);
    api[name] = async (credentialId, ...rest) => {
      if (await isKept(credentialId)) {
        if (!(allowManualDisconnect?.(credentialId, rest[0]) === true || taskControl && await canControlTask(credentialId))) block(credentialId, action);
      }
      return orig(credentialId, ...rest);
    };
  };

  /** 包一层：第一个参数是 taskId 的方法（要先反查归属）。 */
  const guardByTask = (name, action, { taskControl = false } = {}) => {
    if (typeof api[name] !== 'function') return;
    const orig = api[name].bind(api);
    api[name] = async (taskId, ...rest) => {
      const owner = taskOwners.get(String(taskId));
      if (owner != null && await isKept(owner)) {
        if (!(allowManualDisconnect?.(owner, rest[0]) === true || taskControl && await canControlTask(owner))) block(owner, action);
      }
      return orig(taskId, ...rest);
    };
  };

  // —— deactivate：额外禁掉"无参 = 全部下线" ——
  const origDeactivate = api.deactivate.bind(api);
  api.deactivate = async (credentialId, ...rest) => {
    if (credentialId == null) {
      warn('🔒 已阻止「全部下线」：该调用无法排除保留账号，请显式传入 credential_id');
      throw new KeptAccountError('*', '全部下线');
    }
    if (await isKept(credentialId) && allowManualDisconnect?.(credentialId, rest[0]) !== true) block(credentialId, '下号');
    return origDeactivate(credentialId, ...rest);
  };

  guardByCred('untether', '解编队');
  guardByCred('createTask', '派发任务', { taskControl: true });
  guardByCred('createTaskEnsured', '派发任务', { taskControl: true });

  // —— tether：leader 可以是保留号（大号带队合理），follower 不行（会被当工具号收掉）——
  if (typeof api.tether === 'function') {
    const origTether = api.tether.bind(api);
    api.tether = async (leaderId, followerId) => {
      if (await isKept(followerId)) block(followerId, '编队为跟随者');
      return origTether(leaderId, followerId);
    };
  }

  // —— stopTask / pauseTask 拿到的是 taskId，需要先反查归属 ——
  // 反查表由 noteTaskOwners() 在每次 listTasks 之后填充；查不到就放行，
  // 因为拿不准归属时误拦会让收队卡死，而保留号的任务本来就不该被本批 taskIds 收录。
  guardByTask('stopTask', '停止任务', { taskControl: true });
  guardByTask('pauseTask', '暂停任务', { taskControl: true });

  // listTasks 之后自动记账，调用方不用管
  if (typeof api.listTasks === 'function') {
    const origListTasks = api.listTasks.bind(api);
    api.listTasks = async (...args) => {
      const tasks = await origListTasks(...args);
      noteTaskOwners(tasks);
      return tasks;
    };
  }

  return api;
}

/** taskId → credential_id。上限防止长期运行无限增长。 */
const taskOwners = new Map();
const MAX_TASK_OWNERS = 2000;

export function noteTaskOwners(tasks) {
  for (const t of tasks ?? []) {
    if (t?.id == null || t?.credential_id == null) continue;
    taskOwners.set(String(t.id), Number(t.credential_id));
  }
  if (taskOwners.size > MAX_TASK_OWNERS) {
    const excess = taskOwners.size - MAX_TASK_OWNERS;
    let i = 0;
    for (const k of taskOwners.keys()) {
      taskOwners.delete(k);
      if (++i >= excess) break;
    }
  }
}

// ——— 在线自愈：保留号掉线就补回来 ———

/**
 * 保留号"全程在线"是语义承诺，不是尽力而为。每批 connect 之前跑一次：
 * 发现该在线却不在线的保留号，补一次 activate。
 *
 * 注意：这一步在**算容量之前**做，这样补上线占掉的槽位会体现在随后的 sessionStatus 里，
 * 不会让本批多挑号然后超额失败。
 *
 * @param {object}  api
 * @param {Map<number, object>} sessions  credential_id → session（来自 sessionStatus）
 * @param {(level:string, text:string)=>Promise<any>} log
 * @returns {Promise<number>} 补上线成功的个数
 */
export async function reviveKept(api, sessions, log) {
  const k = await load();
  if (!k.autoOnline) return 0;
  const set = await protectedIds();
  const offline = [...set].filter((id) => !sessions.has(id));
  if (!offline.length) return 0;

  let ok = 0;
  for (const id of offline) {
    try {
      await api.activate(id);
      ok += 1;
      await log?.('info', `🔒 保留账号 ${id} 掉线，已补上线`);
    } catch (err) {
      await log?.('warn', `🔒 保留账号 ${id} 补上线失败：${err?.message ?? err}`);
    }
  }
  return ok;
}

/**
 * 保留号应当占用的槽位数（含当前不在线的）。
 * phaseConnect 算容量时要把这部分预留出去，否则保留号一旦掉线，
 * 它的槽位会被下一批工具号吃掉，之后再也补不回来 —— LPM 的
 * `maxBatchSize = capacity - keepNames.length` 就是防这个。
 */
export async function reservedSlots() {
  const set = await protectedIds();
  return set.size;
}
