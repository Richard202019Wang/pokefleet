import {runHealth,healthSessionProblem} from './healing.js';
import { newInventoryRun, inventoryCapacity, confirmedInventorySession, unconfirmedInventoryResult, inventoryProgress, restoreCommittedReads, runInventorySlice } from './inventory_run.js';
import {bannedCredential} from './banned_cleanup.js';
import {relayClosed,relayNoAdmission,relayCoordinate,recordRelayReceipt} from './relay_runtime.js';
import {syncDailyRun} from './daily_interaction.js';
import {runCoordinateStops} from './coordinate_parallel.js';
import {syncFollowupReport} from './followup_lists.js';
import {runPresetView,editRunPreset,bindBatchVersions} from './run_preset_versions.js';
import {bindPresetConfig} from './preset_binding.js';
import {captureTiming,timingReport,timingHistoryRow,runtimeReason} from './run_timing.js';
import {resolveAccountSelection,sortAccountCredentials} from './account_selection.js';
import {captureRunInsights,runReport,accountDiagnostic,accountDiagnosticFromReport} from './run_insights.js';
import {sparringConfig,independentGroup,prepareSparring,sparringResults} from './sparring.js';
import { admissionLeases, avoidanceMessage, liveWinnerIds, releasedBatch, updateAvoidance } from './fleet_avoidance.js';
import { refillPrimaryType, normalizeRefill, validateRefill, validateRefillTarget, createRefill, tickRefill, refillSummary, refillKey, settleRefillAfterStop } from './fleet_refill.js';
import { checkpointInfo, resumeStoppedSnapshot } from './fleet_checkpoint.js';
import { raidCountPolicy } from './raid_count.js';
import { recoveryLimits, inspectRecovery } from './session_recovery.js';
import { resolveRolePresets } from './role_presets.js';
import { catchConfigSummary } from './catch_config_summary.js';
import { readCleanupCapacity, cleanupTask } from './capacity_cleanup.js';
/**
 * 编队轮换引擎（SPEC §3）：connect → tether → dispatch → soak → teardown → gap 阶段机。
 *
 * 驱动模型与 background 的作业 pipeline 同构：MV3 SW 随时被回收，状态整体落
 * pokefleet_fleet，推进全靠 chrome.alarms —— 每次 alarm 只推进一个 phase，phase
 * 落盘后排下一个 alarm。挂机 15 分钟对 SW 来说就是"死了再醒"，setTimeout 必丢。
 *
 * log/emit/restoreToken/classifyFailure/心跳是 background 的基础设施，经 initFleet()
 * 注入复用，避免 lib → background 的反向依赖（也避免复制一份实现）。
 */

import {
  TASK_TYPES, TASK_LABELS, TASK_TERMINAL_STATUSES, ApiError,
  CODENAME_RE, TEAM_NAMES, needsOnboard, canonicalTaskType,
} from './api.js';
import { mapConcurrent, delay } from './util.js';
import * as presets from './presets.js';
import * as keep from './keep.js';
import * as timewin from './windows.js';
import { normalizeCandyConfig, validateCandyConfig } from './fleet_candy.js';
import { BATTLE_TYPES, normalizeBattleFinish, evaluateBattleBatch, evaluateBattleTail, battleProgressText } from './battle_finish.js';
import { chooseStampRally, stampTaskIdentity, stampFailureKind } from './stamp_policy.js';
import { captureFleetTasks, projectFleetAccounts } from './fleet_view.js';

// Shared read pressure across groups in this engine; no account data is shared.
let stampReadActive = 0, stampReadBackoffUntil = 0;
const STAMP_READ_GLOBAL_LIMIT = 6;

/** Independent state machines share the API, never caches, alarms or checkpoints. */
export function createFleet({ stateKey = "pokefleet_fleet" } = {}) {
const FLEET_ALARM = stateKey;
const FLEET_WATCHDOG_ALARM = stateKey + '_watchdog';
const WATCHDOG_PERIOD_MINUTES = 1;
const MISSED_WAKE_GRACE_MS = 30_000;
const FLEET_KEY = stateKey;
let healRequest = null;
let inventoryAbort=null, inventoryLive=null;
const KEEP_KEY = 'pokefleet_keep_ids';
// v4 按服务端实时返回的 quest_id 分账。旧版把某一次活动 ID 写死在代码里，
// 活动换名/换 ID 后要么失效，要么会把新活动误判成旧活动已完成。
const SPECIAL_RESEARCH_LEDGER_KEY = 'pokefleet_special_research_done_v4';

/** 安全 alarm：phase 执行中 SW 被杀时的自愈触发。单次请求最坏 ~150s（api 兜底超时），排在其后。 */
const SAFETY_MS = 180_000;
/** phase 之间的"立即"衔接。打包扩展会被 Chrome 钳到 30s，可接受的节奏放缓。 */
const NEXT_PHASE_MS = 1_000;
/** earlyExit 开启时 soak 期的任务状态轮询步长。 */
const SOAK_POLL_MS = 60_000;
const STAMP_POLL_MS = 5_000;
const STAMP_RECHECKS = 3;
const STAMP_RETRY_MS = 30_000;
const STAMP_RETRY_LIMIT = 2;
const hasStampWork = cfg => [...effectiveCrewTaskTypes(cfg), ...(cfg.soloEnabled ? soloTypesOf(cfg) : []), ...(cfg.anchorPlans ?? []).flatMap(p => p.taskTypes)].includes('stamp_rally');
const stampFailed = t => ['failed', 'error', 'cancelled', 'canceled', 'stopped'].includes(String(t?.status).toLowerCase());
const stampProgress = r => JSON.stringify([r.id, r.stamped, r.rewards_claimed, r.rewards_possible]);
/** 挂机剩余不足这么久就不再给集章续派下一个——刚起来就会被收队掐掉，没意义。 */
const STAMP_REFILL_MIN_MS = 45_000;
/** activate 撞站点 RATE_LIMITED 后的退避（§7.4：限速不是号的问题，不许隔离，退避重试）。 */
const RATE_LIMIT_BACKOFF_MS = 5_000;
/**
 * teardown 重试轮数。原来是 3 轮、每轮固定 sleep 500ms —— 三轮跑完只用 1.5 秒，
 * 在服务端眼里这三次是同一瞬间，当然三次都被拒。raider 打到一半的团战，服务端
 * 要把这局结算掉才会真正落终态，可能要几十秒。
 */
const TEARDOWN_ROUNDS = 6;
/** 每轮"等任务真正停下来"的上限，递增退避。总计最多约 3.5 分钟。 */
const TEARDOWN_SETTLE_MS = [3_000, 8_000, 15_000, 30_000, 60_000, 90_000];
/**
 * **手动停止**时用的退避（明显更短）。
 *
 * 正常批次收队可以慢慢等（反正是无人值守，等 206 秒换一次干净收队很划算）。
 * 但用户点了「停止」是在等结果 —— 让他盯着屏幕等近四分钟，
 * 期间锁还不放、什么都干不了，这体验是不能接受的。
 *
 * 3+6+12+20 = 41 秒。停不干净会明确告诉用户并进入后台复核，
 * 而不是把人挂在那里。
 */
const STOP_SETTLE_MS = [3_000, 6_000, 12_000, 20_000];
/** 等任务落终态时的轮询步长。 */
const SETTLE_POLL_MS = 2_500;
/** 传输层故障熔断的退避序列（指数），超过就停摆等人。 */
/**
 * 严格清场门禁的重试间隔（递增）。
 * 残留通常是服务端还在结算，5 秒内多半就退掉了；真顽固的才值得等更久。
 */
const CLEANUP_GATE_WAITS = [5_000, 12_000, 30_000, 60_000];
/** 手动停止未清干净时的后台复核退避；达到末档后继续每 5 分钟复核。 */
const STOP_RETRY_MS = [10_000, 30_000, 60_000, 120_000, 300_000];
const NET_BACKOFF_MS = [30_000, 60_000, 120_000, 240_000, 300_000];
/** 站点更新可能持续很久：达到末档后继续每 5 分钟重试，不再永久停摆。 */
const NET_MAX_RETRIES = 5;
/** 严格模式：同一批从上号开始整体重做的总次数（含第一次）。 */
const STRICT_BATCH_ATTEMPTS = 3;
/** Tether API 提交 + 服务端状态复核的总次数。 */
const STRICT_TETHER_ATTEMPTS = 3;
/** 单个任务创建失败时的总尝试次数。 */
const STRICT_TASK_ATTEMPTS = 3;
/** 收队仍有残留时，整段 teardown 的额外重跑次数。 */
const STRICT_CLEANUP_ATTEMPTS = 3;
// activate 返回只代表连接动作完成，游戏档案/研究状态通常还要约 1 秒才可写。
// 用户日志中前三个立即请求失败、约 1 秒后的账号全部成功；单账号批次则必失败。
const SPECIAL_RESEARCH_READY_MS = 2_000;
/** 首轮加两轮回头补查；暂时读不到分支不能当成永久完成。 */
const SPECIAL_RESEARCH_SWEEPS = 3;

const TERMINAL = new Set(['done', 'stopped', 'error']);
const CFG_SOURCES = new Set(['server', 'assigned', 'preset', 'bundle']);

/** cfg 缺省值（SPEC §2）。skipCooldownMs=0 表示不跳冷却号。 */
const CFG_DEFAULTS = {
  poolIds: [],
  accountOrder: 'forward',
  batchSize: 20,
  autoBatchSize: true,
  reserve: 0,
  tether: true,
  taskTypes: [],
  configSource: 'server',
  presetIds: {},
  /**
   * 独立小号（小号互动模式）。
   *
   * 场景：一批 20 个号 = 1 个独立小号 + 19 个普通小号。
   * 那 19 个照常编队（其中 1 个当车头带 18 个跟随），
   * 独立小号**不参与编队、绝不当车头**，自己跑一套任务，而且**最后启动**。
   *
   * 和"车头独立任务方案"是两回事：那个是让车头自己跑一套；
   * 这个是让一个完全不当车头的号自己跑一套。
   */
  soloEnabled: false,
  soloIds: [],                 // 指定哪些号是独立小号（按 credential_id）
  soloCount: 0,                // 或者：每批自动取前 N 个当独立小号（soloIds 为空时生效）
  soloTaskTypes: [],           // 独立小号自己的任务清单；空 = 沿用普通小号那套
  soloConfigSource: 'inherit', // inherit | server | preset | assigned | bundle
  soloPresetIds: {},
  soloBundleConfigs: {},

  // 车头独立任务方案：任务、顺序、来源和配置均可与小号通用方案分开。
  leaderPlanEnabled: false,
  leaderTaskTypes: [],
  leaderConfigSource: 'inherit',
  leaderPresetIds: {},
  // v1.7.4 兼容字段：旧方案只有 Bundle 覆盖，normalizeCfg 会迁移到完整车头方案。
  leaderBundleEnabled: false,
  leaderBundleConfigs: {},
  soakMs: 900_000,
  earlyExit: true,
  loops: 1,
  batchGapMs: 0,
  skipCooldownMs: 0,
  quarantineAfter: 3,
  activateConcurrency: 3,
  /**
   * 派发节奏。派发本身一直是串行的（顺序在打团模式下是硬要求），这两个参数只用来**放慢**：
   * 每起 dispatchGroupSize 个号就歇 dispatchGapMs，避免 20 个号在几秒内全部启动。
   * groupSize=0 或 gap=0 表示不歇，保持原来一口气派完的行为。
   */
  dispatchGroupSize: 0,
  dispatchGapMs: 0,
  /**
   * 同一账号的多任务启动间隔。与上面的“按账号分组”独立：
   * taskGapMs=5000 表示任务 1 经服务端读回确认后，等 5 秒再提交任务 2。
   * 这样既保证真实顺序，也让站点界面和时间戳日志都能清楚捕捉先后。
   */
  taskGapMs: 5_000,
  /**
   * 打团编队的常驻大号，**按停止顺序**排列（[大号1, 大号2]）。非空即启用打团语义：
   * 这些号全程在线，不参与上号/下号/编队，只跟着每批的车头一起启动、收队时先于车头停。
   * 启动倒序（车头 → 大号2 → 大号1）、停止正序（大号1 → 大号2 → 车头），实测依据见 SPEC §10。
   */
  anchorIds: [],
  // 大号（1/2）的独立任务清单与预设。空数组 = 沿用小号那套（向后兼容旧配置）。
  // 这是"互动模式"的全部含义：大号跑 A 任务，小号跑 B 任务，同一批里同时进行。
  // 共生页是串行的（第 1 页跑完才轮到第 2 页），替代不了这个。
  // 坐标轮换：每批开始时把本批账号送到指定坐标。
  // 站点的 teleport 是单号接口，但我们在 phase 里并发调，且车头/大号一起飞 ——
  // 效果上就是"整个车队一起换点"，不用一个一个手动飞。
  // 执行时段：只在每小时的某几分钟跑（团战场景），或反过来避开某几分钟。
  // 只在批次边界生效 —— 进行中的批照常跑完，含完整挂机时间。
  windowEnabled: false,
  windowPrelogin: false,
  windowMode: 'only',   // only=只在窗口内跑 | skip=窗口内暂停
  windows: [],          // [{start, end}] 每小时的第几分钟
  windowNotify: true,   // 开窗/关窗时推通知
  coordEnabled: false,
  coordPoints: [],        // [{lat, lon, name}]
  coordMode: 'tour',      // tour=每号巡游全部坐标 | per_batch=每批换一个点 | per_loop=每轮换 | fixed=固定第一个
  coordCursor: 0,
  coordScan: true,
  /**
   * 每个号飞到一个点之后的停留时间（毫秒）。
   * 站点不接受"整队瞬移"——必须一个号一个号飞，且到点要待够时间才有效果。
   * 支持小数秒（popup 传的已经是毫秒整数），最小 100ms。
   */
  coordDwellMs: 10_000,
  coordConcurrency: 1,
  /**
   * 巡游顺序（仅 tour 模式）：
   *   by_account = 号A走完全部坐标 → 号B走完全部坐标（默认，每个号的行程连续）
   *   by_point   = 全部号飞坐标1 → 全部号飞坐标2（每个坐标上号是聚集的）
   */
  coordOrder: 'by_account',
  anchorTaskTypes: [],
  anchorConfigSource: 'inherit',   // inherit | bundle | server | preset | assigned
  anchorPresetIds: {},
  anchorBundleConfigs: {},         // 大号独立 Bundle：taskType -> config；不进入共用预设库
  anchorPlans: [],                 // [{slot, credentialId, taskTypes, configSource, presetIds, bundleConfigs}]

  /**
   * 集章（stamp_rally）自动挑选。开启后不使用固定的 rally_id，而是每次派发前现拉
   * 该号的集章列表挑一个还没做完的 —— 榜单每周新增活动会自动被纳入，用户不用改配置。
   * 关掉则退回普通配置来源（预设/服务端）里写死的那份 config。
   */
  stampAuto: true,
  stampPollMs: 15_000,
  stampReadConcurrency: 3,
  /** 'rewarded' = 只做奖励还没领完的（"每周领新的"就是这个）；'all' = 所有没盖满的。 */
  stampScope: 'rewarded',
  /**
   * 指定只做某一个集章（rally_id）。留空 = 按 stampScope 自动挑。
   * 存在的意义：自动挑是"站点少的优先"，像 Poké Lid Japan（475 站）这种长期收集
   * 永远排在队尾轮不到；想专攻它就得能点名。
   */
  stampRallyId: '',
  stampCatchOnlyShiny: false,
  stampSendNotification: false,
  stampEndMode: 'status',

  /**
   * 账号初始化（onboarding）。开启后每批上号之后、编队/派任务之前，
   * 先把还没选队/没名字的号初始化掉 —— 优先级最高，因为没初始化的号跑什么任务都没意义。
   */
  // 默认开：没选队的号跑什么任务都是白跑，与其让用户记得勾，不如默认做掉。
  // 已初始化的号只多一次档案查询，代价可以忽略。
  onboardEnabled: true,
  /** 0=每个号随机分配（推荐，全队一个颜色太扎眼）1=Mystic 2=Valor 3=Instinct */
  onboardTeam: 0,
  /**
   * 训练师名模板。留空 = 只选队不改名。
   * 占位符：{rand} 随机串、{label} 账号标签、{user} 登录名、{n} 本批序号。
   * 替换后必须满足 4–15 位字母数字（站点规则），否则该号退化成"只选队"。
   */
  onboardNickname: '{rand}',
  /** 当前账号所有待选择的 Special Research 中取第一项并随机选分支。默认关闭，因为选择不可逆。 */
  specialResearchEnabled: false,
  /** 首次 400 VALIDATION invalid research choice 后，同一登录会话再次提交前的等待。 */
  specialResearchRetryMs: 3_000,
  /** 切换 Player Profile / Inventory 的账号间隔，避免 Switching sessions too fast。 */
  specialResearchFocusGapMs: 1_000,

  // 严格语义：整批、编队、每个任务和清场都确认完整后才能推进。
  strictBatch: true,
  batchAttempts: STRICT_BATCH_ATTEMPTS,
  /**
   * 同一批重试到上限后怎么办：
   *   halt —— 停下等人（默认，保守）。适合你在旁边盯着的时候。
   *   skip —— 跳过这一批，继续跑后面的。适合无人值守：
   *           一批号出问题不该让后面 100 批全不跑。
   *           被跳过的号会记进 skippedIds，轮换结束时一并报给你。
   */
  onBatchFailure: 'halt',
  /**
   * 这一页/这一套配置用哪个「预设配置页」。
   * 空 = 用当前全局生效的那套（旧行为）。
   *
   * 存在的意义：预设配置页原本是"切换"语义（载入 B 就覆盖 A），
   * 共生多页各用一套时根本没法同时生效。现在改成启动时按页解析、
   * 把配置**烘焙进各页 cfg**，运行时不再依赖"当前载入的是哪一套"。
   */
  presetPageId: '',
  recoveryIdleMs: 120000,
  recoveryTotalMs: 1200000,
  tetherAttempts: STRICT_TETHER_ATTEMPTS,
  taskAttempts: STRICT_TASK_ATTEMPTS,
  cleanupAttempts: STRICT_CLEANUP_ATTEMPTS,
};

/** 随机训练师名：字母开头 + 9 位字母数字，共 10 位，落在站点要求的 4–15 位内。 */
function randomCodename() {
  const head = 'abcdefghijklmnopqrstuvwxyz';
  const body = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = head[Math.floor(Math.random() * head.length)];
  for (let i = 0; i < 9; i += 1) s += body[Math.floor(Math.random() * body.length)];
  return s;
}

const STAMP_SCOPES = new Set(['rewarded', 'all']);

/** auth 失败的哨兵异常：handleFleetError 据此走"暂停可续跑"而非普通报错。 */
class AuthHalt extends Error {
  constructor(error) {
    super(String(error?.message ?? error));
    if (error && typeof error === 'object') {
      this.cause = error;
      for (const key of ['status','code','credentialId','requestPath','requestMethod']) this[key] = error[key];
    }
    this.name = 'AuthHalt';
    this.auth = true;
  }
}

let deps = null;

/** background 启动时注入基础设施；fleet 模块内不直接触碰 background 的任何符号。 */
function initFleet(injected) {
  deps = injected;
}

// ——— 状态持久化（single-flight 缓存，与 jobs.js 同构） ———

let cache; // undefined=未加载；null=无轮换
let loadPromise = null;
let admissionControl = null;
let presetBook = null, presetWrite = null;
const withPresetBook = fleet => ({...fleet,presetRevisions:presetBook?.runId===fleet.id ? presetBook : null});
const admissionsPaused = f => admissionControl?.id === f.id ? admissionControl.paused : !!f.admissionsPaused;

async function loadFleet() {
  if (cache !== undefined) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      const got = await chrome.storage.local.get([FLEET_KEY, FLEET_KEY+'_admissions', FLEET_KEY+'_heal_request', FLEET_KEY+'_preset_versions']);
      presetBook = got[FLEET_KEY+'_preset_versions'] ?? null;
      healRequest ??= got[FLEET_KEY+'_heal_request'] ?? null;
      admissionControl ??= got[FLEET_KEY+'_admissions'] ?? null;
      const stored = got[FLEET_KEY] ?? null;
      // 扩展更新时，storage 里可能还是 v1.1.0 的运行快照。为旧快照补齐严格模式
      // 字段和批次记账，避免 taskAttempts=undefined 造成一次任务都不尝试。
      if (stored?.cfg) {
        const migratedSym = stored.symbiosis?.enabled ? {
          ...stored.symbiosis,
          pages: (stored.symbiosis.pages ?? []).map((p) => ({ ...p, cfg: normalizeCfg(p.cfg) })),
        } : stored.symbiosis;
        cache = {
          forcedBatchIds: [],
          batchAttempt: 1,
          cleanupAttempt: 0,
          batchFailure: null,
          ...stored,
          cfg: normalizeCfg(stored.cfg),
          symbiosis: migratedSym,
          batch: { ...emptyBatch(), ...(stored.batch ?? {}) },
        };
      } else {
        cache = stored;
      }
      return cache;
    })().finally(() => { loadPromise = null; });
  }
  return loadPromise;
}

async function saveFleet(fleet) {
  if(cache?.id===fleet.id && fleet.batchNo>cache.batchNo && presetBook?.runId===fleet.id)
    fleet.cfg = bindBatchVersions(withPresetBook(fleet));
  fleet.admissionsPaused = admissionsPaused(fleet);
  captureRunInsights(fleet);
  captureTiming(fleet);
  const ended=fleet.state==='done'||fleet.state==='error'||fleet.state==='stopped'&&fleet.teardownDone;
  if(ended&&!fleet.insights.endedAt)fleet.insights.endedAt=Date.now();
  if(!ended&&fleet.insights.endedAt)delete fleet.insights.endedAt;
  cache = fleet;
  engineProgress(!!advancing);
  deps.onCaptureFleetState?.(fleet);
  await chrome.storage.local.set({ [FLEET_KEY]: fleet });
  if(ended){try{
    const report=runReport(fleet),key=FLEET_KEY+'_reports';
    const planKey=FLEET_KEY+'_replay_plans',plans=(await chrome.storage.local.get(planKey))[planKey]??[];
    const plan={runId:fleet.id,pages:structuredClone(fleet.symbiosis?.enabled?fleet.symbiosis.pages:[{name:'当前配置',cfg:fleet.cfg}])};
    await chrome.storage.local.set({[planKey]:[plan,...plans.filter(p=>p.runId!==fleet.id)].slice(0,3)});
    await syncFollowupReport(chrome.storage.local,report,fleet.followup);
    await syncDailyRun(chrome.storage.local,fleet);
    await recordRelayReceipt(chrome.storage.local,fleet,report);
    const stored=await chrome.storage.local.get(key);const history=Array.isArray(stored[key])?stored[key]:[];
    await chrome.storage.local.set({[key]:[report,...history.filter(r=>r.runId!==fleet.id)].slice(0,3)});
    const sample=timingHistoryRow(fleet);if(sample){const timingKey=FLEET_KEY+'_timing_history',saved=(await chrome.storage.local.get(timingKey))[timingKey]??[];await chrome.storage.local.set({[timingKey]:[sample,...saved.filter(r=>r.runId!==fleet.id)].slice(0,30)});}
  }catch(error){await deps.log?.('warn','总结历史保存失败；当前运行结果仍可导出：'+String(error.message??error));}}
  const pf = publicFleet(fleet);
  deps.emit({ evt: 'fleet', fleet: pf });
  // 通知状态总闸：Discord 编辑常驻卡，PushPlus 推送去重后的阶段状态。fire-and-forget。
  deps.pushState?.(pf);
}

const fleetOperationOwner = (fleetOrId) => `fleet:${typeof fleetOrId === 'string' ? fleetOrId : fleetOrId?.id}`;

/**
 * phase 中途/结尾的守卫式落盘：stopFleet / handleFleetError 可能已接管状态
 * （state 改成 stopped/error），此时在飞的 phase 必须放弃写入，否则会把
 * 停止/报错状态覆盖回 running。返回 false = 已被接管，调用方直接 return。
 */
async function commitIfActive(fleetId, next) {
  // 已经请求停止就别再往前写了 —— 每个 phase 都在关键处调 commitIfActive，
  // 在这里统一拦下，等于给所有 phase 免费加了一个中断点。
  if (stopRequested) return false;
  await loadFleet();
  // Only a new batch waits for a simultaneous local version save.
  if(presetWrite && next.batchNo>cache?.batchNo)await presetWrite.catch(()=>{});
  const cur = cache;
  if (stopRequested || !cur || cur.id !== fleetId || TERMINAL.has(cur.state)) return false;
  if (next.phase !== cur.phase) next.phaseStartedAt = Date.now();
  await saveFleet(next);
  advanceProgressAt = Date.now();
  return true;
}

/** phase 收尾：守卫落盘 + 排下一个 alarm（进入终态则清 alarm）。 */
async function transition(fleetId, next, when = Date.now() + NEXT_PHASE_MS) {
  if(next.relay&&!relayClosed(next)&&!TERMINAL.has(next.state))when=Math.min(when,next.relay.endAt,relayNoAdmission(next)?Infinity:next.relay.admitUntil);
  next = { ...next, nextWakeAt: TERMINAL.has(next.state) ? null : when };
  if (!(await commitIfActive(fleetId, next))) return false;
  if (TERMINAL.has(next.state)) {
    await chrome.alarms.clear(FLEET_ALARM);
    await chrome.alarms.clear(FLEET_WATCHDOG_ALARM);
    if (next.state === 'done') await deps.releaseOperation?.(fleetOperationOwner(next));
    // 轮换到终态 → 立刻看一眼有没有排队的预约。
    // 事件驱动而不是每分钟轮询：这件事我们自己控制，不需要去猜。
    // fire-and-forget —— 预约启动失败绝不能反过来影响本次收尾。
    try { deps.onSettled?.(next.state); } catch { /* 不许连累业务 */ }
  } else {
    await chrome.alarms.create(FLEET_ALARM, { when, persistAcrossSessions: true });
  }
  return true;
}

function emptyBatch() {
  return {
    candyDone: [],
    ids: [], activated: [], leaderId: null, tethered: [], taskIds: [], dispatchedIds: [],
    // 已确认"没有待做集章"的号。没有它的话，挂机期间每轮轮询都会为同一个号重新拉一次
    // 集章列表再得出同样的结论 —— 60 分钟挂机 × 20 个号就是上千次白跑的请求。
    stampDone: [],
    // 已经过初始化处理的号（含本来就不用处理的）。onboard 会真的改动账号，
    // SW 半路被杀重入时绝不能对同一个号再来一遍。
    onboarded: [],
    // 随机值在请求前落盘。请求结果未知时重入仍使用同一个 choice_index；
    // 成功或服务端表示已经选过后加入 done。
    specialResearchDone: [],
    specialResearchChoices: {},
    // 请求结果未知（5xx/断网）时，恢复后的 invalid 才能合理解释为“上次其实成功”。
    // 首次 invalid 绝不能据此写入永久完成账本。
    specialResearchAttempted: [],
    // taskId → credential_id：所有由本批创建的任务都持久记录。listTasks 只回最近
    // 200 条；任务滚出窗口后，收队仍要靠这张表发 stop，不能只相信当前列表。
    taskOwners: {},
    battleMonitor: null,
    // 集章专用归属（兼容旧快照与续跑判定）。
    stampOwners: {},
    // 坐标轮换是否已执行（防止 SW 半路被杀、重入 dispatch 时重复飞一次）
    // 本批哪些号是独立小号（不编队、不当车头、最后启动）
    soloIds: [],
    coordDone: false,
    failureReason: '',
  };
}

/** UI 契约投影（SPEC §1）：只暴露这些字段，cfg/quarantine/内部记账绝不广播。 */
function publicFleet(fleet) {
  if (!fleet) return null;
  const capture=fleet.cfg?.inventoryStream ? (inventoryLive?.id===fleet.id?inventoryLive:fleet.inventoryProgress) : null;
  const batchIds = fleet.batch?.ids ?? [];
  const avoidance = fleet.avoidance ?? {ids: [], waiting: 0, resumed: 0};
  const waiting = new Set(avoidance.ids);
  const queueDetails = row => waiting.has(row.cid) ? {...row, reason:'其他任务占用，释放后优先补跑'} : row;
  const refill = refillSummary(fleet.refill);
  if(refill && (fleet.state==='stopped' || fleet.phase==='teardown')) {
    const cleared=fleet.teardownDone===true;
    refill.rows=refill.rows.map(row=>({...row,state:cleared?'offline':'stopping',stage:cleared?'offline':'stopping',online:cleared?false:row.online,
      deadline:null,reason:cleared?'收队已确认；断点保留':'正在收队，等待下线确认'}));
    if(cleared){refill.running=0;refill.paused=0;}
  }
  const accountItems = batchIds.map((id) => {
    const ref = accountRef(fleet, id);
    return { id, index: ref.index, label: ref.label, username: ref.username, display: formatAccount(fleet, id) };
  });
  return {
    id: fleet.id,
    runtimeReason:runtimeReason(fleet),
    timing:timingReport(fleet),
    relay:fleet.relay?{name:fleet.relay.name,region:fleet.relay.region,endAt:fleet.relay.endAt,held:!!fleet.relay.held}:null,
    admissionsPaused:admissionsPaused(fleet),
    runSummary: (()=>{const r=runReport(fleet);return {counts:r.counts,pending:r.pending,truncated:r.truncated,startedAt:r.startedAt,endedAt:r.endedAt};})(),
    sparringResult:fleet.cfg.refill?.sparringWinner?(fleet.refill?sparringResults(fleet.refill.results):fleet.sparringResult):null,
    refillRules:fleet.cfg.refill,
    group: fleet.group ? { id: fleet.group.id, name: fleet.group.name, slots: fleet.group.slots } : null,
    avoidance: {...avoidance, ids:[...waiting]},
    state: fleet.state,
    phase: fleet.phase,
    message: capture&&fleet.phase==='inventory'&&!fleet.maintenanceHalt&&!fleet.authHalt&&['running','waiting'].includes(fleet.state)?inventoryMessage(capture):fleet.message,
    ...(capture?{inventoryProgress:capture}:{}),
    loop: Math.min(fleet.loop + 1, fleet.cfg.loops), // 内部 0 起算，对外展示第几轮（1 起算）
    loops: fleet.cfg.loops,
    cursor: capture?capture.saved+capture.failed+capture.skipped:fleet.cursor,
    poolTotal: fleet.cfg.poolIds.length,
    batchNo: fleet.batchNo,
    batchAttempt: fleet.batchAttempt ?? 1,
    batchAttempts: fleet.cfg.batchAttempts ?? STRICT_BATCH_ATTEMPTS,
    accountRange: formatAccountRange(fleet, batchIds),
    taskSummary: taskSummary(fleet.cfg),
    accountProgress: refill ? {rows:refill.rows,onlineCount:refill.rows.filter(row=>row.online).length} : projectFleetAccounts(fleet),
    refill:refill?{...refill,key:refillKey(fleet),queue:refill.queue.map(r=>queueDetails({...r,display:formatAccount(fleet,r.cid)}))} : null,
    executionQueue:refill||capture?null:[...new Set([...(fleet.forcedBatchIds??[]),...(fleet.deferred??[]),...fleet.cfg.poolIds.slice(fleet.cursor)])].map(cid=>queueDetails({cid,display:formatAccount(fleet,cid),kind:(fleet.forcedBatchIds??[]).includes(cid)?'batchRetry':'pending',attempt:(fleet.forcedBatchIds??[]).includes(cid)?fleet.batchAttempt:1,reason:(fleet.forcedBatchIds??[]).includes(cid)?'重试原批账号，按实时空位分批':''})),
    batch: {
      size: fleet.batch.ids.length,
      leaderId: fleet.batch.leaderId,
      leaderDisplay: fleet.batch.leaderId != null ? formatAccount(fleet, fleet.batch.leaderId) : null,
      accounts: accountItems,
      tetheredCount: fleet.batch.tethered.length,
      relationshipCheck:fleet.batch.relationshipCheck??null,
      taskCount: fleet.batch.taskIds.length,
      activatedCount: fleet.batch.activated.length,
      activatedAt: fleet.batch.activatedAt,
    },
    soakUntil: fleet.soakUntil,
    soakClock: fleet.soakClock ?? null,
    preloginUntil: fleet.preloginUntil ?? null,
    battleProgress: fleet.batch.battleMonitor?.summary ? {
      ...fleet.batch.battleMonitor.summary,
      nextCheckAt: fleet.batch.battleMonitor.nextCheckAt ?? null,
      tail: fleet.batch.battleMonitor.tail ?? null,
      rows: fleet.batch.battleMonitor.summary.rows.map(row => ({ ...row, display: formatAccount(fleet, row.cid) })),
    } : null,
    stampProgress: { polling: { intervalMs: fleet.cfg.stampPollMs ?? 15000, concurrency: fleet.cfg.stampReadConcurrency ?? 3, pending: fleet.batch.stampLiveRound?.pending?.length ?? 0, nextAt: fleet.batch.stampLiveRound?.nextAt ?? 0, backoffUntil: Math.max(fleet.batch.stampLiveRound?.backoffUntil ?? 0, stampReadBackoffUntil) }, followers: Object.values(fleet.batch.stampFollowerChecks ?? {}).flatMap(checks => Object.entries(checks).map(([cid, row]) => ({ ...row, display: formatAccount(fleet, cid) }))), rows:Object.values(fleet.batch.stampRows??{}), mode: fleet.cfg.stampEndMode, issues: unresolvedStampIssues(fleet).map(i => ({ ...i, display: formatAccount(fleet, i.cid) })), done: fleet.batch.stampDone?.length ?? 0, total: Object.keys(fleet.batch.stampPolicies ?? {}).length },
    accountOrder: fleet.cfg.accountOrder,
    stats: { ...fleet.stats },
    checkpoint: (() => { const cp = checkpointInfo(fleet); return cp ? { ...cp, nextRange: formatAccountRange(fleet, cp.nextIds) } : null; })(),
    canResume: fleet.state === 'error' && fleet.authHalt === true,
    stopCleanup: fleet.state === 'stopped' ? {
      done: fleet.teardownDone === true,
      attempt: fleet.stopCleanupAttempt ?? 0,
      retryAt: fleet.stopRetryAt ?? null,
      lastError: fleet.stopLastError ?? '',
      manuallyConfirmed: !!fleet.manualOfflineConfirmedAt,
    } : null,
    symbiosis: fleet.symbiosis?.enabled ? {
      enabled: true,
      pageIndex: fleet.symbiosis.pageIndex + 1,
      pageTotal: fleet.symbiosis.pages.length,
      pageName: fleet.symbiosis.pages[fleet.symbiosis.pageIndex]?.name ?? '',
      outerLoop: fleet.symbiosis.outerLoop + 1,
      outerLoops: fleet.symbiosis.outerLoops,
    } : null,
  };
}

async function getPublicFleet() {
  return publicFleet(await loadFleet());
}

/** 离线测试隔离：正式运行不会调用。 */
function resetFleetCacheForTests() {
  healRequest = null;
  admissionControl = null;
  cache = undefined;
  loadPromise = null;
  advancing = null;
  rehydrating = null;
  advanceProgressAt = 0;
  lastBusyWarningAt = 0;
  finalizingStop = null;
  stopIntake = null;
  stopRequested = false;
}

// ——— 保留账号（多大号）：独立于 cfg，跨轮换生效（SPEC §2/§5.2） ———

// 实现已搬到 lib/keep.js（加了按名字保护 + API 层守卫），这里只做转发，保持旧调用点不变。
const listKeepIds = keep.listKeepIds;
const setKeepIds = keep.setKeepIds;

/**
 * 当前轮换配置里的打团大号。background 的 stripKeepIds 要用它，
 * 好让手动批量路径也别碰大号（原来大号只在轮换内部受保护）。
 */
async function listAnchorIds() {
  const f = await loadFleet();
  return f?.cfg?.anchorIds ?? [];
}

// ——— cfg 归一化 ———

function clampInt(v, min, max, dflt) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}

function normalizeTaskList(value) {
  return Array.isArray(value)
    ? [...new Set(value.map(canonicalTaskType).filter((task) => TASK_TYPES.includes(task)))]
    : [];
}

function normalizeTaskMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [rawTask, item] of Object.entries(value)) {
    const task = canonicalTaskType(rawTask);
    if (!TASK_TYPES.includes(task)) continue;
    // 新键优先；旧 autoclaim_quests 只在 researcher 尚不存在时迁移。
    if (!(task in out) || rawTask === task) out[task] = item;
  }
  return out;
}

/** 日志中的秒数保留必要的小数，避免 500ms 被显示成 1s。 */
function formatSeconds(ms) {
  const seconds = Math.max(0, Number(ms) || 0) / 1000;
  return Number.isInteger(seconds) ? String(seconds) : String(Number(seconds.toFixed(3)));
}

/** 挂机日志保留必要的小数分钟，例如 30000ms 显示成 0.5 分钟。 */
/** 耗时格式化：46.8 分钟 / 1 小时 12 分。汇总里比裸秒数好读得多。 */
function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const min = ms / 60000;
  if (min < 1) return `${Math.round(ms / 1000)} 秒`;
  if (min < 60) return `${min.toFixed(1)} 分钟`;
  const h = Math.floor(min / 60);
  return `${h} 小时 ${Math.round(min % 60)} 分`;
}

function formatMinutes(ms) {
  const minutes = Math.max(0, Number(ms) || 0) / 60_000;
  return Number.isInteger(minutes) ? String(minutes) : String(Number(minutes.toFixed(3)));
}

function buildAccountRefs(creds, ordinals) {
  const sorted = sortAccountCredentials(creds);
  return Object.fromEntries(sorted.map((c, index) => [String(c.id), {
    id: c.id,
    index: ordinals ? ordinals[c.id] ?? null : index + 1,
    label: String(c.label ?? '').trim(),
    username: String(c.auth_username ?? '').trim(),
    accountStatus: String(c.account_status ?? ''),
    isActive: c.is_active ?? null,
  }]));
}

function accountRef(fleet, id) {
  return fleet?.accountRefs?.[String(id)] ?? { id, index: null, label: '', username: '' };
}

function formatAccount(fleet, id) {
  const ref = accountRef(fleet, id);
  const number = ref.index ? `#${ref.index}` : `ID ${id}`;
  const label = ref.label ? ` [${ref.label}]` : '';
  const username = ref.username && ref.username !== ref.label ? ` (${ref.username})` : '';
  return `${number}${label}${username}`;
}

function formatAccounts(fleet, ids, limit = Infinity) {
  const list = [...new Set(ids ?? [])];
  const shown = list.slice(0, limit).map((id) => formatAccount(fleet, id));
  return `${shown.join(', ')}${list.length > shown.length ? `，另 ${list.length - shown.length} 个` : ''}`;
}

function formatAccountRange(fleet, ids) {
  const refs = [...new Set(ids ?? [])].map((id) => accountRef(fleet, id)).filter((r) => r.index);
  if (!refs.length) return ids?.length ? `${ids.length} 个账号` : '—';
  const indexes = refs.map((r) => r.index).sort((a, b) => a - b);
  const contiguous = indexes.every((v, i) => i === 0 || v === indexes[i - 1] + 1);
  return contiguous ? `#${indexes[0]}–#${indexes[indexes.length - 1]}` : indexes.map((n) => `#${n}`).join(', ');
}

/**
 * 本批里哪些号是"独立小号"。
 *
 * 优先用显式指定的 soloIds（在本批内的那些）；没指定就按 soloCount 从
 * **冻结顺序的前 N 个**取。取前面而不是后面，是因为冻结顺序是稳定的，
 * 你在界面上一眼就能对上"哪几个是独立的"。
 */
function soloIdsOfBatch(cfg, batchIds) {
  if (!cfg?.soloEnabled) return [];
  const inBatch = new Set(batchIds ?? []);
  const explicit = (cfg.soloIds ?? []).filter((id) => inBatch.has(id));
  if (explicit.length) return explicit;
  const n = Math.max(0, Math.min(cfg.soloCount ?? 0, (batchIds?.length ?? 0) - 1));
  return (batchIds ?? []).slice(0, n);
}

/** 独立小号自己的任务清单；空数组表示沿用普通小号那套。 */
function soloTypesOf(cfg) {
  return (cfg?.soloTaskTypes ?? []).length ? cfg.soloTaskTypes : (cfg?.taskTypes ?? []);
}

function leaderPlanActive(cfg) {
  return cfg?.tether === true && cfg?.leaderPlanEnabled === true
    && Array.isArray(cfg?.leaderTaskTypes) && cfg.leaderTaskTypes.length > 0;
}

function effectiveCrewTaskTypes(cfg) {
  return leaderPlanActive(cfg) ? cfg.leaderTaskTypes : (cfg?.taskTypes ?? []);
}

function taskSummary(cfg) {
  const small = (cfg?.taskTypes ?? []).map((t) => TASK_LABELS[t] ?? t);
  const leader = leaderPlanActive(cfg)
    ? cfg.leaderTaskTypes.map((t) => TASK_LABELS[t] ?? t)
    : [];
  const plans = Array.isArray(cfg?.anchorPlans) && cfg.anchorPlans.length
    ? cfg.anchorPlans
    : ((cfg?.anchorTaskTypes ?? []).length
      ? [{ slot: 'primary', taskTypes: cfg.anchorTaskTypes }]
      : []);
  const parts = [];
  if (cfg?.inventoryOnly) parts.push('仅采集仓库');
  if (cfg?.candy?.enabled) parts.push(cfg.candy.preview ? 'Candy 预览（不扣糖）' : '自动 Candy');
  if (cfg?.specialResearchEnabled) parts.push('Special Research 随机分支');
  if (cfg?.coordEnabled) parts.push('飞坐标');
  if (leader.length) parts.push(`车头：${leader.join(' → ')}`);
  else if (small.length) parts.push(small.join(' → '));
  for (const plan of plans) {
    const label = plan.slot === 'secondary' || plan.role === 'secondary' ? '副大号' : '主大号';
    const tasks = (plan.taskTypes ?? []).map((t) => TASK_LABELS[t] ?? t);
    if (tasks.length) parts.push(`${label}：${tasks.join(' → ')}`);
  }
  return parts.join('；') || '无任务';
}

function normalizeCfg(raw) {
  const cfg = { ...CFG_DEFAULTS, ...(raw ?? {}) };
  cfg.battleFinish = normalizeBattleFinish(raw?.battleFinish);
  cfg.refill = normalizeRefill(raw?.refill);
  cfg.inventoryOnly = raw?.inventoryOnly === true;
  cfg.inventoryStream = cfg.inventoryOnly && raw?.inventoryStream === true;
  cfg.capacityCandy = raw?.capacityCandy === true;
  cfg.capacityCleanup = raw?.capacityCleanup ?? null;
  cfg.bundleConfigs = normalizeTaskMap(raw?.bundleConfigs);
  if (cfg.inventoryOnly) Object.assign(cfg, { taskTypes: [], anchorIds: [], anchorPlans: [], anchorTaskTypes: [],
    leaderPlanEnabled: false, leaderTaskTypes: [], tether: false, onboardEnabled: false,
    specialResearchEnabled: false, coordEnabled: false, soloEnabled: false, soloTaskTypes: [], leaderBundleEnabled: false });
  cfg.candy = normalizeCandyConfig(cfg.inventoryOnly ? { enabled: false } : raw?.candy);
  cfg.poolIds = Array.isArray(cfg.poolIds) ? cfg.poolIds.map(Number).filter(Number.isFinite) : [];
  cfg.taskTypes = normalizeTaskList(cfg.taskTypes);
  const legacyLeaderBundle = cfg.leaderBundleEnabled === true;
  cfg.soloEnabled = cfg.soloEnabled === true;
  cfg.soloIds = Array.isArray(cfg.soloIds)
    ? [...new Set(cfg.soloIds.map(Number).filter(Number.isFinite))] : [];
  cfg.soloCount = clampInt(cfg.soloCount, 0, 50, 0);
  cfg.soloTaskTypes = normalizeTaskList(cfg.soloTaskTypes);
  cfg.soloConfigSource = ['inherit', 'server', 'preset', 'assigned', 'bundle']
    .includes(cfg.soloConfigSource) ? cfg.soloConfigSource : 'inherit';
  cfg.soloPresetIds = normalizeTaskMap(cfg.soloPresetIds);
  cfg.soloBundleConfigs = normalizeTaskMap(cfg.soloBundleConfigs);
  if (cfg.soloEnabled && !cfg.soloIds.length && cfg.soloCount <= 0) cfg.soloCount = 1;

  // 小号互动模式打开时，车头独立方案强制关闭。
  // 这两套东西在这个模式下会互相打架：车头模式下只有车头会被派任务，
  // 而"给那 19 个的方案"就是通用方案本身。再让车头跑另一套，
  // 那 19 个就没有任何号在跑通用方案了 —— 配置看起来对，实际全空转。
  cfg.leaderPlanEnabled = !cfg.soloEnabled
    && (cfg.leaderPlanEnabled === true || legacyLeaderBundle);
  cfg.leaderTaskTypes = Array.isArray(raw?.leaderTaskTypes)
    ? normalizeTaskList(raw.leaderTaskTypes)
    : (legacyLeaderBundle ? cfg.taskTypes.slice() : []);
  cfg.leaderConfigSource = ['inherit', 'bundle', 'server', 'preset', 'assigned'].includes(raw?.leaderConfigSource)
    ? raw.leaderConfigSource : (legacyLeaderBundle ? 'bundle' : 'inherit');
  cfg.leaderPresetIds = normalizeTaskMap(cfg.leaderPresetIds);
  // 继续保留旧字段，让旧 UI / 旧快照能读取；实际执行统一看 leaderPlan*。
  cfg.leaderBundleEnabled = cfg.leaderPlanEnabled && cfg.leaderConfigSource === 'bundle';
  cfg.leaderBundleConfigs = normalizeTaskMap(cfg.leaderBundleConfigs);
  Object.assign(cfg, timewin.normalizeWindowCfg(cfg));
  cfg.healBeforeTasks = cfg.healBeforeTasks === true;
  cfg.coordEnabled = cfg.coordEnabled === true;
  cfg.coordScan = cfg.coordScan !== false;
  cfg.coordMode = ['tour', 'per_batch', 'per_loop', 'fixed'].includes(cfg.coordMode) ? cfg.coordMode : 'tour';
  cfg.coordConcurrency = clampInt(cfg.coordConcurrency, 1, Number.MAX_SAFE_INTEGER, CFG_DEFAULTS.coordConcurrency);
  cfg.coordOrder = ['by_account', 'by_point'].includes(cfg.coordOrder) ? cfg.coordOrder : 'by_account';
  cfg.coordDwellMs = clampInt(cfg.coordDwellMs, 100, 600_000, CFG_DEFAULTS.coordDwellMs);
  cfg.coordPoints = (Array.isArray(cfg.coordPoints) ? cfg.coordPoints : [])
    .map((p) => ({
      lat: Number(p?.lat), lon: Number(p?.lon),
      name: String(p?.name ?? '').slice(0, 40),
    }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)
      && p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180);
  if (cfg.coordEnabled && !cfg.coordPoints.length) cfg.coordEnabled = false;
  cfg.anchorTaskTypes = normalizeTaskList(cfg.anchorTaskTypes);
  cfg.anchorConfigSource = ['inherit', 'bundle', 'server', 'preset', 'assigned'].includes(cfg.anchorConfigSource)
    ? cfg.anchorConfigSource : 'inherit';
  cfg.anchorPresetIds = normalizeTaskMap(cfg.anchorPresetIds);
  cfg.anchorBundleConfigs = normalizeTaskMap(cfg.anchorBundleConfigs);
  cfg.anchorIds = Array.isArray(cfg.anchorIds)
    ? [...new Set(cfg.anchorIds.map(Number).filter(Number.isFinite))]
    : [];
  const validAnchorSources = new Set(['inherit', 'bundle', 'server', 'preset', 'assigned']);
  const rawPlans = Array.isArray(cfg.anchorPlans) ? cfg.anchorPlans : [];
  const legacyPlans = !rawPlans.length && cfg.anchorTaskTypes.length
    ? cfg.anchorIds.map((credentialId, index) => ({
        slot: index === 0 ? 'primary' : 'secondary',
        credentialId,
        taskTypes: cfg.anchorTaskTypes,
        configSource: cfg.anchorConfigSource,
        presetIds: cfg.anchorPresetIds,
        bundleConfigs: cfg.anchorBundleConfigs,
      }))
    : [];
  const seenAnchorIds = new Set();
  const seenSlots = new Set();
  cfg.anchorPlans = [...rawPlans, ...legacyPlans].map((rawPlan, index) => {
    const credentialId = Number(rawPlan?.credentialId);
    const slot = rawPlan?.slot === 'secondary' || rawPlan?.role === 'secondary'
      ? 'secondary' : (index === 1 ? 'secondary' : 'primary');
    return {
      slot,
      role: slot,
      credentialId,
      taskTypes: normalizeTaskList(rawPlan?.taskTypes),
      configSource: validAnchorSources.has(rawPlan?.configSource) ? rawPlan.configSource : 'inherit',
      presetIds: normalizeTaskMap(rawPlan?.presetIds),
      bundleConfigs: normalizeTaskMap(rawPlan?.bundleConfigs),
      rolePresetRef: String(rawPlan?.rolePresetRef ?? ''),
      name: String(rawPlan?.name ?? ''),
    };
  }).filter((plan) => {
    if (!Number.isFinite(plan.credentialId) || !cfg.anchorIds.includes(plan.credentialId)
        || !plan.taskTypes.length || seenAnchorIds.has(plan.credentialId) || seenSlots.has(plan.slot)) return false;
    seenAnchorIds.add(plan.credentialId);
    seenSlots.add(plan.slot);
    return true;
  });
  cfg.batchSize = clampInt(cfg.batchSize, 1, Number.MAX_SAFE_INTEGER, CFG_DEFAULTS.batchSize);
  cfg.reserve = clampInt(cfg.reserve, 0, Number.MAX_SAFE_INTEGER, CFG_DEFAULTS.reserve);
  cfg.soakMs = clampInt(cfg.soakMs, 6_000, 86_400_000, CFG_DEFAULTS.soakMs);
  cfg.loops = clampInt(cfg.loops, 1, 999, CFG_DEFAULTS.loops);
  cfg.batchGapMs = clampInt(cfg.batchGapMs, 0, 86_400_000, CFG_DEFAULTS.batchGapMs);
  cfg.skipCooldownMs = clampInt(cfg.skipCooldownMs, 0, 86_400_000, CFG_DEFAULTS.skipCooldownMs);
  cfg.quarantineAfter = clampInt(cfg.quarantineAfter, 1, 99, CFG_DEFAULTS.quarantineAfter);
  // 上限不能写死：不同 Apex 套餐的 max_sessions 不同。这里只清洗成正整数，
  // phaseConnect 取得服务端实时上限后再做最终钳制。
  {
    const requested = Math.floor(Number(cfg.activateConcurrency));
    cfg.activateConcurrency = Number.isFinite(requested)
      ? Math.max(1, requested)
      : CFG_DEFAULTS.activateConcurrency;
  }
  cfg.dispatchGroupSize = clampInt(cfg.dispatchGroupSize, 0, Number.MAX_SAFE_INTEGER, CFG_DEFAULTS.dispatchGroupSize);
  cfg.dispatchGapMs = clampInt(cfg.dispatchGapMs, 0, 300_000, CFG_DEFAULTS.dispatchGapMs);
  cfg.taskGapMs = clampInt(cfg.taskGapMs, 0, 300_000, CFG_DEFAULTS.taskGapMs);
  cfg.autoBatchSize = Boolean(cfg.autoBatchSize);
  cfg.tether = Boolean(cfg.tether);
  const recoveryTimes = recoveryLimits(cfg);
  cfg.recoveryIdleMs = recoveryTimes.idleMs; cfg.recoveryTotalMs = recoveryTimes.totalMs;
  cfg.earlyExit = Boolean(cfg.earlyExit);
  cfg.stampPollMs = clampInt(cfg.stampPollMs, 100, 300_000, CFG_DEFAULTS.stampPollMs);
  cfg.stampReadConcurrency = clampInt(cfg.stampReadConcurrency, 1, 6, CFG_DEFAULTS.stampReadConcurrency);
  cfg.stampAuto = Boolean(cfg.stampAuto);
  cfg.stampCatchOnlyShiny = Boolean(cfg.stampCatchOnlyShiny);
  cfg.stampSendNotification = cfg.stampSendNotification === true;
  cfg.stampEndMode = cfg.stampEndMode === 'timer' ? 'timer' : 'status';
  cfg.accountOrder = cfg.accountOrder === 'reverse' ? 'reverse' : 'forward';
  cfg.stampScope = STAMP_SCOPES.has(cfg.stampScope) ? cfg.stampScope : 'rewarded';
  cfg.stampRallyId = typeof cfg.stampRallyId === 'string' ? cfg.stampRallyId.trim() : '';
  cfg.onboardEnabled = Boolean(cfg.onboardEnabled);
  cfg.onboardTeam = clampInt(cfg.onboardTeam, 0, 3, CFG_DEFAULTS.onboardTeam); // 0 = 随机
  cfg.onboardNickname = typeof cfg.onboardNickname === 'string' ? cfg.onboardNickname.trim() : '';
  cfg.specialResearchEnabled = cfg.specialResearchEnabled === true;
  cfg.specialResearchRetryMs = clampInt(
    cfg.specialResearchRetryMs, 0, 300_000, CFG_DEFAULTS.specialResearchRetryMs,
  );
  cfg.specialResearchFocusGapMs = clampInt(
    cfg.specialResearchFocusGapMs, 0, 30_000, CFG_DEFAULTS.specialResearchFocusGapMs,
  );
  cfg.configSource = CFG_SOURCES.has(cfg.configSource) ? cfg.configSource : 'server';
  cfg.presetIds = cfg.presetIds && typeof cfg.presetIds === 'object' ? cfg.presetIds : {};
  cfg.strictBatch = cfg.strictBatch !== false;
  cfg.batchAttempts = clampInt(cfg.batchAttempts, 1, 10, STRICT_BATCH_ATTEMPTS);
  cfg.onBatchFailure = cfg.onBatchFailure === 'skip' ? 'skip' : 'halt';
  cfg.presetPageId = String(cfg.presetPageId ?? '').trim();
  cfg.tetherAttempts = clampInt(cfg.tetherAttempts, 1, 10, STRICT_TETHER_ATTEMPTS);
  cfg.taskAttempts = clampInt(cfg.taskAttempts, 1, 10, STRICT_TASK_ATTEMPTS);
  if(cfg.refill.sparringWinner){
    const plan=sparringConfig(cfg.refill.sparringWinner,cfg.poolIds,cfg.refill.maxMs/60000,cfg.refill.releasePair);
    Object.assign(cfg,plan,{refill:normalizeRefill(plan.refill)});
  }
  cfg.cleanupAttempts = clampInt(cfg.cleanupAttempts, 1, 10, STRICT_CLEANUP_ATTEMPTS);
  return cfg;
}

// ——— 启动 / 停止 ———

/**
 * 启动前预检要查服务端配置列表。共生 N 页就会打 N 次同样的请求，
 * 而 startFleet 必须在这之后才能回消息 —— 页数一多就撞上
 * Service Worker 的 30 秒空闲回收（网络请求不算"活动"），
 * popup 收到「message port closed」。这份数据全页共用，缓存一次就够。
 */
async function prepareCfg(rawCfg, creds, protectedSet, pageName = '', configCache = null) {
  const cfg = await bindPresetConfig(normalizeCfg(await resolveRolePresets(rawCfg, configCache?.rolePresets)), presets, {capture:!rawCfg?.pinnedPresets,onRepair: message=>deps.log('warn', message)});
  const prefix = pageName ? `共生任务页「${pageName}」：` : '';
  if (cfg.configSource === 'bundle' && cfg.taskTypes.some(t => !cfg.bundleConfigs[t])) throw new Error(`${prefix}任务 Bundle 缺少配置`);
  if (cfg.capacityCleanup && (cfg.taskTypes.length !== 1 || cfg.taskTypes[0] !== cleanupTask(cfg.capacityCleanup.filters?.kind)
      || cfg.configSource !== 'bundle' || cfg.soloEnabled || cfg.anchorIds.length || cfg.candy.enabled || cfg.coordEnabled || cfg.onboardEnabled || cfg.specialResearchEnabled)) throw new Error('容量清理必须独立执行且只包含对应清理任务');
  if (cfg.capacityCandy && (cfg.tether || cfg.soloEnabled || cfg.anchorIds.length || cfg.taskTypes.length)) throw new Error('糖果整理必须逐账号独立处理，不使用车头或其他任务');
  validateCandyConfig(cfg.candy);
  validateRefill(cfg);
  cfg.battleFinish.raidCountEnabled = raidCountPolicy(cfg);
  if (cfg.battleFinish.raidCountEnabled) Object.assign(cfg.battleFinish, { mode: 'status', waitForBattle: true });
  if (cfg.inventoryOnly) cfg.battleFinish.mode = 'timer';
  if (cfg.battleFinish.mode === 'status') {
    const crewTypes = cfg.tether && cfg.leaderPlanEnabled ? cfg.leaderTaskTypes : cfg.taskTypes;
    const types = new Set([...crewTypes, ...(cfg.soloEnabled ? soloTypesOf(cfg) : [])].filter(t => BATTLE_TYPES.has(t)));
    if (cfg.battleFinish.raidCountEnabled && (types.size !== 1 || !types.has('raider'))) throw new Error(`${prefix}团战场次判定只适用于 Raid；请为小号选择团战，或关闭独立场次判定`);
    if (types.size === 0 && hasStampWork(cfg)) cfg.battleFinish.mode = 'timer';
    if (cfg.battleFinish.mode === 'status' && types.size !== 1) throw new Error(`${prefix}战斗状态模式需要小号执行 Raid 或 Max Battle 中的一种；其他任务请使用原始 Timer 模式`);
  }
  const leaderEnabled = cfg.tether && cfg.leaderPlanEnabled;
  const hasLeaderTasks = leaderEnabled && cfg.leaderTaskTypes.length > 0;
  if (!cfg.taskTypes.length && !hasLeaderTasks && !cfg.anchorPlans.length
      && !cfg.coordEnabled && !cfg.specialResearchEnabled && !cfg.candy.enabled && !cfg.inventoryOnly) {
    throw new Error(`${prefix}至少选择一个任务类型，或开启坐标轮换 / Special Research / 自动 Candy`);
  }
  if (!cfg.taskTypes.length && cfg.anchorPlans.length && !cfg.anchorIds.length && !cfg.coordEnabled) {
    throw new Error(`${prefix}只选择了大号独立任务，但没有设置任何打团大号`);
  }
  for (const t of cfg.taskTypes) {
    if (!TASK_TYPES.includes(t) && !(cfg.refill.sparringWinner && t==='sparring')) throw new Error(`${prefix}未知任务类型：${t}`);
  }
  for (const t of cfg.leaderTaskTypes) {
    if (!TASK_TYPES.includes(t)) throw new Error(`${prefix}未知车头任务类型：${t}`);
  }
  if (leaderEnabled && !cfg.leaderTaskTypes.length) {
    throw new Error(`${prefix}已开启车头独立任务方案，但没有选择车头任务`);
  }
  if (leaderEnabled && cfg.leaderConfigSource === 'bundle') {
    const missing = cfg.leaderTaskTypes.filter(
      (t) => !Object.prototype.hasOwnProperty.call(cfg.leaderBundleConfigs, t),
    );
    if (missing.length) {
      throw new Error(`${prefix}车头独立 Bundle 缺少配置：${missing.join('、')}`);
    }
  }
  let presetMap = null;
  /**
   * 启动前校验预设是否存在。
   *
   * **必须从这一页指定的配置页取，不能读全局库。**
   * 之前读的是 listPresetsMap()（当前生效的那套），于是：
   *   · 你给共生第 2 页选了配置页 B，校验却拿配置页 A（或刚导入前的空库）去验
   *   · B 里的预设 ID 在全局库里不存在 → 启动直接被拦下
   * 这就是"刚导入预设、选好就启动不了"和"共生每页选了却像没选"的同一个根因：
   * **校验和实际派发读的不是同一份数据。**
   */
  const validatePresetTasks = async (label, taskTypes, presetIds) => {
    if (presetMap === null) {
      presetMap = cfg.pinnedPresets ?? (cfg.presetPageId
        ? ((await presets.readPresetPage(cfg.presetPageId))?.presets ?? {})
        : await presets.listPresetsMap());
    }
    for (const t of taskTypes) {
      const pid = presetIds?.[t];
      const preset = pid ? presetMap[pid] : null;
      if (!preset) throw new Error(`${prefix}${label}任务 ${t} 未指定有效预设`);
      if (preset.taskType !== t) {
        throw new Error(`${prefix}${label}预设类型不匹配：「${preset.name}」是 ${preset.taskType}，不能用于 ${t}`);
      }
    }
  };
  const unplannedAnchorIds = cfg.anchorIds.filter(
    (id) => !cfg.anchorPlans.some((plan) => plan.credentialId === id),
  );
  // 车头独立方案启用后，Tether 车头不再消费小号通用任务；但普通模式、未单独规划的
  // 大号仍会使用通用任务，因此只有这些真实消费者存在时才校验通用预设。
  const generalTaskConsumers = !cfg.tether || !leaderEnabled || unplannedAnchorIds.length > 0;
  if (cfg.configSource === 'preset' && generalTaskConsumers) {
    await validatePresetTasks('', cfg.taskTypes, cfg.presetIds);
  }
  if (leaderEnabled) {
    const source = cfg.leaderConfigSource === 'inherit' ? cfg.configSource : cfg.leaderConfigSource;
    const presetIds = cfg.leaderConfigSource === 'inherit' ? cfg.presetIds : cfg.leaderPresetIds;
    if (source === 'preset') await validatePresetTasks('车头', cfg.leaderTaskTypes, presetIds);
  }
  for (const plan of cfg.anchorPlans) {
    const roleLabel = plan.slot === 'secondary' ? '副大号' : '主大号';
    const effectiveSource = plan.configSource === 'inherit' ? cfg.configSource : plan.configSource;
    const effectivePresetIds = plan.configSource === 'inherit' ? cfg.presetIds : plan.presetIds;
    if (effectiveSource === 'preset') {
      await validatePresetTasks(roleLabel, plan.taskTypes, effectivePresetIds);
    }
    if (plan.configSource === 'bundle') {
      const missing = plan.taskTypes.filter(
        (t) => !Object.prototype.hasOwnProperty.call(plan.bundleConfigs, t),
      );
      if (missing.length) {
        throw new Error(`${prefix}${roleLabel}独立 Bundle 缺少配置：${missing.join('、')}`);
      }
    }
  }

  if(cfg.accountSelection){const matched=resolveAccountSelection(cfg.accountSelection,creds,[...protectedSet]);cfg.poolIds=matched.ids;cfg.accountSelection={...cfg.accountSelection,expected:matched.rows.filter(r=>['matched','duplicate'].includes(r.status)).map(({name,id})=>({name,id}))};}
  if(cfg.reservationPool){
    const known=new Set(creds.map(c=>Number(c.id)));
    const missing=cfg.poolIds.filter(id=>!known.has(id));
    if(missing.length)await deps.log('warn',prefix+'预约跳过已删除账号 '+missing.length+' 个（CID '+missing.slice(0,8).join('、')+'）');
    cfg.poolIds=cfg.poolIds.filter(id=>known.has(id));
    if(!cfg.poolIds.length)throw Error(prefix+'预约名单中的账号均已删除');
  }
  if(cfg.strictPoolIds){if(!cfg.poolIds.length)throw Error('所选名单为空，未启动');const known=new Set(creds.map(c=>Number(c.id)));const missing=cfg.poolIds.filter(id=>!known.has(id));if(missing.length)throw Error('以下账号已不在当前空间，请重新核对：'+missing.join('、'));}
  let poolIds = cfg.poolIds.length ? cfg.poolIds.slice() : creds.map((c) => c.id);
  const bannedIds=new Set(creds.filter(bannedCredential).map(c=>Number(c.id)));
  poolIds = poolIds.filter((id) => !bannedIds.has(Number(id)) && !protectedSet.has(id) && !cfg.anchorIds.includes(id));
  if (!poolIds.length) throw new Error(`${prefix}账号池为空（保留账号与打团大号已剔除）`);
  // Apply once while preparing a new run. The persisted pool is the frozen order.
  if (cfg.accountOrder === 'reverse') poolIds.reverse();
  cfg.poolIds = poolIds;

  // Count completion requires an explicit target for every selected account.
  // Validate all local assignments before any startup cleanup or login occurs.
  if(cfg.refill.enabled&&cfg.refill.completion!=='task'){
    const type=refillPrimaryType(cfg);
    const rows=await resolveWithPage(cfg,poolIds,type,refillConfigOptions(cfg,type));
    if(rows.length!==poolIds.length)throw Error(prefix+'无法解析全部补位账号的任务配置');
    for(const row of rows){
      try{validateRefillTarget(cfg,row.config,row.id);}catch(error){error.message=prefix+error.message;throw error;}
    }
  }

  // configSource='server' 时 config 传 null，完全依赖服务端已存的那份全局配置。
  // 服务端没存过就会被拒：实测 routing 回 409 TASK_ERROR
  // "creating runner: routing requires at least 2 waypoints"。这种失败只写进日志，
  // 用户看到的只是"任务没启动"却查不出原因，所以必须启动前拦下并指明出路。
  // 放在建池之后：configs 端点在多号在线时**强制**要 credential_id，这里才有号可给。
  const serverTasks = new Set();
  if (cfg.configSource === 'server' && generalTaskConsumers) {
    for (const task of cfg.taskTypes) serverTasks.add(task);
  }
  if (leaderEnabled) {
    const source = cfg.leaderConfigSource === 'inherit' ? cfg.configSource : cfg.leaderConfigSource;
    if (source === 'server') for (const task of cfg.leaderTaskTypes) serverTasks.add(task);
  }
  for (const plan of cfg.anchorPlans) {
    const source = plan.configSource === 'inherit' ? cfg.configSource : plan.configSource;
    if (source === 'server') for (const task of plan.taskTypes) serverTasks.add(task);
  }
  if (serverTasks.size) {
    let stored = null;
    try {
      if (configCache && configCache.loaded) {
        stored = configCache.value;      // 同一次启动内复用，不再逐页打请求
      } else {
        stored = (await deps.api.listConfigs(cfg.anchorIds[0] ?? poolIds[0])) ?? [];
        if (configCache) { configCache.loaded = true; configCache.value = stored; }
      }
    } catch {
      // 拉不到就别瞎拦，交给运行时按单个任务失败处理
      //（dispatch 会把服务端原因连同建议一起写进日志）。
      await deps.log('warn', '无法读取服务端配置列表，已跳过启动前预检；若某任务起不来请看日志里的服务端原因');
    }
    if (Array.isArray(stored)) {
      const have = new Set(stored.map((c) => c.task_type));
      // 集章开了自动挑选就不看服务端配置：rally_id 是每次派发前按号现算的
      const missing = [...serverTasks].filter(
        (t) => !have.has(t) && !(t === 'stamp_rally' && cfg.stampAuto),
      );
      if (missing.length) {
        throw new Error(
          `${prefix}服务端没有保存这些任务的配置：${missing.join('、')}。`
          + `请改用「指定预设」（可先在预设页导入 bundle），或先在站点里把它们各配置并保存一次。`,
        );
      }
    }
  }
  return cfg;
}


// Resolve and freeze account identities without activating accounts or starting tasks.
async function resolveRelayConfig(raw) {
  await deps.restoreToken();const creds=await deps.api.listCredentials();await keep.refreshFromCredentials(creds);const protectedSet=await keep.protectedIds(),cache={loaded:false,value:null,rolePresets:new Map()};
  const freeze=async(c,name)=>{const cfg=await prepareCfg(c,creds,protectedSet,name,cache);delete cfg.accountSelection;delete cfg.dynamicPowerListId;cfg.strictPoolIds=true;cfg.accountOrder='forward';return cfg;};
  if(raw.symbiosis?.enabled){const pages=[];for(const p of raw.symbiosis.pages)pages.push({id:p.id,name:p.name,cfg:await freeze(p.cfg,p.name)});return {symbiosis:{enabled:true,loops:clampInt(raw.symbiosis.loops,1,999,1),pages}};}
  return freeze(raw,'');
}
async function finishRelayHold(fleet){
  const next={...fleet,state:'stopped',teardownDone:true,stoppedAt:Date.now(),relay:{...fleet.relay,held:true},message:'地区时段已收尾，账号进度已保存，等待接力调度'};
  if(await transition(fleet.id,next)){await deps.releaseOperation?.(fleetOperationOwner(next));}
  return true;
}
async function handleRelayBoundary(fleet){
  if(!fleet?.relay||TERMINAL.has(fleet.state)||fleet.phase==='refill'||fleet.phase==='teardown'||fleet.phase==='soak')return false;
  const clean=fleet.phase==='gap'||fleet.phase==='connect'&&(!fleet.batch.ids.length||fleet.batch.gapAdvanced);
  if(clean&&relayNoAdmission(fleet))return finishRelayHold(fleet);
  if(!relayClosed(fleet))return false;
  const b=fleet.batch,hasWork=b.taskIds.length||Object.keys(b.taskIntents??{}).length||b.coordDone||b.specialResearchDone?.length||b.candyDone?.length;
  const next={...fleet,relay:{...fleet.relay,draining:true,returnIds:hasWork?[]:[...b.ids]},soakClock:{remainingMs:0,updatedAt:Date.now(),paused:false},soakUntil:Date.now(),state:'running',phase:b.taskIds.length?'soak':'teardown',message:'时段已结束，正在按原保护规则收尾'};
  await transition(fleet.id,next);return true;
}

let starting = false, stopEpoch = 0;
async function startFleet(rawCfg) {
  if (starting) throw new Error('本组正在启动，请等待结果');
  starting = true;
  try { return await beginFleet(rawCfg, stopEpoch); }
  finally { starting = false; deps.endGroupAdmission?.(); }
}
async function beginFleet(rawCfg, epoch) {
  await deps.restoreToken();
  const prev = await loadFleet();
  if (prev && !TERMINAL.has(prev.state)) throw new Error('已有轮换在进行中，请先停止再启动');
  if (prev && prev.state === 'stopped' && !prev.teardownDone) throw new Error('上一次轮换仍在收尾清理，请稍候再启动');

  // 开始的一刻同时冻结全部共生任务页。之后新增账号、改标签或调整界面都不会改变本次名单。
  const creds = (await deps.api.listCredentials()) ?? [];
  await keep.refreshFromCredentials(creds);
  const protectedSet = await keep.protectedIds();

  // 全页共用一份服务端配置缓存：共生 5 页原来要打 5 次同样的请求
  const configCache = { loaded: false, value: null, rolePresets: new Map() };

  const symRaw = rawCfg?.symbiosis?.enabled ? rawCfg.symbiosis : null;
  let symbiosis = null;
  let cfg;
  if (symRaw) {
    const rawPages = Array.isArray(symRaw.pages) ? symRaw.pages : [];
    if (!rawPages.length) throw new Error('共生模式至少需要一个任务页');
    const pages = [];
    for (let i = 0; i < rawPages.length; i += 1) {
      const p = rawPages[i] ?? {};
      const name = String(p.name || `任务页 ${i + 1}`).trim() || `任务页 ${i + 1}`;
      pages.push({
        id: String(p.id || `page_${i + 1}`),
        name,
        cfg: await prepareCfg(p.cfg, creds, protectedSet, name, configCache),
      });
    }
    symbiosis = {
      enabled: true,
      pages,
      pageIndex: 0,
      outerLoop: 0,
      outerLoops: clampInt(symRaw.loops, 1, 999, 1),
    };
    cfg = pages[0].cfg;
  } else {
    cfg = await prepareCfg(rawCfg, creds, protectedSet);
  }

  if(cfg.refill.sparringWinner){
    if(cfg.refill.releasePair&&protectedSet.has(cfg.refill.sparringWinner))throw Error('大号已设为保留号，请关闭自动释放或先移出保留名单');
    cfg.sparringAlready=await prepareSparring(cfg,creds,deps.api);
  }
  const group = await deps.prepareGroup?.({ cfg, symbiosis });
  if((symbiosis?.pages??[{cfg}]).some(p=>p.cfg.refill.independent)&&!group)throw Error('独立小号轮换需要单独分组：请先在多车头分组中分配名额，再启动本组');
  if(cfg.refill.sparringWinner){
    if(group?.id!==independentGroup || symbiosis)throw Error('对战互动请从独立小号启动');
  }
  if (epoch !== stopEpoch) throw new Error('启动期间已收到停止请求，本次启动已取消');

  const scheduleName = String(rawCfg?._scheduleName ?? '') || null;
  const fleetId = `fleet_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  await deps.acquireOperation?.({
    owner: fleetOperationOwner(fleetId),
    kind: 'fleet',
    label: scheduleName ? `预约轮换「${scheduleName}」` : '编队轮换',
  });
  if (epoch !== stopEpoch) {
    await deps.releaseOperation?.(fleetOperationOwner(fleetId));
    throw new Error('启动期间已收到停止请求，本次启动已取消');
  }
  const fleet = {
    id: fleetId,
    schemeVersion:rawCfg?._schemeVersion??null,
    reservationId:String(rawCfg?._reservationId??'')||null,
    daily:rawCfg?._daily?structuredClone(rawCfg._daily):null,
    relay:rawCfg?._relay?structuredClone(rawCfg._relay):null,
    followup:rawCfg?._followup?structuredClone(rawCfg._followup):null,
    group: group ?? null,
    state: 'running',
    phase: cfg.inventoryStream ? 'inventory' : 'connect',
    cfg,
    accountRefs: buildAccountRefs(creds, rawCfg?._reservationId ? rawCfg.reservationOrdinals : null),
    symbiosis,
    message: symbiosis ? `共生模式已启动：任务页 1/${symbiosis.pages.length}「${symbiosis.pages[0].name}」` : '轮换已启动，等待第一批…',
    loop: 0,
    cursor: 0,
    batchNo: 0,
    batch: emptyBatch(),
    deferred: [], // 冷却中被顺延的号，下一批优先回收
    soakUntil: null,
    phaseStartedAt: Date.now(),
    quarantine: {},
    stats: { batches: 0, loopsDone: 0, tasksStarted: 0, accountsRun: 0, failed: 0, quarantined: 0, skippedBatches: 0 },
    forcedBatchIds: [],
    batchAttempt: 1,
    cleanupAttempt: 0,
    scheduleName,   // 预约触发时记下来源，完成通知里会带上
    startedAt: Date.now(),       // 整个轮换的起跑时刻，用于算总耗时
    pageStartedAt: Date.now(),   // 当前共生任务页的起跑时刻
    pageStatsBase: null,         // 切页时的统计基线，用来算"这一页"跑了多少
    skippedIds: [],   // 被跳过的批里的账号，轮换结束时统一汇报
    teardownDone: false,
    authHalt: false,
    stopCleanupAttempt: 0,
    stopLastError: '',
    stopRetryAt: null,
  };
  try {
    if(cfg.inventoryStream){
      const run=newInventoryRun(fleetId,cfg.poolIds,rawCfg.inventoryConcurrency??null,rawCfg.inventoryRangeCount??cfg.poolIds.length);
      await deps.inventoryStore.save(run);
      if(epoch!==stopEpoch)throw Error('采集启动已取消');
      fleet.inventoryProgress=inventoryLive=inventoryProgress(run);
      fleet.message='后台采集已启动，正在读取 LPM 可用名额';
    }
    await saveFleet(fleet);
  } catch (err) {
    await deps.releaseOperation?.(fleetOperationOwner(fleetId));
    throw err;
  }
  if (symbiosis) {
    await deps.log('info', `共生模式启动：${symbiosis.pages.length} 个任务页 × 整体 ${symbiosis.outerLoops} 轮；全部账号池已冻结`);
    for (let i = 0; i < symbiosis.pages.length; i += 1) {
      const p = symbiosis.pages[i];
      await deps.log('info', `共生页 ${i + 1}「${p.name}」：池 ${p.cfg.poolIds.length} 个号，功能 [${taskSummary(p.cfg)}]，冻结范围 ${formatAccountRange(fleet, p.cfg.poolIds)}`);
    }
  } else {
    await deps.log('info', `轮换启动：冻结 ${cfg.poolIds.length} 个号（${formatAccountRange(fleet, cfg.poolIds)}）× ${cfg.loops} 轮，功能 [${taskSummary(cfg)}]${effectiveCrewTaskTypes(cfg).length || cfg.anchorPlans.length ? `，挂机 ${formatMinutes(cfg.soakMs)} 分钟` : ''}`);
  }
  deps.resetCard?.();
  await chrome.alarms.create(FLEET_ALARM, { when: Date.now() + NEXT_PHASE_MS, persistAcrossSessions: true });
  return { fleetId: fleet.id };
}

/** Token 失效后的显式断点恢复：完全复用已冻结的账号池与共生页，不重新读取界面。 */
let stoppedResuming = null;
function resumeFleet(options = {}) {
  if (!options.mode) return resumeAuthFleet();
  if (stoppedResuming) return stoppedResuming;
  stoppedResuming = resumeStoppedFleet(options).finally(() => { stoppedResuming = null; });
  return stoppedResuming;
}

async function resumeStoppedFleet(options) {
  const epoch = stopEpoch;
  await deps.restoreToken();
  const prev = await loadFleet();
  if(prev?.cfg?.inventoryStream)throw Error('请在「仅采集仓库」点击「重试未采账号」，已保存的账号会自动跳过');
  if(prev?.relay)throw Error('请在「地区接力」中继续，避免重置地区时间与账号进度');
  if(prev?.preempted)throw Error('此任务已被预约抢断，不能恢复；请明确创建新任务');
  if (prev?.lastManualResume?.key === options.key && prev.lastManualResume.mode === options.mode) return { fleetId:prev.id, resumed:true };
  let next = resumeStoppedSnapshot(prev, options);
  const group = await deps.prepareGroup?.({cfg:prev.cfg, symbiosis:prev.symbiosis});
  if (group) next = { ...next, group };
  if (epoch !== stopEpoch) { deps.endGroupAdmission?.(); throw new Error('恢复期间已停止'); }
  let acquired = false;
  try {
    await deps.acquireOperation?.({ owner:fleetOperationOwner(prev), kind:'fleet', label:'编队轮换（停止断点恢复）' });
    acquired = true;
    await deps.checkGroupCapacity?.(next);
    const beforeCleanup = await loadFleet();
    if (beforeCleanup?.state !== 'stopped' || checkpointInfo(beforeCleanup)?.key !== options.key) throw new Error('断点已变化');
    const cleanup = await runTeardown(prev);
    if (!cleanup.verified || cleanup.leaked) throw new Error('无法确认本批清场，保留断点；请完成收队后重试');
    const current = await loadFleet();
    if (epoch !== stopEpoch || current?.state !== 'stopped' || checkpointInfo(current)?.key !== options.key) throw new Error('恢复期间已停止或断点改变');
    admissionControl = {id:next.id,paused:false};
    await chrome.storage.local.set({[FLEET_KEY+'_admissions']:admissionControl});
    await saveFleet(next);
    deps.endGroupAdmission?.();
    await chrome.alarms.create(FLEET_ALARM, { when:Date.now() + NEXT_PHASE_MS, persistAcrossSessions:true });
    await deps.log(options.allowSkip ? 'warn' : 'info', next.message + '；使用冻结账号、任务页和预设');
    return { fleetId:next.id, resumed:true };
  } catch (error) {
    deps.endGroupAdmission?.();
    const current = await loadFleet();
    if (acquired && current?.state === 'stopped' && current.teardownDone) await deps.releaseOperation?.(fleetOperationOwner(prev));
    throw error;
  }
}

async function resumeAuthFleet() {
  const epoch = stopEpoch;
  await deps.restoreToken();
  const prev = await loadFleet();
  if(prev?.relay)throw Error('请在「地区接力」中继续，避免重置地区时间与账号进度');
  if(prev?.preempted)throw Error('被预约抢断的任务不自动恢复');
  if (!prev || prev.state !== 'error' || !prev.authHalt) throw new Error('没有可恢复的登录失效断点');
  await deps.acquireOperation?.({ owner: fleetOperationOwner(prev), kind: 'fleet', label: '编队轮换（断点恢复）' });
  if (epoch !== stopEpoch) throw new Error('恢复期间已收到停止请求');
  const next = {
    ...prev,
    state: 'running',
    authHalt: false,
    sessionCheckedAt: 0,
    sessionRecovery: prev.sessionRecovery??{startedAt:Date.now(),lastProgressAt:Date.now(),seen:[],attempts:{}},
    // 每个 phase 都按已落盘的 checkpoint 幂等续跑：dispatch 会跳过已确认任务，
    // connect 会先清场再按冻结候选重建。这里不能一律改成 teardown，否则只派了一半
    // 的批次会被收掉并错误计为完成。
    phase: prev.phase || 'connect',
    message: '登录已恢复，从冻结断点继续…',
    teardownDone: false,
  };
  await saveFleet(next);
  await deps.log('info', `登录恢复：从 phase=${next.phase}、cursor=${next.cursor}/${next.cfg.poolIds.length} 继续`);
  await chrome.alarms.create(FLEET_ALARM, { when: Date.now() + NEXT_PHASE_MS, persistAcrossSessions: true });
  return { fleetId: next.id, resumed: true };
}

/** 预约调度要判断当前忙不忙，需要读原始状态（publicFleet 的投影没有 state 以外的东西够用，但保持一致）。 */
async function getRawFleet() {
  return loadFleet();
}

// Stop intent is persisted before waiting for any remote operation. Cleanup waits
// for the original chain; never drop the stop flag after an arbitrary timeout.
let stopIntake = null;
async function stopFleet({ waitForCleanup = true, preemptName=null } = {}) {
  stopEpoch++;
  stopRequested = true;
  inventoryAbort?.abort();
  deps.interruptInventoryCapture?.();
  if (!stopIntake) {
    stopIntake = acceptStop(preemptName).finally(() => { stopIntake = null; });
  }
  await stopIntake;
  const cur = await loadFleet();
  if (!cur || cur.state !== 'stopped' || cur.teardownDone) {
    stopRequested = false;
    return { ok: true, accepted: true, pending: false };
  }
  const pending = finalizeStop(cur, { waitForAdvance: advancing });
  if (waitForCleanup) return pending;
  void pending.catch(error => deps.log('error', '停止收队异常：'+String(error.message??error)));
  return { ok: true, accepted: true, pending: true };
}

async function acceptStop(preemptName) {
  const fleet = await loadFleet();
  if (!fleet || fleet.state === 'done' || fleet.state === 'stopped' && fleet.teardownDone) return;
  if (fleet.state === 'stopped' && !preemptName) return;
  const cur = {
    ...fleet, state: 'stopped', teardownDone: false,
    stoppedAt: fleet.stoppedAt ?? Date.now(),
    maintenanceHalt: false, serviceRetryAt: null, authHalt: false,
    message: '停止请求已接收：不再上新号，等待当前请求返回后收队…',
    stopCleanupAttempt: fleet.stopCleanupAttempt ?? 0,
    stopLastError: '', stopRetryAt: Date.now() + 1000,
    ...(preemptName ? {preempted:{by:preemptName,at:Date.now()}} : {}),
  };
  await saveFleet(cur);
  await chrome.alarms.create(FLEET_ALARM, { when: Date.now()+1000, persistAcrossSessions:true });
  await deps.log('warn', preemptName ? `被预约「${preemptName}」抢断：未完成部分保留记录，不自动补跑` : '轮换停止请求已保存，后台收队中');
}

/** Only for an operator who has already disconnected the accounts in LPM.
 * No remote calls; refuse while the old chain can still mutate remote state. */
async function confirmOfflineStop({id,confirmed=false}={}) {
  if (confirmed !== true) throw Error('请先在 LPM 确认本组相关账号和任务均已停止');
  if (advancing || finalizingStop || stopIntake) throw Error('当前请求尚未返回，请先停止并等待收队请求结束后再解除；未清除运行状态');
  const fleet = await loadFleet();
  if (advancing || finalizingStop || stopIntake) throw Error('当前请求尚未返回，请稍后重试');
  if (!fleet || fleet.id !== id) throw Error('运行已变化，请刷新后重新确认');
  if (!['error','stopped'].includes(fleet.state)) throw Error('请先点击停止并收队');
  if (fleet.state === 'stopped' && fleet.teardownDone) return {ok:true,pending:false};
  stopEpoch++;
  stopRequested = true;
  try {
    const next = structuredClone(fleet);
    if(next.cfg.inventoryStream){
      const run=await deps.inventoryStore.read();
      if(run?.id===id){
        await restoreCommittedReads(run,deps.inventoryStore.wasSaved);
        run.active={};run.state='stopped';run.reason='用户已确认收队';run.updatedAt=Date.now();
        try{await deps.inventoryStore.publish(id);run.rankReady=true;}catch{}
        await deps.inventoryStore.save(run);
        next.inventoryProgress=inventoryLive=inventoryProgress(run);
        deps.emit({evt:'inventoryOnlyProgress',progress:inventoryLive});
      }
    }
    next.batch = {...next.batch,cleanupSnapshot:{at:Date.now(),ids:[],source:'user-confirmed'}};
    Object.assign(next,{state:'stopped',teardownDone:true,stoppedAt:next.stoppedAt??Date.now(),
      manualOfflineConfirmedAt:Date.now(),maintenanceHalt:false,authHalt:false,serviceRetryAt:null,
      stopRetryAt:null,nextWakeAt:null,stopLastError:'',
      message:'已结束本次轮换：用户已在 LPM 确认相关账号和任务全部停止；未作接口离线复核，已保留运行结果'});
    await saveFleet(settleRefillAfterStop(next));
    await chrome.alarms.clear(FLEET_ALARM);
    await chrome.alarms.clear(FLEET_WATCHDOG_ALARM);
    await deps.releaseOperation?.(fleetOperationOwner(next));
    await deps.log('warn',next.message);
    try { deps.onSettled?.('stopped'); } catch {}
    return {ok:true,pending:false,manualConfirmation:true};
  } finally { stopRequested = false; }
}

/** 停止收尾：跑一次 teardown 后定格 stopped。stopFleet 与 SW 重启后的 advanceFleet 共用。 */
let finalizingStop = null;

async function finalizeStop(fleet, {waitForAdvance=null} = {}) {
  if (finalizingStop) return finalizingStop;
  finalizingStop = (async () => {
    if (waitForAdvance) await waitForAdvance.catch(() => {});
    stopRequested = false;
    const current = await loadFleet();
    if (!current || current.id !== fleet.id || current.state !== 'stopped' || current.teardownDone) return {ok:true,pending:false};
    return runFinalizeStop(current);
  })().finally(() => { finalizingStop = null; stopRequested = false; });
  return finalizingStop;
}

async function runFinalizeStop(fleet) {
  try {
    await deps.restoreToken();
    await deps.renewOperation?.(fleetOperationOwner(fleet));
    const run=fleet.cfg.inventoryStream ? await deps.inventoryStore.read() : null;
    if(fleet.cfg.inventoryStream){
      if(run?.id!==fleet.id)throw Error('采集记录与本批不一致，无法确认本批上号名单');
      await restoreCommittedReads(run,deps.inventoryStore.wasSaved);
    }
    const result = fleet.cfg.inventoryStream
      ? await releaseInventorySessions(fleet,run,Object.keys(run.active).map(Number),true)
      : await runTeardown(fleet, { dedicatedStop: true });
    if (!result.verified) throw new Error('无法复核本批账号是否已全部下线');
    if (result.leaked > 0) {
      throw new Error(`仍有 ${result.leaked} 个账号未能下线：${formatAccounts(fleet, result.leakedIds)}`);
    }
    if(run?.id===fleet.id){
      run.state='stopped';run.active={};run.reason='采集已停止，已确认归属的会话已收队';run.updatedAt=Date.now();
      try{await deps.inventoryStore.publish(run.id);run.rankReady=true;}catch{run.reason+='，可在排名页更新结果';}
      await deps.inventoryStore.save(run);
      fleet.inventoryProgress=inventoryLive=inventoryProgress(run);
      deps.emit({evt:'inventoryOnlyProgress',progress:inventoryLive});
    }
    const message = run ? run.reason : '已停止：本批账号已全部下线（保留账号与互动大号除外）';
    fleet = {...fleet,batch:{...fleet.batch,cleanupSnapshot:{at:Date.now(),ids:[],source:'api-verified'}}};
    await chrome.alarms.clear(FLEET_ALARM);
    await chrome.alarms.clear(FLEET_WATCHDOG_ALARM);
    await saveFleet({
      ...settleRefillAfterStop(fleet),
      state: 'stopped',
      teardownDone: true,
      message,
      stopCleanupAttempt: fleet.stopCleanupAttempt ?? 0,
      stopLastError: '',
      stopRetryAt: null,
    });
    await deps.releaseOperation?.(fleetOperationOwner(fleet));
    // 手动停止且收队成功 = 真正到了终态。
    // 这条路走的是 saveFleet 不是 transition，所以 onSettled 要单独补 ——
    // 否则你手动停掉轮换后，排队的预约要干等到兜底 alarm 才接上。
    //
    // 收队**没**成功的那条分支（下面 catch 里）绝不能发：号还挂在线上，
    // 排队的预约一启动就会撞上严格清场卡死。
    try { deps.onSettled?.('stopped'); } catch { /* 不许连累业务 */ }
    return { ok: true, accepted: true, pending: false };
  } catch (err) {
    const detail = err?.message ?? err;
    const attempt = (fleet.stopCleanupAttempt ?? 0) + 1;
    const retryMs = STOP_RETRY_MS[Math.min(attempt - 1, STOP_RETRY_MS.length - 1)];
    const retryAt = Date.now() + retryMs;
    const message = `停止请求已接收；第 ${attempt} 次收队尚未完成，${Math.round(retryMs / 1000)}s 后后台复核：${detail}`;
    await saveFleet({
      ...fleet,
      state: 'stopped',
      teardownDone: false,
      message,
      stopCleanupAttempt: attempt,
      stopLastError: String(detail),
      stopRetryAt: retryAt,
    });
    // “请求已接受”和“清理已完成”分开表达。这里不再向 popup 抛失败；锁也不释放，
    // 直到后台两次稳定复核确认干净，防止新操作叠在残留任务/会话上。
    await chrome.alarms.create(FLEET_ALARM, { when: retryAt, persistAcrossSessions: true });
    await deps.log(attempt >= STOP_RETRY_MS.length ? 'error' : 'warn', `轮换停止后台复核 ${attempt} 未完成：${detail}`);
    return { ok: true, accepted: true, pending: true, retryAt };
  }
}

// ——— alarm 驱动主循环 ———

/**
 * 同一 SW 实例内的重入闸。存在飞的 promise 而非布尔：stopFleet 必须能 await 它，
 * 否则收队会和正在跑的 activate 抢同一批号——刚上线的号赶在复查之后才到位，就被漏在线上了。
 */
let advancing = null;
let advanceProgressAt = 0;
let lastBusyWarningAt = 0;
let rehydrating = null;

/**
 * 停止请求闸。
 *
 * 原来 stopFleet 第一件事就是 `await advancing`，等在飞的整条 phase 链跑完。
 * 问题：一条链最长 4 分钟，而链里单个 phase 可以更久 —— teardown 六轮退避
 * 加起来 206 秒、坐标巡游 18 号 × 3 点 × 10 秒 = 9 分钟、严格批次还会整批重做 3 次。
 * 期间点「停止轮换」完全没反应，只能干等（用户实测：点了全部下线再点停止就锁死）。
 *
 * 现在改成：stopFleet **第一时间**举起这面旗，所有长循环在每个 await 边界检查它并
 * 立刻退出，然后 stopFleet 再 await advancing（此时它会很快结束），最后才收队。
 * 既保住了"收队不与 activate 抢号"的原意，又不让用户干等。
 */
let stopRequested = false;

/** 长循环里调用：被要求停止就抛出，由 runAdvance 捕获后安静退出。 */
function abortIfStopping() {
  if (stopRequested) throw new StopRequested();
  if(relayClosed(cache)&&['onboard','candy','tether','dispatch'].includes(cache.phase))throw new RelayBoundary();
}

class RelayBoundary extends Error {constructor(){super('地区时段已结束');this.relayBoundary=true;this.recoveryTemporary=true;}}
class StopRequested extends Error {
  constructor() { super('已请求停止轮换'); this.name = 'StopRequested'; }
}

function anchorRoleLabel(fleet, credentialId) {
  const plan = (fleet.cfg?.anchorPlans ?? []).find((p) => Number(p.credentialId) === Number(credentialId));
  if (plan?.slot === 'secondary') return '副大号';
  if (plan?.slot === 'main') return '主大号';
  const index = (fleet.cfg?.anchorIds ?? []).findIndex((id) => Number(id) === Number(credentialId));
  return index === 1 ? '副大号' : '主大号';
}

/**
 * 对一个常驻互动大号发 Stop，并轮询到它身上所有任务真正进入终态。
 * stopTask 返回 200 只代表接收请求，不能据此马上启动下一批任务。
 */
async function stopAnchorUntilSettled(
  fleet,
  credentialId,
  { context, timeoutMs = 90_000, dedicatedStop = false } = {},
) {
  const role = anchorRoleLabel(fleet, credentialId);
  const deadline = Date.now() + timeoutMs;
  const lastIssued = new Map();
  let seen = 0;

  for (;;) {
    if (stopRequested && !dedicatedStop) abortIfStopping();
    let tasks;
    try {
      tasks = await readCleanupTasks();
    } catch (err) {
      const info = deps.classifyFailure(err);
      if (info.kind === 'auth') throw new AuthHalt(info.message);
      const wrapped = new Error(`${context}无法读取${role}任务列表：${info.message}`, {cause:err});
      Object.assign(wrapped, {status:err?.status,code:err?.code,transport:err?.transport,
        recoveryTemporary:info.temporary === true || err?.recoveryTemporary === true});
      throw wrapped;
    }
    if (stopRequested && !dedicatedStop) abortIfStopping();
    const active = tasks.filter(
      (t) => Number(t.credential_id) === Number(credentialId)
        && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()),
    );
    if (!active.length) {
      if (seen) {
        await deps.log('info', `✓ ${context}：${role} ${formatAccount(fleet, credentialId)} 的 ${seen} 个任务已确认停稳（账号保持在线）`);
      }
      return 0;
    }
    seen = Math.max(seen, active.length);

    const now = Date.now();
    for (const task of active) {
      const key = String(task.id);
      // 中间态若长时间不动，每 10 秒允许再发一次幂等 Stop；避免只发一次后请求丢失。
      if (now - (lastIssued.get(key) ?? 0) < 10_000) continue;
      try {
        await deps.api.stopTask(task.id);
        lastIssued.set(key, now);
      } catch (err) {
        const info = deps.classifyFailure(err);
        if (info.kind === 'auth') throw new AuthHalt(info.message);
        await deps.log('warn', `✗ ${context}停止${role}任务失败 [${credentialId}/${task.id}]：${info.message}`);
      }
    }

    if (Date.now() >= deadline) {
      // 原来这里直接 throw → 批次失败 → 严格重试 3 次 → 整个轮换停摆。
      // 但团战结算本来就可能超过 90 秒，那会变成必现故障。
      // 改成降级：如实报告还剩几个没停稳，由调用方决定怎么办。
      // dispatch 会据此跳过同类型任务，既不叠加也不打死轮换。
      await deps.log('warn',
        `⚠ ${context}：${role} ${formatAccount(fleet, credentialId)} 仍有 ${active.length} 个任务未停稳`
        + `（已等 ${Math.round(timeoutMs / 1000)}s）。本批不会给它叠加同类型任务。`);
      return active.length;
    }
    await delay(SETTLE_POLL_MS);
  }
}

/** 主大号 → 副大号严格串行停止；前一个确认终态后才处理下一个。 */
async function stopAnchorsSerial(fleet, options = {}) {
  const ids = fleet.cfg?.anchorIds ?? [];
  if (!ids.length) return { unsettled: [] };
  const unsettled = [];
  for (const id of ids) {
    const left = await stopAnchorUntilSettled(fleet, id, options);
    if (left > 0) unsettled.push(id);
  }
  if (!unsettled.length) {
    await deps.log('info', `✓ ${options.context ?? '互动模式'}：主/副大号均无运行任务，保持在线`);
  }
  return { unsettled };
}

function advanceFleet() {
  if (advancing) {
    void rehydrateFleet().catch(e => console.error('Fleet watchdog:', e));
    return advancing;
  }
  advanceProgressAt = Date.now();
  advancing = runAdvance().finally(() => { advancing = null; });
  return advancing;
}

/** 一次 SW 活动内最多连推几个 phase / 跑多久，超了就交回给已排好的安全 alarm。 */
const MAX_CHAINED_PHASES = 12;
const MAX_CHAIN_MS = 240_000;

/**
 * 连续推进：快 phase（connect/tether/dispatch/teardown/gap）在同一次 SW 活动内一口气跑完，
 * 只有真要长等待的（soak、带批间隔的 gap —— 它们把 state 置为 waiting）才交给 alarm。
 *
 * 为什么不是"一个 alarm 一个 phase"：Chrome 会把 alarm 钳到最小 30s，每批 5 个快 phase
 * 就是 2.5 分钟纯空转，66 批下来白扔近 3 小时。这与 background.js 里 runJob 对非 gated
 * 作业的处理同构（本次活动内推进，靠安全 alarm 覆盖 SW 猝死）。
 * 单次活动 >5min 会被回收，故设步数与时长双上限。
 */
function engineProgress(busy) {
  globalThis.pfDesktop?.call('engine.progress', {key:FLEET_KEY,busy}).catch(()=>{});
}
async function runAdvance() {
  engineProgress(true);
  const hb = deps.startHeartbeat();
  const chainUntil = Date.now() + MAX_CHAIN_MS;
  try {
    // A separate repeating alarm survives consumption of the one-shot phase alarm.
    await ensureFleetWatchdog();
    await deps.restoreToken();
    for (let step = 0; step < MAX_CHAINED_PHASES; step++) {
      const fleet = await loadFleet();
      if (!fleet) {
        await chrome.alarms.clear(FLEET_ALARM);
        await chrome.alarms.clear(FLEET_WATCHDOG_ALARM);
        return;
      }
      if (stopRequested) return;
      if (fleet.state === 'stopped' && !fleet.teardownDone) {
        // stopFleet 进行到一半 SW 被杀，安全 alarm 把收尾补完
        await finalizeStop(fleet);
        return;
      }
      if (TERMINAL.has(fleet.state)) {
        await chrome.alarms.clear(FLEET_ALARM);
        await chrome.alarms.clear(FLEET_WATCHDOG_ALARM);
        return;
      }
      if (fleet.maintenanceHalt && fleet.serviceRetryAt > Date.now()) {
        await chrome.alarms.create(FLEET_ALARM, { when: fleet.serviceRetryAt, persistAcrossSessions: true });
        return;
      }
      if(await handleRelayBoundary(fleet))return;
      await deps.renewOperation?.(fleetOperationOwner(fleet));
      // 安全 alarm 先行：本 phase 内 SW 被杀，靠它从当前 phase 续跑（各 phase 均可安全重入）
      await chrome.alarms.create(FLEET_ALARM, { when: Date.now() + SAFETY_MS, persistAcrossSessions: true });
      // Login/initialization may finish after a window closes. Hold before the
      // next initialization/dispatch phase, but never interrupt partial dispatch.
      if (['onboard', 'candy', 'tether', 'dispatch'].includes(fleet.phase)
        && !fleet.batch.taskIds.length && !timewin.checkWindow(fleet.cfg).allowed) {
        await holdForWindow(fleet, fleet.phase);
        return;
      }
      if (['onboard','candy','tether','dispatch','soak'].includes(fleet.phase) && fleet.batch.activated?.length
        && !(fleet.phase === 'soak' && fleet.cfg.battleFinish?.mode === 'status' && fleet.cfg.battleFinish?.tailEnabled && !fleet.cfg.battleFinish?.observeOnly
          && (fleet.batch.battleMonitor?.tail || soakRemaining(fleet) <= 0))) {
        const verified = await (deps.withSession ? deps.withSession(()=>recoverBatchSessions(fleet)) : recoverBatchSessions(fleet));
        if (!verified) return;
      }
      switch (fleet.phase) {
        case 'connect': {
          const epoch = stopEpoch;
          const connect = async () => {
            const current = await loadFleet();
            if (epoch !== stopEpoch || current?.id !== fleet.id || TERMINAL.has(current.state)) return;
            await phaseConnect(current);
          };
          await (deps.withSession ? deps.withSession(connect) : connect());
          break;
        }
        case 'inventory': await phaseInventory(fleet); break;
        case 'await_window': await phaseAwaitWindow(fleet); break;
        case 'onboard': await phaseOnboard(fleet); break;
        case 'candy': await phaseCandy(fleet); break;
        case 'tether': await phaseTether(fleet); break;
        case 'dispatch': await phaseDispatch(fleet); break;
        case 'soak': await phaseSoak(fleet); break;
        case 'refill': await phaseRefill(fleet); break;
        case 'teardown': await phaseTeardown(fleet); break;
        case 'gap': await phaseGap(fleet); break;
        default: throw new Error(`未知 phase：${fleet.phase}`);
      }

      if (stopRequested) return; // 停止已发起，把控制权交给 stopFleet
      let after = await loadFleet();
      if (fleet.maintenanceHalt && after && after.id === fleet.id && !TERMINAL.has(after.state)) {
        after = {
          ...after,
          maintenanceHalt: false,
          serviceRetryAttempt: 0,
          serviceRetryAt: null,
        };
        await saveFleet(after);
        await deps.log('info', `✓ 站点服务已恢复，从 phase=${fleet.phase}、cursor=${fleet.cursor} 继续`);
        deps.pushSummary?.('ok', '站点服务已恢复', '轮换已从保存的断点自动继续。');
      }
      // 被 stopFleet / handleFleetError 接管，或换了一轮轮换 → 交出控制权
      if (!after || after.id !== fleet.id || TERMINAL.has(after.state)) return;
      // waiting = 要等挂机 / 批间隔，alarm 已排好，别占着 SW 空转
      if (after.state !== 'running') return;
      // Candy checkpoints each account, not each logical phase. Do not spend the
      // 12-phase chain budget on a 20-account batch; keep the existing time cap.
      if (fleet.phase === 'candy' && after.phase === 'candy') step -= 1;
      if (Date.now() >= chainUntil || step + 1 >= MAX_CHAINED_PHASES) {
        // Normal yielding must not wait for the crash-recovery safety alarm.
        await transition(after.id,{...after,state:'running'},Date.now()+NEXT_PHASE_MS);
        return;
      }
    }
  } catch (err) {
    // 停止请求不是错误：安静退出，别把轮换标成 error（那样收队会走错分支）
    if (err instanceof StopRequested) return;
    if(err.relayBoundary){await handleRelayBoundary(await loadFleet());return;}
    await handleFleetError(err);
  } finally {
    engineProgress(false);
    deps.stopHeartbeat(hb);
  }
}

// Verify the frozen batch before resuming mutations. Never rebuild the pool or reset Timer.
async function recoverBatchSessions(fleet) {
  const now=Date.now();
  if (!fleet.sessionRecovery && !fleet.maintenanceHalt && now-(fleet.sessionCheckedAt??0)<15000) return true;
  const status=await deps.api.sessionStatus();
  if (!Array.isArray(status?.sessions)) {const error=Error('恢复检查：会话列表缺失');error.recoveryTemporary=true;throw error;}
  const protectedIds=await keep.protectedIds();
  const ids=fleet.batch.activated.map(Number).filter(id=>!protectedIds.has(id)&&!(fleet.cfg.anchorIds??[]).includes(id));
  const followers=(fleet.batch.tethered??[]).map(Number).filter(id=>ids.includes(id));
  let checked;
  try {checked=inspectRecovery(fleet.sessionRecovery,{ids,followers,leaderId:fleet.batch.leaderId,sessions:status.sessions,now,cfg:fleet.cfg});}
  catch(error){error.recoveryTemporary=true;throw error;}
  // Members we explicitly reactivated still need the original tether established.
  if(fleet.sessionRecovery){const restored=(checked.unknown??[]).filter(id=>(checked.state.attempts['online:'+id]??0)>0);checked.untethered.push(...restored);checked.unknown=checked.unknown.filter(id=>!restored.includes(id));}
  fleet.sessionCheckedAt=now;
  fleet.batch.sessionSnapshot={at:now,ids:checked.online.map(Number)};
  fleet.batch.relationshipCheck={at:now,unknown:checked.unknown??[],mismatch:checked.untethered};
  if(!fleet.sessionRecovery&&!checked.missing.length&&!checked.untethered.length&&checked.unknown?.length){fleet.batch.relationshipFailures={};return await commitIfActive(fleet.id,fleet);}
  // Explicit repeated mismatch repairs only the affected follower; no leader stop.
  if(!fleet.sessionRecovery&&!checked.missing.length&&checked.untethered.length&&checked.online.includes(Number(fleet.batch.leaderId))){
    const checks=fleet.batch.relationshipFailures??={};
    for(const cid of checked.untethered){const row=checks[cid]??={firstAt:now,count:0,attempts:0};row.count++;
      if(row.count>=2&&row.attempts<3&&now-(row.lastAttempt??0)>=15000){
        row.attempts++;row.lastAttempt=now;
        if(!(await commitIfActive(fleet.id,fleet)))return false;abortIfStopping();
        try{await deps.api.tether(fleet.batch.leaderId,cid);await deps.log('warn',`仅修复跟随 ${formatAccount(fleet,cid)}；保留车头任务和原时间上限`);}catch(error){if(deps.classifyFailure(error).kind==='auth')throw error;row.error=error.message;}
      }
    }
    return await commitIfActive(fleet.id,fleet);
  }
  if(!checked.untethered.length)fleet.batch.relationshipFailures={};
  if (checked.complete) {
    if (fleet.sessionRecovery) {
      // Re-read the task ledger. Missing IDs are unknown, never an invitation to duplicate a write.
      const tasks=await deps.api.listTasks();
      if(!Array.isArray(tasks)){const error=Error('恢复检查：任务列表无效');error.recoveryTemporary=true;throw error;}
      const known=new Set(tasks.map(t=>String(t.id)));
      const missing=(fleet.batch.taskIds??[]).filter(id=>!known.has(String(id)));
      if(missing.length){
        checked.complete=false;
        checked.state.taskMessage=`仍缺任务记录 ${missing.join(', ')}，不重复派发`;
      }else{
        await deps.log('info',`✓ 第 ${fleet.batchNo} 批恢复复核完成：${ids.length} 个账号在线，原车头与编队及任务记录已确认；沿用原 Timer`);
        deps.pushSummary?.('ok',`第 ${fleet.batchNo} 批已恢复`,'已复核原批账号、编队和任务记录。');
        fleet.sessionRecovery=null;
      }
    }
    if(checked.complete)return await commitIfActive(fleet.id,fleet);
  }
  if(fleet.phase==='soak'&&fleet.soakClock){fleet=await refreshSoakClock(fleet);if(soakRemaining(fleet)<=0){if(fleet.cfg.battleFinish?.mode==='status'&&fleet.cfg.battleFinish.tailEnabled&&!fleet.cfg.battleFinish.observeOnly)return await commitIfActive(fleet.id,fleet);await failCurrentBatch(fleet,'恢复期间已达到本批 Timer 上限，严格收队后按异常策略处理',{retry:false});return false;}}
  const first=!fleet.sessionRecovery;
  fleet.sessionRecovery=checked.state;
  if(first){await deps.log('warn',`第 ${fleet.batchNo} 批连接或编队中断，冻结原名单等待 LPM 恢复；缺失：${formatAccounts(fleet,checked.missing)}`);deps.pushSummary?.('warn','正在恢复当前批次','保留原车头、任务记录及 Timer，等待 LPM 自动恢复。');}
  if(!(await commitIfActive(fleet.id,fleet)))return false;
  if(checked.expired){
    await failCurrentBatch(fleet,`恢复超过 ${recoveryLimits(fleet.cfg).totalMs/60000} 分钟；缺少账号：${formatAccounts(fleet,checked.missing)}；未编队：${formatAccounts(fleet,checked.untethered)}；${checked.state.taskMessage??''}`,{retry:false});
    return false;
  }
  if(checked.supplement){
    // Account for all sessions, including other groups, keep accounts and anchors.
    let slots=Math.max(0,Number(status.max_sessions??0)-status.sessions.length);
    for(const id of checked.missing){
      if(slots<=0)break;
      if((checked.state.attempts['online:'+id]??0)>=3)continue;
      checked.state.attempts['online:'+id]=(checked.state.attempts['online:'+id]??0)+1;
      if(!(await commitIfActive(fleet.id,fleet)))return false;
      abortIfStopping();
      try{await deps.api.activate(id);slots--;}
      catch(error){const info=deps.classifyFailure(error);if(info.temporary||info.kind==='auth')throw error;await deps.log('warn',`恢复补上线失败：${formatAccount(fleet,id)}：${error.message}`);continue;}
      // server readback on next tick
      await deps.log('info',`恢复补上线：${formatAccount(fleet,id)}（${checked.state.attempts['online:'+id]}/3），等待服务端复核`);
    }
    if(checked.online.includes(Number(fleet.batch.leaderId))){
      for(const id of checked.untethered.filter(id=>checked.online.includes(id))){
        if((checked.state.attempts['tether:'+id]??0)>=3)continue;
        checked.state.attempts['tether:'+id]=(checked.state.attempts['tether:'+id]??0)+1;
        if(!(await commitIfActive(fleet.id,fleet)))return false;
        abortIfStopping();
        try{await deps.api.tether(fleet.batch.leaderId,id);}
        catch(error){const info=deps.classifyFailure(error);if(info.temporary||info.kind==='auth')throw error;await deps.log('warn',`恢复编队失败：${formatAccount(fleet,id)}：${error.message}`);}
      }
    }
  }
  await transition(fleet.id,{...fleet,state:'waiting',message:`恢复中：在线 ${checked.online.length}/${ids.length}；${checked.state.taskMessage??'等待原车头编队复核'}`},Date.now()+15000);
  return false;
}

/** 任何 phase 抛异常都收敛到这里；auth 类走"暂停可续跑"（§3.3）。 */
async function handleFleetError(err) {
  try {
    await chrome.alarms.clear(FLEET_ALARM);
    const fleet = await loadFleet();
    if (!fleet || TERMINAL.has(fleet.state)) return;
    const info = deps.classifyFailure(err);
    const auth = err?.auth === true || info.kind === 'auth';
    const msg = info.message || String(err?.message ?? err);

    if(err.unknownSince && Date.now()-err.unknownSince>=recoveryLimits(fleet.cfg).totalMs){await failCurrentBatch(fleet,msg,{retry:false});return;}

    // 站点部署、维护、Cloudflare 52x、限速和网络中断都保留当前 phase/cursor/batch。
    // 不释放锁、不清批次，也不要求用户重新点；恢复后同一 phase 幂等重入。
    if (!auth && (info.temporary === true || err?.recoveryTemporary)) {
      const attempt = (fleet.serviceRetryAttempt ?? 0) + 1;
      const retryMs = fleet.sessionRecovery && Date.now()-fleet.sessionRecovery.startedAt >= recoveryLimits(fleet.cfg).totalMs ? 300000 : NET_BACKOFF_MS[Math.min(attempt - 1, NET_BACKOFF_MS.length - 1)];
      const retryAt = Date.now() + retryMs;
      await saveFleet({
        ...fleet,
        state: 'waiting',
        maintenanceHalt: true,
        serviceRetryAttempt: attempt,
        serviceRetryAt: retryAt,
        message: `${err?.status===503||/maintenance|维护|更新中/i.test(msg)?'站点维护或服务不可用':'网络或状态读取异常'}，${Math.round(retryMs / 1000)}s 后自动恢复（第 ${attempt} 次）：${msg}`,
      });
      await chrome.alarms.create(FLEET_ALARM, { when: retryAt, persistAcrossSessions: true });
      if(attempt===1||attempt%5===0)await deps.log('warn',
        `⏸ 网络/服务读取异常，已冻结 phase=${fleet.phase}、cursor=${fleet.cursor}；`
        + `${Math.round(retryMs / 1000)}s 后自动重试（第 ${attempt} 次）：${msg}`);
      if (attempt === 1) {
        deps.pushSummary?.('warn', '连接异常：轮换等待恢复',
          '当前断点和账号批次已保留；接口恢复后会自动从原阶段继续，无需手动重新开始。');
      }
      return;
    }
    await saveFleet({
      ...fleet,
      state: 'error',
      authHalt: auth,
      message: auth
        ? `LPM 登录失效，轮换等待重新登录：${msg}`
        : `轮换异常：${msg}`,
    });
    await deps.log(auth ? 'warn' : 'error', auth
      ? `轮换因 LPM 登录失效暂停，phase=${fleet.phase}、cursor=${fleet.cursor}：${msg}；登录恢复后续跑，手动停止后不自动恢复`
      : `轮换异常（phase=${fleet.phase}）：${msg}`);

    // 非认证类的停摆是真的到头了：锁必须放掉。
    //
    // 这是个一直存在的老问题，只是以前没人依赖它：轮换 error 之后
    // session 锁一直被持有，你就再也起不了新轮换、也起不了批量上下号，
    // 只能重装扩展。排队预约上线后它才暴露出来（排队的永远接不上）。
    //
    // 认证类（authHalt）不放：自动登录恢复后要从断点续跑同一个轮换，
    // 锁放了会被别的操作抢走。
    if (!auth) {
      await deps.releaseOperation?.(fleetOperationOwner(fleet));
    }
    // 终态通知：handleFleetError 不走 transition，得单独补一次，
    // 否则排队的预约在轮换出错停摆后永远等不到信号。
    try { deps.onSettled?.('error'); } catch { /* 不许连累业务 */ }
  } catch {
    /* storage 也挂了：至少别让 SW 崩，等 rehydrate */
  }
}

async function ensureFleetWatchdog() {
  if (!(await chrome.alarms.get(FLEET_WATCHDOG_ALARM))) {
    await chrome.alarms.create(FLEET_WATCHDOG_ALARM, {
      periodInMinutes: WATCHDOG_PERIOD_MINUTES, persistAcrossSessions: true,
    });
  }
}

function expectedFleetWake(fleet, now) {
  if (fleet.maintenanceHalt && fleet.serviceRetryAt) return fleet.serviceRetryAt;
  if (fleet.state === 'stopped' && fleet.stopRetryAt) return fleet.stopRetryAt;
  if (Number.isFinite(fleet.nextWakeAt)) return fleet.nextWakeAt;
  if (fleet.phase === 'await_window' && fleet.preloginUntil) return fleet.preloginUntil;
  if (fleet.phase === 'soak') {
    if (fleet.batch.battleMonitor?.nextCheckAt) return fleet.batch.battleMonitor.nextCheckAt;
    if (fleet.soakClock) return timewin.timerWake(fleet.cfg, fleet.soakClock);
    if (fleet.soakUntil) return fleet.soakUntil;
  }
  return now + NEXT_PHASE_MS;
}

/** Local-only liveness check: never logs in, dispatches, disconnects or retries Candy. */
function rehydrateFleet() {
  if (rehydrating) return rehydrating;
  rehydrating = repairFleetWake().finally(() => { rehydrating = null; });
  return rehydrating;
}

async function repairFleetWake() {
  const fleet = await loadFleet();
  const active = fleet && (!TERMINAL.has(fleet.state) || (fleet.state === 'stopped' && !fleet.teardownDone));
  if (!active) { await chrome.alarms.clear(FLEET_WATCHDOG_ALARM); return; }
  await ensureFleetWatchdog();
  const existing = await chrome.alarms.get(FLEET_ALARM);
  const now = Date.now();
  // Never clear the single-flight promise or launch a second mutation chain.
  if (advancing || finalizingStop) {
    if (advancing && now - advanceProgressAt > MAX_CHAIN_MS && now - lastBusyWarningAt > 300_000) {
      lastBusyWarningAt = now;
      const message = `轮换阶段长时间未返回：第 ${fleet.batchNo} 批，phase=${fleet.phase}；仍在等待原操作结束，未并发重启任务`;
      await deps.log('warn', message);
      deps.pushSummary?.('warn', '轮换操作等待超时', message);
    }
    // Consuming the one-shot alarm must not remove that layer of protection.
    // Keep the same pending phase; only re-arm a future wake, never run it here.
    const alarmAt = Number(existing?.scheduledTime ?? existing?.when);
    if ((!existing || (Number.isFinite(alarmAt) && alarmAt < now - MISSED_WAKE_GRACE_MS))
      && await loadFleet() === fleet) {
      await chrome.alarms.create(FLEET_ALARM, { when: now + SAFETY_MS, persistAcrossSessions: true });
      await deps.log('warn', `轮换安全唤醒丢失或逾期：第 ${fleet.batchNo} 批 phase=${fleet.phase}，已补排；等待原操作结束`);
    }
    return;
  }
  const alarmAt = Number(existing?.scheduledTime ?? existing?.when);
  if (existing && (!Number.isFinite(alarmAt) || alarmAt >= now - MISSED_WAKE_GRACE_MS)) return;
  const when = Math.max(now + NEXT_PHASE_MS, expectedFleetWake(fleet, now));
  const recovery = { ...fleet, nextWakeAt: when,
    wakeRecoveryCount: (fleet.wakeRecoveryCount ?? 0) + 1, wakeRecoveredAt: now };
  // Recheck after asynchronous reads: stop/restart may have replaced this run.
  const current = await loadFleet();
  if (advancing || finalizingStop || current !== fleet) return;
  await chrome.alarms.create(FLEET_ALARM, { when, persistAcrossSessions: true });
  if (await loadFleet() !== fleet || advancing || finalizingStop
    || (stopRequested && fleet.state !== 'stopped')) return;
  await saveFleet(recovery);
  const message = `轮换检查${existing ? '超过计划时间未继续' : '唤醒记录丢失'}：第 ${fleet.batchNo} 批，phase=${fleet.phase}、cursor=${fleet.cursor}；已补回检查，${Math.ceil((when - now) / 1000)}s 后从原阶段继续`;
  await deps.log('warn', message);
  deps.pushSummary?.('warn', '轮换检查已自动恢复', message);
}

// ——— 各 phase 实现 ———

function cooldownRemaining(session) {
  const cd = session?.cooldown;
  return cd?.active ? (cd.remaining_ms | 0) : 0;
}

/**
 * 选出本批车头。connect 完成后就冻结结果，后面的 onboarding 状态通知因此也能
 * 显示真实车头；tether 阶段必须沿用同一个 ID，不能重新选出另一个号。
 */
function chooseLeader(activated, sessions, excludeIds = []) {
  // 独立小号绝不能当车头 —— 它的整个意义就是"不参与编队、自己跑"。
  // 之前的实现没排除，结果独立那个号被选成车头带着 18 个跟随，
  // 跟你要的正好相反（界面上表现为独立号显示 Active、其余全 Tethered）。
  const skip = new Set(excludeIds ?? []);
  const pool = activated.filter((id) => !skip.has(id));
  const usable = pool.length ? pool : activated;   // 万一全被排除了，退回原逻辑保证有车头
  let leaderId = usable[0] ?? null;
  let best = Infinity;
  for (const id of usable) {
    const cd = cooldownRemaining(sessions.get(id));
    if (cd < best) { // 严格小于：并列时保留冻结账号顺序更靠前的号
      best = cd;
      leaderId = id;
    }
  }
  return { leaderId, best };
}

/** 从 mapConcurrent 结果里揪出 auth 失败：auth 是全局性的，任何一个命中就整体暂停。 */
function throwIfAuth(results) {
  for (const r of results) {
    if(!r.ok&&r.error?.relayBoundary)throw r.error;
    if (!r.ok && deps.classifyFailure(r.error).kind === 'auth') {
      throw new AuthHalt(r.error);
    }
  }
}

/**
 * 严格批次失败统一入口：先完整收队，再自动重做同一批；达到上限后停在错误态，
 * 账号游标不再向前推进。phaseTeardown 负责真正执行收队和决定重试/停下。
 */
async function failCurrentBatch(fleet, reason, { retry = true } = {}) {
  if (fleet.cfg.capacityCleanup) {
    const results = { ...fleet.capacityResults };
    for (const id of fleet.batch?.ids ?? []) if (!['success','skipped'].includes(results[id]?.state)) results[id] = { state:'failed', reason };
    fleet = { ...fleet, capacityResults:results };
  }
  const attempt = Math.max(1, fleet.batchAttempt || 1);
  const final = !retry || attempt >= fleet.cfg.batchAttempts;
  await deps.log('warn', final
    ? `⛔ 第 ${fleet.batchNo} 批第 ${attempt}/${fleet.cfg.batchAttempts} 次仍不完整：${reason}；收队后${fleet.cfg.onBatchFailure === 'skip' ? '跳过并继续下一批' : '暂停，不推进下一批'}`
    : `↻ 第 ${fleet.batchNo} 批第 ${attempt}/${fleet.cfg.batchAttempts} 次不完整：${reason}；收队后重做同一批`);
  await transition(fleet.id, {
    ...fleet,
    phase: 'teardown',
    state: 'running',
    batchFailure: { reason, final },
    message: final ? `本批失败：${reason}；正在收队后${fleet.cfg.onBatchFailure === 'skip' ? '跳过' : '暂停'}` : `本批不完整：${reason}；正在收队后重试`,
  });
}

/**
 * connect：孤儿清理 → 保留号自愈 → 算容量 → 挑候选 → 并发上号。
 *
 * 相对旧版的三处关键改动：
 *  ① 开头清理"上一批漏在线上的号"。泄漏号会永久占槽位（它们在 cursor 之前，永远不会
 *     被重新挑中），不清就会一批比一批少号可上，直到整批全失败。
 *  ② 容量按【候选】里已在线的数量回补，不再按全池算。旧公式把 cursor 之前的泄漏号
 *     也当成"不占新槽位"，cap 虚高 → 超额 activate → 全数失败 → quarantine 累加 →
 *     好号被永久踢出池，而这是不可逆的误伤。
 *  ③ 整批传输层失败走熔断退避，cursor 不推进、不记 quarantine。旧版会几秒内把整个池
 *     烧穿（433 个号、378 次失败），而故障跟哪个号毫无关系。
 */
function refillConfigOptions(cfg,type){
  return cfg.configSource==='bundle'?{config:cfg.bundleConfigs[type],useAssignments:false}
    :cfg.configSource==='preset'?{presetId:cfg.presetIds[type],useAssignments:false}:cfg.configSource==='assigned'?{}:{useAssignments:false};
}
function stampSendOptions(fleet) {
  const epoch = stopEpoch, phase = fleet.phase;
  return { beforeSend() {
    abortIfStopping();
    if (epoch !== stopEpoch || cache?.id !== fleet.id || cache.phase !== phase || TERMINAL.has(cache.state)) throw new StopRequested();
  } };
}

async function phaseRefill(fleet) {
  const cfg=fleet.cfg;
  let writes=Promise.resolve();
  const persist=value=>{
    const snapshot=structuredClone(value);
    const next=writes.then(async()=>{if(!(await commitIfActive(fleet.id,snapshot)))throw new StopRequested();});
    writes=next.catch(()=>{});return next;
  };
  const config=async(cid,type)=>{
    if(type==='sparring'&&cfg.refill.sparringWinner)return cfg.bundleConfigs.sparring;
    const opts=refillConfigOptions(cfg,type);
    const rows=await resolveWithPage(cfg,[cid],type,opts);
    if(rows.length!==1)throw Error('无法解析此账号的战斗预设');return rows[0].config??null;
  };
  const assertActive=async()=>{abortIfStopping();const cur=await loadFleet();if(cur?.id!==fleet.id||TERMINAL.has(cur.state)||cur.phase!=='refill')throw new StopRequested();};
  const mutate=fn=>async(...args)=>{await assertActive();return fn(...args);};
  const tick=()=>tickRefill(fleet,{now:Date.now,save:persist,assertActive,
    otherLeases:fleet.group ? deps.otherLeases : undefined,
    admissionsPaused:()=>admissionsPaused(fleet)||relayNoAdmission(fleet),reference:cid=>accountRef(fleet,cid),
    heal:async(job,session,tasks)=>{
      const problem=healthSessionProblem(session,tasks,job.cid);
      if(problem){await deps.log('warn',formatAccount(fleet,job.cid)+'：跳过回血，'+problem);return;}
      const result=await runHealth({api:deps.api,storage:chrome.storage.local,cid:job.cid,token:[fleet.id,fleet.refill.key,job.admittedAt,job.cid].join('/'),write:true,check:abortIfStopping});
      await deps.log(result.state==='success'?'info':'warn',formatAccount(fleet,job.cid)+'：'+result.reason);
    },
    getFriends:cid=>deps.api.getFriends(cid,{cache:'no-store',noAuthRetry:true,timeoutMs:10000}),
    getPlayer:cid=>deps.api.getPlayer(cid,{timeoutMs:10000,cache:'no-store'}),
    onboard:mutate((cid,team,nickname)=>deps.api.onboard(cid,team,nickname,{timeoutMs:10000})),
    read:async()=>{await deps.checkGroupCapacity?.(fleet);const [sessions,tasks]=await Promise.all([deps.api.sessionStatus({timeoutMs:10000}),deps.api.listTasks({timeoutMs:10000})]);return {sessions,tasks};},
    protectedIds:()=>keep.protectedIds(),allowed:()=>timewin.checkWindow(cfg).allowed,config,
    teleport:mutate((cid,lat,lon)=>deps.api.teleport(cid,lat,lon,false)),activate:mutate(cid=>deps.api.activate(cid)),create:mutate((cid,type,config)=>type==='sparring'?deps.api.startSparringLoser(cid,config,stampSendOptions(fleet)):deps.api.createTask(cid,type,config,type==='stamp_rally'?stampSendOptions(fleet):undefined)),
    stopTask:mutate(tid=>deps.api.stopTask(tid,{timeoutMs:10000})),untether:mutate(cid=>deps.api.untether(cid,{timeoutMs:10000})),deactivate:mutate(cid=>deps.api.deactivate(cid,{timeoutMs:10000})),
    auth:error=>{if(error instanceof StopRequested||error instanceof AuthHalt)throw error;if(deps.classifyFailure(error).kind==='auth')throw new AuthHalt(error);},
    uncertain:error=>{const info=deps.classifyFailure(error);return !!(info.infra||info.temporary||error.transport);},
    capture:cid=>{const ref=accountRef(fleet,cid);void deps.queueInventoryCapture?.([{id:cid,label:ref.label,auth_username:ref.username}], 'fleet-running',{fleetId:fleet.id,batchNo:fleet.batchNo}).catch(()=>{});},
    log:deps.log,name:cid=>formatAccount(fleet,cid)});
  const result=await(deps.withSession?deps.withSession(tick):tick());
  await writes;
  if(result.relayHeld)return finishRelayHold({...fleet,teardownDone:true});
  if(result.done){
    if(cfg.refill.releasePair&&cfg.refill.sparringWinner){
      await assertActive();
      fleet.group.slots=await deps.returnSparringSlots(fleet.id);
      fleet.pairReleased=true;
    }
    const summary=refillSummary(fleet.refill);
    await deps.log(summary.failed?'warn':'info',`本页独立补位结束：完成 ${summary.completed}，未完成 ${summary.failed}；全部位置已确认下线`);
    fleet.batch={...emptyBatch(),accounted:true,completionVerified:!summary.failed,cleanupSnapshot:{ids:[],at:Date.now()}};
    fleet.stats.batches++;
    await transition(fleet.id,{...fleet,phase:'gap',state:'running',message:'独立补位页已清场，准备下一页'});
  }else await transition(fleet.id,{...fleet,state:'waiting'},Date.now()+result.wait);
}

async function controlRefill({key,action,cid}={}) {
  const cur=await loadFleet();
  if(!cur?.refill||cur.phase!=='refill'||TERMINAL.has(cur.state)||key!==refillKey(cur))throw Error('运行页已变化，请刷新后重试');
  // Wait for the current tick before editing its persisted job state.
  if(advancing)await advancing;
  const fleet=await loadFleet();
  if(stopRequested||fleet?.id!==cur.id||fleet.phase!=='refill'||TERMINAL.has(fleet.state)||key!==refillKey(fleet))throw Error('运行状态已变化');
  if(action==='page'&&fleet.refill.awaitingPage){fleet.refill.pageAccepted=true;fleet.refill.awaitingPage=false;}
  else if(action==='cleanup'){
    const job=fleet.refill.active[Number(cid)];if(!job||job.stage!=='paused')throw Error('此位置已不在暂停状态');
    Object.assign(job,{stage:'stopping',outcome:job.outcome||job.expiredOutcome||'timeout',cleanupTries:0,nextAt:Date.now(),reason:'已请求重新收队，确认下线后补位'});
  }else if(action==='cancelRetry'){
    const id=Number(cid);if(!fleet.refill.retry.includes(id))throw Error('此号已不在待重试队列，请刷新');
    fleet.refill.retry=fleet.refill.retry.filter(n=>n!==id);fleet.refill.cancelledRetries=[...new Set([...(fleet.refill.cancelledRetries??[]),id])];
    fleet.avoidance=updateAvoidance(fleet,[],[],[...fleet.refill.pending,...fleet.refill.retry]);
    await deps.log('info',`${formatAccount(fleet,id)}：已取消本页待重试`);
  }else throw Error('不支持的补位操作');
  await transition(fleet.id,{...fleet,state:'waiting'},Date.now()+1000);return {ok:true};
}

async function runPresetControl({id,edit,library=false}) {
  await loadFleet();
  const fleet=cache;
  if(!fleet||fleet.id!==id||stopRequested||TERMINAL.has(fleet.state))throw Error('当前轮换已结束或已切换');
  if(edit){
    if(presetWrite)throw Error('预设正在保存，请稍后重试');
    const book={runId:id,...editRunPreset(withPresetBook(fleet),edit)};
    presetWrite=chrome.storage.local.set({[FLEET_KEY+'_preset_versions']:book}).then(()=>{presetBook=book;});
    try {await presetWrite;} finally {presetWrite=null;}
    if(cache?.id!==id || TERMINAL.has(cache.state))throw Error('原轮换已结束');

  }
  const view=runPresetView(withPresetBook(cache));
  if(library){
    const cfg=cache.cfg;
    const map=cfg.presetPageId?(await presets.readPresetPage(cfg.presetPageId))?.presets:await presets.listPresetsMap();
    view.library=Object.values(map??{}).filter(p=>view.slots.some(s=>s.task===p.taskType));
  }
  return view;
}

async function controlRun({id,action,cid,batchNo,activatedAt}={}) {
  if(action==='healCurrent') {
    const f=await loadFleet();
    if (!f || f.id!==id || batchNo!==f.batchNo || !activatedAt || activatedAt!==f.batch.activatedAt ||
        !f.batch.activated.length || stopRequested || TERMINAL.has(f.state) ||
        !['tether','dispatch','onboard','candy','soak','prelogin'].includes(f.phase)) throw Error('当前批次已变化或正在收队');
    const intent={key:healBatchKey(f)};
    await chrome.storage.local.set({[FLEET_KEY+'_heal_request']:intent});
    healRequest=intent;
    return {message:'已安排本批回血，跟车或执行任务中的账号将在正常解队后处理'};
  }
  if(action==='pauseAdmissions'||action==='resumeAdmissions') {
    const f=await loadFleet();
    if(!f||f.id!==id||stopRequested||TERMINAL.has(f.state))throw Error('运行已经变化，请刷新');
    const intent={id,paused:action==='pauseAdmissions'};
    admissionControl=intent;
    // A separate key prevents an in-flight phase checkpoint from losing intent.
    await chrome.storage.local.set({[FLEET_KEY+'_admissions']:intent});
    if(cache?.id===id)cache.admissionsPaused=admissionsPaused(cache);
    deps.emit({evt:'fleet',fleet:publicFleet(cache)});
    if(!advancing)await chrome.alarms.create(FLEET_ALARM,{when:Date.now()+1000,persistAcrossSessions:true});
    return {ok:true,admissionsPaused:intent.paused};
  }
  if(advancing)await advancing;
  const f=await loadFleet();if(!f||f.id!==id||stopRequested||TERMINAL.has(f.state))throw Error('运行已经变化，请刷新');
  if(action==='pauseAdmissions'||action==='resumeAdmissions')f.admissionsPaused=action==='pauseAdmissions';
  else if(action==='recheck'){
    f.sessionCheckedAt=0;
  }else if(action==='repairFollower'){
    const target=Number(cid);if(!f.batch.tethered.includes(target)||target===Number(f.batch.leaderId)||(await keep.protectedIds()).has(target))throw Error('只能修复当前批次的非保留跟随账号');
    const repair=async()=>{const status=await deps.api.sessionStatus();const row=status?.sessions?.find(r=>Number(r.credential_id)===target);
      if(!row||!Object.hasOwn(row,'tethered_to'))throw Error('尚未读到明确编队关系，未发送修改指令');
      const current=await loadFleet();if(current?.id!==id||TERMINAL.has(current.state))throw Error('任务已经变化');abortIfStopping();
      if(Number(row.tethered_to)!==Number(f.batch.leaderId))await deps.api.tether(f.batch.leaderId,target);
    };await(deps.withSession?deps.withSession(repair):repair());f.sessionCheckedAt=0;
    await deps.log('info',`${formatAccount(f,target)}：已请求仅修复此号跟随，等待读回复核`);
  }else if(action==='endAccount'){
    if(!f.refill||f.phase!=='refill')throw Error('逐号收队仅用于独立补位；编队请使用整组收队');
    if((await keep.protectedIds()).has(Number(cid)))throw Error('保留账号不能下线');
    const j=f.refill.active[Number(cid)];if(!j)throw Error('此账号已离开当前位置');
    f.refill.cancelledRetries=[...new Set([...(f.refill.cancelledRetries??[]),Number(cid)])];
    Object.assign(j,{stage:'stopping',outcome:'stopped',outcomeReason:'用户结束此号，本页不重试',reason:'等待收队',cleanupTries:0,nextAt:Date.now()});
  }else throw Error('不支持的运行操作');
  await transition(f.id,{...f,state:'waiting'},Date.now()+1000);return {ok:true};
}
async function getAccountDiagnostic({id,cid}={}){const f=await loadFleet();if(f?.id===id)return accountDiagnostic(f,cid);const key=FLEET_KEY+'_reports';const data=await chrome.storage.local.get(key);const report=(data[key]??[]).find(r=>r.runId===id);if(!report)throw Error('该次运行已超过历史保留范围');return accountDiagnosticFromReport(report,cid);}
async function getReplayPlan(id){const f=await loadFleet();if(f?.id===id)return {runId:id,pages:structuredClone(f.symbiosis?.enabled?f.symbiosis.pages:[{name:'当前配置',cfg:f.cfg}])};return ((await chrome.storage.local.get(FLEET_KEY+'_replay_plans'))[FLEET_KEY+'_replay_plans']??[]).find(p=>p.runId===id)??null;}
async function getRunReports(){const f=await loadFleet();const key=FLEET_KEY+'_reports';const stored=await chrome.storage.local.get(key);return {current:runReport(f),history:stored[key]??[]};}

function inventoryMessage(p) {
  return '已保存 '+p.saved+'/'+p.total+' · 同时读取 '+p.reading+' · 上号 '+p.opening+' · 下线 '+p.closing+' · 失败 '+p.failed+(p.occupied?' · 临时占用 '+p.occupied:'')+(p.reason?' · '+p.reason:'');
}

// A warehouse run only issues activate/deactivate. An unacknowledged POST and
// a live CID cannot identify the session's owner after a timeout or restart.
async function releaseInventorySessions(fleet,run,ids,dedicatedStop=false){
  const candidates=ids.filter(id=>run.active[id]&&run.active[id].stage!=='login'&&(!fleet.group||fleet.group.ownedIds.includes(id)));
  if(!candidates.length)return {verified:true,leaked:0,leakedIds:[]};
  const snapshot=async()=>{
    if(!dedicatedStop)abortIfStopping();
    const [status,protectedIds]=await Promise.all([readCleanupSessions(),keep.protectedIds()]);
    return {live:inventoryCapacity(run,status,protectedIds).live,protectedIds};
  };
  let {live,protectedIds}=await snapshot();
  const pending=candidates.filter(id=>!protectedIds.has(id)&&live.has(id)&&confirmedInventorySession(run.active[id]));
  for(const id of candidates)if(live.has(id)&&!protectedIds.has(id)&&!confirmedInventorySession(run.active[id]))
    run.results[id]??=unconfirmedInventoryResult();
  // A timed out activate may still appear after the first empty status. Keep
  // its intent until the original confirmation window has elapsed.
  const opening=id=>run.active[id]?.stage==='opening'&&Date.now()<run.active[id].waitUntil;
  const unconfirmed=candidates.filter(id=>!protectedIds.has(id)&&!live.has(id)&&opening(id));
  if(pending.length){
    const results=await mapConcurrent(pending,8,id=>deps.api.deactivate(id));
    throwIfAuth(results);
    await delay(1500);
    ({live,protectedIds}=await snapshot());
  }
  const leakedIds=[...unconfirmed,...pending.filter(id=>!protectedIds.has(id)&&live.has(id))];
  const leaked=new Set(leakedIds);
  for(const id of candidates)if(!leaked.has(id))delete run.active[id];
  await deps.inventoryStore.save(run);
  return {verified:true,leaked:leaked.size,leakedIds};
}

async function phaseInventory(fleet) {
  const store=deps.inventoryStore;
  const run=await store.read();
  if(!run||run.id!==fleet.id)throw Error('找不到本次仓库采集记录，请停止并重新选择范围');
  const controller=new AbortController();
  inventoryAbort=controller;
  const check=()=>{
    abortIfStopping();
    if(controller.signal.aborted||cache?.id!==fleet.id||TERMINAL.has(cache.state))throw new StopRequested();
  };
  const progress=summary=>{
    inventoryLive=summary;advanceProgressAt=Date.now();
    deps.emit({evt:'inventoryOnlyProgress',progress:summary});
  };
  try{
    await deps.checkGroupCapacity?.(fleet);
    const result=await runInventorySlice(run,{
      now:Date.now,sleep:delay,check,signal:controller.signal,
      // The desktop engine can keep filling freed slots for the entire run.
      // An extension worker yields within its lifetime and resumes from the journal.
      sliceMs:globalThis.pfDesktop?Infinity:60000,
      get groupLimit(){return fleet.group?.slots??Infinity;},
      checkpoint:async current=>{
        await deps.renewOperation?.(fleetOperationOwner(fleet));
        await deps.checkGroupCapacity?.(fleet);check();
        const p=inventoryProgress(current);
        const next={...fleet,batch:{...emptyBatch(),ids:Object.keys(current.active).map(Number)},inventoryProgress:p,
          cursor:p.saved+p.failed+p.skipped,message:inventoryMessage(p)};
        if(!await commitIfActive(fleet.id,next))throw new StopRequested();
      },
      paused:()=>admissionsPaused(fleet),
      sessions:()=>deps.api.sessionStatus({timeoutMs:10000,signal:controller.signal}),protectedIds:()=>keep.protectedIds(),
      activate:async cid=>{
        let sent=false;
        try{return await deps.api.activate(cid,{timeoutMs:25000,beforeSend:()=>{check();sent=true;}});}
        catch(error){if(!sent)error.inventoryNotSent=true;throw error;}
      },
      deactivate:cid=>deps.api.deactivate(cid,{timeoutMs:12000,beforeSend:check}),
      capture:(id,runId,signal)=>{
        const ref=accountRef(fleet,id);
        return store.capture({id,index:ref.index,label:ref.label,auth_username:ref.username,
          account_status:ref.accountStatus,is_active:ref.isActive},runId,signal);
      },
      isAuth:error=>deps.classifyFailure(error).kind==='auth',
      wasSaved:store.wasSaved,save:store.save,progress
    });
    check();
    if(result.cleanup){
      const cleaned=await releaseInventorySessions(fleet,run,result.cleanup);
      check();
      if(!cleaned.verified||cleaned.leaked)throw Error('仓库采集下线待确认：CID '+(cleaned.leakedIds??result.cleanup).join('、'));
    }
    if(result.done){
      await store.publish(run.id);check();
      run.rankReady=true;run.state='done';
      run.reason=inventoryProgress(run).retryable?'已结束，可重试未采账号':'采集完成';
    }
    run.updatedAt=Date.now();await store.save(run);check();
    const summary=inventoryProgress(run), ids=Object.keys(run.active).map(Number);
    progress(summary);
    await transition(fleet.id,{...fleet,inventoryProgress:summary,batch:{...emptyBatch(),ids},
      cursor:summary.saved+summary.failed+summary.skipped,stats:{...fleet.stats,accountsRun:summary.saved,failed:summary.failed,loopsDone:result.done?1:0},
      message:inventoryMessage(summary),phase:result.done?'gap':'inventory',teardownDone:!!result.done,
      state:result.done?'done':result.wait?'waiting':'running'},Date.now()+(result.wait||100));
  }catch(error){
    if(stopRequested||controller.signal.aborted)throw new StopRequested();
    error.recoveryTemporary=true;throw error;
  }finally{if(inventoryAbort===controller)inventoryAbort=null;}
}

// Persist the per-CID request before sending it. A slow reply or worker restart
// must not spend the same slot a second time while LPM is still opening it.
async function ensureInteractionOnline(fleet, status) {
  const ids = fleet.cfg.anchorIds;
  const missing = () => inspectRecovery(null, {ids, sessions: status.sessions}).missing;
  let waiting = missing();
  if (!waiting.length) { fleet.anchorLogin = null; return status; }
  const now = Date.now();
  const pending = fleet.anchorLogin ??= {startedAt: now, sentAt: {}};
  if (Object.keys(pending.sentAt).length && now - pending.startedAt >= recoveryLimits(fleet.cfg).totalMs) {
    fleet.anchorLogin = null;
    await transition(fleet.id, {...fleet, state: 'error', message: '互动主副号未能上线，请检查 Apex 名额或账号后重新启动：' + formatAccounts(fleet, waiting)});
    return null;
  }
  const live = new Map(status.sessions.map(s => [Number(s.credential_id), String(s.status ?? '').toLowerCase()]));
  const inactive = new Set(['offline', 'disconnected', 'failed', 'error']);
  const slots = Math.max(0, Number(status.max_sessions ?? 22) - [...live.values()].filter(v => !inactive.has(v)).length);
  const due = waiting.filter(id => (!live.has(id) || inactive.has(live.get(id)))
    && (pending.sentAt[id] == null || now - pending.sentAt[id] >= 90000));
  const opening = waiting.filter(id => !live.has(id) && pending.sentAt[id] != null && now - pending.sentAt[id] < 90000).length;
  const send = due.slice(0, Math.max(0, slots - opening));
  if (send.length && !admissionsPaused(fleet) && !relayClosed(fleet)) {
    if (!Object.keys(pending.sentAt).length) pending.startedAt = now;
    for (const id of send) pending.sentAt[id] = now;
    if (!(await commitIfActive(fleet.id, fleet))) return null;
    const results = await mapConcurrent(send, send.length, id => { abortIfStopping(); return deps.api.activate(id); });
    throwIfAuth(results);
    for (let i = 0; i < results.length; i++) if (!results[i].ok) {
      await deps.log('warn', '互动号 ' + formatAccount(fleet, send[i]) + ' 上线请求待核对：' + (results[i].error?.message ?? results[i].error));
    }
    abortIfStopping();
    status = await deps.api.sessionStatus();
    waiting = missing();
  }
  if (!waiting.length) { fleet.anchorLogin = null; return status; }
  await transition(fleet.id, {...fleet, state: 'waiting', message: (slots ? '等待互动主副号上线确认：' : '等待 Apex 空位，互动主副号待上线：') + formatAccounts(fleet, waiting)}, Date.now() + 5000);
  return null;
}

async function phaseConnect(fleet) {
  if(await handleRelayBoundary(fleet))return;
  if(admissionsPaused(fleet)){await transition(fleet.id,{...fleet,state:'waiting',message:'已暂停上新号；点击继续上号恢复'},Date.now()+5000);return;}
  const continuingLogin=!!fleet.loginResume;
  if(continuingLogin)fleet={...fleet,cursor:fleet.loginResume.cursor,deferred:fleet.loginResume.deferred,forcedBatchIds:fleet.loginResume.ids};
  const cfg = fleet.cfg;

  // ——— 执行时段闸门 ———
  // 默认等待允许时段；可选预登录只绕过上号闸门，后续阶段仍等待开工。
  {
    const gate = timewin.checkWindow(cfg);
    if (!gate.allowed && !(cfg.windowPrelogin && !cfg.inventoryOnly)) {
      const waitMs = gate.until ? Math.max(5_000, gate.until - Date.now()) : 60_000;
      const openAt = gate.until ? new Date(gate.until).toLocaleTimeString('zh-CN', { hour12: false }) : '未知';
      // 只在"刚从可运行变成暂停"时记一次日志和推一次通知，否则每次唤醒都刷屏
      if (!fleet.windowPaused) {
        await deps.log('info', `⏸ 执行时段：当前不在允许时段，暂停开新批次；${openAt} 恢复（${timewin.formatWindows(cfg.windows)} 分）`);
        if (cfg.windowNotify) {
          deps.pushSummary?.('info', '⏸ 执行时段暂停',
            `当前不在允许时段，已暂停开新批次。\n下次恢复：${openAt}`,
            [
              { name: '时段', value: `每小时 ${timewin.formatWindows(cfg.windows)} 分` },
              { name: '模式', value: cfg.windowMode === 'skip' ? '这些时段暂停' : '只在这些时段运行' },
              { name: '恢复时间', value: openAt },
            ]);
        }
      }
      await transition(fleet.id, {
        ...fleet,
        windowPaused: true,
        state: 'waiting',
        message: `执行时段外，${openAt} 恢复`,
      }, Date.now() + Math.min(waitMs, 15 * 60_000));
      return;
    }
    if (fleet.windowPaused && gate.allowed) {
      const closeAt = gate.until ? new Date(gate.until).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
      await deps.log('info', `▶ 执行时段：已进入允许时段，恢复轮换（本时段到 ${closeAt}）`);
      if (cfg.windowNotify) {
        deps.pushSummary?.('ok', '▶ 执行时段恢复',
          `已进入允许时段，继续开新批次。`,
          [
            { name: '本时段到', value: closeAt },
            { name: '时段', value: `每小时 ${timewin.formatWindows(cfg.windows)} 分` },
          ]);
      }
      fleet = { ...fleet, windowPaused: false };
      if (!(await commitIfActive(fleet.id, fleet))) return;
    }
  }


  await deps.checkGroupCapacity?.(fleet);
  // Snapshot leases before the network read. A sibling finishing cleanup
  // during sessionStatus can delay us a tick, never authorize a stale login.
  const {occupied, winners} = await admissionLeases(fleet.group ? deps.otherLeases : undefined);
  let status = await deps.api.sessionStatus();
  const owned = fleet.group ? new Set(fleet.group.ownedIds.map(Number)) : null;
  const owns = id => cfg.capacityCandy || cfg.capacityCleanup || !owned || owned.has(Number(id));
  const readMaxSessions = (snapshot) => {
    const value = Math.floor(Number(snapshot?.max_sessions));
    return Number.isFinite(value) && value >= 1 ? value : 22;
  };
  let maxSessions = readMaxSessions(status);
  const protectedSet = await keep.protectedIds();
  // 互动主副号单独补上线，和保留账号一样要从轮换候选里剔除
  //（区别只在 dispatch/teardown：大号要跟着车头启动、并先于车头停）
  const offLimits = new Set([...protectedSet, ...cfg.anchorIds]);
  const groupBatchCap = fleet.group
    ? fleet.group.slots - cfg.anchorIds.filter(id => !protectedSet.has(id)).length - cfg.reserve
    : maxSessions;

  const exclusive = !!(cfg.capacityCandy || cfg.capacityCleanup);
  // A manually launched Winner can already be live before the duel is
  // started, or stay online after it finishes. Do not treat it as an orphan.
  let existingTasks;
  if (!exclusive && (fleet.group || cfg.releaseUnusedOnline) &&
      status.sessions.some(s => !occupied.has(Number(s.credential_id)) && !offLimits.has(Number(s.credential_id)))) {
    existingTasks = await deps.api.listTasks();
    for (const cid of liveWinnerIds(existingTasks)) { occupied.add(cid); winners.add(cid); }
  }
  if (exclusive || cfg.releaseUnusedOnline === true) {
    const heldLogins = new Set((fleet.loginResume?.ids ?? []).map(Number));
    const others = fleet.group && !exclusive ? await deps.otherSessionClaims?.() : null;
    const onlineNow = new Map(status.sessions.map(session => [Number(session.credential_id), session]));
    if (!exclusive) {
      // Preserve this batch's actual candidates, including hand-logged participants.
      const otherOnline = [...onlineNow.keys()].filter(id => occupied.has(id) && !offLimits.has(id)).length;
      const limit = Math.min(cfg.autoBatchSize ? maxSessions : cfg.batchSize,
        groupBatchCap, maxSessions - offLimits.size - cfg.reserve - otherOnline);
      const hold = id => {
        if (occupied.has(id) || offLimits.has(id) || (fleet.quarantine[id] ?? 0) >= cfg.quarantineAfter) return;
        if (cfg.skipCooldownMs > 0 && cooldownRemaining(onlineNow.get(id)) > cfg.skipCooldownMs) return;
        heldLogins.add(id);
      };
      if (cfg.refill.enabled || fleet.forcedBatchIds?.length) {
        for (const id of fleet.forcedBatchIds?.length ? fleet.forcedBatchIds : cfg.poolIds) heldLogins.add(id);
      } else {
        for (const id of fleet.deferred) { if (heldLogins.size >= limit) break; hold(id); }
        for (let i = fleet.cursor; i < cfg.poolIds.length && heldLogins.size < limit; i++) hold(cfg.poolIds[i]);
      }
    }
    const releasable = id => !occupied.has(id) && !offLimits.has(id) && !others?.has(id) && !heldLogins.has(id)
      && (owns(id) || fleet.group?.id === 'default');
    const orphans = [...onlineNow.keys()].filter(releasable);
    if (orphans.length) {
      await deps.log('warn', `连接前严格清场（清理上一批残留）：${orphans.length} 个未保留账号仍在线，正在下线：${formatAccounts(fleet, orphans)}`);
      const tasks = existingTasks ?? (await deps.api.listTasks()) ?? [];
      await mapConcurrent(orphans, 6, async (id) => {
        abortIfStopping();
        try {
          const mine = tasks
            .filter((t) => Number(t.credential_id) === id && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))
            .map((t) => t.id);
          for (const tid of mine) await deps.api.stopTask(tid).catch(() => {});
          if (mine.length) await delay(1500);
          const session = status.sessions.find(s => Number(s.credential_id) === Number(id));
          if (session?.tethered_to != null) await deps.api.untether(id);
          await deps.api.deactivate(id);
        } catch { /* 清不掉就算了，下面的容量计算会如实反映 */ }
      });
      status = await deps.api.sessionStatus(); // 清理后重拉，容量要用最新的
      maxSessions = readMaxSessions(status);
      const left = (status?.sessions ?? [])
        .map((s) => Number(s.credential_id)).filter(releasable);
      if (!left.length && fleet.cleanupAttempt) {
        fleet = { ...fleet, cleanupAttempt: 0 }; // 清干净了，计数归零
      }
      if (left.length) {
        // 必须计数。旧版这里 spread 了 ...fleet 但没有递增任何计数器，
        // 遇到一个"服务端卡死、怎么都退不掉"的号就会每 30 秒无声重试到天荒地老：
        // cursor 不动、state 停在 waiting、Discord 状态卡还显示"运行中"。
        const gateAttempt = (fleet.cleanupAttempt || 0) + 1;
        if (gateAttempt < fleet.cfg.cleanupAttempts) {
          // 文案必须含"未能下线"，否则不匹配 background 的 ALERT_PATTERNS，手机上收不到告警。
          // 递增退避：多数残留只是服务端还没处理完，5 秒就够了；
          // 一律等 30 秒纯属浪费（你实测抱怨的就是这个）。真顽固的才逐步拉长。
          const gateWaitMs = CLEANUP_GATE_WAITS[Math.min(gateAttempt - 1, CLEANUP_GATE_WAITS.length - 1)];
          await deps.log('warn', `连接前严格清场 ${gateAttempt}/${fleet.cfg.cleanupAttempts}：仍有 ${left.length} 个账号未能下线：${formatAccounts(fleet, left)}；${Math.round(gateWaitMs / 1000)}s 后继续清场，不连接新账号`);
          await transition(fleet.id, {
            ...fleet,
            cleanupAttempt: gateAttempt,
            phase: 'connect', state: 'waiting',
            message: `严格清场未完成：仍有 ${left.length} 个账号在线（${gateAttempt}/${fleet.cfg.cleanupAttempts}）`,
          }, Date.now() + gateWaitMs);
          return;
        }
        const reason = `连接前严格清场连续 ${fleet.cfg.cleanupAttempts} 次，仍有 ${left.length} 个账号未能下线：${formatAccounts(fleet, left)}`;
        await deps.log('error', `⛔ ${reason}；已暂停。请手动处理这些账号后点「继续」`);
        deps.pushSummary?.('error', '严格清场失败', reason);
        await transition(fleet.id, {
          ...fleet,
          cleanupAttempt: gateAttempt,
          state: 'error', phase: 'connect',
          message: reason,
        });
        return;
      }
    }
  }

  if (cfg.anchorIds.length) {
    status = await ensureInteractionOnline(fleet, status);
    if (!status) return;
    maxSessions = readMaxSessions(status);
  }

  // 互动模式每一批都从干净的大号任务状态开始。首批尤其重要：大号可能在用户
  // 启动 PokeFleet 前已手动跑着旧任务；不先 Stop 并确认终态就会与本批叠任务。
  if (cfg.anchorIds.length && timewin.checkWindow(cfg).allowed) {
    await stopAnchorsSerial(fleet, {
      context: `第 ${Array.isArray(fleet.forcedBatchIds) && fleet.forcedBatchIds.length ? fleet.batchNo : fleet.batchNo + 1} 批启动前`,
      timeoutMs: 90_000,
    });
  }

  if(cfg.refill.independent){
    const refill=fleet.refill??createRefill(cfg);
    await transition(fleet.id,{...fleet,refill,batch:emptyBatch(),batchNo:fleet.batchNo+1,phase:'refill',state:'running',message:'独立小号轮换：只管理本组账号'});
    return;
  }

  // ——— ② 保留号自愈：语义是"全程在线"，掉了就补回来 ———
  // 必须在算容量之前做，这样补上线占掉的槽位会体现在随后的 sessionStatus 里，
  // 不会让本批多挑号然后超额失败。
  {
    const sess = new Map((status?.sessions ?? []).map((s) => [Number(s.credential_id), s]));
    const revived = await keep.reviveKept(deps.api, sess, deps.log);
    if (revived) {
      status = await deps.api.sessionStatus();
      maxSessions = readMaxSessions(status);
    }
  }

  if(cfg.refill.enabled){
    const refill=fleet.refill??{...createRefill(cfg),...(fleet.relay?.refillState?structuredClone(fleet.relay.refillState):{})};
    await transition(fleet.id,{...fleet,refill,batch:emptyBatch(),batchNo:fleet.batchNo+1,phase:'refill',soakUntil:null,soakClock:null,state:'running',message:'准备独立账号补位'});
    return;
  }

  const inactive = new Set(['offline','disconnected','inactive']);
  const sessions = new Map(status.sessions.filter(s => !inactive.has(String(s.status).toLowerCase()))
    .map(s => [Number(s.credential_id),s]));
  // 智能批量不能只看“现在在线多少”。保留号/互动大号即使此刻离线，后面也必须
  // 补上线或创建任务，必须现在就给它留槽。否则工具号会先吃满 max_sessions，
  // 到 dispatch 才发现大号无槽可上，表现就是“智能批量勾了也没用”。两集合取并集防重复扣。
  const requiredResidentIds = new Set([...protectedSet, ...cfg.anchorIds]);
  const offlineResidentCount = [...requiredResidentIds].filter((id) => !sessions.has(id)).length;

  // ——— ③ 候选挑选：先回收上批顺延的号（重查冷却），再从池游标续扫 ———
  // 容量在挑完候选之后才算得准，所以先按 max_sessions 给一个上界，挑完再裁。
  const upperBound = Math.max(1, Math.min(maxSessions, groupBatchCap));
  const size0 = cfg.autoBatchSize ? upperBound : Math.min(cfg.batchSize, upperBound);

  const beforeSelection = fleet;
  let retryingBatch = Array.isArray(fleet.forcedBatchIds) && fleet.forcedBatchIds.length > 0;
  // 冻结 ID 不能原样用。旧版直接 slice()，跳过了 offLimits / quarantine 两道过滤，
  // 结果是：你在某批跑到一半时往 🔒 里加了个号 → 重试时它被拉回批次 → activate 放行
  // （保留号本来就该在线）→ 但 dispatch 被守卫拦下 → 判"批次不完整" → 再重试 → 再拉进来。
  // 三次烧完，轮换 error 永久停摆。这是个真实的死锁，触发条件很日常。
  let picked = [];
  const blocked = new Set();
  if (retryingBatch) {
    const raw = fleet.forcedBatchIds.slice();
    picked = raw.filter((id) => !offLimits.has(id)
      && (fleet.quarantine[id] ?? 0) < cfg.quarantineAfter);
    const dropped = raw.length - picked.length;
    if (dropped) {
      await deps.log('warn', `同批重试：${dropped} 个号已变成保留账号或已被隔离，从重试名单中移除`);
    }
    if (!picked.length) {
      // 整批都不能重试了（比如全被加进了保留名单）：放弃这一批，正常往下走，不算失败
      await deps.log('warn', `同批重试：冻结的 ${raw.length} 个号已全部不可用，跳过本批继续`);
      await transition(fleet.id, {
        ...fleet,
        forcedBatchIds: [], batchAttempt: 1, batchFailure: null,
        sessionRecovery: null, sessionCheckedAt: 0, batch: emptyBatch(), phase: 'gap', state: 'running',
        message: '重试名单已全部失效，跳过本批',
      });
      return;
    }
    // Other accounts may have acquired a prior batch during its retry gap.
    // Only postpone the occupied IDs, exactly like a capacity spill.
    for (const cid of picked) if (occupied.has(cid)) blocked.add(cid);
    if (blocked.size) {
      picked = picked.filter(cid => !blocked.has(cid));
      if (!picked.length) {
        retryingBatch = false;
        fleet = {...fleet, forcedBatchIds:[], batchAttempt:1, batchFailure:null};
      }
    }
  }
  let deferred = [];
  const quarantine = { ...fleet.quarantine };
  const backlog = retryingBatch ? [] : fleet.deferred.filter(id => !blocked.has(id));
  let cursor = fleet.cursor;
  while (!retryingBatch && picked.length < size0 && (backlog.length || cursor < cfg.poolIds.length)) {
    const id = backlog.length ? backlog.shift() : cfg.poolIds[cursor++];
    if (offLimits.has(id)) continue;
    if ((quarantine[id] ?? 0) >= cfg.quarantineAfter) continue;
    if (occupied.has(id)) { blocked.add(id); continue; }
    if (cfg.skipCooldownMs > 0 && cooldownRemaining(sessions.get(id)) > cfg.skipCooldownMs) {
      deferred.push(id); // 冷却太久：顺延到下一批，不算消耗
      continue;
    }
    picked.push(id);
  }

  // ——— ④ 真容量：按候选里已在线的数量回补（关键修正） ———
  const pickedOnline = picked.filter(id => sessions.has(id)).length;
  const freeSlots = maxSessions - sessions.size - cfg.reserve - offlineResidentCount;
  const cap = Math.min(groupBatchCap, freeSlots + pickedOnline);

  if (cap <= 0 && picked.length) {
    // 旧版这里直接 throw，整个轮换 error 停摆 —— 无人值守跑几十批时，
    // 任何一次残留或用户手动上号都会把轮换打死。改成退避重试。
    const onlineKeep = [...protectedSet].filter((id) => sessions.has(id)).length;
    const msg = `会话容量不足（在线 ${sessions.size}/${maxSessions}，其中保留号 ${onlineKeep}，`+
      `离线常驻待占位 ${offlineResidentCount}，手动预留 ${cfg.reserve}），等 60s 重试`;
    await deps.log('warn', `轮换：${msg}`);
    await transition(fleet.id, {
      // No admission took place. Retain the original cursor, queue and retry checkpoint.
      ...beforeSelection,
      avoidance:updateAvoidance(beforeSelection,blocked,[],[...blocked,...(beforeSelection.avoidance?.ids ?? [])]),
      phase: 'connect', state: 'waiting',
      message: msg,
    }, Date.now() + 60_000);
    return;
  }

  // Existing candidate sessions can run without an activation. A later online
  // candidate must not lend its slot to an earlier offline candidate.
  const candidates = [], spill = [];
  let remaining = Math.max(0, freeSlots);
  for (const id of picked) {
    const online = sessions.has(id);
    if (candidates.length >= cap || (!online && remaining === 0)) {
      spill.push(id);
    } else {
      candidates.push(id);
      if (!online) remaining--;
    }
  }
  // Frozen retries have already advanced the pool cursor. Keep both the tail
  // and any older deferrals; old checkpoints can contain overlapping entries.
  const admitted = new Set(candidates);
  const waiting = retryingBatch ? fleet.deferred : backlog;
  deferred = [...new Set([...blocked, ...spill, ...deferred, ...waiting])].filter(id => !admitted.has(id));
  const avoidance = updateAvoidance(fleet,blocked,admitted,deferred);
  fleet = {...fleet, avoidance};

  if (!candidates.length) {
    if (blocked.size) {
      // Keep the deferred queue live. A gap with zero admissions would
      // otherwise interpret the entire queue as a cooldown-only pass.
      await transition(fleet.id, {
        ...fleet, cursor, deferred, quarantine, batch:{...emptyBatch(),gapAdvanced:true},
        loginResume:null, forcedBatchIds:[], state:'waiting', phase:'connect',
        message:avoidanceMessage([...blocked],winners),
      }, Date.now()+5000);
      return;
    }
    // 只可能发生在池已扫完：进 gap 收轮，不空转
    const next = {
      ...fleet, cursor, deferred, quarantine,
      // 整批跳过要计数：汇总里「整批跳过」那一栏就是它，
      // 不然你看到"完成 9 批"却不知道中间还有几批根本没跑成。
      stats: { ...fleet.stats, skippedBatches: (fleet.stats.skippedBatches ?? 0) + 1 },
      sessionRecovery: null, sessionCheckedAt: 0, batch: emptyBatch(), phase: 'gap', state: 'running',
      message: '本批无可用账号（冷却/隔离），进入批间收尾',
    };
    await deps.log('warn', '轮换：本批挑不出可用账号，跳过');
    await transition(fleet.id, next);
    return;
  }

  // 先把候选名单落盘再动手：中途停止/SW 被杀时，teardown 才知道哪些号可能已在线
  // 用户可自由填写 1..max_sessions。Apex 套餐在方案保存后若被调低，运行时也
  // 绝不会超过本批刚读取到的真实上限。
  const activateConcurrency = Math.max(1, Math.min(cfg.activateConcurrency, maxSessions));
  const counted = new Set(fleet.retryCountedIds ??
    (retryingBatch && !continuingLogin ? fleet.forcedBatchIds : []));
  const pre = {
    ...fleet, cursor, deferred, retryCountedIds:[...counted],
    // The admission boundary is durable before activating anyone. A restart
    // resumes this selection, with the spilled accounts already in the queue.
    loginResume:{ids:candidates,cursor,deferred}, forcedBatchIds:candidates,
    batchNo: retryingBatch ? fleet.batchNo : fleet.batchNo + 1,
    sessionRecovery: null, sessionCheckedAt: 0, batch: { ...emptyBatch(), ids: candidates, selectionAfter: { cursor, deferred } },
    state: 'running',
    message: `第 ${retryingBatch ? fleet.batchNo : fleet.batchNo + 1} 批${retryingBatch ? `整体重试 ${fleet.batchAttempt}/${cfg.batchAttempts}` : ''}：上号中（${candidates.length} 个，并发 ${activateConcurrency}）`,
  };
  if (blocked.size) await deps.log('info', `动态避让：本批顺延 ${blocked.size} 个账号，释放后优先补跑`);
  await deps.log('info', `第 ${pre.batchNo} 批固定账号（整体尝试 ${fleet.batchAttempt ?? 1}/${cfg.batchAttempts}，${formatAccountRange(fleet, candidates)}，共 ${candidates.length} 个）：${formatAccounts(fleet, candidates)}`);
  if (spill.length) await deps.log('info', `第 ${pre.batchNo} 批：本批运行 ${candidates.length} 个，${spill.length} 个顺延下一批；实时在线 ${sessions.size}/${maxSessions}`);
  if (!(await commitIfActive(fleet.id, pre))) return;
  const prelogging = !timewin.checkWindow(cfg).allowed;
  if (prelogging) await windowEvent(pre, '休息期间预登录', `开始上号 ${candidates.length} 个；只验证在线，不初始化、不编队、不派任务。`);

  // 已在线的号直接算上线成功，不重复 activate：重复 activate 可能回错，
  // 而那个错会累加 quarantine 把好号永久隔离掉。
  const alreadyOnline = candidates.filter((id) => sessions.has(id));
  const toActivate = candidates.filter((id) => !sessions.has(id));

  const activated = [...alreadyOnline];
  const admissionDeferred=[];
  const rateLimited = [];
  const netFailed = [];
  const stats = { ...fleet.stats };
  const activate = id => (admissionsPaused(fleet)||relayClosed(fleet)) ? {admissionDeferred:true} : deps.api.activate(id);
  const results = await mapConcurrent(toActivate, activateConcurrency, activate);
  throwIfAuth(results);

  const recordFailure = async (id, err) => {
    const info = deps.classifyFailure(err);
    quarantine[id] = (quarantine[id] ?? 0) + 1;
    stats.failed += 1;
    if (quarantine[id] === cfg.quarantineAfter) {
      stats.quarantined += 1;
      await deps.log('warn', `⛔ ${formatAccount(fleet, id)} 连续失败 ${cfg.quarantineAfter} 次，已隔离出池`);
    }
    await deps.log('warn', `✗ 上号失败 ${formatAccount(fleet, id)}（${info.reasonLabel}）：${info.message}`);
  };

  const sortResult = async (id, r) => {
    if(r.ok&&r.value?.admissionDeferred){admissionDeferred.push(id);return;}
    if (r.ok) {
      activated.push(id);
      if (prelogging) await deps.log('info', `预登录进度 ${activated.length}/${candidates.length}：${formatAccount(pre, id)} 已上号`);
      delete quarantine[id]; // 连续失败计数：成功一次即清零
      return;
    }
    const info = deps.classifyFailure(r.error);
    // 传输层故障：跟这个号毫无关系，不记 quarantine、不计失败
    if (info.infra) { netFailed.push(id); return; }
    // 守卫拦下的保留号：保护动作，同样不该惩罚账号
    if (info.kind === 'kept') return;
    if (r.error instanceof ApiError && r.error.isRateLimited) { rateLimited.push(id); return; }
    await recordFailure(id, r.error);
  };

  for (let i = 0; i < results.length; i++) await sortResult(toActivate[i], results[i]);

  // RATE_LIMITED 按 code 识别（§7.4）：退避后串行重试一次；仍限速的顺延下一批，不隔离不计失败
  if (rateLimited.length) {
    await deps.log('warn', `上号触发限速 ${rateLimited.length} 个，退避 ${RATE_LIMIT_BACKOFF_MS / 1000}s 后重试`);
    await delay(RATE_LIMIT_BACKOFF_MS);
    const retry = await mapConcurrent(rateLimited, 1, activate);
    throwIfAuth(retry);
    for (let i = 0; i < retry.length; i++) {
      const id = rateLimited[i];
      const r = retry[i];
      if(r.ok&&r.value?.admissionDeferred){admissionDeferred.push(id);continue;}
      if (r.ok) {
        activated.push(id);
        delete quarantine[id];
      }
      else if (r.error instanceof ApiError && r.error.isRateLimited) deferred.push(id);
      else if (deps.classifyFailure(r.error).infra) netFailed.push(id);
      else await recordFailure(id, r.error);
    }
  }

  if(admissionDeferred.length){
    await transition(fleet.id,{...pre,cursor,deferred,quarantine,stats,
      loginResume:{ids:candidates,cursor,deferred},forcedBatchIds:candidates,
      batch:{...pre.batch,activated},state:'waiting',message:`已暂停上新号；本批已上 ${activated.length}/${candidates.length}，继续后补齐本批`},Date.now()+5000);
    return;
  }

  // ——— ⑤ 熔断：整批都是传输层失败 → 退避重试，cursor 不动 ———
  if (!activated.length && netFailed.length) {
    const n = (fleet.netRetries ?? 0) + 1;
    const backoff = NET_BACKOFF_MS[Math.min(n - 1, NET_BACKOFF_MS.length - 1)];
    await deps.log(n > NET_MAX_RETRIES ? 'error' : 'warn',
      `⚡ 整批 ${netFailed.length} 个号全部网络层失败，${Math.round(backoff / 1000)}s 后自动重试`
      + `（第 ${n} 次${n > NET_MAX_RETRIES ? '，已进入站点更新长期等待' : `/${NET_MAX_RETRIES}`}），进度不推进`);
    await transition(fleet.id, {
      ...pre,
      netRetries: n,
      phase: 'connect', state: 'waiting',
      maintenanceHalt: true,
      message: `网络/站点更新异常，${Math.round(backoff / 1000)}s 后自动重试（第 ${n} 次）`,
    }, Date.now() + backoff);
    return;
  }

  const base = { ...pre, cursor, deferred, quarantine, stats, netRetries: 0, loginResume:null, forcedBatchIds:[] };

  if (prelogging && activated.length !== candidates.length) await windowEvent(pre, '预登录未完整',
    `成功 ${activated.length}/${candidates.length}；按现有失败重试和严格清场规则处理，不提前派发。`);

  if (cfg.strictBatch && activated.length !== candidates.length) {
    const missing = candidates.filter((id) => !activated.includes(id));
    await failCurrentBatch({
      ...base,
      batch: { ...pre.batch, activated },
    }, `应上线 ${candidates.length} 个，实际 ${activated.length} 个；缺少：${formatAccounts(fleet, missing)}`);
    return;
  }

  if (!activated.length) {
    // Failed login receipts do not prove the server never activated a CID.
    // Grouped runs verify the sessions before another group can take them.
    await deps.log('warn', `第 ${pre.batchNo} 批全部上号失败，跳过`);
    await transition(fleet.id, {
      ...base,
      stats: {
        ...stats,
        batches: stats.batches + (fleet.group ? 0 : 1), // phaseTeardown counts grouped batches
        skippedBatches: (stats.skippedBatches ?? 0) + 1,
      },
      phase: fleet.group ? 'teardown' : 'gap',
      message: `第 ${pre.batchNo} 批全部上号失败，跳过`,
    });
    return;
  }

  // 同批整体重试只是重做上一批，统计账号数不能再加一次。
  const nextStats = { ...stats, accountsRun: stats.accountsRun + activated.filter(id=>!counted.has(id)).length };
  for (const id of activated) counted.add(id);
  const hasTaskWork = effectiveCrewTaskTypes(cfg).length > 0 || cfg.anchorPlans.length > 0;
  // 本批的独立小号。必须在选车头之前算出来 —— 它们要被排除在车头候选之外。
  const soloThisBatch = soloIdsOfBatch(cfg, activated);
  let leaderId = null;
  if (hasTaskWork && cfg.tether && activated.length >= 1) {
    let leaderStatus;
    try {
      leaderStatus = await deps.api.sessionStatus();
    } catch (err) {
      const info = deps.classifyFailure(err);
      if (info.kind === 'auth') throw new AuthHalt(info.message);
      await deps.log('warn', `车头预选：读取会话冷却失败，按本批冻结顺序选择第一个账号：${info.message}`);
    }
    const leaderSessions = new Map((leaderStatus?.sessions ?? []).map((s) => [Number(s.credential_id), s]));
    leaderId = chooseLeader(activated, leaderSessions, soloThisBatch).leaderId;
    await deps.log('info', `第 ${pre.batchNo} 批已冻结车头：${formatAccount(fleet, leaderId)}；账号初始化与后续编队沿用此车头`);
  }
  if (soloThisBatch.length) {
    await deps.log('info',
      `第 ${pre.batchNo} 批独立小号（不编队、不当车头、最后启动）：${formatAccounts(fleet, soloThisBatch)}`);
  }
  const next = {
    ...base,
    forcedBatchIds: [],
    soakClock: null,
    soakUntil: null,
    preloginUntil: null,
    stats: nextStats, retryCountedIds:[...counted],
    batch: { ...pre.batch, activated, leaderId, soloIds: soloThisBatch, activatedAt: Date.now() },
    // 初始化排在编队/派任务之前：没选队的号跑什么任务都是白跑
    phase: ((hasTaskWork && cfg.onboardEnabled) || cfg.specialResearchEnabled)
      ? 'onboard'
      : (cfg.candy.enabled ? 'candy' : (hasTaskWork && cfg.tether && activated.length >= 2 ? 'tether' : 'dispatch')),
    message: `第 ${pre.batchNo} 批：上号成功 ${activated.length}/${candidates.length}`,
  };
  await deps.log('info', `第 ${pre.batchNo} 批上号完成：${activated.length}/${candidates.length}；固定账号：${formatAccounts(fleet, activated)}`);
  if (!timewin.checkWindow(cfg).allowed) {
    await holdForWindow(next, next.phase);
    return;
  }
  await transition(fleet.id, next);
}

async function windowEvent(fleet, title, message) {
  await deps.log('info', `第 ${fleet.batchNo} 批 · ${title}：${message}`);
  if (fleet.cfg.windowNotify) deps.pushSummary?.('info', title, `第 ${fleet.batchNo} 批：${message}`);
}

function windowTime(at) {
  return at ? new Date(at).toLocaleTimeString('zh-CN', { hour12: false }) : '等待允许时段';
}

async function holdForWindow(fleet, resumePhase) {
  const gate = timewin.checkWindow(fleet.cfg);
  const message = `已上号 ${fleet.batch.activated.length} 个，${windowTime(gate.until)} 再初始化和派发任务；不判断旧任务完成状态`;
  await windowEvent(fleet, '预登录完成，等待开工', message);
  await transition(fleet.id, { ...fleet, phase: 'await_window', state: 'waiting',
    preloginUntil: gate.until, preloginResumePhase: resumePhase, message },
  Math.min(gate.until ?? Infinity, Date.now() + 15 * 60_000));
}

async function phaseAwaitWindow(fleet) {
  const gate = timewin.checkWindow(fleet.cfg);
  if (!gate.allowed) {
    await transition(fleet.id, { ...fleet, state: 'waiting', preloginUntil: gate.until,
      message: `已预登录，${windowTime(gate.until)} 开工；未派任务、不判断完成状态` },
    Math.min(gate.until ?? Infinity, Date.now() + 15 * 60_000));
    return;
  }
  const status = await deps.api.sessionStatus();
  abortIfStopping();
  const online = new Set((status?.sessions ?? []).map(s => Number(s.credential_id)));
  const missing = fleet.batch.activated.filter(id => !online.has(Number(id)));
  if (missing.length) {
    await windowEvent(fleet, '预登录复查失败', `有 ${missing.length} 个账号已离线；按原有严格批次流程清理重试`);
    await failCurrentBatch(fleet, `预登录账号离线：${formatAccounts(fleet, missing)}`);
    return;
  }
  // A status read can itself cross the boundary. Never dispatch on a stale gate.
  if (!timewin.checkWindow(fleet.cfg).allowed) return holdForWindow(fleet, fleet.preloginResumePhase);
  if (fleet.cfg.anchorIds.length) {
    const ensure = () => ensureInteractionOnline(fleet, status);
    if (!(await (deps.withSession ? deps.withSession(ensure) : ensure()))) return;
    await stopAnchorsSerial(fleet, { context: `第 ${fleet.batchNo} 批预登录开工前`, timeoutMs: 90_000 });
  }
  abortIfStopping();
  if (!timewin.checkWindow(fleet.cfg).allowed) return holdForWindow(fleet, fleet.preloginResumePhase);
  await windowEvent(fleet, '执行时段恢复，开始本批', '在线复查通过，开始正常初始化、编队及派发；派发完成后才启动 Timer。');
  await transition(fleet.id, { ...fleet, phase: fleet.preloginResumePhase || 'onboard',
    state: 'running', preloginUntil: null, preloginResumePhase: null, windowPaused: false,
    message: '预登录复查通过，开始本批初始化和任务派发' });
}

async function refreshSoakClock(fleet) {
  // Legacy checkpoints have only a wall-clock deadline; preserve their current
  // remainder on first migration rather than restarting the whole batch timer.
  const old = fleet.soakClock ?? (fleet.soakUntil != null
    ? { remainingMs: Math.max(0, fleet.soakUntil - Date.now()), updatedAt: Date.now(), paused: false } : null);
  if (!old) return fleet;
  const clock = timewin.updateTimer(fleet.cfg, old);
  if (clock.paused !== old.paused) {
    await windowEvent(fleet, clock.paused ? 'Timer 暂停' : 'Timer 恢复',
      `剩余 ${formatMinutes(clock.remainingMs)} 分钟；${clock.paused ? `${windowTime(clock.until)} 恢复计时，当前任务与状态监控继续` : '仅累计允许时段，当前任务继续'}`);
  }
  return { ...fleet, soakClock: clock, soakUntil: clock.paused ? null : Date.now() + clock.remainingMs };
}

function soakRemaining(fleet) {
  if(relayClosed(fleet))return 0;
  if (fleet.soakClock) {
    const clock = timewin.updateTimer(fleet.cfg, fleet.soakClock);
    return clock.remainingMs <= 0 ? 0 : clock.paused ? Infinity : clock.remainingMs;
  }
  return fleet.soakUntil == null ? Infinity : fleet.soakUntil - Date.now();
}


/**
 * onboard：把本批里还没初始化的号先弄好（选队 + 可选取名），并可选执行
 * Special Research 随机分支。
 *
 * 排在上号之后、编队/派任务之前 —— 没选队的号跑什么任务都是白跑，所以优先级最高。
 * 已经初始化过的号一律跳过，所以这个阶段对老号几乎零成本（只多一次 player 查询）。
 */
async function phaseOnboard(fleet) {
  const cfg = fleet.cfg;
  const targets = fleet.batch.activated;
  const doneSet = new Set(fleet.batch.onboarded ?? []);

  let ok = 0;
  let skipped = 0;
  const failures = [];

  // {label} / {user} 原来取的是 player 档案，可进这个分支的前提正是 player.name 为空，
  // 所以 {label} 恒为空串 —— 用户写 "{label}_{rand}" 会变成 "_xxxx"，
  // 下划线不合 4–15 位字母数字规则，静默退化成"只选队"。改从凭据列表取。
  const credMap = new Map();
  if (cfg.onboardEnabled && cfg.onboardNickname
      && (cfg.onboardNickname.includes('{label}') || cfg.onboardNickname.includes('{user}'))) {
    try {
      for (const c of (await deps.api.listCredentials()) ?? []) credMap.set(c.id, c);
    } catch {
      await deps.log('warn', '初始化：读取凭据列表失败，名字模板里的 {label}/{user} 将为空');
    }
  }

  if (cfg.onboardEnabled) for (let i = 0; i < targets.length; i += 1) {
    const credId = targets[i];
    if (doneSet.has(credId)) continue; // SW 重启续跑：这个号已经处理过

    let player;
    try {
      player = await deps.api.getPlayer(credId);
    } catch (err) {
      if (deps.classifyFailure(err).kind === 'auth') throw new AuthHalt(err);
      failures.push(credId);
      await deps.log('warn', `✗ 初始化：${credId} 读取档案失败：${err?.message ?? err}`);
      doneSet.add(credId);
      continue;
    }

    if (!needsOnboard(player)) {
      skipped += 1;
      doneSet.add(credId);
      continue;
    }

    // 队伍：0 表示每个号各自随机，避免整队一个颜色
    const team = cfg.onboardTeam === 0 ? 1 + Math.floor(Math.random() * 3) : cfg.onboardTeam;
    // 站点规则：已经有名字的号只选队，nickname 必须传空串
    const wantName = !player?.name && !!cfg.onboardNickname;

    let succeeded = false;
    // 随机名有极小概率撞车，服务端也可能判定不可用 —— 换个名再来，最多 3 次
    for (let attempt = 0; attempt < (wantName ? 3 : 1) && !succeeded; attempt += 1) {
      let nickname = '';
      if (wantName) {
        const cred = credMap.get(credId);
        nickname = cfg.onboardNickname
          .replaceAll('{rand}', randomCodename())
          .replaceAll('{label}', String(cred?.label ?? ''))
          .replaceAll('{user}', String(cred?.auth_username ?? ''))
          .replaceAll('{n}', String(i + 1));
        // 站点规则只允许 4–15 位字母数字，模板里的下划线/连字符/中文都会被判非法。
        // 先剔掉非法字符再判，能救回大部分模板（"apex_20" → "apex20"）。
        const cleaned = nickname.replace(/[^A-Za-z0-9]/g, '');
        if (CODENAME_RE.test(cleaned)) {
          if (cleaned !== nickname) {
            await deps.log('info', `初始化：${credId} 名字「${nickname}」含非法字符，已规整为「${cleaned}」`);
          }
          nickname = cleaned;
        } else {
          // 只在第一次告警。旧版每次重试都重新生成同一个不合规的名字并重复打 3 遍。
          if (attempt === 0) {
            await deps.log('warn', `初始化：${credId} 名字「${nickname}」不合规（需 4–15 位字母数字），改为只选队`);
          }
          nickname = '';
        }
      }

      try {
        const res = await deps.api.onboard(credId, team, nickname);
        if (nickname) {
          // 设了名：codename_set=false 说明名字被占用/不可用，换一个重试
          if (res?.codename_set) {
            succeeded = true;
            await deps.log('info', `✓ 初始化 ${credId}：${TEAM_NAMES[team]}，训练师名 ${res.name || nickname}`);
          } else if (attempt === 2) {
            succeeded = true; // 队伍通常已设上，名字放弃
            await deps.log('warn', `初始化 ${credId}：队伍已设为 ${TEAM_NAMES[team]}，但训练师名连试 3 次都不可用`);
          }
        } else {
          succeeded = res?.team === team;
          if (succeeded) await deps.log('info', `✓ 初始化 ${credId}：${TEAM_NAMES[team]}`);
          else await deps.log('warn', `✗ 初始化 ${credId}：队伍没设上（服务端返回 team=${res?.team}）`);
        }
      } catch (err) {
        if (deps.classifyFailure(err).kind === 'auth') throw new AuthHalt(err);
        await deps.log('warn', `✗ 初始化 ${credId} 失败：${err?.message ?? err}`);
        break;
      }
    }

    if (succeeded) ok += 1;
    else failures.push(credId);
    doneSet.add(credId);

    // 每个号处理完就落盘：这一步会真的改动账号，SW 半路被杀绝不能重来一遍
    const cur = { ...fleet, batch: { ...fleet.batch, onboarded: [...doneSet] } };
    if (!(await commitIfActive(fleet.id, cur))) return;
    fleet = cur;
  }

  if (ok || failures.length) {
    await deps.log('info', `第 ${fleet.batchNo} 批初始化完成：成功 ${ok}，失败 ${failures.length}，本来就好的 ${skipped}`);
  }

  let researchSelected = 0;
  let researchSkipped = 0;
  let researchDeferred = 0;
  if (cfg.specialResearchEnabled) {
    const result = await (deps.withFocus ? deps.withFocus(() => runSpecialResearch(fleet)) : runSpecialResearch(fleet));
    if (result.interrupted) return;
    fleet = result.fleet;
    researchSelected = result.selected;
    researchSkipped = result.skipped;
    researchDeferred = result.deferred ?? 0;
  }

  const next = {
    ...fleet,
    stats: { ...fleet.stats, failed: fleet.stats.failed + failures.length },
    phase: cfg.candy.enabled ? 'candy' : ((effectiveCrewTaskTypes(cfg).length > 0 || cfg.anchorPlans.length > 0)
      && cfg.tether && fleet.batch.activated.length >= 2 ? 'tether' : 'dispatch'),
    message: cfg.specialResearchEnabled
      ? `Special Research 已选择 ${researchSelected} 个账号，确认完成 ${researchSkipped} 个，待下次再试 ${researchDeferred} 个`
      : (ok ? `已初始化 ${ok} 个新号` : '本批无需初始化'),
  };
  await transition(fleet.id, next);
}

async function readSpecialResearchLedger() {
  const got = await chrome.storage.local.get(SPECIAL_RESEARCH_LEDGER_KEY);
  const value = got[SPECIAL_RESEARCH_LEDGER_KEY];
  const ledger = new Map();
  if (!value?.quests || typeof value.quests !== 'object') return ledger;
  for (const [questId, ids] of Object.entries(value.quests)) {
    if (!questId || !Array.isArray(ids)) continue;
    ledger.set(questId, new Set(ids.map(Number).filter(Number.isFinite)));
  }
  return ledger;
}

async function writeSpecialResearchLedger(ledger) {
  const quests = {};
  for (const [questId, ids] of ledger) quests[questId] = [...ids];
  await chrome.storage.local.set({
    [SPECIAL_RESEARCH_LEDGER_KEY]: {
      version: 4,
      quests,
      updatedAt: Date.now(),
    },
  });
}

function specialResearchLedgerHas(ledger, questId, credId) {
  return ledger.get(questId)?.has(credId) === true;
}

function specialResearchLedgerAdd(ledger, questId, credId) {
  if (!ledger.has(questId)) ledger.set(questId, new Set());
  ledger.get(questId).add(credId);
}

/**
 * /api/game/inventory?sync=true 的 special_research 就是站点 Player Profile 使用的
 * 原始来源。只接受服务端真实给出的 quest_id 与 choice_index；活动名、活动 ID、
 * 分支数量或分支序号变化都不需要改扩展。
 */
function inspectSpecialResearchInventory(inventory) {
  const root = inventory?.inventory ?? inventory?.data ?? inventory;
  const rows = root?.special_research ?? root?.specialResearch;
  if (!Array.isArray(rows)) {
    return { choices: [], inventoryReady: false, explicitlyComplete: false };
  }
  const choices = rows.flatMap((row) => {
    const questId = String(row?.quest_id ?? row?.questId ?? '').trim();
    const branches = Array.isArray(row?.branches)
      ? row.branches.map((branch) => ({
        choiceIndex: Number(branch?.choice_index ?? branch?.choiceIndex),
        label: String(branch?.label ?? '').trim(),
      })).filter((branch) => Number.isInteger(branch.choiceIndex) && branch.choiceIndex >= 0)
      : [];
    return questId && branches.length ? [{ questId, branches }] : [];
  });
  return {
    choices,
    inventoryReady: true,
    // Inventory 已明确列出调查记录，但所有记录都没有待选 branches，这是比空数组
    // 更强的“已经选过/无需选择”证据，可以立即结束，不必参加回头补查。
    explicitlyComplete: rows.length > 0 && choices.length === 0,
  };
}

function isSpecialResearchAlreadyHandled(err, info) {
  const status = Number(err?.status);
  const text = `${err?.code ?? ''} ${info?.message ?? err?.message ?? ''}`;
  // 这些响应都不能继续盲目提交。首次 invalid 不代表“已经选过”，必须重新同步
  // Inventory：分支仍存在才允许重试；分支已消失才按无需处理确认。
  return /invalid research choice|already|chosen|selected|completed|not found|no .*research|no .*quest|quest .*unavailable|invalid state/i.test(text)
    || /NO.*(?:RESEARCH|QUEST)|(?:RESEARCH|QUEST).*(?:DONE|COMPLETE|NOT_FOUND|UNAVAILABLE)/i.test(text)
    || status === 404 || status === 409 || status === 410;
}

/** 只有这一种首次失败会在当前登录会话里按用户设置再试一次。 */
function isSpecialResearchRetryableInvalid(err, info) {
  return Number(err?.status) === 400
    && String(err?.code ?? '').toUpperCase() === 'VALIDATION'
    && /invalid research choice/i.test(String(info?.message ?? err?.message ?? ''));
}

function isSpecialResearchSessionSwitchLimit(err, info) {
  return /switching sessions too fast/i.test(
    `${err?.code ?? ''} ${info?.message ?? err?.message ?? ''}`,
  );
}

function isSpecialResearchExplicitlyComplete(err, info) {
  const text = `${err?.code ?? ''} ${info?.message ?? err?.message ?? ''}`;
  return /already|chosen|selected|completed|no .*research|no .*quest|quest .*unavailable/i.test(text)
    || Number(err?.status) === 409 || Number(err?.status) === 410;
}

/** 可中断等待：用户把等待设得较长时，点击停止仍能在1秒内接管。 */
async function waitSpecialResearchRetry(ms) {
  const deadline = Date.now() + Math.max(0, Number(ms) || 0);
  while (Date.now() < deadline) {
    abortIfStopping();
    await delay(Math.min(1_000, deadline - Date.now()));
  }
}

/**
 * 完整复刻站点 Player Profile 的数据准备路径：先把账号设为当前焦点，再强制
 * 同步 Inventory。网页是在 WebSocket focus 后收到 state_sync.inventory，扩展
 * 没有网页的 Store，所以用同站点 HTTP sync 端点取得完全相同的数据。
 */
async function syncSpecialResearchChoices(fleet, credId) {
  try {
    await deps.api.focus(credId);
    const inventory = await deps.api.syncInventory(credId);
    return { ...inspectSpecialResearchInventory(inventory), error: null };
  } catch (err) {
    const info = deps.classifyFailure(err);
    if (info.kind === 'auth') throw new AuthHalt(info.message);
    // 这是站点切换 Player Profile 的局部节流，不是维护/网络故障。交给本批短等待
    // 和回头补查，不能错误升级成整批固定 30 秒的 NET_BACKOFF。
    if (isSpecialResearchSessionSwitchLimit(err, info)) {
      return { choices: null, error: info.message, sessionSwitchLimited: true };
    }
    if (info.temporary === true || info.infra === true) throw err;
    return { choices: null, error: info.message };
  }
}

/**
 * 与网页手动操作一致：focus → Inventory state sync → 从真实 branches 选一个 →
 * 单次 POST。第一次点击选项只是网页本地确认态，不会发请求，所以扩展不做假
 * “双击”；全程也不调用 deactivate/activate。
 */
async function runSpecialResearch(fleet) {
  const cfg = fleet.cfg;
  const targets = fleet.batch.activated ?? [];
  const done = new Set(fleet.batch.specialResearchDone ?? []);
  const choices = { ...(fleet.batch.specialResearchChoices ?? {}) };
  const attempted = new Set(fleet.batch.specialResearchAttempted ?? []);
  const ledger = await readSpecialResearchLedger();
  let selected = 0;
  let skipped = 0;
  let deferred = 0;
  let originalFocusId = null;

  const persistBatch = async () => {
    const next = {
      ...fleet,
      batch: {
        ...fleet.batch,
        specialResearchDone: [...done],
        specialResearchChoices: { ...choices },
        specialResearchAttempted: [...attempted],
      },
    };
    if (!(await commitIfActive(fleet.id, next))) return false;
    fleet = next;
    return true;
  };

  // 不能在 activate 刚返回时立刻点研究。等待的是整批会话稳定，只发生一次，
  // 不是每个账号都额外睡 2 秒。
  const activatedAt = Number(fleet.batch.activatedAt);
  if (Number.isFinite(activatedAt)) {
    const remaining = SPECIAL_RESEARCH_READY_MS - (Date.now() - activatedAt);
    if (remaining > 0) await delay(remaining);
  }

  try {
    try {
      originalFocusId = Number((await deps.api.sessionStatus())?.focused_credential_id) || null;
    } catch {
      // 恢复焦点只是界面礼貌，不影响任务；读取失败不阻止主流程。
    }

    let pending = targets.filter((credId) => !done.has(credId));
    let sweepsRun = 0;
    for (let sweep = 1; sweep <= SPECIAL_RESEARCH_SWEEPS && pending.length; sweep += 1) {
      sweepsRun = sweep;
      if (sweep > 1) {
        await deps.log('info',
          `↻ Special Research：回头补查 ${pending.length} 个暂未选上的账号（第 ${sweep}/${SPECIAL_RESEARCH_SWEEPS} 轮），等待 ${formatSeconds(cfg.specialResearchRetryMs)}s`);
        await waitSpecialResearchRetry(cfg.specialResearchRetryMs);
      }
      const nextPending = [];
      let sawActionableResearch = false;
      let sawTransientFailure = false;
      let resolvedThisSweep = 0;

      for (let index = 0; index < pending.length; index += 1) {
        const credId = pending[index];
        if (done.has(credId)) continue;

        let synced = await syncSpecialResearchChoices(fleet, credId);
        if (synced.sessionSwitchLimited) {
          sawTransientFailure = true;
          await deps.log('warn',
            `↻ Special Research ${formatAccount(fleet, credId)}：切换账号过快；保持当前登录，等待 ${formatSeconds(cfg.specialResearchRetryMs)}s 后重试，不触发整批 30s 暂停`);
          await waitSpecialResearchRetry(cfg.specialResearchRetryMs);
          synced = await syncSpecialResearchChoices(fleet, credId);
        }
        let candidates = synced.choices;

        if (!candidates?.length) {
          // 请求结果未知后 Inventory 已没有分支，才可认为上一次请求其实落库了。
          const stored = choices[credId];
          const storedQuestId = typeof stored === 'object' ? String(stored?.questId ?? '') : '';
          if (attempted.has(credId) && storedQuestId && !synced.error) {
            done.add(credId);
            skipped += 1;
            resolvedThisSweep += 1;
            specialResearchLedgerAdd(ledger, storedQuestId, credId);
            await deps.log('info',
              `⏭ Special Research ${formatAccount(fleet, credId)}：上次请求结果未知，复查已无分支，按已完成继续`);
            if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
            try { await writeSpecialResearchLedger(ledger); } catch { /* 下次仍可由 Inventory 判定 */ }
          } else if (synced.explicitlyComplete) {
            done.add(credId);
            skipped += 1;
            resolvedThisSweep += 1;
            attempted.delete(credId);
            await deps.log('info',
              `⏭ Special Research ${formatAccount(fleet, credId)}：Inventory 已明确返回调查但没有待选分支，按已经选过/无需选择立即跳过`);
            if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
          } else {
            attempted.delete(credId);
            nextPending.push(credId);
            if (synced.sessionSwitchLimited || synced.error || synced.inventoryReady === false) {
              sawTransientFailure = true;
              await deps.log('warn', synced.sessionSwitchLimited
                ? `↻ Special Research ${formatAccount(fleet, credId)}：短等待后仍触发账号切换限速，先处理后面的账号，本批稍后回头补选`
                : `↻ Special Research ${formatAccount(fleet, credId)}：${synced.error ? `Inventory 暂时读取失败（${synced.error}）` : 'Inventory 尚未返回调查字段'}，先处理后面的账号，本批稍后回头补选`);
            }
            if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
          }
          if (cfg.specialResearchFocusGapMs > 0 && index < pending.length - 1) {
            await waitSpecialResearchRetry(cfg.specialResearchFocusGapMs);
          }
          continue;
        }

        sawActionableResearch = true;
        const remaining = [...new Map(candidates.map(row => [row.questId, row])).values()]
          .filter(row => !specialResearchLedgerHas(ledger, row.questId, credId));
        if (!remaining.length) {
          done.add(credId);
          skipped += 1;
          if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
          if (cfg.specialResearchFocusGapMs > 0 && index < pending.length - 1) {
            await waitSpecialResearchRetry(cfg.specialResearchFocusGapMs);
          }
          continue;
        }

        let accountPending = false;
        for (const candidate of remaining) {
        const choiceKey = `${credId}:${candidate.questId}`;
        const chooseActualBranch = () => {
          const stored = choices[choiceKey] ?? choices[credId];
          const storedQuestId = typeof stored === 'object' ? String(stored?.questId ?? '') : candidate.questId;
          const storedIndex = Number(typeof stored === 'object' ? stored?.choiceIndex : stored);
          const reusable = storedQuestId === candidate.questId
            && candidate.branches.some((branch) => branch.choiceIndex === storedIndex);
          const picked = reusable
            ? storedIndex
            : candidate.branches[Math.floor(Math.random() * candidate.branches.length)].choiceIndex;
          choices[choiceKey] = choices[credId] = { questId: candidate.questId, choiceIndex: picked };
          return picked;
        };
        let choice = chooseActualBranch();
        if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };

        const submitChoice = async () => {
          attempted.add(credId);
          if (!(await persistBatch())) return { kind: 'interrupted' };
          try {
            await deps.api.claimResearchStep(credId, candidate.questId, choice);
            return { kind: 'selected' };
          } catch (err) {
            const info = deps.classifyFailure(err);
            if (info.kind === 'auth') throw new AuthHalt(info.message);
            if (isSpecialResearchSessionSwitchLimit(err, info)) {
              return { kind: 'deferred', detail: info.message };
            }
            if (isSpecialResearchAlreadyHandled(err, info)) {
              return {
                kind: isSpecialResearchExplicitlyComplete(err, info) ? 'complete' : 'rejected',
                retryable: isSpecialResearchRetryableInvalid(err, info),
                detail: `${err?.status ?? '-'} ${err?.code ?? ''} ${info.message}`.trim(),
              };
            }
            return { kind: 'deferred', detail: info.message || String(err) };
          }
        };

        const outcome = await submitChoice();
        if (outcome.kind === 'interrupted') return { fleet, selected, skipped, deferred, interrupted: true };

        const chosen = outcome.kind === 'selected';
        const confirmed = chosen || outcome.kind === 'complete';
        if (confirmed) {
          resolvedThisSweep += 1;
          specialResearchLedgerAdd(ledger, candidate.questId, credId);
          if (chosen) {
            selected += 1;
            const branchPos = candidate.branches.findIndex((branch) => branch.choiceIndex === choice);
            const branchLabel = candidate.branches[branchPos]?.label;
            await deps.log('info',
              `✓ Special Research ${formatAccount(fleet, credId)}：${sweep > 1 ? '补查后' : '按网页流程'}随机分支 ${branchPos + 1}/${candidate.branches.length}${branchLabel ? `「${branchLabel}」` : ''} 已选择（quest=${candidate.questId}）`);
          } else {
            skipped += 1;
            await deps.log('info',
              `⏭ Special Research ${formatAccount(fleet, credId)}：服务端明确表示该研究已经选择完成，继续检查其他研究`);
          }
          if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
          try {
            await writeSpecialResearchLedger(ledger);
          } catch (err) {
            await deps.log('warn', `Special Research：完成账本保存失败：${err?.message ?? err}`);
          }
        } else {
          attempted.delete(credId);
          accountPending = true;
          sawTransientFailure = true;
          await deps.log('warn',
            `↻ Special Research ${formatAccount(fleet, credId)}：本次仍未选上，先继续后面的账号；本批稍后回头补选（${outcome.detail ?? '服务端暂不接受'}）`);
          if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
        }

        } // Every pending research for this account, not just the first.
        if (accountPending) nextPending.push(credId);
        else { done.add(credId); attempted.delete(credId); }
        if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };

        if (cfg.specialResearchFocusGapMs > 0 && index < pending.length - 1) {
          await waitSpecialResearchRetry(cfg.specialResearchFocusGapMs);
        }
      }

      // 整批都稳定返回 special_research: []，且没有任何账号出现分支或临时错误时，
      // 这是“整批已经选过/无需选择”的强信号。一轮即停，绝不机械再刷两轮。
      if (sweep === 1 && targets.length > 1 && nextPending.length
          && !sawActionableResearch && !sawTransientFailure) {
        for (const credId of nextPending) {
          done.add(credId);
          attempted.delete(credId);
        }
        skipped += nextPending.length;
        await deps.log('info',
          `⏭ Special Research：本批 ${nextPending.length} 个账号均稳定无待选分支，按已经选过/无需处理结束；不进行重复补查`);
        if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
        pending = [];
        break;
      }

      pending = nextPending;
      // 补查轮一个账号都没有恢复，继续第三轮只会重复相同请求；提前结束并留给
      // 下次轮换。只有本轮确实补成功了一部分，才值得再给剩余账号最后一次机会。
      if (sweep > 1 && pending.length && resolvedThisSweep === 0) {
        await deps.log('info',
          `⏭ Special Research：第 ${sweep} 轮补查没有新增成功，提前结束，不再机械补到 ${SPECIAL_RESEARCH_SWEEPS} 轮`);
        break;
      }
    }

    if (pending.length) {
      deferred = pending.length;
      for (const credId of pending) {
        done.add(credId); // 只结束当前批，绝不写入跨批完成账本。
        attempted.delete(credId);
      }
      await deps.log('warn',
        `⏭ Special Research：本批自适应检查 ${sweepsRun} 轮后仍有 ${pending.length} 个账号未选上，继续普通任务；未写永久完成记录，下次轮换会再试：${pending.map((credId) => formatAccount(fleet, credId)).join(', ')}`);
      if (!(await persistBatch())) return { fleet, selected, skipped, deferred, interrupted: true };
    }
  } finally {
    if (originalFocusId != null) {
      try {
        await deps.api.focus(originalFocusId);
      } catch {
        // 焦点恢复失败不影响账号、任务或清场。
      }
    }
  }

  if (selected || skipped || deferred) {
    await deps.log('info',
      `第 ${fleet.batchNo} 批 Special Research：成功选择 ${selected}，确认已完成 ${skipped}，待下次再试 ${deferred}`);
  }
  return { fleet, selected, skipped, deferred, interrupted: false };
}

/** Optional current-batch Candy stage. Each account gets a durable checkpoint. */
async function phaseCandy(fleet) {
  const cfg = fleet.cfg;
  const nextPhase = (effectiveCrewTaskTypes(cfg).length > 0 || cfg.anchorPlans.length > 0)
    && cfg.tether && fleet.batch.activated.length >= 2 ? 'tether' : 'dispatch';
  const done = new Set(fleet.batch.candyDone ?? []);
  const ids = fleet.batch.activated.filter(id => !done.has(id)).slice(0, cfg.candy.concurrency);
  if (!cfg.candy.enabled || !ids.length) {
    await transition(fleet.id, {...fleet, phase:nextPhase, state:'running', message:`第 ${fleet.batchNo} 批 Candy 阶段完成`});
    return;
  }
  const outcomes = await Promise.allSettled(ids.map(async cid => {
  abortIfStopping();
  const assertActive = async () => {
    abortIfStopping();
    const current = await loadFleet();
    if (!current || current.id !== fleet.id || TERMINAL.has(current.state) || current.phase !== 'candy') throw new StopRequested();
    if ((await keep.isKept(cid)) || cfg.anchorIds.includes(Number(cid))) throw new Error('保留账号/主副大号不参与自动 Candy');
  };
  let result;
  try {
    await assertActive();
    if (!deps.runBatchCandy) throw new Error('自动 Candy 执行模块未加载');
    const ref = accountRef(fleet, cid);
    const scope = `${fleet.symbiosis?.outerLoop ?? 0}:${fleet.symbiosis?.pageIndex ?? 0}:${fleet.loop}`;
    result = await deps.runBatchCandy({
      runId: fleet.id, scope, batchKey: `${scope}:${fleet.batchNo}`,
      credential: { id: cid, label: ref.label, auth_username: ref.username }, config: cfg.candy, assertActive,
    });
  } catch (error) {
    if (error instanceof StopRequested) throw error;
    // No mutation has to be replayed here: the Candy journal owns every debit.
    // Infrastructure/read failures use the existing freeze/backoff path.
    if (Number(error?.status) === 408) error.transport = true;
    const failure = deps.classifyFailure(error);
    if (failure.kind === 'auth') throw new AuthHalt(error);
    if (failure.infra || failure.temporary) throw error;
    result = { state: error.candyUncertain ? 'unknown' : 'skipped', reason: String(error?.message ?? error), actions: [] };
  }
  const names = { success: '成功', preview: '预览，未扣糖', skipped: '跳过', unknown: '结果未知，禁止自动重扣', rejected: '服务端拒绝' };
  const actions = (result.actions ?? []).map(a => `${a.itemId === 1302 ? 'XL' : '普通'} ${a.count} 个${a.name?' → '+a.name:''} [${names[a.state] ?? a.state}]${a.reason ? '：' + a.reason : ''}`).join('；');
  await deps.log(['unknown', 'rejected'].includes(result.state) ? 'warn' : 'info',
    `🍬 ${formatAccount(fleet, cid)}：${names[result.state] ?? result.state}${result.replaySkipped ? '（已记录，同批重试不重复消费）' : ''}`
    + (result.selected ? ` → ${result.selected.name}${result.selected.speciesId?' #'+result.selected.speciesId:''}；依据：${result.selected.reason}；` : '；')
    + (actions || result.reason || '无需使用'));
  if (result.reason && actions) await deps.log('warn', `🍬 ${formatAccount(fleet, cid)}：${result.reason}`);

    return result;
  }));
  // Wait for every in-flight account, then commit the whole completed set.
  // A failed reader cannot discard another account's completed debit.
  for (let i=0; i<outcomes.length; i++) if (outcomes[i].status === 'fulfilled') done.add(ids[i]);
  const next = {...fleet, batch:{...fleet.batch, candyDone:[...done]}, state:'running',
    message:`Candy ${cfg.candy.preview ? '预览' : '处理'} ${done.size}/${fleet.batch.activated.length} · 并发 ${cfg.candy.concurrency}`};
  if (!await commitIfActive(fleet.id, next)) return;
  const failure = outcomes.find(r => r.status === 'rejected');
  if (failure) throw failure.reason;
  const pause = outcomes.find(r => r.value.servicePause)?.value.servicePause;
  if (pause) {
    const error = new ApiError(pause.message, {status:pause.status});
    if (!pause.status || pause.status === 408) error.transport = true;
    throw error;
  }
  await chrome.alarms.create(FLEET_ALARM, {when:Date.now()+SAFETY_MS, persistAcrossSessions:true});
  if (done.size < fleet.batch.activated.length) {await delay(cfg.candy.gapMs); abortIfStopping();}
  await transition(fleet.id, {...next, phase:done.size >= fleet.batch.activated.length ? nextPhase : 'candy'});
}

/** Use the frozen leader; independent solo accounts never become followers. */
function healBatchKey(fleet) {
  return [fleet.id,fleet.batchNo,fleet.batch.activatedAt].join('/');
}
function batchHealthWanted(fleet,ending) {
  return !fleet.batch[ending?'endHealthDone':'prepHealthDone'] &&
    ((!ending && fleet.cfg.healBeforeTasks) || healRequest?.key===healBatchKey(fleet));
}
async function healFleetBatch(fleet,ids,status,ending=false) {
  if (!batchHealthWanted(fleet,ending)) return fleet;
  const key=healBatchKey(fleet), requested=healRequest?.key===key;
  const tasks=await deps.api.listTasks(), sessions=new Map((status?.sessions??[]).map(s=>[Number(s.credential_id),s]));
  const outcomes=await Promise.allSettled([...new Set(ids)].map(async cid=>{
    abortIfStopping();
    const problem=healthSessionProblem(sessions.get(Number(cid)),tasks,cid);
    if(problem) return {state:'skipped',reason:problem};
    return runHealth({api:deps.api,storage:chrome.storage.local,cid,token:key+(ending?'/end':'/prep'),write:true,check:abortIfStopping});
  }));
  const issues=outcomes.flatMap((r,i)=>r.status==='rejected'||r.value.state!=='success'?[formatAccount(fleet,ids[i])+' '+(r.reason?.message??r.value?.reason)]:[]);
  const healed=outcomes.reduce((n,r)=>n+(r.value?.healed||0),0);
  await deps.log(issues.length?'warn':'info','本批回血 · '+outcomes.length+' 个账号 · 已恢复 '+healed+' 只'+(issues.length?' · '+issues.join('；'):''));
  abortIfStopping();
  fleet={...fleet,batch:{...fleet.batch,[ending?'endHealthDone':'prepHealthDone']:true}};
  if (!await commitIfActive(fleet.id,fleet)) throw new StopRequested();
  if(requested && healRequest?.key===key) { await chrome.storage.local.remove(FLEET_KEY+'_heal_request'); healRequest=null; }
  return fleet;
}
async function runFleetCoordinates(fleet,order,beforeTether) {
  const cfg=fleet.cfg;
  const parallel=beforeTether?order.length:Math.max(1,Math.min(cfg.coordConcurrency,order.length));
  // Account-specific teleport requests run concurrently across accounts.
  // Exact completed indices survive out-of-order finishes and worker restarts.
  if (cfg.coordEnabled && cfg.coordPoints.length) {
    const pts = cfg.coordPoints;
    // 编排出完整行程：[{credId, pointIndex}]
    let stops = [];
    if (cfg.coordMode === 'tour') {
      if (cfg.coordOrder === 'by_point') {
        for (let pi = 0; pi < pts.length; pi += 1) for (const id of order) stops.push({ id, pi });
      } else {
        for (const id of order) for (let pi = 0; pi < pts.length; pi += 1) stops.push({ id, pi });
      }
    } else {
      // 单点模式：本批所有号飞同一个点
      const pi = cfg.coordMode === 'fixed' ? 0
        : cfg.coordMode === 'per_loop' ? (fleet.loop % pts.length)
          : ((cfg.coordCursor ?? 0) % pts.length);
      stops = order.map((id) => ({ id, pi }));
    }

    const completed = fleet.batch.coordCompleted ?? Array.from({length:Number(fleet.batch.coordDone)||0}, (_,i)=>i);
    const doneCount = completed.length;
    if (doneCount < stops.length) {
      const totalMs = (stops.length - doneCount) * (cfg.coordDwellMs + 800) / parallel;
      await deps.log('info', `📍 坐标轮换开始：${stops.length} 站（${order.length} 个号 × ${cfg.coordMode === 'tour' ? pts.length + ' 个点' : '1 个点'}），并发 ${parallel} 个账号，每站停留 ${(cfg.coordDwellMs / 1000).toFixed(1)}s，预计 ${Math.ceil(totalMs / 60_000)} 分钟`);

      let failed = 0;
      await runCoordinateStops({stops, concurrency:parallel, byPoint:cfg.coordOrder==='by_point', completed,
        check:abortIfStopping, run:async ({id,pi},i) => {
        const pt = pts[pi];
        const label = pt.name || `${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}`;
        try {
          await deps.api.teleport(id, pt.lat, pt.lon, cfg.coordScan);
          await deps.log('info', `📍 [${i + 1}/${stops.length}] ${formatAccount(fleet, id)} → 「${label}」，停留 ${(cfg.coordDwellMs / 1000).toFixed(1)}s`);
        } catch (err) {
          // 登录态失效不能当成"这个号飞不了"——必须整体停下，否则会把全部行程走完再报错
          if (deps.classifyFailure(err).kind === 'auth') throw new AuthHalt(err);
          failed += 1;
          await deps.log('warn', `✗ [${i + 1}/${stops.length}] ${formatAccount(fleet, id)} 飞往「${label}」失败：${err?.message ?? err}`);
          if (beforeTether) throw err;
          if (cfg.coordResearcher) return;
        }
        if (cfg.coordResearcher) {
          abortIfStopping();
          const task = await deps.api.createTask(id, 'researcher');
          if (!task?.id) throw new Error('Researcher 启动未返回任务编号，停止巡游');
          try {
            await deps.log('info', `📍 ${formatAccount(fleet, id)} · ${label}：Researcher 已启动 #${task.id}`);
            await delay(cfg.coordDwellMs);
          } finally {
            try { await deps.api.stopTask(task.id); }
            catch (error) { if (error?.status !== 404) throw error; }
          }
        } else {
          await delay(cfg.coordDwellMs);
        }
        abortIfStopping(); // 9 分钟的巡游，必须每站都能被打断

        }, checkpoint:async indices => {
          fleet = {...fleet, batch:{...fleet.batch, coordCompleted:indices, coordDone:indices.length}};
          if (!await commitIfActive(fleet.id, fleet)) throw new StopRequested();
          await chrome.alarms.create(FLEET_ALARM, {
            when:Date.now()+Math.max(SAFETY_MS,cfg.coordDwellMs+30_000), persistAcrossSessions:true,
          });
        }
      });

      if (failed) {
        const reason = `坐标轮换有 ${failed}/${stops.length} 站失败`;
        await deps.log('warn', `✗ ${reason}`);
        if (cfg.strictBatch) { await failCurrentBatch(fleet, reason); return null; }
      } else {
        await deps.log('info', `✓ 坐标轮换完成：${stops.length} 站全部到位`);
      }

    }
    fleet = {...fleet, cfg: cfg.coordMode === 'per_batch' ? {...cfg,coordCursor:((cfg.coordCursor ?? 0)+1)%pts.length} : cfg,
      batch:{...fleet.batch,coordsFinished:true}};
    if (!await commitIfActive(fleet.id,fleet)) return null;
  }
  return fleet;
}

async function phaseTether(fleet) {
  const cfg = fleet.cfg;
  const activated = fleet.batch.activated;
  let status = await deps.api.sessionStatus();
  const sessions = new Map((status?.sessions ?? []).map((s) => [Number(s.credential_id), s]));

  // connect 已经选好并冻结车头，这里必须沿用，保证 onboarding 推送和真实编队一致。
  // 只在旧断点没有 leaderId 时兼容性补选一次。
  const frozenLeader = activated.includes(fleet.batch.leaderId) ? fleet.batch.leaderId : null;
  const solo = new Set(fleet.batch.soloIds ?? soloIdsOfBatch(cfg, activated));
  const picked = frozenLeader != null
    ? { leaderId: frozenLeader, best: cooldownRemaining(sessions.get(frozenLeader)) }
    : chooseLeader(activated, sessions, [...solo]);
  const { leaderId, best } = picked;

  // 独立小号不跟随任何人 —— 它自己一个人跑。
  const followers = activated.filter((id) => id !== leaderId && !solo.has(id));
  if (solo.size) {
    await deps.log('info', `编队：跳过 ${solo.size} 个独立小号（它们不跟车，自己跑）`);
  }
  const members=[...new Set([...activated,...cfg.anchorIds])];
  if (cfg.coordEnabled && !fleet.batch.coordsFinished) {
    if (members.some(id=>!sessions.has(Number(id)) || Number(sessions.get(Number(id)).tethered_to)>0 ||
        Number(sessions.get(Number(id)).leader_credential_id)>0)) {
      await failCurrentBatch(fleet,'编队前飞坐标需要账号在线并已解队'); return;
    }
    fleet=await runFleetCoordinates(fleet,members,true);
    if (!fleet) return;
    if (batchHealthWanted(fleet,false)) status=await deps.api.sessionStatus();
  }
  fleet=await healFleetBatch(fleet,members,status);
  abortIfStopping();
  const confirmed = new Set();
  let missing = followers.slice();

  for (let attempt = 1; attempt <= cfg.tetherAttempts && missing.length; attempt += 1) {
    const results = await mapConcurrent(missing, missing.length, (fid) => deps.api.tether(leaderId, fid));
    throwIfAuth(results);
    for (let i = 0; i < results.length; i += 1) {
      if (!results[i].ok) {
        await deps.log('warn', `✗ Tether 提交失败 ${attempt}/${cfg.tetherAttempts} [${formatAccount(fleet, missing[i])} → ${formatAccount(fleet, leaderId)}]：${results[i].error?.message ?? results[i].error}`);
      }
    }

    // API 返回成功只说明指令被接受；必须重新查询服务端 tethered_to 才算真正完成。
    await delay(800);
    status = await deps.api.sessionStatus();
    const byId = new Map((status?.sessions ?? []).map((s) => [Number(s.credential_id), s]));
    for (const fid of followers) {
      if (Number(byId.get(fid)?.tethered_to) === Number(leaderId)) confirmed.add(fid);
    }
    missing = followers.filter((id) => !confirmed.has(id));
    if (missing.length && attempt < cfg.tetherAttempts) {
      await deps.log('warn', `↻ Tether 复核 ${attempt}/${cfg.tetherAttempts}：仍缺 ${missing.length}/${followers.length}，重试缺失账号`);
      await delay(1_500);
    }
  }

  const tethered = [...confirmed];
  if (cfg.strictBatch && tethered.length !== followers.length) {
    await failCurrentBatch({
      ...fleet,
      batch: { ...fleet.batch, leaderId, tethered },
    }, `Tether 应完成 ${followers.length} 个，服务端仅确认 ${tethered.length} 个；缺少：${formatAccounts(fleet, missing)}`);
    return;
  }

  const next = {
    ...fleet,
    batch: { ...fleet.batch, leaderId, tethered },
    phase: 'dispatch',
    message: `车头 ${formatAccount(fleet, leaderId)}，编队 ${tethered.length}/${followers.length}`,
  };
  await deps.log('info', `第 ${fleet.batchNo} 批编队完成并通过服务端复核：车头 ${formatAccount(fleet, leaderId)}（冷却 ${Math.ceil(best / 1000)}s），跟随 ${tethered.length}/${followers.length}：${formatAccounts(fleet, tethered)}`);
  await transition(fleet.id, next);
}

/**
 * dispatch：目标号 × taskTypes 逐个 POST。每发一单落一次盘（dispatchedIds 记账），
 * SW 猝死重入时跳过已尝试的组合，绝不重复建任务。
 */
/**
 * 集章的 config 只能**按号现算**：每个号的集章进度是各自独立的（实测同一活动
 * A 号 stamped 4/4、B 号 0/4），而且榜单每周会新增活动。
 * 与其让用户选死一个 rally_id（榜单一变就得手动改一遍），不如每次派发前拉一次该号的
 * 列表挑一个没做完的 —— 新活动一出现就自动被接上，用户什么都不用动。
 *
 * @returns {{config?:object, pick?:object, done?:true, error?:string}}
 */
async function resolveStampConfig(credId, cfg, deadline = Infinity, excluded = []) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (Date.now() >= deadline) return { error: '达到集章 Timer 上限' };
      const list = await deps.api.listStampRallies(credId, { timeoutMs: Math.max(1, Math.min(10000, deadline - Date.now())) });
      const decision=chooseStampRally(list, cfg, { excluded });
      if(decision.temporary && decision.unavailable && attempt<2){await delay(1000*(attempt+1));abortIfStopping();continue;}
      return decision;
    } catch (err) {
      const info = deps.classifyFailure(err);
      if (info.kind === 'auth') throw new AuthHalt(err);
      if (attempt === 2) { if(info.temporary){err.recoveryTemporary=true;throw err;} return { temporary: true, error: `拉集章列表失败（已重查 3 次）：${err?.message ?? err}` }; }
      abortIfStopping();
      await delay(1000 * (attempt + 1));
    }
  }
}

async function skipStampAssignment(fleet, key, message) {
  await deps.log('info', message);
  const batch = { ...fleet.batch, dispatchedIds: [...fleet.batch.dispatchedIds, key],
    stampNoWork: [...(fleet.batch.stampNoWork ?? []), key] };
  const next = { ...fleet, batch };
  if (!(await commitIfActive(next.id, next))) throw new StopRequested();
  return next;
}

async function recordStampIssue(fleet, cid, reason, rallyId = '', exhausted = false, options = {}) {
  const owner = Number(options.owner ?? cid), old = fleet.batch.stampDeferred?.[owner]?.[rallyId];
  const retryable = options.temporary && !!rallyId && !exhausted;
  const attempts = (old?.attempts ?? 0) + 1;
  const pending = retryable && attempts <= STAMP_RETRY_LIMIT;
  const issue = { cid: owner, rallyId: String(rallyId), reason: String(reason), at: Date.now(),
    status: pending ? 'pending' : 'failed', members: [...new Set([cid,...(options.members ?? [])].map(Number))] };
  const previous = (fleet.batch.stampIssues ?? []).find(i => i.cid === owner && i.rallyId === issue.rallyId && i.status !== 'resolved');
  const duplicate = previous && previous.reason === issue.reason && previous.status === issue.status;
  if (previous) issue.members = [...new Set([...(previous.members ?? [previous.cid]), ...issue.members])];
  cid = owner;
  const excluded = [...new Set([...(fleet.batch.stampExcluded?.[cid] ?? []), ...(rallyId ? [String(rallyId)] : [])])];
  fleet = { ...fleet, batch: { ...fleet.batch,
    stampIssues: [...(fleet.batch.stampIssues ?? []).filter(i => i !== previous), issue],
    stampExcluded: { ...(fleet.batch.stampExcluded ?? {}), [cid]: excluded },
    stampDeferred: rallyId ? { ...fleet.batch.stampDeferred, [owner]: { ...fleet.batch.stampDeferred?.[owner],
      [rallyId]: { attempts, retryAt: pending ? Date.now() + STAMP_RETRY_MS : null, reason: String(reason) } } } : fleet.batch.stampDeferred,
    stampDone: exhausted ? [...new Set([...(fleet.batch.stampDone ?? []), Number(cid)])] : fleet.batch.stampDone,
  } };
  if (!(await commitIfActive(fleet.id, fleet))) { abortIfStopping(); return fleet; }
  if (!duplicate) {
    const text = `${formatAccount(fleet, cid)}${rallyId ? ` · 活动 ${rallyId}` : ''}：${reason}${issue.members.length > 1 ? `；涉及 ${issue.members.length} 个本组账号` : ''}`;
    const action = pending ? `暂时不可用，30 秒后开始后台分批复查；恢复后在下一次活动切换时优先补做（${attempts}/${STAMP_RETRY_LIMIT}）`
      : exhausted ? '本账号集章已跳过，其他任务继续' : `本组跳过该活动${retryable ? '（复查次数已用完）' : ''}；仅影响该活动，当前其他活动继续运行`;
    await deps.log(pending ? 'warn' : 'error', `集章${pending ? '待复查' : '异常'}：${text}；${action}`);
    if (!pending) deps.pushSummary?.('warn', `第 ${fleet.batchNo} 批集章异常`, `${text}；${action}`);
  }
  return fleet;
}

const unresolvedStampIssues = fleet => (fleet.batch.stampIssues ?? []).filter(i => i.status !== 'resolved');
const stampIssuesText = fleet => unresolvedStampIssues(fleet).map(i => `${formatAccount(fleet, i.cid)} · ${i.rallyId || '集章列表'}：${i.reason}`).join('；');

function stampOwner(fleet, cid) {
  const leader = Number(fleet.batch.leaderId), policy = fleet.batch.stampPolicies?.[leader];
  return fleet.cfg.tether && policy?.stampAuto && !policy.stampRallyId && policy.stampScope === 'all'
    && [leader,...(fleet.batch.stampBoundary?.followers ?? [])].map(Number).includes(Number(cid)) ? leader : Number(cid);
}

function observeStamp(fleet, cid, task, fields) {
  const previous = fleet.batch.stampRows?.[cid];
  const row = { ...(previous?.taskId === String(task.id) ? previous : {}), cid:Number(cid), taskId:String(task.id), ...fields, checkedAt:Date.now() };
  return { ...fleet, batch:{...fleet.batch,stampRows:{...fleet.batch.stampRows,[cid]:row}} };
}

async function confirmStampGoal(fleet, cid, task, identity, policy, deadline) {
  const key = `${task.id}:${cid}:${identity.rallyId}`;
  if (!identity.rallyId) {
    return { fleet:observeStamp(fleet,cid,task,{state:'unknown',reason:'缺少本任务活动 ID，等待身份复核'}),
      decision:{error:'缺少本任务活动 ID，无法安全判断或切换活动'}, waiting:true };
  }
  const decision = await resolveStampConfig(cid,{...policy,stampRallyId:identity.rallyId},deadline);
  const terminal = TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase());
  const uncertain = decision.temporary || terminal && !decision.done && !decision.expired;
  const checks = uncertain ? (fleet.batch.stampGoalChecks?.[key] ?? 0) + 1 : 0;
  fleet = { ...fleet,batch:{...fleet.batch,stampGoalChecks:{...fleet.batch.stampGoalChecks,[key]:checks}} };
  fleet = observeStamp(fleet,cid,task,{rallyId:identity.rallyId,name:identity.name || decision.pick?.name || identity.rallyId,
    state:decision.done?'done':uncertain?'unknown':decision.error?'error':'active',
    reason:decision.error || decision.goal?.label || (decision.done?'本活动目标已完成':'进度待复核')});
  return { fleet,decision,waiting:!!uncertain && checks < STAMP_RECHECKS };
}

// Read-only probes run even while a different activity is running. Each tick has
// a shared request/time budget; they never stop or create tasks or extend Timer.
async function probeDeferredStamps(fleet, deadline) {
  let reads=0;
  for(const [owner, entries] of Object.entries(fleet.batch.stampDeferred??{})) {
    const cid=Number(owner),policy=fleet.batch.stampPolicies?.[cid]??fleet.cfg;
    for(const [id,row] of Object.entries(entries)) {
      if(row.retryAt==null||row.retryAt>Date.now())continue;
      const issue=(fleet.batch.stampIssues??[]).find(i=>i.cid===cid&&i.rallyId===id&&i.status==='pending');
      const members=[...new Set([cid,...(issue?.members??[])])];
      let cursor=row.probeCursor??0,allDone=row.probeAllDone??true;
      while(cursor<members.length&&reads<2&&Date.now()<deadline) {
        abortIfStopping();reads++;
        let decision;
        try {
          const list=await deps.api.listStampRallies(members[cursor],{timeoutMs:Math.max(1,Math.min(4000,deadline-Date.now()))});
          decision=chooseStampRally(list,{...policy,stampRallyId:id});
        } catch(error) {
          if(deps.classifyFailure(error).kind==='auth')throw new AuthHalt(error);
          decision={error:String(error.message??error),temporary:true};
        }
        if(decision.error) {
          fleet=await recordStampIssue(fleet,cid,`后台复查 ${formatAccount(fleet,members[cursor])}：${decision.error}`,id,false,{temporary:decision.temporary,members});
          cursor=-1;break;
        }
        allDone=allDone&&!!decision.done;cursor++;
      }
      if(cursor>=0) {
        const complete=cursor===members.length;
        fleet={...fleet,batch:{...fleet.batch,stampDeferred:{...fleet.batch.stampDeferred,[cid]:{...fleet.batch.stampDeferred[cid],
          [id]:{...row,probeCursor:cursor,probeAllDone:allDone,checkedAt:Date.now(),retryAt:complete?null:row.retryAt,ready:complete&&!allDone}}}}};
        if(complete) {
          if(allDone)fleet=settleStampIssue(fleet,cid,id);
          await deps.log('info',`集章复查恢复：${formatAccount(fleet,cid)} · 活动 ${id}；${allDone?'已确认目标完成':'本组列表已恢复，当前任务继续；下次切换优先补做'}`);
        }
      }
      if(!(await commitIfActive(fleet.id,fleet))) {abortIfStopping();return fleet;}
      if(reads>=2||Date.now()>=deadline)return fleet;
    }
  }
  return fleet;
}

async function resolveStampNext(fleet,cid,policy,deadline) {
  // Recovered activities precede untried activities, but only after the current
  // task and its owned followers have reached a confirmed safe boundary.
  for(const [id,row] of Object.entries(fleet.batch.stampDeferred?.[cid]??{})) {
    if(!row.ready)continue;
    const decision=await resolveStampConfig(cid,{...policy,stampRallyId:id},deadline);
    if(decision.done){fleet=settleStampIssue(fleet,cid,id);continue;}
    if(decision.error){fleet=await recordStampIssue(fleet,cid,decision.error,id,false,{temporary:decision.temporary});continue;}
    fleet={...fleet,batch:{...fleet.batch,
      stampExcluded:{...fleet.batch.stampExcluded,[cid]:(fleet.batch.stampExcluded?.[cid]??[]).filter(v=>v!==id)},
      stampDeferred:{...fleet.batch.stampDeferred,[cid]:{...fleet.batch.stampDeferred[cid],[id]:{...row,ready:false,retryAt:null}}}}};
    if(!(await commitIfActive(fleet.id,fleet)))return {fleet,picked:{waiting:true}};
    return {fleet,picked:decision};
  }
  const picked=await resolveStampConfig(cid,policy,deadline,fleet.batch.stampExcluded?.[cid]??[]);
  const waiting=Object.values(fleet.batch.stampDeferred?.[cid]??{}).some(r=>r.retryAt!=null);
  return {fleet,picked:picked.done&&waiting?{waiting:true}:picked};
}

function settleStampIssue(fleet,cid,rallyId) {
  return {...fleet,batch:{...fleet.batch,stampIssues:(fleet.batch.stampIssues ?? []).map(i=>i.cid===Number(cid)&&i.rallyId===rallyId?{...i,status:'resolved'}:i),
    stampDeferred:{...fleet.batch.stampDeferred,[cid]:{...fleet.batch.stampDeferred?.[cid],[rallyId]:{...fleet.batch.stampDeferred?.[cid]?.[rallyId],retryAt:null,ready:false}}}}};
}

async function stopStampTask(fleet,task) {
  // A 404 here describes this STOP request, not a failed status read. A later
  // fresh task list must confirm absence/terminal state before any new POST.
  fleet={...fleet,batch:{...fleet.batch,stampStopIntents:{...fleet.batch.stampStopIntents,[String(task.id)]:Date.now()}}};
  if (!(await commitIfActive(fleet.id,fleet))) throw new StopRequested();
  try {await deps.api.stopTask(task.id);} catch(error) {
    if (!/task not found or already completed/i.test(error?.message ?? '')) throw error;
    await deps.log('info',`集章停止请求：任务 ${task.id} 已结束或记录已移除，等待下一次列表复核`);
  }
  return fleet;
}

/**
 * POST 成功只代表服务器接收了请求，不代表任务已经出现在任务表。
 * 严格模式下必须再读回确认；否则某一项没真正启动时，旧逻辑仍会把整批判成功。
 */
// Persist before POST. After a renderer dies, reconcile a unique server record instead of replaying.
async function createJournaledTask(fleet,cid,type,config,key,stampPick=null) {
  abortIfStopping();
  if(deps.captureCollectionAudit)try{await deps.captureCollectionAudit(fleet,cid,'before',{shouldCancel:()=>stopRequested});}catch(error){await deps.log('warn','任务前对账读取失败：'+error.message);}
  abortIfStopping();
  const intent=fleet.batch.taskIntents?.[key];
  if(intent){
    const tasks=await deps.api.listTasks();
    if(!Array.isArray(tasks)){const e=Error('任务派发复核列表无效');e.recoveryTemporary=true;throw e;}
    const matches=tasks.filter(t=>Number(t.credential_id)===Number(cid)&&(t.type??t.task_type)===type
      &&(intent.taskId!=null?String(t.id)===String(intent.taskId):!intent.baseline.includes(String(t.id))
        && (!intent.config?.rally_id||String(t.config?.rally_id??'')===String(intent.config.rally_id))));
    if(matches.length===1)return {fleet,task:matches[0]};
    const error=Error(`派发结果待复核：${formatAccount(fleet,cid)} · ${type}；匹配 ${matches.length} 条，不重复提交`);
    error.recoveryTemporary=true;error.unknownSince=intent.at;throw error;
  }
  const baseline=await deps.api.listTasks();
  if(!Array.isArray(baseline)){const e=Error('无法建立派发前任务边界');e.recoveryTemporary=true;throw e;}
  if(relayClosed(fleet))throw new RelayBoundary();
  const journal = { at: Date.now(), cid, type, config, baseline: baseline.map(t=>String(t.id)) };
  if (stampPick) {
    const { id, name, stamped, rewards_claimed, rewards_possible } = stampPick;
    journal.stampPick = { id, name, stamped, rewards_claimed, rewards_possible };
  }
  fleet={...fleet,batch:{...fleet.batch,taskIntents:{...fleet.batch.taskIntents,[key]:journal}}};
  if(!(await commitIfActive(fleet.id,fleet)))throw new StopRequested();
  try{
    const options = type === 'stamp_rally' ? stampSendOptions(fleet) : undefined;
    if (options && config == null) {
      options.onStampConfig = async resolved => {
        options.beforeSend();
        if (fleet.batch.taskIntents[key].config?.rally_id === resolved.rally_id) return;
        const item = { ...fleet.batch.taskIntents[key], config: resolved };
        fleet = { ...fleet, batch: { ...fleet.batch, taskIntents: { ...fleet.batch.taskIntents, [key]: item } } };
        if (!(await commitIfActive(fleet.id, fleet))) throw new StopRequested();
      };
    }
    const task=await deps.api.createTaskEnsured(cid,type,config,options);
    if(task?.id!=null){fleet={...fleet,batch:{...fleet.batch,taskIntents:{...fleet.batch.taskIntents,[key]:{...fleet.batch.taskIntents[key],taskId:task.id}}}};if(!(await commitIfActive(fleet.id,fleet)))throw new StopRequested();}
    return {fleet,task};
  }catch(error){
    if(error instanceof StopRequested)throw error;
    const info=deps.classifyFailure(error);
    if (!error.stampNotSent && (info.temporary || info.kind === 'auth' || error.transport)) {
      error.recoveryTemporary = true; throw error;
    }
    // A failed read-only preflight or an explicit rejection cannot have created a task.
    const intents={...fleet.batch.taskIntents};delete intents[key];
    await commitIfActive(fleet.id,{...fleet,batch:{...fleet.batch,taskIntents:intents}});
    throw error;
  }
}

async function confirmTaskStarted(credId, taskType, taskId, sinceTaskIds = null) {
  for (let poll = 1; poll <= 3; poll++) {
    try {
      const tasks = (await deps.api.listTasks()) ?? [];
      const hit = tasks.find((task) => {
        // 有 taskId 就只认 taskId —— 这是唯一无歧义的判据
        if (taskId != null) return String(task.id) === String(taskId);
        // 没拿到 taskId 时才退化成模糊匹配，但必须排除派发前就已存在的任务，
        // 否则上一批遗留的同类型任务会被误认成"确认成功"，在严格模式下掩盖真实失败。
        if (sinceTaskIds && sinceTaskIds.has(String(task.id))) return false;
        return Number(task.credential_id) === Number(credId)
          && String(task.type ?? task.task_type) === String(taskType)
          && !TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase());
      });
      if (hit) return hit;
    } catch (err) {
      const info = deps.classifyFailure(err);
      if (info.kind === 'auth') throw new AuthHalt(info.message);
      if (poll === 3) await deps.log('warn', `任务读回确认失败 ${taskType} → ${credId}：${info.message}`);
    }
    if (poll < 3) await delay(800 * poll);
  }
  return null;
}

/**
 * 按**本页指定的预设配置页**解析任务配置。
 *
 * 共生每页可以选不同的配置页；不选就退回当前全局生效的那套（旧行为不变）。
 * 这样两页各用一套预设终于能同时生效 —— 之前"载入配置页"是覆盖语义，
 * 载入第 2 页就把第 1 页的冲掉了。
 */
async function resolveWithPage(cfg, credIds, taskType, opts) {
  let rows;
  if(opts?.presetId&&cfg.pinnedPresets){
    const saved=cfg.pinnedPresets[opts.presetId];
    if(saved?.taskType!==taskType)throw Error('方案版本缺少 '+taskType+' 的预设');
    rows=credIds.map(id=>({id,config:structuredClone(saved.config)}));
  }else rows=await presets.resolveFromPage(opts?.config != null ? '' : cfg?.presetPageId || '', credIds, taskType, opts);
  if(!cfg.relayCoordinates)return rows;
  let stored;
  for(const row of rows){
    if(row.config==null){stored??=await deps.api.listConfigs(credIds[0]);const found=stored?.find(c=>c.task_type===taskType);if(found?.config==null)throw Error('地区坐标替换无法读取 '+taskType+' 的配置，请在方案中指定已有预设');row.config=found.config;}
    row.config=relayCoordinate(row.config,cfg.relayCoordinates);
  }
  return rows;
}

async function phaseDispatch(fleet) {
  const cfg = fleet.cfg;
  if (cfg.anchorIds.length) {
    const ensure = async () => ensureInteractionOnline(fleet, await deps.api.sessionStatus());
    if (!(await (deps.withSession ? deps.withSession(ensure) : ensure()))) return;
  }
  if (!fleet.batch.tethered?.length && batchHealthWanted(fleet,false)) {
    fleet=await healFleetBatch(fleet,[...new Set([...fleet.batch.activated,...cfg.anchorIds])],await deps.api.sessionStatus());
  }
  const battle = normalizeBattleFinish(cfg.battleFinish); // pre-v1.11.8 checkpoints keep Timer behavior
  // 独立小号：不跟车，所以车头模式下也要单独派任务给它们。
  // 而且要**最后启动** —— 你要的顺序是"先开 19 那波，再开独立那个"。
  const soloSet = new Set(fleet.batch.soloIds ?? []);
  const soloCrew = fleet.batch.activated.filter((id) => soloSet.has(id));
  const normal = fleet.batch.activated.filter((id) => !soloSet.has(id));
  const crew = cfg.tether && fleet.batch.leaderId != null
    ? [fleet.batch.leaderId]      // 车头模式：只有车头需要派，跟随者自动继承
    : normal;                     // 非车头模式：普通小号逐个派
  // 打团编队的启动顺序是硬要求（实测见 SPEC §10）：车头先起，大号随后**倒序**（大号2 → 大号1）。
  // 收队时反过来（大号1 → 大号2 → 车头），见 runTeardown。anchorIds 为空时退化成原来的行为。
  // 启动顺序：普通小号（车头）→ 副大号 → 主大号 → **独立小号最后**
  const effectFollowers = cfg.tether && cfg.taskTypes.includes('adventure_effect') ? normal.filter(id=>id!==fleet.batch.leaderId) : [];
  const order = [...crew, ...[...cfg.anchorIds].reverse(), ...soloCrew];
  // ——— 互动模式：主大号、副大号、小号各自使用自己的任务清单和配置 ———
  // anchorPlans 为空 = 所有大号沿用小号任务（旧配置行为不变）。
  const planById = new Map(cfg.anchorPlans.map((plan) => [plan.credentialId, plan]));
  const leaderActive = leaderPlanActive(cfg) && fleet.batch.leaderId != null;
  const isLeader = (credId) => leaderActive && Number(credId) === Number(fleet.batch.leaderId);
  const isSolo = (credId) => soloSet.has(Number(credId));
  const typesFor = (credId) => effectFollowers.includes(credId) ? ['adventure_effect'] : planById.get(credId)?.taskTypes
    ?? (isSolo(credId) ? soloTypesOf(cfg)
      : (isLeader(credId) ? cfg.leaderTaskTypes : cfg.taskTypes));
  const hasPlannedTasks = effectFollowers.length>0 || order.some((id) => typesFor(id).length > 0);

  const sourceForPlan = (plan) => plan.configSource === 'inherit' ? cfg.configSource : plan.configSource;
  const leaderSource = cfg.leaderConfigSource === 'inherit' ? cfg.configSource : cfg.leaderConfigSource;
  const leaderPresetIds = cfg.leaderConfigSource === 'inherit' ? cfg.presetIds : cfg.leaderPresetIds;
  const soloSource = cfg.soloConfigSource === 'inherit' ? cfg.configSource : cfg.soloConfigSource;
  const soloPresetIds = cfg.soloConfigSource === 'inherit' ? cfg.presetIds : cfg.soloPresetIds;
  // 先按"角色 + taskType"批量解析配置（resolveDispatchItems 每次都要读 storage，
  // 别放进双重循环里逐个调），再按"号 → 任务"的顺序真正派发。
  const configOf = new Map();
  const independentStampKeys = new Set();
  const crewIds = [...order,...effectFollowers].filter((id) => !planById.has(id) && !isLeader(id) && !isSolo(id));

  const optsFor = (source, presetIds, taskType, bundleConfigs = null) => {
    if (source === 'bundle') return { config: bundleConfigs?.[taskType] ?? null, useAssignments: false };
    if (source === 'preset') {
      const presetId = presetIds?.[taskType];
      if (!presetId) throw new Error(`任务「${TASK_LABELS[taskType] ?? taskType}」没有选择预设`);
      // 只把 presetId 交给 resolveFromPage：有配置页就从该页解析，没有才读当前全局库。
      // 找不到时会明确报错，绝不再静默派一个 null 配置。
      return { presetId, useAssignments: false };
    }
    return source === 'assigned' ? {} : { useAssignments: false };
  };

  for (const taskType of cfg.taskTypes) {
    if (!crewIds.length) break;
    for (const it of await resolveWithPage(cfg, crewIds, taskType, optsFor(cfg.configSource, cfg.presetIds, taskType, cfg.bundleConfigs))) {
      configOf.set(`${it.id}:${taskType}`, it.config ?? null);
    }
  }
  // 独立小号：用自己那套来源和预设解析
  if (soloCrew.length) {
    for (const taskType of soloTypesOf(cfg)) {
      const opts = optsFor(soloSource, soloPresetIds, taskType, cfg.soloConfigSource === 'inherit' ? cfg.bundleConfigs : cfg.soloBundleConfigs);
      for (const it of await resolveWithPage(cfg, soloCrew, taskType, opts)) {
        configOf.set(`${it.id}:${taskType}`, it.config ?? null);
        if (cfg.soloConfigSource !== 'inherit' && (cfg.soloConfigSource === 'server' || it.config?.rally_id)) independentStampKeys.add(`${it.id}:${taskType}`);
      }
    }
    await deps.log('info',
      `小号互动模式：独立小号 ${formatAccounts(fleet, soloCrew)} 跑 [${soloTypesOf(cfg).map((t) => TASK_LABELS[t] ?? t).join(' → ')}]`
      + `，在其余小号之后启动`);
  }

  // 车头独立方案和主/副大号独立方案走同一套来源解析：可以使用 Bundle、指定预设、
  // 按号分配、服务端或只继承小号的“配置来源”，但任务清单与顺序始终是车头自己的。

  if (leaderActive) {
    for (const taskType of cfg.leaderTaskTypes) {
      for (const item of await resolveWithPage(cfg, 
        [fleet.batch.leaderId],
        taskType,
        optsFor(leaderSource, leaderPresetIds, taskType, cfg.leaderConfigSource === 'inherit' ? cfg.bundleConfigs : cfg.leaderBundleConfigs),
      )) {
        const key = `${item.id}:${taskType}`;
        configOf.set(key, item.config ?? null);
        if (cfg.leaderConfigSource !== 'inherit' && (cfg.leaderConfigSource === 'server' || item.config?.rally_id)) independentStampKeys.add(key);
      }
    }
    await deps.log('info',
      `车头独立配置（任务方案）：${formatAccount(fleet, fleet.batch.leaderId)} 跑 [${cfg.leaderTaskTypes.map((t) => TASK_LABELS[t] ?? t).join(' → ')}]，配置来源 ${cfg.leaderConfigSource === 'inherit' ? '同小号' : cfg.leaderConfigSource}；其余小号仍用通用配置`);
  }
  for (const plan of cfg.anchorPlans) {
    const source = sourceForPlan(plan);
    const presetIds = plan.configSource === 'inherit' ? cfg.presetIds : plan.presetIds;
    for (const taskType of plan.taskTypes) {
      for (const it of await resolveWithPage(cfg, 
        [plan.credentialId],
        taskType,
        optsFor(source, presetIds, taskType, plan.configSource === 'inherit' ? cfg.bundleConfigs : plan.bundleConfigs),
      )) {
        configOf.set(`${it.id}:${taskType}`, it.config ?? null);
        if (plan.configSource !== 'inherit' && (plan.configSource === 'server' || it.config?.rally_id)) independentStampKeys.add(`${it.id}:${taskType}`);
      }
    }
  }
  if (cfg.anchorPlans.length) {
    const summaries = cfg.anchorPlans.map((plan) => {
      const role = plan.slot === 'secondary' ? '副大号' : '主大号';
      return `${role} ${formatAccount(fleet, plan.credentialId)} 跑 [${plan.taskTypes.map((t) => TASK_LABELS[t] ?? t).join(' → ')}]`;
    });
    await deps.log('info', `互动模式：${summaries.join('；')}；小号跑 [${cfg.taskTypes.map((t) => TASK_LABELS[t] ?? t).join(' → ') || '不派任务'}]`);
  }

  if (cfg.coordEnabled && !fleet.batch.coordsFinished) {
    fleet=await runFleetCoordinates(fleet,order,false);
    if (!fleet) return;
  }

  if (!hasPlannedTasks) {
    if (cfg.inventoryOnly || cfg.capacityCandy) {
      const done = new Set(fleet.batch.inventoryDone ?? []);
      for (const id of fleet.batch.activated ?? []) {
        if (done.has(id)) continue;
        const ref = accountRef(fleet, id);
        let finished = false;
        let captureResult;
        let captureAttempts = 0;
        const captureDeadline = Date.now() + 60_000;
        fleet = { ...fleet, message: `正在更新仓库 ${done.size + 1}/${fleet.batch.activated.length}：${formatAccount(fleet, id)}` };
        if (!(await commitIfActive(fleet.id, fleet))) return;
        await deps.log('info', fleet.message);
        while (!finished) {
          captureAttempts++;
          abortIfStopping();
          try {
            await deps.captureStandalone({ id, verifyCount:cfg.inventoryOnly, label: ref.label, auth_username: ref.username,
              fleetId: fleet.id, batchNo: fleet.batchNo });
            await deps.log('info', `✓ 仓库采集完成：${formatAccount(fleet, id)}`);
            captureResult = {outcome:'done',reason:'仓库采集成功，已更新快照',at:Date.now()};
            finished = true;
          } catch (err) {
            abortIfStopping();
            if (err?.name === 'AbortError') {
              if (captureAttempts < 10 && Date.now() < captureDeadline) { await delay(1500); continue; }
              await deps.log('warn', `仓库更新等待超时：${formatAccount(fleet, id)}；保留旧快照，继续收队，不重复用糖`);
              captureResult = {outcome:'failed',reason:'仓库采集超时，保留旧快照',at:Date.now()};
              finished = true;
              continue;
            }
            const reason = deps.classifyFailure(err);
            if (reason.kind === 'auth' || (!cfg.capacityCandy && (reason.infra || reason.temporary))) throw err;
            const detail = err?.countCheckFinal ? err.message : `仓库采集失败，保留旧快照：${err?.message ?? err}`;
            await deps.log('warn', `${formatAccount(fleet, id)}：${detail}`);
            captureResult = {outcome:'failed',reason:detail,at:Date.now()};
            finished = true;
          }
        }
        done.add(id);
        fleet = { ...fleet, stats:{...fleet.stats,failed:fleet.stats.failed+(captureResult.outcome==='failed'?1:0)},
          batch: { ...fleet.batch, inventoryDone: [...done],inventoryResults:{...fleet.batch.inventoryResults,[id]:captureResult} } };
        if (!(await commitIfActive(fleet.id, fleet))) return;
        return; // One account per phase step; persist progress before yielding.
      }
    }
    // 这一批没有任何要派的任务。可能是纯飞坐标，也可能是纯 Special Research
    //（两者都不需要建 automation task）。文案要说准，否则你看着"纯飞坐标完成"
    // 会以为研究没跑。
    const doneWhat = [
      cfg.inventoryOnly ? '仓库采集' : null,
      cfg.coordEnabled ? '飞坐标' : null,
      cfg.specialResearchEnabled ? 'Special Research 随机分支' : null,
      cfg.candy.enabled ? (cfg.candy.preview ? 'Candy 预览' : '自动 Candy') : null,
    ].filter(Boolean).join(' + ') || '无任务';
    await deps.log('info',
      `✓ 第 ${fleet.batchNo} 批「${doneWhat}」完成：${formatAccountRange(fleet, fleet.batch.ids)}，`
      + `共 ${fleet.batch.ids.length} 个账号；${fleet.batch.inventoryResults ? `仓库更新成功 ${Object.values(fleet.batch.inventoryResults).filter(r=>r.outcome==='done').length}，失败 ${Object.values(fleet.batch.inventoryResults).filter(r=>r.outcome==='failed').length}；` : ''}未派发常规任务，开始严格收队`);
    await transition(fleet.id, {
      ...fleet,
      phase: 'teardown',
      state: 'running',
      message: `第 ${fleet.batchNo} 批「${doneWhat}」完成，开始收队`,
    });
    return;
  }

  if (cfg.capacityCleanup && cfg.tether && !fleet.batch.capacityBoundary) {
    const checks = [];
    for (const cid of fleet.batch.activated) {
      abortIfStopping();
      const ref = accountRef(fleet, cid);
      checks.push({ cid, ...await readCleanupCapacity(deps.api, { id: cid, label: ref.label, auth_username: ref.username }, cfg.capacityCleanup.filters) });
    }
    if (checks.some(r => !r.allowed)) {
      const reason = '编队中有账号实时容量未达阈值或不可用；本批不派清理任务，请刷新名单后重选或使用独立模式';
      const results = { ...fleet.capacityResults };
      for (const row of checks) results[row.cid] = { state: 'skipped', reason: row.allowed ? reason : row.reason };
      await deps.log('warn', reason);
      await transition(fleet.id, { ...fleet, capacityResults: results, phase: 'teardown', message: reason });
      return;
    }
  }

  // 派发前先记下服务端已有的任务 id。createTask 万一没回 id，读回确认要靠"新出现的"来判断，
  // 不能把上一批的残留任务当成本次的成果。
  order.push(...effectFollowers); // Game effects do not inherit through tethering.
  let preExistingTaskIds = new Set();
  // 大号身上「已经在跑的任务类型」。大号不下线、任务跨批存活，
  // 批前的 stopAnchorsSerial 尽力停过一遍，但团战结算慢时可能超时没停干净。
  // 那时绝不能再叠一个同类型任务 —— 同一个号两个 runner 抢方向盘就会乱飞。
  const anchorBusyTypes = new Map(); // credId -> Set(taskType)
  try {
    const nowTasks = (await deps.api.listTasks()) ?? [];
    preExistingTaskIds = new Set(nowTasks.map((t) => String(t.id)));
    const anchorSetAll = new Set(cfg.anchorIds ?? []);
    for (const t of nowTasks) {
      if (!anchorSetAll.has(Number(t.credential_id))) continue;
      if (TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase())) continue;
      const type = String(t.type ?? t.task_type);
      if (!anchorBusyTypes.has(Number(t.credential_id))) anchorBusyTypes.set(Number(t.credential_id), new Set());
      anchorBusyTypes.get(Number(t.credential_id)).add(type);
    }
  } catch (error) {
    // Status mode needs a trustworthy pre-dispatch boundary for generated follower
    // tasks. Retry the read before starting work rather than accepting old tasks.
    if (cfg.capacityCleanup && cfg.tether || battle.mode === 'status' && !fleet.batch.battleMonitor || hasStampWork(cfg) && fleet.batch.tethered.length && !fleet.batch.stampBoundary) throw error;
  }

  if (cfg.capacityCleanup && cfg.tether && !fleet.batch.capacityBoundary) {
    fleet = { ...fleet, batch: { ...fleet.batch, capacityBoundary: [...preExistingTaskIds] } };
    if (!(await commitIfActive(fleet.id, fleet))) return;
  }
  if (battle.mode === 'status' && !fleet.batch.battleMonitor) {
    const followers = new Set(fleet.batch.tethered.map(Number));
    const protectedIds = await keep.protectedIds();
    const targets = fleet.batch.activated.filter(id => !protectedIds.has(Number(id)) && !cfg.anchorIds.includes(Number(id)))
      .map(id => ({ cid: Number(id), types: typesFor(followers.has(Number(id)) ? fleet.batch.leaderId : id) }))
      .filter(item => item.types.some(type => BATTLE_TYPES.has(type)));
    const battleType = targets.flatMap(item => item.types).find(type => BATTLE_TYPES.has(type));
    if (!targets.length) throw new Error('本批没有可监控的战斗小号，无法启动状态模式');
    fleet = { ...fleet, batch: { ...fleet.batch, battleMonitor: {
      type: battleType, targets: targets.map(({ cid }) => ({ cid, targetRaids: configOf.get(`${followers.has(cid) ? fleet.batch.leaderId : cid}:raider`)?.max_raids ?? null })).concat(battle.raidCountEnabled ? cfg.anchorIds.filter(cid => !protectedIds.has(Number(cid)) && typesFor(cid).includes('raider')).map(cid => ({ cid:Number(cid), guardOnly:true })) : []),
      baselineIds: [...preExistingTaskIds], startedAt: Date.now(), ownedTaskIds: {}, bindings: {},
      candidateSince: null, summary: null, failures: 0,
    } } };
    if (!(await commitIfActive(fleet.id, fleet))) return;
  }

  if (hasStampWork(cfg) && fleet.batch.tethered.length && !fleet.batch.stampBoundary && typesFor(fleet.batch.leaderId).includes('stamp_rally')) {
    fleet = { ...fleet, batch: { ...fleet.batch, stampBoundary: { baselineIds:[...preExistingTaskIds], startedAt:Date.now(), followers:[...fleet.batch.tethered] } } };
    if (!(await commitIfActive(fleet.id, fleet))) return;
  }

  let cur = fleet;
  let started = 0; // 实际起过任务的号数，用于按组歇脚
  // 外层按号、内层按任务：保证"一个号的任务全部起完，再起下一个号"，这正是打团要的顺序
  for (const credId of order) {
    if(await handleRelayBoundary(await loadFleet()))return;
    abortIfStopping(); // 派发一批要走很多号，每个号开头给一个出口
    if (cfg.capacityCleanup && !cfg.tether && !cur.batch.dispatchedIds.includes(`${credId}:${cfg.taskTypes[0]}`)) {
      const ref = accountRef(cur, credId);
      const check = await readCleanupCapacity(deps.api, { id: credId, label: ref.label, auth_username: ref.username }, cfg.capacityCleanup.filters);
      abortIfStopping();
      if (!check.allowed) {
        cur = { ...cur, capacityResults: { ...cur.capacityResults, [credId]: { state: 'skipped', reason: check.reason } },
          batch: { ...cur.batch, dispatchedIds: [...cur.batch.dispatchedIds, `${credId}:${cfg.taskTypes[0]}`] } };
        if (!(await commitIfActive(cur.id, cur))) return;
        await deps.log('info', `容量清理：${formatAccount(cur, credId)} · ${check.reason}`);
        continue;
      }
    }
    // 每起够一组就歇一会儿，别让 20 个号在几秒内全部启动
    if (cfg.dispatchGroupSize > 0 && cfg.dispatchGapMs > 0
        && started > 0 && started % cfg.dispatchGroupSize === 0) {
      // 歇脚会把这个阶段拖长，先把安全 alarm 往后推，免得它在派发没跑完时触发、白重入一次
      await chrome.alarms.create(FLEET_ALARM, { when: Date.now() + SAFETY_MS, persistAcrossSessions: true });
      await deps.log('info', `派发节奏：已起 ${started} 个，等 ${Math.round(cfg.dispatchGapMs / 1000)}s 再继续`);
      await delay(cfg.dispatchGapMs);
      abortIfStopping();
      if (!(await commitIfActive(fleet.id, cur))) return; // 等待期间可能被停掉
    }
    let startedThisCred = false;
    const myTypes = typesFor(credId);
    for (let taskIndex = 0; taskIndex < myTypes.length; taskIndex += 1) {
      if(await handleRelayBoundary(await loadFleet()))return;
      const taskType = myTypes[taskIndex];
      const key = `${credId}:${taskType}`;
      // 大号身上已有同类型在跑 → 跳过不叠加。标记为已派发，免得严格模式判"任务数不完整"。
      if (anchorBusyTypes.get(Number(credId))?.has(taskType) && !(taskType === 'stamp_rally' && cur.batch.taskIntents?.[key])) {
        await deps.log('warn',
          `⏭ ${formatAccount(fleet, credId)} 身上已有在跑的「${TASK_LABELS[taskType] ?? taskType}」，本批跳过不叠加`);
        if (!cur.batch.dispatchedIds.includes(key)) {
          cur = { ...cur, batch: { ...cur.batch, dispatchedIds: [...cur.batch.dispatchedIds, key] } };
          if (!(await commitIfActive(cur.id, cur))) return;
        }
        continue;
      }
      if (cur.batch.dispatchedIds.includes(key)) continue; // SW 重启续跑：这单已经发过
      const anchorPlan = planById.get(credId);
      const anchorRole = anchorPlan
        ? (anchorPlan.slot === 'secondary' ? '副大号' : '主大号')
        : (isLeader(credId) ? '车头' : (cfg.anchorIds.includes(credId) ? '大号' : ''));
      await deps.log(
        'info',
        `▶ [任务顺序 ${taskIndex + 1}/${myTypes.length}] 开始启动 ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)}${anchorRole ? `（${anchorRole}）` : ''}`,
      );

      let taskConfig = configOf.get(key) ?? null;
      if (taskType === 'raider' || taskType === 'max_battler') {
        const sourceName = anchorPlan?.rolePresetRef ? anchorPlan.name
          : isSolo(credId) && cfg.soloRolePresetRef ? cfg.soloPresetName : '';
        await deps.log('info', `本次派发抓捕配置 · ${formatAccount(fleet, credId)}${anchorRole ? `（${anchorRole}）` : isSolo(credId) ? '（独立小号）' : '（小号）'}${sourceName ? ` · 预设「${sourceName}」` : ''}：${catchConfigSummary(taskConfig)}`);
      }
      let stampPick = null;
      const autoStamp = taskType === 'stamp_rally' && cfg.stampAuto && !independentStampKeys.has(key);
      const priorStamp = taskType === 'stamp_rally' && cur.batch.taskIntents?.[key];
      if (priorStamp) {
        // Reconcile an earlier submission even if its rally has since expired.
        // createJournaledTask's intent branch only reads; it cannot POST.
        taskConfig = priorStamp.config;
        if (autoStamp && taskConfig?.rally_id) stampPick = priorStamp.stampPick ?? { id: taskConfig.rally_id };
      } else if (autoStamp) {
        const picked = await resolveStampConfig(credId, cfg);
        if (picked.done || (picked.unavailable && !picked.temporary)) {
          cur = await skipStampAssignment(cur, key, `集章：${formatAccount(fleet, credId)} · ${picked.error || '没有待完成的活动'}，跳过`);
          continue;
        }
        if (picked.error) {
          const reason = `集章配置失败 ${formatAccount(fleet, credId)}：${picked.error}`;
          await deps.log('warn', reason);
          if (cfg.onBatchFailure !== 'skip') { await failCurrentBatch(cur, reason, { retry: false }); return; }
          cur = await recordStampIssue(cur, credId, picked.error, cfg.stampRallyId, true);
          cur = { ...cur, batch: { ...cur.batch, dispatchedIds: [...cur.batch.dispatchedIds, key] } };
          if (!(await commitIfActive(cur.id, cur))) return;
          continue;
        }
        taskConfig = picked.config;
        stampPick = picked.pick;
        await deps.log('info',
          `集章：${formatAccount(fleet, credId)} → 「${picked.pick.name}」 · 活动 ${picked.pick.id}`
          + `（${picked.pick.stop_count} 站，${picked.goal?.label ?? '进度待查询'}）`);
      }

      let data = null;
      let lastError = '';
      let skipStampReason = '';
      const rejectedStamps = new Set();
      let attempt = 1;
      while (attempt <= cfg.taskAttempts) {
        try {
          const created=await createJournaledTask(await loadFleet(),credId,taskType,taskConfig,key,stampPick);
          cur=created.fleet;data=created.task;
          if (taskType === 'stamp_rally') taskConfig = cur.batch.taskIntents[key]?.config ?? taskConfig;
          break;
        } catch (err) {
          const info = deps.classifyFailure(err);
          if (info.kind === 'auth') throw new AuthHalt(info.message);
          if(err.recoveryTemporary||info.temporary)throw err;
          cur=await loadFleet();
          lastError = info.message;
          if (err.stampUnavailable) {
            if (stampPick && !cfg.stampRallyId) {
              // The audited candidate may close while the task boundary is being persisted.
              // Repick from this account without spending a write attempt on the rejected ID.
              rejectedStamps.add(String(stampPick.id));
              const next = await resolveStampConfig(credId, cfg, Infinity, [...rejectedStamps]);
              if (next.pick) { stampPick = next.pick; taskConfig = next.config; continue; }
              if (next.done) skipStampReason = err.message + '；当前没有其他可用活动';
              else lastError = next.error || err.message;
            } else if (['expired', 'upcoming', 'closed'].includes(err.stampState)) {
              skipStampReason = err.message;
            }
            break;
          }
          const actualSource = anchorPlan ? sourceForPlan(anchorPlan) : (isLeader(credId) ? leaderSource : cfg.configSource);
          const hint = actualSource === 'server' && /requires|waypoint|config|invalid|not configured/i.test(info.message)
            ? ' ← 服务端没有该任务的可用配置，请改用「指定预设」（可在预设页导入 bundle），或先在站点里配置并保存一次'
            : '';
          await deps.log('warn', `✗ 派发 ${attempt}/${cfg.taskAttempts} ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)}${anchorRole ? `（${anchorRole}）` : ''}：${info.message}${hint}`);
          if (attempt < cfg.taskAttempts) await delay(1200 * attempt);
          attempt++;
        }
      }

      if (skipStampReason) {
        cur = await skipStampAssignment(cur, key, `集章：${formatAccount(fleet, credId)} · ${skipStampReason}`);
        continue;
      }
      if (data == null) {
        const reason = `任务 ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)} 未能创建：${lastError || '未知错误'}`;
        if (taskType === 'stamp_rally' && cfg.onBatchFailure === 'skip') {
          cur = await recordStampIssue(cur, credId, reason, taskConfig?.rally_id, true);
          cur = { ...cur, batch: { ...cur.batch, dispatchedIds: [...cur.batch.dispatchedIds, key] } };
          if (!(await commitIfActive(cur.id, cur))) return;
          continue;
        }
        if (cfg.strictBatch || taskType === 'stamp_rally') {
          await failCurrentBatch(cur, reason, { retry: taskType !== 'stamp_rally' });
          return;
        }
        cur = { ...cur, stats: { ...cur.stats, failed: cur.stats.failed + 1 } };
        if (!(await commitIfActive(fleet.id, cur))) return;
        continue;
      }

      if(taskType==='adventure_effect'&&data?.message)await deps.log(data.outcome==='review'?'warn':'info',`冒险效果 ${formatAccount(fleet,credId)}：${data.message}`);
      const confirmed = await confirmTaskStarted(credId, taskType, data?.id ?? null, preExistingTaskIds);
      if (!confirmed) {
        const reason = `任务 ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)} 已提交但未能从任务列表读回确认`;
        await deps.log('warn', `✗ ${reason}`);
        if (taskType === 'stamp_rally' && cfg.onBatchFailure === 'skip') {
          cur = await recordStampIssue(cur, credId, reason, taskConfig?.rally_id, true);
          cur = { ...cur, batch: { ...cur.batch, dispatchedIds: [...cur.batch.dispatchedIds, key] } };
          if (!(await commitIfActive(cur.id, cur))) return;
          continue;
        }
        if (cfg.strictBatch || taskType === 'stamp_rally') {
          await failCurrentBatch(cur, reason, { retry: taskType !== 'stamp_rally' });
          return;
        }
        cur = { ...cur, stats: { ...cur.stats, failed: cur.stats.failed + 1 } };
        if (!(await commitIfActive(fleet.id, cur))) return;
        continue;
      }

      const taskId = confirmed.id ?? data?.id ?? null;
      const taskOwners = taskId != null
        ? { ...(cur.batch.taskOwners ?? {}), [String(taskId)]: credId }
        : (cur.batch.taskOwners ?? {});
      cur = {
        ...cur,
        batch: {
          ...cur.batch,
          dispatchedIds: [...cur.batch.dispatchedIds, key],
          taskIds: taskId != null ? [...cur.batch.taskIds, taskId] : cur.batch.taskIds,
          taskOwners,
          battleMonitor: cur.batch.battleMonitor && taskType === cur.batch.battleMonitor.type
            && cur.batch.battleMonitor.targets.some(target => target.cid === Number(credId))
            ? { ...cur.batch.battleMonitor, ownedTaskIds: { ...cur.batch.battleMonitor.ownedTaskIds, ...(taskId != null ? { [credId]: String(taskId) } : {}) },
                targets:cur.batch.battleMonitor.targets.map(target => Number(target.cid) === Number(credId) || Number(credId) === Number(cur.batch.leaderId) && cur.batch.tethered.includes(Number(target.cid))
                  ? { ...target, targetRaids: confirmed.config?.max_raids ?? taskConfig?.max_raids ?? target.targetRaids } : target) }
            : cur.batch.battleMonitor,
          stampPolicies: taskType === 'stamp_rally' ? { ...(cur.batch.stampPolicies ?? {}), [credId]: { stampScope: cfg.stampScope, stampCatchOnlyShiny: taskConfig?.catch_only_shiny ?? cfg.stampCatchOnlyShiny, stampSendNotification: taskConfig?.send_notification ?? cfg.stampSendNotification, stampEndMode: cfg.stampEndMode, stampRallyId: stampPick ? cfg.stampRallyId : String(taskConfig?.rally_id ?? confirmed.config?.rally_id ?? ''), stampAuto: !!stampPick } } : (cur.batch.stampPolicies ?? {}),
          stampSelections: stampPick ? { ...(cur.batch.stampSelections ?? {}), [credId]: stampProgress(stampPick) } : (cur.batch.stampSelections ?? {}),
          stampTasks: taskType === 'stamp_rally' ? {...cur.batch.stampTasks,[String(taskId)]:{
            rallyId:String(taskConfig?.rally_id || confirmed.config?.rally_id || ''), name:stampPick?.name || '', at:Date.now()
          }} : cur.batch.stampTasks,
          stampOwners: (taskType === 'stamp_rally' && taskId != null)
            ? { ...(cur.batch.stampOwners ?? {}), [String(taskId)]: credId }
            : (cur.batch.stampOwners ?? {}),
        },
        stats: { ...cur.stats, tasksStarted: cur.stats.tasksStarted + 1 },
        message: `已确认 ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)}${anchorRole ? `（${anchorRole}）` : ''}`,
      };
      if (taskType === 'stamp_rally' && stampFailed(confirmed)) {
        // Persist this task and finish dispatching the other work. The stamp
        // monitor handles this activity once, without restarting the batch.
        await deps.log('warn', `集章已返回失败，等待活动切换处理：${formatAccount(fleet, credId)}：${confirmed.progress?.message || confirmed.error || confirmed.status}`);
      }
      await deps.log(
        'info',
        `✓ [任务顺序 ${taskIndex + 1}/${myTypes.length}] 已读回确认 ${TASK_LABELS[taskType] ?? taskType} → ${formatAccount(fleet, credId)}${anchorRole ? `（${anchorRole}）` : ''}`,
      );
      startedThisCred = true;
      if (!(await commitIfActive(fleet.id, cur))) return;

      const nextTaskIndex = myTypes.findIndex(
        (candidate, index) => index > taskIndex && !cur.batch.dispatchedIds.includes(`${credId}:${candidate}`),
      );
      if (cfg.taskGapMs > 0 && nextTaskIndex >= 0) {
        const nextType = myTypes[nextTaskIndex];
        await chrome.alarms.create(FLEET_ALARM, {
          when: Date.now() + Math.max(SAFETY_MS, cfg.taskGapMs + 5_000),
          persistAcrossSessions: true,
        });
        await deps.log(
          'info',
          `⏳ 顺序间隔：${taskType} 已确认；等待 ${formatSeconds(cfg.taskGapMs)}s 后启动第 ${nextTaskIndex + 1} 项 ${nextType}`,
        );
        await delay(cfg.taskGapMs);
        abortIfStopping();
        if (!(await commitIfActive(fleet.id, cur))) return;
      }
    }
    // 只有真派过任务的号才计入节奏，跳过的号（例如集章没得做）不该占一个名额
    if (startedThisCred) started += 1;
  }

  if (!cur.batch.taskIds.length) {
    if (cfg.capacityCleanup && order.every(cid => cur.capacityResults?.[cid]?.state === 'skipped')) {
      await transition(fleet.id, { ...cur, phase: 'teardown', message: '实时容量无需清理，收队换号' }); return;
    }
    if (unresolvedStampIssues(cur).length) { await failCurrentBatch(cur, stampIssuesText(cur), { retry: false }); return; }
    if ((cur.batch.stampNoWork ?? []).length && order.every(cid => typesFor(cid).every(type => cur.batch.stampNoWork.includes(`${cid}:${type}`)))) {
      await deps.log('info', `第 ${fleet.batchNo} 批无符合条件的集章活动，正常收队并进入下一批，不计失败`);
      await transition(fleet.id, { ...cur, phase: 'teardown', message: '本批无需集章，正常收队换批' });
      return;
    }
    if (cfg.strictBatch) {
      await failCurrentBatch(cur, `第 ${fleet.batchNo} 批没有任务成功启动`);
      return;
    }
    await deps.log('warn', `第 ${fleet.batchNo} 批没有任务成功启动，直接收队`);
    await transition(fleet.id, { ...cur, phase: 'teardown', message: '无任务成功启动，直接收队' });
    return;
  }

  const statusMode = battle.mode === 'status';
  const waitMs = hasStampWork(cfg) ? cfg.soakMs : statusMode ? (battle.observeOnly ? cfg.soakMs : battle.timeoutMs) : cfg.soakMs;
  const finiteTimer = hasStampWork(cfg) || !statusMode || battle.timeoutEnabled || battle.observeOnly;
  cur = await refreshSoakClock({ ...cur, soakUntil: null, soakClock: finiteTimer
    ? { remainingMs: waitMs, updatedAt: Date.now(), paused: false } : null });
  const soakUntil = cur.soakUntil;
  const wakeAt = timewin.timerWake(cfg, cur.soakClock, hasStampWork(cfg) ? STAMP_POLL_MS : statusMode ? Math.min(15000,battle.pollMs) : Math.min(15000,cfg.earlyExit ? SOAK_POLL_MS : Infinity));
  if (cur.batch.battleMonitor) {
    const monitor = evaluateBattleBatch(cur.batch, [], battle);
    monitor.summary.checkCount = 0;
    monitor.summary.lastSuccessAt = null;
    cur = { ...cur, batch: { ...cur.batch, battleMonitor: { ...monitor, nextCheckAt: wakeAt } } };
  }
  const next = {
    ...cur,
    phase: 'soak',
    state: 'waiting',
    soakUntil,
    message: statusMode ? `${battle.observeOnly ? '仅观察 · ' : ''}等待本批战斗状态${!finiteTimer ? '（无时间上限）' : ''}` : `挂机中：${cur.batch.taskIds.length} 个任务在跑`,
  };
  await deps.log('info', `第 ${fleet.batchNo} 批派发完成：${cur.batch.taskIds.length} 个任务，${statusMode
    ? `${battle.observeOnly ? '仅观察战斗状态，按 Timer 收队' : '按全组战斗状态收队'}；${!finiteTimer ? '无时间上限' : `最长 ${formatMinutes(waitMs)} 分钟（仅计允许时段）`}；完成门槛 ${cur.batch.battleMonitor.summary.required}/${cur.batch.battleMonitor.summary.total}`
    : `挂机 ${formatMinutes(cfg.soakMs)} 分钟`}`);
  if (!(await transition(fleet.id, next, wakeAt))) return;
  if (cfg.windowEnabled) await windowEvent(next, '本批任务已派发', `${cur.batch.taskIds.length} 个任务已确认；${cur.soakClock?.paused ? '当前休息，Timer 暂停，任务继续' : '开始计时与状态监控'}`);
  // 常规任务已经全部创建并读回后才启动仓库采集，避免只读同步和任务创建
  // 在同一秒争用站点 session。采集本身不参与本 phase 的等待。
  if (deps.queueInventoryCapture && cur.batch.activated?.length) {
    const rows = cur.batch.activated.map((id) => {
      const ref = accountRef(cur, id);
      return { id: ref.id, label: ref.label, auth_username: ref.username, account_status: ref.accountStatus, is_active: ref.isActive };
    });
    void deps.queueInventoryCapture(rows, 'fleet-running', { fleetId: fleet.id, batchNo: fleet.batchNo }).catch(() => {});
  }

}

/**
 * soak：到点或（earlyExit 时）任务全部终态 → teardown。
 * 只按本批 taskIds 过滤（listTasks 回 200 条历史，整表扫会误判）；
 * 不碰 has_tasks —— 实测任务在跑时它照样是 false，不可信。
 */
/**
 * 集章续跑：同一个号一次只能跑一个集章（站点限制），但一批之内可以接连做好几个。
 * 挂机期间发现某个号的集章任务已终态，就地给它挑下一个没做完的接上，
 * 不必靠"多设几轮循环"去清积压。做不完也不亏：进度是服务端按号累计的，下批继续。
 *
 * @returns {{added:number[], exhausted:number[]}} 新起的 taskId、本轮确认没得做了的号
 */
// Followers may still be collecting when the leader reaches its goal. Bind only
// fresh records from this batch, check two accounts per tick, and persist cleanup ownership.
async function checkStampFollowers(fleet, tasks, leaderTask, rallyId, policy, deadline) {
  const boundary=fleet.batch.stampBoundary;
  if(!boundary?.followers?.length)return {fleet,done:!fleet.batch.tethered.length};
  if(!rallyId)return {fleet,done:false};
  const identity=stampTaskIdentity(fleet.batch,leaderTask,fleet.batch.leaderId,policy);
  const key=String(leaderTask.id), all=fleet.batch.stampFollowerChecks??{}, checks={...(all[key]??{})};
  const baseline=new Set(boundary.baselineIds), protectedIds=await keep.protectedIds();
  const ids=[...new Set(boundary.followers.map(Number))].filter(cid=>!protectedIds.has(cid)&&!fleet.cfg.anchorIds.includes(cid));
  let cursor=fleet.batch.stampFollowerCursor?.[key]??0, visited=0;
  while(visited<Math.min(2,ids.length)&&Date.now()<deadline){
    const cid=ids[cursor%ids.length];cursor++;visited++;
    const prior=checks[cid];if(prior?.done)continue;
    const candidates=tasks.filter(t=>Number(t.credential_id)===cid && (t.type??t.task_type)==='stamp_rally'
      && (prior?.taskId?String(t.id)===prior.taskId:!baseline.has(String(t.id))&&Date.parse(t.started_at)>=boundary.startedAt-1000
        && Date.parse(t.started_at)<=Date.now()+1000 && (!t.config?.rally_id||String(t.config.rally_id)===rallyId
          ||String(t.config.rally_id)===String(leaderTask.config?.rally_id))));
    if(!candidates.length && stampFailed(leaderTask) && !tasks.some(t=>Number(t.credential_id)===cid && (t.type??t.task_type)==='stamp_rally' && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))){checks[cid]={done:true,reason:'车头活动失败；没有仍运行的跟随任务'};continue;}
    if(candidates.length!==1){
      const reason=candidates.length?'跟随账号存在多个本批集章任务':'等待跟随账号本批集章记录';
      checks[cid]={...prior,done:false,reason};
      fleet=observeStamp(fleet,cid,{id:prior?.taskId??''},{state:'unknown',rallyId,reason});continue;
    }
    const task=candidates[0], taskId=String(task.id), terminal=TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase());
    checks[cid]={...prior,taskId,done:false};
    fleet={...fleet,batch:{...fleet.batch,taskIds:[...new Set([...fleet.batch.taskIds,task.id])],taskOwners:{...fleet.batch.taskOwners,[taskId]:cid}}};
    if(!(await commitIfActive(fleet.id,fleet)))return {fleet,done:false};
    if(terminal&&prior?.stopping){checks[cid]={...prior,done:true};continue;}
    if(stampFailed(leaderTask) && !(fleet.batch.stampSatisfied??[]).includes(key)){
      checks[cid]={taskId,done:terminal,stopping:!terminal,reason:'车头活动结束，收掉本活动跟随任务后尝试下一活动'};
      if(!terminal)fleet=await stopStampTask(fleet,task);continue;
    }
    if(stampFailed(task)){
      const reason=String(task.progress?.message||task.error||task.status);
      const kind=stampFailureKind(reason);
      if(kind==='service'){const error=Error(`集章连接异常，先恢复服务：${reason}`);error.recoveryTemporary=true;throw error;}
      if(fleet.cfg.onBatchFailure!=='skip')return {fleet,error:`${formatAccount(fleet,cid)}：${reason}`};
      fleet=await recordStampIssue(fleet,cid,reason,rallyId,false,{owner:stampOwner(fleet,cid),temporary:kind==='temporary'});
      checks[cid]={taskId,done:terminal,stopping:!terminal,reason};
      if(!terminal)fleet=await stopStampTask(fleet,task);
      continue;
    }
    const checked=await confirmStampGoal(fleet,cid,task,identity,policy,deadline);
    fleet=checked.fleet;const picked=checked.decision;
    if(checked.waiting){checks[cid]={taskId,done:false,reason:picked.error||'任务已结束，正在复查该活动进度'};continue;}
    if(picked.error || terminal&&!picked.done){
      const reason=picked.error||'跟随账号任务已结束，但集章目标尚未完成';
      if(fleet.cfg.onBatchFailure!=='skip')return {fleet,error:`${formatAccount(fleet,cid)}：${reason}`};
      // One follower's verified problem applies to this group activity, not to
      // nineteen independent failed batches. Switch only after owned tasks stop.
      if(stampOwner(fleet,cid)===Number(fleet.batch.leaderId)){
        const group=await switchGroupStamp(fleet,tasks,leaderTask,policy,{text:reason,temporary:picked.temporary||!picked.error,members:[cid]});
        return {fleet:group.fleet,done:false};
      }
      fleet=await recordStampIssue(fleet,cid,reason,rallyId,false,{temporary:picked.temporary||!picked.error});
      checks[cid]={taskId,done:terminal,stopping:!terminal,reason};
      if(!terminal)fleet=await stopStampTask(fleet,task);
    }else if(picked.done){
      checks[cid]={taskId,done:terminal,stopping:!terminal,reason:'目标已完成'};
      // Save intent first; a restart must verify terminal state before continuing.
      fleet={...fleet,batch:{...fleet.batch,stampFollowerChecks:{...all,[key]:checks}}};
      if(!(await commitIfActive(fleet.id,fleet)))return {fleet,done:false};
      if(!terminal)fleet=await stopStampTask(fleet,task);
    }else checks[cid]={taskId,done:false,reason:picked.goal?.label||'集章进行中'};
  }
  fleet={...fleet,batch:{...fleet.batch,stampFollowerChecks:{...all,[key]:checks},stampFollowerCursor:{...fleet.batch.stampFollowerCursor,[key]:cursor}}};
  if(!(await commitIfActive(fleet.id,fleet)))return {fleet,done:false};
  return {fleet,done:ids.every(cid=>checks[cid]?.done)};
}

// UI observations are independent of completion/STOP checks. Never attribute a
// leader's counts to a follower, and never bind previous-activity history.
async function observeRunningFollowers(fleet,tasks,leaderTask,rallyId,policy,deadline) {
  const boundary=fleet.batch.stampBoundary;
  if(!boundary?.followers?.length)return fleet;
  const protectedIds=await keep.protectedIds();
  const ids=[...new Set(boundary.followers.map(Number))].filter(cid=>!protectedIds.has(cid)&&!fleet.cfg.anchorIds.includes(cid));
  const key=String(leaderTask.id),identity=stampTaskIdentity(fleet.batch,leaderTask,fleet.batch.leaderId,policy);
  const interval=fleet.cfg.stampPollMs??CFG_DEFAULTS.stampPollMs;
  const previous=fleet.batch.stampLiveRound;
  stampReadBackoffUntil=Math.max(stampReadBackoffUntil,previous?.backoffUntil??0);
  // A changed activity starts a fresh round; partial rounds resume before any new round.
  if(previous?.key===key&&!previous.pending?.length&&Date.now()<previous.nextAt)return fleet;
  let pending=previous?.key===key&&previous.pending?.length?previous.pending.filter(cid=>ids.includes(cid)):[...ids];
  const startedAt=previous?.key===key&&previous.pending?.length?previous.startedAt:Date.now();
  const read=async cid=>{
    const candidates=tasks.filter(t=>Number(t.credential_id)===cid&&(t.type??t.task_type)==='stamp_rally'
      &&!boundary.baselineIds.includes(String(t.id))&&Date.parse(t.started_at)>=boundary.startedAt-1000&&Date.parse(t.started_at)<=Date.now()+1000
      &&(!t.config?.rally_id||[rallyId,String(leaderTask.config?.rally_id)].includes(String(t.config.rally_id))));
    const task=candidates.length===1?candidates[0]:{id:''};
    const fields={rallyId,name:identity.name||rallyId,state:'unknown',reason:candidates.length>1?'当前活动存在多条任务，等待确认':'等待当前活动的跟随任务',leaderTaskId:key};
    if(candidates.length===1) {
      try {
        const list=await deps.api.listStampRallies(cid,{timeoutMs:Math.max(1,Math.min(4000,deadline-Date.now()))});
        const d=chooseStampRally(list,{...policy,stampRallyId:rallyId});
        fields.state=d.error?'unknown':d.done?'done':'active';fields.reason=d.error||d.goal?.label||(d.done?'本活动目标已完成':'进度待复核');
        if(stampFailed(task)){fields.state='error';fields.reason=String(task.progress?.message||task.error||task.status);}
        else if(TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase())&&!d.done){fields.state='unknown';fields.reason='任务已结束，目标进度待复核 · '+fields.reason;}
      }catch(error){
        if(deps.classifyFailure(error).kind==='auth')throw new AuthHalt(error);
        if(error.status===429||error.code==='RATE_LIMITED') {
          stampReadBackoffUntil=Math.max(stampReadBackoffUntil,Date.now()+Math.max(30000,Number(error.retryAfterMs)||0));
          fields.reason='LPM 限速，已暂停本轮后续读取';
        } else fields.reason=`读取未成功：${error.message??error}`;
      }
    }
    return {cid,task,fields};
  };
  while(pending.length&&Date.now()<deadline&&Date.now()>=stampReadBackoffUntil) {
    abortIfStopping();
    const count=Math.min(fleet.cfg.stampReadConcurrency??3,STAMP_READ_GLOBAL_LIMIT-stampReadActive,pending.length);
    if(count<=0)break;
    const chunk=pending.slice(0,count);
    stampReadActive+=count;
    const results=await Promise.allSettled(chunk.map(async cid=>{try{return await read(cid);}finally{stampReadActive--;}}));
    // Never leave reads running after the phase finishes or lose concurrent account results.
    const rejected=results.find(r=>r.status==='rejected');if(rejected)throw rejected.reason;
    abortIfStopping();
    pending=pending.slice(count);
    for(const r of results)fleet=observeStamp(fleet,r.value.cid,r.value.task,r.value.fields);
    fleet={...fleet,batch:{...fleet.batch,stampLiveRound:{key,pending,startedAt,nextAt:pending.length?0:Date.now()+interval,backoffUntil:stampReadBackoffUntil>Date.now()?stampReadBackoffUntil:0}}};
    if(!(await commitIfActive(fleet.id,fleet)))return fleet;
  }
  return {...fleet,batch:{...fleet.batch,stampLiveRound:{key,pending,startedAt,nextAt:pending.length?0:Date.now()+interval,
    backoffUntil:stampReadBackoffUntil>Date.now()?stampReadBackoffUntil:0}}};
}

function resetStampFollowers(fleet,leaderTask,rallyId,name) {
  if(Number(leaderTask.credential_id)!==Number(fleet.batch.leaderId))return fleet;
  const rows={...fleet.batch.stampRows},history={...fleet.batch.stampRowHistory};
  for(const cid of fleet.batch.stampBoundary?.followers??[]) {
    if(rows[cid])history[cid]=[...(history[cid]??[]),rows[cid]].slice(-5);
    rows[cid]={cid:Number(cid),taskId:'',leaderTaskId:String(leaderTask.id),rallyId,name,state:'following',
      reason:'已切换活动，等待读取该账号的新进度',checkedAt:null};
  }
  return {...fleet,batch:{...fleet.batch,stampRows:rows,stampRowHistory:history}};
}

// Current-group stamp ownership is constrained by the before-dispatch boundary.
// A failed member switches only this activity; other task types and anchors remain untouched.
function stampSwitchFor(batch, cid, taskId) {
  const saved = batch.stampSwitches?.[cid] ?? batch.stampGroupSwitch;
  return saved?.taskId === String(taskId) ? saved : null;
}

async function switchGroupStamp(fleet, tasks, task, policy, reason) {
  const cid = Number(task.credential_id), key = String(task.id);
  const rallyId = stampTaskIdentity(fleet.batch, task, cid, policy).rallyId;
  if (!rallyId) return {fleet, ready:false};
  const boundary = cid === Number(fleet.batch.leaderId) ? fleet.batch.stampBoundary : null;
  let pending = stampSwitchFor(fleet.batch, cid, key);
  const expired = !!(reason?.expired || pending?.reason?.expired);
  const owned = [task];
  let uncertainFollower = null;
  if (boundary?.followers?.length) {
    const protectedIds = await keep.protectedIds();
    const baseline = new Set(boundary.baselineIds);
    const ids = new Set([rallyId, String(task.config?.rally_id || rallyId)]);
    for (const follower of boundary.followers.map(Number)) {
      if (protectedIds.has(follower) || fleet.cfg.anchorIds.includes(follower)) continue;
      const candidates = tasks.filter(t => Number(t.credential_id) === follower && (t.type ?? t.task_type) === 'stamp_rally'
        && !baseline.has(String(t.id)) && (!t.config?.rally_id || ids.has(String(t.config.rally_id))));
      const confirmed = candidates.filter(t => Number(fleet.batch.taskOwners?.[String(t.id)]) === follower);
      if (confirmed.length) owned.push(...confirmed);
      else {
        const fresh = candidates.filter(t => Date.parse(t.started_at) >= boundary.startedAt - 1000 && Date.parse(t.started_at) <= Date.now() + 1000);
        const bound = fleet.batch.stampFollowerChecks?.[key]?.[follower]?.taskId;
        const candidate = fresh.length === 1 ? fresh[0] : null;
        if (candidate && (!expired || candidate.config?.rally_id || String(candidate.id) === bound)) owned.push(candidate);
        else if (fresh.some(t => !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))) uncertainFollower = follower;
      }
    }
  }
  if (!pending) {
    if (!reason) {
      const failed = owned.find(t => stampFailed(t) && !fleet.batch.stampStopIntents?.[String(t.id)] && !(fleet.batch.stampHandled ?? []).includes(String(t.id))
        && !(fleet.batch.stampSatisfied ?? []).includes(String(t.id)) && !fleet.batch.stampFollowerChecks?.[key]?.[t.credential_id]?.stopping);
      if (!failed) return {fleet,ready:true};
      const text = formatAccount(fleet,failed.credential_id) + '：' + (failed.progress?.message || failed.error || failed.status);
      const kind = stampFailureKind(failed.progress?.message || failed.error || failed.status);
      if (kind === 'service') throw Object.assign(Error('集章连接异常，先恢复服务：' + text), {recoveryTemporary:true});
      if (kind === 'expired') return switchGroupStamp(fleet,tasks,task,policy,{text,expired:true});
      reason = {text,temporary:kind === 'temporary',members:owned.filter(stampFailed).map(t=>Number(t.credential_id))};
    }
    if (expired) {
      if (fleet.batch.stampDeferred?.[cid]?.[rallyId]) fleet=settleStampIssue(fleet,cid,rallyId);
      const excluded = [...new Set([...(fleet.batch.stampExcluded?.[cid] ?? []), rallyId])];
      fleet = {...fleet,batch:{...fleet.batch,stampExcluded:{...fleet.batch.stampExcluded,[cid]:excluded}}};
      await deps.log('info',formatAccount(fleet,cid) + ' · ' + reason.text + '，确认本批盖章已停止后继续');
    } else {
      if (fleet.cfg.onBatchFailure !== 'skip') return {fleet,ready:false,error:reason.text};
      fleet = await recordStampIssue(fleet,cid,reason.text,rallyId,false,reason);
    }
    pending = {taskId:key,rallyId,reason,ids:[]};
  }
  const ids = [...new Set([...pending.ids,...owned.map(t=>String(t.id))])];
  fleet = {...fleet,batch:{...fleet.batch,stampSwitches:{...fleet.batch.stampSwitches,[cid]:{...pending,ids}},
    taskIds:[...new Set([...fleet.batch.taskIds,...owned.map(t=>t.id)])],
    taskOwners:{...fleet.batch.taskOwners,...Object.fromEntries(owned.map(t=>[String(t.id),Number(t.credential_id)]))}}};
  if (!(await commitIfActive(fleet.id,fleet))) return {fleet,ready:false};
  const byId = new Map(tasks.map(t=>[String(t.id),t]));
  if (ids.some(id=>!byId.has(id)&&!fleet.batch.stampStopIntents?.[id])) return {fleet,ready:false};
  const running = ids.map(id=>byId.get(id)).filter(t=>t&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()));
  for (const item of running) {
    abortIfStopping();
    if (Date.now() - (fleet.batch.stampStopIntents?.[String(item.id)] ?? -Infinity) >= 15000) fleet = await stopStampTask(fleet,item);
  }
  if (uncertainFollower != null) {
    fleet = observeStamp(fleet,uncertainFollower,{id:''},{state:'unknown',rallyId,reason:'跟随账号的集章归属待核对，等待切换'});
    return {fleet,ready:false};
  }
  if (running.length) return {fleet,ready:false};
  const done = expired && (!policy.stampAuto || !!policy.stampRallyId);
  fleet = {...fleet,batch:{...fleet.batch,stampHandled:[...new Set([...(fleet.batch.stampHandled??[]),key])],
    stampDone:done ? [...new Set([...(fleet.batch.stampDone??[]),cid])] : fleet.batch.stampDone}};
  if (!(await commitIfActive(fleet.id,fleet))) return {fleet,ready:false};
  return {fleet,ready:!done,switched:true};
}

// One creation per tick; the ledger is saved before any subsequent request.
async function tickStampTasks(fleet, tasks, remain) {
  const deadline = Date.now() + remain;
  const byId = new Map(tasks.map(t => [String(t.id), t]));
  const policies = fleet.batch.stampPolicies ?? {};
  const owners = fleet.batch.stampOwners ?? {};
  const cids = [...new Set([...Object.keys(policies), ...Object.values(owners)].map(Number))];
  const result = done => ({ fleet, done });
  if (remain <= 0) return result(false);
  fleet=await probeDeferredStamps(fleet,Math.min(deadline,Date.now()+5000));
  for (const cid of cids) {
    abortIfStopping();
    if ((fleet.batch.stampDone ?? []).map(Number).includes(cid)) continue;
    const policy = policies[cid] ?? fleet.cfg;
    const owned = fleet.batch.taskIds.filter(id => Number(owners[String(id)]) === cid);
    const tid = owned.at(-1);
    let task = byId.get(String(tid));
    // A fresh list following a saved STOP may omit already removed history.
    // Absence without our STOP intent remains unknown and never creates work.
    if(!task && fleet.batch.stampStopIntents?.[String(tid)])task={id:tid,credential_id:cid,status:'stopped',type:'stamp_rally'};
    if (!task) continue; // Missing current records remain unknown until the limit.
    const identity = stampTaskIdentity(fleet.batch,task,cid,policy), rallyId=identity.rallyId;
    if(!rallyId){fleet=observeStamp(fleet,cid,task,{state:'unknown',reason:'活动 ID 缺失，等待身份复核；Timer 仍为上限'});continue;}
    const terminal = TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase());
    const satisfied = (fleet.batch.stampSatisfied ?? []).includes(String(tid));
    const handled = (fleet.batch.stampHandled ?? []).includes(String(tid));
    const groupAuto=Number(cid)===Number(fleet.batch.leaderId)&&fleet.cfg.tether&&policy.stampAuto&&!policy.stampRallyId&&policy.stampScope==='all';
    let groupSwitched=false;
    if(groupAuto || stampSwitchFor(fleet.batch,cid,tid)){
      const group=await switchGroupStamp(fleet,tasks,task,policy);
      fleet=group.fleet;if(group.error)return {fleet,error:group.error};if(!group.ready)continue;groupSwitched=group.switched===true;
    }
    if (!terminal && !groupSwitched) {
      if(Number(cid)===Number(fleet.batch.leaderId))fleet=await observeRunningFollowers(fleet,tasks,task,rallyId,policy,Math.min(deadline,Date.now()+20000));
      const checked=await confirmStampGoal(fleet,cid,task,identity,policy,deadline);
      fleet=checked.fleet;const picked=checked.decision;
      if (picked.expired) {
        const retired = await switchGroupStamp(fleet,tasks,task,policy,{text:picked.error,expired:true});
        fleet = retired.fleet;
        continue;
      }
      if (policy.stampEndMode === 'timer' || checked.waiting) continue;
      if (picked.error) {
        if(groupAuto){const group=await switchGroupStamp(fleet,tasks,task,policy,{text:picked.error,temporary:picked.temporary});fleet=group.fleet;return group.error?{fleet,error:group.error}:result(false);}
        if (fleet.cfg.onBatchFailure !== 'skip') return { fleet, error: picked.error };
        // Never retire an active task without stopping it; cleanup still owns it.
        fleet=await stopStampTask(fleet,task);
        const canSwitch=policy.stampAuto&&!policy.stampRallyId;
        fleet = await recordStampIssue(fleet, cid, picked.error, rallyId, !canSwitch,{temporary:picked.temporary});
        fleet={...fleet,batch:{...fleet.batch,stampHandled:[...new Set([...(fleet.batch.stampHandled??[]),String(tid)])]}};
        return result(false);
      }
      if (picked.goal?.rewardUnknown && !(fleet.batch.stampWarnings ?? []).includes(`${cid}:${rallyId}`)) {
        fleet = { ...fleet, batch: { ...fleet.batch, stampWarnings: [...(fleet.batch.stampWarnings ?? []), `${cid}:${rallyId}`] } };
        await deps.log('warn', `集章 ${formatAccount(fleet, cid)}「${rallyId}」奖励进度未知；继续收集印章并复查，Timer 仍为上限`);
      }
      if (picked.done || satisfied) {
        if (Number(cid)===Number(fleet.batch.leaderId)&&fleet.batch.tethered.length) {
          const followers=await checkStampFollowers(fleet,tasks,task,rallyId,policy,Math.min(deadline,Date.now()+20000));
          fleet=followers.fleet;if(followers.error)return {fleet,error:followers.error};if(!followers.done)continue;
        }
        fleet = { ...fleet, batch: { ...fleet.batch, stampSatisfied: [...new Set([...(fleet.batch.stampSatisfied ?? []), String(tid)])] } };
        fleet=settleStampIssue(fleet,cid,rallyId);
        if (!(await commitIfActive(fleet.id, fleet))) return result(false);
        fleet=await stopStampTask(fleet,task);
        await deps.log('info', `集章 ${formatAccount(fleet, cid)} 已达到目标，等待任务停止确认`);
      }
      continue;
    }
    if (!groupSwitched && Number(cid)===Number(fleet.batch.leaderId)&&fleet.batch.tethered.length) {
      const followers=await checkStampFollowers(fleet,tasks,task,rallyId,policy,Math.min(deadline,Date.now()+20000));
      fleet=followers.fleet;if(followers.error)return {fleet,error:followers.error};if(!followers.done)continue;
    }
    const canSwitch = policy.stampAuto && !policy.stampRallyId;
    if (!groupSwitched && !handled && stampFailed(task) && !satisfied) {
      const reason = task.progress?.message || task.error || task.status;
      const kind=stampFailureKind(reason);
      if (kind === 'expired') {
        const retired=await switchGroupStamp(fleet,tasks,task,policy,{text:reason,expired:true});
        fleet=retired.fleet;continue;
      }
      if(kind==='service'){const error=Error(`集章连接异常，先恢复服务：${reason}`);error.recoveryTemporary=true;throw error;}
      if (fleet.cfg.onBatchFailure !== 'skip') return { fleet, error: `${formatAccount(fleet, cid)}：${reason}` };
      fleet = await recordStampIssue(fleet, cid, reason, rallyId, !canSwitch,{temporary:kind==='temporary'});
      fleet = { ...fleet, batch: { ...fleet.batch, stampHandled: [...(fleet.batch.stampHandled ?? []), String(tid)] } };
      if (!(await commitIfActive(fleet.id, fleet))) return result(false);
      if (!canSwitch) continue;
    }
    if (!policy.stampAuto && !policy.stampRallyId && !rallyId) {
      fleet = await recordStampIssue(fleet, cid, '缺少活动 ID，无法判断完成情况', '', true);
      continue;
    }
    if(!groupSwitched && !handled && !stampFailed(task) && !satisfied){
      const checked=await confirmStampGoal(fleet,cid,task,identity,policy,deadline);fleet=checked.fleet;
      if(checked.waiting)continue;
      if(checked.decision.expired){
        const retired=await switchGroupStamp(fleet,tasks,task,policy,{text:checked.decision.error,expired:true});
        fleet=retired.fleet;continue;
      }
      if(checked.decision.done)fleet=settleStampIssue(fleet,cid,rallyId);
      else if(checked.decision.error || fleet.batch.stampSelections?.[cid]===stampProgress(checked.decision.pick)){
        const reason=checked.decision.error||'任务结束但进度未变化或目标尚未完成，等待稍后复查';
        if(fleet.cfg.onBatchFailure!=='skip')return {fleet,error:reason};
        fleet=await recordStampIssue(fleet,cid,reason,rallyId,!canSwitch,{temporary:!checked.decision.expired});
      }
      fleet={...fleet,batch:{...fleet.batch,stampHandled:[...new Set([...(fleet.batch.stampHandled??[]),String(tid)])]}};
    }
    const selectedPolicy = policy.stampAuto ? policy : { ...policy, stampRallyId: rallyId };
    const refillKey = 'stamp-refill:' + tid;
    const priorRefill = fleet.batch.taskIntents?.[refillKey];
    let picked;
    if (priorRefill) {
      picked = { config: priorRefill.config, pick: priorRefill.stampPick ?? { id: priorRefill.config?.rally_id } };
    } else {
      const next = await resolveStampNext(fleet,cid,selectedPolicy,deadline);
      fleet = next.fleet; picked = next.picked;
    }
    if(picked.waiting){fleet=observeStamp(fleet,cid,task,{state:'retry',rallyId,reason:'其他活动已处理，等待暂时不可用活动的有限复查'});continue;}
    if (picked.error) {
      if (fleet.cfg.onBatchFailure !== 'skip') return { fleet, error: picked.error };
      fleet = await recordStampIssue(fleet, cid, picked.error, rallyId, true);
      continue;
    }
    if (picked.done) {
      fleet = { ...fleet, batch: { ...fleet.batch, stampDone: [...new Set([...(fleet.batch.stampDone ?? []), cid])] } };
      continue;
    }
    if (!priorRefill && (!policy.stampAuto || fleet.batch.stampSelections?.[cid] === stampProgress(picked.pick) && !fleet.batch.stampDeferred?.[cid]?.[String(picked.pick.id)])) {
      const reason = !policy.stampAuto ? '指定活动任务已结束，但目标尚未完成' : '任务结束但进度未变化，停止重复派发';
      if (fleet.cfg.onBatchFailure !== 'skip') return { fleet, error: reason };
      fleet = await recordStampIssue(fleet, cid, reason, picked.pick.id, !canSwitch,{temporary:true});
      // Persist the exclusion and re-evaluate the next activity on the next tick.
      return result(false);
    }
    if (!priorRefill && deadline - Date.now() < STAMP_REFILL_MIN_MS) return result(false);
    let created;
    try { const result=await createJournaledTask(fleet,cid,'stamp_rally',picked.config,refillKey,picked.pick);fleet=result.fleet;created=result.task; }
    catch (error) {
      if (deps.classifyFailure(error).kind === 'auth') throw new AuthHalt(error);
      if(error.recoveryTemporary||deps.classifyFailure(error).temporary)throw error;
      // Only a preflight rejection can safely move to another collection.
      const repick = error.stampUnavailable && canSwitch;
      fleet = await loadFleet();
      if (error.stampState === 'expired' && error.stampNotSent) {
        const excluded = [...new Set([...(fleet.batch.stampExcluded?.[cid] ?? []), String(picked.pick.id)])];
        fleet = {...fleet, batch:{...fleet.batch, stampExcluded:{...fleet.batch.stampExcluded,[cid]:excluded},
          stampDone:canSwitch ? fleet.batch.stampDone : [...new Set([...(fleet.batch.stampDone ?? []),cid])]}};
        await deps.log('info',formatAccount(fleet,cid) + ' · ' + error.message);
        continue;
      }
      fleet = await recordStampIssue(fleet, cid, `集章续跑失败：${error?.message ?? error}`, picked.pick.id, !repick);
      return result(false);
    }
    if (created?.id == null) {
      fleet = await recordStampIssue(fleet, cid, '集章续跑未返回任务 ID，无法确认派发结果', picked.pick.id, true);
      return result(false);
    }
    fleet = { ...fleet, batch: { ...fleet.batch,
      taskIds: [...fleet.batch.taskIds, created.id],
      taskOwners: { ...fleet.batch.taskOwners, [String(created.id)]: cid },
      stampOwners: { ...fleet.batch.stampOwners, [String(created.id)]: cid },
      stampSelections: { ...fleet.batch.stampSelections, [cid]: stampProgress(picked.pick) },
      stampTasks: {...fleet.batch.stampTasks,[String(created.id)]:{rallyId:String(picked.pick.id),name:picked.pick.name||'',at:Date.now()}},
      stampGroupSwitch: null,
      stampBoundary: Number(cid)===Number(fleet.batch.leaderId)&&fleet.batch.stampBoundary ? {...fleet.batch.stampBoundary,baselineIds:tasks.map(t=>String(t.id)),startedAt:fleet.batch.taskIntents?.['stamp-refill:'+tid]?.at??Date.now()} : fleet.batch.stampBoundary,
    }, stats: { ...fleet.stats, tasksStarted: fleet.stats.tasksStarted + 1 } };
    fleet=resetStampFollowers(fleet,{...created,credential_id:cid},String(picked.pick.id),picked.pick.name||'');
    fleet=observeStamp(fleet,cid,created,{state:'active',rallyId:String(picked.pick.id),name:picked.pick.name||'',reason:picked.goal?.label || '已核对原派发任务'});
    if (!(await commitIfActive(fleet.id, fleet))) return result(false);
    await deps.log('info', `集章续跑：${formatAccount(fleet, cid)} → 「${picked.pick.name}」 · 活动 ${picked.pick.id} · 任务 ${created.id}（${picked.goal?.label || '已核对原派发任务'}）`);
    return result(false);
  }
  const done = cids.every(cid => (fleet.batch.stampDone ?? []).map(Number).includes(cid));
  // Retired tasks must really be terminal before another task can finish the batch.
  const settled = Object.keys(owners).every(id => byId.has(id) ? TASK_TERMINAL_STATUSES.has(String(byId.get(id).status).toLowerCase()) : !!fleet.batch.stampStopIntents?.[id]);
  return result(done && settled);
}

async function phaseSoak(fleet) {
  fleet = await refreshSoakClock(fleet);
  const stampWork = hasStampWork(fleet.cfg);
  if (fleet.cfg.battleFinish?.mode === 'status' && (!stampWork || fleet.batch.battleMonitor?.tail
    || soakRemaining(fleet) <= 0 && fleet.cfg.battleFinish.tailEnabled && !fleet.cfg.battleFinish.observeOnly)) return phaseBattleSoak(fleet, !stampWork);
  let remain = soakRemaining(fleet), allDone = false, stampsDone = !stampWork;
  if (fleet.batch.taskIds.length && remain > 0) {
    try {
      const tasks = await deps.api.listTasks({ timeoutMs: Math.max(1, Math.min(10000, remain)) });
      if (!Array.isArray(tasks)) throw new Error('任务列表返回格式异常');
      fleet=captureFleetTasks(fleet,tasks);
      if (stampWork) {
        const checked = await tickStampTasks(fleet, tasks, Math.min(remain,soakRemaining(fleet)));
        fleet = checked.fleet;
        if (checked.error) { await failCurrentBatch(fleet, checked.error, { retry: false }); return; }
        stampsDone = checked.done;
      }
      fleet = { ...fleet, batch: { ...fleet.batch, stampReadFailures: 0 } };
      const byId = new Map(tasks.map(t => [String(t.id), t]));
      const hasOtherTask = new Set(fleet.batch.taskIds.map(id => byId.get(String(id)))
        .filter(task => task && (task.type ?? task.task_type) && (task.type ?? task.task_type) !== 'nursery')
        .map(task => Number(task.credential_id)));
      let othersDone = fleet.batch.taskIds.every(id => {
        if (Object.hasOwn(fleet.batch.stampOwners ?? {}, String(id))) return true;
        const task = byId.get(String(id));
        if ((task?.type ?? task?.task_type) === 'nursery' && hasOtherTask.has(Number(task.credential_id))) return true;
        return task && TASK_TERMINAL_STATUSES.has(String(task.status).toLowerCase());
      });
      if (fleet.cfg.capacityCleanup) {
        const results = { ...fleet.capacityResults };
        for (const id of fleet.batch.taskIds) {
          const task = byId.get(String(id)), cid = fleet.batch.taskOwners?.[String(id)];
          if (cid == null || !task) continue;
          const state = String(task.status).toLowerCase();
          results[cid] = { state: state === 'completed' ? 'success' : TASK_TERMINAL_STATUSES.has(state) ? 'failed' : 'running', reason: `清理任务：${state}` };
        }
        if (fleet.cfg.tether) {
          const boundary = new Set(fleet.batch.capacityBoundary ?? []);
          for (const cid of fleet.batch.activated) {
            const matches = tasks.filter(t => Number(t.credential_id) === Number(cid)
              && (t.type ?? t.task_type) === fleet.cfg.taskTypes[0] && !boundary.has(String(t.id)));
            if (!matches.length) { results[cid] = { state: 'unknown', reason: '等待本批跟随清理任务的独立回执' }; othersDone = false; }
            else {
              const settled = matches.every(t => TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()));
              const success = matches.every(t => String(t.status).toLowerCase() === 'completed');
              results[cid] = { state: settled ? success ? 'success' : 'failed' : 'running', reason: settled ? success ? '本账号清理已完成' : '本账号清理未成功' : '本账号清理中' };
              if (!settled) othersDone = false;
            }
          }
        }
        fleet = { ...fleet, capacityResults: results };
      }
      allDone = (fleet.cfg.earlyExit || stampWork) && stampsDone && othersDone && (!stampWork || fleet.cfg.stampEndMode !== 'timer');
    } catch (err) {
      if (deps.classifyFailure(err).kind === 'auth') throw new AuthHalt(err);
      if(err.recoveryTemporary||deps.classifyFailure(err).temporary)throw err;
      const attempts = (fleet.batch.stampReadFailures ?? 0) + 1;
      fleet = { ...fleet, batch: { ...fleet.batch, stampReadFailures: attempts } };
      const reason = `任务状态读取失败 ${attempts}/3：${err?.message ?? err}`;
      await deps.log('warn', reason);
      if (stampWork && attempts >= 3) { await failCurrentBatch(fleet, reason, { retry: false }); return; }
    }
  }
  fleet = await refreshSoakClock(fleet);
  remain = soakRemaining(fleet);
  if (stampWork && remain <= 0 && !stampsDone && fleet.cfg.stampEndMode !== 'timer') {
    await failCurrentBatch(fleet, `集章达到 Timer 上限，尚未确认目标完成；涉及 ${formatAccountRange(fleet, fleet.batch.ids)}${stampIssuesText(fleet) ? '；' + stampIssuesText(fleet) : ''}`, { retry: false }); return;
  }
  if (fleet.cfg.battleFinish?.mode === 'status') return phaseBattleSoak(fleet, stampsDone && fleet.cfg.stampEndMode !== 'timer');
  if (allDone || remain <= 0) {
    if (fleet.cfg.capacityCleanup) {
      const results = { ...fleet.capacityResults };
      for (const cid of fleet.batch.activated) {
        if (!['success', 'failed', 'skipped'].includes(results[cid]?.state)) results[cid] = { state: 'unknown', reason: '达到时间上限，未确认清理完成，请核对仓库' };
        try { const ref = accountRef(fleet, cid); await deps.captureStandalone({ id: cid, label: ref.label, auth_username: ref.username, fleetId: fleet.id, batchNo: fleet.batchNo }); }
        catch (err) { results[cid] = { ...results[cid], reason: results[cid].reason + '；快照更新失败，稍后重查' }; }
        abortIfStopping();
      }
      fleet = { ...fleet, capacityResults: results };
    }
    if (unresolvedStampIssues(fleet).length) { await failCurrentBatch(fleet, stampIssuesText(fleet), { retry: false }); return; }
    if (allDone && remain > 0) await deps.log('info', `第 ${fleet.batchNo} 批任务全部完成，提前 ${Math.round(remain / 60000)} 分钟收队`);
    await transition(fleet.id, { ...fleet, phase: 'teardown', state: 'running', message: allDone ? '任务全部完成，提前收队' : 'Timer 结束，开始收队' }); return;
  }
  const wakeAt = timewin.timerWake(fleet.cfg, fleet.soakClock, stampWork ? STAMP_POLL_MS : Math.min(15000, fleet.cfg.earlyExit ? SOAK_POLL_MS : Infinity));
  await transition(fleet.id, { ...fleet, message: fleet.soakClock?.paused ? '休息期间 Timer 暂停；任务继续运行' : '挂机中…' }, wakeAt);
}

async function phaseBattleSoak(fleet, stampsDone = true) {
  const cfg = normalizeBattleFinish(fleet.cfg.battleFinish);
  const remaining = () => soakRemaining(fleet);
  const finish = async (reason, achieved = false) => {
    if (achieved) {
      fleet = { ...fleet, batch: { ...fleet.batch, completionVerified: true } };
      const unresolved = (fleet.batch.battleMonitor?.summary?.rows ?? []).filter(r=>!r.guardOnly && r.state !== 'done');
      if (unresolved.length) await deps.log('warn', `第 ${fleet.batchNo} 批达标收队；以下 ${unresolved.length} 个账号未确认完成，不计为完成、不自动补跑：${unresolved.map(r=>`${formatAccount(fleet,r.cid)}：${r.reason}`).join('；')}`);
    }
    if (unresolvedStampIssues(fleet).length) return failCurrentBatch(fleet, stampIssuesText(fleet), { retry: false });
    if (!stampsDone && hasStampWork(fleet.cfg) && fleet.cfg.stampEndMode !== 'timer')
      return failCurrentBatch(fleet, `${reason}；集章尚未确认目标完成`, { retry: false });
    await deps.log('info', `第 ${fleet.batchNo} 批：${reason}，开始正常收队（停任务 → 解编队 → 下号）`);
    if (fleet.cfg.windowEnabled) await windowEvent(fleet, '开始收队', reason);
    return transition(fleet.id, { ...fleet, phase: 'teardown', state: 'running', message: reason });
  };
  const tailAllowed = cfg.tailEnabled && !cfg.observeOnly;
  if (remaining() <= 0 && !tailAllowed) return finish('达到等待时间上限');
  if (!fleet.batch.battleMonitor) {
    if (remaining() <= 0) return finish('达到等待时间上限；旧断点缺少监控记录');
    // Older checkpoints cannot safely reconstruct the before-dispatch task boundary.
    if (!fleet.soakClock) fleet = await refreshSoakClock({ ...fleet,
      soakClock: { remainingMs: fleet.cfg.soakMs, updatedAt: Date.now(), paused: false } });
    await transition(fleet.id, { ...fleet, message: '缺少本批监控记录，本批按 Timer 收队' }, timewin.timerWake(fleet.cfg, fleet.soakClock));
    return;
  }
  const protectedNow = await keep.protectedIds();
  const excludedNow = new Set([...protectedNow, ...fleet.cfg.anchorIds].map(Number));
  const targets = fleet.batch.battleMonitor.targets.filter(row => row.guardOnly ? !protectedNow.has(Number(row.cid)) && fleet.cfg.anchorIds.includes(Number(row.cid)) : !excludedNow.has(Number(row.cid)));
  if (!targets.length) {
    if (stampsDone) return finish('本批已无需要监控的非保留小号');
    return transition(fleet.id, { ...fleet, message: '战斗监控已结束，等待集章目标完成' }, timewin.timerWake(fleet.cfg, fleet.soakClock, STAMP_POLL_MS));
  }
  fleet = { ...fleet, batch: { ...fleet.batch, battleMonitor: { ...fleet.batch.battleMonitor, targets } } };
  if (tailAllowed && remaining() <= 0 && !fleet.batch.battleMonitor.tail) {
    fleet.batch.battleMonitor.tail = { startedAt: Date.now(), deadline: Date.now() + cfg.tailMaxMs };
    if (!(await commitIfActive(fleet.id, fleet))) return;
    await deps.log('info', `第 ${fleet.batchNo} 批已到时，进入保护收尾；最长再等 ${cfg.tailMaxMs / 60000} 分钟`);
  }
  const tail = fleet.batch.battleMonitor.tail;
  if (tail && Date.now() >= tail.deadline) {
    const pending = (tail.targets ?? []).filter(row => !row.released);
    const details = pending.map(row => `${formatAccount(fleet, row.cid)}：${row.reason || '状态待确认'}`).join('；');
    await deps.log('warn', `收尾等待达到上限：${details || '未取得可靠状态'}；开始强制收队`);
    deps.pushSummary?.('warn', `第 ${fleet.batchNo} 批收尾超时`, details || '未取得可靠状态，执行严格收队。');
    return finish('达到最长收尾等待上限');
  }
  const readBudget = tail ? tail.deadline - Date.now() : remaining();
  if (readBudget < 1000) {
    // Do not issue a nearly zero-budget GET and turn a healthy endpoint into a
    // read failure. Keep the existing deadline and let its normal handler run.
    const nextCheckAt = Date.now() + Math.max(1, readBudget);
    return transition(fleet.id, { ...fleet, state: 'waiting', batch: { ...fleet.batch,
      battleMonitor: { ...fleet.batch.battleMonitor, nextCheckAt } } }, nextCheckAt);
  }
  let tasks = [], readError = '';
  try {
    tasks = await deps.api.listTasks({ noAuthRetry: true, timeoutMs: Math.min(10000, readBudget) });
    if (!Array.isArray(tasks)) throw new Error('任务列表返回格式异常');
  } catch (err) {
    const info = deps.classifyFailure(err);
    if (info.kind === 'auth') throw new AuthHalt(info.message);
    readError = `状态读取失败：${err?.message ?? err}`;
  }
  abortIfStopping();
  fleet = await refreshSoakClock(fleet);
  const old = fleet.batch.battleMonitor;
  let monitor = evaluateBattleBatch(fleet.batch, tasks, cfg, Date.now(), readError);
  monitor.failures = readError ? Math.min(8, (old.failures ?? 0) + 1) : 0;
  const uncertainRows = monitor.summary.rows.filter(r=>r.state === 'unknown' || r.state === 'error');
  const diagnosticSignature = JSON.stringify(uncertainRows.map(r=>[r.cid,r.taskId,r.reason,r.diagnostic]));
  monitor.diagnosticSignature = diagnosticSignature;
  if (uncertainRows.length && diagnosticSignature !== old.diagnosticSignature) {
    for (const row of uncertainRows) {
      const role = row.guardOnly ? '大号保护' : (fleet.batch.soloIds ?? []).map(Number).includes(Number(row.cid)) ? '独立小号' : Number(row.cid) === Number(fleet.batch.leaderId) ? '车头' : fleet.batch.tethered.map(Number).includes(Number(row.cid)) ? '跟随' : '独立执行';
      const d = row.diagnostic;
      await deps.log('warn', `战斗状态待核对：${formatAccount(fleet,row.cid)} · CID ${row.cid} · ${role} · 任务 ${row.taskId??'未绑定'}：${row.reason}${d ? `；max_raids=${d.target??'缺失'}，胜=${d.won??'缺失'}，负=${d.lost??'缺失'}，任务状态=${d.status||'缺失'}` : ''}`);
    }
  }

  // Persist auto-generated follower tasks for cleanup too, even if they later roll
  // out of the 200-row window. Never add protected/anchor records to this ledger.
  const owners = { ...fleet.batch.taskOwners };
  const ids = new Map(fleet.batch.taskIds.map(id => [String(id), id]));
  for (const [cid, tid] of Object.entries(monitor.bindings)) {
    if (excludedNow.has(Number(cid))) continue;
    owners[tid] = Number(cid);
    if (!ids.has(String(tid))) ids.set(String(tid), tasks.find(t => String(t.id) === String(tid))?.id ?? tid);
  }
  fleet = { ...fleet, batch: { ...fleet.batch, taskIds: [...ids.values()], taskOwners: owners, battleMonitor: monitor } };
  if (tailAllowed && remaining() <= 0) {
    monitor.tail = evaluateBattleTail(old.tail, monitor.summary, cfg.raidCountEnabled ? { ...cfg, protectAllBattles:true } : cfg);
    // A newly protected/anchor account must never remain in our cleanup wait set.
    monitor.tail.targets = monitor.tail.targets.filter(row => !protectedNow.has(Number(row.cid)));
    monitor.tail.ready = monitor.tail.targets.every(row => row.released);
    fleet = { ...fleet, batch: { ...fleet.batch, battleMonitor: monitor } };
    if (!(await commitIfActive(fleet.id, fleet))) return;
    if (monitor.tail.ready) return finish('当前战斗与抓奖励已收尾');
    const pending = monitor.tail.targets.filter(row => !row.released);
    const nextCheckAt = Math.min(monitor.tail.deadline, Date.now() + (readError ? Math.max(cfg.pollMs, 10000) : cfg.confirmMs));
    monitor.nextCheckAt = nextCheckAt;
    const signature = JSON.stringify(pending.map(row => [row.cid, row.activity, row.reason]));
    if (signature !== old.tail?.signature) {
      monitor.tail.signature = signature;
      await deps.log(readError ? 'warn' : 'info', `到时收尾：等待 ${pending.length} 个账号；${pending.map(row => `${formatAccount(fleet,row.cid)}：${row.reason}`).join('；')}`);
    }
    return transition(fleet.id, { ...fleet, state: 'waiting', message: `已到时 · 等待 ${pending.length} 个账号收尾`,
      batch: { ...fleet.batch, battleMonitor: monitor } }, nextCheckAt);
  }
  if (remaining() <= 0) return finish('达到等待时间上限');
  if (stampsDone && monitor.summary.confirmed && !cfg.observeOnly) return finish(`${battleProgressText(monitor.summary)}，复核通过`, true);
  const delayMs = readError ? Math.min(300000, Math.max(30000, cfg.pollMs) * 2 ** (monitor.failures - 1))
    : monitor.summary.ready && !monitor.summary.confirmed ? cfg.confirmMs : cfg.pollMs;
  const nextCheckAt = timewin.timerWake(fleet.cfg, fleet.soakClock, hasStampWork(fleet.cfg) ? Math.min(STAMP_POLL_MS, delayMs) : delayMs);
  monitor = { ...monitor, nextCheckAt };
  const signature = summary => summary && [summary.done, summary.total, summary.unknown, summary.errors, summary.confirmed, summary.battling, summary.catching, summary.waitingForBattle].join(':');
  if (signature(old.summary) !== signature(monitor.summary) || readError || old.failures) {
    await deps.log(readError ? 'warn' : 'info', `${battleProgressText(monitor.summary)}${readError ? `；${readError}，${Math.ceil((nextCheckAt - Date.now()) / 1000)}s 后重查（第 ${monitor.failures} 次）` : old.failures ? '；状态读取已恢复' : ''}`);
    if (fleet.cfg.windowEnabled && monitor.summary.waitingForBattle && !old.summary?.waitingForBattle)
      await windowEvent(fleet, '达到门槛，等待战斗结束', battleProgressText(monitor.summary));
  }
  if (readError && !old.failures) deps.pushSummary?.('warn', '战斗状态读取中断',
    `第 ${fleet.batchNo} 批：${readError}；保留当前批次，退避后重查，未把旧状态当作完成。`);
  if (!readError && old.failures) deps.pushSummary?.('ok', '战斗状态读取已恢复',
    `第 ${fleet.batchNo} 批已读到新的服务端状态，继续当前批次。`);
  await transition(fleet.id, { ...fleet, batch: { ...fleet.batch, battleMonitor: monitor }, state: 'waiting',
    message: readError ? `${readError}；保留第 ${fleet.batchNo} 批，${Math.max(1, Math.ceil((nextCheckAt - Date.now()) / 1000))}s 后自动重查`
      : `${cfg.observeOnly ? '仅观察 · ' : ''}${battleProgressText(monitor.summary)}${monitor.summary.ready && !monitor.summary.confirmed ? ' · 等待复核' : ''}` }, nextCheckAt);
}

/**
 * teardown 的实际执行体（§3.2/§7.5，顺序不可颠倒）：
 *   停任务 → 等 500ms → untether → deactivate；撞 automation_active 说明任务没停干净，
 *   回到停任务再来一轮（最多 3 轮）→ 复查仍在线的重试一次。
 * phase 路径与 stopFleet 共用这一份。全程幂等，SW 中途被杀重入无害。
 */
async function readCleanupTasks() {
  const tasks = await deps.api.listTasks({timeoutMs:10000});
  if (!Array.isArray(tasks)) throw Object.assign(Error('收队任务列表无效，等待重新读取'),{recoveryTemporary:true});
  return tasks;
}
async function readCleanupSessions() {
  const status = await deps.api.sessionStatus({timeoutMs:10000});
  if (!Array.isArray(status?.sessions)) throw Object.assign(Error('收队会话列表无效，不能确认下线'),{recoveryTemporary:true});
  return status;
}
async function runTeardown(fleet, { dedicatedStop = false } = {}) {
  // Historical IDs stay in the checkpoint for reports and "retry this
  // batch". After verified release a sibling may already own them.
  if (fleet.group && releasedBatch(fleet)) return {verified:true,leaked:0,leakedIds:[]};
  const protectedSet = await keep.protectedIds();
  const anchorIds = fleet.cfg?.anchorIds ?? [];
  const anchorSet = new Set(anchorIds.map(Number));
  const b = fleet.batch;
  // 下号目标 = 本批候选 ∪ 确认上线的（宁多勿漏：connect 中途被停时 activated 可能没落盘）。
  // 保留号与打团大号双保险剔除：大号常驻在线，任何情况下都不许被下线。
  const batchCreds = new Set(
    [...b.ids, ...b.activated].filter((id) => !protectedSet.has(id) && !anchorSet.has(Number(id))
      && (!fleet.group || fleet.group.ownedIds.includes(Number(id)))),
  );

  // ⓪ 每批结束先收互动大号：主大号 → 副大号，严格串行并确认终态；
  // 大号只停任务、绝不下线，下一批还要再次参加互动。
  if (anchorIds.length) {
    await stopAnchorsSerial(fleet, {
      context: `第 ${fleet.batchNo} 批结束`,
      timeoutMs: 90_000,
      dedicatedStop,
    });
  }

  // ① 停任务：按"本批号身上 running|paused|pending"过滤（比只记 taskIds 更兜底——
  //    SW 生死后内存记账可能残缺，服务端归属才是真相）。失败吞掉：任务可能已自己跑完。
  const stopBatchTasks = async () => {
    let tasks = [];
    try {
      tasks = await readCleanupTasks();
    } catch (err) {
      if (deps.classifyFailure(err).kind === 'auth') throw new AuthHalt(err);
      await deps.log('warn', `收队：拉任务列表失败，退回按本批 taskIds 停：${err?.message ?? err}`);
      return mapConcurrent([...new Set(b.taskIds ?? [])], 6, (tid) => deps.api.stopTask(tid));
    }
    // 关键：判定用"**不在终态**"而不是"在 running|paused|pending 里"。
    // 第一轮停过之后，任务状态往往变成 stopping / terminating 这类中间态 ——
    // 既不在 ACTIVE 白名单里，也不在终态集合里，旧写法会认为"没有要停的"，
    // 于是第 2、3 轮完全空转，只是又 deactivate 了一遍。这是号退不掉的主因之一。
    const targets = new Set(tasks
      // 服务端有时把 credential_id 序列化成字符串；本地冻结池用的是数字。
      // 不统一类型会把仍在 stopping/running 的任务误判成“本批没有任务”，
      // 于是所谓等待 30 秒会在两秒内结束，随后疯狂 deactivate 并撞 automation_active。
      .filter((t) => (batchCreds.has(Number(t.credential_id)) || anchorSet.has(Number(t.credential_id)))
        && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))
      .map((t) => t.id));
    // listTasks 只返回最近 200 条，不能因为请求成功就丢掉持久 task ledger。
    // 已滚出窗口的任务仍要发幂等 Stop；若它已经结束，服务端会安全地忽略。
    const owners = b.taskOwners ?? {};
    for (const tid of b.taskIds ?? []) {
      const owner = Number(owners[String(tid)]);
      if (!Number.isFinite(owner) || batchCreds.has(owner) || anchorSet.has(owner)) targets.add(tid);
    }
    if (!targets.size) return [];
    return mapConcurrent([...targets], 6, (tid) => deps.api.stopTask(tid));
  };

  /**
   * 等这批号身上的任务真正落终态，而不是 sleep 一个固定值再赌。
   *
   * stopTask 回 200 只代表"服务端收到了停止指令"。raider 打到一半的团战，
   * 服务端要把这局结算掉才会落终态，可能要几十秒。旧版三轮各 sleep 500ms，
   * 合计 1.5 秒 —— 在服务端眼里这三次是同一瞬间，当然三次都被拒。
   *
   * @returns {Promise<number>} 仍未落终态的任务数（0 表示干净了）
   */
  const waitTasksSettled = async (creds, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    let pendingCount = 0;
    for (;;) {
      let tasks;
      try {
        tasks = await readCleanupTasks();
      } catch {
        return -1; // 拉不到列表就别死等，交给下一轮 deactivate 去试
      }
      pendingCount = tasks.filter(
        (t) => creds.has(Number(t.credential_id))
          && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()),
      ).length;
      if (pendingCount === 0) return 0;
      if (Date.now() >= deadline) return pendingCount;
      // 普通 phase 遇到停止请求要把控制权交给 stopFleet；但 stopFleet 自己发起的
      // dedicated teardown 绝不能再被同一面 stopRequested 旗打断。
      if (stopRequested && !dedicatedStop) return pendingCount;
      await delay(SETTLE_POLL_MS);
    }
  };

  // ③ 解编队：follower 名单以服务端 tethered_to === leaderId 为准，batch.tethered 只作兜底
  const untetherAll = async () => {
    let followers = null;
    try {
      const status = await readCleanupSessions();
      // 状态接口读成功时只相信“现在仍然 tether”的账号。b.tethered 是本批历史账本，
      // 上一轮已经解编队后不会自动变空；继续用它会在每次严格清场时重复 untether。
      followers = new Set();
      if (b.leaderId != null) {
        for (const s of status?.sessions ?? []) {
          if (Number(s.tethered_to) === Number(b.leaderId)) followers.add(Number(s.credential_id));
        }
      }
    } catch {
      // 只有状态接口失败时才退回本批历史账本。
      followers = new Set((b.tethered ?? []).map(Number).filter(Number.isFinite));
    }
    if (!followers.size) return;
    // 保留号可能因为手动操作或上一轮残留挂在本批车头下面。反查 tethered_to 时
    // 会把它们一起捞进来，旧版没过滤，收队时就把保留号 untether 掉了。
    const list = [...followers].filter((id) => !protectedSet.has(id) && !anchorSet.has(Number(id))
      && (!fleet.group || batchCreds.has(id)));
    if (!list.length) return;
    const results = await mapConcurrent(list, list.length, (fid) => deps.api.untether(fid));
    throwIfAuth(results);
    for (let i = 0; i < results.length; i++) {
      if (!results[i].ok) {
        const message = String(results[i].error?.message ?? results[i].error ?? '');
        // 幂等成功：它已经不在编队里，正是我们想要的最终状态；继续 deactivate。
        if (/session\s+is\s+not\s+tethered|not\s+tethered/i.test(message)) continue;
        await deps.log('warn', `✗ untether 失败 [${list[i]}]：${message}`);
      }
    }
  };

  let pending = [...batchCreds];
  let untethered = false;
  const maxRounds = dedicatedStop ? STOP_SETTLE_MS.length : TEARDOWN_ROUNDS;
  for (let round = 0; round < maxRounds && pending.length; round++) {
    // 大号也纳入"等任务真停"：同一场团，等小号时顺带就等到了
    const pendingSet = new Set([...pending, ...anchorIds]);
    await stopBatchTasks();

    // 等任务**真正**落终态，退避逐轮拉长。旧版是固定 delay(500)，
    // 对 raider 这类要结算的任务等于没等。
    if (!dedicatedStop) abortIfStopping(); // 手动停止自己的 teardown 不得被自己打断
    // 手动停止用短退避：用户在等结果，不能让他干等四分钟
    const settleTable = dedicatedStop ? STOP_SETTLE_MS : TEARDOWN_SETTLE_MS;
    const settleMs = settleTable[Math.min(round, settleTable.length - 1)];
    const left = await waitTasksSettled(pendingSet, settleMs);
    if (left > 0) {
      await deps.log('info', `收队：等待 ${Math.round(settleMs / 1000)}s 后仍有 ${left} 个任务未落终态，先试下号`);
    }
    await delay(500); // 站点前端同款（§7.5）：落终态后再给服务端一点点收尾时间

    if(deps.captureCollectionAudit)for(const cid of [...new Set([...pending,...anchorIds])]){
      if(!dedicatedStop)abortIfStopping();
      try{await deps.captureCollectionAudit(fleet,cid,'after',{shouldCancel:()=>stopRequested,skipReason:dedicatedStop?'手动停止或抢断，优先收队，未采集结束值':left>0?'未确认任务终态，结束值未采集':null});}catch(error){await deps.log('warn','任务后对账读取失败：'+error.message);}
    }
    if (!untethered) {
      await untetherAll();
      untethered = true;
    }
    if (!dedicatedStop && !stopRequested && !left && batchHealthWanted(fleet,true)) {
      fleet=await healFleetBatch(fleet,[...new Set([...b.activated,...anchorIds])],await deps.api.sessionStatus(),true);
    }
    const results = await mapConcurrent(pending, 8, (id) => deps.api.deactivate(id));
    throwIfAuth(results);
    const busy = [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      // automation_active 按 code 判（别用 message 正则）：任务没停干净，整轮重来
      if (!r.ok && r.error instanceof ApiError && r.error.automationActive) busy.push(pending[i]);
    }
    if (busy.length) {
      const isLast = round === maxRounds - 1;
      // 旧版打的是 round + 2，最后一轮会显示成"重试第 4 轮"，但其实根本没有第 4 轮。
      await deps.log('warn', isLast
        ? `收队：${busy.length} 个号因任务未停被拒绝下号，已是最后一轮（共 ${maxRounds} 轮）`
        : `收队：${busy.length} 个号因任务未停被拒绝下号（第 ${round + 1}/${maxRounds} 轮），继续重试`);
    }
    pending = busy;
  }

  // ⑤ 复查：本批仍在线的重试一次 deactivate，最后必须连续两次读取都干净。
  // 单次空列表可能只是 session 状态正在切换；稳定双读可挡住“复查刚结束又晚到上线”的竞态。
  let leaked = 0;
  let leakedIds = [];
  let verified = false;
  try {
    const after = await readCleanupSessions();
    const online = new Set((after?.sessions ?? []).map((s) => Number(s.credential_id)));
    let leftovers = [...batchCreds].filter((id) => online.has(id));
    if (leftovers.length) {
      // 最后一次机会：再等一段完整的结算时间，然后停任务 + 下号一起来一遍。
      await deps.log('warn', `收队复查：${leftovers.length} 个号仍在线，等 30s 做最后一次清理`);
      const set = new Set(leftovers);
      await stopBatchTasks();
      await waitTasksSettled(set, dedicatedStop ? 10_000 : 30_000);
      await mapConcurrent(leftovers, 8, (id) => deps.api.deactivate(id));
    }
    let stableLeft = leftovers;
    for (let check = 0; check < 2; check += 1) {
      if (check) await delay(1_500);
      const verifyStatus = await readCleanupSessions();
      const verifyOnline = new Set((verifyStatus?.sessions ?? []).map((s) => Number(s.credential_id)));
      stableLeft = [...batchCreds].filter((id) => verifyOnline.has(id));
      if (stableLeft.length) break;
    }
    verified = true;
    leaked = stableLeft.length;
    leakedIds = stableLeft.slice();
    if (leaked) {
      await deps.log('error', `⚠ 收队后仍有 ${leaked} 个号未能下线：${formatAccounts(fleet, stableLeft)}。后台不会放行新操作。`);
    } else if (leftovers.length) {
      await deps.log('info', '收队复查：最后一次清理成功，并已通过两次稳定复核');
    }
  } catch (err) {
    await deps.log('warn', `收队复查失败：${err?.message ?? err}`);
  }
  return { leaked, leakedIds, verified };
}

/** teardown phase：执行收队后进 gap，批次计数在这里归账。 */
async function phaseTeardown(fleet) {
  const { leaked, leakedIds = [], verified } = await runTeardown(fleet);
  // Keep the display's final online count tied to the actual cleanup readback.
  // This snapshot does not change cleanup gates or task ownership.
  if(verified)fleet={...fleet,batch:{...fleet.batch,cleanupSnapshot:{at:Date.now(),ids:leakedIds}}};

  // 状态接口读不回来时，“没看见残留”不等于“已经干净”。这里必须停在 teardown
  // 继续复核，不能带着未知状态推进下一批或释放全局互斥锁。
  if (!verified) {
    const cleanupAttempt = (fleet.cleanupAttempt || 0) + 1;
    if (cleanupAttempt < fleet.cfg.cleanupAttempts) {
      await deps.log('warn', `↻ 清场状态复核 ${cleanupAttempt}/${fleet.cfg.cleanupAttempts} 失败；30s 后重新复核，不连接新账号`);
      await transition(fleet.id, {
        ...fleet,
        cleanupAttempt,
        phase: 'teardown',
        state: 'waiting',
        message: '无法确认清场结果，等待重新复核',
      }, Date.now() + 30_000);
      return;
    }

    const reason = `连续 ${fleet.cfg.cleanupAttempts} 次无法确认清场结果`;
    await deps.log('error', `⛔ ${reason}；已暂停，绝不连接下一批`);
    deps.pushSummary?.('error', '清场复核失败', reason);
    await transition(fleet.id, {
      ...fleet,
      cleanupAttempt,
      state: 'error',
      phase: 'teardown',
      message: reason,
    });
    return;
  }

  // 严格清场：只要还有未保护账号在线，就绝不能进入下一批。
  if ((fleet.cfg.strictBatch || fleet.relay || fleet.group) && leaked) {
    const cleanupAttempt = (fleet.cleanupAttempt || 0) + 1;
    if (cleanupAttempt < fleet.cfg.cleanupAttempts) {
      await deps.log('warn', `↻ 严格清场 ${cleanupAttempt}/${fleet.cfg.cleanupAttempts} 后仍残留 ${leaked} 个账号；30s 后继续清理，不连接新账号`);
      await transition(fleet.id, {
        ...fleet,
        cleanupAttempt,
        phase: 'teardown',
        state: 'waiting',
        message: `严格清场未完成（${leaked} 个残留），等待再次清理`,
      }, Date.now() + 30_000);
      return;
    }

    const reason = `严格清场连续 ${fleet.cfg.cleanupAttempts} 次仍有 ${leaked} 个账号未退出`;
    const failed = {
      ...fleet,
      cleanupAttempt,
      forcedBatchIds: fleet.batch.ids.slice(),
      state: 'error',
      phase: 'teardown',
      message: reason,
      stats: { ...fleet.stats, failed: fleet.stats.failed + leaked },
    };
    await deps.log('error', `⛔ ${reason}；已暂停，绝不连接下一批`);
    deps.pushSummary?.('error', '严格清场失败', reason);
    await transition(fleet.id, failed);
    return;
  }

  if(fleet.relay&&(relayNoAdmission(fleet)||fleet.relay.draining)&&!leaked){
    fleet={...fleet,batch:{...fleet.batch,accounted:!(fleet.relay.returnIds?.length)},teardownDone:true};
    return finishRelayHold(fleet);
  }

  // 任一连接 / Tether / 任务启动不完整：清场成功后重做完全相同的一批。
  if (fleet.batchFailure) {
    const ids = fleet.batch.ids.slice();
    const { reason, final } = fleet.batchFailure;
    if (final) {
      const attemptsText = `${fleet.batchAttempt}/${fleet.cfg.batchAttempts}`;
      const sumFields = [
        { name: '账号序号', value: formatAccountRange(fleet, ids) },
        { name: '本批账号数', value: String(ids.length) },
        { name: '尝试次数', value: attemptsText },
        { name: '失败原因', value: String(reason).slice(0, 300), inline: false },
        { name: '本批账号', value: formatAccounts(fleet, ids), inline: false },
      ];

      // ——— 跳过模式：一批出问题不该让后面几十上百批全不跑 ———
      if (fleet.cfg.onBatchFailure === 'skip') {
        fleet.batch.accounted=true;captureRunInsights(fleet);
        const skipped = [...(fleet.skippedIds ?? []), ...ids];
        await deps.log('warn',
          `⏭ 第 ${fleet.batchNo} 批已清场，${attemptsText} 次仍不完整：${reason}；`
          + `按设置【跳过这一批继续跑】，已记录 ${ids.length} 个号，轮换结束时统一汇报`);
        deps.pushSummary?.('warn', `⏭ 第 ${fleet.batchNo} 批已跳过`,
          '这一批重试到上限仍不完整，已清场并跳过，轮换继续跑后面的批次。',
          [...sumFields, { name: '累计跳过账号', value: String(skipped.length), inline: false }]);
        await transition(fleet.id, {
          ...fleet,
          forcedBatchIds: [],          // 放弃这批，不再重试
          batchAttempt: 1,
          cleanupAttempt: 0,
          batchFailure: null,
          batch: emptyBatch(),
          skippedIds: skipped,
          stats: {
            ...fleet.stats,
            batches: fleet.stats.batches + 1,
            skippedBatches: (fleet.stats.skippedBatches ?? 0) + 1,
            failed: fleet.stats.failed + ids.length,
          },
          phase: 'gap', state: 'running',
          message: `第 ${fleet.batchNo} 批已跳过（${reason}），继续下一批`,
        });
        return;
      }

      // ——— 停下模式（默认）———
      const failed = {
        ...fleet,
        forcedBatchIds: ids,
        cleanupAttempt: 0,
        state: 'error',
        phase: 'teardown',
        message: `同批达到 ${fleet.cfg.batchAttempts} 次上限：${reason}`,
      };
      await deps.log('error', `⛔ 第 ${fleet.batchNo} 批已清场，但达到 ${fleet.cfg.batchAttempts} 次整体重试上限：${reason}；已暂停，不推进下一批`);
      deps.pushSummary?.('error', `⛔ 第 ${fleet.batchNo} 批已暂停`,
        '这一批重试到上限仍不完整，整个轮换已停下等你处理。'
        + '若希望这种情况自动跳过继续跑，去轮换页把「批次失败后」改成「跳过继续」。',
        sumFields);
      await transition(fleet.id, failed);
      return;
    }

    const nextAttempt = (fleet.batchAttempt || 1) + 1;
    await deps.log('warn', `↻ 第 ${fleet.batchNo} 批清场完成；3s 后按冻结名单原批重试 ${nextAttempt}/${fleet.cfg.batchAttempts}：${formatAccounts(fleet, ids)}`);
    await transition(fleet.id, {
      ...fleet,
      phase: 'connect',
      state: 'waiting',
      forcedBatchIds: ids,
      batchAttempt: nextAttempt,
      cleanupAttempt: 0,
      batchFailure: null,
      batch: emptyBatch(),
      message: `等待重试同一批 ${nextAttempt}/${fleet.cfg.batchAttempts}`,
    }, Date.now() + 3_000);
    return;
  }

  const stats = {
    ...fleet.stats,
    batches: fleet.stats.batches + 1,
    failed: fleet.stats.failed + leaked,
  };
  const next = {
    ...fleet, stats,
    batch: { ...fleet.batch, accounted: true },
    batchAttempt: 1,
    cleanupAttempt: 0,
    batchFailure: null,
    phase: 'gap', state: 'running',
    message: leaked ? `第 ${fleet.batchNo} 批收队完成（${leaked} 个号未下线）` : `第 ${fleet.batchNo} 批收队完成`,
  };
  // 收队是最容易出问题也最需要留痕的一步（残留会连累下一批的容量计算），必须写日志
  await deps.log(leaked ? 'warn' : 'info', leaked
    ? `⚠ 第 ${fleet.batchNo} 批收队完成，但 ${leaked} 个号未能下线：${formatAccounts(fleet, leakedIds)}`
    : `第 ${fleet.batchNo} 批收队完成，本批账号已全部下线：${formatAccounts(fleet, fleet.batch.ids)}`);
  // 结构化字段而不是一坨换行文本：Discord 会把 inline 字段三个一行排好，
  // 长内容单独成行。之前全塞在 description 里，又长又难扫。
  const st = fleet.stats ?? {};
  deps.pushSummary?.(
    leaked ? 'warn' : 'ok',
    `${leaked ? '⚠' : '✅'} 第 ${fleet.batchNo} 批完成`,
    leaked
      ? `轮次 ${fleet.loop + 1}/${fleet.cfg.loops} 的本批已完成，但清场未干净。`
      : `轮次 ${fleet.loop + 1}/${fleet.cfg.loops} 的本批已完成并清理未保留账号。`,
    [
      { name: '账号序号', value: formatAccountRange(fleet, fleet.batch.ids) },
      { name: '本批账号数', value: String(fleet.batch.ids.length) },
      { name: '尝试次数', value: `${fleet.batchAttempt ?? 1}/${fleet.cfg.batchAttempts}` },
      { name: '池内进度', value: `${fleet.cursor}/${fleet.cfg.poolIds.length}` },
      { name: '本批任务', value: String(fleet.batch.taskIds?.length ?? 0) },
      { name: '清场', value: leaked ? `⚠ 仍有 ${leaked} 个未退出` : '全部已退出' },
      { name: '任务顺序', value: taskSummary(fleet.cfg), inline: false },
      { name: `本批账号（${fleet.batch.ids.length}）`, value: formatAccounts(fleet, fleet.batch.ids), inline: false },
      leaked ? { name: '未退出账号', value: formatAccounts(fleet, leakedIds), inline: false } : null,
      { name: '累计', value: `${st.batches ?? 0} 批 · ${st.accountsRun ?? 0} 号 · ${st.tasksStarted ?? 0} 任务 · 失败 ${st.failed ?? 0} · 隔离 ${st.quarantined ?? 0}`, inline: false },
    ].filter(Boolean),
  );
  await transition(fleet.id, next);
}

/** gap：轮次/游标推进 + 批间等待。 */
async function phaseGap(fleet) {
  if(await handleRelayBoundary(fleet))return;
  if(fleet.cfg.refill?.sparringWinner && fleet.refill)fleet.sparringResult=sparringResults(fleet.refill.results);
  fleet={...fleet,refill:null};
  let cfg = fleet.cfg;
  let { loop, cursor } = fleet;
  let deferred = [...fleet.deferred];
  const stillQueued = new Set(deferred);
  fleet.retryCountedIds = (fleet.retryCountedIds ?? []).filter(id => stillQueued.has(id));
  const stats = { ...fleet.stats };
  let symbiosis = fleet.symbiosis;

  if (cursor >= cfg.poolIds.length) {
    // 上一批真跑了活（batch.ids 非空）且还有顺延号 → 同一轮内再补一批；
    // 上一批空转（挑不出人）说明顺延号仍在冷却 → 丢弃收轮，避免 gap↔connect 空转死循环
    const retryDeferred = deferred.length && (fleet.batch.ids.length > 0 || fleet.avoidance?.waiting > 0);
    if (!retryDeferred) {
      if (deferred.length) {
        await deps.log('warn', `本轮结束：${deferred.length} 个号整轮处于冷却被跳过：${formatAccounts(fleet, deferred)}`);
        deferred = [];
      }
      fleet.retryCountedIds = [];
      stats.loopsDone += 1;
      loop += 1;
      if (loop >= cfg.loops) {
        // 3.16.21 式共生：当前任务页的全部账号与轮数跑完，清场后才进入下一页。
        // 到最后一页后再回到第一页，直到共生整体轮数完成。
        if (symbiosis?.enabled) {
          let pageIndex = symbiosis.pageIndex + 1;
          let outerLoop = symbiosis.outerLoop;
          if (pageIndex >= symbiosis.pages.length) {
            pageIndex = 0;
            outerLoop += 1;
          }
          if (outerLoop < symbiosis.outerLoops) {
            symbiosis = { ...symbiosis, pageIndex, outerLoop };
            cfg = symbiosis.pages[pageIndex].cfg;
            loop = 0;
            cursor = 0;
            deferred = [];
            // ——— 刚跑完的那一页，单独发一条汇总 ———
            // 共生 5 页跑 3 小时，只在最后给一条总结等于什么都没说：
            // 你不知道是哪一页慢、哪一页失败多。每页跑完就结一次账。
            {
              const donePage = fleet.symbiosis.pages[fleet.symbiosis.pageIndex];
              const base = fleet.pageStatsBase ?? { batches: 0, accountsRun: 0, tasksStarted: 0, failed: 0, quarantined: 0 };
              const pageElapsed = Date.now() - (fleet.pageStartedAt ?? fleet.startedAt ?? Date.now());
              const d = {
                batches: stats.batches - (base.batches ?? 0),
                accountsRun: stats.accountsRun - (base.accountsRun ?? 0),
                tasksStarted: stats.tasksStarted - (base.tasksStarted ?? 0),
                failed: stats.failed - (base.failed ?? 0),
                quarantined: stats.quarantined - (base.quarantined ?? 0),
              };
              const doneCfg = donePage?.cfg ?? fleet.cfg;
              await deps.log('info',
                `✅ 共生任务页 ${fleet.symbiosis.pageIndex + 1}/${fleet.symbiosis.pages.length}「${donePage?.name ?? '?'}」完成：`
                + `${d.batches} 批 / ${d.accountsRun} 个号 / ${d.tasksStarted} 个任务，失败 ${d.failed}，耗时 ${formatElapsed(pageElapsed)}`);
              deps.pushSummary?.(d.failed ? 'warn' : 'ok',
                `✅ 任务页 ${fleet.symbiosis.pageIndex + 1}/${fleet.symbiosis.pages.length}「${donePage?.name ?? '?'}」完成`,
                `这一页的全部账号与轮数已跑完并清场，接下来进入下一页。`,
                [
                  { name: '耗时', value: formatElapsed(pageElapsed) },
                  { name: '批次', value: String(d.batches) },
                  { name: '账号数', value: String(d.accountsRun) },
                  { name: '任务数', value: String(d.tasksStarted) },
                  { name: '失败', value: String(d.failed) },
                  { name: '隔离', value: String(d.quarantined) },
                  { name: '固定范围', value: formatAccountRange(fleet, doneCfg.poolIds), inline: false },
                  { name: '任务顺序', value: taskSummary(doneCfg), inline: false },
                ]);
            }

            const pageName = symbiosis.pages[pageIndex].name;
            await deps.log('info', `共生切页：整体 ${outerLoop + 1}/${symbiosis.outerLoops}，任务页 ${pageIndex + 1}/${symbiosis.pages.length}「${pageName}」，任务 [${taskSummary(cfg)}]`);
            deps.pushSummary?.('info',
              `▶ 任务页 ${pageIndex + 1}/${symbiosis.pages.length}「${pageName}」开始`,
              `整体第 ${outerLoop + 1}/${symbiosis.outerLoops} 轮。`,
              [
                { name: '账号数', value: String(cfg.poolIds.length) },
                { name: '内层轮数', value: String(cfg.loops) },
                { name: '挂机', value: `${formatMinutes(cfg.soakMs)} 分钟` },
                { name: '固定范围', value: formatAccountRange(fleet, cfg.poolIds), inline: false },
                { name: '任务顺序', value: taskSummary(cfg), inline: false },
              ]);
            await transition(fleet.id, {
              ...fleet,
              cfg,
              symbiosis,
              loop,
              cursor,
              deferred,
              quarantine: {},
              stats,
              batch: emptyBatch(),
              forcedBatchIds: [],
              batchAttempt: 1,
              cleanupAttempt: 0,
              pageStartedAt: Date.now(),
              pageStatsBase: { ...stats },   // 新一页从这里开始算账
              phase: 'connect',
              state: cfg.batchGapMs > 0 ? 'waiting' : 'running',
              message: `共生任务页 ${pageIndex + 1}/${symbiosis.pages.length}「${pageName}」准备开始`,
            }, Date.now() + Math.max(NEXT_PHASE_MS, cfg.batchGapMs));
            return;
          }
        }

        // 共生的最后一页也要单独结一次账，否则最后那页永远没有自己的汇总
        if (symbiosis?.enabled) {
          const lastPage = symbiosis.pages[symbiosis.pageIndex];
          const base = fleet.pageStatsBase ?? { batches: 0, accountsRun: 0, tasksStarted: 0, failed: 0, quarantined: 0 };
          const pageElapsed = Date.now() - (fleet.pageStartedAt ?? fleet.startedAt ?? Date.now());
          const d = {
            batches: stats.batches - (base.batches ?? 0),
            accountsRun: stats.accountsRun - (base.accountsRun ?? 0),
            tasksStarted: stats.tasksStarted - (base.tasksStarted ?? 0),
            failed: stats.failed - (base.failed ?? 0),
          };
          await deps.log('info',
            `✅ 共生任务页 ${symbiosis.pageIndex + 1}/${symbiosis.pages.length}「${lastPage?.name ?? '?'}」完成：`
            + `${d.batches} 批 / ${d.accountsRun} 个号 / ${d.tasksStarted} 个任务，失败 ${d.failed}，耗时 ${formatElapsed(pageElapsed)}`);
          deps.pushSummary?.(d.failed ? 'warn' : 'ok',
            `✅ 任务页 ${symbiosis.pageIndex + 1}/${symbiosis.pages.length}「${lastPage?.name ?? '?'}」完成`,
            '这是最后一页，接下来是整体汇总。',
            [
              { name: '耗时', value: formatElapsed(pageElapsed) },
              { name: '批次', value: String(d.batches) },
              { name: '账号数', value: String(d.accountsRun) },
              { name: '任务数', value: String(d.tasksStarted) },
              { name: '失败', value: String(d.failed) },
              { name: '任务顺序', value: taskSummary(lastPage?.cfg ?? cfg), inline: false },
            ]);
        }

        const totalElapsed = Date.now() - (fleet.startedAt ?? Date.now());
        const done = {
          ...fleet, loop, deferred, stats, symbiosis,
          state: 'done', phase: 'gap',
          message: `轮换完成：${stats.batches} 批 / ${stats.accountsRun} 个号 / ${stats.tasksStarted} 个任务，失败 ${stats.failed}，耗时 ${formatElapsed(totalElapsed)}`,
        };
        if(fleet.pairReleased)done.message+=' · 大小号位置已释放';
        await deps.log('info', done.message);

        // 结构化字段，不再是一坨换行文本 —— Discord 会把 inline 字段三个一行排好
        const skippedIds = fleet.skippedIds ?? [];
        const sumFields = [
          { name: '耗时', value: formatElapsed(totalElapsed) },
          { name: '完成批次', value: String(stats.batches) },
          { name: '整批跳过', value: String(stats.skippedBatches ?? 0) },
          { name: '账号数', value: String(stats.accountsRun) },
          { name: '任务数', value: String(stats.tasksStarted) },
          { name: '失败 / 隔离', value: `${stats.failed} / ${stats.quarantined}` },
        ];
        if (symbiosis?.enabled) {
          sumFields.push({
            name: '共生',
            value: `${symbiosis.pages.length} 个任务页 × 整体 ${symbiosis.outerLoops} 轮`,
            inline: false,
          });
          sumFields.push({
            name: '各任务页',
            value: symbiosis.pages
              .map((pg, i) => `${i + 1}. ${pg.name}｜${taskSummary(pg.cfg)}｜${pg.cfg.poolIds.length} 个号`)
              .join('\n')
              .slice(0, 1000),
            inline: false,
          });
        } else {
          sumFields.push({ name: '固定范围', value: `${formatAccountRange(fleet, cfg.poolIds)}（${cfg.poolIds.length} 个号）`, inline: false });
          sumFields.push({ name: '任务顺序', value: taskSummary(cfg), inline: false });
        }

        if (skippedIds.length) {
          // 跳过的号必须明确列出来，否则等于悄悄丢了 —— 你得知道哪些号没跑到
          sumFields.push({
            name: `⏭ 被跳过的账号（${skippedIds.length}）`,
            value: formatAccounts(fleet, skippedIds).slice(0, 1000),
            inline: false,
          });
          await deps.log('warn', `⏭ 本次共跳过 ${skippedIds.length} 个账号：${formatAccounts(fleet, skippedIds)}`);
        }

        deps.pushSummary?.((stats.failed || skippedIds.length) ? 'warn' : 'ok',
          fleet.scheduleName ? `🏁 预约「${fleet.scheduleName}」全部完成` : '🏁 自动化全部完成',
          symbiosis?.enabled
            ? `${symbiosis.pages.length} 个任务页已全部跑完，整体循环 ${symbiosis.outerLoops}/${symbiosis.outerLoops} 次。`
            : `固定范围 ${formatAccountRange(fleet, cfg.poolIds)} 已循环 ${cfg.loops}/${cfg.loops} 次。`,
          sumFields);
        await transition(fleet.id, done);
        return;
      }
      cursor = 0;
      await deps.log('info', `第 ${loop}/${cfg.loops} 轮完成，开始下一轮`);
      deps.pushSummary?.('info', `🔄 第 ${loop}/${cfg.loops} 轮完成`,
        '本轮的全部账号已跑完，开始下一轮。',
        [
          { name: '已跑轮次', value: `${loop} / ${cfg.loops}` },
          { name: '累计批次', value: String(stats.batches) },
          { name: '累计账号', value: String(stats.accountsRun) },
          { name: '累计任务', value: String(stats.tasksStarted) },
          { name: '失败 / 隔离', value: `${stats.failed} / ${stats.quarantined}` },
          { name: '已用时', value: formatElapsed(Date.now() - (fleet.startedAt ?? Date.now())) },
          { name: '固定范围', value: formatAccountRange(fleet, cfg.poolIds), inline: false },
          { name: '任务顺序', value: taskSummary(cfg), inline: false },
        ]);
    }
  }

  const next = {
    ...fleet, cfg, symbiosis, loop, cursor, deferred, stats,
    batch: { ...fleet.batch, gapAdvanced:true },
    phase: 'connect',
    state: cfg.batchGapMs > 0 ? 'waiting' : 'running',
    message: cfg.batchGapMs > 0 ? `批间等待 ${Math.round(cfg.batchGapMs / 1000)}s…` : '准备下一批…',
  };
  await transition(fleet.id, next, Date.now() + Math.max(NEXT_PHASE_MS, cfg.batchGapMs));
}

return { FLEET_ALARM, FLEET_WATCHDOG_ALARM, initFleet, publicFleet, getPublicFleet, runPresetControl, controlRun, getAccountDiagnostic, getRunReports, getReplayPlan, controlRefill, resetFleetCacheForTests, listKeepIds, setKeepIds, listAnchorIds, resolveRelayConfig, startFleet, resumeFleet, getRawFleet, stopFleet, confirmOfflineStop, advanceFleet, handleFleetError, rehydrateFleet };
}

const singleton = createFleet();
export const { FLEET_ALARM, FLEET_WATCHDOG_ALARM, initFleet, publicFleet, getPublicFleet, runPresetControl, controlRun, getAccountDiagnostic, getRunReports, getReplayPlan, controlRefill, resetFleetCacheForTests, listKeepIds, setKeepIds, listAnchorIds, resolveRelayConfig, startFleet, resumeFleet, getRawFleet, stopFleet, confirmOfflineStop, advanceFleet, handleFleetError, rehydrateFleet } = singleton;


