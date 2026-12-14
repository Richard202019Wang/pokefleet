import {createTaskHub} from './lib/task_hub.js';
import {accountActivity} from './lib/account_activity.js';
import {activityKinds, dailyActivities} from './lib/batch_overview.js';
import {trainingBatchAccountIds} from './lib/training_batch_store.js';
import {inviteWindow,labelDirectoryCheck,inviteReceipts,valueActionPage} from './lib/invite_capacity.js';
import {sendValueInvites,friendCodes} from './lib/value_actions.js';
import { createShopPurchase, SHOP_ALARM } from './lib/shop_purchase.js';
import {createTrainingSessions} from './lib/training_sessions.js';
import {freezeReservationAccounts} from './lib/reservation_accounts.js';
import {installAdventureTasks} from './lib/adventure_effect.js';
import {authFailureKind, apiErrorDetails} from './lib/auth_failure.js';
import {renameBlockers,renameDiagnostic,RENAME_ARCHIVES} from './lib/rename_recovery.js';
import { planPagePresetReplacement } from './lib/page_presets.js';
import {createRegionRelay,RELAY_ALARM} from './lib/region_relay.js';
import {createDailyInteraction,DAILY_ALARM} from './lib/daily_interaction.js';
import {createRosterService} from './lib/roster_service.js';
import {getAccountSnapshot} from './lib/inventory_db.js';
import {parallelCount,createAccountParallel} from './lib/account_parallel.js';
import {createRenameNames} from './lib/rename_names.js';
import {createTrainerRename,RENAME_ALARM} from './lib/trainer_rename.js';
import {captureSchemeConfig} from './lib/scheme_preset_snapshot.js';
import {equivalent,schemeDifferences} from './lib/scheme_versions.js';
import {bindPresetConfig} from './lib/preset_binding.js';
import {createMaxReference} from './lib/max_reference.js';
import {createDisconnectAll,DISCONNECT_ALARM} from './lib/disconnect_all.js';
import {createCollectionAuditor} from './lib/collection_audit.js';
import {Reservations,RESERVATION_ALARM} from './lib/reservations.js';
import { normalizeImportGap, importRetryWait } from './lib/import_timing.js';
/**
 * PokeFleet service worker —— 指令路由 + 作业调度。
 *
 * 为什么用 chrome.alarms 而不是 setTimeout：MV3 的 SW 会被回收（① 空闲 30s；
 * ② 单次活动 >5min；③ **fetch 响应 >30s 未到达**）。加号请求同步阻塞 30–120s，
 * 必落 alarm 才能跨越 SW 生死续跑。
 *
 * 调度统一为**一条持久化 pipeline**（F4）：import 与 batch 共用 runJob，
 * 差异只在 worker 函数与 chunk/并发/间隔（配置开关）。job 元数据落
 * pokefleet_jobs，明文 items/failures 走独立 key（F9），全部靠 alarm 续跑。
 *
 * 编队轮换是独立阶段机（lib/fleet.js），跑自己的 pokefleet_fleet alarm；
 * 但所有会改动账号/任务/会话的入口共用持久化全局互斥锁，避免轮换、手动作业
 * 和预约在同一批号上并发抢状态。
 */

import {createBannedCleanup,bannedCredential} from './lib/banned_cleanup.js';
import { LpmApi, ApiError, TASK_TYPES, TASK_TERMINAL_STATUSES, ONLINE_STATUSES, DEFAULT_TIMEOUT_MS } from './lib/api.js';
import {
  createJob, getJob, listJobs, patchJob, pruneJobs, readJobItems, readJobFailures, appendJobFailures, appendLog, readLog, clearLog, publicJob, dropJobItems, redactJobFailures, expireFailureSecrets, removeJob,
} from './lib/jobs.js';
import * as presets from './lib/presets.js';
import * as fleet from './lib/fleet.js';
import {buildOutlook,occupancySessionKeys} from './lib/session_outlook.js';
import { FleetGroups, GROUP_OWNER, needsCleanup, refreshDefaultBudget } from './lib/fleet_groups.js';
import * as keep from './lib/keep.js';
import * as notify from './lib/notify.js';
import * as schemes from './lib/schemes.js';
import * as operationLock from './lib/operation_lock.js';
import {sortAccountCredentials} from './lib/account_selection.js';
import {INVENTORY_RUN_KEY,captureRankKey,inventoryProgress,remainingInventoryIds} from './lib/inventory_run.js';
import {getMeta,setMeta,publishCaptureRanking} from './lib/inventory_db.js';
import * as inventoryCapture from './lib/inventory_capture.js';
import * as inventoryDrive from './lib/inventory_drive.js';
import { createInventoryActions } from './lib/inventory_actions.js';
import { createTraining, TRAINING_ALARM } from './lib/training.js';
import { getStoredPokemon, applyTrainingSnapshot } from './lib/inventory_db.js';
import { createBatchCandy } from './lib/fleet_candy.js';
import { updateAccountItems, getAccounts, replaceAccountSnapshot } from './lib/inventory_db.js';
import { createCapacityCandy } from './lib/capacity_candy.js';
import { createCapacityStatusReader } from './lib/capacity_status.js';
import { createCapacityCleanup } from './lib/capacity_cleanup.js';
import * as rolePresets from './lib/role_presets.js';
import { mapConcurrent } from './lib/util.js';
import {
  saveAuthCredentials, loadAuthCredentials, getAuthVaultStatus, clearAuthCredentials,
} from './lib/auth_vault.js';

const api = new LpmApi();
let trainingHeartbeat=null, trainingTimer=null, trainingWakeAt=0;
const training=createAccountParallel({kind:'training',makeWorker:createTraining,options:{loadMaxReference:()=>maxReference.get(),api,storage:chrome.storage.local,lock:operationLock,getPokemon:getStoredPokemon,
  isProtected:async cid=>(await keep.protectedIds()).has(Number(cid)),
  saveSnapshot:async(snapshot,keys,delta)=>{await applyTrainingSnapshot(snapshot,keys,delta);emit({evt:'trainingInventoryUpdated',credentialId:String(snapshot.account.credentialId),capturedAt:snapshot.capturedAt});},interruptCapture:inventoryCapture.interruptInventoryCapture,emit,
  loadCatalog:async()=>{const r=await fetch(chrome.runtime.getURL('inventory/catalogs/training.json'));if(!r.ok)throw Error('培养资料读取失败');return r.json();},
  wake:async ms=>{
    const when=Date.now()+ms;
    if(trainingTimer!==null && trainingWakeAt<=when)return;
    clearTimeout(trainingTimer);trainingWakeAt=when;
    trainingTimer=setTimeout(()=>{trainingTimer=null;trainingWakeAt=0;void training.tick();},ms);
    await chrome.alarms.create(TRAINING_ALARM,{when});
  },
  heartbeat:active=>{if(active&&!trainingHeartbeat)trainingHeartbeat=startHeartbeat();if(!active){stopHeartbeat(trainingHeartbeat);trainingHeartbeat=null;}},
}});
let shopProtectedRead;
const HEAL_ALARM='pokefleet_health_wake';
function shopProtectedAccounts() {
  if (!shopProtectedRead) shopProtectedRead = Promise.all([keep.protectedIds(), groups.anchors()])
    .then(([kept, anchors]) => new Set([...kept, ...anchors].map(Number))).finally(() => { shopProtectedRead = null; });
  return shopProtectedRead;
}
async function shopDirectory() {
  const data = await readRotationAccountDirectory();
  return { ...data, protectedIds: [...await shopProtectedAccounts()] };
}
async function healthDirectory() {
  const [data,status]=await Promise.all([shopDirectory(),api.sessionStatus({noAuthRetry:true})]);
  const online=new Set((status?.sessions??[]).filter(row=>ONLINE_STATUSES.has(String(row.status).toLowerCase())).map(row=>Number(row.credential_id)));
  return {...data,onlineRetained:data.protectedIds.filter(id=>online.has(id)),
    protectedIds:data.protectedIds.filter(id=>!online.has(id))};
}
function rotationRunner(health) {
  const alarm=health?HEAL_ALARM:SHOP_ALARM;
  let shopTimer, shopWakeAt=0, shopHeartbeat;
  const runner=createShopPurchase({health,
  api, storage: chrome.storage.local, lock: operationLock, directory: health?healthDirectory:shopDirectory,
  isProtected: async cid => (await shopProtectedAccounts()).has(cid),
  isProtectedNow: cid => keep.protectedIdsSync().has(cid),
  interruptCapture: inventoryCapture.interruptInventoryCapture,
  sessionOptions: { pollAttempts: 45, pollInterval: 600 },
  wake(ms) {
    const when = Date.now() + ms;
    if (shopTimer != null && shopWakeAt <= when) return;
    clearTimeout(shopTimer); shopWakeAt = when;
    shopTimer = setTimeout(() => { shopTimer = null; void runner.tick(); }, ms);
  },
  async setAlarm(on) {
    if (on) {
      await chrome.alarms.create(alarm, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
      if (!shopHeartbeat) shopHeartbeat = startHeartbeat();
    } else {
      clearTimeout(shopTimer); shopTimer = null;
      if (shopHeartbeat) stopHeartbeat(shopHeartbeat);
      shopHeartbeat = null; await chrome.alarms.clear(alarm);
    }
  }
});
  return runner;
}
const shopPurchase=rotationRunner(false), healthRotation=rotationRunner(true);
let renameTimer;
let renameAccountSnapshot=null;
let renameHistoryChain=Promise.resolve();
const renameShared={nameRegistry:createRenameNames(chrome.storage.local),historySerial:fn=>{const p=renameHistoryChain.then(fn);renameHistoryChain=p.catch(()=>{});return p;}};
const trainerRename=createAccountParallel({kind:'rename',makeWorker:opts=>createTrainerRename({...opts,...renameShared}),options:{api,storage:chrome.storage.local,lock:operationLock,
 isProtected:async cid=>(await keep.protectedIds()).has(Number(cid)),saveName:appendProfileRow,
 interruptCapture:inventoryCapture.interruptInventoryCapture,notify:emit,
 wake:async ms=>{clearTimeout(renameTimer);renameTimer=setTimeout(()=>void trainerRename.tick(),ms);await chrome.alarms.create(RENAME_ALARM,{when:Date.now()+ms});},
}});
const saveFreshItems = async (...args) => { await updateAccountItems(...args); emit({ evt: 'inventoryCaptured', credentialId: Number(args[0]) }); };
const inventoryActions = createInventoryActions({ api, storage: chrome.storage.local, saveItems: saveFreshItems,
  onSuccess: (id) => inventoryCapture.enqueueInventoryCapture([id], 'candy-used') });
const maxReference=createMaxReference({storage:chrome.storage.local,loadBase:async()=> (await fetch(chrome.runtime.getURL('inventory/catalogs/max-reference.json'))).json(),loadIdentity:async()=> (await fetch(chrome.runtime.getURL('inventory/catalogs/identity.json'))).json()});
const batchCandy = createBatchCandy({ api, storage: chrome.storage.local, saveItems: saveFreshItems, loadSmartData:async()=>({catalog:await training.catalog(),reference:await maxReference.get()}),
  saveSnapshot: async (snapshot,options) => { await replaceAccountSnapshot(snapshot,options); emit({ evt: 'inventoryCaptured', credentialId: Number(snapshot.account.credentialId) }); },
  onSuccess: (id) => inventoryCapture.enqueueInventoryCapture([id], 'batch-candy-used') });

/**
 * 保留账号守卫必须在**任何请求发出之前**装上。
 * 装完之后 deactivate / untether / tether(follower) 在物理上打不到保留号，
 * 普通保留号的任务控制同样被拦截；只有当前轮换明确指定的互动主/副大号可以
 * 派发和 Stop 任务（但仍绝不允许下线/解编队）。
 * log 用惰性包装，因为它在下面才定义。
 */
const adventure=installAdventureTasks(api,chrome.storage.local,{allow:async()=>{if(await disconnectAll.isHeld())throw Error('全部断开保护中');}});
keep.installKeepGuard(api, {
  log: (lvl, txt) => log(lvl, txt),
  allowManualDisconnect: (id, options) => disconnectAll.allow(id, options),
  allowTaskControl: async (credentialId) => (await groups.anchors())
    .some((id) => Number(id) === Number(credentialId)),
});

const capacityCandy = createCapacityCandy({ storage: chrome.storage.local, getAccounts, api, keep, fleet, lock: operationLock, restoreToken });
const capacityCleanup = createCapacityCleanup({ storage: chrome.storage.local, getAccounts, api, keep, fleet, lock: operationLock, restoreToken, presets });
const readCapacityStatus = createCapacityStatusReader({ fleet, candy:capacityCandy, cleanup:capacityCleanup });

const TOKEN_KEY = 'pokefleet_token';
const USER_KEY = 'pokefleet_user';
const JOB_ALARM_PREFIX = 'pokefleet_job_';
const AUTH_RECOVERY_KEY = 'pokefleet_auth_recovery_v1';
const AUTH_RECOVERY_ALARM = 'pokefleet_auth_recovery';
const AUTH_WATCHDOG_ALARM = 'pokefleet_auth_watchdog';
const AUTH_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 600_000];

/** Sequential import pacing is user controlled; actual server rate limits override it. */
const ADD_GAP_MS_DEFAULT = 60_000;


/**
 * 单步兜底：安全 alarm 必须排在 fetch 超时**之后**，否则每次长请求超时都会跟安全 alarm 抢跑。
 * 原来两者都是 150_000，是同一时刻，等于这层保护形同虚设。
 */
const MAX_STEP_MS = DEFAULT_TIMEOUT_MS + 30_000;
/** 心跳保活间隔：Chrome 官方 long-running fetch 保活写法（非万无一失，故第一层安全 alarm 不可省，F1）。 */
const HEARTBEAT_MS = 25_000;


// ——— 失败归因（F5/F7：先看 status，再看 message；顺序 ratelimit 先于 upstream） ———

const FAILURE_KINDS = [
  { kind: 'ratelimit', retryable: true, re: /every \d+\s*seconds?|rate.?limit|too many|slow down/i, reasonLabel: '触发限速' },
  { kind: 'upstream', retryable: true, re: /timed out|busy|temporarily blocking|try again|unavailable/i, reasonLabel: '上游繁忙' },
  { kind: 'duplicate', retryable: false, re: /already (exists|linked|added)|duplicate/i, reasonLabel: '账号已存在' },
  // F5：收紧 invalid，别再把 "Invalid token"/"expired session" 误判成密码错。
  { kind: 'invalid', retryable: false, re: /invalid (username|password|credential|login)|incorrect (username|password)|wrong (username|password)|authentication failed/i, reasonLabel: '账号或密码错误' },
];

function classifyFailure(err) {
  const message = apiErrorDetails(err);
  const name = err?.name;
  const status = err?.status;

  // 保留账号守卫拦下的。必须排在最前：如果落进 unknown（retryable:true），
  // phaseConnect 会走 recordFailure → quarantine++，等于保护动作反过来把号隔离掉。
  if (err?.kept === true) {
    return { kind: 'kept', retryable: false, reasonLabel: '保留账号已保护', message, protectedAcct: true };
  }

  // 传输层故障（Failed to fetch / 连接被拒 / DNS）。跟"这个号有问题"毫无关系，
  // 绝不能记 quarantine —— 昨天那次 378 次失败就是这么烧出来的。infra=true 让
  // phaseConnect 走熔断退避而不是继续往下烧池子。
  if (err?.transport === true || status === 0) {
    return { kind: 'network', retryable: true, infra: true, temporary: true, reasonLabel: '网络/连接失败', message };
  }

  // 请求被中断（超时/abort）：加号可能已在服务端落库，结果未知 —— 不盲目重试（F1）。
  if (name === 'TimeoutError' || name === 'AbortError') {
    return { kind: 'unknown-outcome', retryable: false, temporary: true, reasonLabel: '结果未知（请求超时）', message };
  }
  const authKind = authFailureKind(err);
  if (authKind === 'credential') {
    return {kind:'credential-session',retryable:false,reasonLabel:'该账号会话被拒绝，LPM 登录仍有效',message};
  }
  if (authKind === 'permission') {
    return {kind:'permission',retryable:false,reasonLabel:'接口拒绝访问（非登录过期）',message};
  }
  if (authKind === 'auth') {
    return { kind: 'auth', retryable: false, reasonLabel: '登录态失效', message, auth: true };
  }
  // 站点错误模型有显式 RATE_LIMITED 码（api-core.js LPMAPIError.isRateLimited），按 code 判优先于 message 正则。
  if (status === 429 || err?.code === 'RATE_LIMITED') {
    return { kind: 'ratelimit', retryable: true, temporary: true, reasonLabel: '触发限速', message };
  }
  // 站点部署/维护期间常见 500/502/503/504/52x。它们不是账号或配置错误，
  // 轮换与安全作业应保留断点退避，而不是直接进入永久 error。
  if (Number(status) >= 500) {
    return { kind: 'service', retryable: true, infra: true, temporary: true, reasonLabel: '站点更新或服务暂不可用', message };
  }
  const hit = FAILURE_KINDS.find((f) => f.re.test(message));
  return hit
    ? {
        kind: hit.kind,
        retryable: hit.retryable,
        temporary: hit.kind === 'ratelimit' || hit.kind === 'upstream',
        reasonLabel: hit.reasonLabel,
        message,
      }
    : { kind: 'unknown', retryable: true, reasonLabel: '未知错误', message };
}

// ——— token 持久化（SW 重启后要能自恢复） ———

async function restoreToken() {
  if (api.hasToken) return;
  const got = await chrome.storage.local.get([TOKEN_KEY]);
  if (got[TOKEN_KEY]) api.setToken(got[TOKEN_KEY]);
}

async function storeToken(token, user) {
  taskHub.clear();
  api.setToken(token);
  const patch = { [TOKEN_KEY]: token ?? null };
  // 页面桥接偶尔只有 token 没有 user；不能因此抹掉已保存的资料。
  if (user != null || token == null) patch[USER_KEY] = user ?? null;
  await chrome.storage.local.set(patch);
}

async function storedUser() {
  const got = await chrome.storage.local.get([USER_KEY]);
  return got[USER_KEY] ?? null;
}

function jwtExpiresAt(token) {
  try {
    const body = String(token).split('.')[1];
    if (!body) return null;
    const normalized = body.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')));
    return Number.isFinite(Number(payload.exp)) ? Number(payload.exp) * 1000 : null;
  } catch {
    return null;
  }
}

function usableToken(token) {
  if (!token) return false;
  const expiresAt = jwtExpiresAt(token);
  return expiresAt == null || expiresAt > Date.now() + 5_000;
}

async function pushTokenToTabs(token, user) {
  if (!token) return;
  const tabs = await chrome.tabs.query({ url: 'https://play.livepokemap.com/*' }).catch(() => []);
  await Promise.all(tabs.map((tab) => chrome.tabs.sendMessage(tab.id, {
    cmd: 'applyToken', token, user,
  }).catch(() => null)));
}

async function readAuthRecoveryState() {
  const got = await chrome.storage.local.get([AUTH_RECOVERY_KEY]);
  return got[AUTH_RECOVERY_KEY] ?? {
    status: 'idle', attempts: 0, lastError: '', lastSuccessAt: null, nextAt: null, notified: false,
  };
}

async function writeAuthRecoveryState(patch) {
  const current = await readAuthRecoveryState();
  const next = { ...current, ...patch, updatedAt: Date.now() };
  await chrome.storage.local.set({ [AUTH_RECOVERY_KEY]: next });
  emit({ evt: 'auth', auth: await publicAuthConfig(next) });
  return next;
}

async function publicAuthConfig(recovery = null) {
  const vault = await getAuthVaultStatus(chrome.storage.local);
  const state = recovery ?? await readAuthRecoveryState();
  return {
    ...vault,
    status: state.status ?? 'idle',
    attempts: Number(state.attempts) || 0,
    lastError: state.lastError ? String(state.lastError) : '',
    lastSuccessAt: Number(state.lastSuccessAt) || null,
    nextAt: Number(state.nextAt) || null,
  };
}

async function ensureAuthWatchdog() {
  const vault = await getAuthVaultStatus(chrome.storage.local);
  if (!vault.enabled || !vault.hasCredentials) {
    await chrome.alarms.clear(AUTH_WATCHDOG_ALARM);
    return false;
  }
  const existing = await chrome.alarms.get(AUTH_WATCHDOG_ALARM);
  if (!existing) {
    await chrome.alarms.create(AUTH_WATCHDOG_ALARM, {
      delayInMinutes: 1,
      periodInMinutes: 1,
      persistAcrossSessions: true,
    });
  }
  return true;
}

function cleanAuthError(err) {
  return String(err?.message ?? err ?? '未知错误').replace(/[\r\n]+/g, ' ').slice(0, 300);
}

function fatalStoredLoginError(err) {
  const msg = cleanAuthError(err);
  return err?.status === 400 || err?.status === 401 || err?.status === 422
    || /invalid (username|password|login)|incorrect (username|password)|wrong (username|password)|authentication failed/i.test(msg);
}

