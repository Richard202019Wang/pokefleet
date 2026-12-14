import {highlightJsonError, reviewBundle} from '../ui/preset_import.js';
import {renderAssignmentResult} from './assignment_results.js';
import {createPagination} from '../ui/pagination.js';
import {cidListsButton} from '../ui/cid-lists.js';
import {installWaypointImport} from './waypoints.js';
import { restoreStampPin, updateStampOptions } from './stamp_options.js';
import { installCoordinateRoutes, parseCoordPoints, coordinateInputError } from './coordinate_routes.js';
import {committedSearchValue} from '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {installAccountLabels} from '../ui/account-labels.js';
import {parallelCount} from '../lib/account_parallel.js';
import {installAdventureConfig,adventureForm} from '../ui/adventure_config.js';
import { installPresetBulkDeletion, installPagePresetReplacement } from './preset_bulk.js';
import { installPresetReplacement } from './preset_replace.js';
import {smartCandyControls} from '../inventory/smart-candy-controls.js';
import {inventoryStatusText} from '../ui/inventory-status.js';
import {installPlanDiagnostics} from './plan_diagnostics_ui.js';
import {installBulkTimes} from './bulk_times.js';
import {reviewSchemeSave,openSchemeVersions,reviewSchemeRemoval} from './scheme_versions_ui.js';
import {installReservationsUI} from './reservations_ui.js';
import {openRosterDialog} from '../ui/roster_center.js';
import {installAccountListUI} from './account_lists.js';
import {resolveAccountSelection,matchAccountNames,sortAccountCredentials} from '../lib/account_selection.js';
import { refillRuleText } from '../lib/run_insights.js';
import {validateRefill} from '../lib/fleet_refill.js';
import { installRolePresetControls } from './role_presets.js';
import { installConfigAssistant } from './config_assistant.js';
import { askName, withButtons, reviewStart } from './dialogs.js';
'use strict';

/* ========================================================================
 * PokeFleet 控制台 — popup UI
 * 纯 UI 层：状态来自 background（getState / refresh），变更走 cmd 消息，
 * 进度与日志靠 evt 推送增量更新。popup 关闭即销毁，无本地持久化。
 * ====================================================================== */

/* ---------------- 常量 ---------------- */

// 任务类型只有 lib/api.js 一份权威清单。这里曾经自己抄了一份，结果加 stamp_rally 时
// 只改了 api.js，界面上就是没有「集章」——两份平行数据迟早不同步，直接 import。
import {
  NURSERY_DEFAULT_CONFIG,
  TASK_TYPES as TASK_TYPE_IDS,
  TASK_LABELS as TASK_LABEL_MAP,
  ONLINE_STATUSES,
  canonicalTaskType,
} from '../lib/api.js';
import { readAccountFile, tableToAccounts } from '../lib/xlsx.js';
import { parseBundleEntries } from '../lib/presets.js';
import { CANDY_RULES, normalizeCandyConfig, validateCandyConfig } from '../lib/fleet_candy.js';

const TASK_TYPES = TASK_TYPE_IDS.map((id) => [id, TASK_LABEL_MAP[id] ?? id]);
for (const [type,label] of TASK_TYPES) {
  if (['raider','max_battler','researcher','item_cleanup','box_cleanup','friend_manager','buddy_manager','adventure_effect','incubator','nursery','mega_rotator'].includes(type))
    document.getElementById('fleet-refill-primary').add(new Option(label,type));
}
const TASK_LABELS = new Map(TASK_TYPES);

/** 递归迁移旧方案/共生页/Bundle 中的 autoclaim_quests 键和值。 */
function migrateLegacyTaskIds(value) {
  if (Array.isArray(value)) return value.map(migrateLegacyTaskIds);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [rawKey, item] of Object.entries(value)) {
      const key = rawKey === 'autoclaim_quests'
        ? 'researcher'
        : rawKey.replace(/=autoclaim_quests$/, '=researcher');
      const migrated = migrateLegacyTaskIds(item);
      if (!(key in out) || rawKey === key) out[key] = migrated;
    }
    return out;
  }
  return typeof value === 'string' ? canonicalTaskType(value) : value;
}

// 与 background 实际写入的 job.kind 一一对应，无死键
const KIND_LABELS = {
  import: '批量导入',
  activate: '批量上号',
  deactivate: '批量下号',
  dispatch: '派发任务',
  stopTasks: '停止任务',
  kill: '踢号下线',
};

const JOB_STATES = {
  running: '运行中',
  waiting: '等待限速',
  done: '已完成',
  stopped: '已停止',
  error: '出错',
};

// 轮换（fleet）契约：phase / state 的中文展示映射
const FLEET_PHASES = { refill:'独立补位',
  connect: '上号',
  await_window: '已预登录 · 等待开工',
  onboard: '账号初始化',
  candy: '自动 Candy',
  tether: '编队',
  dispatch: '派发任务',
  soak: '挂机',
  teardown: '收队',
  gap: '批间等待',
};

const FLEET_STATES = {
  running: '运行中',
  waiting: '等待中',
  done: '已完成',
  stopped: '已停止',
  error: '出错',
};

const FLEET_ACTIVE_STATES = new Set(['running', 'waiting']);

// running 与 waiting 都算"进行中"——导入作业绝大部分时间停在 waiting
const ACTIVE_STATES = new Set(['running', 'waiting']);
const TERMINAL_STATES = new Set(['done', 'stopped', 'error']);

// 在线判定用锚定白名单，绝不能子串匹配（'inactive' 含 'active'、'token_expired' 含 'ok'）

const POOL_SIZE = globalThis.pfDesktop ? 60 : 30;          // 600px 视口 20 行 + overscan
const LOG_MAX = 500;
const IMPORT_PAGE_SIZE = 50;
let importPage = 1, importPager, importSubmitting = false;


let ROW_H = 30;                // init() 时从 CSS --row-h 读取，单一来源

/* ---------------- 状态 ---------------- */

const S = {
  user: null,
  credentials: [],           // 排序后的账号数组
  credById: new Map(),       // id -> credential
  sessions: new Map(),       // credential_id -> session
  onlineCount: 0,            // 统一口径：后端 onlineCount，缺失时按 isOnline 计算
  focusedId: null,
  stateAt: 0,                // sessions 快照时间，用于 cooldown 倒计时
  selected: new Set(),       // 选中的 credential id
  filtered: [],              // 搜索过滤后的 credential 数组
  lastClickId: null,         // shift 多选锚点（credential id，过滤变化后依然有效）
  jobs: new Map(),           // jobId -> job
  logs: [],
  importRows: [],            // 解析出的有效导入行（含 warn 标记）
  importInvalid: [],         // 无效行号
  presets: [],               // 本地预设（listPresets）
  presetPages: [],           // 整个预设配置页的命名快照
  assignments: {},           // credentialId -> { taskType: presetId }
  presetsLoaded: false,
  presetsError: null,
  anchorBundleConfigs: { primary: {}, secondary: {} }, // 主/副大号各自 taskType -> config
  anchorBundleMeta: { primary: null, secondary: null }, // 两套均随方案/共生页保存
  soloBundleConfigs: {},        // 独立小号的独立 Bundle；不进公共预设库
  soloBundleMeta: null,
  leaderBundleConfigs: {},      // 当前 Tether 车头独立配置；不改变通用任务与顺序
  leaderBundleMeta: null,       // 随方案/共生页保存，原始输入框不保存
  keepIds: new Set(),        // 显式钉选的保留账号（图钉点亮的那些）
  keepNames: [],             // 按名字保留（归一化小写），凭据重建后依然有效
  keepAutoOnline: true,      // 掉线自动补上线
  keepProtected: new Set(),  // 实际受保护集合 = keepIds ∪ 名字命中；行高亮与排除都看它
  notify: null,              // Discord / PushPlus 本机通知配置
  auth: null,                // 无人值守登录公开状态（绝不包含密码/密文）
  schemes: [],               // 方案库元信息
  lastDiag: null,            // 最近一次诊断报告
  fleet: null,               // 轮换 publicFleet 投影（getFleet / evt:'fleet'）
};

const $ = (id) => document.getElementById(id);
/**
 * 与站点 Game Accounts 列表一致，按 label 做纯文本字典序排序。
 *
 * 站点顺序是 1、10、11 … 18、2、3 … 9，而不是数字自然顺序。
 * 这里如果使用 numeric:true，账号列表、范围的第 N 个和查账号返回的第 N 个
 * 都会与站点错位。例如参照版实测的 ZT18 必须排在 ZT9 前面。
 */

/* ---------------- 消息通道 ---------------- */

function isPortClosed(err) {
  return /message port closed|Receiving end does not exist|Extension context invalidated/i
    .test(String(err ?? ''));
}

function sendOnce(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          const e = chrome.runtime.lastError.message;
          resolve({ ok: false, error: e, portClosed: isPortClosed(e) });
        } else {
          resolve(resp && typeof resp === 'object' ? resp : { ok: false, error: '后台无响应' });
        }
      });
    } catch (e) {
      const msgText = String(e && e.message || e);
      resolve({ ok: false, error: msgText, portClosed: isPortClosed(msgText) });
    }
  });
}

/**
 * 这些指令**改变状态**，端口断了之后不能盲目重发 ——
 * 万一后台已经做完了，重发就变成做两次（两个轮换、两批号被下线）。
 * 对它们只做"核实"，不做"重试"。
 */
const STATEFUL_COMMANDS = new Set([
  'startFleet', 'stopFleet', 'resumeFleet', 'controlRefill', 'controlRun', 'killAll',
  'batchActivate', 'batchDeactivate', 'dispatchTask', 'stopTasks',
  'importAccounts', 'retryFailed', 'setMain', 'assignPresetBatch', 'importBundle',
]);

/**
 * MV3 的 Service Worker 空闲 30 秒会被回收，而网络请求不算"活动"。
 * 长指令跑到一半 SW 被杀，端口就断，Chrome 回一句
 * 「The message port closed before a response was received」。
 *
 * 关键：**这不代表操作失败。**后台很可能已经做完了，只是回信没送到。
 * 直接当失败报给用户，最糟的后果是你以为没启动、又点一次。
 */
async function send(msg) {
  if(['batchActivate','batchDeactivate','killSessions','stopTasks','dispatchTask','startProfileScan'].includes(msg.cmd))msg={...msg,concurrency:Number($('concurrency')?.value||1),...('concurrency' in msg?{concurrency:msg.concurrency}:{})};
  const first = await sendOnce(msg);
  if (first.ok || !first.portClosed) return first;

  await new Promise((r) => setTimeout(r, 1200));   // 等 SW 重新起来

  if (!STATEFUL_COMMANDS.has(msg?.cmd)) {
    const retry = await sendOnce(msg);             // 只读指令：重发无副作用
    if (retry.ok) return retry;
    return { ...retry, error: `${retry.error}（后台可能正忙，稍后再试）` };
  }

  const verified = await verifyAfterPortClose(msg);
  if (verified) return verified;
  return {
    ok: false,
    error: '后台响应超时，但操作可能已经生效。请看下方日志确认，不要重复点击。',
    portClosed: true,
  };
}

/** 端口断开后用状态查询判断那条指令到底成没成；判不了就如实说，不瞎猜。 */
async function verifyAfterPortClose(msg) {
  const cmd = msg?.cmd;
  if (cmd === 'startFleet') {
    const r = await sendOnce({ cmd: 'getFleet' });
    if (!r.ok) return null;
    const st = r.data?.state;
    if (st === 'running' || st === 'waiting') return { ok: true, data: { fleetId: r.data?.id }, recovered: true };
    if (st === 'error') return { ok: false, error: r.data?.message || '轮换启动后出错' };
    return null;
  }
  if (cmd === 'stopFleet') {
    const r = await sendOnce({ cmd: 'getFleet' });
    if (!r.ok) return null;
    const st = r.data?.state;
    if (st === 'stopped' || st === 'done' || !st) return { ok: true, data: {accepted:true,pending:st==='stopped'&&!r.data?.stopCleanup?.done}, recovered: true };
    return null;
  }
  if (['killAll', 'batchActivate', 'batchDeactivate', 'dispatchTask',
       'stopTasks', 'importAccounts', 'retryFailed'].includes(cmd)) {
    // 这几条都会建作业。用最近日志判断有没有真的建起来（getLog 比 getState 轻得多）。
    const r = await sendOnce({ cmd: 'getLog' });
    if (!r.ok) return null;
    const lines = Array.isArray(r.data) ? r.data : (r.data?.lines ?? []);
    const recent = lines.filter((l) => Date.now() - (l?.at ?? 0) < 45_000);
    if (recent.some((l) => /已创建|开始|共 \d+ 个|全部下线/.test(String(l?.text ?? '')))) {
      return { ok: true, data: {}, recovered: true };
    }
    return null;
  }
  return null;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.evt === 'job' && msg.job) onJobEvent(msg.job);
  else if (msg.evt === 'log' && msg.line) onLogEvent(msg.line);
  else if (msg.evt === 'fleet' && msg.fleet) onFleetEvent(msg.fleet);
  else if (msg.evt === 'auth' && msg.auth) {
    S.auth = msg.auth;
    renderLoginAuthStatus();
    if (!$('notify-panel').hidden) fillAuthPanel();
    // 后台无人值守登录成功后，登录页自己回到主界面；用户无需再点刷新。
    if (msg.auth.status === 'healthy' && !$('view-login').hidden) {
      setTimeout(() => { void loadState({ viaRefresh: true }); }, 250);
    }
  }
});

/* ---------------- Toast ---------------- */

function toast(text, level = 'error') {
  const el = document.createElement('div');
  el.className = `toast tv-${level}`;
  el.textContent = text;
  el.addEventListener('click', () => el.remove());
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), level === 'error' ? 6000 : 3500);
}

/* ---------------- 工具 ---------------- */

