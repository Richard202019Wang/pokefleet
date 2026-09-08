function makeEnqueue(gapMs) {
  const queue = [];
  let draining = false;
  // 距上次真正发送的时间。限速必须按"上次发出去是什么时候"算，
  // 而不是"队列里两条之间隔多久" —— 后者在逐条慢慢入队时形同虚设：
  // 每条进来时队列都是空的，于是每条都立刻发出去，一分钟能发几十条。
  let lastSentAt = 0;
  const drain = async () => {
    draining = true;
    try {
      while (queue.length) {
        const wait = lastSentAt + gapMs - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        // 等待期间队列可能被合并/追加，所以在这里才取任务，取到的一定是最新的
        const item = queue.shift();
        if (!item) break;
        lastSentAt = Date.now();
        try {
          await item.run();
        } catch {
          // 通知失败绝不能写业务日志、抛给阶段机或阻断另一个通知通道。
        }
      }
    } finally {
      draining = false;
      // finally 与新入队刚好交错时再补一次，避免队列里有任务却无人消费。
      if (queue.length) void drain();
    }
  };
  /**
   * @param {Function} task
   * @param {string|null} coalesceKey
   *   给了这个键，队列里同键的旧任务会被**替换**而不是排队。
   *   状态卡这类"只关心最新值"的消息必须用它 —— 12 秒间隔下，
   *   一批 6 个阶段变化会排成 72 秒的队，等推完早就过时了，
   *   而真正要紧的告警还堵在后面。合并之后队列里同类只留最新一条。
   */
  return (task, coalesceKey = null) => {
    if (coalesceKey) {
      const i = queue.findIndex((q) => q.key === coalesceKey);
      if (i >= 0) { queue[i] = { key: coalesceKey, run: task }; if (!draining) void drain(); return; }
      queue.push({ key: coalesceKey, run: task });
    } else {
      queue.push({ key: null, run: task });
    }
    if (!draining) void drain();
  };
}

// One transport budget per LPM; scoped keys keep different group cards distinct.
const sharedDiscord = makeEnqueue(400);
const sharedPushPlus = makeEnqueue(12_000);

export function createNotifier({ suffix = "", scope = "" } = {}) {
/**
 * Discord + PushPlus 通知总闸。
 *
 * background 与 fleet 只调用 pushState / pushMessage，不关心具体通道。因此新增
 * PushPlus 后，原有批次、告警、预约、作业和整体完成通知天然全部覆盖，不需要在
 * 业务流程里重复插调用点。
 *
 * Discord 支持编辑原消息，所以 state 使用一张常驻状态卡；PushPlus 不支持编辑
 * 已发送消息，同一状态会做持久化去重，只在阶段、批次、进度或结果发生变化时推送。
 * 两个通道使用完全独立的队列，任意一边超时、限速或配置错误都不会阻塞另一边，
 * 更不会影响任务执行。
 */

// 沿用旧 key，升级后原 Discord 配置可直接继承。通知配置只放 chrome.storage.local，
// 不进入 fleet / scheme / preset 的任何导出结构。
const CFG_KEY = 'pokefleet_discord';
const CARD_KEY = 'pokefleet_discord_card' + suffix;
const PUSHPLUS_STATE_KEY = 'pokefleet_pushplus_state' + suffix;
const PUSHPLUS_URL = 'https://www.pushplus.plus/send';

const DEFAULTS = {
  // Discord
  enabled: false,
  webhookUrl: '',
  prefix: '',
  mentionId: '',
  onState: true,
  onAlert: true,
  onSummary: true,
  onJob: false,

  // PushPlus（只推送给当前 token 所属用户，固定微信渠道）
  pushplusEnabled: false,
  pushplusToken: '',
  pushplusOnState: true,
  pushplusOnAlert: true,
  pushplusOnSummary: true,
  pushplusOnJob: false,
};

const BOOL_FIELDS = [
  'enabled', 'onState', 'onAlert', 'onSummary', 'onJob',
  'pushplusEnabled', 'pushplusOnState', 'pushplusOnAlert',
  'pushplusOnSummary', 'pushplusOnJob',
];
const STRING_FIELDS = ['webhookUrl', 'prefix', 'mentionId', 'pushplusToken'];

/** 颜色（Discord embed 的十进制 color）。 */
const COLOR = {
  ok: 0x57F287,
  info: 0x5865F2,
  warn: 0xFEE75C,
  error: 0xED4245,
  idle: 0x4E5058,
};

let cache = null;
let loadPromise = null;
let pushplusStateCache = null;

function normalizeConfig(raw = {}) {
  const out = { ...DEFAULTS };
  for (const key of BOOL_FIELDS) {
    if (Object.hasOwn(raw, key)) out[key] = raw[key] === true;
  }
  for (const key of STRING_FIELDS) {
    if (Object.hasOwn(raw, key)) out[key] = String(raw[key] ?? '').trim();
  }
  out.prefix = out.prefix.slice(0, 80);
  out.mentionId = out.mentionId.slice(0, 40);
  // 防止异常粘贴把整段页面/日志存成 token；正常用户 token 远小于此长度。
  out.pushplusToken = out.pushplusToken.slice(0, 256);
  return out;
}

async function load() {
  if (scope) { cache = null; loadPromise = null; }
  if (cache) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      const got = await chrome.storage.local.get(CFG_KEY);
      cache = normalizeConfig(got[CFG_KEY] ?? {});
      loadPromise = null;
      return cache;
    })();
  }
  return loadPromise;
}