async function scheduleAuthRetry(err, { fatal = false } = {}) {
  const current = await readAuthRecoveryState();
  const attempts = (Number(current.attempts) || 0) + 1;
  const message = cleanAuthError(err);
  if (fatal) {
    await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
    const next = await writeAuthRecoveryState({
      status: 'failed', attempts, lastError: message, nextAt: null, notified: true,
    });
    if (!current.notified) {
      await log('error', `⛔ 自动登录最终失败：本机保存的账号或密码已失效；脚本断点仍保留（${message}）`);
    }
    return next;
  }

  const delayMs = AUTH_RETRY_DELAYS_MS[Math.min(attempts - 1, AUTH_RETRY_DELAYS_MS.length - 1)];
  const nextAt = Date.now() + delayMs;
  await chrome.alarms.create(AUTH_RECOVERY_ALARM, { when: nextAt, persistAcrossSessions: true });
  const shouldNotify = attempts >= 5 && !current.notified;
  const next = await writeAuthRecoveryState({
    status: 'recovering', attempts, lastError: message, nextAt,
    notified: current.notified || shouldNotify,
  });
  await log('warn', `登录恢复第 ${attempts} 次未成功，${Math.round(delayMs / 1000)}s 后后台自动重试：${message}`);
  if (shouldNotify) {
    await log('error', `⛔ 自动登录持续失败：已重试 ${attempts} 次，后台仍会继续尝试；脚本断点没有丢失`);
  }
  return next;
}

async function finishAuthRecovery(data, source) {
  const user = { ...data.user, max_sessions: data.max_sessions ?? data.user?.max_sessions };
  await storeToken(data.token, user);
  await pushTokenToTabs(data.token, user);
  await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
  const before = await readAuthRecoveryState();
  await writeAuthRecoveryState({
    status: 'healthy', attempts: 0, lastError: '', nextAt: null,
    lastSuccessAt: Date.now(), notified: false,
  });
  await ensureAuthWatchdog();
  if (source !== 'manual') {
    await log('info', `✓ 无人值守登录恢复成功${before.attempts ? `（此前重试 ${before.attempts} 次）` : ''}；正在复核并续跑断点`);
  }
  void resumeAuthPausedWork();
  return user;
}

let vaultLoginPromise = null;

async function loginFromVault(options = {}) {
  if (vaultLoginPromise) return vaultLoginPromise;
  vaultLoginPromise = loginFromVaultOnce(options)
    .finally(() => { vaultLoginPromise = null; });
  return vaultLoginPromise;
}

async function loginFromVaultOnce({ source = '401' } = {}) {
  const recovery = await readAuthRecoveryState();
  // 明确的账密错误不再自动撞登录接口，避免锁号；用户重新保存配置会重置此状态。
  if (recovery.status === 'failed') return false;
  let saved;
  try {
    saved = await loadAuthCredentials(chrome.storage.local);
  } catch (err) {
    await scheduleAuthRetry(err, { fatal: true });
    return false;
  }
  if (!saved) return false;
  await writeAuthRecoveryState({ status: 'recovering', nextAt: null });
  try {
    const data = await api.login(saved.username, saved.password);
    await finishAuthRecovery(data, source);
    return true;
  } catch (err) {
    await scheduleAuthRetry(err, { fatal: fatalStoredLoginError(err) });
    return false;
  }
}

/** 页面没开时兜底：主动向站点标签页要 token；返回来源 tab，供失效恢复定点刷新。 */
async function pullTokenFromTab({ failedToken = null, acceptSame = true, tabs = null } = {}) {
  const candidates = tabs ?? await chrome.tabs.query({ url: 'https://play.livepokemap.com/*' });
  for (const tab of candidates) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { cmd: 'pullToken' });
      if (usableToken(res?.token) && (acceptSame || !failedToken || res.token !== failedToken)) {
        await storeToken(res.token, res.user);
        return { token: res.token, user: res.user ?? null, tabId: tab.id };
      }
    } catch {
      /* 该标签页没有 content script，试下一个 */
    }
  }
  return null;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let authRecoveryPromise = null;
let lastAuthReloadAt = 0;

/**
 * 登录态自愈（single-flight）：
 *  1. 先直接读取已打开 LPM 页的新 token；
 *  2. 网页被其它设备挤掉时，用本机加密保险箱自动登录；
 *  3. 没有保险箱或登录暂时失败时，再刷新一个站点页尝试续签；
 *  4. 原 API 请求严格只重试一次（由 LpmApi 保证）。
 */
async function recoverAuth({ failedToken = null, reason = 'API 返回 401' } = {}) {
  if (authRecoveryPromise) return authRecoveryPromise;
  authRecoveryPromise = (async () => {
    const direct = await pullTokenFromTab({ failedToken, acceptSame: !failedToken });
    if (direct) {
      await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
      await writeAuthRecoveryState({
        status: 'healthy', attempts: 0, lastError: '', nextAt: null,
        lastSuccessAt: Date.now(), notified: false,
      });
      await ensureAuthWatchdog();
      await log('info', '登录自愈：已从 LPM 页面取得更新 Token，原请求将重试一次');
      void resumeAuthPausedWork();
      return true;
    }

    // 完全退出 / 被另一设备挤掉：不等待页面 36 秒，优先直接走站点登录接口。
    // loginFromVault 自带持久退避 alarm；即使本次没成功，SW 被回收后仍会继续尝试。
    if (await loginFromVault({ source: reason })) return true;

    // 已确认本机保存的账号或密码错误：保留断点，等待用户更新配置；不再反复刷新/撞登录。
    const recoveryAfterLogin = await readAuthRecoveryState();
    if (recoveryAfterLogin.status === 'failed') return false;
    // 有保险箱但本次只是网络失败：持久 alarm 已排好，立即把控制权还给阶段机冻结断点，
    // 不再白等页面刷新 36 秒。后台恢复成功会自动续跑。
    if ((await getAuthVaultStatus(chrome.storage.local)).hasCredentials
        && recoveryAfterLogin.status === 'recovering') return false;

    const tabs = await chrome.tabs.query({ url: 'https://play.livepokemap.com/*' });
    if (!tabs.length) {
      const vault = await getAuthVaultStatus(chrome.storage.local);
      if (!vault.hasCredentials) {
        await log('error', `⛔ 自动登录最终失败：${reason}；既没有可用 Token，也没有保存无人值守登录账号`);
      }
      return false;
    }

    // 优先刷新用户当前正在看的 LPM 页；并发 401 共用本 promise，不会多页连刷。
    tabs.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    const tab = tabs[0];
    await log('warn', `登录恢复中：${reason}；正在刷新一个 LPM 页面并重新获取 Token`);
    try {
      if (Date.now() - lastAuthReloadAt > 20_000) {
        lastAuthReloadAt = Date.now();
        await chrome.tabs.reload(tab.id);
      }
    } catch (err) {
      await log('error', `登录自愈：刷新 LPM 页面失败：${err?.message ?? err}`);
      return false;
    }

    // document_idle 注入桥接需要一点时间；最多等约 36 秒，不做无限循环。
    for (let attempt = 1; attempt <= 18; attempt += 1) {
      await wait(2_000);
      const fresh = await pullTokenFromTab({ failedToken, acceptSame: !failedToken, tabs: [tab] });
      if (fresh) {
        await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
        await writeAuthRecoveryState({
          status: 'healthy', attempts: 0, lastError: '', nextAt: null,
          lastSuccessAt: Date.now(), notified: false,
        });
        await ensureAuthWatchdog();
        await log('info', `登录自愈成功：页面刷新后已取得新 Token（等待 ${attempt * 2}s），原请求将重试一次`);
        void resumeAuthPausedWork();
        return true;
      }
    }

    const vault = await getAuthVaultStatus(chrome.storage.local);
    if (vault.hasCredentials) {
      await log('warn', 'LPM 页面刷新后仍没有新 Token；已交给后台无人值守登录 alarm 持续恢复，断点保持冻结');
    } else {
      await log('error', '⛔ 自动登录最终失败：LPM 页面刷新后仍没有新 Token，且尚未保存无人值守登录账号；断点保持冻结');
    }
    return false;
  })().finally(() => { authRecoveryPromise = null; });
  return authRecoveryPromise;
}

api.setAuthRecoverer(({ failedToken, path }) => recoverAuth({ failedToken, reason: `${path} 返回 401` }));

// ——— 向 popup 广播（popup 可能没开，忽略失败） ———

function emit(payload) {
  chrome.runtime.sendMessage(payload).catch(() => {});
}

inventoryCapture.initInventoryCapture({ api, log, emit, startHeartbeat, stopHeartbeat,
  policy: async (item, standalone = false) => {
    const rows = await groups.raw();
    const current = rows.find(row => item.fleetId ? row.fleet?.id === item.fleetId : row.fleet?.batch?.activated?.includes(Number(item.id)))?.fleet ?? await fleet.getRawFleet();
    const operation = await operationLock.currentOperation();
    if (operation && operation.owner !== GROUP_OWNER && (operation.kind !== 'fleet' || operation.owner !== `fleet:${current?.id}`)) return { allow: false, global: operation.kind !== 'fleet' };
    if (item.fleetId && (item.fleetId !== current?.id || item.batchNo !== current?.batchNo)) return { allow: false, drop: true };
    if (current && (!['done', 'stopped'].includes(current.state) || (current.state === 'stopped' && !current.teardownDone))) {
      const valid = ['running', 'waiting'].includes(current.state) && !current.authHalt
        && (current.batch?.activated ?? []).includes(Number(item.id));
      if(current.phase==='refill'&&!standalone){const job=current.refill?.active[Number(item.id)];return {allow:valid&&job?.stage==='running'&&job.deadline>Date.now(),until:job?.deadline,drop:!job||job.stage==='stopping'||job.stage==='paused'};}
      if (standalone) return { allow: valid && inventoryCapture.standaloneCaptureAllowed(current) };
      const openEnded = current.soakUntil == null && current.cfg.battleFinish?.mode === 'status'
        && !current.cfg.battleFinish.timeoutEnabled && !current.cfg.battleFinish.observeOnly;
      return { allow: valid && current.phase === 'soak' && (openEnded || (current.soakClock?.paused && current.soakClock.remainingMs > 0) || current.soakUntil > Date.now()),
        until: current.soakUntil, drop: (!!item.fleetId && current.phase !== 'soak') || (current.phase === 'soak' && !(current.batch?.activated ?? []).includes(Number(item.id))) };
    }
    return { allow: !standalone && !item.fleetId, drop: !!item.fleetId };
  },
});
api.setActivityObserver(inventoryCapture.observeApiActivity);

/**
 * 只有这五类会推通知告警。全量转发 500 条日志会被限速也没法看，
 * 而这五类正好是"你必须知道、且需要动手"的：
 *   收队泄漏 / 整批上号失败 / 网络熔断 / 登录态失效 / 号被隔离出池
 */
const ALERT_PATTERNS = [
  { re: /未能下线/, title: '收队后有号未能下线', level: 'error' },
  { re: /全部上号失败/, title: '整批上号失败', level: 'error' },
  { re: /网络异常|网络层失败|连接失败/, title: '网络层故障', level: 'error' },
  // 正常的 401 暂停会由无人值守恢复接管，不应立刻吵用户；只有无法自动恢复才告警。
  { re: /自动登录(最终|持续)失败/, title: '无人值守登录恢复失败', level: 'error' },
  { re: /已隔离出池/, title: '账号被隔离出池', level: 'warn' },
];

async function log(level, text) {
  const line = await appendLog(level, text);
  emit({ evt: 'log', line });
  // fire-and-forget：绝不能 await，否则每个 phase 都被网络往返拖慢，
  // 网络本身出问题时还会直接卡死阶段机。
  try {
    const hit = ALERT_PATTERNS.find((p) => p.re.test(text));
    if (hit) void notify.pushMessage('alert', hit.level, hit.title, text);
  } catch { /* 推送永远不许影响业务 */ }
}

/** patch 元数据并广播**投影后**的 job（绝不带 items/failures 明文，F9）。 */
async function updateJob(id, patch) {
  const job = await patchJob(id, patch);
  if (job) emit({ evt: 'job', job: publicJob(job) });
  return job;
}

let authResumePromise = null;

/** 新 Token 到达后自动续跑仅因登录态暂停的断点；普通 error / 手动 stop 绝不碰。 */
async function resumeAuthPausedWork() {
  if (authResumePromise) return authResumePromise;
  authResumePromise = (async () => {
    let resumed = 0;
    const resumable = (await groups.raw()).some(row => row.fleet?.state === 'error' && row.fleet.authHalt);
    const jobs = (await listJobs()).filter(job => job.state === 'error'
      && /登录态失效|登录恢复中/.test(String(job.message ?? '')));
    if (!resumable && !jobs.length) return 0;
    // Merely finding a token in storage is not proof of a recovered login.
    // This read never activates an account or replays an old cultivation write.
    try { await api.request('/api/auth/me', {noAuthRetry:true,timeoutMs:10000}); }
    catch (err) { await log('warn', `登录尚未恢复，未自动重启任务：${apiErrorDetails(err)}`); return 0; }
    try {
      if (resumable) {
        await groups.resumeAuth();
        resumed += 1;
        await log('info', '登录自愈：轮换已从冻结断点自动继续');
      }
    } catch (err) {
      await log('warn', `登录自愈：轮换断点自动继续失败：${err?.message ?? err}`);
    }

    for (const job of jobs) {
      // A stop may have arrived while the user-session read was in flight.
      const current = await getJob(job.id);
      if (current?.state !== 'error' || !/登录态失效|登录恢复中/.test(String(current.message ?? ''))) continue;
      try {
        await operationLock.acquireOperation({
          owner: `job:${job.id}`, kind: 'job', label: job.label ?? '后台作业',
          resource: operationLock.resourceOfWorker(job.worker),
        });
      } catch (err) {
        await log('info', `登录自愈：作业 ${job.id} 等待全局互斥锁：${err?.message ?? err}`);
        continue;
      }
      try {
        const latest = await getJob(job.id);
        if (latest?.state !== 'error' || !/登录态失效|登录恢复中/.test(String(latest.message ?? ''))) {
          await operationLock.releaseOperation(`job:${job.id}`);
          continue;
        }
        await updateJob(job.id, { state: 'waiting', message: '登录已恢复，准备从原进度自动续跑' });
        await chrome.alarms.create(JOB_ALARM_PREFIX + job.id, {
          when: Date.now() + 1_000,
          persistAcrossSessions: true,
        });
        resumed += 1;
        await log('info', `登录自愈：作业 ${job.id} 已从原 cursor 自动继续`);
      } catch (err) {
        await operationLock.releaseOperation(`job:${job.id}`).catch(() => {});
        await log('warn', `登录自愈：作业 ${job.id} 续跑排程失败：${err?.message ?? err}`);
      }
    }
    return resumed;
  })().catch(async err => {
    await log('warn', `登录恢复检查未完成，未自动重启任务：${apiErrorDetails(err)}`);
    return 0;
  }).finally(() => { authResumePromise = null; });
  return authResumePromise;
}

// ——— 心跳保活 ———

function startHeartbeat() {
  return setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, HEARTBEAT_MS);
}

function stopHeartbeat(hb) {
  if (hb != null) clearInterval(hb);
}

// ——— 轮换引擎接线：基础设施注入而非复制（SPEC §3.1） ———

const groups = new FleetGroups({
  lock: operationLock, keep,
  api, log, emit, restoreToken, classifyFailure, startHeartbeat, stopHeartbeat,
  acquireOperation: operationLock.acquireOperation,
  renewOperation: operationLock.renewOperation,
  releaseOperation: operationLock.releaseOperation,
  // 状态通知总闸：Discord 更新常驻卡；PushPlus 推送去重后的阶段状态。
  // 轮换到终态时接手排队的预约。放在 initFleet 的依赖里，
  // 是为了让 fleet 模块不用反向依赖 background。
  onSettled: (state) => { void onFleetSettled(`state=${state}`).catch(() => {}); },
  pushState: (pf, extra) => { try { void notify.pushState(pf, extra); } catch { /* 不许影响业务 */ } },
  pushSummary: (level, title, desc, fields) => { try { void notify.pushMessage('summary', level, title, desc, fields); } catch { /* 同上 */ } },
  resetCard: () => { try { void notify.resetCard(); } catch { /* 同上 */ } },
  captureCollectionAudit:createCollectionAuditor({api,storage:chrome.storage.local,interrupt:inventoryCapture.interruptInventoryCapture,emit}),
  queueInventoryCapture: (rows, source, scope) => inventoryCapture.enqueueInventoryCapture(rows, source, scope),
  inventoryStore:{
    read:()=>getMeta(INVENTORY_RUN_KEY), save:run=>setMeta(INVENTORY_RUN_KEY,run),
    wasSaved:async(id,runId)=>(await getMeta(captureRankKey(id)))?.runId===runId,
    capture:inventoryCapture.captureFullAccount,publish:publishCaptureRanking,
  },
  captureStandalone: inventoryCapture.captureStandalone,
  interruptInventoryCapture: inventoryCapture.interruptInventoryCapture,
  onCaptureFleetState: inventoryCapture.onCaptureFleetState,
  runBatchCandy: (args) => batchCandy.runAccount(args),
});

const reservations=new Reservations({
 groupName:id=>groups.catalog?.find(g=>g.id===id)?.name,relays:()=>relay.list(),
 captureConfig:cfg=>captureSchemeConfig(cfg,presets,cfg),
 freezeAccounts:async cfg=>{
  await restoreToken();
  const credentials=await api.listCredentials();
  await keep.refreshFromCredentials(credentials);
  return freezeReservationAccounts(cfg,credentials,await keep.protectedIds());
 },
 storage:chrome.storage.local,scheme:schemes.getScheme,
 validateConfig:cfg=>bindPresetConfig(cfg,presets,{onRepair:message=>log('warn',message)}),
 trainingBusy:()=>training.busy(),preemptTraining:name=>training.preempt(name),
 fleets:()=>groups.raw(),jobsBusy:async()=>{
  if(await healthRotation.busy())return '等待轮换回血结束';
  if(await shopPurchase.busy())return '等待轮换购买结束';
  if(await daily.busy())return '等待每日互动作业结束';
  if(await trainerRename.busy())return '等待改名作业结束';
  if(await training.busy())return '等待精灵培养结束';
  const job=(await listJobs()).find(operationLock.blocksSessionSchedule);
  if(job)return '等待独立作业 '+job.id+' 结束（'+job.state+'）';
  const c=await inventoryCapture.captureStatus();
  if(c.currentId||(c.paused?c.manualPending:c.pending)>0)return '等待仓库采集结束（'+(c.currentId?'当前 CID '+c.currentId+'，':'')+'排队 '+c.pending+'）';
  return false;
 },
 beforeStart:name=>relay.pause({reason:'预约「'+name+'」接管运行',preempt:true}),
 start:cfg=>groups.start('default',cfg),stop:async name=>{await relay.pause({reason:'被预约「'+name+'」抢断',preempt:true});for(const row of await groups.raw())if(row.fleet&&row.fleet.state!=='done'&&!(row.fleet.state==='stopped'&&row.fleet.teardownDone))await groups.instance(row.id).stopFleet({waitForCleanup:false,preemptName:name});},
 log,wake:async()=>{const alarm=await chrome.alarms.get(RESERVATION_ALARM);if(!alarm)await chrome.alarms.create(RESERVATION_ALARM,{delayInMinutes:0.1,periodInMinutes:0.1});}
});
let disconnectTimer;
const disconnectAll=createDisconnectAll({storage:chrome.storage.local,api,restoreToken,emit,
 wake:async ms=>{clearTimeout(disconnectTimer);disconnectTimer=setTimeout(()=>void disconnectAll.tick(),ms);await chrome.alarms.create(DISCONNECT_ALARM,{when:Date.now()+ms});},
 pauseSources:async(emergency=false)=>{
  // Cancel cultivation dispatch before waiting on storage or any other stop RPC.
  if(emergency)training.cancelNow?.();
  const actions=[['轮换回血',()=>healthRotation.stop()],['轮换购买',()=>shopPurchase.stop()],['预约',()=>reservations.control({action:'pause',value:true,reason:'紧急停止/全部断开后保持暂停，需手动恢复'})],['排队重启',()=>saveManualRestart(null)],['仓库采集',()=>inventoryCapture.stopInventoryCapture()],['培养',()=>{if(!emergency)return training.stop();
   // Server cleanup must not wait on a stale parallel training batch.
   void Promise.resolve().then(()=>training.stop()).catch(e=>log('warn','紧急停止培养后台收尾：'+e.message));}],['改名',()=>trainerRename.stop()],['每日互动及名字读取',()=>daily.stop({pause:true})],['冒险效果自动开启',()=>adventure.stopAll()],['地区接力',()=>relay.pause({reason:'紧急停止/全部断开后保持暂停，需手动继续'})],['批量作业',async()=>{const rows=await listJobs();const results=await Promise.allSettled(rows.filter(j=>['running','waiting','paused'].includes(j.state)).map(j=>handlers.stopJob({jobId:j.id})));const failed=results.filter(r=>r.status==='rejected');if(failed.length)throw Error(failed.map(r=>r.reason.message).join('；'));}],['轮换及容量任务',async()=>{const rows=await groups.raw();const results=await Promise.allSettled(rows.filter(r=>r.fleet&&r.fleet.state!=='done'&&r.fleet.state!=='stopped').map(r=>groups.stop(r.id,{waitForCleanup:false})));const failed=results.filter(r=>r.status==='rejected');if(failed.length)throw Error(failed.map(r=>r.reason.message).join('；'));}]];
  const results=await Promise.all(actions.map(async([source,run])=>{try{await run();return {source};}catch(e){return {source,error:e.message};}}));
  if(!emergency&&results.some(r=>r.error))throw Error(results.filter(r=>r.error).map(r=>r.source+'：'+r.error).join('；'));return results;
 },
 reviewNeeded:async()=>{const rows=[];const rename=await trainerRename.status(),train=await training.status();if(rename?.pending||(rename?.pendingRequests||[]).length)rows.push('改名有结果待核对：到批量改名核对，或结束并归档批次');if(train?.pending||(train?.pendingRequests||[]).length)rows.push('培养有结果待核对：到精灵培养核对，避免重复消耗资源');return rows;},
 inFlight:async()=>api.activeWrites>0||activeJobs.size>0||healthRotation.inFlight()||shopPurchase.inFlight()||training.inFlight()||trainerRename.inFlight()||daily.inFlight()||adventure.inFlight()||relay.inFlight(),
 unsettled:async()=> (await groups.raw()).some(row=>needsCleanup(row.fleet)),
});
api.setRequestGuard(async(path,method,body,cid)=>{await disconnectAll.guard(path,method,body);await training.guard(path,method,body,cid);});
async function onFleetSettled(reason=''){if(await disconnectAll.isHeld())return;if(await readManualRestart())await legacyOnFleetSettled(reason);else await reservations.tick();void relay.tick().catch(e=>log('warn','地区接力检查：'+e.message));}