function fmtCountdown(ms) {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function fmtDuration(totalSec) {
  if (totalSec < 60) return `约 ${Math.round(totalSec)} 秒`;
  if (totalSec < 3600) return `约 ${Math.round(totalSec / 60)} 分钟`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.round((totalSec % 3600) / 60);
  return m > 0 ? `约 ${h} 小时 ${m} 分` : `约 ${h} 小时`;
}

function fmtClock(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtDate(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function taskLabel(taskType) {
  return TASK_LABELS.get(taskType) || taskType;
}

function isOnline(session) {
  return !!session && ONLINE_STATUSES.has(String(session.status || '').toLowerCase());
}

function cooldownRemaining(session) {
  const cd = session && session.cooldown;
  if (!cd || !cd.active) return 0;
  return Math.max(0, (cd.remaining_ms | 0) - (Date.now() - S.stateAt));
}

/** 两连击确认：第一次点击进入待确认态，3 秒内再点才执行。用于删除类小操作。 */
function bindTwoClick(btn, armedText, fn) {
  btn.addEventListener('click', () => {
    if (btn.dataset.armed) {
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.idle;
      fn();
    } else {
      btn.dataset.idle = btn.textContent;
      btn.dataset.armed = '1';
      btn.textContent = armedText;
      setTimeout(() => {
        if (btn.dataset.armed) {
          delete btn.dataset.armed;
          btn.textContent = btn.dataset.idle;
        }
      }, 3000);
    }
  });
}

/* ---------------- 状态载入 ---------------- */

function renderDisconnectAll(data){
 const status=$('disconnect-all-status'),release=$('btn-release-disconnect'),button=$('btn-disconnect-all');
 status.hidden=!data;const failures=(data?.rows??[]).filter(r=>r.state==='unconfirmed'&&r.error);status.textContent=(data?.message??'')+(failures.length?' '+failures.slice(0,5).map(r=>'CID '+r.id+'：'+r.error).join('；'):'');
 release.hidden=!data?.held;release.disabled=data?.state!=='done';
 button.disabled=data?.state==='running';
}
let disconnectPoll;
async function pollDisconnectAll(){
 clearTimeout(disconnectPoll);
 try{const r=await chrome.runtime.sendMessage({cmd:'disconnectAllStatus'});if(r.ok){renderDisconnectAll(r.data);if(r.data?.state==='running')disconnectPoll=setTimeout(pollDisconnectAll,1500);}}catch{}
}
function applyState(data) {
  S.user = data.user || null;
  renderDisconnectAll(data.disconnectAll);
  S.auth = data.auth ?? S.auth;
  S.focusedId = data.focusedCredentialId ?? null;
  S.stateAt = Date.now();

  S.credentials = sortAccountCredentials(data.credentials || []);
  S.credentials.forEach((c,i)=>c._displayIndex=i+1);
  S.credById = new Map(S.credentials.map((c) => [c.id, c]));

  S.sessions = new Map((data.sessions || []).map((s) => [s.credential_id, s]));
  S.onlineCount = data.onlineCount
    ?? [...S.sessions.values()].filter(isOnline).length;

  // 剔除已不存在账号的选中项；选中集变化必须撤下待确认操作
  let pruned = false;
  for (const id of S.selected) {
    if (!S.credById.has(id)) { S.selected.delete(id); pruned = true; }
  }
  if (pruned) hideConfirm();

  S.jobs = new Map((data.jobs || []).map((j) => [j.id, j]));

  renderTopbar();
  applyFilter();
  renderFocusSelect();
  renderQuota();
  renderJobs();
  renderStatusbar();
  syncTicker();
  recomputeKeepProtected(); // credentials 变了，名字匹配的结果要重算
  renderKeepChip();
  renderFleetForm();  // 智能批量实时值 / 保留账号标签依赖 sessions 与 credentials
  renderFleet();      // 车头 label 等到 credentials 加载后才解析得出
  renderFleetRange(); // 范围预览的 label 取自 credentials，列表变了要重算
  renderFleetAnchors();
  renderFleetStamp();

  // 大号下拉的 option 要等 credentials 到位才建得出来，这时候才能把上次选的号补回去。
  // 只补一次：之后再补会覆盖掉用户当前正在改的选择。
  if (!fleetFormRestored && S.credentials.length) {
    fleetFormRestored = true;
    applyFleetForm();
    renderFleetAnchors();
    renderFleetRange();
    renderFleetOnboard();
  }
}

let hydrated = false;

async function loadState({ viaRefresh = false, strict = false } = {}) {
  const btn = $('btn-refresh');
  btn.disabled = true;
  if(viaRefresh)document.dispatchEvent(new CustomEvent('pokefleet:refresh',{detail:{state:'loading'}}));
  const resp = await send({ cmd: viaRefresh ? 'refresh' : 'getState' });
  btn.disabled = false;
  if(viaRefresh)document.dispatchEvent(new CustomEvent('pokefleet:refresh',{detail:{state:resp.ok?'success':'error',at:Date.now(),error:resp.error}}));

  if (!resp.ok) {
    if(strict)throw Error('账号读取失败：'+resp.error);
    toast(`获取状态失败：${resp.error}`);
    if (!S.user) showView('login');
    return;
  }
  if (!resp.data || !resp.data.loggedIn) {
    if(strict)throw Error('账号读取失败：请先重新登录当前 LPM 空间');
    S.auth = resp.data?.auth ?? S.auth;
    renderLoginAuthStatus();
    showView('login');
    return;
  }
  applyState(resp.data);
  showView('main');
  if (!hydrated) {
    hydrated = true;
    hydrateLogs();
    // **顺序不能反、也不能并发。**
    //
    // hydrateFleet 会载入轮换配置（含共生各页），里面要把
    // 「预设配置页」下拉的 value 设成你选的那个。但那个下拉的 <option>
    // 是用 S.presetPages 填出来的，而 S.presetPages 由 hydratePresets 拉取。
    //
    // 两个并发跑的话，列表还没回来时下拉里只有"— 用当前生效的那套 —"，
    // 赋值被浏览器打回空串 —— 表现就是"选了配置页却没生效、共生每页都用默认的"。
    // 而且这个 bug 只在特定时序下出现（网络慢/刚导入完预设），
    // 所以你会觉得"有时候好使有时候不好使"。
    hydratePresets()
      .catch(() => {})
      .finally(() => { hydrateFleet(); });
  }
}

/** popup 打开时回填后台持久化的历史日志（后台先落盘再 emit，全量替换是安全的）。 */
async function hydrateLogs() {
  const resp = await send({ cmd: 'getLog' });
  if (!resp.ok || !Array.isArray(resp.data)) return;
  S.logs = resp.data.slice(-LOG_MAX);
  const view = $('log-view');
  document.dispatchEvent(new CustomEvent('pokefleet:logs',{detail:S.logs}));
  view.textContent = '';
  const frag = document.createDocumentFragment();
  for (const line of S.logs) frag.appendChild(buildLogLine(line));
  view.appendChild(frag);
  updateLogFilter();
  scrollLogToBottom(true);
  renderStatusbar();
}

/* ---------------- 视图切换 ---------------- */

function showView(name) {
  $('view-loading').hidden = name !== 'loading';
  $('view-login').hidden = name !== 'login';
  $('view-main').hidden = name !== 'main';
  $('statusbar').hidden = name !== 'main';
  $('btn-refresh').hidden = name !== 'main';
}

function switchTab(name) {
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.classList.toggle('active', btn.dataset.tab === name);
  }
  if ($('tab-run')) $('tab-run').hidden = name !== 'run';
  $('tab-accounts').hidden = name !== 'accounts';
  $('tab-inventory').hidden = name !== 'inventory';
  $('tab-import').hidden = name !== 'import';
  $('tab-presets').hidden = name !== 'presets';
  $('tab-jobs').hidden = name !== 'jobs';
  $('tab-fleet').hidden = name !== 'fleet';
  hideConfirm(); // 确认条是跨 tab 的全局元素，切走必须撤下待确认操作
  if (name === 'accounts') updatePool();
  if (name === 'inventory') refreshInventorySummary();
  if (name === 'presets' && !S.presetsLoaded) hydratePresets();
  if (name === 'jobs') scrollLogToBottom(true);
  if (name === 'run') renderFleet();
  if (name === 'fleet') {
    // 预设列表还没加载完就切过来的话，「预设配置页」下拉是空的，
    // 你选过的那个会显示成"— 用当前生效的那套 —"。补一次。
    if (!S.presetsLoaded) {
      hydratePresets().catch(() => {}).finally(() => renderFleetPresetPageSelect());
    } else {
      renderFleetPresetPageSelect();
    }
    renderFleetForm();
    renderFleet();
  }
  syncTicker();
  syncFleetTicker();
  document.dispatchEvent(new CustomEvent('pokefleet:tab', { detail: name }));
}

function renderTopbar() {
  $('btn-notify').hidden = false;
  $('btn-diag').hidden = false;
  const u = S.user;
  $('user-info').textContent = u
    ? `${u.username} · ${u.tier || '-'} · 会话上限 ${u.max_sessions ?? '-'}`
    : '';
}

/* ---------------- 登录 ---------------- */

async function handleLogin(e) {
  e.preventDefault();
  const btn = $('btn-login');
  const errEl = $('login-error');
  errEl.hidden = true;
  btn.disabled = true;
  btn.textContent = '登录中…';

  const resp = await send({
    cmd: 'login',
    username: $('login-username').value.trim(),
    password: $('login-password').value,
    remember: $('login-remember').checked,
  });

  btn.disabled = false;
  btn.textContent = '登录';

  if (!resp.ok) {
    errEl.textContent = resp.error || '登录失败';
    errEl.hidden = false;
    return;
  }
  // 登录成功后拉全量（refresh 会重新抓 credentials + sessions）
  await loadState({ viaRefresh: true });
}

function authStatusText(auth) {
  if (!auth?.hasCredentials) return '尚未保存无人值守登录账号';
  if (auth.status === 'recovering') {
    const retry = auth.nextAt ? `，下次重试 ${new Date(auth.nextAt).toLocaleTimeString()}` : '';
    return `正在后台自动恢复（已尝试 ${auth.attempts || 0} 次${retry}）`;
  }
  if (auth.status === 'failed') return `自动登录需要更新账号或密码：${auth.lastError || '验证失败'}`;
  if (auth.status === 'disabled') return '无人值守自动登录已关闭';
  return `已启用：${auth.username || '已保存账号'}；异常时自动登录并续跑`;
}

function renderLoginAuthStatus() {
  const el = $('login-auth-status');
  if (!el) return;
  el.textContent = authStatusText(S.auth);
  el.className = `status ${S.auth?.status === 'failed' ? 'err' : S.auth?.hasCredentials ? 'ok' : ''}`;
  if (S.auth?.username && !$('login-username').value) $('login-username').value = S.auth.username;
}

/* ---------------- 搜索 / 过滤 ---------------- */

let desktopAccountFilter='all',desktopInspectedId=null;
function desktopAccountView(c) {
  if(!c)return null;const session=S.sessions.get(c.id);
  return {id:c.id,index:c._displayIndex,label:String(c.label??c.id),username:c.auth_username||'',online:isOnline(session),session:session?.status||'',status:c.account_status||'',cooldown:cooldownRemaining(session)>0?fmtCountdown(cooldownRemaining(session)):'',kept:S.keepProtected.has(c.id),focused:S.focusedId===c.id};
}
function emitDesktopAccounts(){
  if(!globalThis.pfDesktop)return;
  const abnormal=c=>c.account_status&&!/^(active|ok|normal|good)$/i.test(c.account_status);
  document.dispatchEvent(new CustomEvent('pokefleet:accounts',{detail:{total:S.credentials.length,online:S.credentials.filter(c=>isOnline(S.sessions.get(c.id))).length,kept:S.keepProtected.size,abnormal:S.credentials.filter(abnormal).length,inspected:desktopAccountView(S.credById.get(desktopInspectedId))}}));
}
document.addEventListener('pokefleet:interface',()=>{if(!globalThis.pfDesktop||!pool.length)return;const prior=ROW_H;ROW_H=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h'))||64;$('vlist').scrollTop=$('vlist').scrollTop/prior*ROW_H;renderList();});
document.addEventListener('pokefleet:account-filter',e=>{if(!globalThis.pfDesktop)return;desktopAccountFilter=e.detail;$('vlist').scrollTop=0;applyFilter();});
document.addEventListener('pokefleet:account-action',e=>{
  if(!globalThis.pfDesktop)return;const c=S.credById.get(e.detail.id);if(!c)return;
  if(e.detail.action==='focus'){$('focus-select').value=String(c.id);$('btn-set-focus').click();}
  if(e.detail.action==='keep')toggleKeep(c.id);
});
function applyFilter() {
  // # 序号使用未过滤目录；纯数字仍然匹配保存名称或登录账号。
  const q = accountSearchKey(committedSearchValue($('search')));
  if(S.filterQuery!==q){S.filterQuery=q;$('vlist').scrollTop=0;}
  const ordinal = /^#\d+$/.test(q) ? Number(q.slice(1)) : null;
  S.filtered = !q ? S.credentials
    : ordinal !== null ? S.credentials.slice(Math.max(0, ordinal - 1), ordinal)
    : S.credentials.filter((c) =>
        accountSearchKey(c.label).includes(q)
        || accountSearchKey(c.auth_username).includes(q));
  if(globalThis.pfDesktop&&desktopAccountFilter!=='all')S.filtered=S.filtered.filter(c=>{
    const online=isOnline(S.sessions.get(c.id));
    return desktopAccountFilter==='online'?online:desktopAccountFilter==='offline'?!online:desktopAccountFilter==='kept'?S.keepProtected.has(c.id):!!c.account_status&&!/^(active|ok|normal|good)$/i.test(c.account_status);
  });
  renderList();
  updateSelUI();
}

/** ids 中有多少个不在当前过滤结果里（确认文案用，防"看见1行却操作1327个"）。 */
function countOutsideFilter(ids) {
  if (S.filtered === S.credentials) return 0;
  const inFilter = new Set(S.filtered.map((c) => c.id));
  let n = 0;
  for (const id of ids) if (!inFilter.has(id)) n++;
  return n;
}

/* ---------------- 虚拟列表 ---------------- */

const pool = [];  // {root, cb, dot, star, label, user, badge, cd, pin}

function buildPool() {
  const poolEl = $('vlist-pool');
  for (let i = 0; i < POOL_SIZE; i++) {
    const root = document.createElement('div');
    root.className = 'acc-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.tabIndex = -1;

    const dot = document.createElement('span');
    dot.className = 'acc-dot';

    const label = document.createElement('span');
    label.className = 'acc-label';
    const star = document.createElement('span');
    star.className = 'acc-star';
    star.textContent = '★';
    const labelText = document.createElement('span');
    label.append(star, labelText);

    const user = document.createElement('span');
    user.className = 'acc-user';

    const badge = document.createElement('span');
    badge.className = 'acc-badge';

    const cd = document.createElement('span');
    cd.className = 'acc-cd';

    // 保留标记（多大号）：与 focus 星标独立，点击切换，见 toggleKeep
    const pin = document.createElement('span');
    pin.className = 'acc-pin';
    pin.textContent = '📌';
    pin.title = '保留账号：全程在线、不参与任何批量操作与轮换';

    const number = document.createElement('span');number.className='acc-number';
    if(globalThis.pfDesktop)root.append(number);
    const art=globalThis.pfDesktopArtwork?.avatar('', 'acc-art');
    const inspect=document.createElement('button');inspect.type='button';inspect.className='acc-inspect';inspect.textContent='›';inspect.title='查看账号详情';inspect.setAttribute('aria-label','查看账号详情');
    if(art)root.append(art);
    root.append(cb, dot, label, user, badge, cd, pin);
    if(globalThis.pfDesktop)root.append(inspect);
    root.style.display = 'none';
    poolEl.appendChild(root);
    pool.push({ root, cb, dot, star, label: labelText, user, badge, cd, pin, number, art, inspect });
  }

  poolEl.addEventListener('click', onRowClick);
}

let poolStart = 0;

function renderList() {
  const n = S.filtered.length;
  $('vlist-spacer').style.height = `${n * ROW_H}px`;
  $('list-empty').hidden = n > 0;
  updatePool();
}

function updatePool() {
  const vlist = $('vlist');
  const n = S.filtered.length;
  const start = Math.max(0, Math.min(
    Math.floor(vlist.scrollTop / ROW_H) - 4,
    Math.max(0, n - POOL_SIZE),
  ));
  poolStart = start;
  $('vlist-pool').style.transform = `translateY(${start * ROW_H}px)`;

  for (let i = 0; i < POOL_SIZE; i++) {
    const idx = start + i;
    const r = pool[i];
    if (idx >= n) {
      r.root.style.display = 'none';
      continue;
    }
    bindRow(r, S.filtered[idx], idx);
  }
}

function bindRow(r, cred, idx) {
  const session = S.sessions.get(cred.id);
  const online = isOnline(session);
  const remaining = cooldownRemaining(session);

  r.root.style.display = '';
  r.root.dataset.idx = idx;
  r.root.classList.toggle('selected', S.selected.has(cred.id));
  r.root.title = [
    `${cred.auth_username}`,
    globalThis.pfDesktop ? '右键打开账号操作' : '',
    session ? `会话状态: ${session.status}` : '离线',
    cred.account_status ? `账号状态: ${cred.account_status}` : '',
    (cred.last_lat != null && cred.last_lon != null) ? `位置: ${cred.last_lat}, ${cred.last_lon}` : '',
  ].filter(Boolean).join('\n');

  r.cb.checked = S.selected.has(cred.id);
  if(r.art){const src=globalThis.pfDesktopArtwork.src(cred.id);if(r.art.getAttribute('src')!==src)r.art.src=src;}
  r.root.dataset.credentialId=cred.id;
  r.inspect.onclick=e=>{e.stopPropagation();desktopInspectedId=cred.id;emitDesktopAccounts();document.dispatchEvent(new Event('pokefleet:inspect-open'));};
  if(globalThis.pfDesktop){r.number.textContent=String(cred._displayIndex??idx+1);r.number.title='列表序号';}
  r.label.parentElement.title=String(cred.label??cred.id);r.user.title=cred.auth_username||'';

  r.dot.className = 'acc-dot' + (online ? ' online' : (session ? ' pending' : ''));

  r.star.style.display = cred.id === S.focusedId ? '' : 'none';
  r.label.textContent = String(cred.label ?? cred.id);
  r.user.textContent = cred.auth_username || '';
  const kept = S.keepProtected.has(cred.id);
  const byName = kept && !S.keepIds.has(cred.id);
  r.root.classList.toggle('kept', kept);
  r.pin.classList.toggle('on', kept);
  r.pin.classList.toggle('by-name', byName);
  r.pin.textContent = byName ? '🔒' : '📌';
  r.pin.title = byName
    ? '按账号名保留：改名单请到顶栏 🔒 面板'
    : '保留账号：全程在线、不参与任何批量操作与轮换';

  const abnormal = cred.account_status && !/^(active|ok|normal|good)$/i.test(cred.account_status);
  r.badge.style.display = abnormal || globalThis.pfDesktop ? '' : 'none';
  if(globalThis.pfDesktop&&!abnormal)r.badge.textContent=online?'在线':session?'连接中':'离线';
  r.badge.classList.toggle('session-state',!abnormal);
  if (abnormal) r.badge.textContent = cred.account_status;

  r.cd.textContent = remaining > 0 ? `CD ${fmtCountdown(remaining)}` : '';
}

function onRowClick(e) {
  const rowEl = e.target.closest('.acc-row');
  if (!rowEl || rowEl.dataset.idx === undefined) return;
  const idx = +rowEl.dataset.idx;
  const cred = S.filtered[idx];
  if (!cred) return;

  // 图钉点击只切换保留状态，不影响选中
  if (e.target.classList.contains('acc-pin')) {
    toggleKeep(cred.id);
    return;
  }

  // 锚点按 credential id 存，过滤/刷新后重定位；不在当前结果里则退化为单选
  const anchorIdx = S.lastClickId != null
    ? S.filtered.findIndex((c) => c.id === S.lastClickId)
    : -1;

  if (e.shiftKey && anchorIdx !== -1) {
    const [a, b] = [Math.min(anchorIdx, idx), Math.max(anchorIdx, idx)];
    for (let i = a; i <= b; i++) S.selected.add(S.filtered[i].id);
  } else if (e.target instanceof HTMLInputElement && e.target.type === 'checkbox') {
    // checkbox 自身点击：click 触发时 checked 已翻转，按其状态同步
    e.target.checked ? S.selected.add(cred.id) : S.selected.delete(cred.id);
    S.lastClickId = cred.id;
  } else {
    S.selected.has(cred.id) ? S.selected.delete(cred.id) : S.selected.add(cred.id);
    S.lastClickId = cred.id;
  }
  hideConfirm();
  updatePool();
  updateSelUI();
}

/* ---------------- cooldown 倒计时（有 CD 且列表可见时才运行） ---------------- */

let tickerId = null;

function anyCooldown() {
  for (const s of S.sessions.values()) if (cooldownRemaining(s) > 0) return true;
  return false;
}

function tickCooldowns() {
  if ($('view-main').hidden || $('tab-accounts').hidden || !anyCooldown()) {
    syncTicker();
    return;
  }
  for (let i = 0; i < POOL_SIZE; i++) {
    const r = pool[i];
    if (r.root.style.display === 'none') continue;
    const cred = S.filtered[poolStart + i];
    if (!cred) continue;
    const remaining = cooldownRemaining(S.sessions.get(cred.id));
    r.cd.textContent = remaining > 0 ? `CD ${fmtCountdown(remaining)}` : '';
  }
}

function syncTicker() {
  const need = !$('view-main').hidden && !$('tab-accounts').hidden && anyCooldown();
  if (need && tickerId === null) {
    tickerId = setInterval(tickCooldowns, 1000);
  } else if (!need && tickerId !== null) {
    clearInterval(tickerId);
    tickerId = null;
  }
}

/* ---------------- 选择 ---------------- */

function updateSelUI() {
  const n = S.selected.size;
  const outside = countOutsideFilter(S.selected);
  $('sel-count').textContent =
    `已选 ${n} / ${S.credentials.length}` + (outside ? `（${outside} 个在过滤外）` : '');
  for (const id of ['btn-activate', 'btn-deactivate', 'btn-dispatch', 'btn-stoptasks']) {
    $(id).disabled = n === 0;
  }
  updateDispatchInfo();
  if (n === 0) $('dispatch-panel').hidden = true;
  $('fleet-pool-selected-n').textContent = String(n);
  emitDesktopAccounts();
}

function bindSelectionButtons() {
  $('search').placeholder = '搜索 LPM 名称、登录账号或 #序号';
  const mutate = (fn) => () => {
    fn();
    hideConfirm();
    updatePool();
    updateSelUI();
  };
  $('sel-count').after(cidListsButton({label:'账号名单',getIds:()=>S.selected,apply:ids=>{
    if(!S.credentials.length)throw Error('请先刷新账号目录');
    const known=ids.filter(id=>S.credById.has(id));if(!known.length)throw Error('名单中的账号不在当前目录');
    mutate(()=>{S.selected.clear();for(const id of known)S.selected.add(id);})();
    toast('已选 '+known.length+' 个账号 · 目录缺失 '+(ids.length-known.length)+' 个','ok');
  }}));
  $('btn-select-all').addEventListener('click', mutate(() => {
    for (const c of S.credentials) S.selected.add(c.id);
  }));
  $('btn-select-filtered').addEventListener('click', mutate(() => {
    applyFilter();
    for (const c of S.filtered) S.selected.add(c.id);
  }));
  $('btn-select-invert').addEventListener('click', mutate(() => {
    applyFilter();
    for (const c of S.filtered) {
      S.selected.has(c.id) ? S.selected.delete(c.id) : S.selected.add(c.id);
    }
  }));
  $('btn-select-none').addEventListener('click', mutate(() => {
    S.selected.clear();
  }));
}

/* ---------------- 确认条 ---------------- */

let confirmAction = null;

function showConfirm(text, onOk) {
  $('confirm-text').textContent = text;
  $('confirm-bar').hidden = false;
  confirmAction = onOk;
}

function hideConfirm() {
  $('confirm-bar').hidden = true;
  confirmAction = null;
}

/* ---------------- 批量操作 ---------------- */

function renderQuota() {
  const max = S.user?.max_sessions;
  $('session-quota').textContent = `在线 ${S.onlineCount} / 上限 ${max ?? '-'}`;
}

/** 当前账号的 Apex 会话上限；尚未从服务端取到时返回 null，不擅自写死上限。 */
function fleetLoginConcurrencyLimit() {
  const value = Math.floor(Number(S.user?.max_sessions));
  return Number.isFinite(value) && value >= 1 ? value : null;
}

/** Keep the requested value; only execution is bounded by live Apex capacity. */
function renderFleetLoginConcurrency() {
  const input = $('fleet-login-concurrency');
  if (!input) return;
  input.removeAttribute('max');
  const limit = fleetLoginConcurrencyLimit();
  input.title = limit == null
    ? '可填写任意正整数；运行时按实时 Apex 可用名额限制'
    : `当前显示的 Apex 上限为 ${limit}；保留你的设置，运行时按实时可用名额限制`;
}

/**
 * 取当前选中集的快照。之后无论选中怎么变，确认条执行的都是这份 ids。
 * excludeFocus：大号承诺"保持在线但不派任务"，派发/下号必须排除。
 * 保留账号（keepIds）无条件排除 —— 上号/下号/派发/停止任何路径都不许碰（背景侧还有双保险）。
 */
function snapshotTargets({ excludeFocus = false } = {}) {
  const all = [...S.selected];
  let focusRemoved = 0;
  let keepRemoved = 0;
  const ids = all.filter((id) => {
    if (S.keepProtected.has(id)) { keepRemoved++; return false; }
    if (excludeFocus && S.focusedId != null && id === S.focusedId) { focusRemoved++; return false; }
    return true;
  });
  return {
    ids,
    focusRemoved,
    keepRemoved,
    outside: countOutsideFilter(ids),
  };
}

function targetText(verb, t, extra = '') {
  let s = `${verb}：将影响 ${t.ids.length} 个账号`;
  const notes = [];
  if (t.outside) notes.push(`其中 ${t.outside} 个不在当前过滤结果内`);
  if (t.keepRemoved) notes.push(`已排除 ${t.keepRemoved} 个保留账号`);
  if (t.focusRemoved) notes.push('已排除大号');
  if (notes.length) s += `（${notes.join('；')}）`;
  if (extra) s += `。${extra}`;
  return s;
}

async function runBatch(btn, msg, okText) {
  btn.disabled = true;
  const resp = await send(msg);
  btn.disabled = S.selected.size === 0;
  if (!resp.ok) {
    toast(`${okText}失败：${resp.error}`);
    return;
  }
  toast(`${okText}任务已创建 #${resp.data?.jobId ?? '?'}`, 'ok');
}

function bindBatchOps() {
  $('btn-activate').addEventListener('click', () => {
    const t = snapshotTargets();
    if (!t.ids.length) {
      toast('选中的账号均为保留账号，已跳过', 'warn');
      return;
    }
    let concurrency;
    try { concurrency = parallelCount({concurrency: +$('concurrency').value}); }
    catch (error) { toast(error.message, 'warn'); return; }
    const max = S.user?.max_sessions;
    const newOnes = t.ids.filter((id) => !isOnline(S.sessions.get(id))).length;
    const projected = S.onlineCount + newOnes;
    const extra = (max != null && projected > max)
      ? `上号后在线会话将达 ${projected}，超过账户上限 ${max}，超出部分可能失败`
      : '';
    showConfirm(targetText('批量上号', t, extra), () =>
      runBatch($('btn-activate'),
        { cmd: 'batchActivate', credentialIds: t.ids, concurrency }, '批量上号'));
  });

  const cleanupViews=[];
  let cleanupTimer=null;
  const cleanupCall=async(cmd,args={})=>{
    const reply=await chrome.runtime.sendMessage({cmd,...args});
    if(!reply?.ok)throw Error(reply?.error||'清理服务未响应');
    return reply.data;
  };
  function showCleanup(job){
    clearTimeout(cleanupTimer);
    for(const {start,stop,info} of cleanupViews){
      start.disabled=job?.state==='running';stop.hidden=!start.disabled;stop.disabled=!!job?.stopping;
      info.textContent=job?((job.state==='running'?(job.stopping?'正在停止':'清理中'):job.state==='done'?'清理完成':'已停止')+
        ' · 已删除 '+job.deleted+'/'+job.total+' · 跳过 '+job.skipped+' · 异常 '+job.failed+(job.reason?' · '+job.reason:'')):'';
    }
    if(job?.state==='running')cleanupTimer=setTimeout(refreshCleanup,1500);
  }
  async function refreshCleanup(){
    try{const job=await cleanupCall('bannedCleanupStatus');showCleanup(job);if(job&&job.state!=='running')refreshQuietly();}
    catch(e){for(const v of cleanupViews)v.info.textContent=e.message;cleanupTimer=setTimeout(refreshCleanup,5000);}
  }
  for(const host of [document.querySelector('#tab-accounts .ops'),$('tab-import')]){
    const box=document.createElement('div');box.className='toolbar';
    const start=document.createElement('button'),stop=document.createElement('button'),info=document.createElement('span');
    start.type=stop.type='button';start.className='btn danger ghost';stop.className='btn';info.className='muted';info.setAttribute('role','status');
    start.textContent='清理封禁账号';stop.textContent='停止清理';stop.hidden=true;box.append(start,stop,info);host.prepend(box);
    cleanupViews.push({start,stop,info});
    start.onclick=async()=>{
      start.disabled=true;info.textContent='正在读取 LPM 封禁账号…';
      try{
        const p=await cleanupCall('bannedCleanupPreview');
        info.textContent='可删除 '+p.total+' 个，受保护或占用 '+p.skipped+' 个';
        if(p.total)showConfirm('从当前 LPM 删除 '+p.total+' 个已封禁账号？包括 '+p.sample.join('、')+'。删除后需要重新导入。',async()=>{
          try{showCleanup(await cleanupCall('bannedCleanupStart',{token:p.token}));}catch(e){info.textContent=e.message;}
        });
      }catch(e){info.textContent=e.message;}finally{start.disabled=false;}
    };
    stop.onclick=async()=>{try{showCleanup(await cleanupCall('bannedCleanupStop'));}catch(e){info.textContent=e.message;}};
  }
  void refreshCleanup();
  $('btn-disconnect-all').addEventListener('click',()=>showConfirm('全部断开当前 LPM 空间的所有在线账号，包含 tether 跟随、车头和保留账号。停止全部工作组、培养与批量作业，并暂停预约。其他 LPM 空间不受影响。确认全部断开？',async()=>{
    try{const r=await chrome.runtime.sendMessage({cmd:'disconnectAllStart',acknowledge:true});if(!r.ok)throw Error(r.error);renderDisconnectAll(r.data);void pollDisconnectAll();}catch(e){toast(e.message,'error');}
  }));
  $('btn-release-disconnect').addEventListener('click',async()=>{try{const r=await chrome.runtime.sendMessage({cmd:'disconnectAllRelease'});if(!r.ok)throw Error(r.error);renderDisconnectAll(r.data);toast('保护已解除，请手动启动需要的任务');}catch(e){toast(e.message,'error');}});
  void pollDisconnectAll();
  $('btn-deactivate').addEventListener('click', () => {
    const t = snapshotTargets({ excludeFocus: true });
    if (!t.ids.length) {
      toast('选中的均为大号/保留账号，已跳过下号', 'warn');
      return;
    }
    showConfirm(targetText('批量下号', t), () =>
      runBatch($('btn-deactivate'),
        { cmd: 'batchDeactivate', credentialIds: t.ids }, '批量下号'));
  });

  $('btn-stoptasks').addEventListener('click', () => {
    const t = snapshotTargets();
    if (!t.ids.length) {
      toast('选中的账号均为保留账号，已跳过', 'warn');
      return;
    }
    showConfirm(targetText('停止任务', t), () =>
      runBatch($('btn-stoptasks'),
        { cmd: 'stopTasks', credentialIds: t.ids }, '停止任务'));
  });

  $('btn-confirm-ok').addEventListener('click', () => {
    const fn = confirmAction;
    hideConfirm();
    if (fn) fn();
  });
  $('btn-confirm-cancel').addEventListener('click', hideConfirm);
}

/* ---------------- 派发任务 ---------------- */

/** 已知任务类型 + 预设里出现的未知类型（预设可能来自更新的 bundle）。 */
function taskTypeOptions() {
  const seen = new Set(TASK_TYPES.map(([v]) => v));
  const list = TASK_TYPES.map(([v, l]) => [v, `${l} (${v})`]);
  for (const p of S.presets) {
    if (p.taskType && !seen.has(p.taskType)) {
      seen.add(p.taskType);
      list.push([p.taskType, p.taskType]);
    }
  }
  return list;
}

function fillTaskSelect(sel, keep) {
  const cur = keep ?? sel.value;
  sel.textContent = '';
  for (const [v, l] of taskTypeOptions()) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = l;
    sel.appendChild(opt);
  }
  if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

function currentCfgSource() {
  return document.querySelector('input[name="cfg-src"]:checked')?.value ?? 'server';
}

function assignedIdsIn(ids, taskType) {
  return ids.filter((id) => S.assignments[id]?.[taskType] != null);
}

function renderDispatchPresetSelect() {
  const sel = $('dispatch-preset');
  const cur = sel.value;
  sel.textContent = '';
  const taskType = $('task-type').value;
  const matches = S.presets.filter((p) => p.taskType === taskType);
  if (!matches.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '无该类型的预设';
    sel.appendChild(opt);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  for (const p of matches) {
    const opt = document.createElement('option');
    opt.value = String(p.id);
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  if (cur && matches.some((p) => String(p.id) === cur)) sel.value = cur;
}

function updateDispatchInfo() {
  const n = S.selected.size;
  $('dispatch-target').textContent = `将派发到已选 ${n} 个账号（大号自动排除）`;

  const source = currentCfgSource();
  $('dispatch-preset-row').hidden = source !== 'preset';
  $('task-custom').hidden = source !== 'custom';
  if (source === 'preset') renderDispatchPresetSelect();

  const taskType = $('task-type').value;
  const assigned = assignedIdsIn([...S.selected], taskType).length;
  const note = $('dispatch-assigned-note');
  let txt = '';
  if (assigned) {
    if (source === 'server') {
      txt = `注意：${assigned} 个选中号已有该任务的本地分配，将优先使用分配的预设`;
    } else if (source === 'assigned') {
      txt = `${assigned} 个选中号有本地分配，其余 ${Math.max(0, n - assigned)} 个使用服务端配置`;
    } else {
      txt = `本次派发将覆盖 ${assigned} 个选中号的本地分配`;
    }
  } else if (source === 'assigned') {
    txt = '选中号均无本地分配，将全部使用服务端配置';
  }
  note.textContent = txt;
  note.hidden = !txt;
}

function dispatchGo() {
  const errEl = $('task-config-err');
  errEl.hidden = true;

  const t = snapshotTargets({ excludeFocus: true });
  if (!t.ids.length) {
    toast('没有可派发的账号（大号/保留账号已排除）', 'warn');
    return;
  }

  const taskType = $('task-type').value;
  const source = currentCfgSource();
  const payload = { cmd: 'dispatchTask', credentialIds: t.ids, taskType };
  let desc = '';

  // 引擎解析优先级：configByCredential[id] > 本地分配预设 > config > null（服务端）。
  // "指定预设 / 自定义 JSON" 要对全部选中生效，必须用 configByCredential 覆盖已有分配的号。
  const applyUniform = (cfg) => {
    payload.config = cfg;
    const overridden = assignedIdsIn(t.ids, taskType);
    if (overridden.length) {
      payload.configByCredential = {};
      for (const id of overridden) payload.configByCredential[id] = cfg;
    }
  };

  if (source === 'server') {
    payload.config = null;
    desc = '服务端配置';
  } else if (source === 'assigned') {
    desc = '各号已分配预设（未分配的用服务端配置）';
  } else if (source === 'preset') {
    const pid = $('dispatch-preset').value;
    const preset = S.presets.find((p) => String(p.id) === pid);
    if (!preset) {
      toast('请先选择预设', 'warn');
      return;
    }
    applyUniform(preset.config ?? null);
    desc = `预设「${preset.name}」`;
  } else {
    const raw = $('task-config').value;
    if (!raw.trim()) {
      errEl.textContent = '自定义 JSON 不能为空';
      errEl.hidden = false;
      return;
    }
    let cfg;
    try {
      cfg = JSON.parse(raw);
    } catch (e) {
      errEl.textContent = highlightJsonError($('task-config'), e);
      errEl.hidden = false;
      return;
    }
    applyUniform(cfg);
    desc = '自定义 JSON';
  }

  showConfirm(
    targetText(`派发「${taskLabel(taskType)}」`, t, `配置来源：${desc}`),
    async () => {
      await runBatch($('btn-dispatch-go'), payload, '派发');
      $('dispatch-panel').hidden = true;
    },
  );
}

function bindDispatch() {
  fillTaskSelect($('task-type'), 'routing');

  $('btn-dispatch').addEventListener('click', () => {
    const panel = $('dispatch-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) updateDispatchInfo();
  });

  $('task-type').addEventListener('change', updateDispatchInfo);
  for (const radio of document.querySelectorAll('input[name="cfg-src"]')) {
    radio.addEventListener('change', updateDispatchInfo);
  }

  $('btn-dispatch-go').addEventListener('click', dispatchGo);
}

/* ---------------- 大号 (focus) ---------------- */

/**
 * 把 credentials 填进一个账号下拉。1327 个 option 建一次就很贵，
 * 集合没变就整个跳过重建（每个 select 各自记账），重建后恢复原选中值。
 */
const credSelKey = new WeakMap();

function fillCredSelect(sel, emptyLabel) {
  const key = JSON.stringify(
    S.credentials.map((c) => [c.id, c.label ?? '', c.auth_username ?? '']),
  );
  if (credSelKey.get(sel) !== key) {
    credSelKey.set(sel, key);
    const prev = sel.value;
    sel.textContent = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = emptyLabel;
    sel.appendChild(none);
    for (const c of S.credentials) {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = `${c.label ?? c.id} — ${c.auth_username ?? ''}`;
      sel.appendChild(opt);
    }
    sel.value = prev;
  }
  sel.disabled = S.credentials.length === 0;
}

function renderFocusSelect() {
  const sel = $('focus-select');
  fillCredSelect(sel, '— 未设置 —');
  sel.value = S.focusedId != null ? String(S.focusedId) : '';
  $('btn-set-focus').disabled = S.credentials.length === 0;
}

function bindFocus() {
  $('btn-set-focus').addEventListener('click', async () => {
    const v = $('focus-select').value;
    if (!v) { toast('请先选择一个账号', 'warn'); return; }
    const id = +v;
    const btn = $('btn-set-focus');
    btn.disabled = true;
    const resp = await send({ cmd: 'setMain', credentialId: id });
    btn.disabled = false;
    if (!resp.ok) {
      toast(`设定大号失败：${resp.error}`);
      $('focus-select').value = S.focusedId != null ? String(S.focusedId) : '';
      return;
    }
    S.focusedId = id;
    updatePool();
    emitDesktopAccounts();
    const c = S.credById.get(id);
    toast(`大号已设为 ${c?.label ?? id}`, 'ok');
  });
}

/* ---------------- 批量导入 ---------------- */

/**
 * 单行解析。密码可能含空格/逗号/分号：>3 段时按
 * "首段=账号、末段(纯数字)=序号、中间整段=密码" 反向切分并标记 warn，
 * 由预览高亮让用户自己核对，而不是静默拆错列。
 */
function parseImportLine(line) {
  // A table already has explicit field boundaries. Never split the password
  // or label again on commas, semicolons or spaces inside a cell.
  if (line.includes('\t')) {
    const fields = line.split('\t').map(field => field.trim());
    if (fields.length > 3 || !fields[0] || !fields[1]) return null;
    const [username, password, label = ''] = fields;
    return { username, password, label, warn: false };
  }
  const t = line.split(/[\s,;]+/).filter(Boolean);
  if (t.length < 2) return null;
  if (t.length === 2) return { username: t[0], password: t[1], label: '', warn: false };
  if (t.length === 3) return { username: t[0], password: t[1], label: t[2], warn: false };

  const rest = line.slice(t[0].length).replace(/^[\s,;]+/, '');
  const m = rest.match(/^(.*)[\s,;]+(\d+)$/);
  if (m) {
    return { username: t[0], password: m[1].replace(/[\s,;]+$/, ''), label: m[2], warn: true };
  }
  return { username: t[0], password: rest, label: '', warn: true };
}

function parseImportText() {
  const lines = $('import-text').value.split('\n');
  const rows = [];
  const invalid = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const row = parseImportLine(line.includes('\t') ? line : line.trim());
    row ? rows.push(row) : invalid.push(i + 1);
  }
  importPage = 1;
  S.importRows = rows;
  S.importInvalid = invalid;
  renderImportInfo();
  renderImportTable();
}

function effectiveGapSec() {
  const field = $('import-gap');
  return field.value !== '' && field.validity.valid ? field.valueAsNumber : null;
}

function renderImportInfo() {
  const rows = S.importRows;
  const invalid = S.importInvalid;
  const noLabel = rows.filter((r) => !r.label).length;
  const warnN = rows.filter((r) => r.warn).length;

  $('import-stats').textContent = rows.length
    ? `解析出 ${rows.length} 个账号（${noLabel} 行缺少序号${
        warnN ? `，${warnN} 行密码含分隔符已按整段处理` : ''}）`
    : '粘贴账号数据后自动解析';

  const gapSec = effectiveGapSec();
  $('import-eta').textContent = gapSec == null ? '请输入 0 至 86400 秒，填 0 可连续导入' : rows.length > 1
    ? `间隔合计 ${fmtDuration((rows.length - 1) * gapSec)} · 另计请求耗时` : '';

  const inv = $('import-invalid');
  if (invalid.length) {
    const shown = invalid.slice(0, 10).join(', ');
    inv.textContent = `无效行 ${invalid.length} 条（第 ${shown}${invalid.length > 10 ? '…' : ''} 行），将被跳过`;
    inv.hidden = false;
  } else {
    inv.hidden = true;
  }

  $('btn-import-start').disabled = importSubmitting || rows.length === 0 || gapSec == null;
}

function renderImportTable() {
  const rows = S.importRows;
  const showPw = $('import-showpw').checked;
  const box = $('import-preview');
  if (!importPager) {
    importPager = createPagination({
      label: '导入预览分页', idPrefix: 'import-preview', buttonClass: 'btn tiny',
      onPage: page => { importPage = page; renderImportTable(); }
    });
    box.before(importPager);
  }
  importPager.hidden = rows.length <= IMPORT_PAGE_SIZE;
  importPager.update({page:importPage, pages:Math.ceil(rows.length / IMPORT_PAGE_SIZE), total:rows.length});
  box.textContent = '';
  box.scrollTop = 0;
  if (!rows.length) return;

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  for (const h of ['#', '账号', '密码', '序号']) {
    const th = document.createElement('th');
    th.textContent = h;
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  const start = (importPage - 1) * IMPORT_PAGE_SIZE;
  const cap = Math.min(rows.length, start + IMPORT_PAGE_SIZE);
  for (let i = start; i < cap; i++) {
    const r = rows[i];
    const tr = document.createElement('tr');
    if (r.warn) {
      tr.className = 'warn-row';
      tr.title = '该行密码含分隔符，已按整段解析，请核对';
    }
    const pw = showPw ? r.password : '•'.repeat(Math.min(r.password.length, 8));
    for (const v of [String(i + 1), r.username, pw, r.label || '—']) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  box.appendChild(table);
}

function bindImport() {
  let timer = null;
  $('import-text').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(parseImportText, 150);
  });
  // 间隔只影响 ETA，改密码可见性只影响预览表，都不必重新解析全文
  $('import-gap').addEventListener('input', () => { renderImportInfo(); if ($('import-gap').validity.valid && $('import-gap').value !== '') chrome.storage.local.set({pokefleet_import_gap_sec: effectiveGapSec()}); });
  chrome.storage.local.get('pokefleet_import_gap_sec').then(got => { if (Number.isFinite(got.pokefleet_import_gap_sec)) $('import-gap').value = got.pokefleet_import_gap_sec; renderImportInfo(); });
  $('import-showpw').addEventListener('change', renderImportTable);

  // Reject ambiguous boundaries before filling the editable three-column text.
  $('btn-import-file').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // 清掉，否则连选同一个文件不触发 change
    if (!file) return;
    try {
      const table = await readAccountFile(file);
      const { rows, skippedHeader, badRows } = tableToAccounts(table);
      if (!rows.length) {
        toast('表格里没解析出任何账号，请检查是否为「账号 / 密码 / 序号」三列', 'warn');
        return;
      }
      if (rows.some(r => [r.username,r.password,r.label].some(cell => /[\r\n\t]/.test(cell)))) {
        throw Error('表格单元格中有换行或制表符，请移除后再导入。本次未替换输入内容。');
      }
      $('import-text').value = rows.map((r) => `${r.username}\t${r.password}\t${r.label}`).join('\n');
      parseImportText();
      const notes = [`已读入 ${rows.length} 行`];
      if (skippedHeader) notes.push('已跳过表头');
      if (badRows) notes.push(`${badRows} 行缺账号或密码被丢弃`);
      toast(notes.join('，'), 'ok');
    } catch (err) {
      toast(`表格读取失败：${err?.message ?? err}`);
    }
  });

  $('btn-import-start').addEventListener('click', async () => {
    if (importSubmitting) return;
    clearTimeout(timer);parseImportText();
    const rows = S.importRows;
    const gapSec = effectiveGapSec();
    if (!rows.length || gapSec == null) return;
    const gapMs = gapSec * 1000;
    importSubmitting = true;
    const btn = $('btn-import-start');
    btn.disabled = true;
    btn.textContent = '创建任务中…';
    const resp = await send({
      cmd: 'importAccounts',
      rows: rows.map(({ username, password, label }) => ({ username, password, label })),
      gapMs,
      itemAttempts: importAttempts(),
    });
    btn.textContent = '开始导入';
    importSubmitting = false;
    renderImportInfo();
    if (!resp.ok) {
      toast(`创建导入任务失败：${resp.error}`);
      return;
    }
    toast(`导入任务已创建 #${resp.data?.jobId ?? '?'}，共 ${rows.length} 个账号`, 'ok');
    if(globalThis.pfDesktop){S.desktopImportJobId=resp.data.jobId;document.dispatchEvent(new CustomEvent('pokefleet:import-created'));renderJobs();}
    else switchTab('jobs');
  });
}

/* ---------------- 任务进度 ---------------- */

function onJobEvent(job) {
  const prev = S.jobs.get(job.id);
  S.jobs.set(job.id, prev ? { ...prev, ...job } : job);
  renderJobs();
  renderStatusbar();
  if (TERMINAL_STATES.has(job.state)) {
    // 批量操作结束后账号在线状态已变化，拉一次全量同步列表
    refreshQuietly();
  }
}

let refreshPending = false;
async function refreshQuietly() {
  if (refreshPending) return;
  refreshPending = true;
  setTimeout(async () => {
    refreshPending = false;
    const resp = await send({ cmd: 'getState' });
    if (resp.ok && resp.data?.loggedIn) applyState(resp.data);
  }, 800);
}

// jobId -> 卡片 DOM 引用。事件到达只更新文本与宽度，不重建卡片，
// 停止/续跑按钮与失败明细面板的状态得以保留。
const jobCards = new Map();
let jobOrderKey = '';

function createJobCard(id) {
  const root = document.createElement('div');
  root.className = 'job';

  const top = document.createElement('div');
  top.className = 'job-top';

  const kind = document.createElement('span');
  kind.className = 'job-kind';

  const badge = document.createElement('span');
  badge.className = 'badge';

  const time = document.createElement('span');
  time.className = 'job-task muted';

  const sp = document.createElement('span');
  sp.className = 'spacer';

  const failBtn = document.createElement('button');
  failBtn.className = 'btn tiny';
  failBtn.textContent = '失败明细';
  failBtn.hidden = true;

  const resumeBtn = document.createElement('button');
  resumeBtn.className = 'btn tiny primary';
  resumeBtn.textContent = '续跑';
  resumeBtn.hidden = true;

  const stopBtn = document.createElement('button');
  stopBtn.className = 'btn tiny danger';
  stopBtn.textContent = '停止';
  stopBtn.hidden = true;

  // 删除：之前没有这个按钮，一个作业卡住就永远躺在列表里、
  // 它占的锁也放不掉，只能重装扩展。运行中的会被 background 拒绝。
  const delBtn = document.createElement('button');
  delBtn.className = 'btn tiny ghost danger';
  delBtn.textContent = '删除';
  delBtn.title = '删除这条作业记录，并释放它可能还占着的锁';
  delBtn.hidden = true;

  top.append(kind, badge, time, sp, failBtn, resumeBtn, stopBtn, delBtn);

  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('div');
  fill.className = 'bar-fill';
  bar.appendChild(fill);

  const meta = document.createElement('div');
  meta.className = 'job-meta';
  const prog = document.createElement('span');
  const okN = document.createElement('span');
  okN.className = 'ok-n';
  const failN = document.createElement('span');
  failN.className = 'fail-n';
  const msg = document.createElement('span');
  msg.className = 'job-msg';
  meta.append(prog, okN, failN, msg);

  const failPanel = document.createElement('div');
  failPanel.className = 'job-failures';
  failPanel.hidden = true;
  const kindsEl = document.createElement('div');
  kindsEl.className = 'fail-kinds';
  const actions = document.createElement('div');
  actions.className = 'fail-actions';
  const copyBtn = document.createElement('button');
  copyBtn.className = 'btn tiny';
  copyBtn.textContent = '复制 TSV';
  const includeAllLabel = document.createElement('label');
  includeAllLabel.className = 'cb-label';
  const includeAllCb = document.createElement('input');
  includeAllCb.type = 'checkbox';
  includeAllLabel.append(includeAllCb, document.createTextNode('含不可重试'));
  const retryBtn = document.createElement('button');
  retryBtn.className = 'btn tiny primary';
  retryBtn.textContent = '重试';
  actions.append(copyBtn, includeAllLabel, retryBtn);
  failPanel.append(kindsEl, actions);

  root.append(top, bar, meta, failPanel);

  const card = {
    id, root, kind, badge, time, failBtn, resumeBtn, stopBtn, delBtn,
    fill, prog, okN, failN, msg, failPanel, kindsEl, copyBtn, includeAllCb, retryBtn,
    failData: null,
  };

  stopBtn.addEventListener('click', async () => {
    stopBtn.disabled = true;
    const resp = await send({ cmd: 'stopJob', jobId: id });
    if (!resp.ok) {
      stopBtn.disabled = false;
      toast(`停止失败：${resp.error}`);
    }
  });

  resumeBtn.addEventListener('click', async () => {
    resumeBtn.disabled = true;
    const resp = await send({ cmd: 'resumeJob', jobId: id });
    if (!resp.ok) {
      resumeBtn.disabled = false;
      toast(`续跑失败：${resp.error}`);
      return;
    }
    toast('作业已续跑', 'ok');
  });

  delBtn.addEventListener('click', async () => {
    showConfirm('删除这条作业记录？进度和明细都会清掉，它占着的锁也会释放。', async () => {
      delBtn.disabled = true;
      const resp = await send({ cmd: 'deleteJob', jobId: id });
      delBtn.disabled = false;
      if (!resp.ok) { toast(`删除失败：${resp.error}`, 'err'); return; }
      S.jobs.delete(id);
      const c = jobCards.get(id);
      if (c) { c.root.remove(); jobCards.delete(id); }
      renderJobs();
      toast('作业已删除', 'ok');
    });
  });

  failBtn.addEventListener('click', () => toggleFailures(card));

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(card.failData?.tsv ?? '');
      toast('已复制失败明细 TSV', 'ok');
    } catch (e) {
      toast(`复制失败：${e.message}`);
    }
  });

  includeAllCb.addEventListener('change', () => updateRetryLabel(card));

  retryBtn.addEventListener('click', async () => {
    retryBtn.disabled = true;
    const resp = await send({
      cmd: 'retryFailed',
      jobId: id,
      includeAll: includeAllCb.checked,
      itemAttempts: importAttempts(),
    });
    retryBtn.disabled = false;
    if (!resp.ok) {
      toast(`重试创建失败：${resp.error}`);
      return;
    }
    toast(`重试任务已创建 #${resp.data?.jobId ?? '?'}，共 ${resp.data?.count ?? '?'} 个`, 'ok');
    card.failPanel.hidden = true;
  });

  return card;
}

function updateJobCard(card, job) {
  const state = job.state || 'running';
  card.kind.textContent = KIND_LABELS[job.kind] || job.kind || '任务';
  card.badge.className = `badge st-${state}`;
  card.badge.textContent = JOB_STATES[state] || state;
  const started = job.startedAt ? '开始 ' + fmtClock(job.startedAt) : '';
  const progress = job.lastProgressAt ? '最近进度 ' + fmtClock(job.lastProgressAt)
    : ACTIVE_STATES.has(state) ? '等待进度更新' : '';
  card.time.textContent = [started, progress].filter(Boolean).join(' · ');

  const active = ACTIVE_STATES.has(state);
  card.stopBtn.hidden = !active;
  if (!active) card.stopBtn.disabled = false;

  // 续跑不该只给 import。名字对照（profile）停了之后同样要能接着跑 ——
  // 它是逐个上号查名字，中途停了重头来一遍等于把几百个号白上下线一次。
  const RESUMABLE = new Set(['import', 'profile']);
  card.resumeBtn.hidden = !(RESUMABLE.has(job.kind) && (state === 'stopped' || state === 'error'));
  if (card.resumeBtn.hidden) card.resumeBtn.disabled = false;

  // 删除：只要不在跑就能删，连带释放它可能还占着的锁
  card.delBtn.hidden = active;
  if (!active) card.delBtn.disabled = false;

  card.failBtn.hidden = !(job.kind === 'import' && (job.failed ?? 0) > 0);
  if (card.failBtn.hidden) card.failPanel.hidden = true;

  card.fill.className = `bar-fill st-${state}`;
  const pct = job.total > 0
    ? Math.min(100, (job.done / job.total) * 100)
    : (state === 'done' ? 100 : 0);
  card.fill.style.width = `${pct}%`;

  card.prog.textContent = `${job.done ?? 0}/${job.total ?? '?'}`;
  card.okN.textContent = `成功 ${job.ok ?? 0}`;
  card.failN.textContent = `失败 ${job.failed ?? 0}`;
  card.msg.textContent = job.message || '';
  card.msg.title = job.message || '';
}

async function toggleFailures(card) {
  if (!card.failPanel.hidden) {
    card.failPanel.hidden = true;
    return;
  }
  card.failPanel.hidden = false;
  card.kindsEl.textContent = '加载失败明细…';
  const resp = await send({ cmd: 'getJobFailures', jobId: card.id });
  if (!resp.ok) {
    card.kindsEl.textContent = `获取失败明细出错：${resp.error}`;
    return;
  }
  card.failData = resp.data ?? {};
  renderFailData(card);
}

function renderFailData(card) {
  const d = card.failData;
  card.kindsEl.textContent = '';
  for (const [k, info] of Object.entries(d.byKind ?? {})) {
    const line = document.createElement('div');
    line.className = 'fail-kind';
    line.textContent =
      `${info?.label ?? k} × ${info?.count ?? 0}${info?.retryable ? '（可重试）' : '（不可重试）'}`;
    card.kindsEl.appendChild(line);
  }
  if (!card.kindsEl.childElementCount) card.kindsEl.textContent = '无失败记录';
  updateRetryLabel(card);
}

function updateRetryLabel(card) {
  const d = card.failData;
  if (!d) return;
  const n = card.includeAllCb.checked ? (d.count ?? 0) : (d.retryableCount ?? 0);
  card.retryBtn.textContent = `重试 ${n} 个`;
  const job = S.jobs.get(card.id);
  card.retryBtn.disabled = n === 0 || (job && ACTIVE_STATES.has(job.state));
}

function renderJobs() {
  if(globalThis.pfDesktop){const job=S.jobs.get(S.desktopImportJobId)||[...S.jobs.values()].filter(j=>j.kind==='import').sort((a,b)=>(b.startedAt||0)-(a.startedAt||0))[0];
    if(job)document.dispatchEvent(new CustomEvent('pokefleet:import-progress',{detail:{id:job.id,state:job.state,ok:job.ok,failed:job.failed,done:job.done,total:job.total,message:job.message}}));}
  const list = $('jobs-list');
  const jobs = [...S.jobs.values()].sort((a, b) => {
    const ra = ACTIVE_STATES.has(a.state) ? 0 : 1;
    const rb = ACTIVE_STATES.has(b.state) ? 0 : 1;
    return ra - rb || (b.startedAt || 0) - (a.startedAt || 0);
  });

  $('jobs-dot').hidden = !jobs.some((j) => ACTIVE_STATES.has(j.state));
  $('jobs-empty').hidden = jobs.length > 0;

  for (const [id, card] of jobCards) {
    if (!S.jobs.has(id)) {
      card.root.remove();
      jobCards.delete(id);
    }
  }

  for (const job of jobs) {
    let card = jobCards.get(job.id);
    if (!card) {
      card = createJobCard(job.id);
      jobCards.set(job.id, card);
      list.appendChild(card.root);
    }
    updateJobCard(card, job);
  }

  // 顺序真的变了才重排，避免每条事件都动 DOM 结构
  const key = jobs.map((j) => j.id).join('|');
  if (key !== jobOrderKey) {
    jobOrderKey = key;
    for (const job of jobs) list.appendChild(jobCards.get(job.id).root);
  }
}

/* ---------------- 日志 ---------------- */

function updateLogFilter() {
  const level = $('log-level-filter').value;
  const view = $('log-view');
  if (view.dataset.level !== level) view.dataset.level = level;
  $('log-filter-empty').hidden = level === 'all' || !!view.querySelector(
    level === 'error' ? '.lv-error' : '.lv-warn,.lv-error'
  );
}

function buildLogLine(line) {
  const el = document.createElement('div');
  el.className = `log-line lv-${line.level || 'info'}`;
  const ts = document.createElement('span');
  ts.className = 'log-ts';
  ts.textContent = fmtClock(line.ts || Date.now());
  const tx = document.createElement('span');
  tx.className = 'log-tx';
  tx.textContent = line.text || '';
  if (globalThis.pfDesktop && (line.text || '').length > 110) {
    const detail=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('p');
    summary.textContent=line.text.slice(0,110)+'…';body.textContent=line.text;detail.append(summary,body);tx.replaceChildren(detail);
  }
  el.append(ts, tx);
  return el;
}

function onLogEvent(line) {
  S.logs.push(line);
  document.dispatchEvent(new CustomEvent('pokefleet:logs',{detail:S.logs}));
  const view = $('log-view');
  const nearBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 30;

  view.appendChild(buildLogLine(line));

  while (S.logs.length > LOG_MAX) {
    S.logs.shift();
    if (view.firstChild) view.firstChild.remove();
  }
  if (view.dataset.level && view.dataset.level !== 'all') updateLogFilter();
  if (nearBottom) scrollLogToBottom();
  renderStatusbar();
}

function scrollLogToBottom(force = false) {
  const view = $('log-view');
  if (force || view.scrollHeight > view.clientHeight) view.scrollTop = view.scrollHeight;
}

/* ---------------- 状态栏 ---------------- */

function renderStatusbar() {
  const active = [...S.jobs.values()].filter((j) => ACTIVE_STATES.has(j.state)).length;
  const fleetActive=S.fleet&&FLEET_ACTIVE_STATES.has(S.fleet.state);
  $('status-jobs').textContent=fleetActive?`第 ${S.fleet.batchNo} 批 · ${S.fleet.taskSummary||'轮换运行中'}${active?` · ${active} 个独立任务`:''}`:active>0?`▶ ${active} 个任务进行中`:'当前工作组空闲';

  const last = S.logs[S.logs.length - 1];
  const el = $('status-log');
  el.className = last ? `lv-${last.level || 'info'}` : 'muted';
  el.textContent = last ? last.text : '';
}

/* ---------------- 预设库 ---------------- */

async function hydratePresets() {
  const [pResp, aResp, pageResp] = await Promise.all([
    send({ cmd: 'listPresets' }),
    send({ cmd: 'listAssignments' }),
    send({ cmd: 'listPresetPages' }),
  ]);

  if (!pResp.ok) {
    S.presetsLoaded = false;
    S.presetsError = pResp.error;
  } else {
    S.presets = Array.isArray(pResp.data) ? pResp.data : [];
    S.presetsLoaded = true;
    S.presetsError = null;
  }
  S.assignments = (aResp.ok && aResp.data && typeof aResp.data === 'object')
    ? aResp.data
    : {};
  S.presetPages = pageResp.ok && Array.isArray(pageResp.data) ? pageResp.data : [];
  renderFleetPresetPageSelect();

  renderPresets();
  renderAssignments();
  fillTaskSelect($('task-type'));
  updateDispatchInfo();
  buildFleetPresetRows();
  for (const slot of Object.keys(ANCHOR_SLOTS)) buildAnchorPresetRows(slot);
  renderPresetPageSelect();
  buildSoloPresetRows();
  void rolePresetControls?.refresh().catch(e=>toast(e.message));
}

function renderPresets() {
  const list = $('preset-list');
  list.textContent = '';

  if (S.presetsError) {
    const err = document.createElement('div');
    err.className = 'err-text pad';
    err.textContent = `预设功能不可用：${S.presetsError}`;
    list.appendChild(err);
    return;
  }
  if (!S.presets.length) {
    const empty = document.createElement('div');
    empty.className = 'muted center pad';
    empty.textContent = '暂无本地预设，可从 Bundle 导入或新建';
    list.appendChild(empty);
    return;
  }

  const sorted = [...S.presets].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const p of sorted) {
    const row = document.createElement('div');
    row.className = 'preset-row';

    const info = document.createElement('div');
    info.className = 'preset-info';
    const name = document.createElement('span');
    name.className = 'preset-name';
    name.textContent = p.name || `预设 ${p.id}`;
    const meta = document.createElement('span');
    meta.className = 'preset-meta muted';
    meta.textContent = [
      taskLabel(p.taskType),
      p.source === 'bundle' ? 'bundle' : '手动',
      fmtDate(p.updatedAt),
    ].filter(Boolean).join(' · ');
    info.append(name, meta);

    const assignBtn = document.createElement('button');
    assignBtn.className = 'btn tiny primary';
    assignBtn.textContent = '分配给选中';
    assignBtn.title = '把该预设分配给「账号管理」里当前勾选的账号';
    assignBtn.addEventListener('click', () => assignPresetToSelected(p, assignBtn));

    const editBtn = document.createElement('button');
    editBtn.className = 'btn tiny';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openPresetEditor(p));

    const delBtn = document.createElement('button');
    delBtn.className = 'btn tiny danger';
    delBtn.textContent = '删除';
    bindTwoClick(delBtn, '确认删除？', async () => {
      const resp = await send({ cmd: 'deletePreset', presetId: p.id });
      if (!resp.ok) {
        toast(`删除失败：${resp.error}`);
        return;
      }
      toast(`预设「${p.name}」已删除`, 'ok');
      hydratePresets();
    });

    row.append(info, assignBtn, editBtn, delBtn);
    list.appendChild(row);
  }
}