async function getConfig() {
  return { ...(await load()) };
}

async function setConfig(patch) {
  const cur = await load();
  const next = normalizeConfig({ ...cur, ...(patch ?? {}) });
  const discordChanged = cur.webhookUrl !== next.webhookUrl;
  const pushplusChanged = cur.pushplusToken !== next.pushplusToken
    || cur.pushplusEnabled !== next.pushplusEnabled;
  cache = next;
  await chrome.storage.local.set({ [CFG_KEY]: next });
  if (discordChanged) await chrome.storage.local.remove(CARD_KEY);
  if (pushplusChanged) {
    pushplusStateCache = null;
    await chrome.storage.local.remove(PUSHPLUS_STATE_KEY);
  }
  return { ...next };
}

function discordReady(cfg) {
  return cfg.enabled === true
    && /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(cfg.webhookUrl);
}

function validPushPlusToken(token) {
  return typeof token === 'string'
    && token.length >= 16
    && token.length <= 256
    && !/\s/.test(token);
}

function pushplusReady(cfg) {
  return cfg.pushplusEnabled === true && validPushPlusToken(cfg.pushplusToken);
}

function channelAllows(cfg, channel, kind) {
  const prefix = channel === 'pushplus' ? 'pushplusOn' : 'on';
  const suffix = kind === 'alert' ? 'Alert'
    : kind === 'summary' ? 'Summary'
      : kind === 'job' ? 'Job'
        : 'State';
  return cfg[`${prefix}${suffix}`] === true;
}

// ——— 两条完全独立的发送队列 ———

const enqueueDiscord = (task, key) => sharedDiscord(task, key ? suffix + ':' + key : null);
/**
 * PushPlus 免费额度是**每分钟 5 次**。原来固定 800ms 一条，高峰期（阶段快速变化时）
 * 会超额，服务端把多余的丢掉 —— 表现就是"有些通知收不到"，而且丢的往往是
 * 连续告警里最后那条最重要的。
 *
 * 12 秒 = 每分钟 5 条，正好卡在额度上。
 */
const PUSHPLUS_MIN_GAP_MS = 12_000;
const enqueuePushPlus = (task, key) => sharedPushPlus(task, key ? suffix + ':' + key : null);

