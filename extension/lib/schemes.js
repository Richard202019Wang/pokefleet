/**
 * 方案库 + 预约调度 + 诊断。
 *
 * 方案（scheme）= 一整套轮换配置的命名快照，包含表单快照与全部共生任务页。
 * 与"预设（preset）"的区别：预设只存单个任务类型的 config；方案存的是整个跑法。
 *
 * 为什么做成"命名方案 + 导入导出"而不是 LPM 那种方案管理器：
 *   导出成 json 之后，换电脑、重装插件、发给别人都不怕，而插件内的方案列表做不到这点。
 *   两者都做，成本也就多 40 行。
 */

import { repairSchemeRoleReferences } from './role_plan_repair.js';

import {equivalent,schemeContent} from './scheme_versions.js';
const historyKey=id=>'pokefleet_scheme_history_'+id;
let schemeWrites=Promise.resolve();
function mutate(fn){const next=schemeWrites.then(fn);schemeWrites=next.catch(()=>{});return next;}
const revision=s=>s.revision||1;
async function versionRecords(id){
  const key=historyKey(id),stored=await chrome.storage.local.get([SCHEME_KEY,key]);
  const current=(stored[SCHEME_KEY]||[]).find(s=>s.id===id);if(!current)throw Error('方案不存在');
  return [...(stored[key]||[]),current];
}
export async function schemeHistory(id){
  return (await versionRecords(id)).map(s=>({revision:revision(s),updatedAt:s.updatedAt,cfgError:s.cfgError||null})).reverse();
}
export async function getSchemeVersion(id,wanted){
  const found=(await versionRecords(id)).find(s=>revision(s)===Number(wanted));if(!found)throw Error('找不到所选方案版本，请重新打开版本对比');return repairSchemeRoleReferences(found);
}
const SCHEME_KEY = 'pokefleet_schemes_v1';
const SCHEDULE_KEY = 'pokefleet_schedules_v1';
export const SCHEDULE_ALARM = 'pokefleet_schedule';
/**
 * 排队中的预约。
 *
 * 「不抢占」原来只是记一条日志然后 return —— 名字叫排队却不排队，
 * 那次预约就彻底丢了。一次性预约还会自动停用，你连重试机会都没有。
 * 现在真的挂起来，等当前轮换结束再跑。**不设过期**（用户明确要求）。
 */
const PENDING_KEY = 'pokefleet_schedule_pending_v1';

/** 方案数量上限。纯粹防手滑，正常用不到这么多。 */
const MAX_SCHEMES = 50;

// ——————————————————————— 方案库 ———————————————————————

async function readSchemes() {
  const got = await chrome.storage.local.get(SCHEME_KEY);
  return Array.isArray(got[SCHEME_KEY]) ? got[SCHEME_KEY].map(repairSchemeRoleReferences) : [];
}


export async function listSchemes() {
  // 只回元信息，不回整份快照 —— popup 的下拉列表不需要，省一次大对象序列化
  return (await readSchemes()).map(({ id, name, updatedAt, note, pageCount, cfgError, revision:version }) => ({
    id, name, updatedAt, note, pageCount, revision:version||1, cfgError: cfgError ?? null,
    runnable: !cfgError && !!(id),
  }));
}

export async function getScheme(id) {
  return (await readSchemes()).find((s) => s.id === id) ?? null;
}

/**
 * 保存方案。同名覆盖，不同名新建 —— 这样"另存为"就是改个名字再点保存，不用两个按钮。
 * @param {{id?:string, name:string, snapshot:object, symbiosis:object, note?:string}} scheme
 */