function assignPresetToSelected(preset, btn) {
  const ids = [...S.selected];
  if (!ids.length) {
    toast('请先在「账号管理」勾选目标账号', 'warn');
    return;
  }
  const rows = ids.map(id => ({id, before:S.assignments[id]?.[preset.taskType] ?? null}));
  const outside = countOutsideFilter(ids);
  const overwrite = rows.filter(row => row.before != null && row.before !== preset.id).length;
  const apply = () => applyPresetAssignment(preset, btn, rows);
  if (outside || ids.length > 1 || overwrite) {
    const warning = outside ? '，其中 ' + outside + ' 个不在当前筛选结果内' : '';
    const conflicts = overwrite ? '。将替换 ' + overwrite + ' 个账号的同类预设' : '';
    showConfirm(`将「${preset.name}」分配给 ${ids.length} 个账号${warning}${conflicts}。继续？`, apply);
  } else return apply();
}

let assigning = false;
async function applyPresetAssignment(preset, btn, rows, succeeded = []) {
  if (assigning) { toast('请等待当前分配结束', 'warn'); return; }
  assigning = true;
  const previous = btn.textContent;
  btn.disabled = true;
  btn.textContent = '处理中 · ' + rows.length + ' 个账号';
  const clearAll = preset == null;
  const title = clearAll ? '清除账号分配' : '分配「' + preset.name + '」';
  try {
    const resp = await send({cmd:'assignPresetBatch', rows, preset, clearAll});
    let result = resp.data;
    if (!resp.ok || !result?.succeeded) {
      // The engine may have saved some chunks before a lost IPC reply.
      // Read back instead of assuming failure or replaying every mutation.
      const read = await send({cmd:'listAssignments'});
      result = {succeeded:[],failed:[],notAttempted:[],reasons:{},error:resp.error || '未收到完整分配结果'};
      for (const {id} of rows) {
        const value = read.data?.[id];
        const done = read.ok && read.data && (clearAll ? !Object.keys(value ?? {}).length
          : value?.[preset.taskType] === preset.id);
        if (done) result.succeeded.push(id);
        else {
          result.failed.push(id);
          result.reasons[id] = read.ok && read.data ? '分配未完成' : '结果未确认';
        }
      }
    }
    result.succeeded = [...succeeded, ...result.succeeded];
    const remaining = new Set([...result.failed, ...result.notAttempted]);
    const retryRows = rows.filter(row => remaining.has(row.id));
    function retry(button) {
      // Never replace a newer assignment under the original confirmation.
      const latest = retryRows.map(({id}) => ({id, before:clearAll
        ? {...S.assignments[id]} : S.assignments[id]?.[preset.taskType] ?? null}));
      const changed = latest.filter((row, i) => JSON.stringify(row.before) !== JSON.stringify(retryRows[i].before)).length;
      const run = () => applyPresetAssignment(preset, button, latest, result.succeeded);
      if (!changed) return run();
      showConfirm(`未完成的 ${latest.length} 个账号中有 ${changed} 个分配已变化。仍要${title}？`, run);
    }
    renderAssignmentResult({
      target:$(clearAll ? 'assign-summary' : 'preset-list'),
      title, result, credentials:S.credentials,
      onRetry:retry,
    });
    toast(`${title} · 成功 ${result.succeeded.length} · 失败 ${result.failed.length} · 未尝试 ${result.notAttempted.length}`, remaining.size ? 'warn' : 'ok');
    await hydratePresets();
  } finally {
    assigning = false;
    btn.textContent = previous;
    btn.disabled = false;
  }
}

/* —— 预设编辑器 —— */

let editingPresetId = null,adventurePresetForm=null;
function syncAdventurePresetEditor(){
 document.getElementById('adventure-preset-editor')?.remove();adventurePresetForm=null;
 if($('preset-task').value!=='adventure_effect')return;
 let value;try{value=JSON.parse($('preset-config').value);}catch{}
 adventurePresetForm=adventureForm(value?.bonus_type?value:undefined);adventurePresetForm.element.id='adventure-preset-editor';$('preset-config').before(adventurePresetForm.element);
 adventurePresetForm.element.addEventListener('change',()=>{$('preset-config').value=JSON.stringify(adventurePresetForm.read(),null,2);});
 $('preset-config').value=JSON.stringify(adventurePresetForm.read(),null,2);
}

function openPresetEditor(preset) {
  editingPresetId = preset?.id ?? null;
  $('preset-editor-head').textContent = preset ? `编辑预设「${preset.name}」` : '新建预设';
  $('preset-name').value = preset?.name ?? '';
  fillTaskSelect($('preset-task'), preset?.taskType);
  $('preset-config').value = preset ? JSON.stringify(preset.config ?? {}, null, 2) : '';
  $('preset-err').hidden = true;
  $('preset-editor').hidden = false;
  syncAdventurePresetEditor();
  $('preset-name').focus();
}

async function savePresetFromEditor() {
  const errEl = $('preset-err');
  errEl.hidden = true;

  const name = $('preset-name').value.trim();
  if (!name) {
    errEl.textContent = '预设名称不能为空';
    errEl.hidden = false;
    return;
  }
  const raw = $('preset-config').value;
  if (!raw.trim()) {
    errEl.textContent = '配置 JSON 不能为空';
    errEl.hidden = false;
    return;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (e) {
    errEl.textContent = highlightJsonError($('preset-config'), e);
    errEl.hidden = false;
    return;
  }

  const preset = { name, taskType: $('preset-task').value, config };
  if (editingPresetId != null) preset.id = editingPresetId;

  const btn = $('btn-preset-save');
  btn.disabled = true;
  const resp = await send({ cmd: 'savePreset', preset });
  btn.disabled = false;
  if (!resp.ok) {
    errEl.textContent = `保存失败：${resp.error}`;
    errEl.hidden = false;
    return;
  }
  $('preset-editor').hidden = true;
  toast(`预设「${name}」已保存`, 'ok');
  hydratePresets();
}

/* —— Bundle 导入 —— */

async function importBundleFromText() {
  const errEl = $('bundle-error');
  const resEl = $('bundle-result');
  errEl.hidden = true;

  resEl.textContent = '';
  const raw = $('bundle-text').value;
  if (!raw.trim()) {
    errEl.textContent = '请先粘贴或载入 Bundle JSON';
    errEl.hidden = false;
    return;
  }
  try {
    JSON.parse(raw);
  } catch (e) {
    errEl.textContent = highlightJsonError($('bundle-text'), e);
    errEl.hidden = false;
    return;
  }

  const btn = $('btn-bundle-import');
  btn.disabled = true;
  let d;
  try {
    d = await reviewBundle({send,field:$('bundle-text'),json:raw});
    if (!d) { resEl.textContent = '已取消，预设未修改'; return; }
  } catch (error) {
    errEl.textContent = '导入失败 · ' + error.message;
    errEl.hidden = false;
    return;
  } finally {
    btn.disabled = false;
  }
  const parts = Object.entries(d.byTaskType ?? {})
    .map(([k, v]) => (typeof v === 'number' ? `${taskLabel(k)} ×${v}` : taskLabel(k)));
  // 同名同类型会被覆盖而非新建，所以要分开报数，否则重复导入时用户看不出到底新增了什么
  const n = d.imported ?? 0;
  const detail = d.updated
    ? `新增 ${d.created ?? 0} 个、更新 ${d.updated} 个`
    : n ? `已导入 ${n} 个预设` : '没有可导入的有效预设';
  const ignored = d.skipped?.length ? `；已忽略 ${d.skipped.length} 个不支持项（${d.skipped.join('、')}），不保存为预设` : '';
  resEl.textContent = `${detail}${parts.length ? `（${parts.join('、')}）` : ''}${ignored}`;
  toast(n ? `Bundle 导入完成：${detail}` : `${detail}${ignored}`, n ? 'ok' : 'warn');
  hydratePresets();
}

function bindBundle() {
  const text = $('bundle-text');
  const errEl = $('bundle-error');
  const resEl = $('bundle-result');

  $('btn-bundle-file').addEventListener('click', () => $('bundle-file').click());
  $('bundle-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      text.value = await f.text();
      resEl.textContent = `已载入 ${f.name}，点击「检查并导入」预览`;
      errEl.hidden = true;
    } catch (err) {
      errEl.textContent = `读取文件失败：${err.message}`;
      errEl.hidden = false;
    }
    e.target.value = '';
  });

  $('btn-bundle-clip').addEventListener('click', async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!t) {
        toast('剪贴板为空', 'warn');
        return;
      }
      text.value = t;
      resEl.textContent = '已从剪贴板载入，点击「检查并导入」预览';
      errEl.hidden = true;
    } catch {
      toast('无法读取剪贴板，请直接在文本框中 Ctrl+V');
    }
  });

  $('btn-bundle-clear').addEventListener('click', () => {
    text.value = '';
    errEl.hidden = true;
    resEl.textContent = '';
  });

  $('btn-bundle-import').addEventListener('click', importBundleFromText);
}

/* —— 整个预设配置页的保存 / 载入 —— */

function renderPresetPageSelect(preferId = null) {
  const sel = $('preset-page-select');
  if (!sel) return;
  const previous = preferId ?? sel.value;
  sel.innerHTML = '<option value="">— 当前配置（未保存）—</option>';
  for (const page of S.presetPages ?? []) {
    const o = document.createElement('option');
    o.value = page.id;
    o.textContent = `${page.name} · ${page.presetCount} 个预设 / ${page.assignmentCount} 个账号分配`;
    sel.appendChild(o);
  }
  if (previous && (S.presetPages ?? []).some((p) => p.id === previous)) sel.value = previous;
}

async function savePresetPage(saveAs) {
  const sel = $('preset-page-select');
  const current = (S.presetPages ?? []).find((p) => p.id === sel.value);
  let name = current?.name ?? '';
  if (saveAs || !current) {
    name = await askName('预设配置页名称', current ? `${current.name} 副本` : '新配置页');
    if (name == null) return;
    name = name.trim();
    if (!name) { toast('配置页名称不能为空'); return; }
  }
  const resp = await send({
    cmd: 'savePresetPage',
    id: saveAs || !current ? null : current.id,
    name,
  });
  if (!resp.ok) { toast(`保存失败：${resp.error}`); return; }
  const list = await send({ cmd: 'listPresetPages' });
  S.presetPages = list.ok ? list.data ?? [] : S.presetPages;
  renderPresetPageSelect(resp.data.id);
  toast(`预设配置页「${name}」已${resp.data.replaced ? '更新' : '保存'}`, 'ok');
}

async function loadPresetPage() {
  const id = $('preset-page-select').value;
  const page = (S.presetPages ?? []).find((p) => p.id === id);
  if (!page) { toast('请先选择一个预设配置页'); return; }
  showConfirm(`载入「${page.name}」会替换当前全部本地预设和按号分配。继续？`, async () => {
    const resp = await send({ cmd: 'loadPresetPage', id });
    if (!resp.ok) { toast(`载入失败：${resp.error}`); return; }
    await hydratePresets();
    $('preset-page-select').value = id;
    toast(`已完整载入「${page.name}」`, 'ok');
  });
}

async function deletePresetPage() {
  const id = $('preset-page-select').value;
  const page = (S.presetPages ?? []).find((p) => p.id === id);
  if (!page) { toast('请先选择一个预设配置页'); return; }
  showConfirm(`删除预设配置页「${page.name}」？当前正在使用的预设不会被删除。`, async () => {
    const resp = await send({ cmd: 'deletePresetPage', id });
    if (!resp.ok) { toast(`删除失败：${resp.error}`); return; }
    S.presetPages = S.presetPages.filter((p) => p.id !== id);
    renderPresetPageSelect();
    renderFleetPresetPageSelect();   // 轮换页的下拉是另一个元素，也要同步
    toast('预设配置页已删除', 'ok');
  });
}