/** Discord：带 429 退避，最多重试 3 次。 */
async function postDiscord(url, body, method = 'POST') {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) {
      let wait = 2000;
      try {
        const j = await res.json();
        const ra = Number(j?.retry_after);
        if (Number.isFinite(ra)) wait = ra > 100 ? ra : ra * 1000;
      } catch { /* 使用默认值 */ }
      await new Promise((r) => setTimeout(r, Math.min(wait + 250, 15_000)));
      continue;
    }
    if (!res.ok) throw new Error(`Discord HTTP ${res.status}`);
    return res;
  }
  throw new Error('Discord 连续 429，已放弃本条');
}

function safePushPlusMessage(value) {
  // 任何服务端错误都先隐藏长令牌状字符串，避免测试状态意外回显 token。
  return String(value ?? '未知错误')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[已隐藏]')
    .slice(0, 180);
}

async function postPushPlus(cfg, title, content) {
  let res;
  try {
    res = await fetch(PUSHPLUS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: cfg.pushplusToken,
        title: String(title || 'PokeFleet').slice(0, 100),
        content: String(content || '—').slice(0, 20_000),
        template: 'markdown',
        channel: 'wechat',
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('PushPlus 网络请求失败');
  }
  if (!res.ok) throw new Error(`PushPlus HTTP ${res.status}`);

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('PushPlus 返回内容无法识别');
  }
  if (Number(data?.code) !== 200) {
    throw new Error(`PushPlus 发送失败（${data?.code ?? '未知代码'}）：${safePushPlusMessage(data?.msg)}`);
  }
  return data;
}

// ——— 消息内容构建 ———

async function cardId() {
  const got = await chrome.storage.local.get(CARD_KEY);
  return got[CARD_KEY] ?? null;
}

async function setCardId(id) {
  if (id) await chrome.storage.local.set({ [CARD_KEY]: id });
  else await chrome.storage.local.remove(CARD_KEY);
}

const PHASE_CN = {
  await_window: '已预登录 · 等待开工',
  connect: '上号', onboard: '账号初始化', candy: '自动 Candy', tether: '编队',
  dispatch: '派发任务', soak: '挂机', teardown: '收队', gap: '批间等待',
};
const STATE_CN = { running: '运行中', waiting: '等待中', done: '已完成', stopped: '已停止', error: '出错' };
const STATE_ICON = { running: '🟢', waiting: '🟡', done: '✅', stopped: '⏹️', error: '🔴' };

function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

/** Discord 的 inline 字段是三个一行。凑不满三个就用零宽空格补位，否则排版会歪。 */
const ZWSP = '\u200b';
function row3(fields) {
  const out = fields.filter(Boolean);
  while (out.length % 3 !== 0) out.push({ name: ZWSP, value: ZWSP, inline: true });
  return out.map((f) => ({ ...f, inline: true }));
}

/** 进度条。文字进度看不出"跑到哪了"，一条杠一眼就懂。 */
function bar(cur, total, width = 12) {
  if (!total || total <= 0) return '';
  const pct = Math.max(0, Math.min(1, cur / total));
  const filled = Math.round(pct * width);
  return `${'▰'.repeat(filled)}${'▱'.repeat(width - filled)} ${Math.round(pct * 100)}%`;
}

/** 字段值上限 1024，超了要截断并说明还有多少，不能默默吞掉。 */
function clampField(text, limit = 1024, unit = '项') {
  const t = String(text ?? '');
  if (t.length <= limit) return t || '—';
  const cut = t.slice(0, limit - 40);
  const keep = cut.lastIndexOf(' · ');
  return `${keep > 0 ? cut.slice(0, keep) : cut} … 等更多${unit}`;
}

/**
 * Discord 单字段最多 1024 字。账号不能像普通说明一样截断，否则用户点开后仍看不到
 * 后半批账号。这里按完整账号条目切成多个字段；PushPlus 复用同一 embed，也会得到全量。
 */