export const saveScheme=args=>mutate(()=>saveUnlocked(args));
async function saveUnlocked({ id, name, snapshot, symbiosis, note = '', cfgError = null, expectedRevision }) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('方案名不能为空');
  const list = await readSchemes();

  // 优先按 id 命中；没有 id 就按同名覆盖
  let idx = id ? list.findIndex((s) => s.id === id) : -1;
  if (idx < 0) idx = list.findIndex((s) => s.name === clean);

  const old=list[idx];
  if(expectedRevision!=null && Number(expectedRevision)!==(old?revision(old):0))throw Error('方案已在其他窗口修改，请重新查看版本差异。');
  const rec = {
    revision:old?revision(old)+1:1,
    id: idx >= 0 ? list[idx].id : `sch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: clean,
    note: String(note ?? '').slice(0, 200),
    snapshot: snapshot ?? null,
    symbiosis: symbiosis ?? null,
    pageCount: symbiosis?.pages?.length ?? 0,
    // 保存时的校验结果。非空 = 这个方案预约到点会启动失败，UI 要显眼地告诉用户，
    // 而不是让他半夜发现预约没跑。保存本身永不因此失败。
    cfgError: cfgError ? String(cfgError).slice(0, 300) : null,
    updatedAt: Date.now(),
  };
  if(old&&equivalent(schemeContent(old),schemeContent(rec)))return {id:old.id,name:old.name,replaced:true,unchanged:true,revision:revision(old)};
  if(!old&&list.length>=MAX_SCHEMES)throw Error('方案库已满，请先删除不用的方案');
  const update={};
  if(old){
    const key=historyKey(old.id),past=(await chrome.storage.local.get(key))[key]||[];
    update[key]=[...past,{...old,revision:revision(old)}];list[idx]=rec;
  }else list.unshift(rec);
  update[SCHEME_KEY]=list;await chrome.storage.local.set(update);
  return { id: rec.id, name: rec.name, replaced: !!old, revision:rec.revision };
}

export const deleteScheme=(id,expectedRevision,queueUpdate={})=>
  mutate(()=>deleteUnlocked(id,expectedRevision,queueUpdate));
async function deleteUnlocked(id,expectedRevision,queueUpdate) {
  const list = await readSchemes();
  const current = list.find(s=>s.id===id);
  if (!current || (expectedRevision!=null && revision(current)!==expectedRevision))
    throw Error('方案已变更或已删除，请刷新后重新选择。');
  // Remove legacy schedules as before. Current reservations have their own
  // snapshots and are only included when explicitly selected in the dialog.
  const [schedules,pending] = await Promise.all([readSchedules(),listPending()]);
  const keep = rows => rows.filter(r=>r.schemeId!==id);
  const update = {
    ...queueUpdate,
    [SCHEME_KEY]: list.filter(s=>s.id!==id),
    [historyKey(id)]: [],
    [SCHEDULE_KEY]: keep(schedules),
    [PENDING_KEY]: keep(pending),
  };
  await chrome.storage.local.set(update);
  await chrome.storage.local.remove(historyKey(id));
  return {ok:true,removedPending:pending.length-update[PENDING_KEY].length,
    removedSchedules:schedules.length-update[SCHEDULE_KEY].length};
}

export async function duplicateScheme(id, newName) {
  const src = await getScheme(id);
  if (!src) throw new Error('方案不存在');
  return saveScheme({
    name: newName || `${src.name} 副本`,
    snapshot: src.snapshot,
    symbiosis: src.symbiosis,
    note: src.note,
  });
}

/** 导出：整包 json，含全部方案。换机器/备份用。 */
export async function exportSchemes(ids = null) {
  const list = await readSchemes();
  const picked = ids?.length ? list.filter((s) => ids.includes(s.id)) : list;
  return {
    format: 'pokefleet.schemes',
    version: 1,
    exportedAt: new Date().toISOString(),
    schemes: picked,
  };
}

/**
 * 导入。默认不覆盖同名方案（追加 "(导入)" 后缀），避免手滑冲掉正在用的配置。
 * @param {object} data     exportSchemes 的产物
 * @param {boolean} overwrite  true = 同名直接覆盖
 */
export async function importSchemes(data, overwrite = false) {
  if (!data || data.format !== 'pokefleet.schemes' || !Array.isArray(data.schemes)) {
    throw new Error('文件格式不对：不是 PokeFleet 方案导出文件');
  }
  return mutate(async()=>{
    const names=new Set((await readSchemes()).map(s=>s.name));let added=0,replaced=0;
    for(const raw of data.schemes){
      const orig=String(raw?.name||'').trim();if(!orig||!raw.snapshot)continue;
      const hit=names.has(orig);let name=orig;
      if(hit&&!overwrite){name=orig+'（导入）';let i=2;while(names.has(name))name=orig+'（导入 '+i+++'）';}
      await saveUnlocked({...raw,id:null,expectedRevision:undefined,name});names.add(name);
      if(hit&&overwrite)replaced++;else added++;
    }
    return {added,replaced,total:names.size};
  });
}

// ——————————————————————— 预约调度 ———————————————————————

/**
 * 一条预约 = { id, name, schemeId, at, repeat, enabled, preempt, lastFiredAt }
 *   at      : 首次触发的时间戳（毫秒）
 *   repeat  : 'none' | 'daily' | 'weekly'
 *   preempt : true  = 到点抢占：停掉当前轮换（含收队）再跑这个方案
 *             false = 到点排队：等当前轮换自然结束再跑
 *
 * 抢占是默认值，因为你要的就是"到点了就换活干"。排队留给"跑完这轮再说"的场景。
 */

async function readSchedules() {
  const got = await chrome.storage.local.get(SCHEDULE_KEY);
  return Array.isArray(got[SCHEDULE_KEY]) ? got[SCHEDULE_KEY] : [];
}

async function writeSchedules(list) {
  await chrome.storage.local.set({ [SCHEDULE_KEY]: list });
}

export async function listSchedules() {
  const list = await readSchedules();
  // 按下次触发时间排序，界面上一眼看出"下一个是谁"
  return list
    .map((s) => ({ ...s, nextAt: nextFireAt(s) }))
    .sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity));
}

export async function saveSchedule(item) {
  const list = await readSchedules();
  const rec = {
    id: item.id || `sd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(item.name ?? '').trim() || '预约',
    schemeId: String(item.schemeId ?? ''),
    at: Number(item.at),
    repeat: ['none', 'daily', 'weekly'].includes(item.repeat) ? item.repeat : 'none',
    enabled: item.enabled !== false,
    preempt: item.preempt !== false,
    lastFiredAt: item.lastFiredAt ?? null,
  };
  if (!rec.schemeId) throw new Error('预约必须绑定一个方案');
  if (!Number.isFinite(rec.at)) throw new Error('预约时间无效');
  // 在这里拦住，而不是等到半夜到点才发现启动不了
  const sc = await getScheme(rec.schemeId);
  if (!sc) throw new Error('绑定的方案不存在');
  if (sc.cfgError) {
    throw new Error(`方案「${sc.name}」配置不完整，预约到点会启动失败：${sc.cfgError}。请先载入该方案、改好问题、重新保存。`);
  }
  if (!sc.snapshot?._resolvedCfg) {
    throw new Error(`方案「${sc.name}」缺少可执行配置。请载入它，确认配置无误后重新保存一次。`);
  }

  const idx = list.findIndex((s) => s.id === rec.id);
  if (idx >= 0) list[idx] = rec; else list.push(rec);
  await writeSchedules(list);
  await rescheduleAlarm();
  return rec;
}