async function exportPresetPages() {
  const resp = await send({ cmd: 'exportPresetPages' });
  if (!resp.ok) { toast(`导出失败：${resp.error}`); return; }
  const n = resp.data.pages?.length ?? 0;
  if (!n) { toast('还没有保存任何预设配置页', 'warn'); return; }
  downloadText(`pokefleet-preset-pages-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(resp.data, null, 2), 'application/json');
  toast(`已导出 ${n} 个预设配置页`, 'ok');
}

async function importPresetPages(file) {
  try {
    const data = JSON.parse(await file.text());
    const resp = await send({ cmd: 'importPresetPages', data, overwrite: false });
    if (!resp.ok) { toast(`导入失败：${resp.error}`); return; }
    const list = await send({ cmd: 'listPresetPages' });
    S.presetPages = list.ok ? list.data ?? [] : S.presetPages;
    renderPresetPageSelect();
    renderFleetPresetPageSelect();   // 轮换页的下拉是另一个元素，也要同步
    toast(`配置页导入完成：新增 ${resp.data.added} 个`, 'ok');
  } catch (err) {
    toast(`导入失败：${err.message}`);
  }
}

function bindPresetPages() {
  $('preset-page-load').addEventListener('click', loadPresetPage);
  $('preset-page-save').addEventListener('click', () => withButtons(['preset-page-save','preset-page-saveas'], () => savePresetPage(false), e => toast(`保存失败：${e}`)));
  $('preset-page-saveas').addEventListener('click', () => withButtons(['preset-page-save','preset-page-saveas'], () => savePresetPage(true), e => toast(`保存失败：${e}`)));
  $('preset-page-delete').addEventListener('click', deletePresetPage);
  $('preset-page-export').addEventListener('click', exportPresetPages);
  $('preset-page-import').addEventListener('click', () => $('preset-page-file').click());
  $('preset-page-file').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) importPresetPages(file);
    event.target.value = '';
  });
}

/* —— 按号分配总览 —— */

function renderAssignments() {
  const box = $('assign-summary');
  box.textContent = '';

  const counts = new Map();  // JSON "[taskType, presetId]" -> n
  let total = 0;
  for (const byTask of Object.values(S.assignments ?? {})) {
    if (!byTask || typeof byTask !== 'object') continue;
    let any = false;
    for (const [tt, pid] of Object.entries(byTask)) {
      if (pid == null) continue;
      any = true;
      const k = JSON.stringify([tt, pid]);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    if (any) total++;
  }

  if (!total) {
    box.textContent = '暂无按号分配';
    return;
  }

  const head = document.createElement('div');
  head.textContent = `共 ${total} 个账号有本地分配：`;
  box.appendChild(head);
  for (const [k, n] of counts) {
    const [tt, pid] = JSON.parse(k);
    const preset = S.presets.find((p) => String(p.id) === String(pid));
    const line = document.createElement('div');
    line.className = 'assign-line';
    line.textContent = `「${preset?.name ?? '已删除预设'}」→ ${taskLabel(tt)} → ${n} 个号`;
    box.appendChild(line);
  }
}

function clearSelectedAssignments() {
  if (!S.selected.size) {
    toast('请先在「账号管理」勾选账号', 'warn');
    return;
  }
  const rows = [...S.selected].filter(id => Object.keys(S.assignments[id] ?? {}).length)
    .map(id => ({id, before:{...S.assignments[id]}}));
  if (!rows.length) {
    toast('选中账号没有本地分配', 'warn');
    return;
  }
  const outside = countOutsideFilter(rows.map(row => row.id));
  const warning = outside ? '，其中 ' + outside + ' 个不在当前筛选结果内' : '';
  showConfirm(`清除 ${rows.length} 个账号的全部本地预设分配${warning}？`,
    () => applyPresetAssignment(null, $('btn-assign-clear'), rows));
}

function bindPresets() {
  installPresetReplacement({send,refresh:hydratePresets,taskLabel});
  installPresetBulkDeletion({send,refresh:hydratePresets,toast});
  bindPresetPages();
  bindBundle();
  $('btn-preset-new').addEventListener('click', () => openPresetEditor(null));
  $('btn-preset-cancel').addEventListener('click', () => {
    $('preset-editor').hidden = true;
  });
  $('btn-preset-save').addEventListener('click', savePresetFromEditor);
  $('btn-assign-clear').addEventListener('click', clearSelectedAssignments);
}

/* ---------------- 轮换 ---------------- */

async function hydrateFleet() {
  const [fResp, kResp, nResp, aResp] = await Promise.all([
    send({ cmd: 'getFleet' }),
    send({ cmd: 'getKeep' }),
    send({ cmd: 'getNotifyConfig' }),
    send({ cmd: 'getAuthConfig' }),
  ]);
  if (kResp.ok && kResp.data) {
    S.keepIds = new Set(kResp.data.ids ?? []);
    S.keepNames = kResp.data.names ?? [];
    S.keepAutoOnline = kResp.data.autoOnline !== false;
  }
  if (nResp.ok && nResp.data) S.notify = nResp.data;
  if (aResp.ok && aResp.data) S.auth = aResp.data;
  if (fResp.ok) S.fleet = fResp.data ?? null;
  recomputeKeepProtected();
  renderKeepChip();
  renderFleet();
  renderFleetForm();
  updatePool();
}

/**
 * 算出真正受保护的账号集合。
 * 名字匹配的口径必须与 background 的 lib/keep.js 完全一致：
 * auth_username 或 label，去空白转小写后【精确】比对（不是子串，
 * 否则 'apex2' 会连带命中 'apex20'）。
 */
function recomputeKeepProtected() {
  const wanted = new Set(S.keepNames.map((n) => String(n).trim().toLowerCase()));
  const set = new Set(S.keepIds);
  if (wanted.size) {
    for (const c of S.credentials) {
      const u = String(c.auth_username ?? '').trim().toLowerCase();
      const l = String(c.label ?? '').trim().toLowerCase();
      if (wanted.has(u) || wanted.has(l)) set.add(c.id);
    }
  }
  S.keepProtected = set;
}

/** 是否只因为名字才受保护（图钉点不掉，得去面板改名单）。 */
function isKeptByNameOnly(id) {
  return S.keepProtected.has(id) && !S.keepIds.has(id);
}

function renderKeepChip() {
  const chip = $('keep-chip');
  const n = S.keepProtected.size;
  chip.hidden = false;
  $('keep-count').textContent = String(n);
  chip.style.opacity = n ? '1' : '.5';
  const names = [...S.keepProtected].map((id) => S.credById.get(id)?.label ?? `#${id}`);
  chip.title = n
    ? `保留账号（${n} 个）：${names.join('、')}\n全程在线，不参与任何批量操作与轮换`
    : '还没有保留账号。点这里设置，或在账号列表点行尾的图钉。';
}

async function refreshFleetBudget() {
  const reply = await send({cmd:'listFleetGroups'});
  if (!reply.ok || reply.data?.capacity?.error) throw Error(reply.error || reply.data?.capacity?.error || '无法更新名额');
  const id = new URL(location.href).searchParams.get('group') || 'default';
  const group = reply.data.groups.find(g=>g.id===id);
  globalThis.pfDesktopGroupBudget = {id, slots:group?.slots ?? null};
  if (S.user) S.user.max_sessions = reply.data.capacity.max;
  renderFleetForm();
}

/** 图钉切换保留账号。乐观更新，失败回滚。 */
async function toggleKeep(id) {
  // 按名字保护的号点图钉是无效的：刷新之后名字匹配又会把它拉回来。
  // 不明说的话用户会以为插件有鬼。
  if (isKeptByNameOnly(id)) {
    const cred = S.credById.get(id);
    toast(`「${cred?.label ?? id}」是按账号名保留的，要取消请到顶栏 🔒 面板里改名单`, 'warn');
    return;
  }
  const prev = S.keepIds;
  const next = new Set(prev);
  next.has(id) ? next.delete(id) : next.add(id);
  S.keepIds = next;
  recomputeKeepProtected();
  renderKeepChip();
  updatePool();
  renderFleetForm();
  const resp = await send({ cmd: 'setKeepIds', credentialIds: [...next] });
  if (!resp.ok) {
    S.keepIds = prev;
    recomputeKeepProtected();
    renderKeepChip();
    updatePool();
    renderFleetForm();
    toast(`设置保留账号失败：${resp.error}`);
  } else {
    await refreshFleetBudget().catch(error=>toast('保留设置已保存，名额刷新失败：'+error.message));
    document.dispatchEvent(new Event('pokefleet:keep-saved'));
  }
}


/* ---------------- 主/副大号独立方案（互动模式） ---------------- */

const ANCHOR_SLOTS = Object.freeze({
  primary: {
    label: '主大号', accountId: 'fleet-anchor-1', tasksId: 'fleet-anchor-primary-tasks',
    presetsId: 'fleet-anchor-primary-presets', sourceName: 'fleet-anchor-primary-src',
    fileId: 'anchor-primary-bundle-file', textId: 'anchor-primary-bundle-text',
    resultId: 'anchor-primary-bundle-result', errorId: 'anchor-primary-bundle-error',
    fileBtnId: 'btn-anchor-primary-bundle-file', clipBtnId: 'btn-anchor-primary-bundle-clip',
    clearBtnId: 'btn-anchor-primary-bundle-clear', importBtnId: 'btn-anchor-primary-bundle-import',
  },
  secondary: {
    label: '副大号', accountId: 'fleet-anchor-2', tasksId: 'fleet-anchor-secondary-tasks',
    presetsId: 'fleet-anchor-secondary-presets', sourceName: 'fleet-anchor-secondary-src',
    fileId: 'anchor-secondary-bundle-file', textId: 'anchor-secondary-bundle-text',
    resultId: 'anchor-secondary-bundle-result', errorId: 'anchor-secondary-bundle-error',
    fileBtnId: 'btn-anchor-secondary-bundle-file', clipBtnId: 'btn-anchor-secondary-bundle-clip',
    clearBtnId: 'btn-anchor-secondary-bundle-clear', importBtnId: 'btn-anchor-secondary-bundle-import',
  },
});

function anchorDef(slot) {
  const def = ANCHOR_SLOTS[slot];
  if (!def) throw new Error(`未知大号方案：${slot}`);
  return def;
}

/** 把 v1.4.1 的单套状态平滑迁移成主/副两套；旧行为是两台大号共用，因此两边各复制一份。 */
function normalizeAnchorBundleState(configs = S.anchorBundleConfigs, meta = S.anchorBundleMeta) {
  const nested = configs && typeof configs === 'object'
    && (Object.prototype.hasOwnProperty.call(configs, 'primary')
      || Object.prototype.hasOwnProperty.call(configs, 'secondary'));
  const oldConfigs = configs && typeof configs === 'object' ? configs : {};
  const oldMeta = meta && typeof meta === 'object' ? meta : null;
  S.anchorBundleConfigs = nested
    ? {
        primary: structuredClone(oldConfigs.primary ?? {}),
        secondary: structuredClone(oldConfigs.secondary ?? {}),
      }
    : { primary: structuredClone(oldConfigs), secondary: structuredClone(oldConfigs) };
  const nestedMeta = oldMeta && (Object.prototype.hasOwnProperty.call(oldMeta, 'primary')
    || Object.prototype.hasOwnProperty.call(oldMeta, 'secondary'));
  S.anchorBundleMeta = nestedMeta
    ? { primary: structuredClone(oldMeta.primary ?? null), secondary: structuredClone(oldMeta.secondary ?? null) }
    : { primary: structuredClone(oldMeta), secondary: structuredClone(oldMeta) };
}

function buildAnchorTaskGrid(slot) {
  const def = anchorDef(slot);
  const box = $(def.tasksId);
  if (box.children.length) return;
  const frag = document.createDocumentFragment();
  for (const [value, label] of TASK_TYPES) {
    const row = document.createElement('div');
    row.className = 'fleet-task-row';
    row.dataset.ataskRow = value;
    row.dataset.anchorSlot = slot;
    const lab = document.createElement('label');
    lab.className = 'cb-label';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = value;
    cb.dataset.atask = value;
    cb.dataset.anchorSlot = slot;
    lab.append(cb, document.createTextNode(label));
    const up = document.createElement('button');
    up.type = 'button'; up.className = 'btn tiny fleet-order-btn';
    up.dataset.moveAtask = 'up'; up.dataset.anchorSlot = slot; up.title = '提前启动'; up.textContent = '↑';
    const down = document.createElement('button');
    down.type = 'button'; down.className = 'btn tiny fleet-order-btn';
    down.dataset.moveAtask = 'down'; down.dataset.anchorSlot = slot; down.title = '延后启动'; down.textContent = '↓';
    row.append(lab, up, down);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

function anchorTaskOrder(slot) {
  return [...$(anchorDef(slot).tasksId).querySelectorAll('.fleet-task-row')]
    .filter((row) => row.querySelector('input')?.checked)
    .map((row) => row.dataset.ataskRow);
}

function anchorAllTaskOrder(slot) {
  return [...$(anchorDef(slot).tasksId).querySelectorAll('.fleet-task-row')]
    .map((row) => row.dataset.ataskRow);
}

function setAnchorTaskOrder(slot, order) {
  const box = $(anchorDef(slot).tasksId);
  const rows = new Map([...box.querySelectorAll('.fleet-task-row')].map((r) => [r.dataset.ataskRow, r]));
  for (const t of order ?? []) {
    const row = rows.get(t);
    if (row) { box.appendChild(row); rows.delete(t); }
  }
  for (const row of rows.values()) box.appendChild(row);
}

function moveAnchorTask(button) {
  const row = button.closest('.fleet-task-row');
  if (!row) return;
  const slot = row.dataset.anchorSlot;
  if (button.dataset.moveAtask === 'up' && row.previousElementSibling) {
    row.parentElement.insertBefore(row, row.previousElementSibling);
  } else if (button.dataset.moveAtask === 'down' && row.nextElementSibling) {
    row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  buildAnchorPresetRows(slot);
  saveFleetForm();
}

/** 大号 configSource='preset' 时，每个勾选的大号任务一行预设下拉。 */
function buildAnchorPresetRows(slot) {
  const def = anchorDef(slot);
  const box = $(def.presetsId);
  const src = document.querySelector(`input[name="${def.sourceName}"]:checked`)?.value ?? 'inherit';
  const kept = new Map();
  for (const sel of box.querySelectorAll('select[data-atask]')) kept.set(sel.dataset.atask, sel.value);
  box.innerHTML = '';
  if (src === 'bundle') {
    box.hidden = false;
    for (const task of anchorTaskOrder(slot)) {
      const row = document.createElement('div');
      row.className = 'dp-row';
      const label = document.createElement('span');
      label.className = 'muted';
      label.textContent = taskLabel(task);
      const state = document.createElement('span');
      const ready = Object.prototype.hasOwnProperty.call(S.anchorBundleConfigs[slot] ?? {}, task);
      state.className = ready ? 'ok-text' : 'err-text';
      state.textContent = ready ? `✓ 使用${def.label}独立 Bundle 配置` : `✗ ${def.label} Bundle 中没有这项配置`;
      row.append(label, state);
      box.appendChild(row);
    }
    return;
  }
  if (src !== 'preset') { box.hidden = true; return; }
  box.hidden = false;
  const labelOf = new Map(TASK_TYPES);
  for (const task of anchorTaskOrder(slot)) {
    const row = document.createElement('div');
    row.className = 'dp-row';
    const lab = document.createElement('span');
    lab.className = 'muted';
    lab.textContent = labelOf.get(task) ?? task;
    const sel = document.createElement('select');
    sel.dataset.atask = task;
    sel.dataset.anchorSlot = slot;
    const none = document.createElement('option');
    none.value = ''; none.textContent = '— 选择预设 —';
    sel.appendChild(none);
    for (const p of fleetPresetCatalog()) {
      if (p.taskType && p.taskType !== task) continue;
      const o = document.createElement('option');
      o.value = p.id; o.textContent = p.name;
      sel.appendChild(o);
    }
    const previous = kept.get(task);
    if (previous && [...sel.options].some((o) => o.value === previous)) sel.value = previous;
    row.append(lab, sel);
    box.appendChild(row);
  }
}

function renderAnchorBundleResult(slot) {
  const def = anchorDef(slot);
  const tasks = Object.keys(S.anchorBundleConfigs[slot] ?? {}).filter((task) => TASK_LABELS.has(task));
  $(def.resultId).textContent = tasks.length
    ? `${def.label}独立配置已保存 ${tasks.length} 项：${tasks.map(taskLabel).join(' → ')}`
    : '';
}

async function importAnchorBundle(slot) {
  const def = anchorDef(slot);
  const text = $(def.textId);
  const error = $(def.errorId);
  error.hidden = true;
  const raw = text.value.trim();
  if (!raw) {
    error.textContent = `请先粘贴或选择${def.label} Bundle JSON`;
    error.hidden = false;
    return;
  }
  const button = $(def.importBtnId);
  button.disabled = true;
  let entries;
  try {
    entries = parseBundleEntries(raw).filter((entry) => TASK_LABELS.has(entry.taskType));
  } catch (err) {
    button.disabled = false;
    error.textContent = `导入失败：${err.message}`;
    error.hidden = false;
    return;
  }
  button.disabled = false;
  if (!entries.length) {
    error.textContent = 'Bundle 中没有可用于大号方案的任务配置';
    error.hidden = false;
    return;
  }

  const configs = {};
  for (const entry of entries) configs[entry.taskType] = structuredClone(entry.config ?? null);
  S.anchorBundleConfigs[slot] = configs;
  S.anchorBundleMeta[slot] = { count: entries.length, importedAt: Date.now() };
  // 导入只负责保存 Bundle 配置。任务勾选、启动顺序和配置来源由用户决定，
  // 不能因为 Bundle 里包含某些任务就擅自修改独立方案。
  buildAnchorPresetRows(slot);
  renderAnchorBundleResult(slot);
  toast(`${def.label}已导入 ${Object.keys(configs).length} 项配置；任务勾选和顺序保持不变`, 'ok');
  saveFleetForm();
}

function bindAnchorBundle(slot) {
  const def = anchorDef(slot);
  const text = $(def.textId);
  const result = $(def.resultId);
  const error = $(def.errorId);
  $(def.fileBtnId).addEventListener('click', () => $(def.fileId).click());
  $(def.fileId).addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (file) {
      try {
        text.value = await file.text();
        result.textContent = `已载入 ${file.name}，点击「导入到大号方案」`;
        error.hidden = true;
      } catch (err) {
        error.textContent = `读取失败：${err.message}`;
        error.hidden = false;
      }
    }
    event.target.value = '';
  });
  $(def.clipBtnId).addEventListener('click', async () => {
    try {
      text.value = await navigator.clipboard.readText();
      result.textContent = '已从剪贴板载入，点击「导入到大号方案」';
      error.hidden = true;
    } catch {
      toast('无法读取剪贴板，请直接粘贴到文本框', 'warn');
    }
  });
  $(def.clearBtnId).addEventListener('click', () => {
    text.value = '';
    S.anchorBundleConfigs[slot] = {};
    S.anchorBundleMeta[slot] = null;
    const bundleRadio = document.querySelector(`input[name="${def.sourceName}"][value="bundle"]`);
    if (bundleRadio?.checked) {
      const inheritRadio = document.querySelector(`input[name="${def.sourceName}"][value="inherit"]`);
      if (inheritRadio) inheritRadio.checked = true;
    }
    result.textContent = '';
    error.hidden = true;
    buildAnchorPresetRows(slot);
    saveFleetForm();
  });
  $(def.importBtnId).addEventListener('click', () => importAnchorBundle(slot));
}

/* ---------------- 车头独立任务方案（车头模式） ---------------- */

function buildLeaderTaskGrid() {
  const box = $('fleet-leader-tasks');
  if (box.children.length) return;
  const frag = document.createDocumentFragment();
  for (const [value, label] of TASK_TYPES) {
    const row = document.createElement('div');
    row.className = 'fleet-task-row';
    row.dataset.ltaskRow = value;
    const lab = document.createElement('label');
    lab.className = 'cb-label';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = value;
    cb.dataset.ltask = value;
    lab.append(cb, document.createTextNode(label));
    const up = document.createElement('button');
    up.type = 'button'; up.className = 'btn tiny fleet-order-btn';
    up.dataset.moveLtask = 'up'; up.title = '提前启动'; up.textContent = '↑';
    const down = document.createElement('button');
    down.type = 'button'; down.className = 'btn tiny fleet-order-btn';
    down.dataset.moveLtask = 'down'; down.title = '延后启动'; down.textContent = '↓';
    row.append(lab, up, down);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

function leaderTaskOrder() {
  return [...$('fleet-leader-tasks').querySelectorAll('.fleet-task-row')]
    .filter((row) => row.querySelector('input')?.checked)
    .map((row) => row.dataset.ltaskRow);
}

function leaderAllTaskOrder() {
  return [...$('fleet-leader-tasks').querySelectorAll('.fleet-task-row')]
    .map((row) => row.dataset.ltaskRow);
}

function setLeaderTaskOrder(order) {
  const box = $('fleet-leader-tasks');
  const rows = new Map([...box.querySelectorAll('.fleet-task-row')]
    .map((row) => [row.dataset.ltaskRow, row]));
  for (const task of order ?? []) {
    const row = rows.get(task);
    if (row) { box.appendChild(row); rows.delete(task); }
  }
  for (const row of rows.values()) box.appendChild(row);
}

function moveLeaderTask(button) {
  const row = button.closest('.fleet-task-row');
  if (!row) return;
  if (button.dataset.moveLtask === 'up' && row.previousElementSibling) {
    row.parentElement.insertBefore(row, row.previousElementSibling);
  } else if (button.dataset.moveLtask === 'down' && row.nextElementSibling) {
    row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  buildLeaderPresetRows();
  saveFleetForm();
}

function leaderCfgSource() {
  return document.querySelector('input[name="fleet-leader-src"]:checked')?.value ?? 'inherit';
}

function buildLeaderPresetRows() {
  const box = $('fleet-leader-presets');
  const source = leaderCfgSource();
  const kept = new Map();
  for (const select of box.querySelectorAll('select[data-ltask]')) {
    kept.set(select.dataset.ltask, select.value);
  }
  box.innerHTML = '';
  if (source === 'bundle') {
    box.hidden = false;
    for (const task of leaderTaskOrder()) {
      const row = document.createElement('div');
      row.className = 'dp-row';
      const label = document.createElement('span');
      label.className = 'muted';
      label.textContent = taskLabel(task);
      const state = document.createElement('span');
      const ready = Object.prototype.hasOwnProperty.call(S.leaderBundleConfigs ?? {}, task);
      state.className = ready ? 'ok-text' : 'err-text';
      state.textContent = ready ? '✓ 使用车头独立 Bundle 配置' : '✗ 车头 Bundle 中没有这项配置';
      row.append(label, state);
      box.appendChild(row);
    }
    return;
  }
  if (source !== 'preset') { box.hidden = true; return; }
  box.hidden = false;
  for (const task of leaderTaskOrder()) {
    const row = document.createElement('div');
    row.className = 'dp-row';
    const label = document.createElement('span');
    label.className = 'muted';
    label.textContent = taskLabel(task);
    const select = document.createElement('select');
    select.dataset.ltask = task;
    const none = document.createElement('option');
    none.value = ''; none.textContent = '— 选择预设 —';
    select.appendChild(none);
    for (const preset of fleetPresetCatalog()) {
      if (preset.taskType && preset.taskType !== task) continue;
      const option = document.createElement('option');
      option.value = preset.id; option.textContent = preset.name;
      select.appendChild(option);
    }
    const previous = kept.get(task);
    if (previous && [...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    }
    row.append(label, select);
    box.appendChild(row);
  }
}

function renderLeaderTaskBox() {
  const on = $('fleet-leader-own').checked;
  $('fleet-leader-task-box').hidden = !on;
  if (!on) return;
  buildLeaderTaskGrid();
  buildLeaderPresetRows();
  renderLeaderBundleResult();
  renderSoloBundleResult();
}

function renderLeaderBundleResult() {
  const tasks = Object.keys(S.leaderBundleConfigs ?? {}).filter((task) => TASK_LABELS.has(task));
  $('leader-bundle-result').textContent = tasks.length
    ? `车头独立配置已保存 ${tasks.length} 项：${tasks.map(taskLabel).join(' → ')}`
    : '尚未导入车头独立配置';
}

async function importLeaderBundle() {
  const text = $('leader-bundle-text');
  const error = $('leader-bundle-error');
  const button = $('btn-leader-bundle-import');
  error.hidden = true;
  const raw = text.value.trim();
  if (!raw) {
    error.textContent = '请先粘贴或选择车头 Bundle JSON';
    error.hidden = false;
    return;
  }
  button.disabled = true;
  let entries;
  try {
    entries = parseBundleEntries(raw).filter((entry) => TASK_LABELS.has(entry.taskType));
  } catch (err) {
    button.disabled = false;
    error.textContent = `导入失败：${err.message}`;
    error.hidden = false;
    return;
  }
  button.disabled = false;
  if (!entries.length) {
    error.textContent = 'Bundle 中没有可用于车头的任务配置';
    error.hidden = false;
    return;
  }
  const configs = {};
  for (const entry of entries) configs[entry.taskType] = structuredClone(entry.config ?? null);
  S.leaderBundleConfigs = configs;
  S.leaderBundleMeta = { count: entries.length, importedAt: Date.now() };
  // 与主/副大号一致：导入只保存配置，不自动勾任务、不改变顺序、不切换来源。
  buildLeaderPresetRows();
  renderLeaderBundleResult();
  toast(`车头已导入 ${Object.keys(configs).length} 项配置；任务勾选和顺序保持不变`, 'ok');
  saveFleetForm();
}

function bindLeaderBundle() {
  const text = $('leader-bundle-text');
  const result = $('leader-bundle-result');
  const error = $('leader-bundle-error');
  $('btn-leader-bundle-file').addEventListener('click', () => $('leader-bundle-file').click());
  $('leader-bundle-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (file) {
      try {
        text.value = await file.text();
        result.textContent = `已载入 ${file.name}，点击「导入到车头」`;
        error.hidden = true;
      } catch (err) {
        error.textContent = `读取失败：${err.message}`;
        error.hidden = false;
      }
    }
    event.target.value = '';
  });
  $('btn-leader-bundle-clip').addEventListener('click', async () => {
    try {
      text.value = await navigator.clipboard.readText();
      result.textContent = '已从剪贴板载入，点击「导入到车头」';
      error.hidden = true;
    } catch {
      toast('无法读取剪贴板，请直接粘贴到文本框', 'warn');
    }
  });
  $('btn-leader-bundle-clear').addEventListener('click', () => {
    text.value = '';
    S.leaderBundleConfigs = {};
    S.leaderBundleMeta = null;
    const bundleRadio = document.querySelector('input[name="fleet-leader-src"][value="bundle"]');
    if (bundleRadio?.checked) {
      const inheritRadio = document.querySelector('input[name="fleet-leader-src"][value="inherit"]');
      if (inheritRadio) inheritRadio.checked = true;
    }
    error.hidden = true;
    buildLeaderPresetRows();
    renderLeaderBundleResult();
    saveFleetForm();
  });
  $('btn-leader-bundle-import').addEventListener('click', importLeaderBundle);
  renderLeaderBundleResult();
}

function collectLeaderCfg(tether) {
  const empty = {
    leaderPlanEnabled: false,
    leaderTaskTypes: [],
    leaderConfigSource: 'inherit',
    leaderPresetIds: {},
    leaderBundleEnabled: false,
    leaderBundleConfigs: structuredClone(S.leaderBundleConfigs ?? {}),
  };
  const enabled = $('fleet-leader-own').checked;
  if (!enabled || !tether) return empty;
  const taskTypes = leaderTaskOrder();
  if (!taskTypes.length) throw new Error('已开启「车头独立任务方案」，请至少手动勾选一个车头任务');
  const source = leaderCfgSource();
  const presetIds = {};
  if (source === 'preset') {
    for (const task of taskTypes) {
      const select = document.querySelector(`#fleet-leader-presets select[data-ltask="${task}"]`);
      if (!select?.value) throw new Error(`车头任务「${taskLabel(task)}」未选择预设`);
      presetIds[task] = select.value;
    }
  }
  if (source === 'bundle') {
    const missing = taskTypes.filter(
      (task) => !Object.prototype.hasOwnProperty.call(S.leaderBundleConfigs ?? {}, task),
    );
    if (missing.length) {
      throw new Error(`车头独立 Bundle 缺少配置：${missing.map(taskLabel).join('、')}；请重新导入或取消这些任务`);
    }
  }
  return {
    leaderPlanEnabled: true,
    leaderTaskTypes: taskTypes,
    leaderConfigSource: source,
    leaderPresetIds: presetIds,
    // 保留 v1.7.4 字段，旧后台或旧运行快照仍能理解 Bundle 方案。
    leaderBundleEnabled: source === 'bundle',
    leaderBundleConfigs: structuredClone(S.leaderBundleConfigs ?? {}),
  };
}

function collectAnchorPlan(slot, localOnly = false) {
  const def = anchorDef(slot);
  const credentialId = +$(def.accountId).value;
  if (!Number.isFinite(credentialId) || credentialId <= 0) return null;
  const shared = !localOnly && rolePresetControls?.selection(slot);
  if (shared) return { slot, role: slot, credentialId, ...shared };
  const taskTypes = anchorTaskOrder(slot);
  if (!taskTypes.length) throw new Error(`${def.label}已启用，请至少手动勾选一个任务`);
  const src = document.querySelector(`input[name="${def.sourceName}"]:checked`)?.value ?? 'inherit';
  const anchorPresetIds = {};
  for (const sel of $(def.presetsId).querySelectorAll('select[data-atask]')) {
    if (sel.value) anchorPresetIds[sel.dataset.atask] = sel.value;
  }
  const anchorBundleConfigs = {};
  if (src === 'bundle') {
    const missing = taskTypes.filter(
      (task) => !Object.prototype.hasOwnProperty.call(S.anchorBundleConfigs[slot] ?? {}, task),
    );
    if (missing.length) {
      throw new Error(`${def.label}独立 Bundle 缺少配置：${missing.map(taskLabel).join('、')}；请重新导入或取消这些任务`);
    }
    for (const task of taskTypes) {
      anchorBundleConfigs[task] = structuredClone(S.anchorBundleConfigs[slot][task]);
    }
  }
  return {
    slot, role: slot, label: def.label, credentialId, taskTypes,
    configSource: src, presetIds: anchorPresetIds, bundleConfigs: anchorBundleConfigs,
  };
}

function collectAnchorCfg() {
  const empty = {
    anchorPlans: [], anchorTaskTypes: [], anchorConfigSource: 'inherit',
    anchorPresetIds: {}, anchorBundleConfigs: {},
  };
  if (!$('fleet-anchor-own').checked) return empty;
  // Do not pass map's index as collectAnchorPlan's localOnly argument:
  // index 1 silently discarded the secondary account's selected preset.
  const anchorPlans = Object.keys(ANCHOR_SLOTS).map(slot => collectAnchorPlan(slot)).filter(Boolean);
  if (!anchorPlans.length) throw new Error('已开启「大号独立任务方案」，但还没有选择主大号或副大号');
  if (new Set(anchorPlans.map((p) => p.credentialId)).size !== anchorPlans.length) {
    throw new Error('主大号和副大号不能选择同一个账号');
  }
  // 保留旧字段便于读取旧版运行快照；v1.4.2 引擎实际按 anchorPlans 分别派发。
  const first = anchorPlans[0];
  return {
    anchorPlans,
    anchorTaskTypes: first.taskTypes,
    anchorConfigSource: first.configSource,
    anchorPresetIds: first.presetIds,
    anchorBundleConfigs: first.bundleConfigs,
  };
}

/* ---------------- 坐标轮换 ---------------- */

let coordinateRoutes;

function collectCoordCfg() {
  const on = $('fleet-coord-on').checked;
  if (!on) return { coordEnabled: false, coordPoints: [], coordMode: 'per_batch', coordScan: true };
  const parsed = parseCoordPoints($('fleet-coord-points').value);
  const error = coordinateInputError(parsed);
  if (error) throw new Error(error);
  const points = parsed.points;
  const concurrency = Number($('fleet-coord-concurrency').value);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('坐标并发账号数请填大于 0 的整数');
  const dwell = secToMs($('fleet-coord-dwell').value);
  if (!Number.isFinite(dwell) || dwell < 100 || dwell > 600000) throw new Error('坐标停留时间请填 0.1 到 600 秒');
  return {
    coordEnabled: true,
    coordRouteName:$('fleet-coord-picker').selectedOptions[0]?.textContent||'当前任务坐标',
    coordResearcher: $('fleet-stop-researcher').checked,
    coordPoints: points,
    coordMode: document.querySelector('input[name="fleet-coord-mode"]:checked')?.value ?? 'tour',
    coordOrder: document.querySelector('input[name="fleet-coord-order"]:checked')?.value ?? 'by_account',
    coordConcurrency: concurrency,
    coordDwellMs: dwell,
    coordScan: $('fleet-coord-scan').checked,
  };
}

function renderCoordHint() {
  const box = $('fleet-coord-box');
  box.hidden = !$('fleet-coord-on').checked;
  coordinateRoutes?.syncSelection();
  if (box.hidden) return;
  const parsed = parseCoordPoints($('fleet-coord-points').value);
  const { points, bad } = parsed;
  $('fleet-coord-count').textContent = points.length + ' 站';
  const hint = $('fleet-coord-hint');
  hint.textContent = bad.length ? coordinateInputError(parsed) : points.length
    ? '首站 · ' + (points[0].name || points[0].lat + ', ' + points[0].lon)
    : '每行一个坐标，支持逗号或制表符分隔。';
  hint.classList.toggle('route-error', bad.length > 0);
  $('fleet-coord-points').setAttribute('aria-invalid', String(bad.length > 0));

  // 巡游模式很花时间，先把账算给用户看，别等跑起来才发现一批要一小时
  const mode = document.querySelector('input[name="fleet-coord-mode"]:checked')?.value ?? 'tour';
  $('fleet-coord-order-row').hidden = mode !== 'tour';
  const dwellSec = Math.max(0.1, Number($('fleet-coord-dwell').value) || 10);
  const auto = $('fleet-auto-size').checked;
  // 自动模式的输入框已经由 renderFleetForm 写入“扣完保留号/大号/预留位后的实际批量”，
  // ETA 必须沿用它，不能再拿会话上限冒充本批账号数。
  const shownBatch = Number($('fleet-batch-size').value);
  const nAcc = auto
    ? Math.max(0, Number.isFinite(shownBatch) ? shownBatch : 0)
    : Math.max(1, Number.isFinite(shownBatch) ? shownBatch : 1);
  const stops = mode === 'tour' ? nAcc * points.length : nAcc;
  const concurrent=Math.max(1,Math.min(nAcc,Number($('fleet-coord-concurrency').value)||1));
  const totalSec = stops * (dwellSec + 0.8) / concurrent;
  const eta = $('fleet-coord-eta');
  if (!points.length || bad.length || !nAcc) { eta.textContent = ''; return; }
  const mm = Math.floor(totalSec / 60);
  eta.textContent = `每批 ${stops} 站，约 ${mm >= 1 ? `${mm} 分 ${Math.round(totalSec % 60)} 秒` : `${Math.round(totalSec)} 秒`}`;
  eta.className = totalSec > 1800 ? 'warn' : 'muted';
}

function renderAnchorTaskBox() {
  const on = $('fleet-anchor-own').checked;
  $('fleet-anchor-task-box').hidden = !on;
  if (!on) return;
  for (const slot of Object.keys(ANCHOR_SLOTS)) {
    buildAnchorTaskGrid(slot);
    buildAnchorPresetRows(slot);
    renderAnchorBundleResult(slot);
  }
}



/** 秒（可含小数）→ 毫秒。取整避免 0.1*1000 = 100.00000000000001 这种浮点毛刺。 */
function secToMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000);
}



/* ================= 小号互动模式（独立小号） ================= */

/**
 * 独立小号：批内挑出几个号，不编队、不当车头、跑自己的任务，而且最后启动。
 *
 * 和「车头独立任务方案」是两回事：
 *   车头独立 = 让选出来的那个车头跑一套自己的任务
 *   独立小号 = 让一个**绝不当车头**的号自己跑一套
 * 之前的实现把独立那个号选成了车头，正好反了。
 */
function buildSoloTaskGrid() {
  const box = $('fleet-solo-tasks');
  if (box.children.length) return;
  const frag = document.createDocumentFragment();
  for (const [value, label] of TASK_TYPES) {
    const row = document.createElement('div');
    row.className = 'fleet-task-row';
    row.dataset.soloRow = value;
    const lab = document.createElement('label');
    lab.className = 'cb-label';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.value = value; cb.dataset.solotask = value;
    lab.append(cb, document.createTextNode(label));
    const up = document.createElement('button');
    up.type = 'button'; up.className = 'btn tiny fleet-order-btn';
    up.dataset.moveSolo = 'up'; up.title = '提前启动'; up.textContent = '↑';
    const down = document.createElement('button');
    down.type = 'button'; down.className = 'btn tiny fleet-order-btn';
    down.dataset.moveSolo = 'down'; down.title = '延后启动'; down.textContent = '↓';
    row.append(lab, up, down);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

/** 全部行的顺序（含没勾的），用于还原用户排过的顺序。 */
function soloAllTaskOrder() {
  return [...$('fleet-solo-tasks').querySelectorAll('.fleet-task-row')].map((r) => r.dataset.soloRow);
}

function setSoloTaskOrder(order) {
  const box = $('fleet-solo-tasks');
  const rows = new Map([...box.querySelectorAll('.fleet-task-row')].map((r) => [r.dataset.soloRow, r]));
  for (const t of order ?? []) {
    const row = rows.get(t);
    if (row) { box.appendChild(row); rows.delete(t); }
  }
  for (const row of rows.values()) box.appendChild(row);
}

function soloTaskOrder() {
  return [...$('fleet-solo-tasks').querySelectorAll('.fleet-task-row')]
    .filter((row) => row.querySelector('input')?.checked)
    .map((row) => row.dataset.soloRow);
}

function moveSoloTask(btn) {
  const row = btn.closest('.fleet-task-row');
  if (!row) return;
  if (btn.dataset.moveSolo === 'up' && row.previousElementSibling) {
    row.parentElement.insertBefore(row, row.previousElementSibling);
  } else if (btn.dataset.moveSolo === 'down' && row.nextElementSibling) {
    row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  buildSoloPresetRows();
  saveFleetForm();
}

let pendingSoloPresetIds = {};
function buildSoloPresetRows() {
  const box = $('fleet-solo-presets');
  const src = document.querySelector('input[name="fleet-solo-src"]:checked')?.value ?? 'inherit';
  const kept = new Map([...box.querySelectorAll('select[data-solotask]')].map(sel => [sel.dataset.solotask,sel.value]));
  box.innerHTML = '';
  if (src !== 'preset') { box.hidden = true; return; }
  box.hidden = false;
  for (const task of soloTaskOrder()) {
    const row = document.createElement('div');
    row.className = 'dp-row';
    const lab = document.createElement('span');
    lab.className = 'muted';
    lab.textContent = taskLabel(task);
    const sel = document.createElement('select');
    sel.dataset.solotask = task;
    const none = document.createElement('option');
    none.value = ''; none.textContent = '— 选择预设 —';
    sel.appendChild(none);
    for (const pr of fleetPresetCatalog()) {
      if (pr.taskType && pr.taskType !== task) continue;
      const o = document.createElement('option');
      o.value = pr.id; o.textContent = pr.name;
      sel.appendChild(o);
    }
    const desired = kept.get(task) ?? pendingSoloPresetIds[task];
    if (desired) {
      if (![...sel.options].some(o => o.value === desired)) sel.append(new Option('预设尚未载入或已删除', desired));
      sel.value = desired;
    }
    sel.addEventListener('change', () => { pendingSoloPresetIds[task] = sel.value; saveFleetForm(); });
    row.append(lab, sel);
    box.appendChild(row);
  }
}

/** 界面上用「第 N 个账号」，内部要转成 credential_id。 */
function soloIdsFromIndexInput() {
  const raw = $('fleet-solo-ids').value;
  const list = S.credentials ?? [];   // S.credentials 已按「标签 + ID」稳定排序，序号即下标+1
  const out = [];
  const bad = [];
  for (const seg of String(raw).split(/[,，\s]+/)) {
    const t = seg.trim().replace(/^#/, '');
    if (!t) continue;
    const n = Number(t);
    if (!Number.isInteger(n) || n < 1 || n > list.length) { bad.push(t); continue; }
    const c = list[n - 1];
    if (c) out.push(c.id);
  }
  return { ids: [...new Set(out)], bad };
}

function collectSoloCfg(localOnly = false) {
  if (!$('fleet-solo-on').checked) {
    return { soloEnabled: false, soloIds: [], soloCount: 0, soloTaskTypes: [], soloConfigSource: 'inherit', soloPresetIds: {} };
  }
  const pick = document.querySelector('input[name="fleet-solo-pick"]:checked')?.value ?? 'count';
  let soloIds = [];
  let soloCount = 0;
  if (pick === 'ids') {
    const { ids, bad } = soloIdsFromIndexInput();
    if (bad.length) throw new Error(`独立小号序号无法识别：${bad.slice(0, 4).join('、')}`);
    if (!ids.length) throw new Error('已开启小号互动模式并选择「指定账号」，但没填有效序号');
    soloIds = ids;
  } else {
    soloCount = Math.max(1, +$('fleet-solo-count').value || 1);
  }
  const shared = !localOnly && rolePresetControls?.selection('solo');
  if (shared) return { soloEnabled:true, soloIds, soloCount, soloTaskTypes:shared.taskTypes, soloConfigSource:'bundle', soloPresetIds:{}, soloBundleConfigs:shared.bundleConfigs, soloRolePresetRef:shared.rolePresetRef };
  const soloPresetIds = {};
  for (const sel of document.querySelectorAll('#fleet-solo-presets select[data-solotask]')) {
    if (sel.value) soloPresetIds[sel.dataset.solotask] = sel.value;
  }
  const src = document.querySelector('input[name="fleet-solo-src"]:checked')?.value ?? 'inherit';
  const tasks = soloTaskOrder();
  if (src === 'preset') {
    for (const t of tasks) {
      if (!soloPresetIds[t]) throw new Error(`独立小号任务「${taskLabel(t)}」未选择预设`);
    }
  }
  if (src === 'bundle') {
    const missing = tasks.filter((t) => !Object.prototype.hasOwnProperty.call(S.soloBundleConfigs ?? {}, t));
    if (missing.length) {
      throw new Error(`独立小号 Bundle 缺少配置：${missing.map(taskLabel).join('、')}；请重新导入或取消这些任务`);
    }
  }
  return {
    soloEnabled: true,
    soloIds,
    soloCount,
    soloTaskTypes: tasks,
    soloConfigSource: src,
    soloPresetIds,
    soloBundleConfigs: structuredClone(S.soloBundleConfigs ?? {}),
  };
}

function renderSoloBox() {
  const on = $('fleet-solo-on').checked;
  $('fleet-solo-box').hidden = !on;
  if (!on) {
    const w = $('fleet-leader-plan-wrap');
    if (w) w.hidden = false;   // 关掉小号互动就把车头独立方案放回来
    return;
  }
  // 小号互动模式打开时，"车头独立方案"整块隐藏并强制关闭。
  //
  // 因为在这个模式下语义已经很清楚了：这一批就是两组，
  //   第一组（含车头）用通用方案，第二组（独立小号）用独立方案。
  // 车头模式下本来就只有车头会被派任务，所以"给那 19 个的方案"
  // 就是通用方案本身 —— 再多一个"车头独立方案"只会让人不知道该配哪个。
  const wrap = $('fleet-leader-plan-wrap');
  if (wrap) wrap.hidden = true;
  const leaderOwn = $('fleet-leader-own');
  if (leaderOwn?.checked) {
    leaderOwn.checked = false;
    renderLeaderTaskBox();
  }
  buildSoloTaskGrid();
  buildSoloPresetRows();
  const pick = document.querySelector('input[name="fleet-solo-pick"]:checked')?.value ?? 'count';
  $('fleet-solo-ids-row').hidden = pick !== 'ids';

  const hint = $('fleet-solo-hint');
  const parts = [];
  const batch = $('fleet-auto-size').checked ? null : Math.max(1, +$('fleet-batch-size').value || 20);
  if (pick === 'ids') {
    const { ids, bad } = soloIdsFromIndexInput();
    parts.push(`指定 ${ids.length} 个独立小号`);
    if (bad.length) parts.push(`⚠ ${bad.length} 个序号无法识别`);
  } else {
    const n = Math.max(1, +$('fleet-solo-count').value || 1);
    parts.push(batch
      ? `每批 ${batch} 个号中，前 ${n} 个独立，其余 ${batch - n} 个正常编队（其中 1 个当车头）`
      : `每批取前 ${n} 个当独立小号`);
  }
  const t = soloTaskOrder();
  parts.push(t.length ? `独立小号跑：${t.map(taskLabel).join(' → ')}` : '独立小号沿用上方通用任务');
  hint.textContent = parts.join(' · ');
  hint.className = /⚠/.test(hint.textContent) ? 'warn' : 'muted';
}


/* ---- 独立小号 Bundle ---- */

function renderSoloBundleResult() {
  const tasks = Object.keys(S.soloBundleConfigs ?? {}).filter((t) => TASK_LABELS.has(t));
  const el = $('solo-bundle-result');
  if (!el) return;
  el.textContent = tasks.length
    ? `独立小号已保存 ${tasks.length} 项：${tasks.map(taskLabel).join(' → ')}`
    : '还没有导入独立小号 Bundle';
}

async function importSoloBundle() {
  const text = $('solo-bundle-text');
  const error = $('solo-bundle-error');
  const button = $('btn-solo-bundle-import');
  error.hidden = true;
  const raw = text.value.trim();
  if (!raw) { error.textContent = '请先粘贴或选择独立小号 Bundle JSON'; error.hidden = false; return; }
  button.disabled = true;
  let entries;
  try {
    entries = parseBundleEntries(raw).filter((e) => TASK_LABELS.has(e.taskType));
  } catch (err) {
    button.disabled = false;
    error.textContent = `导入失败：${err.message}`;
    error.hidden = false;
    return;
  }
  button.disabled = false;
  if (!entries.length) { error.textContent = 'Bundle 中没有可用的任务配置'; error.hidden = false; return; }
  const configs = {};
  for (const e of entries) configs[e.taskType] = structuredClone(e.config ?? null);
  // 与车头/大号一致：导入只保存配置，不自动勾任务、不改顺序、不切来源。
  // 这样你可以先导一份完整 Bundle，再挑其中几项真正要跑。
  S.soloBundleConfigs = configs;
  S.soloBundleMeta = { count: entries.length, importedAt: Date.now() };
  buildSoloPresetRows();
  renderSoloBundleResult();
  renderSoloBox();
  toast(`独立小号已导入 ${Object.keys(configs).length} 项配置；任务勾选和顺序保持不变`, 'ok');
  saveFleetForm();
}

function bindSoloBundle() {
  const text = $('solo-bundle-text');
  const result = $('solo-bundle-result');
  const error = $('solo-bundle-error');
  $('btn-solo-bundle-file').addEventListener('click', () => $('solo-bundle-file').click());
  $('solo-bundle-file').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (file) {
      try {
        text.value = await file.text();
        result.textContent = `已载入 ${file.name}，点击「导入到独立小号」`;
        error.hidden = true;
      } catch (err) { error.textContent = `读取失败：${err.message}`; error.hidden = false; }
    }
    ev.target.value = '';
  });
  $('btn-solo-bundle-clip').addEventListener('click', async () => {
    try {
      text.value = await navigator.clipboard.readText();
      result.textContent = '已从剪贴板载入，点击「导入到独立小号」';
      error.hidden = true;
    } catch { error.textContent = '读取剪贴板失败，请手动粘贴'; error.hidden = false; }
  });
  $('btn-solo-bundle-clear').addEventListener('click', () => {
    text.value = '';
    S.soloBundleConfigs = {};
    S.soloBundleMeta = null;
    error.hidden = true;
    buildSoloPresetRows();
    renderSoloBundleResult();
    renderSoloBox();
    saveFleetForm();
  });
  $('btn-solo-bundle-import').addEventListener('click', importSoloBundle);
}

function bindSolo() {
  bindSoloBundle();
  $('fleet-solo-on').addEventListener('change', () => { renderSoloBox(); saveFleetForm(); });
  $('fleet-solo-count').addEventListener('input', () => { renderSoloBox(); saveFleetForm(); });
  $('fleet-solo-ids').addEventListener('input', () => { renderSoloBox(); saveFleetForm(); });
  $('fleet-solo-tasks').addEventListener('change', () => { buildSoloPresetRows(); renderSoloBox(); saveFleetForm(); });
  $('fleet-solo-tasks').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-move-solo], [data-moveSolo]');
    if (btn?.dataset.moveSolo) moveSoloTask(btn);
  });
  for (const r of document.querySelectorAll('input[name="fleet-solo-pick"], input[name="fleet-solo-src"]')) {
    r.addEventListener('change', () => { buildSoloPresetRows(); renderSoloBox(); saveFleetForm(); });
  }
}


/* ================= 批次失败后的处理 ================= */

function collectOnFailCfg() {
  return {
    onBatchFailure: document.querySelector('input[name="fleet-onfail"]:checked')?.value ?? 'halt',
    batchAttempts: Math.max(1, Math.min(10, +$('fleet-batch-attempts').value || 3)),
  };
}

function renderOnFailHint() {
  const mode = document.querySelector('input[name="fleet-onfail"]:checked')?.value ?? 'halt';
  const n = Math.max(1, +$('fleet-batch-attempts').value || 3);
  const el = $('fleet-onfail-hint');
  if (!el) return;
  el.textContent = mode === 'skip'
    ? `同一批整体重做 ${n} 次仍不完整 → 清场后跳过这批，继续跑后面的；被跳过的号会在轮换结束时统一列出来。`
    : `同一批整体重做 ${n} 次仍不完整 → 清场后停下等你处理，不会推进下一批。`;
  el.className = mode === 'skip' ? 'muted' : 'warn';
}

function bindOnFail() {
  for (const r of document.querySelectorAll('input[name="fleet-onfail"]')) {
    r.addEventListener('change', () => { renderOnFailHint(); saveFleetForm(); });
  }
  $('fleet-batch-attempts').addEventListener('input', () => { renderOnFailHint(); saveFleetForm(); });
  renderOnFailHint();
  renderPresetPageHint();
  renderSpecialResearchHint();
}


/* ================= v1.8.3 新增 ================= */

/** 共生每页可以指定自己的预设配置页 —— 之前"载入配置页"是覆盖语义，多页没法各用一套。 */
/** 每个账号最多试几次。加号失败率高，一次不成就判死太浪费。 */
function importAttempts() {
  return Math.max(1, Math.min(10, +$('import-attempts').value || 3));
}

function collectPresetPageCfg() {
  const id=$('fleet-preset-page').value||pendingFleetPresetPageId||'';
  if(id&&!(S.presetPages||[]).some(p=>p.id===id))throw Error('所选预设库已不存在，请重新选择后保存方案');
  return { presetPageId:id };
}

/**
 * 轮换页的「预设配置页」下拉。
 * 名字不能叫 renderPresetPageSelect —— 预设页已经有一个同名函数了（渲染
 * #preset-page-select）。ES module 里重复声明是**语法错误**，整个文件解析失败、
 * 一行都不执行，界面就永远停在"正在载入状态…"。
 */
// popup 启动时「表单恢复」与「预设页列表加载」是并行的。表单可能先恢复，
// 此时 option 尚不存在；把期望值暂存，列表一到就补回，不能再次丢失。
let pendingFleetPresetPageId = '';

function renderFleetPresetPageSelect(preferredId = undefined) {
  const sel = $('fleet-preset-page');
  if (!sel) return;
  if (preferredId !== undefined) pendingFleetPresetPageId = String(preferredId || '');
  const desired = pendingFleetPresetPageId || sel.value;
  sel.innerHTML = '<option value="">— 用当前生效的那套 —</option>';
  for (const pg of S.presetPages ?? []) {
    const o = document.createElement('option');
    o.value = pg.id;
    o.textContent = `${pg.name}（${pg.presetCount ?? 0} 个预设）`;
    sel.appendChild(o);
  }
  if (desired && (S.presetPages ?? []).some((p) => String(p.id) === desired)) {
    sel.value = desired;
    pendingFleetPresetPageId = '';
  } else if (desired) {
    pendingFleetPresetPageId = desired;
  }
  renderPresetPageHint();
}

/** Special Research 现在可以单独跑，界面上要说清楚它会做什么。 */
function renderSpecialResearchHint() {
  const el = $('fleet-sr-hint');
  if (!el) return;
  const on = $('fleet-special-research')?.checked;
  if (!on) { el.textContent = ''; return; }
  let tasks = [];
  try { tasks = fleetCheckedTasks(); } catch { tasks = []; }
  const coord = $('fleet-coord-on')?.checked;
  const retrySec = Math.max(0, Number($('fleet-special-research-retry-sec')?.value) || 0);
  const focusGapSec = Math.max(0, Number($('fleet-special-research-focus-gap-sec')?.value) || 0);
  el.textContent = (!tasks.length && !coord)
    ? `· 单独运行；切号间隔 ${focusGapSec}s，暂未选上时等待 ${retrySec}s 回头补查`
    : `· 派任务前执行；切号间隔 ${focusGapSec}s，暂未选上时等待 ${retrySec}s 回头补查`;
  el.className = 'muted';
}

function renderPresetPageHint() {
  const el = $('fleet-preset-page-hint');
  if (!el) return;
  const id = $('fleet-preset-page').value || pendingFleetPresetPageId;
  if (!id) {
    el.textContent = '共生多页时建议各选各的，否则都读同一套';
    el.className = 'muted';
    return;
  }
  const pg = (S.presetPages ?? []).find((p) => p.id === id);
  el.textContent = pg ? `这一页固定用「${pg.name}」，不受"当前载入"影响` : '⚠ 该配置页已被删除';
  el.className = pg ? 'muted' : 'warn';
}

/**
 * 当前轮换/共生页真正可用的预设目录。
 * 选了命名配置页就只看那一页；没有选时才沿用当前全局预设库。
 */
function fleetPresetCatalog() {
  const id = $('fleet-preset-page')?.value || pendingFleetPresetPageId;
  if (!id) return S.presets ?? [];
  const page = (S.presetPages ?? []).find((item) => String(item.id) === String(id));
  return Array.isArray(page?.presets) ? page.presets : [];
}

function rebuildFleetRolePresetRows() {
  buildFleetPresetRows();
  buildLeaderPresetRows();
  buildSoloPresetRows();
  for (const slot of Object.keys(ANCHOR_SLOTS)) buildAnchorPresetRows(slot);
}

/* ---- 账号名对照（LPM ↔ Pokemon GO） ---- */

let profileTimer = null;

async function refreshProfilePanel() {
  const r = await send({ cmd: 'getProfileStatus' });
  if (!r.ok) { $('profile-stat').textContent = `读取进度失败：${r.error}`; return; }
  const d = r.data;
  const pct = d.total ? Math.round(d.scanned / d.total * 100) : 0;
  $('profile-bar').style.width = `${pct}%`;
  $('profile-stat').textContent = d.runningJobId
    ? `扫描中… ${d.scanned}/${d.total}（${pct}%），已查到名字 ${d.filled} 个`
    : d.scanned
      ? `已扫 ${d.scanned}/${d.total}（${pct}%），还剩 ${d.remaining} 个；查到名字 ${d.filled} 个`
      : `还没开始。共 ${d.total} 个账号`;

  const running = Boolean(d.runningJobId);
  $('profile-stop').hidden = !running;
  $('profile-start').hidden = running;
  $('profile-start').textContent = d.scanned ? `继续扫描（剩 ${d.remaining} 个）` : '开始扫描';
  $('profile-start').disabled = d.remaining === 0;
  $('profile-download').disabled = d.scanned === 0;
  $('profile-restart').disabled = running;
  $('profile-clear').disabled = false;   // 清除永远可用 —— 这是卡住时的退路

  // 跑着的时候自动刷新，停了就别空转
  clearInterval(profileTimer);
  if (running) profileTimer = setInterval(refreshProfilePanel, 3000);
}

function openProfilePanel() {
  for (const id of ['keep-panel', 'notify-panel', 'schedule-panel', 'diag-panel']) {
    const el = $(id); if (el) el.hidden = true;
  }
  $('profile-panel').hidden = false;
  refreshProfilePanel();
}

function closeProfilePanel() {
  $('profile-panel').hidden = true;
  clearInterval(profileTimer);
  profileTimer = null;
}

async function profileAction(cmd, args, okMsg) {
  const st = $('profile-status');
  st.textContent = '处理中…'; st.className = 'status';
  const r = await send({ cmd, ...args });
  if (!r.ok) { st.textContent = r.error; st.className = 'status err'; return null; }
  if (r.data?.nothingToDo) {
    st.textContent = `全部 ${r.data.alreadyDone} 个账号都已经查过了，直接导出即可`;
    st.className = 'status ok';
  } else {
    st.textContent = okMsg;
    st.className = 'status ok';
  }
  await refreshProfilePanel();
  return r.data;
}

function bindProfile() {
  $('btn-export-names').addEventListener('click', () => {
    $('profile-panel').hidden ? openProfilePanel() : closeProfilePanel();
  });
  $('profile-close').addEventListener('click', closeProfilePanel);
  $('profile-start').addEventListener('click', () =>
    profileAction('startProfileScan', {}, '已开始（可随时暂停，进度会保留）'));
  $('profile-stop').addEventListener('click', async () => {
    const r = await send({ cmd: 'getProfileStatus' });
    if (r.ok && r.data.runningJobId) {
      await profileAction('stopJob', { jobId: r.data.runningJobId }, '已暂停，进度已保留');
    }
  });
  $('profile-restart').addEventListener('click', () => {
    showConfirm('重新开始会丢掉已扫到的全部名字，从第一个账号重来。确定吗？', () =>
      profileAction('startProfileScan', { restart: true }, '已从头开始'));
  });
  $('profile-clear').addEventListener('click', () => {
    showConfirm('清除进度：删掉已扫结果并移除相关作业。卡住时用这个。确定吗？', () =>
      profileAction('clearProfileScan', {}, '已清除，可以重新开始'));
  });
  $('profile-download').addEventListener('click', async () => {
    const r = await send({ cmd: 'exportProfileCsv' });
    if (!r.ok) { toast(`导出失败：${r.error}`, 'err'); return; }
    if (!r.data.total) { toast('还没有可导出的数据', 'warn'); return; }
    downloadText(r.data.filename, r.data.content, 'text/csv');
    toast(`已导出 ${r.data.total} 行（${r.data.filled} 个查到了游戏内名字）`, 'ok');
  });
}

function bindV183() {
  $('fleet-preset-page').addEventListener('change', () => {
    pendingFleetPresetPageId = $('fleet-preset-page').value;
    renderPresetPageHint();
    // 页面一换，普通小号/车头/独立小号/主副大号四处的预设候选必须一起换。
    rebuildFleetRolePresetRows();
    saveFleetForm();
  });
  // 注意：这里不能写 renderImportEta?.() —— 那个函数从来就不存在，
  // 而 `?.()` 对**未声明的标识符**会抛 ReferenceError（不是返回 undefined）。
  // 一抛就把整个 init 打断，界面永远停在"正在载入状态…"。
  // 次数只影响预估耗时的文案，用现成的那个渲染函数即可。
  $('import-attempts').addEventListener('input', () => { renderImportInfo(); });
}

/* ================= 主题 ================= */

const THEME_KEY = 'pokefleet_theme';

async function initTheme() {
  if (globalThis.pfAppearance) { await pfAppearance.ready; pfAppearance.apply(); return; }
  let theme = 'dark';
  try {
    const got = await chrome.storage.local.get(THEME_KEY);
    // 没设置过就跟随系统 —— 比强塞一个默认值更礼貌
    theme = got[THEME_KEY]
      ?? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  } catch { /* storage 挂了就用暗色 */ }
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = $('btn-theme');
  if (btn) {
    btn.textContent = theme === 'light' ? '☀' : '☾';
    btn.title = theme === 'light' ? '切换到暗色' : '切换到亮色';
  }
}

async function toggleTheme() {
  if (globalThis.pfAppearance) return pfAppearance.toggle();
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try { await chrome.storage.local.set({ [THEME_KEY]: next }); } catch { /* 不致命 */ }
}

/* ================= 执行时段 ================= */

/** 解析口径必须与 lib/windows.js 完全一致，否则界面显示和实际行为会对不上。 */
function parseWindowText(text) {
  const windows = [];
  const bad = [];
  for (const raw of String(text ?? '').split(/[\r\n,，;；]+/)) {
    const seg = raw.trim().replace(/：/g, ':');
    if (!seg || seg.startsWith('#')) continue;
    const m = seg.match(/^:?(\d{1,2})\s*[-~—到]\s*:?(\d{1,2})$/);
    if (!m) { bad.push(seg); continue; }
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start < 0 || start > 59 || end < 0 || end > 59 || start === end) { bad.push(seg); continue; }
    windows.push({ start, end });
  }
  return { windows, bad };
}

