/**
 * 破坏性操作互斥锁 —— **按资源分，不是一把大锁。**
 *
 * 为什么要有锁：轮换、批量上下号、派发/停任务都在改同一份在线会话状态，
 * 同时来就会互相踩（一边在上号，另一边在收队，号会被漏在线上）。
 *
 * 为什么必须分资源：**加账号根本不碰在线状态。**
 * 它只调创建凭据的接口，一个 session 接口都不碰。把它和轮换互斥纯属误伤 ——
 * 你导 2000 个号要跑几小时，那几小时里连轮换都起不来。
 *
 * 所以分成两把独立的锁：
 *   session —— 轮换、上号、下号、编队、派任务、停任务、踢号
 *   account —— 批量导入（加号）
 * 两把锁互不干涉，可以同时持有。同一把锁内部才互斥。
 *
 * MV3 的 service worker 随时会被回收，所以锁必须落 chrome.storage.local，
 * 不能只用进程内布尔值。串行 promise 挡同一 SW 内的竞态，持久快照负责
 * 浏览器重启/扩展更新后的续跑。
 */

export const RESOURCE = {
  /** 会改动在线会话与任务：轮换、批量上下号、派发、停任务、踢号 */
  SESSION: 'session',
  /** 只创建凭据，完全不碰在线状态：批量导入 */
  ACCOUNT: 'account',
};

/** 每种资源一个独立的 storage key，天然互不干涉。 */
const KEY_OF = {
  [RESOURCE.SESSION]: 'pokefleet_operation_lock_v1',
  [RESOURCE.ACCOUNT]: 'pokefleet_operation_lock_account_v1',
};

/** 兼容旧代码里直接引用这个常量的地方。 */
export const OPERATION_LOCK_KEY = KEY_OF[RESOURCE.SESSION];

/** worker → 资源。没列出的按 SESSION 处理（保守，宁可多锁不可漏锁）。 */
const WORKER_RESOURCE = {
  import: RESOURCE.ACCOUNT,
  valueLabel: RESOURCE.ACCOUNT,
  activate: RESOURCE.SESSION,
  deactivate: RESOURCE.SESSION,
  kill: RESOURCE.SESSION,
  dispatch: RESOURCE.SESSION,
  stop: RESOURCE.SESSION,
  onboard: RESOURCE.SESSION,
  // 名字对照扫描要把号一个个上线才能读游戏内名字 —— 真的会抢会话槽位，
  // 所以它和轮换互斥是对的，不能为了"能同时干活"把它挪到 account 锁。
  // 缓解办法是让它跑得快（并发 3）+ 能随时暂停，而不是假装它不冲突。
  profile: RESOURCE.SESSION,
};

export function resourceOfWorker(worker) {
  return WORKER_RESOURCE[worker] ?? RESOURCE.SESSION;
}

export function blocksSessionSchedule(job) {
  return ['running', 'waiting', 'paused'].includes(job.state)
    && resourceOfWorker(job.worker ?? job.kind) === RESOURCE.SESSION;
}

function keyOf(resource) {
  return KEY_OF[resource] ?? KEY_OF[RESOURCE.SESSION];
}

/**
 * 正常作业每个 chunk、轮换每个 phase 都会续租。
 * 七天只是防御极端长挂机；bootstrap 还会按真实 job/fleet 状态清理孤儿锁，
 * 不依赖纯时间判断。
 */
const LEASE_MS = 7 * 24 * 60 * 60_000;

let serial = Promise.resolve();

function transact(fn) {
  const run = serial.then(fn, fn);
  serial = run.catch(() => {});
  return run;
}

async function readUnlocked(resource) {
  const key = keyOf(resource);
  const got = await chrome.storage.local.get(key);
  return got[key] ?? null;
}

async function writeUnlocked(resource, lock) {
  const key = keyOf(resource);
  if (lock) await chrome.storage.local.set({ [key]: lock });
  else await chrome.storage.local.remove(key);
}