function chunkParts(parts, limit = 1024, separator = ' · ') {
  const chunks = [];
  let cur = '';
  for (const raw of parts) {
    const part = String(raw ?? '') || '—';
    if (!cur) {
      if (part.length <= limit) cur = part;
      else {
        for (let i = 0; i < part.length; i += limit) chunks.push(part.slice(i, i + limit));
      }
      continue;
    }
    const next = `${cur}${separator}${part}`;
    if (next.length <= limit) cur = next;
    else {
      chunks.push(cur);
      if (part.length <= limit) cur = part;
      else {
        for (let i = 0; i < part.length; i += limit) chunks.push(part.slice(i, i + limit));
        cur = '';
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function accountFields(list, total) {
  const arr = list ?? [];
  if (!arr.length) return [];
  const parts = arr.map((a) => a.display ?? `#${a.index ?? '?'} ID${a.id}`);
  // 分片保证不丢数据，再用 Discord 剧透标签 ||...|| 包起来：
  // 默认折叠成一块灰条，点一下才展开 —— 既能看到全部账号，
  // 又不会让 18 个号把整张卡撑得又长又难扫。
  // 剧透标记占 4 个字符，分片阈值要留出来。
  const chunks = chunkParts(parts, 1016);
  return chunks.map((value, index) => ({
    name: index === 0
      ? `本批账号（${total ?? arr.length}）· 点击展开`
      : `本批账号（续 ${index + 1}/${chunks.length}）`,
    value: `||${value}||`,
    inline: false,
  }));
}

/** 普通全宽字段也不能静默截断；超长值按分隔符或固定长度续到下一字段。 */
function expandWideField(field) {
  const value = String(field?.value ?? '') || '—';
  if (value.length <= 1024) return [{ ...field, value, inline: false }];
  const separator = value.includes(' · ') ? ' · ' : (value.includes(', ') ? ', ' : '');
  const parts = separator ? value.split(separator) : [...value.matchAll(/[\s\S]{1,1024}/g)].map((m) => m[0]);
  const chunks = chunkParts(parts, 1024, separator);
  return chunks.map((chunk, index) => ({
    ...field,
    name: index === 0 ? field.name : `${field.name}（续 ${index + 1}/${chunks.length}）`,
    value: chunk,
    inline: false,
  }));
}

function buildStateEmbed(f, extra = {}) {
  const st = f.state ?? 'idle';
  const color = st === 'error' ? COLOR.error
    : st === 'done' ? COLOR.ok
      : st === 'stopped' ? COLOR.idle
        : st === 'waiting' ? COLOR.warn
          : COLOR.info;

  const phaseCn = PHASE_CN[f.phase] ?? f.phase ?? '—';
  const s = f.stats ?? {};
  const fields = [];

  // 第一行：这一批是谁、多少个、第几次尝试 —— 最常看的三项，和 LPM 的排版一致
  fields.push(...row3([
    { name: '账号序号', value: f.accountRange ?? '—' },
    { name: '本批账号数', value: String(f.batch?.size ?? 0) },
    { name: '尝试次数', value: `${f.batchAttempt ?? 1} / ${f.batchAttempts ?? 3}` },
  ]));

  // 第二行：当前进展
  const soak = f.phase === 'soak' && f.soakClock?.paused ? `已暂停 · 剩余 ${fmtMs(f.soakClock.remainingMs)}`
    : (f.soakUntil && f.phase === 'soak') ? fmtMs(f.soakUntil - Date.now()) : null;
  if (f.phase === 'await_window') fields.push({ name: '预登录等待', value: `${f.batch?.activatedCount ?? 0} 个账号已上号，尚未派发任务，不判断历史任务状态。\n${f.preloginUntil ? `开工时间：<t:${Math.floor(f.preloginUntil / 1000)}:F>` : '等待允许时段'}`, inline: false });
  if (f.phase === 'soak' && f.soakClock?.paused) fields.push({ name: '休息时段', value: `当前任务和状态监控继续。${f.soakClock.until ? `\n恢复计时：<t:${Math.floor(f.soakClock.until / 1000)}:F>` : ''}`, inline: false });
  fields.push(...row3([
    { name: '阶段', value: phaseCn },
    { name: '在线', value: extra.online != null ? `${extra.online}${extra.max ? ` / ${extra.max}` : ''}` : '—' },
    { name: soak ? '收队倒计时' : '本批任务', value: soak ?? `${f.batch?.taskCount ?? 0} 个` },
  ]));

  // 池内进度条：文字看不出跑到哪了
  const total = f.poolTotal ?? 0;
  if (total > 0) {
    fields.push({
      name: `池内进度  ${f.cursor ?? 0} / ${total}`,
      value: bar(f.cursor ?? 0, total),
      inline: false,
    });
  }

  if (f.taskSummary) {
    fields.push({ name: '任务顺序', value: clampField(f.taskSummary, 1024, '项'), inline: false });
  }
  if (f.batch?.leaderDisplay || f.batch?.leaderId) {
    fields.push({ name: '车头', value: String(f.batch.leaderDisplay ?? f.batch.leaderId), inline: false });
  }
  if (f.battleProgress) {
    const bp = f.battleProgress;
    fields.push({name:'战斗追踪',value:`${bp.observeOnly ? '仅观察 · ' : ''}已满足 ${bp.done}/${bp.total} · 门槛 ${bp.required}\n战斗中 ${bp.battling ?? 0} · 抓奖励 ${bp.catching ?? 0} · 未知 ${bp.unknown} · 异常 ${bp.errors}\n${bp.waitingForBattle ? '达到门槛，等待战斗收尾／状态确认' : bp.confirmed ? '复核通过' : '继续监控'}\n已检查 ${bp.checkCount ?? 0} 次 · 最近成功：${bp.lastSuccessAt ? new Date(bp.lastSuccessAt).toISOString() : '尚未读取'}\n${f.phase === 'soak' && bp.nextCheckAt ? `计划下次：${new Date(bp.nextCheckAt).toISOString()}` : '本批已离开等待阶段'}`,inline:false});
    const lines = (bp.rows ?? []).map(r => `${String(r.display ?? `CID ${r.cid}`).slice(0,70)} · ${String(r.reason ?? r.state).slice(0,90)}`);
    let chunks = 0, chunk = '', included = 0;
    for (const line of lines) {
      if (chunk.length + line.length + 1 > 950) {
        fields.push({name:'逐号状态',value:chunk,inline:false});chunk='';
        if (++chunks >= 3) break;
      }
      chunk += `${line}\n`;included++;
    }
    if (chunk) fields.push({name:'逐号状态',value:chunk,inline:false});
    if (included < lines.length) fields.push({name:'更多账号',value:`还有 ${lines.length-included} 个账号，完整状态请在插件中查看。`,inline:false});
  } else fields.push(...accountFields(f.batch?.accounts, f.batch?.size ?? 0));

  if (f.symbiosis?.enabled) {
    fields.push({
      name: '共生任务页',
      value: `${f.symbiosis.pageIndex}/${f.symbiosis.pageTotal}「${f.symbiosis.pageName}」· 整体 ${f.symbiosis.outerLoop}/${f.symbiosis.outerLoops}`,
      inline: false,
    });
  }

  fields.push({
    name: '累计',
    value: `${s.batches ?? 0} 批 · ${s.accountsRun ?? 0} 号 · ${s.tasksStarted ?? 0} 任务 · 失败 ${s.failed ?? 0} · 隔离 ${s.quarantined ?? 0}`,
    inline: false,
  });

  return {
    author: { name: `PokeFleet · 轮换 ${f.loop ?? 1}/${f.loops ?? 1}` },
    title: `${STATE_ICON[st] ?? '⚪'} 第 ${f.batchNo ?? 0} 批 · ${phaseCn}`,
    description: f.message ? String(f.message).slice(0, 400) : undefined,
    color,
    fields: fields.slice(0, 25),
    footer: { text: `${STATE_CN[st] ?? st} · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}` },
    timestamp: new Date().toISOString(),
  };
}

/**
 * 告警 / 汇总用的 embed。和状态卡同一套视觉，但字段由调用方给，
 * 且同样按三个一行排 —— 之前每条都是全宽单行，又长又难扫。
 */
function buildMessageEmbed(level, title, description, fields) {
  const compact = [];
  const wide = [];
  for (const f of fields ?? []) (f.inline === false ? wide : compact).push(f);
  const expandedWide = wide.flatMap(expandWideField);
  return {
    title,
    description: description ? String(description).slice(0, 3500) : undefined,
    color: COLOR[level] ?? COLOR.info,
    fields: [...row3(compact), ...expandedWide].slice(0, 25),
    timestamp: new Date().toISOString(),
    footer: { text: 'PokeFleet' },
  };
}

function withPrefix(cfg, title) {
  return cfg.prefix ? `${cfg.prefix} · ${title}` : title;
}

/** 把 Discord embed 的同一份详细信息无损转成 PushPlus Markdown。 */
function embedMarkdown(embed) {
  const parts = [];
  if (embed.description) parts.push(String(embed.description));
  for (const field of (embed.fields ?? [])) {
    const name = String(field?.name ?? '').trim();
    const value = String(field?.value ?? '—').trim() || '—';
    if (name) parts.push(`**${name}**\n${value}`);
  }
  const footer = [embed.footer?.text];
  if (embed.timestamp) {
    const at = new Date(embed.timestamp);
    if (!Number.isNaN(at.getTime())) footer.push(at.toLocaleString('zh-CN', { hour12: false }));
  }
  const footerText = footer.filter(Boolean).join(' · ');
  if (footerText) parts.push(`---\n${footerText}`);
  return parts.join('\n\n').slice(0, 20_000) || '—';
}

function stateFingerprint(f, extra) {
  const s = f.stats ?? {};
  return JSON.stringify([
    f.id ?? '', f.state ?? '', f.phase ?? '', f.batchNo ?? 0,
    f.loop ?? 0, f.cursor ?? 0, f.batchAttempt ?? 1, f.message ?? '',
    f.accountRange ?? '', f.batch?.size ?? 0, f.batch?.taskCount ?? 0, f.batch?.leaderId ?? null,
    s.batches ?? 0, s.accountsRun ?? 0, s.tasksStarted ?? 0, s.failed ?? 0,
    extra?.online ?? null, extra?.max ?? null,
  ]);
}

/**
 * PushPlus 不能 PATCH 原消息。相同状态 5 分钟内只推一次；若上次网络失败，超过
 * 5 分钟仍允许同状态重试。指纹落本地，MV3 service worker 重启也不会反复刷屏。
 */
async function reservePushPlusState(f, extra) {
  const fingerprint = stateFingerprint(f, extra);
  if (!pushplusStateCache) {
    const got = await chrome.storage.local.get(PUSHPLUS_STATE_KEY);
    pushplusStateCache = got[PUSHPLUS_STATE_KEY] ?? null;
  }
  const now = Date.now();
  if (pushplusStateCache?.fingerprint === fingerprint
      && now - Number(pushplusStateCache?.at ?? 0) < 5 * 60_000) return false;
  pushplusStateCache = { fingerprint, at: now };
  await chrome.storage.local.set({ [PUSHPLUS_STATE_KEY]: pushplusStateCache });
  return true;
}

// ——— 常驻状态 / 阶段状态 ———

async function pushState(publicFleet, extra = {}) {
  try {
    const base = await load();
    const label = typeof scope === "function" ? scope() : scope;
    const cfg = label ? { ...base, prefix: [label, base.prefix].filter(Boolean).join(" · ") } : base;
    if (!publicFleet) return;
    const embed = buildStateEmbed(publicFleet, extra);
    embed.title = withPrefix(cfg, embed.title);

    if (discordReady(cfg) && channelAllows(cfg, 'discord', 'state')) {
      enqueueDiscord(async () => {
        const id = await cardId();
        const base = cfg.webhookUrl.replace(/\?.*$/, '');
        if (id) {
          try {
            await postDiscord(`${base}/messages/${id}`, { embeds: [embed] }, 'PATCH');
            return;
          } catch {
            await setCardId(null);
          }
        }
        const res = await postDiscord(`${base}?wait=true`, { embeds: [embed] });
        try {
          const j = await res.json();
          if (j?.id) await setCardId(j.id);
        } catch { /* 下次重新建卡，不影响业务 */ }
      }, 'state');
    }

    if (pushplusReady(cfg)
        && channelAllows(cfg, 'pushplus', 'state')
        && await reservePushPlusState(publicFleet, extra)) {
      // 'state' 键：队列里同类只留最新一条。阶段变化快时不会堵住后面的告警。
      enqueuePushPlus(() => postPushPlus(cfg, embed.title, embedMarkdown(embed)), 'state');
    }
  } catch {
    // 包括 storage / 内容构建异常：通知层永远不向业务层抛错。
  }
}

// ——— 告警 / 汇总 / 批量作业 ———

/**
 * @param {'alert'|'summary'|'job'} kind
 * @param {'ok'|'info'|'warn'|'error'} level
 */
async function pushMessage(kind, level, title, description, fields = []) {
  try {
    const base = await load();
    const label = typeof scope === "function" ? scope() : scope;
    const cfg = label ? { ...base, prefix: [label, base.prefix].filter(Boolean).join(" · ") } : base;
    const embed = buildMessageEmbed(level, withPrefix(cfg, title), description, fields);

    if (discordReady(cfg) && channelAllows(cfg, 'discord', kind)) {
      enqueueDiscord(async () => {
        const body = { embeds: [embed] };
        if (kind === 'alert' && cfg.mentionId) {
          body.content = `<@${cfg.mentionId}>`;
          body.allowed_mentions = { users: [String(cfg.mentionId)] };
        }
        await postDiscord(cfg.webhookUrl, body);
      });
    }

    if (pushplusReady(cfg) && channelAllows(cfg, 'pushplus', kind)) {
      enqueuePushPlus(() => postPushPlus(cfg, embed.title, embedMarkdown(embed)));
    }
  } catch {
    // fire-and-forget 总闸：配置读取失败也不能形成未处理 rejection。
  }
}

/** 新一轮轮换：清掉 Discord 旧卡 ID 与 PushPlus 状态去重指纹。 */
async function resetCard() {
  try {
    pushplusStateCache = null;
    await chrome.storage.local.remove([CARD_KEY, PUSHPLUS_STATE_KEY]);
  } catch {
    // 不影响轮换启动。
  }
}

/** 设置页测试；测试失败要返回 UI，但错误消息绝不包含 token。 */
async function sendTest(channel, cfg) {
  const c = normalizeConfig({ ...DEFAULTS, ...(cfg ?? {}) });
  if (channel === 'discord') {
    if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(c.webhookUrl)) {
      throw new Error('Webhook 地址格式不对，应以 https://discord.com/api/webhooks/ 开头');
    }
    await postDiscord(c.webhookUrl, {
      embeds: [{
        title: withPrefix(c, 'Discord 连接成功'),
        description: 'PokeFleet 已经可以往这个频道推送了。',
        color: COLOR.ok,
        timestamp: new Date().toISOString(),
        footer: { text: 'PokeFleet' },
      }],
    });
    return { ok: true, channel: 'discord' };
  }

  if (channel === 'pushplus') {
    if (!validPushPlusToken(c.pushplusToken)) {
      throw new Error('PushPlus Token 格式不对：不能为空、不能含空格');
    }
    await postPushPlus(
      c,
      withPrefix(c, 'PushPlus 连接成功'),
      `PokeFleet 已经可以向微信推送通知。\n\n测试时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    );
    return { ok: true, channel: 'pushplus' };
  }

  throw new Error('未知通知通道');
}

return { getConfig, setConfig, buildStateEmbed, pushState, pushMessage, resetCard, sendTest };
}
const singleton = createNotifier();
export const { getConfig, setConfig, buildStateEmbed, pushState, pushMessage, resetCard, sendTest } = singleton;