function windowHit(windows, minute) {
  return (windows ?? []).some((w) => (w.start < w.end
    ? (minute >= w.start && minute < w.end)
    : (minute >= w.start || minute < w.end)));
}

function collectWindowCfg() {
  const enabled = $('fleet-window-on').checked;
  const { windows } = parseWindowText($('fleet-window-input').value);
  if (enabled && !windows.length) throw new Error('执行时段已开启，但没填入任何有效时段（格式：15-20, 35-45）');
  return {
    // 关闭时也保留用户填过的时段与模式。运行引擎只看 windowEnabled，
    // 但方案/共生页重新打开后仍能显示“上次设的是几点”。
    windowEnabled: enabled,
    windows,
    windowMode: document.querySelector('input[name="fleet-window-mode"]:checked')?.value ?? 'only',
    windowNotify: $('fleet-window-notify').checked,
    windowPrelogin: $('fleet-window-prelogin').checked,
  };
}

/**
 * 一小时 60 格的可视化。光看 "15-20, 35-45" 想象不出实际覆盖多少，
 * 画出来就一目了然，也能立刻发现"我是不是把整小时都填满了"。
 */
function renderWindowStrip() {
  const box = $('fleet-window-box');
  const enabled = $('fleet-window-on').checked;
  box.hidden = !enabled;

  const { windows, bad } = parseWindowText($('fleet-window-input').value);
  const mode = document.querySelector('input[name="fleet-window-mode"]:checked')?.value ?? 'only';
  const ranges = windows.map((w) => `${w.start}-${w.end}`).join(', ');
  const modeText = mode === 'skip' ? '这些时段暂停' : '只在这些时段跑';
  const summary = $('fleet-window-summary');
  if (summary) {
    if (ranges) {
      summary.textContent = enabled
        ? `· 每小时 ${ranges} 分 · ${modeText}`
        : `（已关闭；上次设的是每小时 ${ranges} 分 · ${modeText}）`;
    } else {
      summary.textContent = enabled ? '· 尚未填写有效时段' : '（已关闭；尚未设置时段）';
    }
    if (bad.length) summary.textContent += ` · ${bad.length} 段格式无效`;
    summary.className = bad.length ? 'warn' : 'muted';
  }
  if (box.hidden) return;

  const strip = $('fleet-window-strip');
  const nowMin = new Date().getMinutes();

  if (strip.children.length !== 60) {
    strip.innerHTML = '';
    for (let i = 0; i < 60; i += 1) strip.appendChild(document.createElement('i'));
  }
  let runMinutes = 0;
  for (let m = 0; m < 60; m += 1) {
    const inside = windowHit(windows, m);
    const allowed = mode === 'skip' ? !inside : inside;
    if (allowed) runMinutes += 1;
    const cell = strip.children[m];
    cell.className = m === nowMin ? 'now' : (allowed ? 'on' : 'off');
    cell.title = `第 ${m} 分钟：${allowed ? '运行' : '暂停'}`;
  }

  const hint = $('fleet-window-hint');
  const parts = [];
  if (!windows.length) {
    parts.push('还没填入有效时段');
  } else {
    parts.push(`每小时运行 ${runMinutes} 分钟（${Math.round(runMinutes / 60 * 100)}%）`);
    const inside = windowHit(windows, nowMin);
    const allowedNow = mode === 'skip' ? !inside : inside;
    parts.push(`当前第 ${nowMin} 分 → ${allowedNow ? '可开新批' : '暂停中'}`);
  }
  if (bad.length) parts.push(`⚠ ${bad.length} 段格式不对，已忽略：${bad.slice(0, 3).join(' / ')}`);
  hint.textContent = parts.join(' · ');
  hint.className = bad.length ? 'warn' : 'muted';
}

function bindV17() {
  $('btn-theme').addEventListener('click', toggleTheme);
  $('fleet-window-on').addEventListener('change', () => { renderWindowStrip(); saveFleetForm(); });
  $('fleet-window-input').addEventListener('input', () => { renderWindowStrip(); saveFleetForm(); });
  $('fleet-window-notify').addEventListener('change', saveFleetForm);
  $('fleet-window-prelogin').addEventListener('change', saveFleetForm);
  for (const r of document.querySelectorAll('input[name="fleet-window-mode"]')) {
    r.addEventListener('change', () => { renderWindowStrip(); saveFleetForm(); });
  }
  // 每 20 秒重画一次，"当前分钟"那格才会跟着走
  setInterval(() => { if (!$('fleet-window-box').hidden) renderWindowStrip(); }, 20_000);
  void initTheme();
}

/* ================= 方案库 ================= */
let loadedSchemeVersion=null;
let historicalSchemeDraft=false;

async function refreshSchemeSelect(keepId = null) {
  const resp = await send({ cmd: 'listSchemes' });
  S.schemes = resp.ok ? (resp.data ?? []) : [];
  const sel = $('scheme-select');
  const prev = keepId ?? sel.value;
  sel.innerHTML = '<option value="">— 当前配置（未保存）—</option>';
  for (const sc of S.schemes) {
    const o = document.createElement('option');
    o.value = sc.id;
    o.textContent = sc.pageCount > 1 ? `${sc.name}（${sc.pageCount} 页共生）` : sc.name;
    sel.appendChild(o);
  }
  if (prev && S.schemes.some((x) => x.id === prev)) sel.value = prev;
  // 不能预约的方案在名字上直接打标，选之前就知道
  for (const o of sel.options) {
    const sc = S.schemes.find((x) => x.id === o.value);
    if (sc?.cfgError && !o.textContent.startsWith('⚠')) o.textContent = `⚠ ${o.textContent}`;
  }
  // 预约面板的方案下拉共用同一份数据
  const sd = $('sd-scheme');
  if (sd) {
    const p2 = sd.value;
    sd.innerHTML = '<option value="">— 选择方案 —</option>';
    for (const sc of S.schemes) {
      const o = document.createElement('option');
      o.value = sc.id;
      o.textContent = sc.cfgError ? `⚠ ${sc.name}（配置不完整，不能预约）` : sc.name;
      o.disabled = !!sc.cfgError;   // 直接选不中，免得存了才报错
      sd.appendChild(o);
    }
    if (p2) sd.value = p2;
  }
  renderSchemeStatus();
}

/**
 * 保存方案。除了表单快照，还存一份 _resolvedCfg —— 预约到点时后台要直接拿它启动，
 * 那时候 popup 可能根本没开着，没法从 DOM 重新收集一遍。
 */

/**
 * 把当前界面构建成一份可执行配置。「启动轮换」与「保存方案」共用同一条路径 ——
 * 两边各写一遍正是上一版出 bug 的原因（保存那边调了个不存在的函数名）。
 *
 * 共生开启时会逐页套用快照来收集，收集完把界面还原回去；
 * 中途抛错也要还原，否则用户会看到界面莫名其妙变成某一页的内容。
 */
function buildRunnableCfg() {
  if (!symState.enabled) {
    return collectFleetConfig(captureFleetSnapshot());
  }
  if (!symState.pages.length) throw new Error('共生模式至少需要一个任务页');
  const restore = captureFleetSnapshot();
  try {
    const pages = [];
    for (const page of symState.pages) {
      const snapshot = page.id === symState.activeId ? restore : page.snapshot;
      applyFleetSnapshot(snapshot);
      try {
        pages.push({ id: page.id, name: page.name, cfg: collectFleetConfig(snapshot) });
      } catch (err) {
        // 指明是哪一页出的问题，否则共生 5 页时报错等于没报
        throw new Error(`任务页「${page.name}」：${err?.message ?? err}`);
      }
    }
    return {
      symbiosis: {
        enabled: true,
        loops: Math.max(1, +$('fleet-sym-loops').value || symState.loops || 1),
        pages,
      },
    };
  } finally {
    applyFleetSnapshot(restore);
  }
}

async function doSaveScheme(saveAs) {
  let name = '';
  const sel = $('scheme-select');
  const cur = S.schemes.find((x) => x.id === sel.value);
  if (saveAs || !cur) {
    name = await askName('方案名称', cur ? `${cur.name} 副本` : '新方案');
    if (name == null) return;
    name = name.trim();
    if (!name) { toast('方案名不能为空'); return; }
  } else {
    name = cur.name;
  }

  // 保存永远不该被"配置能不能跑"卡住 —— 你只是想把手上的设置存下来。
  // 校验结果单独记在方案里，供预约面板和下拉框显示，绝不阻断保存。
  // ⚠ 这里原来调的是 collectFleetCfg()，而真实函数名是 collectFleetConfig() ——
  // v1.4.x 改名时漏了这个调用点。结果每次保存都抛 ReferenceError，
  // _resolvedCfg 永远是 null，预约永远开不了。这就是"保存报错 + 预约打不开"的根因。
  //
  // 现在改成与「启动轮换」走完全相同的构建路径（含共生多页），
  // 保证"能保存的方案 = 能启动的方案"，不会再出现存下来却跑不了的情况。
  saveActiveSymPage();
  let resolvedCfg = null;
  let cfgError = null;
  try {
    resolvedCfg = buildRunnableCfg();
  } catch (err) {
    cfgError = String(err?.message ?? err);
  }

  const snapshot = { ...captureFleetSnapshot(), _resolvedCfg: resolvedCfg };
  // 账号池不是"只用当前选中"时，_selectedIds 完全用不上，却可能有上千个 id。
  // 每个方案都背一份，共生多页时体积翻倍，存取都变慢。
  if (snapshot['fleet-pool'] !== 'selected' && snapshot._selectedIds?.length) {
    snapshot._selectedIds = [];
  }

  const prepared=await versionCall('prepareSchemeVersion',{source:historicalSchemeDraft?loadedSchemeVersion:null,draft:{id:(saveAs||!cur)?null:cur.id,name,snapshot,symbiosis:symState,cfgError}});
  if(prepared.expectedRevision&&prepared.changes.length&&!await reviewSchemeSave(name,prepared.expectedRevision,prepared.changes))return;
  const resp=await send({cmd:'saveScheme',...prepared.draft,expectedRevision:prepared.expectedRevision});
  if (!resp.ok) {
    // 到这一步还失败就是真的存储层问题，把原文给出来别吞掉
    toast(`保存失败（存储层）：${resp.error}`, 'err');
    return;
  }
  cfgError=resp.data.cfgError||cfgError;loadedSchemeVersion={id:resp.data.id,revision:resp.data.revision};historicalSchemeDraft=false;
  await refreshSchemeSelect(resp.data.id);
  $('scheme-select').value = resp.data.id;
  renderSchemeStatus();
  if (cfgError) {
    toast(`方案「${name}」已保存 ⚠ 但当前配置不能直接启动：${cfgError}`, 'warn');
  } else {
    toast(`方案「${name}」v${resp.data.revision} · ${resp.data.unchanged?'配置相同':resp.data.replaced?'已更新':'已保存'}`, 'ok');
  }
}

/**
 * 在方案条上显示当前选中方案能不能被预约启动。
 * 之前这个信息是隐形的：保存时弹一句 toast 就没了，等到半夜预约不触发才发现。
 */
function renderSchemeStatus() {
  const el = $('scheme-status');
  if (!el) return;
  const sc = S.schemes.find((x) => x.id === $('scheme-select').value);
  $('scheme-versions').disabled=!sc;
  $('scheme-del').disabled=!sc || removingScheme;
  $('scheme-del').title=sc ? '删除方案「'+sc.name+'」' : '请先选择已保存的方案';
  if (!sc) { el.textContent = ''; el.className = 'muted'; el.title = ''; return; }
  if (sc.cfgError) {
    el.textContent = '⚠ 不能预约';
    el.className = 'err-text';
    el.title = `此方案保存时配置不完整，预约到点会启动失败：\n${sc.cfgError}\n\n修法：载入它 → 把上面的问题改好 → 再点保存。`;
  } else {
    el.textContent = 'v'+(sc.revision||1)+' · 可预约';
    el.className = 'ok-text';
    el.title = '此方案配置完整，预约到点能直接启动';
  }
}

async function doLoadScheme() {
  const id = $('scheme-select').value;
  if (!id) { toast('请先选一个方案'); return; }
  const resp = await send({ cmd: 'getScheme', id });
  if (!resp.ok || !resp.data) { toast('载入失败'); return; }
  loadSchemeDraft(resp.data);toast(`已载入方案「${resp.data.name}」`, 'ok');
}
async function versionCall(cmd,args){const r=await send({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;}
function loadSchemeDraft(sc,history=false){
  loadedSchemeVersion={id:sc.id,revision:sc.revision||1}; historicalSchemeDraft=history;
  if (sc.symbiosis) {
    symState = sc.symbiosis;
    persistSymState();
    renderSymPages?.();
  }
  applyFleetSnapshot(sc.snapshot);
  renderAnchorTaskBox();
  renderCoordHint();
  saveFleetForm();
}

async function restoreBuiltInDefaults() {
  if (!defaultFleetSnapshot) return;
  loadedSchemeVersion=null;historicalSchemeDraft=false;
  const snapshot = structuredClone(defaultFleetSnapshot);
  const page = {
    id: `sym_${Date.now().toString(36)}`,
    name: '任务页 1',
    snapshot: structuredClone(snapshot),
  };
  // “恢复默认”是整张轮换配置恢复：共生页也收回一张默认页；保存过的方案不会删除。
  symState = { enabled: false, loops: 1, pages: [page], activeId: page.id };
  savedFleetForm = structuredClone(snapshot);
  applyFleetSnapshot(snapshot);
  renderSymPages();
  $('scheme-select').value = '';
  renderSchemeStatus();
  await chrome.storage.local.set({
    [FLEET_FORM_KEY]: savedFleetForm,
    [FLEET_SYM_KEY]: symState,
  });
  toast('已恢复内置默认配置；已保存的方案没有删除', 'ok');
}

let removingScheme = false;
async function doDeleteScheme() {
  const id = $('scheme-select').value;
  const sc = S.schemes.find(x => x.id === id);
  if (!sc || removingScheme) return;
  removingScheme = true;
  renderSchemeStatus();
  try {
    const {references} = await versionCall('getSchemeHistory', {id});
    if ($('scheme-select').value !== id || $('tab-fleet').hidden) return;
    const choice = await reviewSchemeRemoval(sc.name, references);
    if (!choice || $('scheme-select').value !== id) return;
    const result = await versionCall('deleteScheme', {id, expectedRevision: sc.revision || 1, ...choice});
    if (loadedSchemeVersion?.id === id) {
      loadedSchemeVersion = null;
      historicalSchemeDraft = false;
    }
    await refreshSchemeSelect();
    await refreshScheduleList();
    toast('已删除「'+sc.name+'」'+(result.removedReservations ? '及 '+result.removedReservations+' 条预约' : ''), 'ok');
  } catch (err) {
    toast(err.message, 'err');
    await refreshSchemeSelect();
  } finally {
    removingScheme = false;
    renderSchemeStatus();
  }
}

function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function doExportSchemes() {
  const resp = await send({ cmd: 'exportSchemes' });
  if (!resp.ok) { toast(`导出失败：${resp.error}`); return; }
  const n = resp.data.schemes?.length ?? 0;
  if (!n) { toast('还没有保存任何方案'); return; }
  downloadText(`pokefleet-schemes-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(resp.data, null, 2), 'application/json');
  toast(`已导出 ${n} 个方案`, 'ok');
}

async function doImportSchemes(file) {
  try {
    const data = JSON.parse(await file.text());
    const resp = await send({ cmd: 'importSchemes', data, overwrite: false });
    if (!resp.ok) { toast(`导入失败：${resp.error}`); return; }
    await refreshSchemeSelect();
    toast(`导入完成：新增 ${resp.data.added} 个方案`, 'ok');
  } catch (err) {
    toast(`导入失败：${err.message}`);
  }
}

/* ================= 预约 ================= */

function fmtWhen(ts) {
  if (!ts) return '已过期';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

const REPEAT_CN = { none: '一次', daily: '每天', weekly: '每周' };

/** 排队中的预约。不显示出来的话，你根本不知道挂了什么、什么时候会跑。 */
async function refreshPendingList() {$("pending-box").hidden=true;}

async function refreshScheduleList() {return reservationUI.refresh();}

async function openSchedulePanel() {
  $('keep-panel').hidden = true; $('notify-panel').hidden = true; $('diag-panel').hidden = true;
  await refreshSchemeSelect();
  await refreshScheduleList();
  await refreshPendingList();
  $('sd-status').textContent = '';
  $('schedule-panel').hidden = false;
}

async function saveSchedulePanel() {return reservationUI.save();}

/* ================= 诊断 ================= */

async function runDiagnostics() {
  const body = $('diag-body');
  body.innerHTML = '<span class="hint">检查中…</span>';
  const resp = await send({ cmd: 'diagnose' });
  if (!resp.ok) { body.innerHTML = `<span class="status err">检查失败：${resp.error}</span>`; return; }
  const d = resp.data;
  S.lastDiag = d;
  const sec = (title, inner) => `<div class="diag-sec"><h5>${title}</h5>${inner}</div>`;
  const ok = (t) => `<div class="diag-ok">✓ ${t}</div>`;

  let html = `<div class="hint">账号 ${d.totals.credentials} · 在线 ${d.totals.online} · 池内 ${d.totals.pool} · 保留 ${d.totals.protected}</div>`;

  html += sec('重复账号', d.duplicates.length
    ? d.duplicates.slice(0, 10).map((g) =>
      `<div class="diag-row warn"><span class="cnt">×${g.count}</span><span>${g.name} → ID ${g.items.map((i) => i.id).join(', ')}</span></div>`).join('')
    : ok('没有重名账号'));

  html += sec('错误聚合（按原因归并）', d.errorGroups.length
    ? d.errorGroups.map((g) =>
      `<div class="diag-row ${g.level === 'error' ? 'err' : 'warn'}"><span class="cnt">×${g.count}</span><span>${g.pattern}</span></div>`).join('')
    : ok('最近日志里没有警告或错误'));

  html += sec('在线态对账', [
    d.strayOnline.length ? `<div class="diag-row warn"><span class="cnt">${d.strayOnline.length}</span><span>在线但不在池、也不受保护：[${d.strayOnline.join(', ')}] —— 严格清场会在下一批把它们下线</span></div>` : '',
    d.keptOffline.length ? `<div class="diag-row warn"><span class="cnt">${d.keptOffline.length}</span><span>保留账号却不在线：[${d.keptOffline.join(', ')}]</span></div>` : '',
    d.quarantined.length ? `<div class="diag-row err"><span class="cnt">${d.quarantined.length}</span><span>已隔离出池：${d.quarantined.map((q) => `${q.id}(${q.failures}次)`).join(', ')}</span></div>` : '',
  ].filter(Boolean).join('') || ok('在线账号与配置一致'));

  body.innerHTML = html;
}

function openDiagPanel() {
  $('keep-panel').hidden = true; $('notify-panel').hidden = true; $('schedule-panel').hidden = true;
  $('diag-panel').hidden = false;
  runDiagnostics();
}

/* ================= 日志导出 ================= */

async function exportLog(toClipboard) {
  const resp = await send({ cmd: 'exportLog' });
  if (!resp.ok) { toast(`导出失败：${resp.error}`); return; }
  if (toClipboard) {
    try {
      await navigator.clipboard.writeText(resp.data.content);
      toast('日志已复制到剪贴板', 'ok');
    } catch { toast('复制失败，请改用「导出」下载文件'); }
    return;
  }
  downloadText(resp.data.filename, resp.data.content);
  toast('日志已导出', 'ok');
}

function bindV13() {
  normalizeAnchorBundleState();
  for (const slot of Object.keys(ANCHOR_SLOTS)) bindAnchorBundle(slot);
  bindLeaderBundle();
  $('scheme-versions').onclick=()=>{const sc=S.schemes.find(s=>s.id===$('scheme-select').value);if(sc)openSchemeVersions({id:sc.id,name:sc.name,call:versionCall,loadDraft:record=>{
    loadSchemeDraft(record,true);$('scheme-select').value='';renderSchemeStatus();toast('已载入 v'+(record.revision||1)+' 草稿，可另存为新方案','ok');
  }}).catch(e=>toast(e.message,'err'));};
  $('scheme-select').addEventListener('change', renderSchemeStatus);
  $('scheme-load').addEventListener('click', doLoadScheme);
  $('scheme-save').addEventListener('click', () => withButtons(['scheme-save','scheme-saveas'], () => doSaveScheme(false), e => toast(`保存失败：${e}`)));
  $('scheme-saveas').addEventListener('click', () => withButtons(['scheme-save','scheme-saveas'], () => doSaveScheme(true), e => toast(`保存失败：${e}`)));
  $('scheme-del').addEventListener('click', doDeleteScheme);
  bindTwoClick($('scheme-default'), '确认恢复', restoreBuiltInDefaults);
  $('scheme-export').addEventListener('click', doExportSchemes);
  $('scheme-import').addEventListener('click', () => $('scheme-file').click());
  $('scheme-file').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) doImportSchemes(f);
    e.target.value = '';
  });

  $('btn-schedule').addEventListener('click', () => {
    $('schedule-panel').hidden ? openSchedulePanel() : ($('schedule-panel').hidden = true);
  });
  $('pending-clear').addEventListener('click', async () => {
    await send({ cmd: 'cancelPendingSchedule' });
    await refreshPendingList();
    toast('已清空排队的预约', 'ok');
  });
  $('sd-save').addEventListener('click', saveSchedulePanel);
  $('sd-cancel').addEventListener('click', () => { $('schedule-panel').hidden = true; });
  $('sd-clear').addEventListener('click', () => {
    $('sd-id').value = ''; $('sd-name').value = ''; $('sd-at').value = '';
    $('sd-repeat').value = 'none'; $('sd-preempt').checked = false;$('sd-mode').value='after';$('sd-mode').dispatchEvent(new Event('change'));
    $('sd-status').textContent = '';
  });

  $('btn-diag').addEventListener('click', () => {
    $('diag-panel').hidden ? openDiagPanel() : ($('diag-panel').hidden = true);
  });
  $('diag-run').addEventListener('click', runDiagnostics);
  $('diag-cancel').addEventListener('click', () => { $('diag-panel').hidden = true; });
  $('diag-export').addEventListener('click', () => {
    if (!S.lastDiag) { toast('先点「刷新」生成报告'); return; }
    downloadText(`pokefleet-diag-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(S.lastDiag, null, 2), 'application/json');
  });

  $('btn-export-log').addEventListener('click', () => exportLog(false));
  $('btn-copy-log').addEventListener('click', () => exportLog(true));

  $('fleet-leader-own').addEventListener('change', () => { renderLeaderTaskBox(); saveFleetForm(); });
  $('fleet-leader-tasks').addEventListener('change', () => { buildLeaderPresetRows(); saveFleetForm(); });
  $('fleet-leader-tasks').addEventListener('click', (event) => {
    const button = event.target.closest('[data-move-ltask], [data-moveLtask]');
    if (button?.dataset.moveLtask) moveLeaderTask(button);
  });
  for (const radio of document.querySelectorAll('input[name="fleet-leader-src"]')) {
    radio.addEventListener('change', () => { buildLeaderPresetRows(); saveFleetForm(); });
  }
  $('fleet-anchor-own').addEventListener('change', () => { renderAnchorTaskBox(); saveFleetForm(); });
  for (const slot of Object.keys(ANCHOR_SLOTS)) {
    const def = anchorDef(slot);
    $(def.tasksId).addEventListener('change', () => { buildAnchorPresetRows(slot); saveFleetForm(); });
    $(def.tasksId).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-move-atask], [data-moveAtask]');
      if (btn?.dataset.moveAtask) moveAnchorTask(btn);
    });
    for (const r of document.querySelectorAll(`input[name="${def.sourceName}"]`)) {
      r.addEventListener('change', () => { buildAnchorPresetRows(slot); saveFleetForm(); });
    }
  }
  $('fleet-heal-before').addEventListener('change',saveFleetForm);
  $('fleet-coord-on').addEventListener('change', () => { renderCoordHint(); saveFleetForm(); });
  coordinateRoutes = installCoordinateRoutes({ changed: () => {
    renderCoordHint();
    $('fleet-coord-points').dispatchEvent(new Event('change', { bubbles: true }));
  }, notify: toast });
  $('fleet-stop-researcher').addEventListener('change', saveFleetForm);
  $('fleet-coord-points').addEventListener('input', () => { renderCoordHint(); saveFleetForm(); });
  $('fleet-coord-dwell').addEventListener('input', () => { renderCoordHint(); saveFleetForm(); });
  $('fleet-coord-concurrency').addEventListener('change', () => { renderCoordHint(); saveFleetForm(); });
  for (const r of document.querySelectorAll('input[name="fleet-coord-mode"], input[name="fleet-coord-order"]')) {
    r.addEventListener('change', () => { renderCoordHint(); saveFleetForm(); });
  }
  refreshSchemeSelect().then(renderSchemeStatus).catch(() => {});
}