function active(lock) {
  return lock && Number(lock.expiresAt ?? 0) > Date.now();
}

/** 查某个资源当前被谁占着。不传就查 session（最常用的那把）。 */
export async function currentOperation(resource = RESOURCE.SESSION) {
  return transact(async () => {
    const lock = await readUnlocked(resource);
    if (lock && !active(lock)) {
      await writeUnlocked(resource, null);
      return null;
    }
    return lock;
  });
}

/** 一次拿到所有资源的占用情况，给界面显示用。 */
export async function allOperations() {
  const out = {};
  for (const r of Object.values(RESOURCE)) {
    const lock = await readUnlocked(r);
    out[r] = active(lock) ? lock : null;
  }
  return out;
}

export async function acquireOperation({ owner, kind, label, resource = RESOURCE.SESSION }) {
  if (!owner) throw new Error('互斥锁缺少 owner');
  return transact(async () => {
    const now = Date.now();
    const cur = await readUnlocked(resource);
    // 只和**同一把锁**里的其他持有者冲突。
    // 加号占的是 account 锁，轮换占的是 session 锁，两者永远不会在这里相遇。
    if (active(cur) && cur.owner !== owner) {
      const err = new Error(`当前正在执行「${cur.label || cur.kind || '其他操作'}」，请先停止或等待完成`);
      err.code = 'OPERATION_BUSY';
      err.operation = cur;
      err.resource = resource;
      throw err;
    }
    const next = {
      owner,
      resource,
      kind: kind || cur?.kind || 'operation',
      label: label || cur?.label || '后台操作',
      acquiredAt: cur?.owner === owner ? (cur.acquiredAt ?? now) : now,
      heartbeatAt: now,
      expiresAt: now + LEASE_MS,
    };
    await writeUnlocked(resource, next);
    return next;
  });
}

/**
 * 续租。owner 不匹配就静默失败（返回 false）——
 * 说明锁已经被别人接管，这时候硬续只会覆盖掉正确的持有者。
 */
export async function renewOperation(owner, resource = null) {
  return transact(async () => {
    // 不指定资源就自动找：一个 owner 只会持有一把锁
    const targets = resource ? [resource] : Object.values(RESOURCE);
    for (const r of targets) {
      const cur = await readUnlocked(r);
      if (cur && cur.owner === owner) {
        const now = Date.now();
        await writeUnlocked(r, { ...cur, heartbeatAt: now, expiresAt: now + LEASE_MS });
        return true;
      }
    }
    return false;
  });
}

export async function transferOperation(fromOwner, toOwner, patch = {}) {
  return transact(async () => {
    for (const r of Object.values(RESOURCE)) {
      const cur = await readUnlocked(r);
      if (!cur || cur.owner !== fromOwner) continue;
      const now = Date.now();
      const next = {
        ...cur, ...patch,
        owner: toOwner,
        resource: r,
        heartbeatAt: now,
        expiresAt: now + LEASE_MS,
      };
      await writeUnlocked(r, next);
      return next;
    }
    throw new Error('互斥锁已被其他操作接管');
  });
}

/**
 * 释放。不指定资源就把这个 owner 持有的所有锁都放掉 ——
 * 之前只查 session 那把，account 锁永远释放不掉，
 * 导入完成后加号功能就再也用不了了。
 */
export async function releaseOperation(owner, { force = false, resource = null } = {}) {
  return transact(async () => {
    const targets = resource ? [resource] : Object.values(RESOURCE);
    let released = false;
    for (const r of targets) {
      const cur = await readUnlocked(r);
      if (!cur) continue;
      if (!force && cur.owner !== owner) continue;
      await writeUnlocked(r, null);
      released = true;
    }
    return released;
  });
}

/** 仅供 bootstrap 按真实持久状态判定锁已无主后清理。 */
export async function clearOperationLock(resource = null) {
  return releaseOperation(null, { force: true, resource });
}