/**
 * 保留账号（多大号）在任何批量路径下都不得被操作：所有批量 handler 进 pipeline 前统一剔除。
 * UI 的 snapshotTargets 也会排除，这里是防御纵深（改协议的旧 popup / 手写消息都拦得住）。
 */
async function stripKeepIds(credentialIds) {
  const { ids: afterKeep, removed } = await keep.strip(credentialIds);
  // 打团大号原来只在轮换内部受保护，手动批量路径完全裸奔：
  // 主界面全选 → 批量下号，大号照样被踢。这里一并剔除。
  const anchors = new Set(await groups.anchors());
  const ids = afterKeep.filter((id) => !anchors.has(id));
  const anchorRemoved = afterKeep.length - ids.length;

  if (removed.length) await log('info', `已排除 ${removed.length} 个保留账号`);
  if (anchorRemoved) await log('info', `已排除 ${anchorRemoved} 个打团大号`);
  if (!ids.length) {
    throw new Error(`选中的 ${removed.length + anchorRemoved} 个账号全部是保留账号/打团大号，已跳过`);
  }
  return ids;
}

// ——— worker 注册表：pipeline 的差异走这里（配置开关 + 三个纯函数），共享逻辑走 runJob ———

const valueSessions = createTrainingSessions({api,storage:chrome.storage.local,
  sessionKey:'pokefleet_value_invite_session',activityLabel:'好友邀请',
  isProtected:async id=>(await keep.protectedIds()).has(Number(id))});

// Identical read-only checks for concurrent invite accounts can share the in-flight
// response. Once it settles the next reader always asks LPM for fresh state.
const inviteReads=new Map();
function sharedInviteRead(method,options){
  if(!inviteReads.has(method)){
    const pending=api[method](options).finally(()=>inviteReads.delete(method));
    inviteReads.set(method,pending);
  }
  return inviteReads.get(method);
}
function inviteSessionsFor(item,job){
  if(!job.parallelInvites)return valueSessions; // Pre-upgrade checkpoint.
  const sessionApi={sessionStatus:options=>sharedInviteRead('sessionStatus',options),listTasks:options=>sharedInviteRead('listTasks',options),
    activate:async(id,options)=>{
      if((await getJob(job.id))?.state!=='running')throw Object.assign(Error('好友申请已停止'),{status:409});
      return api.activate(id,options);
    },deactivate:(id,options)=>api.deactivate(id,options)};
  return createTrainingSessions({api:sessionApi,storage:chrome.storage.local,activityLabel:'好友邀请',
    sessionKey:'pokefleet_value_invite_session_'+item.id,isProtected:async id=>(await keep.protectedIds()).has(Number(id))});
}

const WORKERS = {
  valueLabel: {
    label:'修改 LPM 名称', chunkSize:4, concurrency:4,
    run:item=>api.renameCredential(item.id,item.label),
    describe:item=>String(item.id), failureBase:item=>({item:item.id,label:item.label}),
  },
  valueInvite: {
    label:'发送好友申请', chunkSize:1, concurrency:1,
    run:(item,job)=>sendValueInvites({id:item.id,codes:job.friendCodes,jobId:job.id},{api,storage:chrome.storage.local,sessions:inviteSessionsFor(item,job),
      check:async()=>{if ((await getJob(job.id))?.state!=='running'||await disconnectAll.isHeld()) throw Error('作业已停止');}}),
    describe:item=>String(item.id), failureBase:item=>({item:item.id}),
  },
  import: {
    label: '批量导入',
    longFetch: true, // 单次 fetch 长阻塞 → 需要 attemptedAt / 心跳 / unknown-outcome 自愈
    gated: true, // 步间必须等满限速 → alarm 门控，一步一个 alarm
    chunkSize: 1,
    concurrency: 1,
    defaultGapMs: ADD_GAP_MS_DEFAULT,
    verboseOk: true,
    async run(item) {
      await api.addPtcAccount(
        { username: item.username, password: item.password, label: item.label },
        AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      );
    },
    describe: (item) => item.label || item.username,
    failureBase: (item) => ({ ...item }),
  },
  /**
   * 导出账号名对照表：LPM 里的标签 ↔ 游戏内训练师名。
   *
   * 游戏内名字只能通过 /api/game/player 拿，而那个接口要求号在线。
   * 所以这个 worker 每个号走「上号 → 查 → 下号」三步。
   *
   * 做成作业而不是一次性循环，是因为 2000 个号要跑很久：
   * 作业机制自带断点续跑、可暂停、SW 被杀能自愈 —— 这些都是现成的。
   * 保留账号和大号只查不下线（它们本来就该常驻）。
   */
  profile: {
    label: '导出账号名对照',
    // 并发 3：这个作业会占用会话槽位（每个号要上线才能读名字），
    // 所以它天然和轮换互斥。既然躲不开，就让它快点跑完，
    // 把"什么都干不了"的窗口压到最短。
    chunkSize: 3,
    concurrency: 3,
    defaultGapMs: 0,
    async run(credentialId) {
      // 已经查到名字的直接跳过：这样"继续"就等于从断点接着跑，
      // 不用重新把前面几百个号再上下线一遍。
      const done = await readProfileRows();
      if (Object.prototype.hasOwnProperty.call(done, String(credentialId))) return done[String(credentialId)];

      const status = await api.sessionStatus();
      const online = new Set((status?.sessions ?? []).map((x) => x.credential_id));
      const wasOnline = online.has(credentialId);
      const keepOnline = wasOnline || (await keep.isKept(credentialId));

      if (!wasOnline) await api.activate(credentialId);
      try {
        const player = await api.getPlayer(credentialId);
        const name = String(player?.name ?? player?.username ?? '').trim();
        await appendProfileRow(credentialId, name);
        return name;
      } finally {
        // 本来就在线的、以及保留号，查完不下线 —— 别把用户挂着的号踢了
        if (!keepOnline) await api.deactivate(credentialId).catch(() => {});
      }
    },
    describe: String,
    failureBase: (item) => ({ item }),
  },
  activate: {
    label: '批量上号',
    chunkSize: 8,
    concurrency: 8,
    async run(id) {
      const result = await api.activate(id);
      // 不等待仓库读取：上线作业照常向前，后台队列低压顺序抓取最新成功快照。
      void inventoryCapture.enqueueInventoryCapture([id], 'manual-activate');
      return result;
    },
    describe: String,
    failureBase: (item) => ({ item }),
  },
  deactivate: {
    label: '批量下号',
    chunkSize: 8,
    concurrency: 8,
    run: (id) => api.deactivate(id),
    describe: String,
    failureBase: (item) => ({ item }),
  },
  kill: {
    label: '踢号下线',
    chunkSize: 8,
    concurrency: 8,
    run: (id) => api.deactivate(id),
    describe: String,
    failureBase: (item) => ({ item }),
  },
  stopTasks: {
    label: '停止任务',
    chunkSize: 6,
    concurrency: 6,
    run: (taskId) => api.stopTask(taskId),
    describe: String,
    failureBase: (item) => ({ item }),
  },
  dispatch: {
    label: '派发任务',
    chunkSize: 3,
    concurrency: 3,
    // 412 补上线 + 重试收进 api.createTaskEnsured（F17），轮换引擎 dispatch 阶段共用同一份。
    run: (item, job) => {
      if (job.taskType !== 'stamp_rally') return api.createTaskEnsured(item.id, job.taskType, item.config ?? null);
      const driver = activeJobs.get(job.id);
      return api.createTaskEnsured(item.id, job.taskType, item.config ?? null, {
        beforeSend() {
          if (!driver || driver.signal.aborted || isTerminal(job.state)) throw Error('集章派发已停止');
        },
      });
    },
    describe: (item) => String(item.id),
    failureBase: (item) => ({ item: item.id }),
  },
};

// ——— 统一 pipeline ———

/**
 * 启动一个作业：写元数据 + items，广播初始态，异步驱动。
 * @param {string} worker WORKERS 的键
 * @param {Array} items   明文 items（import=行；batch=credential/task id；dispatch={id,config}）
 */