/* ---------------- 保留账号面板 ---------------- */

function renderKeepMembers() {
  const current = $('keep-current');
  current.replaceChildren();
  current.textContent = S.keepProtected.size ? '当前保留 '+S.keepProtected.size+' 个' : '当前没有任何保留账号。';
  for (const id of S.keepProtected) {
    const c = S.credById.get(id);
    const row = document.createElement('div');
    row.textContent = (c?.label || c?.auth_username || '#'+id)+'（'+(isKeptByNameOnly(id)?'按名字':'钉选')+'） ';
    if (S.keepIds.has(id)) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '取消钉选';
      remove.onclick = async () => {
        remove.disabled = true;
        if (S.keepIds.has(id)) await toggleKeep(id);
        renderKeepMembers();
      };
      row.append(remove);
    }
    current.append(row);
  }
}

function openKeepPanel() {
  $('notify-panel').hidden = true;
  const el = $('keep-panel');
  renderKeepMembers();
  $('keep-names').value = S.keepNames.join('\n');
  $('keep-auto-online').checked = S.keepAutoOnline;
  $('keep-status').textContent = '';
  $('keep-status').className = 'status';
  el.hidden = false;
}

async function saveKeepPanel() {
  const names = $('keep-names').value.split(/[\r\n,，]+/).map((v) => v.trim()).filter(Boolean);
  const autoOnline = $('keep-auto-online').checked;
  const st = $('keep-status');
  st.textContent = '保存中…';
  st.className = 'status';
  const resp = await send({ cmd: 'setKeep', ids: [...S.keepIds], names, autoOnline });
  if (!resp.ok) {
    st.textContent = `保存失败：${resp.error}`;
    st.className = 'status err';
    return;
  }
  S.keepNames = resp.data.names ?? [];
  S.keepIds = new Set(resp.data.ids ?? []);
  S.keepAutoOnline = resp.data.autoOnline !== false;
  recomputeKeepProtected();
  renderKeepChip();
  updatePool();
  renderFleetForm();
  st.textContent = `已保存，当前受保护 ${S.keepProtected.size} 个账号`;
  st.className = 'status ok';
  openKeepPanel(); // 刷新面板里的清单
  st.textContent = `已保存，当前受保护 ${S.keepProtected.size} 个账号`;
  st.className = 'status ok';
}

/* ---------------- Discord / PushPlus 通知面板 ---------------- */

function readNotifyForm() {
  return {
    // Discord
    enabled: $('nt-enabled').checked,
    webhookUrl: $('nt-url').value.trim(),
    prefix: $('nt-prefix').value.trim(),
    mentionId: $('nt-mention').value.trim(),
    onState: $('nt-state').checked,
    onAlert: $('nt-alert').checked,
    onSummary: $('nt-summary').checked,
    onJob: $('nt-job').checked,

    // PushPlus。token 只随这条 setNotifyConfig 消息进入后台本地存储，
    // collectFleetConfig / 方案 / 共生页 / 预设导出都不读取通知表单。
    pushplusEnabled: $('nt-pushplus-enabled').checked,
    pushplusToken: $('nt-pushplus-token').value.trim(),
    pushplusOnState: $('nt-pushplus-state').checked,
    pushplusOnAlert: $('nt-pushplus-alert').checked,
    pushplusOnSummary: $('nt-pushplus-summary').checked,
    pushplusOnJob: $('nt-pushplus-job').checked,
  };
}

function fillAuthPanel() {
  const a = S.auth ?? {};
  $('auth-enabled').checked = a.enabled === true;
  $('auth-username').value = a.username ?? '';
  $('auth-password').value = '';
  const st = $('auth-status');
  st.textContent = authStatusText(a);
  st.className = `status ${a.status === 'failed' ? 'err' : a.hasCredentials ? 'ok' : ''}`;
}

async function openNotifyPanel() {
  $('keep-panel').hidden = true;
  const authResp = await send({ cmd: 'getAuthConfig' });
  if (authResp.ok && authResp.data) S.auth = authResp.data;
  fillAuthPanel();
  const c = S.notify ?? {};
  $('nt-enabled').checked = c.enabled === true;
  $('nt-url').value = c.webhookUrl ?? '';
  $('nt-prefix').value = c.prefix ?? '';
  $('nt-mention').value = c.mentionId ?? '';
  $('nt-state').checked = c.onState !== false;
  $('nt-alert').checked = c.onAlert !== false;
  $('nt-summary').checked = c.onSummary !== false;
  $('nt-job').checked = c.onJob === true;
  $('nt-pushplus-enabled').checked = c.pushplusEnabled === true;
  $('nt-pushplus-token').value = c.pushplusToken ?? '';
  $('nt-pushplus-state').checked = c.pushplusOnState !== false;
  $('nt-pushplus-alert').checked = c.pushplusOnAlert !== false;
  $('nt-pushplus-summary').checked = c.pushplusOnSummary !== false;
  $('nt-pushplus-job').checked = c.pushplusOnJob === true;
  $('nt-status').textContent = '';
  $('nt-status').className = 'status';
  $('nt-discord-status').textContent = '';
  $('nt-discord-status').className = 'status';
  $('nt-pushplus-status').textContent = '';
  $('nt-pushplus-status').className = 'status';
  $('notify-panel').hidden = false;
}

async function saveAuthPanel() {
  const st = $('auth-status');
  const btn = $('auth-save');
  st.textContent = $('auth-enabled').checked ? '正在验证并保存…' : '正在删除本机凭据…';
  st.className = 'status';
  btn.disabled = true;
  const resp = await send({
    cmd: 'setAuthConfig',
    enabled: $('auth-enabled').checked,
    username: $('auth-username').value.trim(),
    password: $('auth-password').value,
  });
  btn.disabled = false;
  if (!resp.ok) {
    st.textContent = `保存失败：${resp.error}`;
    st.className = 'status err';
    return;
  }
  S.auth = resp.data;
  fillAuthPanel();
  renderLoginAuthStatus();
}

async function testAuthPanel() {
  const st = $('auth-status');
  const btn = $('auth-test');
  st.textContent = '正在使用本机保险箱执行真实登录测试…';
  st.className = 'status';
  btn.disabled = true;
  const resp = await send({ cmd: 'testAuthConfig' });
  btn.disabled = false;
  if (!resp.ok) {
    st.textContent = `测试失败：${resp.error}`;
    st.className = 'status err';
    return;
  }
  S.auth = resp.data;
  fillAuthPanel();
  st.textContent = '✓ 自动登录、Token 同步与断点续跑链验证成功';
  st.className = 'status ok';
}

async function saveNotifyPanel() {
  const st = $('nt-status');
  st.textContent = '保存中…';
  st.className = 'status';
  const resp = await send({ cmd: 'setNotifyConfig', config: readNotifyForm() });
  if (!resp.ok) {
    st.textContent = `保存失败：${resp.error}`;
    st.className = 'status err';
    return;
  }
  S.notify = resp.data;
  st.textContent = '已保存';
  st.className = 'status ok';
}

async function testNotifyPanel(channel) {
  const pushplus = channel === 'pushplus';
  const st = $(pushplus ? 'nt-pushplus-status' : 'nt-discord-status');
  const btn = $(pushplus ? 'nt-pushplus-test' : 'nt-discord-test');
  st.textContent = '发送中…';
  st.className = 'status';
  btn.disabled = true;
  const resp = await send({ cmd: 'testNotify', channel, config: readNotifyForm() });
  btn.disabled = false;
  st.textContent = resp.ok
    ? `✓ 发送成功，去${pushplus ? '微信' : '频道'}看看`
    : `✗ ${resp.error}`;
  st.className = resp.ok ? 'status ok' : 'status err';
}

function bindPanels() {
  $('keep-chip').addEventListener('click', () => {
    $('keep-panel').hidden ? openKeepPanel() : ($('keep-panel').hidden = true);
  });
  $('keep-save').addEventListener('click', saveKeepPanel);
  $('keep-cancel').addEventListener('click', () => { $('keep-panel').hidden = true; });

  $('btn-notify').addEventListener('click', () => {
    $('notify-panel').hidden ? openNotifyPanel() : ($('notify-panel').hidden = true);
  });
  $('auth-save').addEventListener('click', saveAuthPanel);
  $('auth-test').addEventListener('click', testAuthPanel);
  $('nt-save').addEventListener('click', saveNotifyPanel);
  $('nt-discord-test').addEventListener('click', () => testNotifyPanel('discord'));
  $('nt-pushplus-test').addEventListener('click', () => testNotifyPanel('pushplus'));
  $('nt-cancel').addEventListener('click', () => { $('notify-panel').hidden = true; });

  // 全部下线：危险操作，走二次确认
  $('btn-killall').addEventListener('click', () => {
    // 轮换跑着的时候点全部下线，等于把当前批次的腿打断：
    // 派任务会全部撞 "no active game session"，严格模式判批次不完整 → 整批重做 3 次，
    // 每次都要走完整收队。用户实测的"点了全退出再点停止就锁死"就是这么来的。
    const running = S.fleet && (S.fleet.state === 'running' || S.fleet.state === 'waiting');
    const msg = running
      ? '⚠ 轮换正在运行。现在下线会让当前批次全部失败并触发严格重试，收队会拖很久。\n\n建议先点「停止轮换」，等它收完队再用这个按钮清场。\n\n仍要继续吗？'
      : '全部下线：把当前所有在线的号下线（保留账号与打团大号会自动排除）。收队没退干净时用它清场。';
    showConfirm(msg, async () => {
      const btn = $('btn-killall');
      btn.disabled = true;
      const resp = await send({ cmd: 'killAll' });
      btn.disabled = false;
      if (!resp.ok) { toast(`全部下线失败：${resp.error}`); return; }
      toast(resp.data?.total ? `已创建下线任务：${resp.data.total} 个号` : '当前没有在线的号', 'ok');
    });
  });
}

function onFleetEvent(fleet) {
  S.fleet = fleet;
  renderStatusbar();
  renderFleet();
  syncFleetTicker();
  if (fleet && TERMINAL_STATES.has(fleet.state)) {
    // 轮换收尾后在线状态已大变，拉一次全量同步列表
    refreshQuietly();
  }
}

let checkpointBusy = false;
function renderCheckpoint(f) {
  const card = $('fleet-checkpoint'), cp = f?.checkpoint;
  card.hidden = !cp;
  if (!cp) return;
  const page = f.symbiosis ? ` · 任务页 ${f.symbiosis.pageIndex}/${f.symbiosis.pageTotal}「${f.symbiosis.pageName}」` : '';
  $('fleet-checkpoint-description').textContent = `第 ${f.batchNo} 批 · ${f.accountRange || '尚未选定账号'} · 第 ${f.loop}/${f.loops} 轮${page}`;
  $('fleet-checkpoint-note').textContent = cp.individual ? (cp.reason || '已完成账号保持完成；恢复时重新启动未完成账号的任务，先核对在线状态。') : cp.reason || `${cp.needsSkip ? '本批未确认完成，继续将记为跳过。' : '本批已收尾。'}下一批候选：${cp.nextRange || '按原方案进入下一页／下一轮，或结束本次运行'}。使用冻结配置，不读取当前草稿。`;
  const next = $('fleet-checkpoint-next'), retry = $('fleet-checkpoint-retry');
  next.textContent = cp.individual ? '继续未完成账号' : cp.needsSkip ? '跳过本批并继续' : '从下一批继续';
  next.disabled = checkpointBusy || !cp.ready;
  retry.disabled = checkpointBusy || !cp.ready || !cp.canRetry;
  const request = mode => {
    const message = mode === 'retry' ? `重做第 ${f.batchNo} 批（${f.accountRange}）？本批任务会重新执行。`
      : cp.needsSkip ? `第 ${f.batchNo} 批尚未确认完成。明确跳过并继续后面的账号？跳过不会记录为完成。` : '使用已保存的账号、任务页和预设，从下一批继续？';
    showConfirm(message, async () => {
      if (checkpointBusy) return;
      checkpointBusy = true; renderCheckpoint(S.fleet);
      try {
        const resp = await send({cmd:'resumeFleet', groupId:f.group?.id || 'default', mode, key:cp.key, allowSkip:mode === 'next' && cp.needsSkip});
        if (!resp.ok) throw new Error(resp.error);
        toast(mode === 'retry' ? '已接受重做当前批' : '已接受从断点继续', 'ok');
      } catch (error) { toast('断点恢复失败：' + error.message, 'warn'); }
      finally { checkpointBusy = false; const status = await send({cmd:'getFleet'}); if (status.ok) S.fleet = status.data; renderFleet(); }
    });
  };
  next.onclick = () => request('next'); retry.onclick = () => request('retry');
}

/** 运行态面板：DOM 结构固定在 HTML 里，事件到达只改文本，不重建（U9 同款教训）。 */
function renderFleet() {
  const f = S.fleet;
  renderCheckpoint(f);
  document.dispatchEvent(new CustomEvent('pokefleet:fleet', {detail:f}));
  const active = !!f && FLEET_ACTIVE_STATES.has(f.state);
  $('btn-fleet-start').disabled = active;
  $('btn-fleet-start').textContent = f?.canResume ? '登录后继续断点' : '检查并启动';
  $('btn-fleet-stop').disabled = !f || f.state === 'done' || (f.state === 'stopped' && f.stopCleanup?.done);
  $('fleet-dot').hidden = !active;
  $('fleet-status').hidden = !f;
  $('fleet-battle-progress').hidden = !f?.battleProgress;
  if ($('fleet-stamp-progress')) {
    const sp=f?.stampProgress;
    $('fleet-stamp-progress').hidden=!sp?.total;
    if(sp?.total){$('fleet-stamp-progress-title').textContent=`集章 · ${sp.mode==='timer'?'按 Timer':'按完成状态'} · ${sp.done}/${sp.total} 个任务账号结束 · ${sp.issues.length} 条异常`;
      $('fleet-stamp-progress-rows').replaceChildren(...(sp.followers ?? []).map(follower=>{const row=document.createElement('p');row.textContent=`${follower.display} · ${follower.done?'已结束':'跟随集章中'} · ${follower.reason||''}`;return row;}),...sp.issues.map(issue=>{const row=document.createElement('p');row.textContent=`${issue.display} · ${issue.rallyId||'列表读取'} · ${issue.reason}`;return row;}));}
  }
  if (!f) return;
  const bp = f.battleProgress;
  if (bp) {
    $('fleet-battle-progress-title').textContent = `${bp.raidCountMode ? (bp.raidCountMode === 'wins' ? '仅胜利 · ' : '胜负都算 · ') : ''}${bp.observeOnly ? '仅观察 · ' : ''}战斗已满足 ${bp.done}/${bp.total}（门槛 ${bp.required}）· 进行中 ${bp.active} · 未知 ${bp.unknown} · 异常 ${bp.errors}`;
    $('fleet-battle-progress-title').textContent += `${bp.waitingForBattle ? ` · 等待 ${bp.battling} 个战斗中账号，${bp.catching ?? 0} 个抓奖励` : ''} · 已检查 ${bp.checkCount ?? 0} 次 · 最近成功 ${bp.lastSuccessAt ? new Date(bp.lastSuccessAt).toLocaleTimeString() : '尚未读取'}`;
    if(bp.qualifies && bp.uncertain) $('fleet-battle-progress-title').textContent += ` · ${bp.uncertain} 个状态未确认，不计完成，不单独阻止收队`;
    const rows = $('fleet-battle-progress-rows'); rows.textContent = '';
    const states = { done: '已满足', active: '进行中', unknown: '未知', error: '异常' };
    for (const row of bp.rows ?? []) {
      const line = document.createElement('div');
      line.textContent = `${row.display} · CID ${row.cid} · ${states[row.state] || row.state} · ${row.reason}`;
      rows.append(line);
    }
  }

  const badge = $('fleet-st-badge');
  badge.className = `badge st-${f.state}`;
  badge.textContent = FLEET_STATES[f.state] || f.state;
  $('fleet-st-phase').textContent = FLEET_PHASES[f.phase] || f.phase;
  $('fleet-st-msg').textContent = f.message || '';
  $('fleet-st-msg').title = f.message || '';

  $('fleet-st-batch').textContent = f.batchNo > 0
    ? `第 ${f.batchNo} 批 · ${f.accountRange || '—'} · 尝试 ${f.batchAttempt || 1}/${f.batchAttempts || 3} · 在线 ${f.batch.activatedCount}/${f.batch.size}`
    : '—';
  $('fleet-st-loop').textContent = `${f.loop}/${f.loops}`;
  $('fleet-st-cursor').textContent = `${f.cursor}/${f.poolTotal}`;

  $('fleet-st-leader').textContent = f.batch.leaderDisplay || '—';
  $('fleet-st-tether').textContent =
    `${f.batch.tetheredCount} 个跟随 · ${f.batch.taskCount} 个任务 · ${f.taskSummary || '—'}`;
  $('fleet-st-symbiosis').textContent = f.symbiosis?.enabled
    ? `${f.symbiosis.pageIndex}/${f.symbiosis.pageTotal}「${f.symbiosis.pageName}」· 整体 ${f.symbiosis.outerLoop}/${f.symbiosis.outerLoops}`
    : '未启用';
  renderFleetSoak();

  const st = f.stats || {};
  $('fleet-st-stats').textContent =
    `已跑 ${st.batches ?? 0} 批 / ${st.accountsRun ?? 0} 个号 / ${st.tasksStarted ?? 0} 个任务` +
    ` · 失败 ${st.failed ?? 0} · 隔离 ${st.quarantined ?? 0} · 完成 ${st.loopsDone ?? 0} 轮`;
}

function renderFleetSoak() {
  const f = S.fleet;
  const el = $('fleet-st-soak');
  if (f?.phase === 'soak' && f.battleProgress?.tail) {
    el.textContent = `收尾剩余 ${fmtCountdown(f.battleProgress.tail.deadline - Date.now())}`;
  } else if (f?.phase === 'await_window') {
    el.textContent = f.preloginUntil ? `待开工 ${fmtCountdown(f.preloginUntil - Date.now())} · 未派任务` : '等待允许时段 · 未派任务';
  } else if (f?.phase === 'soak' && f.soakClock?.paused) {
    el.textContent = `已暂停 · 剩余 ${fmtCountdown(f.soakClock.remainingMs)}${f.soakClock.until ? ` · ${new Date(f.soakClock.until).toLocaleTimeString()} 恢复` : ''}`;
  } else if (f && f.phase === 'soak' && f.soakUntil > Date.now()) {
    el.textContent = fmtCountdown(f.soakUntil - Date.now());
  } else if (f?.phase === 'soak' && f.battleProgress && f.soakUntil == null) {
    el.textContent = '无时间上限';
  } else {
    el.textContent = '—';
  }
  if (f?.phase === 'soak' && f.battleProgress?.nextCheckAt) {
    const dueIn = f.battleProgress.nextCheckAt - Date.now();
    el.textContent += dueIn > 0 ? ` · 下次检查 ${Math.ceil(dueIn / 1000)}s`
      : dueIn >= -30_000 ? ' · 等待本次检查返回'
        : ` · 检查已延迟 ${Math.ceil(-dueIn / 1000)}s，等待后台恢复`;
  }
}

/* —— 挂机倒计时 ticker：只在 soak 期 + 轮换 tab 可见时跑 —— */

let fleetTickerId = null;

function syncFleetTicker() {
  const need = !$('view-main').hidden && (!$('tab-fleet').hidden || $('tab-run')?.hidden === false)
    && S.fleet && ['soak', 'await_window'].includes(S.fleet.phase)
    && FLEET_ACTIVE_STATES.has(S.fleet.state)
    && (S.fleet.preloginUntil > Date.now() || S.fleet.soakUntil > Date.now() || S.fleet.battleProgress?.nextCheckAt != null);
  if (need && fleetTickerId === null) {
    fleetTickerId = setInterval(() => {
      renderFleetSoak();
      syncFleetTicker(); // 到点自停
    }, 1000);
  } else if (!need && fleetTickerId !== null) {
    clearInterval(fleetTickerId);
    fleetTickerId = null;
    renderFleetSoak();
  }
}

/* —— 参数区 —— */

/** 保留账号列表 + 智能批量实时值。数据（sessions/keepIds/选中数）变了就调，改文本不动结构。 */
function renderFleetForm() {
  renderFleetLoginConcurrency();
  const keepEl = $('fleet-keep-list');
  if (!S.keepProtected.size) {
    keepEl.textContent = '无 —— 在账号列表点行尾图钉可标记（保留账号全程在线、不参与任何操作）';
  } else {
    const names = [...S.keepProtected].map((id) => S.credById.get(id)?.label ?? `#${id}`);
    keepEl.textContent = `${names.join('、')}（${S.keepProtected.size} 个）`;
  }

  const auto = $('fleet-auto-size').checked;
  const batchInput = $('fleet-batch-size');
  batchInput.disabled = auto;
  // 自动模式允许只读显示 0（表示当前没有可用小号槽位）；切回手动时恢复合法下限。
  batchInput.min = auto ? '0' : '1';
  if (!auto && Number(batchInput.value) < 1) batchInput.value = '1';
  $('fleet-reserve-row').hidden = false;
  const infoEl = $('fleet-auto-info');
  if (!auto) {
    infoEl.textContent = '';
    return;
  }
  const groupSlots = globalThis.pfDesktopGroupBudget?.slots;
  const max = groupSlots ?? S.user?.max_sessions;
  if (max == null) {
    infoEl.textContent = '= ?（未取到会话上限）';
    return;
  }
  // 不能只扣“当前在线保留号”：离线保留号会被补上线，离线互动大号会在派发时
  // 补上线。二者都必须提前占位；集合取并集避免同一个号既钉选又当大号时扣两遍。
  const residentIds = new Set([...(groupSlots == null ? S.keepProtected : []), ...fleetAnchorIds()]);
  const reserve = Math.max(0, +$('fleet-reserve').value || 0);
  const cap = Math.max(0, max - residentIds.size - reserve);
  // 勾上就把“这批实际会用多少”写进输入框，而不是让旧手填值继续显示造成误解。
  // 引擎在每批开始仍会按实时 session 状态重算，这个值是当前可见快照。
  batchInput.value = String(cap);
  infoEl.textContent = `当前使用 ${cap} = ${groupSlots == null ? '上限' : '本组固定名额'} ${max} − 保留/大号占位 ${residentIds.size} − 预留 ${reserve}（每批动态重算）`;
  infoEl.classList.toggle('err-text', cap <= 0);
}