export async function deleteSchedule(id) {
  await writeSchedules((await readSchedules()).filter((s) => s.id !== id));
  await rescheduleAlarm();
  return { ok: true };
}

export async function toggleSchedule(id, enabled) {
  const list = await readSchedules();
  const hit = list.find((s) => s.id === id);
  if (hit) { hit.enabled = !!enabled; await writeSchedules(list); await rescheduleAlarm(); }
  return { ok: true };
}

const DAY_MS = 86_400_000;

/** 算这条预约的下一次触发时间。已过期的一次性预约返回 null。 */
export function nextFireAt(s, now = Date.now()) {
  if (!s?.enabled) return null;
  if (s.repeat === 'none') return s.at > now ? s.at : null;

  const period = s.repeat === 'daily' ? DAY_MS : DAY_MS * 7;
  if (s.at > now) return s.at;
  // 从起始时间往后推整数个周期，落到第一个未来时刻
  const elapsed = now - s.at;
  return s.at + Math.ceil((elapsed + 1) / period) * period;
}

/**
 * 重排调度 alarm。只排"最近的一个"，触发后再重排下一个 ——
 * 这样无论有多少条预约，永远只占一个 alarm 槽位。
 */
export async function rescheduleAlarm() {
  const list = await readSchedules();
  const now = Date.now();
  const times = list.map((s) => nextFireAt(s, now)).filter((t) => Number.isFinite(t));
  await chrome.alarms.clear(SCHEDULE_ALARM);
  if (!times.length) return null;
  const when = Math.min(...times);
  await chrome.alarms.create(SCHEDULE_ALARM, { when, persistAcrossSessions: true });
  return when;
}

/**
 * alarm 触发时调用：挑出所有"到点了"的预约。
 * 用 60 秒宽容窗口 —— alarm 在 SW 休眠时可能晚触发几十秒，不能因此漏掉。
 * @returns {Promise<Array>} 到点的预约（通常只有一条）
 */
export async function dueSchedules(now = Date.now()) {
  const list = await readSchedules();
  const due = [];
  for (const s of list) {
    if (!s.enabled) continue;
    const t = nextFireAt(s, now - 60_000);
    if (t != null && t <= now) {
      // 防重复触发：同一次触发点只认一次
      if (s.lastFiredAt && Math.abs(s.lastFiredAt - t) < 60_000) continue;
      s.lastFiredAt = t;
      due.push({ ...s });
    }
  }
  if (due.length) await writeSchedules(list);
  // 一次性预约触发完就自动关掉，免得列表里堆一堆过期项
  if (due.length) {
    const after = await readSchedules();
    let changed = false;
    for (const d of due) {
      if (d.repeat === 'none') {
        const hit = after.find((s) => s.id === d.id);
        if (hit && hit.enabled) { hit.enabled = false; changed = true; }
      }
    }
    if (changed) await writeSchedules(after);
  }
  await rescheduleAlarm();
  return due;
}

// ——————————————————————— 诊断 ———————————————————————