async function checkRenameAvailability(){
 await trainerRename.releaseIdle();const lock=await operationLock.currentOperation();if(lock?.kind!=='rename')return;
 const q=await trainerRename.status(),session=(await chrome.storage.local.get('pokefleet_rename_session_v1')).pokefleet_rename_session_v1;
 const blockers=renameBlockers({...q,session});
 if(blockers.length||q?.state==='review')throw Error('改名已暂停或待核对：'+(blockers.slice(0,3).map(b=>b.account+' · '+b.message).join('；')||q?.message||'会话清理未完成')+'。请到「批量改名」核对，或「结束并归档批次」解除占用');
}
async function startJob(worker, items, { gapMs, concurrency, chunkSize, meta = {} } = {}) {
  const spec = WORKERS[worker];
  if (!spec) throw new Error(`未知的作业类型：${worker}`);
  if (concurrency != null) concurrency = parallelCount({concurrency});
  const pendingOwner = `job:pending:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  const label = meta.label ?? spec.label;
  // 按资源分锁：加号（import）只创建凭据，一个 session 接口都不碰，
  // 跟轮换不可能冲突。之前所有作业抢同一把锁，导致导 2000 个号的几小时里
  // 连轮换都起不来 —— 那是误伤，不是保护。
  const resource = operationLock.resourceOfWorker(worker);
  if(resource===operationLock.RESOURCE.SESSION)await checkRenameAvailability();
  await operationLock.acquireOperation({ owner: pendingOwner, kind: 'job', label, resource });
  let job;
  try {
    job = await createJob(
      worker,
      {
        worker,
        total: items.length,
        cursor: 0,
        ok: 0,
        failed: 0,
        done: 0,
        gapMs: gapMs ?? spec.defaultGapMs ?? 0,
        concurrency: Math.max(1, concurrency ?? spec.concurrency),
        chunkSize: Math.max(1, chunkSize ?? concurrency ?? spec.chunkSize),
        label,
        lastStepAt: Date.now(),
        attemptedAt: null,
        ...meta,
      },
      items,
    );
    await operationLock.transferOperation(pendingOwner, `job:${job.id}`, { label });
  } catch (err) {
    await operationLock.releaseOperation(pendingOwner);
    throw err;
  }
  emit({ evt: 'job', job: publicJob(job) });
  runJob(job.id).catch((e) => handleJobError(job.id, e));
  return job;
}

function isTerminal(state) {
  return state === 'done' || state === 'stopped' || state === 'error';
}

/**
 * 同一 SW 实例内正在驱动的作业，防止安全 alarm 在 SW 仍存活时触发的 runJob 与
 * 正在跑的那个并发双跑同一 job（大批量 batch >MAX_STEP_MS 时会遇到）。
 * 注意：这只挡"同一活 SW 的重入"。SW 重启后会从已保存的进度继续执行。
 */
const activeJobs = new Map();
const stoppingJobs = new Set();

/**
 * 处理 [start, start+count) 一个 chunk。并发原语抽到了 mapConcurrent（轮换引擎共用），
 * 这里只负责失败归因与日志汇总。失败在内存汇总，chunk 结束后由 runJob 一次落盘，
 * 避免同 key 并发写。
 */
async function processChunk(spec, job, items, start, count) {
  const slice = items.slice(start, start + count);
  const results = await mapConcurrent(slice, job.concurrency, (item) => spec.run(item, job));

  let ok = 0;
  let authHit = false;
  const failures = [];
  for (let i = 0; i < results.length; i++) {
    const item = slice[i];
    const r = results[i];
    if (r.ok) {
      ok += 1;
      if (spec.verboseOk) await log('info', `✓ ${spec.describe(item)} 添加成功`);
    } else {
      const info = classifyFailure(r.error);
      if (info.kind === 'auth') authHit = true;
      failures.push({
        ...spec.failureBase(item), error: info.message, kind: info.kind,
        retryable: info.retryable, temporary: info.temporary === true,
        reasonLabel: info.reasonLabel, retryAfterMs: Number(r.error?.retryAfterMs) || 0, at: Date.now(),
      });
      await log('warn', `✗ ${spec.label} [${spec.describe(item)}] 失败（${info.reasonLabel}）：${info.message}`);
    }
  }
  return { ok, failed: failures.length, failures, authHit, processed: count };
}

/**
 * 作业驱动核心。gated（import）跑一步排一个 alarm 后让出；非 gated（batch）在本次
 * SW 活动内循环推进，靠每 chunk 前排的安全 alarm 在 SW 被杀时自愈续跑。
 */
async function runJob(jobId) {
  if (stoppingJobs.has(jobId)) return;
  if (activeJobs.has(jobId)) {
    // 安全 alarm 在 SW 仍存活时触发过 → 一次性 alarm 已经被消费掉。
    // 此刻若直接 return，而 SW 随即被杀，这个作业就再没有任何 alarm，
    // 要等浏览器重启走 onStartup 才恢复。补排一次，把保护续上。
    await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, {
      when: Date.now() + MAX_STEP_MS, persistAcrossSessions: true,
    });
    return;
  }
  activeJobs.set(jobId, new AbortController());
  const hb = startHeartbeat();
  try {
    let job = await getJob(jobId);
    if (!job) {
      await operationLock.releaseOperation(`job:${jobId}`).catch(() => {});
      return;
    }
    try {
      await operationLock.acquireOperation({
        owner: `job:${jobId}`, kind: 'job', label: job.label ?? '后台作业',
        resource: operationLock.resourceOfWorker(job.worker),
      });
    } catch (err) {
      if (err?.code !== 'OPERATION_BUSY') throw err;
      await updateJob(jobId, { state: 'waiting', message: `${err.message}；30s 后重试` });
      await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, { when: Date.now() + 30_000, persistAcrossSessions: true });
      return;
    }
    await operationLock.renewOperation(`job:${jobId}`);
    await restoreToken();
    const spec = WORKERS[job.worker];
    if (!spec) {
      await updateJob(jobId, { state: 'error', message: `未知的作业类型：${job.worker}` });
      await operationLock.releaseOperation(`job:${jobId}`);
      return;
    }
    const items = await readJobItems(jobId);

    for (;;) {
      job = await getJob(jobId);
      if (!job || isTerminal(job.state)) {
        await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
        await operationLock.releaseOperation(`job:${jobId}`);
        return;
      }

      // —— Phase A：自愈上一步在飞的加号（SW 在 fetch 中被杀，或 stop 时正好在飞）——
      // 记 unknown-outcome、推进 cursor，**绝不重试**，避免重复添加（F1/F15）。
      if (spec.longFetch && job.attemptedAt != null && job.cursor < items.length) {
        const row = items[job.cursor];
        await appendJobFailures(jobId, [{ ...row, error: '结果未知：SW 在添加请求中被回收', kind: 'unknown-outcome', retryable: false, reasonLabel: '结果未知', at: Date.now() }]);
        await log('warn', `⚠ ${spec.describe(row)} 结果未知（SW 被回收/中断），不重试，跳到下一个`);
        job = await patchJob(jobId, { cursor: job.cursor + 1, done: job.cursor + 1, failed: job.failed + 1, attemptedAt: null });
      } else if (spec.longFetch && job.attemptedAt != null) {
        job = await patchJob(jobId, { attemptedAt: null });
      }

      // —— Phase B：跑完 ——
      if (job.cursor >= job.total) {
        await finalizeJob(jobId);
        return;
      }

      if (spec.gated && job.retryNotBefore > Date.now()) {
        await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, { when: job.retryNotBefore, persistAcrossSessions: true });
        return;
      }
      const chunkStart = job.cursor;
      let chunkCount = Math.min(job.chunkSize, job.total - chunkStart);
      if(job.parallelInvites){
        const [status,protectedIds]=await Promise.all([api.sessionStatus(),keep.protectedIds()]);
        const cap=Math.min(job.requestedInviteConcurrency??Infinity,job.inviteRetryLimit??Infinity);
        const window=inviteWindow(items,chunkStart,Number.isFinite(cap)?cap:null,status,protectedIds);
        if(!window.count){
          if((await getJob(jobId))?.state==='stopped')return;
          await updateJob(jobId,{state:'waiting',message:'好友申请等待可用会话名额，保留当前进度'});
          await chrome.alarms.create(JOB_ALARM_PREFIX+jobId,{when:Date.now()+5000,persistAcrossSessions:true});return;
        }
        job={...job,concurrency:window.width};chunkCount=window.count;
        if((await getJob(jobId))?.state==='stopped')return;
      }

      // —— Phase C：动手之前先排安全 alarm（F1 第一层），long-fetch 再打 attemptedAt 标记 ——
      await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, { when: Date.now() + MAX_STEP_MS, persistAcrossSessions: true });
      await operationLock.renewOperation(`job:${jobId}`);
      if (spec.longFetch) {
        await patchJob(jobId, { attemptedAt: Date.now() });
      }

      const first = items[chunkStart];
      const progressMsg = spec.longFetch
        ? `正在添加 ${spec.describe(first)}（${chunkStart + 1}/${job.total}）`
        : `${job.label} ${chunkStart}/${job.total}`;
      await updateJob(jobId, { state: 'running',  ...(job.parallelInvites?{inviteBatchIds:items.slice(chunkStart,chunkStart+chunkCount).map(item=>item.id)}:{}),message: progressMsg+(job.parallelInvites?' · 本轮并发 '+job.concurrency:'') });

      // —— Phase D：执行 chunk ——
      const result = await processChunk(spec, job, items, chunkStart, chunkCount);

      const fresh = await getJob(jobId);
      if (!fresh || fresh.state === 'stopped') {
        await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
        await operationLock.releaseOperation(`job:${jobId}`);
        return; // 留着 attemptedAt，resumeJob 时 Phase A 会把在飞的那个记 unknown-outcome
      }

      // —— Phase E：auth 类立即暂停、绝不推进 cursor（F5）——
      if (result.authHit) {
        await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
        await patchJob(jobId, { attemptedAt: null });
        await updateJob(jobId, { state: 'error', message: '登录恢复中：作业已冻结，自动登录成功后会从原进度继续。' });
        await log('warn', `作业 ${jobId} 因认证失效冻结，cursor 停在 ${fresh.cursor}；无人值守登录恢复后自动续跑`);
        await operationLock.releaseOperation(`job:${jobId}`);
        return;
      }

      // 站点更新/维护时，同一 chunk 的请求往往会一起失败。对可幂等的作业保留
      // cursor 原地退避，接口恢复后自动再跑；profile 因此不会把没查到的号跳过去。
      if(job.parallelInvites && (fresh.inviteRateAttempts??0)<3 && result.failures.some(f=>f.kind==='ratelimit')){
        const attempt=(fresh.inviteRateAttempts??0)+1;
        const wait=Math.max(3000*2**attempt,...result.failures.map(f=>f.retryAfterMs||0));
        await updateJob(jobId,{state:'waiting',inviteRateAttempts:attempt,inviteRetryLimit:Math.max(1,Math.floor(job.concurrency/2)),
          message:'LPM 限流，'+Math.ceil(wait/1000)+' 秒后降低并发继续'});
        await chrome.alarms.create(JOB_ALARM_PREFIX+jobId,{when:Date.now()+wait,persistAcrossSessions:true});return;
      }
      if ((!job.parallelInvites||(fresh.serviceRetryAttempt??0)<3) && !spec.longFetch && result.ok === 0 && result.failures.length > 0
          && result.failures.every((f) => f.temporary === true)) {
        const attempt = (fresh.serviceRetryAttempt ?? 0) + 1;
        const retryMs = [30_000, 60_000, 120_000, 240_000, 300_000]
          [Math.min(attempt - 1, 4)];
        await updateJob(jobId, {
          state: 'waiting',
          attemptedAt: null,
          serviceRetryAttempt: attempt,
          message: `站点更新或服务暂不可用，${Math.round(retryMs / 1000)}s 后自动恢复（第 ${attempt} 次）`,
        });
        await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, {
          when: Date.now() + retryMs, persistAcrossSessions: true,
        });
        await operationLock.renewOperation(`job:${jobId}`);
        await log('warn', `⏸ 作业 ${jobId} 因站点更新暂缓；cursor=${fresh.cursor} 保持不动，${Math.round(retryMs / 1000)}s 后自动重试`);
        return;
      }

      // ——— 单号重试：失败且可重试就原地再来一次，不推进 cursor ———
      //
      // 加号的失败率本来就高（上游繁忙、限速、偶发 5xx），一次不成就判死太浪费。
      // 重试必须顺着 gated 机制走 —— 排下一个 alarm 等满限速，
      // 绝不能在 run() 里 sleep：那会把 SW 卡住，还会绕过限速。
      //
      // 只重试 retryable 的：账号密码错、账号已存在这类重试一百次也一样，
      // 而"结果未知"（请求超时）更不能重试 —— 号可能已经建好了，再来一次就重了。
      const perItemMax = Math.max(1, fresh.itemAttempts ?? 1);
      if (spec.gated && perItemMax > 1 && result.failures.length === 1 && result.ok === 0) {
        const fail = result.failures[0];
        const tried = (fresh.itemAttempt ?? 1);
        // ⚠ 这里不能用 slice —— 那是 runChunk 里的局部变量，在 runJob 作用域里不存在。
        // 之前写成 slice[0] 导致**每次失败都抛 ReferenceError**，作业异常 → 恢复续跑 →
        // 白白烧掉一个 90 秒限速窗口，还会撞出「触发限速」，把导入成功率毁掉。
        // 失败记录本身就带账号信息，直接用它。
        const who = fail.label || fail.username || fail.item || '该账号';
        if (fail.retryable !== false && tried < perItemMax) {
          const waitMs = importRetryWait(fresh.gapMs, fail, tried);
          const waitSec = waitMs / 1000;
          await log('warn',
            `↻ ${who} 第 ${tried}/${perItemMax} 次失败（${fail.reasonLabel}），`
            + `${waitSec}s 后重试同一个账号`);
          await updateJob(jobId, {
            itemAttempt: tried + 1,
            retryNotBefore: Date.now() + waitMs,
            attemptedAt: null,
            lastStepAt: Date.now(),
            state: 'waiting',
            message: `重试 ${tried + 1}/${perItemMax}：${who}（等待 ${waitSec}s）`,
          });
          await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, {
            when: Date.now() + Math.max(50, waitMs), persistAcrossSessions: true,
          });
          return;   // cursor 不动，下一个 alarm 还跑这个号
        }
        // 重试用尽或本来就不可重试 → 记账走人，并在错误里带上试了几次
        if (tried > 1) fail.error = `${fail.error}（已重试 ${tried}/${perItemMax} 次）`;
      }

      if (result.failures.length) await appendJobFailures(jobId, result.failures);

      const newCursor = fresh.cursor + result.processed;
      const patch = {
        cursor: newCursor,
        done: newCursor,
        itemAttempt: 1,        // 换下一个号，重试计数归零
        ok: fresh.ok + result.ok,
        failed: fresh.failed + result.failed,
        attemptedAt: null,
        lastStepAt: Date.now(),
        serviceRetryAttempt: 0,
      };

      if(job.parallelInvites){
        const ids=items.slice(chunkStart,newCursor).map(item=>item.id);
        Object.assign(patch,await inviteReceipts(fresh,ids,chrome.storage.local),{inviteBatchIds:[],inviteRateAttempts:0,
          inviteRetryLimit:fresh.inviteRetryLimit&&fresh.inviteRetryLimit<Number(job.requestedInviteConcurrency??items.length)?
            Math.min(items.length,fresh.inviteRetryLimit*2):null});
      }
      if (newCursor >= fresh.total) {
        await patchJob(jobId, patch);
        await finalizeJob(jobId);
        return;
      }

      if (spec.gated) {
        // 用同名 alarm 覆盖重排到"下一步"（F1 第三层），然后让出等 alarm 唤醒。
        const waitMs = Math.max(fresh.gapMs, ...result.failures.map(f => importRetryWait(fresh.gapMs, f, fresh.itemAttempt)));
        const waitSec = waitMs / 1000;
        await updateJob(jobId, { ...patch, retryNotBefore: Date.now() + waitMs, state: 'waiting', message: `${waitMs > fresh.gapMs ? '服务端要求等待' : '导入间隔'} ${waitSec}s（${newCursor}/${fresh.total}）` });
        if (waitMs === 0) continue;
        await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, { when: Date.now() + Math.max(50, waitMs), persistAcrossSessions: true });
        await operationLock.renewOperation(`job:${jobId}`);
        return;
      }

      // batch：本次 SW 活动内直接推进到下一个 chunk（安全 alarm 已覆盖 SW 猝死）。
      await updateJob(jobId, { ...patch, state: 'running', message: `${fresh.label} ${newCursor}/${fresh.total}` });
    }
  } catch (err) {
    await handleJobError(jobId, err);
  } finally {
    stopHeartbeat(hb);
    activeJobs.delete(jobId);
  }
}

async function finalizeJob(jobId) {
  await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
  const job = await getJob(jobId);
  if (!job) return;
  const label = job.label ?? WORKERS[job.worker]?.label ?? '作业';
  const message = `${label} 完成：成功 ${job.ok}，失败 ${job.failed}`;
  await updateJob(jobId, { state: 'done', message });
  await log('info', message);
  await scrubJobSecrets(jobId);
  await operationLock.releaseOperation(`job:${jobId}`);
  void notify.pushMessage('job', job.failed ? 'warn' : 'ok', label, message);
}

/**
 * 作业不再需要推进时抹掉明文密码。
 * items 直接删（续跑靠 cursor，重试靠 failures，都用不到它）；
 * failures 只脱掉密码字段，保留账号名和失败原因，方便你回表格定位。
 */
/**
 * 作业收尾时的密码清理。
 *
 * 只删 items（整份源表格，可能上千行密码）——它跑完就是纯负担。
 * **失败记录里的密码保留**：那是"重试失败账号"唯一需要的东西，
 * 而且只有几十行。之前一并抹掉，等于把重试功能废了
 * （界面上只会告诉你"请重新载入源表格"，那才是真正的麻烦）。
 *
 * 失败记录的密码由 expireFailureSecrets 按 7 天兜底自动清，
 * 也可以在界面上一键清。
 */
async function scrubJobSecrets(jobId) {
  try {
    await dropJobItems(jobId);
    await expireFailureSecrets(jobId);   // 只清过期的，不动新鲜的
  } catch { /* 清理失败不致命，pruneJobs 还有兜底 */ }
}

/** onAlarm / 驱动过程任何异常都收敛到这里：清 alarm + 写 state:'error'（F8）。 */
async function handleJobError(jobId, err) {
  const msg = err instanceof ApiError ? err.message : String(err?.message ?? err);
  let retainLock = false;
  try {
    await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
    const job = await getJob(jobId);
    const info = classifyFailure(err);
    if (job && job.worker !== 'import' && info.temporary === true) {
      const attempt = (job.serviceRetryAttempt ?? 0) + 1;
      const retryMs = [30_000, 60_000, 120_000, 240_000, 300_000]
        [Math.min(attempt - 1, 4)];
      await updateJob(jobId, {
        state: 'waiting', attemptedAt: null, serviceRetryAttempt: attempt,
        message: `站点更新或服务暂不可用，${Math.round(retryMs / 1000)}s 后自动恢复（第 ${attempt} 次）`,
      });
      await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, {
        when: Date.now() + retryMs, persistAcrossSessions: true,
      });
      await operationLock.renewOperation(`job:${jobId}`).catch(() => {});
      await log('warn', `作业 ${jobId} 暂停在 cursor=${job.cursor}；站点恢复后自动重试：${msg}`);
      retainLock = true;
      return;
    }
    await patchJob(jobId, { attemptedAt: null });
    await updateJob(jobId, { state: 'error', message: `作业异常：${msg}` });
    await log('error', `作业 ${jobId} 异常：${msg}`);
  } catch {
    /* storage 也挂了：至少别让 SW 崩，等下次 rehydrate */
  } finally {
    // 即使 storage / 日志本身坏掉，也不能让僵尸锁永久堵住后续操作。
    if (!retainLock) await operationLock.releaseOperation(`job:${jobId}`).catch(() => {});
  }
}

// ——— alarm 唤醒 + 自愈 ———

const PENDING_ALARM = 'pokefleet_pending_schedule';

/**
 * 排队预约的兜底 alarm。
 *
 * 主路径是事件驱动（轮换到终态时 onSettled 立刻接手），这个只防一种情况：
 * SW 恰好在收尾那一刻被杀，事件丢了。
 *
 * 关键设计：**只在真有排队时才存在**，队列空了立刻清掉。
 * 所以平时是零开销 —— 不像登录检查那样一直每分钟醒着。
 * 周期用 5 分钟而不是 1 分钟：主路径正常时它永远不触发，
 * 真需要它兜底时晚几分钟远好过一直空转。
 */
async function ensurePendingAlarm() {
  try {
    const [pending, manual] = await Promise.all([schemes.listPending(), readManualRestart()]);
    if (!pending.length && !manual) {
      await chrome.alarms.clear(PENDING_ALARM);
      return;
    }
    const has = await chrome.alarms.get(PENDING_ALARM);
    if (!has) {
      await chrome.alarms.create(PENDING_ALARM, {
        delayInMinutes: 5, periodInMinutes: 5, persistAcrossSessions: true,
      });
    }
  } catch { /* 兜底本身不许出声 */ }
}

async function pendingScheduleSafetyNet() {
  try {
    const [pending, manual] = await Promise.all([schemes.listPending(), readManualRestart()]);
    if (!pending.length && !manual) { await chrome.alarms.clear(PENDING_ALARM); return; }
    await onFleetSettled('兜底检查');
    await ensurePendingAlarm();   // 跑掉一条后队列可能空了
  } catch { /* 兜底本身不许出声 */ }
}

async function authWatchdog() {
  const vault = await getAuthVaultStatus(chrome.storage.local);
  if (!vault.enabled || !vault.hasCredentials) return;
  await restoreToken();
  if (!api.hasToken || !usableToken(api.getToken())) {
    await recoverAuth({ failedToken: api.getToken(), reason: 'Token 缺失或即将到期' });
    return;
  }
  try {
    // 这是无副作用的轻量探针。若返回 401，LpmApi 会自动进入同一个 single-flight 恢复器。
    await api.getMe();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return; // 恢复器已处理/已安排持久重试
    // 网络短抖不等于退出，不抢着重登；任务请求与下一轮 watchdog 会继续判断。
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RELAY_ALARM) { void relay.tick().catch(e=>log('warn','地区接力检查：'+e.message)); return; }
  if (alarm.name === DAILY_ALARM) { void daily.tick(); return; }
  if (alarm.name === HEAL_ALARM) { void restoreToken().then(()=>healthRotation.tick()).catch(e=>log('warn',e.message));return; }
  if (alarm.name === SHOP_ALARM) { void restoreToken().then(() => shopPurchase.tick()).catch(e => log('warn', '轮换购买唤醒：' + e.message)); return; }
  if (alarm.name === RENAME_ALARM) { void trainerRename.tick(); return; }
  if (alarm.name === TRAINING_ALARM) { void training.tick(); return; }
  if (alarm.name.startsWith('pokefleet_fleet')) {
    void groups.alarm(alarm.name).catch(e => log('error', `分组唤醒失败：${e?.message ?? e}`)); return;
  }
  if (alarm.name === fleet.FLEET_WATCHDOG_ALARM) {
    void groups.recover().catch(e => log('error', `轮换自检失败：${e?.message ?? e}`).catch(() => {}));
    return;
  }
  if (alarm.name === inventoryCapture.CAPTURE_ALARM) { void inventoryCapture.processInventoryQueue(); return; }
  if (alarm.name === inventoryDrive.DRIVE_ALARM) { void inventoryDrive.onDriveAlarm(); return; }
  if (alarm.name === AUTH_RECOVERY_ALARM) { void loginFromVault({ source: '后台重试' }); return; }
  if (alarm.name === PENDING_ALARM) { void pendingScheduleSafetyNet(); return; }
  if (alarm.name === AUTH_WATCHDOG_ALARM) { void authWatchdog(); return; }
  if(alarm.name===RESERVATION_ALARM){void runDueSchedules().catch(err=>log('error','预约调度：'+err.message));return;}
  if (alarm.name === schemes.SCHEDULE_ALARM) { void runDueSchedules(); return; }
  // 轮换阶段机：每次 alarm 只推进一个 phase（SPEC §3.1）。与作业 pipeline 各跑各的 alarm，互不排队。
  if (alarm.name === fleet.FLEET_ALARM) {
    fleet.advanceFleet().catch((e) => fleet.handleFleetError(e));
    return;
  }
  if (!alarm.name.startsWith(JOB_ALARM_PREFIX)) return;
  const jobId = alarm.name.slice(JOB_ALARM_PREFIX.length);
  runJob(jobId).catch((e) => handleJobError(jobId, e));
});

/**
 * F8：更新/重启会清掉 alarm（persistAcrossSessions 仅撑到扩展更新为止），
 * 所以 onInstalled/onStartup 扫一遍未结束的 job，缺 alarm 的按 attemptedAt/lastStepAt+gap 补排。
 * 只在生命周期事件里跑（不做顶层无条件 rehydrate）——避免与"alarm 触发的 runJob"抢着重排同名
 * alarm 造成同一 import job 并发双跑、重复加号。
 */
async function rehydrate() {
  const jobs = await listJobs();
  for (const job of jobs) {
    if (job.state !== 'running' && job.state !== 'waiting') continue;
    const name = JOB_ALARM_PREFIX + job.id;
    const existing = await chrome.alarms.get(name);
    if (existing) continue;
    const base = job.attemptedAt ?? job.lastStepAt ?? Date.now();
    const when = Math.max(Date.now() + 1000, job.retryNotBefore ?? 0, base + (job.gapMs ?? 0));
    await chrome.alarms.create(name, { when, persistAcrossSessions: true });
    await log('info', `恢复作业 ${job.id}（${job.state}），已重排唤醒 alarm`);
  }
  // 轮换未结束但 alarm 丢失（更新/重启清掉）→ 重排，从当前 phase 续跑
  await groups.recover();
}

/**
 * 扩展更新/浏览器重启后，持久锁可能比它的 owner 活得久。只有真实 job/fleet 已经
 * 终止时才清锁；仍在运行或仍待收队的 owner 必须保留，避免恢复时并发双跑。
 */
async function reconcileOperationLock() {
  // 两把锁都要查。之前只查 session 那把，account 的孤儿锁清不掉 ——
  // 一次导入被中断，加号功能就永久卡住，重启浏览器也解不开。
  const all = await operationLock.allOperations();
  for (const [resource, lock] of Object.entries(all)) {
    if (!lock) continue;
    await reconcileOne(resource, lock);
  }
}

async function reconcileOne(resource, lock) {
  const drop = () => operationLock.clearOperationLock(resource);
  if(lock.kind==='healthRotation'){if(await healthRotation.busy())return;return drop();}
  if(lock.kind==='shopPurchase'){if(await shopPurchase.busy())return;return drop();}
  if(lock.kind==='daily'){if(await daily.busy())return;return drop();}
  if(lock.kind==='rename'){if(await trainerRename.busy())return;return drop();}
  if(lock.kind==='training'){
    const job=await training.status();
    if(await training.busy())return;
    return drop();
  }
  if (lock.owner === GROUP_OWNER) {
    if ((await groups.raw()).some(row => needsCleanup(row.fleet))) return;
    return drop();
  }

  if (lock.kind === 'job' && String(lock.owner).startsWith('job:')) {
    const id = String(lock.owner).slice(4);
    if (!id || id.startsWith('pending:')) return drop();
    const job = await getJob(id);
    if (job && (job.state === 'running' || job.state === 'waiting')) return undefined;
    return drop();
  }
  if (lock.kind === 'fleet' && String(lock.owner).startsWith('fleet:')) {
    const f = await fleet.getRawFleet();
    const owns = f && `fleet:${f.id}` === lock.owner;
    // 只有这三种情况该保留锁：
    //   running / waiting  —— 还在跑
    //   error + authHalt   —— 等自动登录恢复后要用同一个 owner 续跑
    //   stopped + 没收干净  —— 号还挂着，不能让别的操作插进来
    //
    // 注意：**非认证的 error 不再算"脏"**。轮换因批次失败停摆时锁已经在
    // handleFleetError 里放掉了；这里如果还当它脏，重启后又会把锁保留下来，
    // 你就再也起不了新轮换 —— 两处逻辑必须一致。
    const dirty = owns && (
      f.state === 'running'
      || f.state === 'waiting'
      || (f.state === 'error' && f.authHalt === true)
      || (f.state === 'stopped' && f.teardownDone !== true)
    );
    if (dirty) return undefined;
    return drop();
  }
  return drop();
}

// ——— 状态聚合 ———

async function buildState() {
  await restoreToken();
  // 扩展更新后旧 content script 会失效。这里不仅“等页面推”，也主动抓一次；
  // 页面存在但桥接失效时 recoverAuth 会刷新一个 LPM 页让新桥接重新注入。
  if (!api.hasToken) {
    const direct = await pullTokenFromTab();
    // 首次使用、用户从未登录过时不应让登录页白等 36 秒。只有曾保存过用户资料，
    // 才说明这是“原来登录过、桥接或 Token 丢了”，此时才自动刷新页面恢复。
    const vault = await getAuthVaultStatus(chrome.storage.local);
    if (!direct && ((await storedUser()) || vault.hasCredentials)) {
      await recoverAuth({ reason: '扩展未检测到可用 Token' });
    }
  }
  const user = await storedUser();
  const jobsFull = await listJobs();
  const jobs = jobsFull.map(publicJob);

  if (!api.hasToken) {
    return {
      loggedIn: false, user: null, credentials: [], sessions: [], focusedCredentialId: null,
      onlineCount: 0, jobs, auth: await publicAuthConfig(),
    };
  }

  let credentials = [];
  try {
    credentials = await api.listCredentials();
    // 名字 → id 的解析唯一发生在这里。不调这行，keep 的 names 配了也不会生效。
    await keep.refreshFromCredentials(credentials);
  } catch (err) {
    await chrome.storage.local.set({pokefleet_validation_context_v1:{at:Date.now(),error:'账号读取失败，请进入空间刷新后重新核对'}}).catch(()=>{});
    if (err instanceof ApiError && err.status === 401) {
      // 不删除旧 Token：手机挤下线时 JWT 可能仍可供正在运行的请求使用；删除反而会人为打断任务。
      // 真正不可用时 API 恢复器已经冻结断点并安排后台重登。
      return {
        loggedIn: false, user: null, credentials: [], sessions: [], focusedCredentialId: null,
        onlineCount: 0, jobs, auth: await publicAuthConfig(),
      };
    }
    throw err;
  }

  let sessions = [];
  let focusedCredentialId = null;
  let maxSessions = user?.max_sessions ?? null;
  try {
    const status = await api.sessionStatus();
    taskHub.observe(status);
    sessions = status?.sessions ?? [];
    focusedCredentialId = status?.focused_credential_id ?? null;
    if (status?.max_sessions != null) maxSessions = status.max_sessions;
  } catch {
    /* session 拿不到不致命，账号列表已经够渲染 */
  }

  const onlineCount = sessions.filter((s) => ONLINE_STATUSES.has(String(s.status).toLowerCase())).length;
  const outUser = user ? { ...user, max_sessions: maxSessions ?? user.max_sessions } : null;
  await chrome.storage.local.set({pokefleet_validation_context_v1:{at:Date.now(),credentials:credentials.map(c=>({id:c.id,label:c.label,auth_username:c.auth_username,locked:c.locked,is_locked:c.is_locked})),protectedIds:[...await keep.protectedIds()],maxSessions}});

  return {
    loggedIn: true, user: outUser, credentials, sessions, focusedCredentialId, onlineCount, jobs,
    auth: await publicAuthConfig(),disconnectAll:await disconnectAll.status(),
  };
}

// ——— 导入前处理（F14：去重 + 与已存在凭据对账） ———

async function prepareImportRows(rows) {
  const clean = rows
    .map((r) => ({
      username: String(r.username ?? '').trim(),
      password: String(r.password ?? '').trim(),
      label: String(r.label ?? '').trim(),
    }))
    .filter((r) => r.username && r.password);
  if (!clean.length) throw new Error('没有解析出有效的账号/密码');

  const seen = new Set();
  let skippedDuplicate = 0;
  const deduped = [];
  for (const r of clean) {
    const key = r.username.toLowerCase();
    if (seen.has(key)) {
      skippedDuplicate += 1;
      continue;
    }
    seen.add(key);
    deduped.push(r);
  }

  let skippedExisting = 0;
  await restoreToken();
  if (api.hasToken) {
    try {
      const creds = await api.listCredentials();
      const have = new Set((creds ?? []).map((c) => String(c.auth_username ?? '').toLowerCase()).filter(Boolean));
      const filtered = [];
      for (const r of deduped) {
        if (have.has(r.username.toLowerCase())) skippedExisting += 1;
        else filtered.push(r);
      }
      deduped.length = 0;
      deduped.push(...filtered);
    } catch {
      /* 拉不到凭据就跳过对账，只做去重 */
    }
  }

  return { rows: deduped, skippedDuplicate, skippedExisting };
}

/** 单号最多试几次的上下限。1 = 关掉重试（旧行为）。 */
const ITEM_ATTEMPTS_DEFAULT = 3;
const ITEM_ATTEMPTS_MAX = 10;

/** 名字对照的中间结果。作业跑完一次性导出成 CSV。 */
const PROFILE_KEY = 'pokefleet_profile_rows';

async function readProfileRows() {
  const got = await chrome.storage.local.get(PROFILE_KEY);
  return got[PROFILE_KEY] ?? {};
}

let profileRowWrites = Promise.resolve();
function appendProfileRow(credentialId, gameName) {
  const task = profileRowWrites.then(async () => {
    const got = await chrome.storage.local.get(PROFILE_KEY);
    const rows = got[PROFILE_KEY] ?? {};
    rows[String(credentialId)] = gameName;
    await chrome.storage.local.set({[PROFILE_KEY]: rows});
  });
  profileRowWrites = task.catch(() => {});
  return task;
}

async function startImportJob(rows, gapMs, itemAttempts) {
  const gap = normalizeImportGap(gapMs, ADD_GAP_MS_DEFAULT);
  const attempts = Math.max(1, Math.min(ITEM_ATTEMPTS_MAX,
    Number(itemAttempts) || ITEM_ATTEMPTS_DEFAULT));
  const job = await startJob('import', rows, {
    gapMs: gap,
    meta: {
      message: `批量导入 ${rows.length} 个账号`,
      itemAttempts: attempts,
      itemAttempt: 1,
    },
  });
  await log('info',
    `批量导入已建立：${rows.length} 个账号，间隔 ${gap / 1000}s`
    + `${attempts > 1 ? `，每个号最多试 ${attempts} 次` : ''}`);
  return job;
}

// ——— 指令路由 ———

const MANUAL_RESTART_KEY = 'pokefleet_manual_restart_v1';

async function readManualRestart() {
  const got = await chrome.storage.local.get(MANUAL_RESTART_KEY);
  return got[MANUAL_RESTART_KEY] ?? null;
}

async function saveManualRestart(value) {
  if (value) await chrome.storage.local.set({ [MANUAL_RESTART_KEY]: value });
  else await chrome.storage.local.remove(MANUAL_RESTART_KEY);
}

let launchingManualRestart = null;
async function launchManualRestart(pending, reason = '') {
  if (launchingManualRestart) return launchingManualRestart;
  launchingManualRestart = (async () => {
    try {
      const result = await fleet.startFleet(pending.cfg);
      await saveManualRestart(null);
      await log('info', `✓ 旧轮换已收干净，自动启动用户排队的新轮换${reason ? `（${reason}）` : ''}`);
      void notify.pushMessage('fleet', 'ok', '重新开始已自动接上',
        '旧轮换残留已清理完成，新轮换已按刚才提交的配置启动。');
      return result;
    } catch (err) {
      const info = classifyFailure(err);
      const msg = String(err?.message ?? err);
      if (info.temporary === true) {
        const attempt = (pending.attempt ?? 0) + 1;
        await saveManualRestart({ ...pending, attempt, lastError: msg, updatedAt: Date.now() });
        await log('warn', `重新开始暂缓：站点仍不可用，保留新配置等待自动重试（第 ${attempt} 次）：${msg}`);
      } else {
        await saveManualRestart(null);
        await log('error', `重新开始失败，新配置未继续排队：${msg}`);
        void notify.pushMessage('fleet', 'error', '重新开始失败', msg);
      }
      return null;
    } finally {
      launchingManualRestart = null;
    }
  })();
  return launchingManualRestart;
}


/**
 * 预约到点：抢占当前轮换 → 载入方案 → 启动。
 *
 * 抢占的语义是"停掉手上的活去干预约的活"，但不能硬停 ——
 * 硬停会把号留在线上、任务还在跑，下一批的严格清场直接卡死。
 * 所以走的是正常的 stopFleet（停任务 → 解编队 → 下号），
 * 等它真的收干净了再启动新方案；收不干净就放弃这次预约并告警，
 * 绝不在脏状态上叠一个新轮换。
 */
/**
 * 轮换到达终态时调用：看看有没有排队的预约，能跑就立刻跑。
 *
 * **事件驱动，不轮询。**轮换结束这件事我们自己控制，不需要每分钟去猜。
 * 延迟从"最多 60 秒"变成"立刻"，而且一次多余的 SW 唤醒都没有。
 *
 * 但"结束"有三种，能不能接着跑不一样：
 *   done                      → 跑（每批都收过队，号是干净的）
 *   stopped + 收队完成         → 跑
 *   stopped + 收队没完成       → **不跑**（号还挂在线上，新轮换的严格清场会直接卡死）
 *   error（清过场、非登录问题） → 跑，但日志写明上一个是出错结束的
 *   error（登录失效 authHalt）  → **不跑**（自动登录恢复后会自己续跑上一个轮换，
 *                                两个轮换插在一起会打架）
 */
async function legacyOnFleetSettled(reason = '') {
  const manual = await readManualRestart();
  const pending = await schemes.listPending();
  if (!manual && !pending.length) return;

  const cur = await fleet.getRawFleet().catch(() => null);
  const state = cur?.state ?? 'idle';

  if (state === 'running' || state === 'waiting') return;   // 还没真结束

  if (state === 'stopped' && cur?.teardownDone !== true) {
    await log('warn', `${manual ? '↻ 重新开始请求' : `⏰ ${pending.length} 条预约`}已排队，`
      + '但上一个轮换还没收干净；后台会继续清场，干净后自动启动');
    return;
  }
  if (state === 'error' && cur?.authHalt === true) {
    await log('warn', `${manual ? '↻ 重新开始请求' : `⏰ ${pending.length} 条预约`}已排队，`
      + '但上一个轮换因登录失效停摆；等登录恢复、上一个轮换续跑完再接上');
    void notify.pushMessage('alert', 'warn', manual ? '↻ 重新开始被推迟' : '⏰ 排队的预约被推迟',
      '上一个轮换因登录失效停摆；登录恢复并完成旧轮换后，会自动接上排队请求。',
      [{ name: '排队中', value: manual ? '重新开始' : String(pending.length) }]);
    return;
  }

  // 手动点“重新开始”的请求优先于预约：这是用户当前明确提交的新配置。
  // 旧轮换清干净后立即自动接上，不要求用户守着界面再点一次。
  if (manual) {
    await launchManualRestart(manual, reason);
    await ensurePendingAlarm();
    return;
  }

  const head = await schemes.shiftPending();
  if (!head) return;
  await log('info',
    `⏰ 上一个轮换已${state === 'done' ? '完成' : state === 'error' ? '出错结束' : '停止'}`
    + `${reason ? `（${reason}）` : ''}，开始执行排队的预约「${head.name}」`);
  await launchScheduledScheme(head, { queued: true, prevState: state });
  await ensurePendingAlarm();   // 队列空了就把兜底 alarm 撤掉
}

/**
 * 按方案启动一次轮换。预约的即时执行和排队执行共用这一条路径 ——
 * 两边各写一遍迟早会走偏。
 */
async function launchScheduledScheme(item, { queued = false, prevState = null } = {}) {
  const scheme = await schemes.getScheme(item.schemeId);
  if (!scheme) {
    await log('error', `⏰ 预约「${item.name}」绑定的方案已被删除，无法执行`);
    void notify.pushMessage('alert', 'error', `⏰ 预约「${item.name}」执行失败`,
      '绑定的方案已被删除。请到轮换页重新建立预约。');
    return false;
  }
  const cfg = scheme.snapshot?._resolvedCfg;
  if (!cfg) {
    await log('error', `⏰ 方案「${scheme.name}」缺少可执行配置（请在轮换页重新保存一次该方案）`);
    void notify.pushMessage('alert', 'error', '预约执行失败', `方案「${scheme.name}」没有可执行配置`);
    return false;
  }
  try {
    const symPages = scheme.symbiosis?.enabled ? scheme.symbiosis : null;
    await fleet.startFleet(symPages
      ? { ...cfg, _symbiosis: symPages, _scheduleName: item.name }
      : { ...cfg, _scheduleName: item.name });
    await log('info', `⏰ 预约「${item.name}」已按方案「${scheme.name}」启动${queued ? '（排队后接上）' : ''}`);
    const nextAt = schemes.nextFireAt(item);
    void notify.pushMessage('summary', 'ok', `⏰ 预约「${item.name}」已启动`,
      queued
        ? `上一个轮换${prevState === 'done' ? '完成' : '结束'}后自动接上，按方案「${scheme.name}」开始运行。`
        : `按方案「${scheme.name}」开始运行。`,
      [
        { name: '方案', value: scheme.name },
        { name: '触发方式', value: queued ? '排队接上' : '抢占（已停掉上一个）' },
        { name: '重复', value: { none: '仅一次', daily: '每天', weekly: '每周' }[item.repeat] ?? (item.repeat ?? '—') },
        { name: '下次触发', value: nextAt ? new Date(nextAt).toLocaleString('zh-CN') : '不再重复', inline: false },
      ]);
    return true;
  } catch (err) {
    await log('error', `⏰ 预约启动失败：${err?.message ?? err}`);
    void notify.pushMessage('alert', 'error', '预约启动失败', `「${item.name}」：${err?.message ?? err}`);
    return false;
  }
}

async function runDueSchedules(){await reservations.initialize();await reservations.tick();}

async function readRotationAccountDirectory(){
    await restoreToken();const credentials=await api.listCredentials();await keep.refreshFromCredentials(credentials);
    const saved=(await chrome.storage.local.get('pokefleet_fleet_form')).pokefleet_fleet_form||{};
    const fields=['_selectedIds','fleet-pool','fleet-pool=all','fleet-pool=range','fleet-pool=names','fleet-pool=selected','fleet-range-from','fleet-range-to','fleet-name-text','fleet-name-field','fleet-name-skip','fleet-account-order'];
    return {credentials:credentials.map(c=>({id:c.id,label:c.label,auth_username:c.auth_username,account_status:c.account_status,locked:c.locked,is_locked:c.is_locked})),protectedIds:[...await keep.protectedIds()],saved:Object.fromEntries(fields.filter(k=>k in saved).map(k=>[k,saved[k]]))};
}
async function rosterAccounts(){const snapshots=await getAccounts(),cached=(await chrome.storage.local.get('pokefleet_validation_context_v1')).pokefleet_validation_context_v1?.credentials??[],byId=new Map(snapshots.map(a=>[String(a.credentialId),a]));for(const c of cached){const id=String(c.id),old=byId.get(id)??{};byId.set(id,{...old,credentialId:id,label:c.label||old.label||'',gameAccount:c.auth_username||old.gameAccount||''});}return [...byId.values()];}
let dailyTimer,dailyHeartbeat;
const daily=createDailyInteraction({getAccountNames:getAccounts,heartbeat:active=>{if(active&&!dailyHeartbeat)dailyHeartbeat=startHeartbeat();if(!active){stopHeartbeat(dailyHeartbeat);dailyHeartbeat=null;}},api,storage:chrome.storage.local,lock:operationLock,protectedIds:async()=>[...await keep.protectedIds()],interruptCapture:inventoryCapture.interruptInventoryCapture,
 allow:async()=>{if(await disconnectAll.isHeld())throw Error('全部断开保护中，请先解除保护');await restoreToken();},
 readPreset:async spec=>{if(!spec?.presetId)throw Error('请选择已有预设');return handlers.readTaskPreset(spec);},startFleet:async({groupId,cfg})=>{await groups.ready;return groups.start(groupId,cfg);},
 getFleet:async groupId=>{await groups.ready;return groups.instance(groupId).getRawFleet();},
 wake:async ms=>{clearTimeout(dailyTimer);dailyTimer=setTimeout(()=>void daily.tick(),ms);await chrome.alarms.create(DAILY_ALARM,{when:Date.now()+ms});},
});
let relayTimer;
const relay=createRegionRelay({storage:chrome.storage.local,scheme:schemes.getScheme,
 allow:async()=>{if(await disconnectAll.isHeld())throw Error('全部断开保持中，请先解除保持');await restoreToken();},
 resolve:cfg=>fleet.resolveRelayConfig(cfg),
 fleet:async id=>{await groups.ready;return groups.instance(id).getRawFleet();},
 start:(id,cfg)=>groups.start(id,cfg),stop:id=>groups.stop(id,{waitForCleanup:false}),
 busy:async()=>{if(await daily.busy()||await training.busy()||await trainerRename.busy())return true;const capture=await inventoryCapture.captureStatus();return (await groups.raw()).some(r=>needsCleanup(r.fleet))||(await listJobs()).some(operationLock.blocksSessionSchedule)||!!capture.currentId||(capture.paused?capture.manualPending:capture.pending)>0||!!(await operationLock.currentOperation());},
 reservationBusy:async()=>{const s=await reservations.read();return s.items.some(r=>['running','launching','preempting'].includes(r.status))||!s.paused&&!reservations.pauseRequested&&s.items.some(r=>r.enabled&&r.status==='pending'&&(r.mode==='after'||r.at<=Date.now()));},
 wake:async ms=>{clearTimeout(relayTimer);relayTimer=setTimeout(()=>void relay.tick().catch(e=>log('warn','地区接力检查：'+e.message)),Math.max(1000,ms));await chrome.alarms.create(RELAY_ALARM,{when:Date.now()+Math.max(1000,ms),persistAcrossSessions:true});}
});
const rosterService=createRosterService({storage:chrome.storage.local,getAccounts:rosterAccounts,getSnapshot:getAccountSnapshot,protectedIds:()=>keep.protectedIds(),loadCatalog:()=>training.catalog(),loadReference:async()=>((await chrome.storage.local.get('pokefleet_max_reference_v1')).pokefleet_max_reference_v1?.data||(await fetch(chrome.runtime.getURL('inventory/catalogs/max-reference.json'))).json()),groups,start:args=>handlers.startFleet(args)});
async function resolveTrainingRoster(args){if(!args.selection?.dynamicPowerListId)return args;const result=await rosterService.resolve({id:args.selection.dynamicPowerListId});if(!result.ids.length)throw Error('动态名单当前没有符合条件的账号');return {...args,selection:{...args.selection,accountIds:result.ids}};}
const bannedCleanup=createBannedCleanup({
  login:()=>api.getToken(),
  snapshot:async()=>{
    const opts={noAuthRetry:true,timeoutMs:15000};
    const [creds,status,tasks,fleets,retained,jobs]=await Promise.all([
      api.listCredentials(opts),api.sessionStatus(opts),api.listTasks(opts),groups.raw(),keep.getKeep(),listJobs()
    ]);
    if(!Array.isArray(status?.sessions)||!Array.isArray(tasks))throw Error('会话或任务列表不完整，请稍后再试');
    const blocked=new Set([...await keep.protectedIds(),Number(status.focused_credential_id)]);
    const names=new Set(retained.names.map(n=>String(n).trim().toLowerCase()));
    const add=ids=>{for(const id of ids??[])blocked.add(Number(id));};
    add(fleets.flatMap(r=>r.fleet?.cfg?.anchorIds??[]));
    const captureKey='pokefleet_inventory_capture_queue_v1';
    const queued=(await chrome.storage.local.get(captureKey))[captureKey]??[];
    add(queued.map(r=>r.id));
    const operation=await operationLock.currentOperation();
    const activeKey={training:'pokefleet_training_v1','trainer-rename':'pokefleet_trainer_rename_v1'}[operation?.owner];
    if(activeKey){
      const work=(await chrome.storage.local.get(activeKey))[activeKey];
      add(await trainingBatchAccountIds(chrome.storage.local,activeKey,work));add(work?.selection?.accountIds);
      add(work?.rows?.map(r=>r.credentialId??r.cid));
    }
    add(status.sessions.map(s=>s.credential_id));
    add(tasks.filter(t=>!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())).map(t=>t.credential_id));
    for(const {fleet:f} of fleets.filter(r=>needsCleanup(r.fleet))){
      add(f.group?.ownedIds);add(f.batch?.ids);
      for(const cfg of [f.cfg,...(f.symbiosis?.pages??[]).map(p=>p.cfg)]){add(cfg?.poolIds);add(cfg?.anchorIds);}
    }
    for(const claim of groups.admissions.values())add(claim.ownedIds);
    for(const j of jobs.filter(j=>['queued','running','waiting','paused'].includes(j.state))){
      for(const item of (await readJobItems(j.id)??[])){
        if(j.worker==='import')names.add(String(item.username).trim().toLowerCase());
        else if(j.worker!=='stopTasks')blocked.add(Number(item?.id??item?.credential_id??item));
      }
    }
    return creds.filter(bannedCredential).map(c=>({id:Number(c.id),name:String(c.auth_username??''),
      blocked:!c.auth_username||blocked.has(Number(c.id))||[c.auth_username,c.label].some(s=>names.has(String(s??'').trim().toLowerCase()))}));
  },
  remove:(row,check)=>api.deleteCredential(row.id,{noAuthRetry:true,timeoutMs:15000,beforeSend:()=>{
    check();if(keep.protectedIdsSync().has(row.id))throw Error('此账号已设为保留');
  }})
});
const taskHub=createTaskHub({
  authenticated:()=>api.hasToken,
  sessionStatus:()=>api.sessionStatus({noAuthRetry:true,timeoutMs:6000}),
  protectedIds:()=>keep.protectedIds(), fleets:()=>groups.raw(), jobs:listJobs,
  readers:{
    dailyGifts:()=>daily.gifts.status(), dailyNames:()=>daily.nameReader.read(),
    training:()=>training.status(), rename:()=>trainerRename.status(),
    purchase:()=>shopPurchase.issueRows(), heal:()=>healthRotation.issueRows(),
    capture:()=>getMeta(INVENTORY_RUN_KEY)
  }
});
let warehouseDirectoryRead;
const handlers = {
  async bannedCleanupPreview(){await restoreToken();return bannedCleanup.preview();},
  async bannedCleanupStart({token}){return bannedCleanup.start(token);},
  async bannedCleanupStatus(){return bannedCleanup.status();},
  async bannedCleanupStop(){return bannedCleanup.stop();},
  async syncToken({ token, user }) {
    // 站点页被手机挤掉后 localStorage 会变空。空值只代表“网页会话没了”，
    // 不代表后台手里的 JWT 已被服务端撤销，绝不能用它覆盖仍在跑任务的 Token。
    if (!token) {
      if (!api.hasToken) void loginFromVault({ source: '网页会话退出' });
      return { synced: false, preservedRuntimeToken: api.hasToken };
    }
    const changed = token !== api.getToken();
    await storeToken(token, user);
    if (changed && token) {
      await log('info', `已同步登录态：${user?.username ?? '未知用户'}`);
      await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
      await writeAuthRecoveryState({
        status: 'healthy', attempts: 0, lastError: '', nextAt: null,
        lastSuccessAt: Date.now(), notified: false,
      });
      void resumeAuthPausedWork();
    }
    return { synced: true };
  },

  async taskHubSummary({details=false,force=false}={}) {
    return taskHub.read({details:details===true,force:force===true});
  },
  async getState() {
    return buildState();
  },

  async refresh() {
    if (!api.hasToken) await pullTokenFromTab();
    return buildState();
  },

  async getSearchDirectory() {
    await restoreToken();
    if (!warehouseDirectoryRead) warehouseDirectoryRead=(async()=>{
      const validateResponse=payload=>{
        for(const node of [payload,payload?.data,payload?.pagination,payload?.data?.pagination,payload?.meta,payload?.data?.meta]){
          if(node?.partial===true || node?.complete===false || node?.is_complete===false || node?.ready===false || node?.success===false)throw Error('账号目录尚未完整');
        }
      };
      const rows=(await api.listCredentials({validateResponse})).map(({id,label,auth_username,account_status})=>({id,label,auth_username,account_status}));
      await chrome.storage.local.set({pokefleet_warehouse_directory_v1:{at:Date.now(),rows}});
      return rows;
    })().finally(()=>{warehouseDirectoryRead=null;});
    return warehouseDirectoryRead;
  },

  async getInventoryOverview() {
    return inventoryCapture.captureStatus();
  },

  async startValueAction({kind,rows,codes,concurrency=null}) {
    if(!['valueLabel','valueInvite'].includes(kind)||!Array.isArray(rows)||!rows.length)throw Error('请选择账号及操作');
    const seen=new Set(), items=rows.map(row=>{
      const id=Number(row.id);
      if(!Number.isSafeInteger(id)||id<1||seen.has(id))throw Error('账号名单无效或重复');
      seen.add(id);
      if(kind==='valueInvite')return {id};
      if(typeof row.label!=='string'||!row.label.trim())throw Error('LPM 名称不能为空');
      return {id,label:row.label};
    });
    const meta=kind==='valueInvite'?{friendCodes:friendCodes(codes),parallelInvites:true,
      requestedInviteConcurrency:concurrency===null?null:parallelCount({concurrency})}:{};
    await restoreToken();
    const credentials=await api.listCredentials();
    labelDirectoryCheck(kind,items,credentials);
    return publicJob(await startJob(kind,items,{meta}));
  },
  async valueActionStatus({id,kind}) {
    const job=id?await getJob(id):(await listJobs()).filter(j=>['valueLabel','valueInvite'].includes(j.worker)&&(!kind||j.worker===kind)).sort((a,b)=>b.startedAt-a.startedAt)[0];
    if(!job||!['valueLabel','valueInvite'].includes(job.worker)||(kind&&job.worker!==kind))return null;
    const failures=job.failed?(await readJobFailures(job.id)).slice(-12).map(r=>'CID '+r.item+' · '+r.error):[];
    return {...publicJob(job),failures,...(job.parallelInvites?{inviteTotal:job.total*job.friendCodes.length,
      ...await inviteReceipts(job,job.inviteBatchIds??[],chrome.storage.local)}:{})};
  },
  async renameAccounts(){const data=await handlers.trainingAccounts();const snapshotId=crypto.randomUUID();renameAccountSnapshot={snapshotId,credentials:data.credentials,protectedIds:data.protectedIds};return {...data,snapshotId};},
  async renamePreview(args){
    if(!renameAccountSnapshot||args.snapshotId!==renameAccountSnapshot.snapshotId)throw Error('账号列表预览已过期，请刷新账号列表后再生成');
    await log('info','批量改名：开始生成预览（使用已加载账号列表）');
    try{const draft=await trainerRename.preview({...args,credentials:renameAccountSnapshot.credentials,protectedIds:renameAccountSnapshot.protectedIds});await log('info',`批量改名：预览已生成，共 ${draft.rows.length} 个账号`);return draft;}catch(e){await log('error','批量改名：预览失败：'+e.message);throw e;}
  },
  async renameCancelPreview(args){return trainerRename.cancelPreview(args);},
  async renameStart(args){await restoreToken();return trainerRename.start(args);},
  async renameStatus(){const q=await trainerRename.status();if(!q)return null;const session=(await chrome.storage.local.get('pokefleet_rename_session_v1')).pokefleet_rename_session_v1;return {...q,session,blockers:renameBlockers({...q,session})};},
  async renameArchive(args){await restoreToken();return trainerRename.archive(args);},
  async renameArchives(){return (await chrome.storage.local.get(RENAME_ARCHIVES))[RENAME_ARCHIVES]||[];},
  async renameDiagnostic({archiveId}={}){let q;if(archiveId){const list=await handlers.renameArchives();if(!list.some(a=>a.id===archiveId))throw Error('归档记录不存在');q=(await chrome.storage.local.get('pokefleet_rename_archive_v1:'+archiveId))['pokefleet_rename_archive_v1:'+archiveId]?.view;}else q=await handlers.renameStatus();return renameDiagnostic(q,{coreVersion:chrome.runtime.getManifest?.().version||'1.13.72',archiveId:archiveId||null,operation:await operationLock.currentOperation()});},
  async renameStop(){return trainerRename.stop();},
  async renameResume(){await restoreToken();return trainerRename.resume();},
  async renameReconcile(args){await restoreToken();return trainerRename.reconcile(args);},
  async trainingCancelRead(args) { return training.cancelRead(args); },
  async trainingReadAccounts(args) { await restoreToken();return training.readAccounts(args); },
  async shopAccounts() { return shopDirectory(); },
  async healthAccounts() { await restoreToken(); return healthDirectory(); },
  async healthPreview(args) { return healthRotation.prepare({...args,count:1}); },
  async healthStart(args) {
    if (await disconnectAll.isHeld()) throw Error('全部断开保护中，请先解除保护');
    await restoreToken(); return healthRotation.start(args);
  },
  async healthStatus(args) { return healthRotation.status(args); },
  async healthStop(args) { return healthRotation.stop(args); },
  async shopPreview(args) { return shopPurchase.prepare(args); },
  async shopStart(args) {
    if (await disconnectAll.isHeld()) throw Error('全部断开保护中，请先解除保护');
    await restoreToken(); return shopPurchase.start(args);
  },
  async shopStatus(args) { return shopPurchase.status(args); },
  async shopBusy() { return shopPurchase.busy(); },
  async shopStop(args) { return shopPurchase.stop(args); },
  async shopShortages(args) { return shopPurchase.shortageAccounts(args); },
  async shopReviewed(args) { return shopPurchase.acknowledge(args); },
  async trainingAccounts() {
    return readRotationAccountDirectory();
  },
  async trainingQueue(args) { await restoreToken(); return training.queue(await resolveTrainingRoster(args)); },
  async trainingCleanup(args) { await restoreToken(); return training.cleanup(args); },
  async maxReferenceStatus(args) { const {mons,compatible,...info}=await maxReference.get(args?.refresh===true);return info; },
  async trainingCatalog() { return training.catalog(); },
  async trainingRefreshMetadata() { return training.refreshMetadata(); },
  async trainingPreview(args) { await restoreToken(); return training.preview(await resolveTrainingRoster(args)); },
  async trainingStart(args) { await restoreToken(); return training.start(args); },
  async trainingStatus(msg) { return training.status(msg?.known); },
  async trainingClearRecords(args) { return training.clearRecords(args); },
  async trainingStop(args) { return training.stop(args); },
  async trainingResume(args) { await restoreToken(); return training.resume(args); },
  async trainingInspectIssue(args) { await restoreToken(); return training.inspectIssue(args); },
  async trainingRetryFailures(args) { await restoreToken(); return training.retryFailures(args); },
  async trainingReconcile() { await restoreToken(); return training.reconcile(); },
  async trainingCloseReviewed(args) { return training.closeReviewed(args); },

  async inventoryDriveStatus() { return inventoryDrive.driveStatus(); },
  async inventoryCandyCapacityDefaults() { return capacityCandy.defaults(); },
  async inventoryCleanupDefaults() { return capacityCleanup.defaults(); },
  async inventoryCleanupPreview(args) { return capacityCleanup.preview(args); },
  async inventoryCleanupStart(args) { return capacityCleanup.start(args); },
  async inventoryCapacityStatusPage(args) { return readCapacityStatus(args); },
  async inventoryCleanupStatus() { return capacityCleanup.status(); },
  async inventoryCleanupStop() { const f = await fleet.getRawFleet(); if (f?.cfg.capacityCleanup) return fleet.stopFleet({ waitForCleanup:false }); return { stopped:false }; },
  async listRolePresets() { return rolePresets.listRolePresets(); },
  async readRolePreset({ ref, taskTypes }) { return rolePresets.readRolePreset(ref, taskTypes); },
  async saveRolePreset(args) { return rolePresets.saveRolePreset(args); },
  async inventoryCandyCapacityPreview(args) { return capacityCandy.preview(args); },
  async inventoryCandyCapacityStart(args) { return capacityCandy.start(args); },
  async inventoryCandyCapacityStatus() { return capacityCandy.status(); },
  async inventoryCandyCapacityStop() { const f = await fleet.getRawFleet(); if (f?.cfg.capacityCandy) return fleet.stopFleet({ waitForCleanup:false }); return { stopped:false }; },
  async inventoryCandyPrepare(args) { await restoreToken(); return inventoryActions.prepare(args); },
  async inventoryCandyUse(args) { await restoreToken(); return inventoryActions.use(args); },
  async inventoryCandyAcknowledge(args) { return inventoryActions.acknowledge(args); },
  async inventoryDriveConfigure(args) { return inventoryDrive.saveDriveSettings(args); },
  async inventoryDriveAuthorize() { await inventoryDrive.authorizeDrive(true); return inventoryDrive.driveStatus(); },
  async inventoryDrivePreview(){return inventoryDrive.previewDriveRestore();},
  async inventoryDriveStart({ mode }) { return inventoryDrive.startDriveJob(mode); },
  async inventoryDriveResume() { return inventoryDrive.resumeDriveJob(); },

  async setInventoryCaptureGap({ gapMs }) {
    return inventoryCapture.setCaptureGap(gapMs);
  },

  async configureInventoryCapture(args) { return inventoryCapture.configureCapture(args); },
  async resumeInventoryCapture() { return inventoryCapture.resumeInventoryCapture(); },
  async stopInventoryCapture({runId}={}) {
    const stopRun = async () => {
      const current = await fleet.getRawFleet();
      if (runId && (runId !== current?.id || !current.cfg.inventoryStream)) throw Error('采集批次已变化，请刷新进度');
      if (current?.cfg.inventoryOnly && !['done','stopped'].includes(current.state))
        await fleet.stopFleet({waitForCleanup:false});
    };
    await Promise.all(runId ? [stopRun()] : [inventoryCapture.stopInventoryCapture(),stopRun()]);
    return {stopped:true};
  },
  async getInventoryOnlyProgress({offset=0,details=false}={}) {
    const run=await getMeta(INVENTORY_RUN_KEY);
    if(!run)return null;
    const f=await fleet.getRawFleet(), summary=inventoryProgress(run,{offset,details});
    if(f?.id===run.id){
      if(f.state==='stopped')Object.assign(summary,{state:f.teardownDone?'stopped':'stopping',reason:f.message});
      else if(f.authHalt||f.maintenanceHalt||f.state==='error')Object.assign(summary,{state:'waiting',reason:f.message});
    }
    return summary;
  },
  async startInventoryOnly({start,end,concurrency,batchSize,retryRunId,accountIds}) {
    const wanted=concurrency===undefined?(batchSize??null):concurrency;
    if(wanted!==null&&(!Number.isSafeInteger(wanted)||wanted<1))throw Error('固定并发请填写正整数');
    start=Number(start);end=Number(end);
    if(accountIds!==undefined&&(!Array.isArray(accountIds)||!accountIds.length||accountIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<1)))throw Error('指定采集的账号名单无效');
    if(accountIds===undefined&&!retryRunId&&(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start))
      throw Error('请填写有效的账号序号范围');
    await checkRenameAvailability();
    const busy=await operationLock.currentOperation();
    if(busy)throw Error('请先结束当前会话操作：'+(busy.label||'轮换'));
    await restoreToken();
    const [credentials,status]=await Promise.all([api.listCredentials(),api.sessionStatus()]);
    if(!Array.isArray(status?.sessions))throw Error('未能读取 LPM 会话名额，请重试');
    let poolIds, rangeCount;
    if(retryRunId){
      const run=await getMeta(INVENTORY_RUN_KEY), current=await fleet.getRawFleet();
      if(run?.id!==retryRunId||!(['stopped','done'].includes(run.state)||(current?.id===run.id&&current.teardownDone)))
        throw Error('采集记录已变化，请刷新后重试');
      const known=new Set(credentials.map(row=>Number(row.id)));
      const remaining=remainingInventoryIds(run);
      rangeCount=remaining.length; poolIds=remaining.filter(id=>known.has(id));
    }else if(accountIds!==undefined){
      const allowed=new Set(credentials.filter(c=>!c.locked&&!c.is_locked).map(c=>Number(c.id)));
      poolIds=[...new Set(accountIds.map(Number))].filter(id=>allowed.has(id));rangeCount=poolIds.length;
    }else{
      const ordered=sortAccountCredentials(credentials);
      if(end>ordered.length)throw Error('结束序号超过账号总数 '+ordered.length);
      poolIds=ordered.slice(start-1,end).map(row=>Number(row.id));rangeCount=poolIds.length;
    }
    if(!poolIds.length)throw Error('范围内没有待采账号');
    return fleet.startFleet({inventoryOnly:true,inventoryStream:true,inventoryConcurrency:wanted,
      inventoryRangeCount:rangeCount,poolIds,autoBatchSize:true,batchSize:wanted??1,loops:1,taskTypes:[],tether:false,
      onboardEnabled:false,coordEnabled:false,specialResearchEnabled:false,candy:{enabled:false}});
  },
  async captureOnlineInventory({ ids } = {}) {
    if (ids != null && (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => !Number.isSafeInteger(Number(id)) || Number(id) < 1))) throw new Error('请选择有效账号');
    const generation=inventoryCapture.captureGeneration();
    await restoreToken();
    const [status, credentials] = await Promise.all([api.sessionStatus(), api.listCredentials()]);
    const online = new Set((status?.sessions ?? [])
      .filter((session) => ONLINE_STATUSES.has(String(session.status).toLowerCase()))
      .map((session) => Number(session.credential_id)));
    const selected = ids == null ? null : new Set(ids.map(Number));
    const rows = credentials.filter((credential) => online.has(Number(credential.id)) && (!selected || selected.has(Number(credential.id))));
    if (selected && !rows.length) throw new Error('该账号当前未在线。保留旧快照；上号后可刷新，或到采集页批量更新。');
    const result=await inventoryCapture.enqueueInventoryCapture(rows, 'manual-online', {generation});
    if(generation!==inventoryCapture.captureGeneration())throw Error('本次刷新已被停止');
    return result;
  },

  async login({ username, password, remember = true }) {
    const data = await api.login(username, password);
    if (remember !== false) await saveAuthCredentials(chrome.storage.local, username, password);
    else await clearAuthCredentials(chrome.storage.local);
    await finishAuthRecovery(data, 'manual');
    await log('info', `登录成功：${data.user?.username}`);
    return { user: data.user, auth: await publicAuthConfig() };
  },

  async getAuthConfig() {
    return publicAuthConfig();
  },

  async setAuthConfig({ enabled, username, password }) {
    if (enabled === false) {
      await clearAuthCredentials(chrome.storage.local);
      await chrome.alarms.clear(AUTH_RECOVERY_ALARM);
      await chrome.alarms.clear(AUTH_WATCHDOG_ALARM);
      await writeAuthRecoveryState({
        status: 'disabled', attempts: 0, lastError: '', nextAt: null, notified: false,
      });
      await log('info', '无人值守自动登录已关闭，本机保存的登录凭据已删除');
      return publicAuthConfig();
    }

    const current = await getAuthVaultStatus(chrome.storage.local);
    const name = String(username ?? '').trim();
    const secret = String(password ?? '');
    // 密码框留空代表保留现有密文；改账号或首次开启时必须重新输入并验证。
    if (!secret) {
      if (!current.hasCredentials || (name && name !== current.username)) {
        throw new Error('首次启用或更换用户名时必须输入密码');
      }
      await writeAuthRecoveryState({ status: 'healthy', attempts: 0, lastError: '', nextAt: null, notified: false });
      await ensureAuthWatchdog();
      return publicAuthConfig();
    }

    // 保存前真实登录一次，错误凭据绝不进保险箱。
    const data = await api.login(name, secret);
    await saveAuthCredentials(chrome.storage.local, name, secret);
    await finishAuthRecovery(data, 'manual');
    await log('info', `无人值守自动登录已保存并验证：${name}`);
    return publicAuthConfig();
  },

  async testAuthConfig() {
    // 测试也走真实保险箱读取与登录，确保密文、接口和断点续跑链都可用。
    await writeAuthRecoveryState({ status: 'idle', attempts: 0, lastError: '', nextAt: null, notified: false });
    const ok = await loginFromVault({ source: '手动测试' });
    if (!ok) throw new Error((await readAuthRecoveryState()).lastError || '未保存可用的无人值守登录账号');
    return publicAuthConfig();
  },

  async getLog() {
    return readLog();
  },

  async clearLog() {
    await clearLog();
    return { ok: true };
  },

  async importAccounts({ rows, gapMs, itemAttempts }) {
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('没有可导入的行');
    const { rows: prepared, skippedDuplicate, skippedExisting } = await prepareImportRows(rows);
    if (!prepared.length) {
      throw new Error(`没有需要导入的新账号（去重 ${skippedDuplicate}，已存在 ${skippedExisting}）`);
    }
    if (skippedDuplicate || skippedExisting) {
      await log('info', `导入预处理：去重 ${skippedDuplicate} 个，跳过已存在 ${skippedExisting} 个，实际导入 ${prepared.length} 个`);
    }
    const job = await startImportJob(prepared, gapMs, itemAttempts);
    return { jobId: job.id, total: prepared.length, skippedDuplicate, skippedExisting };
  },

  async disconnectAllStart(args) {return disconnectAll.start(args);},
  async disconnectAllStatus(){return disconnectAll.status();},
  async disconnectAllRelease(args){return disconnectAll.release(args);},

  async batchActivate({ credentialIds, concurrency }) {
    if (!Array.isArray(credentialIds) || !credentialIds.length) throw new Error('没有选中任何账号');
    await restoreToken();
    const ids = await stripKeepIds(credentialIds);

    // Capacity must come from a fresh snapshot, never a guessed package limit.
    const status = await api.sessionStatus();
    const maxSessions = Number(status?.max_sessions);
    if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || !Array.isArray(status?.sessions))
      throw new Error('无法确认实时 Apex 名额，请刷新后重试');
    const online = new Set(status.sessions
      .filter(s => !['offline', 'disconnected'].includes(String(s.status).toLowerCase()))
      .map(s => Number(s.credential_id)));
    const toActivate = ids.filter(id => !online.has(Number(id)));
    const available = Math.max(0, maxSessions - online.size);
    if (toActivate.length > available) {
      throw new Error(`可用槽位不足：当前在线 ${online.size}/${maxSessions}，仅剩 ${available} 个槽位，需新上线 ${toActivate.length} 个。请先下线部分号或减少选择。`);
    }
    const effective = Math.min(parallelCount({concurrency: concurrency ?? 4}), maxSessions);
    const job = await startJob('activate', ids, { concurrency: effective, meta: { message: '批量上号' } });
    return { jobId: job.id };
  },

  async batchDeactivate({ credentialIds, concurrency }) {
    if (!Array.isArray(credentialIds) || !credentialIds.length) throw new Error('没有选中任何账号');
    const ids = await stripKeepIds(credentialIds);
    const job = await startJob('deactivate', ids, { concurrency, meta: { message: '批量下号' } });
    return { jobId: job.id };
  },

  async dispatchTask({ credentialIds, taskType, config, configByCredential, concurrency }) {
    if (!TASK_TYPES.includes(taskType)) throw new Error(`未知任务类型：${taskType}`);
    if (!Array.isArray(credentialIds) || !credentialIds.length) throw new Error('没有选中任何账号');
    await restoreToken();
    const ids = await stripKeepIds(credentialIds);
    const items = await presets.resolveDispatchItems(ids, taskType, { config, configByCredential });
    const job = await startJob('dispatch', items, {
      concurrency, meta: { taskType, label: `派发任务 ${taskType}`, message: `派发任务 ${taskType}` },
    });
    return { jobId: job.id };
  },

  /**
   * 停止指定号身上正在跑的任务，但**不踢号下线**。
   * 先拉全量任务列表按 credential_id 过滤出未结束的，再逐个 tasks/{id}/stop。
   */
  async stopTasks({ credentialIds, concurrency }) {
    if (!Array.isArray(credentialIds) || !credentialIds.length) throw new Error('没有选中任何账号');
    await restoreToken();
    const ids = await stripKeepIds(credentialIds);
    const idSet = new Set(ids);
    let tasks = [];
    try {
      tasks = await api.listTasks();
    } catch (err) {
      throw new Error(`拉取任务列表失败：${err?.message ?? err}`);
    }
    // F12：终态集合补全 + 大小写归一，避免误停/漏停（集合已抽到 api.js 与轮换 soak 共用）。
    const targets = (tasks ?? [])
      .filter((t) => idSet.has(t.credential_id) && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))
      .map((t) => t.id);

    if (!targets.length) {
      await log('info', '停止任务：选中的号没有正在运行的任务');
      const empty = await createJob('stopTasks', { worker: 'stopTasks', total: 0, state: 'done', message: '无运行中任务', label: '停止任务' });
      emit({ evt: 'job', job: publicJob(empty) });
      return { jobId: empty.id };
    }

    const job = await startJob('stopTasks', targets, { concurrency, meta: { message: '停止任务' } });
    return { jobId: job.id };
  },

  /** 下线整个号（比停任务更彻底，会释放 session 槽位）。 */
  async killSessions({ credentialIds, concurrency }) {
    if (!Array.isArray(credentialIds) || !credentialIds.length) throw new Error('没有选中任何账号');
    const ids = await stripKeepIds(credentialIds);
    const job = await startJob('kill', ids, { concurrency, meta: { message: '踢号下线' } });
    return { jobId: job.id };
  },

  async setMain({ credentialId }) {
    const owner = `manual:focus:${Date.now().toString(36)}`;
    await operationLock.acquireOperation({ owner, kind: 'manual', label: '设置主账号' });
    try {
      await restoreToken();
      await api.focus(credentialId);
      await log('info', `已设置主账号：${credentialId}`);
      return { ok: true };
    } finally {
      await operationLock.releaseOperation(owner);
    }
  },

  async stopJob({ jobId }) {
    stoppingJobs.add(jobId);
    activeJobs.get(jobId)?.abort();
    try {
      await updateJob(jobId, { state: 'stopped', message: '已手动停止' });
      await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
    } finally {
      stoppingJobs.delete(jobId);
    }
    // 在飞的 chunk 可能尚未返回；它返回并看到 stopped 后再释放锁，避免下一项操作
    // 与这个未结束的请求重叠。等待 alarm 的作业没有在飞请求，可立即释放。
    if (!activeJobs.has(jobId)) await operationLock.releaseOperation(`job:${jobId}`);
    await log('warn', `作业已停止：${jobId}`);
    return { ok: true };
  },

  /**
   * 删除一个作业（连同进度、明文、它占的锁）。
   * 之前没有这个入口：作业一卡住就永远躺在列表里、锁也一直被占着，
   * 既停不掉也删不掉，只能重装扩展。
   */
  async deleteJob({ jobId }) {
    const job = await getJob(jobId);
    if (!job) return { ok: true };
    if (job.state === 'running' || job.state === 'waiting') {
      throw new Error('作业还在运行，请先「停止」再删除');
    }
    await chrome.alarms.clear(JOB_ALARM_PREFIX + jobId);
    await dropJobItems(jobId).catch(() => {});
    await removeJob(jobId).catch(() => {});
    await operationLock.releaseOperation(`job:${jobId}`, { force: true }).catch(() => {});
    await log('info', `作业已删除：${job.label ?? jobId}`);
    return { ok: true };
  },

  /** 名字对照：只清结果，不动作业。 */
  async clearProfileResults() {
    await chrome.storage.local.remove(PROFILE_KEY);
    await log('info', '名字对照：结果已清除');
    return { ok: true };
  },

  /** 全部下线（保留账号与打团大号除外）。收队泄漏之后手动清场用。 */
  async killAll() {
    await restoreToken();
    const status = await api.sessionStatus();
    const online = (status?.sessions ?? []).map((s) => s.credential_id).filter((v) => v != null);
    if (!online.length) return { jobId: null, total: 0 };
    const ids = await stripKeepIds(online);
    const job = await startJob('kill', ids, { concurrency, meta: { message: '全部下线' } });
    await log('warn', `全部下线：${ids.length} 个号（保留账号与大号已排除）`);
    return { jobId: job.id, total: ids.length };
  },

  // ——— 保留账号 ———

  // ——— 方案库 ———
  async listSchemes() { return schemes.listSchemes(); },
  async getScheme({ id }) { return schemes.getScheme(id); },
  async getSchemeHistory({id}){await reservations.initialize();return {versions:await schemes.schemeHistory(id),references:await reservations.references(id)};},
  async getSchemeVersion({id,revision}){return schemes.getSchemeVersion(id,revision);},
  async compareSchemeVersions({id,from,to}){const [a,b]=await Promise.all([schemes.getSchemeVersion(id,from),schemes.getSchemeVersion(id,to)]);return schemeDifferences(a,b);},
  async prepareSchemeVersion({draft,source}){
    const reference=source?await schemes.getSchemeVersion(source.id,source.revision):null;
    if(draft.snapshot?._resolvedCfg){try{draft.snapshot._resolvedCfg=await captureSchemeConfig(draft.snapshot._resolvedCfg,presets,reference?.snapshot?._resolvedCfg);draft.cfgError=null;}catch(e){draft.cfgError=e.message;}}
    const same=draft.id?await schemes.getScheme(draft.id):(await schemes.listSchemes()).find(s=>s.name===draft.name);
    const previous=same?await schemes.getScheme(same.id):null;
    return {draft,expectedRevision:previous?(previous.revision||1):0,changes:previous?schemeDifferences(previous,draft):[]};
  },
  async applySchemeVersion({id,revision,targets}){await reservations.initialize();return reservations.changeVersion(await schemes.getSchemeVersion(id,revision),targets);},
  async saveScheme({ name, id, snapshot, symbiosis, note, cfgError, expectedRevision }) {
    if(snapshot?._resolvedCfg&&(!cfgError||expectedRevision==null)){try{snapshot={...snapshot,_resolvedCfg:expectedRevision==null?await captureSchemeConfig(snapshot._resolvedCfg,presets):await bindPresetConfig(snapshot._resolvedCfg,presets,{onRepair:message=>log('warn',message)})};cfgError=null;}catch(e){cfgError=e.message;}}
    const r = await schemes.saveScheme({ id, name, snapshot, symbiosis, note, cfgError, expectedRevision });
    r.cfgError=cfgError;
    await log('info', `方案「${r.name}」已${r.replaced ? '更新' : '保存'}`);
    return r;
  },
  async deleteScheme({id, expectedRevision, removePending = []}) {
    const result = await reservations.removeScheme(id,removePending,
      update => schemes.deleteScheme(id,expectedRevision,update));
    await log('info', '方案已删除'+(removePending.length ? '，同时删除 '+removePending.length+' 条预约' : ''));
    return {...result,removedReservations:removePending.length};
  },
  async duplicateScheme({ id, name }) { return schemes.duplicateScheme(id, name); },
  async exportSchemes({ ids }) { return schemes.exportSchemes(ids); },
  async importSchemes({ data, overwrite }) {
    const r = await schemes.importSchemes(data, overwrite === true);
    await log('info', `方案导入完成：新增 ${r.added}，覆盖 ${r.replaced}`);
    return r;
  },

  // ——— 预约 ———
  async listSchedules(){await reservations.initialize();return (await reservations.list()).items;},
  async scheduleQueueStatus(){await reservations.initialize();return reservations.list();},
  async scheduleImpact(args){await reservations.initialize();return reservations.preview(args);},
  async scheduleQueueControl(args){const result=await reservations.control(args,{requireApproval:true});if(args.action==='pause'&&!args.value)void reservations.tick().catch(()=>{});return result;},
  async listPendingSchedules(){return [];},
  async cancelPendingSchedule(){return {removed:0};},
  async saveSchedule({item,approval}){await reservations.initialize();const result=await reservations.save(item,{approval,requireApproval:true});if(result.enabled)void reservations.tick().catch(e=>log('warn','预约检查失败：'+e.message));return result;},
  async deleteSchedule({id}){return reservations.control({id,action:'delete'});},
  async toggleSchedule({id,enabled,approval}){return reservations.control({id,action:'toggle',value:enabled,approval},{requireApproval:true});},

  // ——— 日志导出 ———
  async exportLog() {
    const lines = await readLog();
    const head = `PokeFleet 运行日志导出\n导出时间：${new Date().toLocaleString('zh-CN')}\n共 ${lines.length} 条\n${'='.repeat(50)}\n`;
    const body = lines.map((l) => {
      const stamp = l.ts ?? l.at;
      const t = stamp ? new Date(stamp).toLocaleString('zh-CN', { hour12: false }) : '';
      return `${t} [${l.level ?? 'info'}] ${l.text ?? ''}`;
    }).join('\n');
    return { filename: `pokefleet-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.txt`, content: head + body };
  },

  // ——— 诊断 ———
  async diagnose() {
    await restoreToken();
    const [creds, status, logs, f] = await Promise.all([
      api.listCredentials().catch(() => []),
      api.sessionStatus().catch(() => ({ sessions: [] })),
      readLog().catch(() => []),
      fleet.getRawFleet().catch(() => null),
    ]);
    await keep.refreshFromCredentials(creds);
    const prot = [...(await keep.protectedIds())];
    return schemes.buildDiagnostics({
      credentials: creds, sessions: status?.sessions ?? [], logs, fleet: f, protectedIds: prot,
    });
  },

  // ——— 导出账号名对照（LPM 保存名 ↔ 游戏内训练师名 ↔ 游戏登录账号） ———

  /**
   * @param {boolean} restart  true = 丢掉已有结果重头扫；false（默认）= 只扫还没查到名字的
   */
  async startProfileScan({ credentialIds, restart = false, concurrency } = {}) {
    await restoreToken();
    const creds = (await api.listCredentials()) ?? [];
    await keep.refreshFromCredentials(creds);
    const all = credentialIds?.length
      ? credentialIds.map(Number).filter(Number.isFinite)
      : creds.map((c) => c.id);
    if (!all.length) throw new Error('没有可扫描的账号');

    // 上一次的 profile 作业如果还占着锁，新的就起不来（"永远卡在这里"就是这么来的）。
    // 已结束/已停止的直接清掉；还在跑的明确拒绝，让用户先停。
    for (const j of await listJobs()) {
      if (j.worker !== 'profile') continue;
      if (j.state === 'running' || j.state === 'waiting') {
        if (!restart) throw new Error('已经有一个名字对照扫描在跑；要重来请先「停止」，或用「重新开始」');
        await chrome.alarms.clear(JOB_ALARM_PREFIX + j.id);
        await patchJob(j.id, { state: 'stopped' }).catch(() => {});
      }
      await chrome.alarms.clear(JOB_ALARM_PREFIX + j.id);
      await dropJobItems(j.id).catch(() => {});
      await removeJob(j.id).catch(() => {});
      await operationLock.releaseOperation(`job:${j.id}`).catch(() => {});
    }

    if (restart) await chrome.storage.local.remove(PROFILE_KEY);

    // 续跑：只把还没查到名字的排进去。中途停了再点「继续」，
    // 不会把前面几百个号重新上下线一遍。
    const done = restart ? {} : await readProfileRows();
    const ids = all.filter((id) => !Object.prototype.hasOwnProperty.call(done, String(id)));
    if (!ids.length) {
      return { jobId: null, total: 0, alreadyDone: Object.keys(done).length, nothingToDo: true };
    }

    const sessionState = await api.sessionStatus();
    if (!Array.isArray(sessionState?.sessions) || !Number.isInteger(Number(sessionState.max_sessions))) throw Error('读不到登录名额，未开始名字读取');
    const onlineIds = new Set(sessionState.sessions.map(s=>Number(s.credential_id)));
    const free = Math.max(0, Number(sessionState.max_sessions)-sessionState.sessions.length);
    if (ids.some(id=>!onlineIds.has(id)) && !free) throw Error('没有空闲登录名额，请释放名额后再读取名字');
    concurrency = Math.min(parallelCount({concurrency:concurrency??3}), free || ids.length);
    const job = await startJob('profile', ids, {
      concurrency, meta: { message: `导出账号名对照：${ids.length} 个账号` },
    });
    await log('info',
      `开始导出账号名对照：${ids.length} 个账号${Object.keys(done).length ? `（已完成 ${Object.keys(done).length} 个，本次只补剩下的）` : ''}`);
    return { jobId: job.id, total: ids.length, alreadyDone: Object.keys(done).length };
  },

  /** 当前扫描进度，界面用它决定显示"开始 / 继续 / 重新开始"。 */
  async getProfileStatus() {
    const [done, creds, jobs] = await Promise.all([
      readProfileRows(),
      api.listCredentials().catch(() => []),
      listJobs().catch(() => []),
    ]);
    const running = (jobs ?? []).find((j) => j.worker === 'profile'
      && (j.state === 'running' || j.state === 'waiting'));
    const stopped = (jobs ?? []).find((j) => j.worker === 'profile'
      && (j.state === 'stopped' || j.state === 'error'));
    const total = (creds ?? []).length;
    const scanned = Object.keys(done).length;
    return {
      total,
      scanned,
      remaining: Math.max(0, total - scanned),
      runningJobId: running?.id ?? null,
      stoppedJobId: stopped?.id ?? null,
      filled: Object.values(done).filter(Boolean).length,
    };
  },

  /** 清掉本次扫描的全部结果和残留作业 —— 卡住时的退路。 */
  async clearProfileScan() {
    const jobs = await listJobs().catch(() => []);
    let killed = 0;
    for (const j of jobs ?? []) {
      if (j.worker !== 'profile') continue;
      await chrome.alarms.clear(JOB_ALARM_PREFIX + j.id).catch(() => {});
      await operationLock.releaseOperation(`job:${j.id}`).catch(() => {});
      await removeJob(j.id).catch(() => {});
      killed += 1;
    }
    await chrome.storage.local.remove(PROFILE_KEY);
    await log('info', `已清除账号名对照的扫描进度${killed ? `，并移除 ${killed} 个相关作业` : ''}`);
    return { ok: true, killed };
  },

  /** 把已扫到的结果导出成 CSV。作业没跑完也能导，导已有的部分。 */
  async exportProfileCsv() {
    const [got, creds] = await Promise.all([
      chrome.storage.local.get(PROFILE_KEY),
      api.listCredentials().catch(() => []),
    ]);
    const names = got[PROFILE_KEY] ?? {};
    // 必须与账号管理页 / 轮换序号使用完全相同的顺序：保存标签，其次 credential_id。
    // 不能遍历 names；名字扫描是 3 并发，写入先后取决于网络快慢，会把 CSV 顺序打乱。
    const collator = new Intl.Collator('zh', { numeric: false, sensitivity: 'base' });
    const orderedCreds = [...(creds ?? [])].sort((a, b) => {
      const byLabel = collator.compare(String(a.label ?? ''), String(b.label ?? ''));
      return byLabel !== 0 ? byLabel : Number(a.id) - Number(b.id);
    });
    // CSV 转义：字段里有逗号/引号/换行时必须包引号并把引号翻倍
    const esc = (v) => {
      const t = String(v ?? '');
      return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
    };
    const lines = ['LPM保存名称,PokemonGO训练师名,PokemonGO游戏账号'];
    let filled = 0;
    for (const c of orderedCreds) {
      const idStr = String(c.id);
      if (!Object.prototype.hasOwnProperty.call(names, idStr)) continue;
      const gameName = names[idStr];
      const lpmName = c.label ?? c.auth_username ?? `#${idStr}`;
      const gameAccount = c.auth_username ?? '';
      lines.push(`${esc(lpmName)},${esc(gameName)},${esc(gameAccount)}`);
      if (gameName) filled += 1;
    }
    // BOM 打头，Excel 打开中文才不乱码
    const content = `\uFEFF${lines.join('\r\n')}\r\n`;
    return {
      filename: `pokefleet-accounts-${new Date().toISOString().slice(0, 10)}.csv`,
      content,
      total: lines.length - 1,
      filled,
    };
  },

  async getKeep() {
    return keep.getKeep();
  },

  async setKeep({ ids, names, autoOnline }) {
    const next = await keep.setKeep({ ids, names, autoOnline });
    await log('info', `保留账号已更新：${next.ids.length} 个钉选 + ${next.names.length} 个按名字`);
    return next;
  },

  // ——— Discord / PushPlus 通知 ———

  async getNotifyConfig() {
    return notify.getConfig();
  },

  async setNotifyConfig({ config }) {
    return notify.setConfig(config);
  },

  async testNotify({ channel, config }) {
    return notify.sendTest(channel ?? 'discord', config);
  },

  /** F15：手动续跑。有了 rehydrate/Phase A，只需把 state 拨回 waiting + 立刻排一个 alarm。 */
  async resumeJob({ jobId }) {
    const job = await getJob(jobId);
    if (!job) throw new Error('作业不存在');
    if (job.state !== 'stopped' && job.state !== 'error') throw new Error('只有已停止或出错的作业可以续跑');
    await operationLock.acquireOperation({
      owner: `job:${jobId}`, kind: 'job', label: job.label ?? '后台作业',
      resource: operationLock.resourceOfWorker(job.worker),
    });
    try {
      await restoreToken();
      // 单号重试计数要归零。
      // 不归零的话：如果作业正好是在某个号重试到第 3 次时被停的，
      // 续跑后那个号会立刻被判"次数用尽"直接跳过 —— 你以为续跑了，
      // 实际上白白丢掉一个本来还能救的号。停过一次就重新给满次数才合理。
      await updateJob(jobId, { state: 'waiting', message: '已恢复，准备续跑', itemAttempt: 1 });
      await chrome.alarms.create(JOB_ALARM_PREFIX + jobId, { when: Date.now() + 1000, persistAcrossSessions: true });
      await log('info', `作业 ${jobId} 已恢复续跑`);
      return { ok: true };
    } catch (err) {
      await operationLock.releaseOperation(`job:${jobId}`);
      throw err;
    }
  },

  /**
   * 导入作业的失败明细。tsv 为可直接粘回表格的文本（账号/密码/序号/原因/详情）。
   * failures 含明文密码，但这是**显式拉取**，不走广播，合规（F9）。
   */
  async getJobFailures({ jobId }) {
    const job = await getJob(jobId);
    if (!job) throw new Error('作业不存在');
    const failures = await readJobFailures(jobId);
    const esc = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' '); // F20：清掉分隔符，避免粘回表格错行
    const tsv = failures
      .map((f) => [esc(f.username), esc(f.password), esc(f.label), esc(f.reasonLabel ?? '未知'), esc(f.error)].join('\t'))
      .join('\n');

    const byKind = {};
    for (const f of failures) {
      const k = f.kind ?? 'unknown';
      byKind[k] = byKind[k] ?? { label: f.reasonLabel ?? '未知错误', retryable: f.retryable !== false, count: 0 };
      byKind[k].count += 1;
    }

    return {
      failures,
      tsv,
      count: failures.length,
      retryableCount: failures.filter((f) => f.retryable !== false).length,
      byKind,
    };
  },

  /**
   * 用失败明细建一个新的导入作业，不影响原作业记录。
   * 默认只重试可重试的（密码错、已存在、结果未知这类重试也白撞，硬塞只吃限速额度）。
   */
  async retryFailed({ jobId, gapMs, includeAll = false, itemAttempts }) {
    const job = await getJob(jobId);
    if (!job) throw new Error('作业不存在');
    const all = await readJobFailures(jobId);
    const picked = includeAll ? all : all.filter((f) => f.retryable !== false);
    const rows = picked
      .filter((f) => f.username && f.password)
      .map(({ username, password, label }) => ({ username, password, label }));
    if (!rows.length) {
      throw new Error(all.length
        ? '失败记录里没有可重试的行。作业结束后密码已从本地清除（安全考虑），请重新载入源表格，用「只导入这些账号」重试。'
        : '该作业没有失败记录');
    }
    const skipped = all.length - rows.length;
    await log('info', `重试失败账号：${rows.length} 个${skipped ? `（跳过 ${skipped} 个不可重试/无凭据）` : ''}`);
    const next = await startImportJob(rows, gapMs ?? job.gapMs, itemAttempts ?? job.itemAttempts);
    return { jobId: next.id, count: rows.length, skipped };
  },

  /** credentialId 在多号在线时是必填的（服务端强制），调用方拿不准就传当前 focus 的号。 */
  async listTaskConfigs({ credentialId } = {}) {
    await restoreToken();
    return api.listConfigs(credentialId);
  },

  /** 可用集章活动列表；每条的 id 是稳定字符串，派 stamp_rally 时作为 config.rally_id。 */
  async listStampRallies({ credentialId } = {}) {
    await restoreToken();
    return api.listStampRallies(credentialId);
  },

  // ——— 预设库 / bundle（§3） ———

  async listPresetReplacementGroups() { return presets.listPresetReplacementGroups(); },
  async previewGroupedPresetReplacement(args) { return presets.previewGroupedPresetReplacement(args); },
  async applyGroupedPresetReplacement(args) {
    const r = await presets.applyGroupedPresetReplacement(args);
    await log('info', `预设批量保存：替换 ${r.changed} 个，另存 ${r.created} 个，未处理 ${r.skipped} 个`);
    return r;
  },
  async listPresetReplacementEntries() { return presets.listPresetReplacementEntries(); },
  async previewPresetReplacement(args) { return presets.previewPresetReplacement(args); },
  async applyPresetReplacement(args) {
    const r = await presets.applyPresetReplacement(args);
    await log('info', `预设批量替换：已修改 ${r.changed} 项，无需修改 ${r.unchanged} 项`);
    return r;
  },
  async undoPresetReplacement() {
    const r = await presets.undoPresetReplacement();
    await log('info', `已撤销预设批量替换：恢复 ${r.restored} 项`);
    return r;
  },
  async previewPagePresetReplacement(args) { return planPagePresetReplacement(args, {...presets, ...rolePresets}); },
  async previewPresetDeletion(args) { return presets.previewPresetDeletion(args); },
  async deletePresetGroups(args) { return presets.deletePresetGroups(args); },
  async undoPresetDeletion() { return presets.undoPresetDeletion(); },
  async listPresets() {
    return presets.listPresets();
  },

  async savePreset({ preset }) {
    return presets.savePreset(preset);
  },

  async deletePreset({ presetId }) {
    return presets.deletePreset(presetId);
  },

  async previewPresetBundle({ json }) {
    return presets.previewPresetBundle(json);
  },

  async importBundle({ json, fingerprint }) {
    return presets.importBundle(json, {fingerprint});
  },

  async readTaskPreset({ pageId, presetId, taskType }) {
    const page = pageId ? await presets.readPresetPage(pageId) : null;
    if (pageId && !page) throw new Error('预设配置页已删除，请重新选择');
    const map = page ? page.presets : await presets.listPresetsMap();
    const preset = map[presetId];
    if (!preset || preset.taskType !== taskType) throw new Error('所选任务预设已删除或类型不匹配，请刷新列表');
    return { name: preset.name, taskType: preset.taskType, config: preset.config, pageName: page?.name ?? '当前预设库' };
  },

  async listPresetPages() {
    return presets.listPresetPages();
  },

  async savePresetPage({ id, name }) {
    const r = await presets.savePresetPage({ id, name });
    await log('info', `预设配置页「${r.name}」已${r.replaced ? '更新' : '保存'}：${r.presetCount} 个预设，${r.assignmentCount} 个账号分配`);
    return r;
  },

  async loadPresetPage({ id }) {
    const r = await presets.loadPresetPage(id);
    await log('info', `已载入预设配置页「${r.name}」：${r.presetCount} 个预设，${r.assignmentCount} 个账号分配`);
    return r;
  },

  async deletePresetPage({ id }) {
    return presets.deletePresetPage(id);
  },

  async exportPresetPages({ ids }) {
    return presets.exportPresetPages(ids);
  },

  async importPresetPages({ data, overwrite }) {
    const r = await presets.importPresetPages(data, overwrite === true);
    await log('info', `预设配置页导入完成：新增 ${r.added}，覆盖 ${r.replaced}`);
    return r;
  },

  async listAssignments() {
    return presets.listAssignments();
  },

  async assignPresetBatch(message) {
    return presets.assignPresetBatch(message);
  },

  async assignPreset({ credentialId, taskType, presetId }) {
    return presets.assignPreset(credentialId, taskType, presetId);
  },

  // ——— 编队轮换 / 保留账号（SPEC §1） ———

  async overviewActivities({kinds=activityKinds}={}) {
    const readers={training:()=>training.overview(),rename:()=>trainerRename.overview(),purchase:()=>shopPurchase.overview(),heal:()=>healthRotation.overview(),daily:()=>dailyActivities(chrome.storage.local,['daily']),dailyGifts:()=>dailyActivities(chrome.storage.local,['dailyGifts']),dailyNames:()=>dailyActivities(chrome.storage.local,['dailyNames'])};
    const requested=activityKinds.filter(k=>kinds.includes(k));
    const result={};
    await Promise.all(requested.map(async k=>{
      try{result[k]=[].concat(await readers[k]()||[]);}
      catch(e){(result.errors??={})[k]=String(e.message||e).slice(0,240);}
    }));
    return result;
  },
  async sessionOutlook() {
    await restoreToken();
    const [status,fleets,queue,protectedIds,operations]=await Promise.all([
      api.sessionStatus({noAuthRetry:true,timeoutMs:8000}),groups.raw(),reservations.read(),keep.protectedIds(),operationLock.allOperations()
    ]);
    taskHub.observe(status);
    const at=Date.now(),catalog=groups.catalog.map(g=>({...g}));
    if(Number.isSafeInteger(Number(status?.max_sessions)))refreshDefaultBudget(catalog,Number(status.max_sessions),protectedIds.size);
    const extra=(status?.sessions??[]).map(s=>'pokefleet_value_invite_session_'+Number(s.credential_id));
    const context='pokefleet_validation_context_v1';
    const [sessionLogs,inventory,activities]=await Promise.all([
      chrome.storage.local.get([...Object.keys(occupancySessionKeys),...extra,context]),
      fleets.some(r=>r.fleet?.cfg?.inventoryStream&&needsCleanup(r.fleet))?getMeta(INVENTORY_RUN_KEY):null, handlers.overviewActivities()
    ]);
    return buildOutlook({status,protectedIds,catalog,fleets,queue,sessionLogs,activities:activityKinds.flatMap(k=>activities[k]||[]),
      credentials:sessionLogs[context]?.credentials??[],operation:operations.session,inventory,at});
  },
  async listFleetGroups() { return groups.list(); },
  async saveFleetGroup(args) { return groups.save(args); },
  async removeFleetGroup({ id }) { return groups.remove(id); },
  async getAllFleets() { return (await groups.raw()).map(row => ({ id: row.id, fleet: groups.instance(row.id).publicFleet(row.fleet) })); },
  async stopAllFleets() { await relay.pause({reason:'已手动停止所有工作组'});const pause=reservations.control({action:'pause',value:true,reason:'手动停止任务后暂停，避免旧预约立即重启任务'});const result=await groups.stopAll();await pause;return result; },
  async stopFleetGroup({ id }) {await relay.pause({groupId:id,reason:'已手动停止工作组'});const pause=reservations.control({action:'pause',value:true,reason:'手动停止任务后暂停，避免旧预约立即重启任务'});const result=await groups.stop(id);await pause;return result;},

  async startFleet({ cfg, groupId = 'default',source }) {
    if(source){
      const version=await schemes.getSchemeVersion(source.id,source.revision);
      const saved=version.snapshot?._resolvedCfg;
      cfg=await captureSchemeConfig(cfg,presets,saved);
      cfg._schemeVersion={id:version.id,name:version.name,revision:version.revision||1,modified:!equivalent(saved,cfg)};
    }
    await relay.pause({groupId,reason:'手动启动其他方案，接力已暂停'});
    await groups.ready;
    if (groups.catalog.length || groupId !== 'default') return groups.start(groupId, cfg);
    const cur = await fleet.getRawFleet().catch(() => null);
    const dirtyTerminal = cur && (
      (cur.state === 'stopped' && cur.teardownDone !== true)
      || (cur.state === 'error' && cur.authHalt !== true)
    );
    if (dirtyTerminal) {
      const owner = `fleet:${cur.id}`;
      // 非认证 error 以前会释放锁；重新开始接管前先把 session 锁拿回来，
      // 保证“旧轮换清场 → 新轮换启动”之间不会插入其他上下号操作。
      await operationLock.acquireOperation({
        owner, kind: 'fleet', label: '编队轮换（重新开始清场）',
      });
      await saveManualRestart({ cfg, queuedAt: Date.now(), attempt: 0 });
      await fleet.stopFleet({ waitForCleanup: false });
      await ensurePendingAlarm();
      await log('warn', '↻ 已接受重新开始：正在接管旧轮换并清理残留；清场成功后会自动启动刚提交的新配置');
      return { fleetId: cur.id, queuedRestart: true };
    }
    return fleet.startFleet(cfg);
  },

  async resumeFleet({ groupId = 'default', mode, key, allowSkip } = {}) {
    return groups.resume(groupId, { mode, key, allowSkip });
  },

  async runPresetVersions({groupId='default',id,edit,library}) {
    await groups.ready;return groups.instance(groupId).runPresetControl({id,edit,library});
  },
  async controlRun({groupId='default',id,action,cid,batchNo,activatedAt}={}) { await groups.ready;return groups.instance(groupId).controlRun({id,action,cid,batchNo,activatedAt}); },
  async getAccountDiagnostic({groupId='default',id,cid}={}) { await groups.ready;return groups.instance(groupId).getAccountDiagnostic({id,cid}); },
  async relayLists(){return relay.list();},
  async relaySave({plan}){return relay.save(plan);},
  async relayControl(args){const result=await relay.control(args);return result;},
  async relayPause(args){return relay.pause(args);},
  async adventureConfig(){return adventure.config();},
  async adventureSaveConfig({config}){return adventure.saveConfig(config);},
  async adventureAcknowledge(args){return adventure.acknowledge(args);},
  async adventureStatus(){const rows=await adventure.read(),accounts=await api.listCredentials();return rows.map(r=>({...r,account:accounts.find(a=>Number(a.id)===r.credential_id)?.auth_username||accounts.find(a=>Number(a.id)===r.credential_id)?.label||'账号名称待刷新'}));},
  async adventureStop(){return adventure.stopAll();},
  async dailyGiftPreview(args){if(await daily.busy())throw Error('每日互动正在处理，请稍候');return daily.gifts.prepare(args);},
  async dailyGiftStart(args){if(await daily.busy())throw Error('每日互动正在处理，请稍候');return daily.gifts.start(args);},
  async dailyGiftRecheck(args){if(await daily.busy())throw Error('每日互动仍在运行，请等收尾后复核');return daily.gifts.recheck(args);},
  async dailyGiftHistory(){return daily.gifts.history();},
  async dailyGiftStatus(){return daily.gifts.status();},
  async dailyNameStart(args){return daily.nameReader.start(args);},
  async dailyNameResume(args){return daily.nameReader.resume(args);},
  async dailyNameStatus(){return daily.nameReader.read();},
  async dailyAccounts(){return daily.accounts();},
  async dailyBindFriend(args){return daily.bindFriend(args);},
  async dailyRematch(args){return daily.rematch(args);},
  async dailyLists(){return daily.lists();},
  async dailySmallExclusions(){return daily.smallExclusions();},
  async dailySetSmallExclusions(args){return daily.setSmallExclusions(args);},
  async dailyScan(args){return daily.scan(args);},
  async dailyPreview(args){return daily.preview(args);},
  async dailyStart(args){return daily.start(args);},
  async dailyStop(args){return daily.stop(args);},
  async dailyStatus(){return {busy:await daily.busy()};},
  async dailyClearFinished(){return daily.clearFinished();},
  async dailyRemove(args){return daily.remove(args);},
  async rosterAccountSelection(){return readRotationAccountDirectory();},
  async rosterLists(){return rosterService.list();},
  async rosterAnalyze(args){return rosterService.resolve(args);},
  async rosterSavePower(args){return rosterService.savePower(args);},
  async rosterRemove(args){return rosterService.remove(args);},
  async rosterCreateFollowup(args){return rosterService.create(args);},
  async rosterFollowupDetail(args){return rosterService.detail(args);},
  async rosterFollowupPreview(args){return rosterService.preview(args);},
  async rosterFollowupStart(args){return rosterService.start(args);},
  async getAccountActivity(args) { return accountActivity(args, {groups, daily}); },
  async getRunReports({groupId='default'}={}) { await groups.ready;return groups.instance(groupId).getRunReports(); },

  async controlRefill({groupId='default',key,action,cid}={}) { await groups.ready;return groups.instance(groupId).controlRefill({key,action,cid}); },

  async confirmFleetOffline({groupId='default',id,confirmed}={}) {
    await relay.pause({groupId,reason:'手动确认离线，接力已暂停'});
    if(groupId==='default')await saveManualRestart(null);
    await reservations.control({action:'pause',value:true,reason:'手动确认离线后暂停预约，避免重新拉起任务'});
    await groups.ready;
    return groups.instance(groupId).confirmOfflineStop({id,confirmed});
  },

  async stopFleet({ groupId = 'default' } = {}) {
    await relay.pause({groupId,reason:'已手动停止，接力不会自动重启'});
    if(groupId==='default')await saveManualRestart(null);
    const pause=reservations.control({action:'pause',value:true,reason:'手动停止任务后暂停，避免旧预约立即重启任务'});
    const result=await groups.stop(groupId);await pause;return result;
  },

  async sparringPending({scope}){
    if(!['batch','all'].includes(scope))throw Error('请选择名单来源');
    const winners=await handlers.sparringWinners();
    if(winners.length!==1)throw Error(winners.length?'当前有多个 Winner，请只保留本轮的大号。':'请先在 LPM 开启一个 Friendship Winner，再载入名单。');
    return daily.battlePending(winners[0].id,scope);
  },
  async sparringWinners(){
    await restoreToken();
    const [tasks,accounts]=await Promise.all([api.listTasks(),api.listCredentials()]);
    const names=new Map(accounts.map(a=>[Number(a.id),a.label||a.auth_username]));
    return tasks.filter(t=>(t.type??t.task_type)==='sparring'&&t.status==='running'&&t.config?.mode==='friendship'&&t.config.role==='winner')
      .map(t=>({id:Number(t.credential_id),name:names.get(Number(t.credential_id))||String(t.credential_id)}));
  },
  async getFleet({ groupId = 'default' } = {}) {
    await groups.ready; return groups.instance(groupId).getPublicFleet();
  },

  async listKeepIds() {
    return keep.listKeepIds();
  },

  async setKeepIds({ credentialIds }) {
    await keep.setKeepIds(credentialIds);
    return { ok: true };
  },
};