function buildFleetTaskChecks() {
  const box = $('fleet-tasks');
  if (box.children.length) return;
  const frag = document.createDocumentFragment();
  for (const [value, label] of TASK_TYPES) {
    const row = document.createElement('div');
    row.className = 'fleet-task-row';
    row.dataset.taskRow = value;
    const lab = document.createElement('label');
    lab.className = 'cb-label';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = value;
    cb.dataset.task = value;
    lab.append(cb, document.createTextNode(label));
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'btn tiny fleet-order-btn';
    up.dataset.moveTask = 'up';
    up.title = '提前启动';
    up.textContent = '↑';
    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'btn tiny fleet-order-btn';
    down.dataset.moveTask = 'down';
    down.title = '延后启动';
    down.textContent = '↓';
    row.append(lab, up, down);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

function fleetCheckedTasks() {
  return [...document.querySelectorAll('#fleet-tasks .fleet-task-row')]
    .filter((row) => row.querySelector('input')?.checked)
    .map((row) => row.dataset.taskRow);
}

function fleetTaskOrder() {
  return [...document.querySelectorAll('#fleet-tasks .fleet-task-row')].map((row) => row.dataset.taskRow);
}

function setFleetTaskOrder(order) {
  const box = $('fleet-tasks');
  const rows = new Map([...box.querySelectorAll('.fleet-task-row')].map((row) => [row.dataset.taskRow, row]));
  for (const task of order ?? []) {
    const row = rows.get(task);
    if (row) { box.appendChild(row); rows.delete(task); }
  }
  for (const row of rows.values()) box.appendChild(row);
}

function moveFleetTask(button) {
  const row = button.closest('.fleet-task-row');
  if (!row) return;
  if (button.dataset.moveTask === 'up' && row.previousElementSibling) {
    row.parentElement.insertBefore(row, row.previousElementSibling);
  } else if (button.dataset.moveTask === 'down' && row.nextElementSibling) {
    row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  buildFleetPresetRows();
  renderFleetStamp();
  saveFleetForm();
}

function fleetCfgSource() {
  return document.querySelector('input[name="fleet-cfg-src"]:checked')?.value ?? 'server';
}

/**
 * configSource='preset' 时：每个勾选的任务一行预设下拉。
 * 表单冷路径，勾选变化时整块重建可接受（与运行态面板的增量更新不是一回事）。
 */
function buildFleetPresetRows() {
  const box = $('fleet-preset-rows');
  const isPreset = fleetCfgSource() === 'preset';
  box.hidden = !isPreset;
  if (!isPreset) return;

  // 记住已选，重建后回填
  const kept = new Map();
  for (const sel of box.querySelectorAll('select')) kept.set(sel.dataset.task, sel.value);

  box.textContent = '';
  const tasks = fleetCheckedTasks();
  if (!tasks.length) {
    const hint = document.createElement('span');
    hint.className = 'muted';
    hint.textContent = '先在上方勾选任务';
    box.appendChild(hint);
    return;
  }
  for (const taskType of tasks) {
    const lab = document.createElement('label');
    lab.append(document.createTextNode(`${taskLabel(taskType)} 预设`));
    const sel = document.createElement('select');
    sel.dataset.task = taskType;
    const matches = fleetPresetCatalog().filter((p) => p.taskType === taskType);
    if (!matches.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '无该类型的预设';
      sel.appendChild(opt);
      sel.disabled = true;
    } else {
      for (const p of matches) {
        const opt = document.createElement('option');
        opt.value = String(p.id);
        opt.textContent = p.name;
        sel.appendChild(opt);
      }
      const prev = kept.get(taskType);
      if (prev && matches.some((p) => String(p.id) === prev)) sel.value = prev;
    }
    lab.appendChild(sel);
    box.appendChild(lab);
  }
}

/* —— 启动 / 停止 —— */

let fleetSmartControls;
function buildCandyControls() {
  if(!fleetSmartControls){fleetSmartControls=smartCandyControls($('fleet-candy-settings'),{prefix:'fleet-smart',onChange:saveFleetForm});fleetSmartControls.root.hidden=true;}
  const host = $('fleet-candy-weights');
  if (host.children.length) return;
  for (const [id, label, weight] of CANDY_RULES) {
    const node = document.createElement('label');
    node.textContent = label;
    const input = document.createElement('input');
    Object.assign(input, { id: `fleet-candy-weight-${id}`, type: 'number', min: '0', max: '10000', step: '1', value: String(id === 'any' ? 0 : weight) });
    node.append(input); host.append(node);
  }
}
function collectCandyCfg() {
  const enabled = $('fleet-candy-enabled').checked;
  if (enabled) for (const input of $('fleet-candy-addon').querySelectorAll('input[type="number"]')) {
    if(input.id.startsWith('fleet-candy-xl-')&&!$('fleet-candy-xl-enabled').checked||input.id.startsWith('fleet-candy-regular-')&&!$('fleet-candy-regular-enabled').checked)continue;
    if (!input.value || !input.checkValidity()) throw new Error(`自动 Candy：${input.closest('label')?.textContent.trim() ?? input.id} 数值无效`);
  }
  const type = name => ({
    enabled: $(`fleet-candy-${name}-enabled`).checked, mode: $(`fleet-candy-${name}-mode`).value,
    amount: Number($(`fleet-candy-${name}-amount`).value), reserve: Number($(`fleet-candy-${name}-reserve`).value),
    accountCap: Number($(`fleet-candy-${name}-account-cap`).value), budget: Number($(`fleet-candy-${name}-budget`).value),
  });
  const cfg = normalizeCandyConfig({ smart:fleetSmartControls?.read(), enabled, preview: $('fleet-candy-mode').value !== 'execute', strategy: $('fleet-candy-strategy').value,
    preferred: enabled ? $('fleet-candy-preferred').value : '', excluded: enabled ? $('fleet-candy-excluded').value : '',
    weights: Object.fromEntries(CANDY_RULES.map(([id]) => [id, Number($(`fleet-candy-weight-${id}`).value)])),
    minIv: Number($('fleet-candy-min-iv').value), glRank: Number($('fleet-candy-gl-rank').value), ulRank: Number($('fleet-candy-ul-rank').value),
    excludeCapped: $('fleet-candy-exclude-capped').checked, bagThreshold: Number($('fleet-candy-bag-threshold').value),
    concurrency:Number($('fleet-candy-concurrency').value||1),
    gapMs: Number($('fleet-candy-gap-sec').value) * 1000, regular: type('regular'), xl: type('xl') });
  validateCandyConfig(cfg); return cfg;
}
function renderCandyControls() {
  const enabled = $('fleet-candy-enabled').checked;
  fleetSmartControls?.refresh();
  if(fleetSmartControls)fleetSmartControls.root.hidden=$('fleet-candy-strategy').value!=='smart';
  const preview = $('fleet-candy-mode').value !== 'execute';
  $('fleet-candy-settings').hidden = !enabled;
  $('fleet-candy-status').textContent = !enabled ? '已关闭，不影响原流程' : preview ? '只预览 · 不扣糖' : '实际使用 · 不可撤销';
  $('fleet-candy-warning').textContent = preview
    ? '预览只写日志，不提交兑换。预览不会冻结下一次运行的候选；实际运行会重新读仓库和随机选择。'
    : '实际使用会消耗普通 / XL Rare Candy，无法撤销。按每号保留量、每号上限和整批预算取最小值；请确认所有设置。';
}

function collectRefill() {
  return {primaryType:$('fleet-refill-primary').value,independent:new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094',targetBattles:Number($('fleet-refill-target').value),startPoint:$('fleet-refill-start').value,pollMs:Number($('fleet-refill-poll').value)*1000,confirmMs:Number($('fleet-refill-confirm').value)*1000,enabled:new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094'||$('fleet-refill-mode').value==='individual',concurrency:Number($(new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094'?'fleet-refill-independent-slots':'fleet-refill-concurrency').value),
    onboardMs:Number($('fleet-refill-onboard').value)*60000,maxMs:Number($('fleet-refill-max').value)*60000,idleMs:Number($('fleet-refill-idle').value)*60000,
    protectMs:Number($('fleet-refill-protect').value)*60000,protectAction:$('fleet-refill-action').value,
    retryStartup:Number($('fleet-refill-retry-startup').value),retryTimeout:Number($('fleet-refill-retry-timeout').value),retryIdle:Number($('fleet-refill-retry-idle').value),
    retries:Number($('fleet-refill-retries').value),gapMs:Number($('fleet-refill-gap').value)*1000,completion:new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094'?'task':$('fleet-refill-completion').value};
}
function renderRefillControls() {
  if(new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094'){for(const id of ['fleet-tether','fleet-anchor-own','fleet-solo-on'])$(id).checked=false;}
  const available=!$('fleet-tether').checked&&!$('fleet-anchor-own').checked&&!$('fleet-solo-on').checked;
  $('fleet-refill-mode').querySelector('[value=individual]').disabled=!available;
  const independent=new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094';
  if(!independent&&$('fleet-refill-mode').value==='independent')$('fleet-refill-mode').value='batch';
  const enabled=independent||$('fleet-refill-mode').value==='individual';
  $('fleet-independent-settings').hidden=!independent;
  $('fleet-refill-options').hidden=independent;
  $('fleet-refill-mode').querySelector('[value=independent]').disabled=!available;
  $('refill-primary-label').hidden=!enabled;
  $('fleet-refill-settings').hidden=!enabled||independent;
  $('fleet-refill-onboard').closest('label').hidden=!$('fleet-onboard').checked;
  $('fleet-refill-onboard').disabled=!$('fleet-onboard').checked;
  $('fleet-refill-preview').textContent=refillRuleText({...collectRefill(),onboardEnabled:$('fleet-onboard').checked});
  $('fleet-batch-size').disabled=enabled;
  $('fleet-auto-size').disabled=enabled;
  $('fleet-battle-controls').hidden=enabled;
  $('fleet-refill-hint').textContent=!available?'此页有编队或互动角色；使用补位前请关闭这些设置，或选择整批换号。':'可同时开启新号初始化：每号先初始化再启动战斗，完成并确认下线后独立补位；共生页仍按顺序执行。';
  // The selected value is retained when a role changes, so startup validation can
  // explain the conflict instead of silently changing a saved page's behavior.
}
function collectBattleFinish() {
  return {
    raidCountEnabled: $('fleet-battle-raid-count').checked && ($('fleet-anchor-own').checked || $('fleet-solo-on').checked),
    raidCountMode: $('fleet-battle-raid-kind').value,
    mode: $('fleet-battle-mode').value,
    timeoutEnabled: $('fleet-battle-timeout').checked,
    timeoutMs: Math.max(0.1, +$('fleet-battle-max-min').value || 15) * 60000,
    thresholdEnabled: $('fleet-battle-threshold').checked,
    thresholdKind: $('fleet-battle-kind').value,
    thresholdValue: +$('fleet-battle-value').value || 1,
    pollMs: (+$('fleet-battle-poll').value || 15) * 1000,
    confirmMs: (+$('fleet-battle-confirm').value || 3) * 1000,
    observeOnly: $('fleet-battle-observe').checked,
    waitForBattle: $('fleet-battle-wait').checked,
    tailEnabled: $('fleet-battle-tail-on').checked,
    tailThresholdKind: $('fleet-battle-tail-kind').value,
    tailThresholdValue: Number($('fleet-battle-tail-value').value),
    tailMaxMs: Number($('fleet-battle-tail-min').value) * 60000,
  };
}

function renderBattleControls() {
  renderRefillControls();
  const cfg = collectBattleFinish();
  const available = $('fleet-anchor-own').checked || $('fleet-solo-on').checked;
  $('fleet-battle-raid-count').disabled = !available;
  $('fleet-battle-raid-options').hidden = !cfg.raidCountEnabled;
  $('fleet-battle-raid-hint').textContent = !available ? '开启互动或小号自主模式后可用' : cfg.raidCountEnabled ? `当前按${cfg.raidCountMode === 'wins' ? '胜利场次' : '胜利 + 失败场次'}判断；目标来自各任务 max_raids，使用下方检查间隔、门槛和时间上限。` : '未启用；原方案的完成判定保持不变。';
  $('fleet-battle-mode').disabled = cfg.raidCountEnabled;
  $('fleet-battle-wait').disabled = cfg.raidCountEnabled;
  $('fleet-battle-mode').closest('.dp-row').hidden = cfg.raidCountEnabled;
  $('fleet-battle-wait').closest('.dp-row').hidden = cfg.raidCountEnabled;
  const active = cfg.mode === 'status' || cfg.raidCountEnabled || collectRefill().enabled;
  $('fleet-battle-settings').hidden = !active;
  $('fleet-early-exit').disabled = active;
  $('fleet-soak-min').disabled = collectRefill().enabled || active && !cfg.observeOnly;
  for (const id of ['fleet-loops','fleet-gap-sec','fleet-skip-cd','fleet-dispatch-group','fleet-dispatch-gap','fleet-task-gap']) $(id).disabled = false;
  $('fleet-battle-timeout').disabled = cfg.observeOnly;
  $('fleet-battle-max-min').disabled = cfg.observeOnly || !cfg.timeoutEnabled;
  $('fleet-battle-tail').hidden = cfg.observeOnly || !cfg.timeoutEnabled;
  $('fleet-battle-tail-settings').hidden = !cfg.tailEnabled;
  $('fleet-battle-tail-value').max = cfg.tailThresholdKind === 'percent' ? '100' : '10000';
  $('fleet-battle-value').disabled = !cfg.thresholdEnabled;
  $('fleet-battle-kind').disabled = !cfg.thresholdEnabled;
  $('fleet-battle-value').max = cfg.thresholdKind === 'percent' ? '100' : '10000';
  $('fleet-battle-hint').textContent = cfg.observeOnly
    ? '仅展示状态判定，不触发提前收队；使用上方“挂机(分)”作为本批时间。'
    : `${cfg.thresholdEnabled ? '达到设定人数／比例' : '整组全部满足'}后复核收队；${cfg.timeoutEnabled ? cfg.tailEnabled ? '到时进入保护收尾，最长收尾等待到期后强制收队。' : '到达时间上限立即收队。' : '无时间上限，可随时手动停止。'}`;
}

// Match the engine's 6-second minimum and 24-hour maximum. Do not rewrite
// the field during input/autosave: users must be able to type a decimal.
function fleetSoakMinutes(raw) {
  const value = String(raw ?? '').trim() === '' ? 15 : Number(raw);
  return Math.round(Math.min(1440, Math.max(0.1, Number.isFinite(value) ? value : 15)) * 10) / 10;
}

function commitFleetSoakMinutes() {
  const raw=$('fleet-soak-min').value, n=Number(raw), valid=raw.trim()!==''&&Number.isFinite(n)&&n>=0.1&&n<=1440&&Math.abs(n*10-Math.round(n*10))<1e-6;
  const hint=$('fleet-soak-value-hint');
  if(hint)hint.textContent=valid?`${n} 分钟 = ${n*60} 秒；最少 0.1 分钟（6 秒），最多 1440 分钟。`:'请输入 0.1–1440 分钟，最多一位小数；设置检查会定位此项。';
}

function collectFleetConfig(snapshot = null) {
  const taskTypes = fleetCheckedTasks();
  const anchorCfg = collectAnchorCfg();
  const coordCfg = collectCoordCfg();
  const onFailCfg = collectOnFailCfg();
  const presetPageCfg = collectPresetPageCfg();
  const soloCfg = collectSoloCfg();
  const windowCfg = collectWindowCfg();
  const specialResearchEnabled = $('fleet-special-research').checked;
  const candy = collectCandyCfg();
  const tether = $('fleet-tether').checked;
  const leaderCfg = collectLeaderCfg(tether);
  const hasAnchorTasks = anchorCfg.anchorPlans.some((plan) => plan.taskTypes.length > 0);
  const hasLeaderTasks = leaderCfg.leaderPlanEnabled && leaderCfg.leaderTaskTypes.length > 0;
  if (!taskTypes.length && !hasLeaderTasks && !hasAnchorTasks
      && !coordCfg.coordEnabled && !specialResearchEnabled && !candy.enabled) {
    throw new Error('请至少勾选一个任务，或开启「坐标轮换」/「Special Research」/「自动 Candy」');
  }

  const configSource = fleetCfgSource();
  const presetIds = {};
  if (configSource === 'preset') {
    for (const taskType of taskTypes) {
      const sel = document.querySelector(`#fleet-preset-rows select[data-task="${taskType}"]`);
      if (!sel || !sel.value) throw new Error(`任务「${taskLabel(taskType)}」未选择预设`);
      const preset=fleetPresetCatalog().find(p=>String(p.id)===sel.value&&p.taskType===taskType);
      if(!preset)throw new Error(`任务「${taskLabel(taskType)}」的预设不属于所选预设库，请重新选择`);
      presetIds[taskType] = sel.value;
    }
  }
  const poolMode = document.querySelector('input[name="fleet-pool"]:checked')?.value ?? 'all';
  // poolIds 传空数组 = 引擎用全部 credentials（保留账号由引擎剔除）
  const accountSelection=poolMode==='names'?{text:$('fleet-name-text').value,field:$('fleet-name-field').value,skipMissing:$('fleet-name-skip').checked}:null;
  const named=accountSelection?resolveAccountSelection(accountSelection,S.credentials,[...S.keepProtected]):null;
  if(named)accountSelection.expected=named.rows.filter(r=>['matched','duplicate'].includes(r.status)).map(({name,id})=>({name,id}));
  const poolIds = poolMode==='names'?named.ids:poolMode === 'selected'
    ? [...(snapshot?._selectedIds ?? S.selected)].map(Number).filter((id) => !S.keepProtected.has(id))
    : poolMode === 'range'
      ? fleetRangeSlice().ids
      : [];
  if (poolMode === 'selected' && !poolIds.length) {
    throw new Error('「只用当前选中」需要先在账号管理里勾选账号（保留账号不算）');
  }
  if (poolMode === 'range' && !poolIds.length) {
    throw new Error('序号范围内没有可用账号（可能全是保留账号或范围为空）');
  }

  const anchorIds = fleetAnchorIds();
  if (anchorIds.some((id) => poolIds.includes(id))) {
    throw new Error('打团大号不能同时出现在账号池里（它们常驻在线、不参与轮换）');
  }

  const cfg = {
    poolIds,
    releaseUnusedOnline: $('fleet-release-unused').checked,
    accountSelection,
    anchorIds,
    ...anchorCfg,
    healBeforeTasks: $('fleet-heal-before').checked,
    ...coordCfg,
    ...onFailCfg,
    ...presetPageCfg,
    ...soloCfg,
    ...windowCfg,
    batchSize: Math.max(1, +$('fleet-batch-size').value || 20),
    autoBatchSize: $('fleet-auto-size').checked,
    // Preserve requested concurrency across plan upgrades and downgrades.
    activateConcurrency: parallelCount({concurrency: +$('fleet-login-concurrency').value}),
    reserve: Math.max(0, +$('fleet-reserve').value || 0),
    tether,
    taskTypes,
    configSource,
    presetIds,
    ...leaderCfg,
    // Chrome alarm 的可靠下限是 30 秒，所以允许从 0.5 分钟开始，并保留小数。
    recoveryIdleMs: (+$('fleet-recovery-idle').value || 2) * 60000,
    recoveryTotalMs: (+$('fleet-recovery-total').value || 20) * 60000,
    soakMs: fleetSoakMinutes($('fleet-soak-min').value) * 60_000,
    earlyExit: $('fleet-early-exit').checked,
    battleFinish: collectBattleFinish(),
    refill:collectRefill(),
    loops: Math.max(1, +$('fleet-loops').value || 1),
    batchGapMs: secToMs($('fleet-gap-sec').value),
    skipCooldownMs: Math.max(0, +$('fleet-skip-cd').value || 0) * 60_000,
    dispatchGroupSize: Math.max(0, +$('fleet-dispatch-group').value || 0),
    dispatchGapMs: secToMs($('fleet-dispatch-gap').value),
    taskGapMs: secToMs($('fleet-task-gap').value),
    stampPollMs: Number($('fleet-stamp-poll').value) * 1000,
    stampReadConcurrency: Number($('fleet-stamp-concurrency').value),
    stampAuto: $('fleet-stamp-auto').checked,
    stampScope: document.querySelector('input[name="fleet-stamp-scope"]:checked')?.value ?? 'rewarded',
    stampRallyId: $('fleet-stamp-rally').value,
    stampCatchOnlyShiny: $('fleet-stamp-shiny').checked,
    stampSendNotification: $('fleet-stamp-notification').checked,
    stampEndMode: $('fleet-stamp-end').value,
    accountOrder: $('fleet-account-order').value,
    onboardEnabled: $('fleet-onboard').checked,
    onboardTeam: +$('fleet-onboard-team').value || 0,
    onboardNickname: $('fleet-onboard-name').value,
    specialResearchEnabled,
    candy,
    specialResearchRetryMs: Math.min(300_000, secToMs($('fleet-special-research-retry-sec').value)),
    specialResearchFocusGapMs: Math.min(30_000, secToMs($('fleet-special-research-focus-gap-sec').value)),
    // 3.16.21 风格严格语义：缺号/缺 Tether/缺任务都要同批重试，清不干净不进下一批。
    strictBatch: true,
    batchAttempts: 3,
    tetherAttempts: 3,
    taskAttempts: 3,
    cleanupAttempts: 3,
  };
  if(cfg.refill.enabled)for(const input of $('fleet-refill-settings').querySelectorAll('input')) {
    if(input.value===''||!input.checkValidity())throw new Error('请检查补位规则：'+input.closest('label').textContent);
  }
  validateRefill(cfg);
  return cfg;
}

async function fleetStart() {
  const btn = $('btn-fleet-start');
  if (document.querySelector('.start-dialog')) return;

  // Token 失效时只恢复已经冻结的断点，绝不重读表单或另起一轮。
  if (S.fleet?.canResume) {
    btn.disabled = true;
    const resp = await send({ cmd: 'resumeFleet' });
    if (!resp.ok) {
      btn.disabled = false;
      toast(`恢复断点失败：${resp.error}`);
      return;
    }
    toast('已从登录失效断点继续', 'ok');
    return;
  }

  try { await refreshFleetBudget(); } catch(error) { toast('启动前名额核对失败：'+error.message); return; }
  saveActiveSymPage();
  const setupIssues=planDiagnostics?.check()??[];if(setupIssues.some(r=>r.severity==='error')){planDiagnostics.show();return;}
  let cfg;
  try {
    cfg = buildRunnableCfg();
  } catch (err) {
    planDiagnostics?.addError(err);
    return;
  }

  const submit = async () => {
  btn.disabled = true;
  const resp = await send({ cmd: 'startFleet', cfg,source:loadedSchemeVersion });
  if (!resp.ok) {
    btn.disabled = false;
    toast(`启动轮换失败：${resp.error}`);
    return;
  }
  try{localStorage.setItem('pf-last-start-routes',JSON.stringify(routeSummary));}catch{}
  if (resp.data?.queuedRestart) {
    toast('已接受重新开始：后台正在清理旧轮换，干净后会自动启动新配置，无需再点', 'ok');
    return;
  }
  toast(`${symState.enabled ? '共生轮换' : '轮换'}已启动 #${resp.data?.fleetId ?? '?'}`, 'ok');
  if ($('tab-run')) switchTab('run');
  };
  const pages = cfg.symbiosis?.enabled ? cfg.symbiosis.pages : [{ name: '当前配置', cfg }];
  const routeSummary=await Promise.all(pages.map(async page=>{
    const rows=page.cfg.coordEnabled?page.cfg.coordPoints||[]:[];
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rows.map(p=>[p.lat,p.lon]))));
    return {name:page.name,count:rows.length,hash:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')};
  }));
  let previousRoutes=[];try{previousRoutes=JSON.parse(localStorage.getItem('pf-last-start-routes')||'[]');}catch{}
  if (await reviewStart(pages, id => { const i=S.credentials.findIndex(c=>Number(c.id)===Number(id));return i<0?`CID ${id}`:`#${i+1} ${S.credentials[i].label || S.credentials[i].auth_username || id}`; }, TASK_LABELS, {routeSummary,previousRoutes,keepIds:[...S.keepProtected],outerLoops:cfg.symbiosis?.outerLoops??cfg.symbiosis?.loops??1})) await submit();
}

function fleetStop() {
  showConfirm('停止轮换：将停止本批任务、解除编队并下线本批账号（保留账号除外）', async () => {
    const btn = $('btn-fleet-stop');
    btn.disabled = true;
    const resp = await send({ cmd: 'stopFleet' });
    if (!resp.ok) {
      btn.disabled = false;
      toast(`停止轮换失败：${resp.error}`);
      return;
    }
    toast(resp.data?.pending ? '停止请求已接收，后台正在收队；请查看运行状态' : '轮换已停止，账号已收队', 'ok');
  });
}

/**
 * 序号范围取号：序号 = 账号列表里的第几行（1 起算，与界面所见顺序一致），不是 label 里的数字。
 * label 命名并不统一（ARex01 / Arex0001 / E1 / EA10 混排），按 label 解析范围必然出错，
 * 所以用位置 + 实时预览"E4 → E24"让用户自己确认边界。
 */
function fleetRangeSlice() {
  const total = S.credentials.length;
  const from = Math.min(Math.max(1, Math.floor(+$('fleet-range-from').value) || 1), Math.max(1, total));
  const to = Math.min(Math.max(from, Math.floor(+$('fleet-range-to').value) || from), Math.max(1, total));
  const slice = S.credentials.slice(from - 1, to);
  return { from, to, slice, ids: slice.filter((c) => !S.keepProtected.has(c.id)).map((c) => c.id) };
}

/* ---------------- 轮换表单记忆 ---------------- */

const RELEASE_UNUSED_KEY = 'pokefleet_release_unused_online';
const FLEET_FORM_KEY = 'pokefleet_fleet_form';
const FLEET_SYM_KEY = 'pokefleet_symbiosis_pages_v1';
let savedFleetForm = null;
let fleetFormRestored = false;
let saveFormTimer = null;
let rolePresetControls = null;
let defaultFleetSnapshot = null;
let symState = { enabled: false, loops: 1, pages: [], activeId: null };

function fleetFormEls() {
  return [...document.querySelectorAll('#fleet-form input, #fleet-form select, #fleet-form textarea')]
    .filter((el) => !el.closest('#fleet-symbiosis-box') && !el.dataset.fleetTransient);
}

/** radio 同名不同值，得把 value 并进 key，否则一组只能存下一个。 */
function fleetFormKey(el) {
  if (el.type === 'radio') return el.name ? `${el.name}=${el.value}` : null;
  if (el.dataset.task && el.tagName === 'SELECT') return `fleet-preset=${el.dataset.task}`;
  if (el.dataset.solotask && el.tagName === 'SELECT') return `fleet-solo-preset=${el.dataset.solotask}`;
  if (el.dataset.ltask && el.tagName === 'SELECT') return `fleet-leader-preset=${el.dataset.ltask}`;
  if (el.dataset.atask && el.tagName === 'SELECT') {
    return `fleet-anchor-${el.dataset.anchorSlot || 'primary'}-preset=${el.dataset.atask}`;
  }
  return el.id || null;
}

function captureFleetSnapshot() {
  const out = {
    _taskOrder: fleetTaskOrder(),
    _checkedTasks: fleetCheckedTasks(),
    _anchorTaskOrderBySlot: Object.fromEntries(Object.keys(ANCHOR_SLOTS).map(
      (slot) => [slot, anchorAllTaskOrder(slot)],
    )),
    _anchorCheckedTasksBySlot: Object.fromEntries(Object.keys(ANCHOR_SLOTS).map(
      (slot) => [slot, anchorTaskOrder(slot)],
    )),
    _anchorBundleConfigsBySlot: structuredClone(S.anchorBundleConfigs),
    _anchorBundleMetaBySlot: structuredClone(S.anchorBundleMeta),
    _leaderTaskOrder: leaderAllTaskOrder(),
    _leaderCheckedTasks: leaderTaskOrder(),
    // 独立小号的任务顺序与勾选。任务网格是动态建的，通用快照扫不到 ——
    // 车头/大号都各自存了一份，我上一版漏了这层，导致载入方案后
    // 独立小号的配置整个丢失（表现为完全没生效）。
    _soloBundleConfigs: structuredClone(S.soloBundleConfigs),
    _soloBundleMeta: structuredClone(S.soloBundleMeta),
    _soloTaskOrder: soloAllTaskOrder(),
    _soloCheckedTasks: soloTaskOrder(),
    _leaderBundleConfigs: structuredClone(S.leaderBundleConfigs),
    _leaderBundleMeta: structuredClone(S.leaderBundleMeta),
    _selectedIds: [...S.selected],
  };
  for (const el of fleetFormEls()) {
    const key = fleetFormKey(el);
    if (!key) continue;
    out[key] = key === 'fleet-preset-page' && pendingFleetPresetPageId
      ? pendingFleetPresetPageId
      : ((el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value);
  }
  return out;
}

function applyFleetSnapshot(snapshot) {
  if(snapshot)snapshot={...snapshot,"fleet-name-field":"auto"};
  if(snapshot)snapshot={"fleet-pool=names":false,"fleet-name-text":"","fleet-name-field":"auto","fleet-name-skip":false,...snapshot};
  if (!snapshot) return;
  if(new URL(location.href).searchParams.get('group')==='g_00000000000000000000000000000094')snapshot={...snapshot,'fleet-tether':false,'fleet-anchor-own':false,'fleet-solo-on':false,'fleet-refill-mode':'independent','fleet-cfg-src=server':false,'fleet-cfg-src=assigned':false,'fleet-cfg-src=preset':true,'fleet-reserve':0};
  snapshot = migrateLegacyTaskIds(snapshot);
  pendingSoloPresetIds = { ...snapshot._resolvedCfg?.soloPresetIds,
    ...Object.fromEntries(Object.entries(snapshot).filter(([key]) => key.startsWith('fleet-solo-preset=')).map(([key,value]) => [key.slice('fleet-solo-preset='.length),value])) };
  // Old pages lack Candy fields: restore safe defaults instead of inheriting the
  // previous page's enabled/execute state. Only the new add-on is reset here.
  if(snapshot['fleet-refill-retry-startup']==null&&snapshot['fleet-refill-retries']!=null)snapshot={...snapshot,'fleet-refill-retry-startup':snapshot['fleet-refill-retries']};
  snapshot = { ...Object.fromEntries(Object.entries(defaultFleetSnapshot ?? {}).filter(([k]) => k.startsWith('fleet-coord-') || k === 'fleet-heal-before' || k === 'fleet-stop-researcher' || k.startsWith('fleet-refill-') || k.startsWith('fleet-recovery-') || k.startsWith('fleet-candy-') || k.startsWith('fleet-smart-') || k.startsWith('fleet-battle-') || ['fleet-window-prelogin', 'fleet-stamp-end', 'fleet-stamp-poll', 'fleet-stamp-concurrency', 'fleet-account-order', 'fleet-coord-concurrency'].includes(k))), ...snapshot };
  for (const slot of Object.keys(ANCHOR_SLOTS)) {
    const sourceName = anchorDef(slot).sourceName;
    for (const value of ['bundle', 'inherit', 'server', 'preset', 'assigned']) {
      const fresh = `${sourceName}=${value}`;
      const old = `fleet-anchor-src=${value}`;
      if (!(fresh in snapshot) && old in snapshot) snapshot[fresh] = snapshot[old];
    }
    for (const [taskType] of TASK_TYPES) {
      const fresh = `fleet-anchor-${slot}-preset=${taskType}`;
      const old = `fleet-anchor-preset=${taskType}`;
      if (!(fresh in snapshot) && old in snapshot) snapshot[fresh] = snapshot[old];
    }
  }
  const resolvedPlans = Array.isArray(snapshot._resolvedCfg?.anchorPlans)
    ? snapshot._resolvedCfg.anchorPlans : [];
  const resolvedBundleConfigs = Object.fromEntries(Object.keys(ANCHOR_SLOTS).map((slot) => {
    const plan = resolvedPlans.find((p) => p?.slot === slot || p?.role === slot);
    return [slot, plan?.bundleConfigs ?? {}];
  }));
  normalizeAnchorBundleState(
    snapshot._anchorBundleConfigsBySlot
      ?? snapshot._anchorBundleConfigs
      ?? (resolvedPlans.length ? resolvedBundleConfigs : snapshot._resolvedCfg?.anchorBundleConfigs)
      ?? {},
    snapshot._anchorBundleMetaBySlot ?? snapshot._anchorBundleMeta ?? null,
  );
  S.leaderBundleConfigs = structuredClone(
    snapshot._leaderBundleConfigs ?? snapshot._resolvedCfg?.leaderBundleConfigs ?? {},
  );
  S.leaderBundleMeta = structuredClone(snapshot._leaderBundleMeta ?? null);
  S.soloBundleConfigs = structuredClone(
    snapshot._soloBundleConfigs ?? snapshot._resolvedCfg?.soloBundleConfigs ?? {},
  );
  S.soloBundleMeta = structuredClone(snapshot._soloBundleMeta ?? null);
  buildFleetTaskChecks();
  buildLeaderTaskGrid();
  buildSoloTaskGrid();
  for (const slot of Object.keys(ANCHOR_SLOTS)) buildAnchorTaskGrid(slot);
  setFleetTaskOrder(snapshot._taskOrder ?? []);
  const resolvedLeaderTasks = snapshot._resolvedCfg?.leaderTaskTypes;
  const legacyLeaderEnabled = snapshot['fleet-leader-bundle-on'] === true
    || snapshot._resolvedCfg?.leaderBundleEnabled === true;
  const migratedLeaderOrder = snapshot._leaderTaskOrder
    ?? resolvedLeaderTasks
    ?? (legacyLeaderEnabled ? Object.keys(S.leaderBundleConfigs ?? {}) : []);
  setLeaderTaskOrder(migratedLeaderOrder);
  for (const slot of Object.keys(ANCHOR_SLOTS)) {
    setAnchorTaskOrder(slot, snapshot._anchorTaskOrderBySlot?.[slot] ?? snapshot._anchorTaskOrder ?? []);
  }

  // 独立小号：顺序 → 勾选 → 重绘。三步都要，缺一个配置就丢。
  setSoloTaskOrder(snapshot._soloTaskOrder ?? snapshot._resolvedCfg?.soloTaskTypes ?? []);
  const checkedSolo = snapshot._soloCheckedTasks ?? snapshot._resolvedCfg?.soloTaskTypes;
  if (Array.isArray(checkedSolo)) {
    const want = new Set(checkedSolo);
    for (const cb of document.querySelectorAll('#fleet-solo-tasks input[data-solotask]')) {
      cb.checked = want.has(cb.value);
    }
  }

  const checkedTasks = snapshot._checkedTasks ?? snapshot._resolvedCfg?.taskTypes;
  if (Array.isArray(checkedTasks)) {
    const wanted = new Set(checkedTasks);
    for (const cb of document.querySelectorAll('#fleet-tasks input[data-task]')) cb.checked = wanted.has(cb.value);
  }
  const checkedLeaderTasks = snapshot._leaderCheckedTasks
    ?? resolvedLeaderTasks
    ?? (legacyLeaderEnabled ? (Object.keys(S.leaderBundleConfigs ?? {}).length
      ? Object.keys(S.leaderBundleConfigs) : checkedTasks) : null);
  if (Array.isArray(checkedLeaderTasks)) {
    const wanted = new Set(checkedLeaderTasks);
    for (const cb of $('fleet-leader-tasks').querySelectorAll('input[data-ltask]')) {
      cb.checked = wanted.has(cb.value);
    }
  }
  for (const slot of Object.keys(ANCHOR_SLOTS)) {
    const plan = resolvedPlans.find((p) => p?.slot === slot || p?.role === slot);
    const checkedAnchorTasks = snapshot._anchorCheckedTasksBySlot?.[slot]
      ?? snapshot._anchorCheckedTasks
      ?? plan?.taskTypes
      ?? snapshot._resolvedCfg?.anchorTaskTypes;
    if (Array.isArray(checkedAnchorTasks)) {
      const wanted = new Set(checkedAnchorTasks);
      for (const cb of $(anchorDef(slot).tasksId).querySelectorAll('input[data-atask]')) {
        cb.checked = wanted.has(cb.value);
      }
    }
  }

  const applyValues = () => {
    for (const el of fleetFormEls()) {
      const key = fleetFormKey(el);
      if (!key || !(key in snapshot)) continue;
      if (el.type === 'checkbox' || el.type === 'radio') {
        el.checked = !!snapshot[key];
      } else if (el.tagName === 'SELECT') {
        if (key === 'fleet-stamp-rally') restoreStampPin(el, snapshot[key]);
        if ([...el.options].some((o) => o.value === String(snapshot[key]))) el.value = String(snapshot[key]);
        else if(el.dataset.task||el.dataset.solotask||el.dataset.ltask||el.dataset.atask){
          const wanted=String(snapshot[key]||''),task=el.dataset.task||el.dataset.solotask||el.dataset.ltask||el.dataset.atask;
          const known=[...(S.presets||[]),...(S.presetPages||[]).flatMap(p=>p.presets||[])].filter(p=>String(p.id)===wanted&&p.taskType===task);
          const matches=known.length&&known.every(p=>p.name===known[0].name)?fleetPresetCatalog().filter(p=>p.taskType===task&&p.name===known[0].name):[];
          if(matches.length===1)el.value=String(matches[0].id);
          else {const missing=document.createElement('option');missing.value=wanted;missing.textContent='原预设已失效，请重新选择';el.prepend(missing);el.value=wanted;}
        }
      } else {
        el.value = snapshot[key];
      }
    }
  };

  // 「预设配置页」的 option 来自 S.presetPages，是动态创建的。必须先重建再回填；
  // 否则给不存在的 option 赋值时浏览器会把 value 清空，造成共生页选择保存了却不生效。
  renderFleetPresetPageSelect(snapshot['fleet-preset-page'] ?? snapshot._resolvedCfg?.presetPageId ?? '');
  rolePresetControls?.restore(snapshot);

  // v1.7.4 只有“车头独立 Bundle”开关。升级后把它平滑迁移成完整独立方案，
  // 已导入的配置和任务不会丢失。
  if (!("fleet-leader-own" in snapshot) && legacyLeaderEnabled) {
    snapshot['fleet-leader-own'] = true;
    snapshot['fleet-leader-src=bundle'] = true;
    snapshot['fleet-leader-src=inherit'] = false;
  }

  applyValues();
  buildFleetPresetRows(); // 预设下拉是动态生成的，生成后再回填一次
  buildLeaderPresetRows();
  buildSoloPresetRows();   // 独立小号的预设下拉同样是动态生成的，不建就回填不上
  for (const slot of Object.keys(ANCHOR_SLOTS)) buildAnchorPresetRows(slot);
  applyValues();
  commitFleetSoakMinutes();
  renderFleetForm();
  renderFleetStamp();
  renderFleetOnboard();
  renderFleetRange();
  renderFleetAnchors();
  renderLeaderTaskBox();
  renderSoloBox();
  renderAnchorTaskBox();
  for (const slot of Object.keys(ANCHOR_SLOTS)) renderAnchorBundleResult(slot);
  renderLeaderBundleResult();
  renderCoordHint();
  renderOnFailHint();
  renderSpecialResearchHint();
  renderPresetPageHint();
  renderWindowStrip();
  renderCandyControls();
  renderBattleControls();
}

function activeSymPage() {
  return symState.pages.find((p) => p.id === symState.activeId) ?? symState.pages[0] ?? null;
}

let fleetWriteChain = Promise.resolve(), fleetSaveRevision = 0;
function pageSaveStatus(state, error = '') { document.dispatchEvent(new CustomEvent('pokefleet:page-save',{detail:{state,error}})); }
function writeFleetPage(values) {
  const revision = ++fleetSaveRevision, copy = structuredClone(values);
  pageSaveStatus('pending');
  const write = fleetWriteChain.catch(()=>{}).then(()=>chrome.storage.local.set(copy));
  fleetWriteChain = write;
  write.then(()=>{if(revision===fleetSaveRevision)pageSaveStatus('saved');}, error=>{if(revision===fleetSaveRevision)pageSaveStatus('error',error?.message||String(error));});
  return write;
}
function persistSymState() {
  return writeFleetPage({ [FLEET_SYM_KEY]: symState }).catch(() => {});
}

function saveActiveSymPage() {
  clearTimeout(saveFormTimer);
  const page = activeSymPage();
  if (!page) return;
  const name = $('fleet-sym-page-name').value.trim() || page.name || '任务页';
  page.name = name;
  page.snapshot = captureFleetSnapshot();
  symState.enabled = $('fleet-sym-enabled').checked;
  symState.loops = Math.max(1, +$('fleet-sym-loops').value || 1);
  savedFleetForm = page.snapshot;
  const write = writeFleetPage({ [FLEET_FORM_KEY]: page.snapshot, [FLEET_SYM_KEY]: symState });
  renderSymPages();
  return write.catch(() => false);
}

function renderSymPages() {
  $('fleet-sym-enabled').checked = !!symState.enabled;
  $('fleet-sym-loops').value = String(Math.max(1, symState.loops || 1));
  const current = activeSymPage();
  $('fleet-sym-page-name').value = current?.name ?? '任务页 1';
  $('btn-fleet-sym-delete').disabled = symState.pages.length <= 1;

  const box = $('fleet-sym-pages');
  box.textContent = '';
  symState.pages.forEach((page, index) => {
    const wrap = document.createElement('div');
    wrap.className = `fleet-sym-page${page.id === symState.activeId ? ' active' : ''}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn tiny fleet-sym-page-open';
    open.dataset.symOpen = page.id;
    open.textContent = `${index + 1}. ${page.name}`;
    const up = document.createElement('button');
    up.type = 'button'; up.className = 'btn tiny'; up.dataset.symMove = 'up'; up.dataset.symId = page.id; up.textContent = '↑';
    const down = document.createElement('button');
    down.type = 'button'; down.className = 'btn tiny'; down.dataset.symMove = 'down'; down.dataset.symId = page.id; down.textContent = '↓';
    up.disabled = index === 0;
    down.disabled = index === symState.pages.length - 1;
    wrap.append(open, up, down);
    box.appendChild(wrap);
  });
}

function switchSymPage(id) {
  if (id === symState.activeId) return;
  saveActiveSymPage();
  const target = symState.pages.find((p) => p.id === id);
  if (!target) return;
  symState.activeId = id;
  applyFleetSnapshot(target.snapshot);
  persistSymState();
  renderSymPages();
}

function addSymPage(copyCurrent = false) {
  saveActiveSymPage();
  const source = copyCurrent ? activeSymPage()?.snapshot : defaultFleetSnapshot;
  const page = {
    id: `sym_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: copyCurrent ? `${activeSymPage()?.name ?? '任务页'} 副本` : `任务页 ${symState.pages.length + 1}`,
    snapshot: structuredClone(source ?? captureFleetSnapshot()),
  };
  symState.pages.push(page);
  symState.activeId = page.id;
  applyFleetSnapshot(page.snapshot);
  persistSymState();
  renderSymPages();
}

function deleteSymPage() {
  if (symState.pages.length <= 1) return;
  const at = Math.max(0, symState.pages.findIndex((p) => p.id === symState.activeId));
  symState.pages.splice(at, 1);
  const next = symState.pages[Math.min(at, symState.pages.length - 1)];
  symState.activeId = next.id;
  applyFleetSnapshot(next.snapshot);
  persistSymState();
  renderSymPages();
}

function moveSymPage(id, direction) {
  saveActiveSymPage();
  const at = symState.pages.findIndex((p) => p.id === id);
  const to = direction === 'up' ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= symState.pages.length) return;
  [symState.pages[at], symState.pages[to]] = [symState.pages[to], symState.pages[at]];
  persistSymState();
  renderSymPages();
}

/** 输入框每敲一下都写 storage 太浪费，攒 300ms 一起写。 */
function saveFleetForm() {
  clearTimeout(saveFormTimer);
  fleetSaveRevision++;
  pageSaveStatus('pending');
  saveFormTimer = setTimeout(() => {
    const out = captureFleetSnapshot();
    savedFleetForm = out;
    const page = activeSymPage();
    if (page) {
      page.snapshot = out;
      page.name = $('fleet-sym-page-name').value.trim() || page.name;
      symState.enabled = $('fleet-sym-enabled').checked;
      symState.loops = Math.max(1, +$('fleet-sym-loops').value || 1);
      renderSymPages();
    }
    void writeFleetPage({ [FLEET_FORM_KEY]: out, [FLEET_SYM_KEY]: symState }).catch(() => {});
  }, 300);
}

function applyFleetForm() {
  applyFleetSnapshot(activeSymPage()?.snapshot ?? savedFleetForm);
}

async function restoreFleetForm() {
  const got = await chrome.storage.local.get([FLEET_FORM_KEY, FLEET_SYM_KEY, RELEASE_UNUSED_KEY]).catch(() => ({}));
  const release = $('fleet-release-unused');
  release.checked = got?.[RELEASE_UNUSED_KEY] === true;
  release.onchange = () => chrome.storage.local.set({[RELEASE_UNUSED_KEY]: release.checked}).catch(err => toast(String(err)));
  savedFleetForm = got?.[FLEET_FORM_KEY] ?? null;
  const raw = got?.[FLEET_SYM_KEY];
  if (raw && Array.isArray(raw.pages) && raw.pages.length) {
    symState = {
      enabled: !!raw.enabled,
      loops: Math.max(1, +raw.loops || 1),
      pages: raw.pages.map((p, i) => ({
        id: String(p.id || `sym_saved_${i}`),
        name: String(p.name || `任务页 ${i + 1}`),
        snapshot: p.snapshot && typeof p.snapshot === 'object' ? p.snapshot : structuredClone(savedFleetForm ?? defaultFleetSnapshot),
      })),
      activeId: String(raw.activeId || raw.pages[0].id || 'sym_saved_0'),
    };
    if (!symState.pages.some((p) => p.id === symState.activeId)) symState.activeId = symState.pages[0].id;
  } else {
    const first = {
      id: `sym_${Date.now().toString(36)}`,
      name: '任务页 1',
      snapshot: structuredClone(savedFleetForm ?? defaultFleetSnapshot ?? captureFleetSnapshot()),
    };
    symState = { enabled: false, loops: 1, pages: [first], activeId: first.id };
  }
  applyFleetForm();
  renderSymPages();
  persistSymState();
}

/** 账号初始化面板：勾上才展开队伍/取名两个选择，并说明它排在所有任务之前。 */
function renderFleetOnboard() {
  const on = $('fleet-onboard').checked;
  $('fleet-onboard-team').disabled = !on;
  $('fleet-onboard-name').disabled = !on;
  $('fleet-onboard-hint-row').hidden = !on;
  if (!on) return;
  const team = $('fleet-onboard-team').selectedOptions[0]?.textContent ?? '随机';
  const named = $('fleet-onboard-name').value === '{rand}';
  $('fleet-onboard-hint').textContent =
    `每批上号后先跑这一步（排在编队和所有任务之前）：没选队或没名字的号会被${named ? '随机取名并' : ''}分配队伍（${team}）。`
    + '已经初始化过的号自动跳过。单号补位按每号独立初始化、读回确认后开战；初始化限时单独设置，不占用战斗运行时间。新号尚无名字时请选随机生成。';
}

/**
 * 拉当前可用的集章活动填进下拉。列表每周会变，所以不能写死，只能现拉；
 * 而接口要求号在线才返回数据，所以拿一个在线的号去问。
 */
let stampListRequest=0;
async function refreshStampRallies() {
  const revision=++stampListRequest,sel=$('fleet-stamp-rally'),source=$('stamp-list-source');
  const online=[...S.sessions.keys()].filter(id=>isOnline(S.sessions.get(id))).slice(0,2);
  source.textContent='正在核对活动列表…';
  let error='需要至少一个在线账号';
  for(const id of online){
    try{
      const resp=await send({cmd:'listStampRallies',credentialId:id});
      if(revision!==stampListRequest)return;
      if(!resp.ok)throw Error(resp.error);
      const counts=updateStampOptions(sel,resp.data);
      source.textContent='CID '+id+' · '+new Date().toLocaleTimeString()+' · 可选 '+counts.available+' · 过期 '+counts.expired+' · 其他 '+counts.other;
      renderFleetStamp();return;
    }catch(e){if(revision!==stampListRequest)return;error=e.message;}
  }
  const pin=sel.value;sel.replaceChildren(new Option('— 自动挑（按上面的规则）—',''));
  restoreStampPin(sel,pin,'本次读取失败，待核对');
  source.textContent='活动列表未更新 · '+error;toast(source.textContent);
}
/** 集章面板只在勾了「集章」时出现；rally_id 由引擎按号现算，这里只给策略开关。 */
function renderFleetStamp() {
  const checked = id => !!$(id)?.querySelector('input[value="stamp_rally"]:checked');
  const on = checked('fleet-tasks') || ($('fleet-tether').checked && $('fleet-leader-own').checked && checked('fleet-leader-tasks'))
    || ($('fleet-solo-on').checked && checked('fleet-solo-tasks'))
    || ($('fleet-anchor-own').checked && (($('fleet-anchor-1').value && checked('fleet-anchor-primary-tasks')) || ($('fleet-anchor-2').value && checked('fleet-anchor-secondary-tasks'))));
  $('fleet-stamp-row').hidden = !on;
  $('fleet-stamp-hint-row').hidden = !on;
  $('fleet-stamp-pick-row').hidden = !on;
  $('fleet-stamp-end-row').hidden = !on;
  $('fleet-stamp-poll-row').hidden = !on;
  if (!on) return;
  const auto = $('fleet-stamp-auto').checked;
  const pinned = $('fleet-stamp-rally').value;
  // 关掉自动挑选后引擎根本不读 rally_id，下拉留着能点只会误导
  $('fleet-stamp-rally').disabled = !auto;
  $('btn-stamp-refresh').disabled = !auto;
  // 完成目标也适用于指定活动及预设活动。
  for (const r of document.querySelectorAll('input[name="fleet-stamp-scope"]')) r.disabled = false;
  const scope = document.querySelector('input[name="fleet-stamp-scope"]:checked')?.value ?? 'rewarded';
  $('fleet-stamp-hint').textContent = $('fleet-stamp-end').value === 'timer' ? '按设定时长运行；活动完成后可继续其他活动，无活动不重试。异常会记录并按无人值守规则处理。' : !auto
    ? '使用「配置来源」里的活动（需自带 rally_id），按上方目标判断完成；Timer 是运行上限。'
    : pinned
      ? '仅执行指定活动，按上方目标完成后收队；要盖满所有站点，请选择「所有没盖满的」。Timer 是运行上限。'
      : (scope === 'rewarded'
        ? '每次派发前拉该号的集章列表，挑一个「奖励还没领完」的去做，站点少的优先。奖励领完后接下一个，无活动则正常换批；Timer 仅作上限。'
        : '挑一个「还没盖满」的去做，站点少的优先 —— 所以 Poké Lid(476)、LEGO(213) 这类会排在队尾，想专攻请在下面点名。');
}

/** 打团大号：主/副角色固定，配置与任务分别保存；账号 ID 仍按停止顺序返回。 */
function fleetAnchorIds() {
  return [$('fleet-anchor-1').value, $('fleet-anchor-2').value]
    .map((v) => +v)
    .filter((v) => Number.isFinite(v) && v > 0)
    .filter((v, i, a) => a.indexOf(v) === i);
}

function anchorPickerParts(slot) {
  const suffix = slot === 'secondary' ? '2' : '1';
  return {
    select: $(`fleet-anchor-${suffix}`),
    search: $(`fleet-anchor-search-${suffix}`),
    info: $(`fleet-anchor-search-info-${suffix}`),
  };
}

/** 主/副大号各自可按保存标签、Username 或与账号列表一致的 #序号过滤。 */
function renderAnchorPicker(slot) {
  const { select, search, info } = anchorPickerParts(slot);
  const selected = select.value;
  const q = accountSearchKey(committedSearchValue(search));
  const matches = S.credentials.filter((c, index) => {
    if (!q) return true;
    return accountSearchKey(c.label).includes(q)
      || accountSearchKey(c.auth_username).includes(q)
      || `#${index + 1}`.includes(q)
      || String(index + 1) === q.replace(/^#/, '');
  });

  select.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— 不设置 —';
  select.appendChild(none);

  // 搜索词可能不命中当前已选号。仍保留这个 option，避免仅仅搜索就把大号配置抹掉。
  const current = selected ? S.credById.get(Number(selected)) : null;
  if (current && !matches.some((c) => String(c.id) === selected)) {
    const opt = document.createElement('option');
    opt.value = selected;
    opt.textContent = `当前：${current.label ?? current.id} — ${current.auth_username ?? ''}`;
    select.appendChild(opt);
  }
  for (const c of matches) {
    const index = S.credentials.indexOf(c) + 1;
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = `#${index} ${c.label ?? c.id} — ${c.auth_username ?? ''}`;
    select.appendChild(opt);
  }
  if (selected && [...select.options].some((o) => o.value === selected)) select.value = selected;
  select.disabled = S.credentials.length === 0;
  info.textContent = q ? `${matches.length}/${S.credentials.length}` : `共 ${S.credentials.length}`;
}

function renderFleetAnchors() {
  renderAnchorPicker('primary');
  renderAnchorPicker('secondary');
  const ids = fleetAnchorIds();
  const hint = $('fleet-anchor-hint');
  if (!ids.length) {
    hint.textContent = '选中的主副号会在开工前自动上线。留空可仅运行小号。';
    return;
  }
  const name = (id) => S.credById.get(id)?.label ?? id;
  const startOrder = ['车头', ...[...ids].reverse().map(name)].join(' → ');
  const stopOrder = [...ids.map(name), '车头'].join(' → ');
  hint.textContent = `主副号离线时自动补上线。任务启动：${startOrder}　｜　收队：${stopOrder} → 工具号全部下线（主/副大号保持在线；各用自己的方案）`;
}

/**
 * 查账号：保存名称 / 实际账号 / #序号 三种都能查，查到就能一键填进上面的起止框。
 * 序号口径与列表、与「序号范围」完全一致（都是排序后的第几行），不然填进去就是错的。
 */
let lookupHit = -1; // 命中的 0 基下标，-1 = 没查到

function renderFleetLookup() {
  const q = accountSearchKey(committedSearchValue($('fleet-lookup-q')));
  const el = $('fleet-lookup-result');
  lookupHit = -1;
  let note = '';

  if (q) {
    const low = q.toLowerCase();
    const pick = fn => { const hits = []; S.credentials.forEach((c,i) => { if (fn(c)) hits.push(i); }); return hits; };
    const eq = (v) => accountSearchKey(v) === low;
    const has = (v) => accountSearchKey(v).includes(low);
    const byIndex = () => {
      const idx = +q.replace('#', '') - 1;
      return (idx >= 0 && idx < S.credentials.length) ? idx : -1;
    };

    if (/^#\d+$/.test(q)) {
      lookupHit = byIndex(); // 带 # 就是明确要按序号
      if (lookupHit < 0) note = '（序号超出范围）';
    } else {
      // 名称优先于序号：保存名称完全可能就是纯数字（原版插件专门为此分了两个查询按钮），
      // 把 "10" 一律当成第 10 行，这类号就永远查不出来了。
      let hits = pick((c) => eq(c.label));
      if (!hits.length) hits = pick((c) => eq(c.auth_username));
      if (!hits.length && /^\d+$/.test(q)) {
        const idx = byIndex();
        if (idx >= 0) { lookupHit = idx; note = '（按序号）'; }
      }
      if (lookupHit < 0 && !hits.length) {
        hits = pick((c) => has(c.label) || has(c.auth_username));
        if (hits.length) note = '（模糊匹配）';
      }
      if (lookupHit < 0 && hits.length) {
        lookupHit = hits[0];
        // 多个命中时必须说出来：静默取第一个，用户按"设为起始"就设错号了
        if (hits.length > 1) note += `，另有 ${hits.length - 1} 个也匹配`;
      }
    }
  }

  const found = lookupHit >= 0;
  $('btn-lookup-from').disabled = !found;
  $('btn-lookup-to').disabled = !found;
  if (!q) el.textContent = '输入后自动查询';
  else if (!found) el.textContent = `没找到${note}`;
  else {
    const c = S.credentials[lookupHit];
    el.textContent = `第 ${lookupHit + 1} 个 · 保存名称 ${c.label ?? '—'} · 账号 ${c.auth_username ?? '—'}${note}`;
  }
}

function renderFleetRange() {
  const mode = document.querySelector('input[name="fleet-pool"]:checked')?.value ?? 'all';
  const row = $('fleet-range-row');
  row.hidden = mode !== 'range';
  $('fleet-lookup-row').hidden = mode !== 'range';
  if (mode !== 'range') return;
  renderFleetLookup();

  const el = $('fleet-range-preview');
  if (!S.credentials.length) {
    el.textContent = '账号列表尚未加载';
    return;
  }
  const { from, to, slice, ids } = fleetRangeSlice();
  if (!slice.length) {
    el.textContent = `范围为空（共 ${S.credentials.length} 个账号）`;
    return;
  }
  const skipped = slice.length - ids.length;
  const head = slice[0]?.label ?? slice[0]?.auth_username ?? '?';
  const tail = slice[slice.length - 1]?.label ?? slice[slice.length - 1]?.auth_username ?? '?';
  el.textContent = `第 ${from}–${to} 个：${head} → ${tail}，共 ${ids.length} 个`
    + (skipped ? `（已排除 ${skipped} 个保留账号）` : '');
}

// Desktop projections contain only display values. Existing controls remain authoritative.
function emitPlanFacts() {
  if(!window.pfDesktop)return;
  const mode=document.querySelector('[name="fleet-pool"]:checked')?.value;
  let ids=mode==='range'?fleetRangeSlice().ids:mode==='selected'?[...S.selected].filter(id=>!S.keepProtected.has(id)):S.credentials.filter(c=>!S.keepProtected.has(c.id)).map(c=>c.id);
  if(mode==='names'){try{ids=matchAccountNames({text:$('fleet-name-text').value,field:$('fleet-name-field').value,credentials:S.credentials,protectedIds:[...S.keepProtected]}).ids;}catch{ids=[];}}
  let error='';try{collectFleetConfig();}catch(e){error=e.message;}
  const options=fleetPresetCatalog();
  const tasks=fleetCheckedTasks().map(type=>{
    const id=document.querySelector(`#fleet-preset-rows select[data-task="${type}"]`)?.value;
    const p=options.find(p=>String(p.id)===id&&p.taskType===type);
    return {type,label:taskLabel(type),preset:fleetCfgSource()==='preset'?(p?.name||'未选择预设'):fleetCfgSource()==='assigned'?'各号已分配预设':'服务端配置'};
  });
  document.dispatchEvent(new CustomEvent('pokefleet:plan-facts',{detail:{count:ids.length,tasks,error}}));
}
async function previewPlanPreset(type) {
  const presetId=document.querySelector(`#fleet-preset-rows select[data-task="${type}"]`)?.value;
  if(!presetId)return;
  const pageId=$('fleet-preset-page').value || pendingFleetPresetPageId || '';
  const dialog=document.createElement('dialog');dialog.className='pf-dialog plan-preset-preview';
  const title=document.createElement('h2');title.textContent=taskLabel(type);dialog.append(title);
  const info=document.createElement('p');info.textContent='正在读取所选预设…';dialog.append(info);
  const pre=document.createElement('pre');pre.className='preset-json';pre.hidden=true;dialog.append(pre);
  const close=document.createElement('button');close.className='btn';close.textContent='关闭';close.type='button';close.onclick=()=>{dialog.close();dialog.remove();};dialog.oncancel=()=>dialog.remove();dialog.append(close);document.body.append(dialog);dialog.showModal();
  try {
    const r=await send({cmd:'readTaskPreset',pageId,presetId,taskType:type});
    if(!dialog.isConnected)return;
    if(!r.ok)throw Error(r.error);
    title.textContent=r.data.name;
    info.textContent=`${taskLabel(type)} · ${r.data.pageName} · 实际保存的任务 JSON（只读）`;
    if(r.data.config==null){info.textContent+=' · 该预设缺少配置';return;}
    pre.textContent=JSON.stringify(r.data.config,null,2);pre.hidden=false;
    if(Object.keys(r.data.config).length===0)info.textContent+=' · 空配置，未提供自定义参数';
  } catch(e) { if(dialog.isConnected) info.textContent='读取失败：'+e.message; }
}

function bindFleet() {
  document.addEventListener('pokefleet:plan-request',emitPlanFacts);
  document.addEventListener('pokefleet:plan-preset',e=>previewPlanPreset(e.detail));
  document.addEventListener('pokefleet:plan-move',e=>{
    const selected=fleetCheckedTasks(),at=selected.indexOf(e.detail.task),to=at+(e.detail.direction==='up'?-1:1);
    if(at<0||to<0||to>=selected.length)return;
    [selected[at],selected[to]]=[selected[to],selected[at]];
    setFleetTaskOrder([...selected,...fleetTaskOrder().filter(t=>!selected.includes(t))]);buildFleetPresetRows();renderFleetStamp();saveFleetForm();emitPlanFacts();
  });
  rolePresetControls = installRolePresetControls({ send, taskLabel, toast,
    getTaskTypes: slot => slot === 'solo' ? soloTaskOrder() : anchorTaskOrder(slot),
    save: () => { saveActiveSymPage(); saveFleetForm(); },
    collectLocal: slot => {
      let plan;
      if(slot==='solo'){
        const c=collectSoloCfg(true);plan={taskTypes:c.soloTaskTypes.length?c.soloTaskTypes:fleetCheckedTasks(),configSource:c.soloConfigSource,presetIds:c.soloPresetIds,bundleConfigs:c.soloBundleConfigs};
      } else plan=collectAnchorPlan(slot,true);
      if(!plan)throw Error('请先选择该角色的账号并启用任务');
      if(plan.configSource==='inherit'){
        const source=fleetCfgSource();
        const presetIds=Object.fromEntries([...document.querySelectorAll('#fleet-preset-rows select[data-task]')].map(e=>[e.dataset.task,e.value]));
        plan={...plan,configSource:source,presetIds};
      }
      return {plan,presetPageId:$('fleet-preset-page').value};
    },
    applyLocal: (slot,plan) => {
      if(slot==='solo'){
        S.soloBundleConfigs=structuredClone(plan.bundleConfigs);buildSoloTaskGrid();setSoloTaskOrder(plan.taskTypes);
        for(const cb of $('fleet-solo-tasks').querySelectorAll('input[data-solotask]'))cb.checked=plan.taskTypes.includes(cb.value);
        document.querySelector('input[name="fleet-solo-src"][value="bundle"]').checked=true;
        renderSoloBundleResult();buildSoloPresetRows();
      }else{
        S.anchorBundleConfigs[slot]=structuredClone(plan.bundleConfigs);buildAnchorTaskGrid(slot);setAnchorTaskOrder(slot,plan.taskTypes);
        for(const cb of $(anchorDef(slot).tasksId).querySelectorAll('input[data-atask]'))cb.checked=plan.taskTypes.includes(cb.value);
        document.querySelector(`input[name="${anchorDef(slot).sourceName}"][value="bundle"]`).checked=true;
        renderAnchorBundleResult(slot);buildAnchorPresetRows(slot);
      }
    }
  });
  installConfigAssistant({ capture: captureFleetSnapshot, apply: applyFleetSnapshot, elements: fleetFormEls, fieldKey: fleetFormKey,
    accounts: () => S.credentials, validate: buildRunnableCfg, save: () => { saveActiveSymPage(); saveFleetForm(); }, download: downloadText, toast, tasks: TASK_TYPES });
  buildCandyControls();
  renderCandyControls();
  $('fleet-candy-addon').addEventListener('change', renderCandyControls);
  $('fleet-soak-min').addEventListener('change', commitFleetSoakMinutes);
  $('fleet-soak-min').addEventListener('blur', commitFleetSoakMinutes);
  commitFleetSoakMinutes();
  renderBattleControls();
  $('fleet-battle-controls').addEventListener('change', renderBattleControls);
  $('fleet-refill-settings').addEventListener('input',()=>{$('fleet-refill-preview').textContent=refillRuleText(collectRefill());});
  $('fleet-form').addEventListener('change', event => { if (['fleet-anchor-own','fleet-solo-on','fleet-tether','fleet-refill-mode'].includes(event.target.id)) renderBattleControls(); });
  buildFleetTaskChecks();
  defaultFleetSnapshot = captureFleetSnapshot();

  $('fleet-auto-size').addEventListener('change', renderFleetForm);
  $('fleet-reserve').addEventListener('input', renderFleetForm);
  $('fleet-tasks').addEventListener('change', () => { buildFleetPresetRows(); renderFleetStamp(); });
  $('fleet-tasks').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-move-task]');
    if (btn) moveFleetTask(btn);
  });
  $('fleet-onboard').addEventListener('change', renderFleetOnboard);
  $('fleet-onboard-team').addEventListener('change', renderFleetOnboard);
  $('fleet-onboard-name').addEventListener('change', renderFleetOnboard);
  $('fleet-special-research').addEventListener('change', saveFleetForm);
  $('fleet-special-research-retry-sec').addEventListener('input', renderSpecialResearchHint);
  $('fleet-special-research-focus-gap-sec').addEventListener('input', renderSpecialResearchHint);
  $('fleet-stamp-auto').addEventListener('change', renderFleetStamp);
  $('fleet-stamp-end').addEventListener('change', renderFleetStamp);
  $('fleet-stamp-rally').addEventListener('change', renderFleetStamp);
  $('btn-stamp-refresh').addEventListener('click', refreshStampRallies);
  for (const r of document.querySelectorAll('input[name="fleet-stamp-scope"]')) {
    r.addEventListener('change', renderFleetStamp);
  }
  for (const radio of document.querySelectorAll('input[name="fleet-cfg-src"]')) {
    radio.addEventListener('change', buildFleetPresetRows);
  }
  for (const radio of document.querySelectorAll('input[name="fleet-pool"]')) {
    radio.addEventListener('change', renderFleetRange);
  }
  $('fleet-range-from').addEventListener('input', renderFleetRange);
  $('fleet-range-to').addEventListener('input', renderFleetRange);
  $('fleet-lookup-q').addEventListener('input', renderFleetLookup);
  $('btn-lookup-from').addEventListener('click', () => {
    if (lookupHit < 0) return;
    $('fleet-range-from').value = String(lookupHit + 1);
    renderFleetRange();
    saveFleetForm();
  });
  $('btn-lookup-to').addEventListener('click', () => {
    if (lookupHit < 0) return;
    $('fleet-range-to').value = String(lookupHit + 1);
    renderFleetRange();
    saveFleetForm();
  });
  $('fleet-anchor-search-1').addEventListener('input', () => renderAnchorPicker('primary'));
  $('fleet-anchor-search-2').addEventListener('input', () => renderAnchorPicker('secondary'));
  $('fleet-anchor-1').addEventListener('change', () => { renderFleetAnchors(); renderFleetForm(); });
  $('fleet-anchor-2').addEventListener('change', () => { renderFleetAnchors(); renderFleetForm(); });

  $('fleet-sym-enabled').addEventListener('change', () => {
    symState.enabled = $('fleet-sym-enabled').checked;
    saveActiveSymPage();
  });
  $('fleet-sym-loops').addEventListener('input', () => {
    symState.loops = Math.max(1, +$('fleet-sym-loops').value || 1);
    persistSymState();
  });
  $('fleet-sym-page-name').addEventListener('input', saveFleetForm);
  $('btn-fleet-sym-save').addEventListener('click', async () => {
    const result = await saveActiveSymPage();
    if(result !== false) toast('当前共生任务页已保存（含结束规则与间隔）', 'ok');
  });
  $('btn-fleet-sym-add').addEventListener('click', () => addSymPage(false));
  $('btn-fleet-sym-copy').addEventListener('click', () => addSymPage(true));
  $('btn-fleet-sym-delete').addEventListener('click', deleteSymPage);
  $('fleet-sym-pages').addEventListener('click', (event) => {
    const open = event.target.closest('[data-sym-open]');
    if (open) { switchSymPage(open.dataset.symOpen); return; }
    const move = event.target.closest('[data-sym-move]');
    if (move) moveSymPage(move.dataset.symId, move.dataset.symMove);
  });

  $('btn-fleet-start').addEventListener('click', fleetStart);
  $('btn-fleet-stop').addEventListener('click', fleetStop);

  // 表单记忆：轮换页里任何控件动了就存，下次打开原样恢复。
  // 用委托而不是逐个绑定，以后加控件不用改这里。
  $('tab-fleet').addEventListener('change', saveFleetForm);
  $('tab-fleet').addEventListener('input', saveFleetForm);
  restoreFleetForm();
}

/* ---------------- v1.11 本地仓库 ---------------- */

let inventorySummaryVersion = 0;
async function refreshInventorySummary() {
  const version = ++inventorySummaryVersion;
  const resp = await send({ cmd: 'getInventoryOverview' });
  if (version !== inventorySummaryVersion) return;
  if (!resp.ok) {
    $('inventory-status').textContent = `读取失败：${resp.error}`;
    return;
  }
  const data = resp.data ?? {};
  $('inv-account-count').textContent = Number(data.accounts ?? 0).toLocaleString();
  $('inv-pokemon-count').textContent = Number(data.pokemon ?? 0).toLocaleString();
  $('inv-pending-count').textContent = Number(data.pending ?? 0).toLocaleString();
  const gap = $('inv-gap');
  if (!gap.dataset.edited && document.activeElement !== gap) gap.value = Number(data.gapMs ?? 1500);
  $('inventory-status').textContent = inventoryStatusText(data);
}

function bindInventory() {
  const gap = $('inv-gap'), feedback = $('inventory-feedback');
  setInterval(() => {
    if (!document.hidden && !$('tab-inventory').hidden && !$('view-main').hidden)
      void refreshInventorySummary().catch(() => {});
  }, 5000);
  gap.addEventListener('input', () => {
    gap.dataset.edited = '1';
    feedback.textContent = '间隔尚未保存';
  });
  $('btn-inventory-open').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('inventory/dashboard.html') });
  });
  $('btn-inventory-capture').addEventListener('click', async () => {
    const button = $('btn-inventory-capture');
    button.disabled = true;
    try {
      const resp = await send({ cmd: 'captureOnlineInventory' });
      feedback.textContent = resp.ok
        ? `已把 ${resp.data.queued} 个在线账号加入后台队列`
        : `加入队列失败：${resp.error}`;
      await refreshInventorySummary();
    } catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('btn-inventory-gap').addEventListener('click', async () => {
    const value = gap.value;
    if (!value || !gap.checkValidity()) {
      feedback.textContent = '请输入 250 至 60000 毫秒的整数间隔。';
      return;
    }
    $('btn-inventory-gap').disabled = true;
    try {
      const resp = await send({ cmd: 'setInventoryCaptureGap', gapMs: Number(value) });
      if (gap.value !== value) return;
      if (resp.ok) {
        inventorySummaryVersion++;
        delete gap.dataset.edited;
        gap.value = resp.data.gapMs;
      }
      feedback.textContent = resp.ok ? `采集间隔已保存：${resp.data.gapMs}ms` : resp.error;
    } catch (error) { feedback.textContent = error.message; }
    finally { $('btn-inventory-gap').disabled = false; }
  });
}

/* ---------------- 初始化 ---------------- */

function init() {
  ROW_H = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--row-h'),
  ) || 30;

  buildPool();

  // 滚动用 rAF 节流：一帧最多重排一次池子
  let scrollQueued = false;
  $('vlist').addEventListener('scroll', () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      updatePool();
    });
  });

  $('search').placeholder='搜索 LPM 名称 / 登录账号';
  let searchTimer = null;
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyFilter, 100);
  });

  // 每个 bind 单独隔离。
  //
  // 教训：v1.8.3 里 bindV183 引用了一个不存在的函数，一抛异常就把整个 init
  // 打断，界面永远停在"正在载入状态…" —— 一个小功能的笔误让整个插件打不开。
  // 隔离之后，坏掉的那块功能失效，但其余部分照常可用，
  // 而且控制台会明确告诉你是哪一块坏了。
  const binders = {
    bindSelectionButtons, bindBatchOps, bindDispatch, bindFocus, bindImport,
    bindPresets, bindFleet, bindPanels, bindV13, bindV17, bindOnFail,
    bindV183, bindSolo, bindProfile, bindInventory,
  };
  const broken = [];
  for (const [name, fn] of Object.entries(binders)) {
    try {
      fn();
    } catch (err) {
      broken.push(name);
      console.error(`[PokeFleet] ${name} 初始化失败：`, err);
    }
  }
  if (broken.length) {
    // 别让用户对着一个"好像正常但有些按钮没反应"的界面猜
    setTimeout(() => toast(`部分功能初始化失败（${broken.join('、')}），其余功能可正常使用；按 F12 看控制台详情`, 'err'), 800);
  }

  $('login-form').addEventListener('submit', handleLogin);
  $('btn-refresh').addEventListener('click', () => loadState({ viaRefresh: true }));
  $('log-level-filter').addEventListener('change',updateLogFilter);
  $('btn-clear-log').addEventListener('click', async () => {
    S.logs.length = 0;
    $('log-view').textContent = '';
    updateLogFilter();
    document.dispatchEvent(new CustomEvent('pokefleet:logs',{detail:[]}));
    renderStatusbar();
    const resp = await send({ cmd: 'clearLog' });
    if (!resp.ok) toast(`清空后台日志失败：${resp.error}`);
  });
  $('statusbar').addEventListener('click', () => switchTab('jobs'));

  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  showView('loading');
  loadState();
}