/**
 * 诊断报告。只做三件真正有用的事，不做 LPM 那种大而全的诊断页：
 *   ① 重复账号 —— 1327 个号里有重名会让你以为号丢了
 *   ② 错误聚合 —— 一眼看出是同一个原因还是散的
 *   ③ 在线态对账 —— 在线但不在池、保留号掉线、隔离名单
 */
export function buildDiagnostics({ credentials = [], sessions = [], logs = [], fleet = null, protectedIds = [] }) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();

  // ① 重复账号
  const byName = new Map();
  for (const c of credentials) {
    const k = norm(c.auth_username) || norm(c.label);
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push({ id: c.id, label: c.label, username: c.auth_username });
  }
  const duplicates = [...byName.entries()]
    .filter(([, v]) => v.length > 1)
    .map(([name, items]) => ({ name, count: items.length, items }));

  // ② 错误聚合：把日志里的具体 id / 数字抹掉再归类，同因的会并到一起
  const buckets = new Map();
  for (const line of logs) {
    const lvl = line?.level ?? (String(line).startsWith('[warn') ? 'warn' : 'info');
    if (lvl !== 'warn' && lvl !== 'error') continue;
    const text = String(line?.text ?? line);
    const key = text
      .replace(/\[\d+(?:,\s*\d+)*\]/g, '[…]')
      .replace(/\b\d{3,}\b/g, 'N')
      .replace(/\d+\/\d+/g, 'x/y')
      .slice(0, 120);
    if (!buckets.has(key)) buckets.set(key, { pattern: key, count: 0, level: lvl, sample: text, lastAt: line?.at ?? null });
    const b = buckets.get(key);
    b.count += 1;
    if (lvl === 'error') b.level = 'error';
    if (line?.at) b.lastAt = line.at;
  }
  const errorGroups = [...buckets.values()].sort((a, b) => b.count - a.count).slice(0, 15);

  // ③ 在线态对账
  const protectedSet = new Set(protectedIds);
  const poolSet = new Set(fleet?.cfg?.poolIds ?? []);
  const onlineIds = sessions.map((s) => s.credential_id).filter((v) => v != null);
  const strayOnline = onlineIds.filter((id) => !protectedSet.has(id) && !poolSet.has(id));
  const keptOffline = [...protectedSet].filter((id) => !onlineIds.includes(id));
  const quarantined = Object.entries(fleet?.quarantine ?? {})
    .filter(([, n]) => n >= (fleet?.cfg?.quarantineAfter ?? 3))
    .map(([id, n]) => ({ id: Number(id), failures: n }));

  return {
    generatedAt: Date.now(),
    totals: {
      credentials: credentials.length,
      online: onlineIds.length,
      pool: poolSet.size,
      protected: protectedSet.size,
    },
    duplicates,
    errorGroups,
    strayOnline,
    keptOffline,
    quarantined,
  };
}


// ——————————————————————— 排队中的预约 ———————————————————————

/**
 * 挂起一条预约，等轮换结束后执行。
 * 同一条预约重复挂起只保留一份（重复触发不会排成一串）。
 */
export async function enqueuePending(item, schemeName) {
  const got = await chrome.storage.local.get(PENDING_KEY);
  const list = Array.isArray(got[PENDING_KEY]) ? got[PENDING_KEY] : [];
  if (list.some((x) => x.id === item.id)) return list;
  list.push({
    id: item.id,
    name: item.name,
    schemeId: item.schemeId,
    schemeName: schemeName ?? '',
    queuedAt: Date.now(),
  });
  await chrome.storage.local.set({ [PENDING_KEY]: list });
  return list;
}

export async function listPending() {
  const got = await chrome.storage.local.get(PENDING_KEY);
  return Array.isArray(got[PENDING_KEY]) ? got[PENDING_KEY] : [];
}

/** 取出队首（先进先出），并从队列里移除。 */
export async function shiftPending() {
  const list = await listPending();
  if (!list.length) return null;
  const head = list.shift();
  await chrome.storage.local.set({ [PENDING_KEY]: list });
  return head;
}

/**
 * @param {string|null} id        按预约 id 清
 * @param {string|null} schemeId  按方案 id 清（方案被删时用）
 */
export async function clearPending(id = null, schemeId = null) {
  if (schemeId) {
    const list = await listPending();
    const next = list.filter((x) => x.schemeId !== schemeId);
    await chrome.storage.local.set({ [PENDING_KEY]: next });
    return list.length - next.length;
  }
  if (!id) {
    // 返回真实清掉的条数，调用方要拿它写日志（"已清空 N 条"）
    const n = (await listPending()).length;
    await chrome.storage.local.remove(PENDING_KEY);
    return n;
  }
  const list = await listPending();
  const next = list.filter((x) => x.id !== id);
  await chrome.storage.local.set({ [PENDING_KEY]: next });
  return list.length - next.length;
}