/**
 * 长指令的 Service Worker 保活。
 *
 * 「The message port closed before a response was received」的根因：
 * MV3 的 SW 空闲 30 秒就被回收，而**网络请求不算"活动"**——只有调用
 * chrome.* 扩展 API 才会重置那个空闲计时器。
 *
 * startFleet 在回消息之前要做：listCredentials（2000 个号）+ 每个共生任务页
 * 一次 listConfigs + 全部校验，整条链路全是 fetch。共生页一多就超过 30 秒，
 * SW 被杀，端口一断 popup 只看到那句报错 ——
 * 但**后台其实很可能已经把轮换启动了**。
 *
 * 这里每 10 秒摸一次 storage（最便宜的扩展 API 调用），把计时器压回去。
 */
function keepAlive() {
  const timer = setInterval(() => {
    chrome.storage.local.get('__pokefleet_keepalive__').catch(() => {});
  }, 10_000);
  return () => clearInterval(timer);
}

/** 这些指令可能跑很久，需要保活。其余都是毫秒级，不必加这个开销。 */
const LONG_COMMANDS = new Set([
  'shopAccounts', 'shopPreview', 'shopStart', 'healthPreview','healthStart',
  'previewPagePresetReplacement','previewPresetDeletion','deletePresetGroups','undoPresetDeletion',
  'sparringPending','rosterAccountSelection','renameAccounts','renamePreview','renameStart','renameStop','renameResume','renameReconcile',
  'trainingReadAccounts', 'trainingAccounts', 'trainingQueue', 'trainingPreview','trainingRetryFailures','trainingInspectIssue','trainingReconcile','trainingRefreshMetadata','trainingCleanup',
  'dailyGiftStart', 'dailyGiftRecheck', 'dailyGiftPreview', 'adventureStop', 'dailyNameStart', 'dailyNameResume', 'dailyNameStatus', 'relaySave', 'relayControl', 'relayPause', 'dailyScan', 'dailyPreview', 'dailyStart', 'dailyStop', 'rosterAnalyze', 'rosterFollowupStart', 'startFleet', 'stopFleet', 'confirmFleetOffline', 'resumeFleet', 'controlRefill', 'controlRun', 'killAll',
  'refresh', 'getState', 'diagnose', 'batchActivate', 'batchDeactivate',
  'dispatchTask', 'stopTasks', 'importAccounts', 'retryFailed',
  'inventoryDriveAuthorize', 'inventoryDrivePreview', 'inventoryDriveStart', 'inventoryDriveResume',
  'inventoryCandyPrepare', 'inventoryCandyUse', 'inventoryCandyAcknowledge', 'inventoryCandyCapacityStart', 'inventoryCandyCapacityStop',
  'startInventoryOnly', 'stopInventoryCapture', 'captureOnlineInventory',
  'inventoryCleanupStart', 'inventoryCleanupStop',
]);