installBulkTimes({getPages:()=>symState.pages,saveCurrent:()=>saveActiveSymPage(),toast,apply:async pages=>{symState.pages=pages;applyFleetSnapshot(activeSymPage()?.snapshot);await writeFleetPage({[FLEET_SYM_KEY]:symState,[FLEET_FORM_KEY]:captureFleetSnapshot()});renderSymPages();}});
const reservationUI=installReservationsUI({send});
installAccountListUI({getState:()=>S,refresh:()=>loadState({viaRefresh:true,strict:true}),changed:()=>saveFleetForm(),askName});
init();


const planDiagnostics=installPlanDiagnostics({capture:captureFleetSnapshot,getPages:()=>symState,getContext:()=>({credentials:S.credentials?.length?S.credentials:undefined,protectedIds:[...S.keepProtected],presets:fleetPresetCatalog(),slots:globalThis.pfDesktopGroupBudget?.slots??S.user?.max_sessions,taskLabels:Object.fromEntries(TASK_TYPES)}),collectors:[{collect:collectAnchorCfg,field:'fleet-anchor-1'},collectCoordCfg,collectOnFailCfg,collectPresetPageCfg,{collect:collectSoloCfg,field:'fleet-role-solo-preset'},collectWindowCfg,collectCandyCfg,{collect:()=>collectLeaderCfg($('fleet-tether').checked),field:'fleet-leader-tasks'},collectBattleFinish,collectRefill,collectFleetConfig],selectPage:async id=>switchSymPage(id),selectTab:switchTab,isReady:()=>fleetFormRestored&&$('view-main')?.hidden===false});

installAccountLabels({anchor:$('btn-rename'),directory:()=>S.credentials,send,refresh:()=>loadState({viaRefresh:true,strict:true}),
  selection:()=>S.credentials.map((c,i)=>({...c,ordinal:i+1})).filter(c=>S.selected.has(c.id))});
$('btn-rename').addEventListener('click',()=>chrome.tabs.create({url:chrome.runtime.getURL('rename/index.html')}));

const rosterButton=document.createElement('button');rosterButton.id='btn-roster-center';rosterButton.className='btn ghost';rosterButton.textContent='属性战力缺口';rosterButton.type='button';$('btn-inventory-open').after(rosterButton);
async function applyRosterSelection(ids){const known=new Set(S.credentials.map(c=>Number(c.id)));const valid=ids.map(Number).filter(id=>known.has(id)&&!S.keepProtected.has(id));if(!valid.length)throw Error('所选账号不在当前空间或均为保留号，请刷新账号列表');S.selected=new Set(valid);const mode=document.querySelector('input[name="fleet-pool"][value="selected"]');mode.checked=true;mode.dispatchEvent(new Event('change',{bubbles:true}));renderList();saveFleetForm();toast('已选中 '+valid.length+' 个账号，请检查任务设置后启动','ok');}
rosterButton.onclick=()=>openRosterDialog({groupId:S.fleet?.group?.id||'default',onSelect:applyRosterSelection});
document.addEventListener('pokefleet:roster-select',async e=>{try{await applyRosterSelection(e.detail);}catch(err){toast(err.message);}});

async function consumeRosterSelection(){if(!S.credentials.length)return;const pending=(await chrome.storage.local.get('pokefleet_roster_selection')).pokefleet_roster_selection;if(!Array.isArray(pending)||!pending.length)return;await applyRosterSelection(pending);await chrome.storage.local.remove('pokefleet_roster_selection');}
window.addEventListener('focus',()=>void consumeRosterSelection().catch(e=>toast(e.message)));
chrome.storage.onChanged?.addListener(changes=>{if(changes.pokefleet_roster_selection?.newValue)void consumeRosterSelection().catch(e=>toast(e.message));});

document.addEventListener('pokefleet:tab',()=>void consumeRosterSelection().catch(e=>toast(e.message)));

installPagePresetReplacement({send,getPages:()=>symState.pages,saveCurrent:saveActiveSymPage,toast,taskLabel,apply:async pages=>{
  clearTimeout(saveFormTimer);
  const next={...symState,pages};
  const snapshot=pages.find(p=>p.id===next.activeId)?.snapshot;
  if(!snapshot)throw Error('当前页面已不存在，请重新打开');
  try {
    await writeFleetPage({[FLEET_SYM_KEY]:next,[FLEET_FORM_KEY]:snapshot});
  } catch(error) { throw error; }
  symState=next;savedFleetForm=snapshot;
  applyFleetSnapshot(snapshot);renderSymPages();emitPlanFacts();
}});

$('preset-task').addEventListener('change', () => {
  syncAdventurePresetEditor();
  if ($('preset-task').value === 'nursery') $('preset-config').value = JSON.stringify(NURSERY_DEFAULT_CONFIG, null, 2);
});
installAdventureConfig({call:async(cmd,args={})=>{const r=await send({cmd,...args});if(!r?.ok)throw Error(r?.error||'后台无响应');return r.data;},toast,onSaved:hydratePresets});


installWaypointImport($('fleet-coord-points'));
installWaypointImport($('preset-config'),{config:true,type:$('preset-task')});
installWaypointImport($('task-config'),{config:true,type:$('task-type')});