// Serialize preset storage commands so concurrent editors cannot overwrite a batch.
let presetCommandQueue = Promise.resolve();
function invokeCommand(cmd, msg) {
  if (!/Preset|^importBundle$|^listAssignments$/.test(cmd)) return handlers[cmd](msg);
  const next = presetCommandQueue.then(() => handlers[cmd](msg));
  presetCommandQueue = next.catch(() => {});
  return next;
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  // F18：只认自有 handler，杜绝 cmd:'toString' 之类取到原型方法。
  const cmd = msg?.cmd;
  if (!cmd || !Object.hasOwn(handlers, cmd)) return false;
  if(['startValueAction','valueActionStatus'].includes(cmd)){
    const page=valueActionPage(msg.kind);
    if(!page||_sender.url?.split(/[?#]/)[0]!==chrome.runtime.getURL(page)){
      sendResponse({ok:false,error:msg.kind==='valueLabel'?'请从账号管理修改 LPM 名称':'请从价值账号页面发送好友申请'});return false;
    }
  }
  if(cmd.startsWith('bannedCleanup') && _sender.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html')){sendResponse({ok:false,error:'请从账号管理或批量导入操作'});return false;}
  if(cmd==='rosterAccountSelection'&& !['popup/popup.html','inventory/dashboard.html'].some(path=>_sender.url?.split(/[?#]/)[0]===chrome.runtime.getURL(path))){sendResponse({ok:false,error:'请从属性战力页面读取账号'});return false;}
  if(!['renameStop','renameStatus'].includes(cmd)&&cmd.startsWith('rename') && _sender.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('rename/index.html')){sendResponse({ok:false,error:'请从批量改名页面操作'});return false;}
  if ((cmd.startsWith('inventoryCandy') || cmd.startsWith('inventoryCleanup') || cmd.startsWith('training')) && _sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('inventory/dashboard.html')) {
    sendResponse({ ok: false, error: '请从仓库中心执行容量整理' }); return false;
  }

  if (msg.groupId && msg.groupId !== 'default' && ['saveSchedule','toggleSchedule','scheduleImpact','applySchemeVersion'].includes(cmd)) { sendResponse({ ok: false, error: '预约属于默认组，请切换默认组管理；本组使用独立启动和停止' }); return false; }
  const stop = LONG_COMMANDS.has(cmd) ? keepAlive() : null;
  Promise.resolve().then(async()=>{if(await disconnectAll.isHeld() && /^(start|resume|batch|dispatch|restart|rename(Start|Resume)|training(Start|Queue|Resume)|inventoryCandy(Use|CapacityStart)|inventoryCleanupStart)/.test(cmd))throw Error('全部断开保护中，请先到账号页解除断开保护');return invokeCommand(cmd,msg);})
    .then((data) => { stop?.(); sendResponse({ ok: true, data }); })
    .catch((err) => { stop?.(); sendResponse({ ok: false, error: String(err?.message ?? err) }); });

  return true; // 异步响应
});

// ——— 生命周期：更新/重启后自恢复（F8） ———

async function bootstrap() {
  await disconnectAll.recover();
  await restoreToken().catch(() => {});
  if (await disconnectAll.isHeld()) await Promise.all([shopPurchase.stop(),healthRotation.stop()]);
  await healthRotation.recover().catch(e=>log('warn','轮换回血恢复：'+e.message));
  await shopPurchase.recover().catch(e => log('warn', '轮换购买恢复：' + e.message));
  await adventure.recover();
  await training.recover().catch(() => {});
  await trainerRename.recover().catch(() => {});
  await daily.recover().catch(() => {});
  await relay.recover().catch(() => {});
  await pruneJobs().catch(() => {});
  await reconcileOperationLock().catch((e) => appendLog('warn', `互斥锁复核失败：${e?.message ?? e}`).catch(() => {}));
  await rehydrate().catch((e) => appendLog('error', `rehydrate 失败：${e?.message ?? e}`).catch(() => {}));
  await inventoryCapture.restoreCaptureAlarm().catch(() => {});
  await inventoryDrive.restoreDriveAlarm().catch(() => {});
  // 扩展更新/浏览器重启会清掉 alarm，预约必须重排，否则悄无声息地失效
  await chrome.alarms.clear(schemes.SCHEDULE_ALARM);
  await reservations.initialize();
  await chrome.alarms.create(RESERVATION_ALARM,{delayInMinutes:0.1,periodInMinutes:0.1});
  await ensurePendingAlarm();   // 重启后把排队预约的兜底续上
  // 扩展更新期间若旧轮换刚好已经收干净，直接接上用户排队的“重新开始”，
  // 不必等 5 分钟兜底 alarm，更不必用户再点一次。
  await onFleetSettled('扩展更新/浏览器重启恢复').catch(() => {});
  // 插件更新/Chrome 重启同样会清掉认证 alarm。重新建立每分钟健康检查，
  // 并在启动后 1 秒主动验证一次；失败会进入持久退避，不依赖 popup 打开。
  if (await ensureAuthWatchdog().catch(() => false)) {
    setTimeout(() => { void authWatchdog(); }, 1_000);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  bootstrap().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap().catch(() => {});
});

// A normal MV3 worker revival does not fire onStartup/onInstalled. Repair only
// Fleet's local alarms here; do not rerun the import pipeline or any game API.
void groups.recover().catch(e => appendLog('error', `轮换唤醒检查失败：${e?.message ?? e}`).catch(() => {}));

chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===DISCONNECT_ALARM)void disconnectAll.tick();});

void relay.recover().catch(()=>{});
