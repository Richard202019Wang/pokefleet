import { serializePresetMutation } from './preset_mutations.js';
import { configFingerprint } from './config_patch.js';
/**
 * 本地预设库 + 按号配置分配（§3）。
 *
 * 服务端每个 task_type 只存**一份全局配置**，做不到"每个号不同预设"，所以扩展本地存：
 *   pokefleet_presets      —— {[id]: {id, name, taskType, config, source, updatedAt}}
 *   pokefleet_assignments  —— {[credentialId]: {[taskType]: presetId}}
 *
 * bundle 来源（朋友插件导出，实测）：
 *   {_lpm_manager_bundle:true, version, exported_at, tools:{task_type: config, ...}}
 * 也兼容站点单条格式：
 *   {_lpm_preset:true, task_type, name, config, exported_at}
 */

import { TASK_TYPES, canonicalTaskType } from './api.js';

const PRESETS_KEY = 'pokefleet_presets';
const ASSIGN_KEY = 'pokefleet_assignments';
const PRESET_PAGES_KEY = 'pokefleet_preset_pages_v1';
const PRESET_PAGES_VERSION = 1;
const MAX_PRESET_PAGES = 50;

// ——— 存储缓存（single-flight，与 jobs.js 同构，避免冷启动并发覆盖） ———

let presetCache = null;
let presetLoad = null;
let assignCache = null;
let assignLoad = null;

async function loadPresets() {
  if (presetCache) return presetCache;
  if (!presetLoad) {
    presetLoad = (async () => {
      const got = await chrome.storage.local.get(PRESETS_KEY);
      presetCache = got[PRESETS_KEY] ?? {};
      let migrated = false;
      const bundleKeys = new Map();
      for (const [id, preset] of Object.entries(presetCache)) {
        const next = canonicalTaskType(preset?.taskType);
        if (!TASK_TYPES.includes(next)) { delete presetCache[id]; migrated = true; continue; }
        if (preset && next && next !== preset.taskType) {
          // 旧 Bundle 生成的预设名通常就是旧 task type；一并迁移，才能与新版条目去重。
          if (preset.source === 'bundle' && preset.name === preset.taskType) preset.name = next;
          preset.taskType = next;
          migrated = true;
        }
        // 同一份新旧兼容 Bundle 可能同时带 autoclaim_quests 与 researcher。
        // 旧实现把两条都归一化成 Researcher，最终自动冒出两个预设。
        // 只清理 bundle 自动生成的同名同类型重复项，不碰用户手建的同名预设。
        if (preset?.source === 'bundle') {
          const key = `${preset.taskType}\x00${preset.name}`;
          const oldId = bundleKeys.get(key);
          if (oldId != null) {
            const old = presetCache[oldId];
            const keepCurrent = Number(preset.updatedAt ?? 0) >= Number(old?.updatedAt ?? 0);
            delete presetCache[keepCurrent ? oldId : id];
            if (keepCurrent) bundleKeys.set(key, id);
            migrated = true;
          } else {
            bundleKeys.set(key, id);
          }
        }
      }
      if (migrated) await chrome.storage.local.set({ [PRESETS_KEY]: presetCache });
      presetLoad = null;
      return presetCache;
    })().catch(error => { presetLoad = presetCache = null; throw error; });
  }
  return presetLoad;
}

async function persistPresets() {
  await chrome.storage.local.set({ [PRESETS_KEY]: presetCache });
}

async function loadAssignments() {
  if (assignCache) return assignCache;
  if (!assignLoad) {
    assignLoad = (async () => {
      const got = await chrome.storage.local.get(ASSIGN_KEY);
      const before = got[ASSIGN_KEY] ?? {};
      assignCache = migrateAssignmentMap(before, await loadPresets());
      if (JSON.stringify(before) !== JSON.stringify(assignCache)) {
        await chrome.storage.local.set({ [ASSIGN_KEY]: assignCache });
      }
      assignLoad = null;
      return assignCache;
    })().catch(error => { assignLoad = assignCache = null; throw error; });
  }
  return assignLoad;
}

async function persistAssignments() {
  await chrome.storage.local.set({ [ASSIGN_KEY]: assignCache });
}

function newId() {
  return `preset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function migratePresetMap(value) {
  const out = clone(value && typeof value === 'object' ? value : {});
  for (const [id, preset] of Object.entries(out)) {
    const taskType = canonicalTaskType(preset?.taskType);
    if (!TASK_TYPES.includes(taskType)) { delete out[id]; continue; }
    preset.taskType = taskType;
  }
  return out;
}

function migrateAssignmentMap(value, presets = null) {
  const out = clone(value && typeof value === 'object' ? value : {});
  for (const [cid, perAccount] of Object.entries(out)) {
    if (!perAccount || typeof perAccount !== 'object') continue;
    if (Object.hasOwn(perAccount, 'autoclaim_quests')) {
      if (!Object.hasOwn(perAccount, 'researcher')) perAccount.researcher = perAccount.autoclaim_quests;
      delete perAccount.autoclaim_quests;
    }
    for (const [type, id] of Object.entries(perAccount)) {
      if (!TASK_TYPES.includes(type) || (presets && !presets[id])) delete perAccount[type];
    }
    if (!Object.keys(perAccount).length) delete out[cid];
  }
  return out;
}

async function loadPresetPages() {
  const got = await chrome.storage.local.get(PRESET_PAGES_KEY);
  const value = got[PRESET_PAGES_KEY];
  const pages = value && typeof value === 'object' ? value : {};
  const before = JSON.stringify(pages);
  for (const page of Object.values(pages)) {
    if (!page || typeof page !== 'object') continue;
    page.presets = migratePresetMap(page.presets);
    page.assignments = migrateAssignmentMap(page.assignments, page.presets);
  }
  if (before !== JSON.stringify(pages)) await persistPresetPages(pages);
  return pages;
}

async function persistPresetPages(pages) {
  await chrome.storage.local.set({ [PRESET_PAGES_KEY]: pages });
}

function newPageId() {
  return `preset_page_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function pageMeta(page) {
  const presetList = Object.values(migratePresetMap(page.presets)).map((preset) => ({
    id: String(preset?.id ?? ''),
    name: String(preset?.name ?? ''),
    taskType: canonicalTaskType(preset?.taskType),
  })).filter((preset) => preset.id);
  return {
    id: page.id,
    name: page.name,
    updatedAt: page.updatedAt,
    presetCount: presetList.length,
    assignmentCount: Object.keys(page.assignments ?? {}).length,
    // 轮换页必须按“这一页”列出可选预设，不能继续拿当前全局库冒充。
    // 只回传 id/name/taskType，不把可能很大的 config 送进 popup。
    presets: presetList,
  };
}

/** 保存的是整个“预设”页：全部本地预设 + 全部按号分配。 */
export async function listPresetPages() {
  const pages = await loadPresetPages();
  return Object.values(pages).map(pageMeta).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

async function savePresetPageInternal({ id = null, name } = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('配置页名称不能为空');
  const pages = await loadPresetPages();
  const existing = id && pages[id] ? pages[id] : null;
  if (!existing && Object.keys(pages).length >= MAX_PRESET_PAGES) {
    throw new Error(`最多保存 ${MAX_PRESET_PAGES} 个预设配置页`);
  }
  const pageId = existing?.id ?? newPageId();
  const page = {
    id: pageId,
    name: cleanName,
    updatedAt: Date.now(),
    presets: clone(await loadPresets()),
    assignments: clone(await loadAssignments()),
  };
  pages[pageId] = page;
  await persistPresetPages(pages);
  return { ...pageMeta(page), replaced: Boolean(existing) };
}

/** 载入会完整替换当前预设与按号分配，因此 UI 必须先二次确认。 */
async function loadPresetPageInternal(id) {
  const pages = await loadPresetPages();
  const page = pages[id];
  if (!page) throw new Error('预设配置页不存在');
  presetCache = migratePresetMap(page.presets);
  assignCache = migrateAssignmentMap(page.assignments, presetCache);
  await chrome.storage.local.set({
    [PRESETS_KEY]: presetCache,
    [ASSIGN_KEY]: assignCache,
  });
  return pageMeta(page);
}

/**
 * 只读取某个配置页的内容，**不替换当前生效的预设库**。
 *
 * loadPresetPage 是"切换"语义（会覆盖全局），共生多页各用一套时不能用它 ——
 * 载入第 2 页就把第 1 页的覆盖了。这里提供纯读取版本，
 * 让 startFleet 能在启动时按页解析、把配置烘焙进各页 cfg，
 * 运行时就不再依赖"当前载入的是哪一套"。
 */
export async function readPresetPage(id) {
  const pages = await loadPresetPages();
  const page = pages[id];
  if (!page) return null;
  return {
    id: page.id,
    name: page.name,
    presets: migratePresetMap(page.presets),
    assignments: migrateAssignmentMap(page.assignments, migratePresetMap(page.presets)),
  };
}

/**
 * 用**指定配置页**里的预设解析一批任务配置，不碰全局预设库。
 *
 * @param {string} pageId       预设配置页 id；空则用当前全局库
 * @param {number[]} credIds
 * @param {string} taskType
 * @param {object} opts         { presetId, useAssignments }
 */
export async function resolveFromPage(pageId, credIds, taskType, opts = {}) {
  if (!pageId) {
    const { presetId = null, ...rest } = opts;
    if (!presetId) return resolveDispatchItems(credIds, taskType, rest);
    // resolveDispatchItems 本身不认识 presetId。旧代码直接把 opts 传进去会静默得到
    // null 配置，任务虽然启动了，实际却没用用户选的预设。
    const current = await loadPresets();
    const preset = current[presetId];
    if (!preset) throw new Error(`当前预设库里找不到预设（id=${presetId}）`);
    if (canonicalTaskType(preset.taskType) !== canonicalTaskType(taskType)) throw new Error('预设类型不匹配，请重新选择');
    return resolveDispatchItems(credIds, taskType, {
      ...rest,
      config: clone(preset.config ?? null),
      useAssignments: false,
    });
  }
  const page = await readPresetPage(pageId);
  if (!page) throw new Error(`预设配置页不存在（id=${pageId}），请在预设页重新保存一次`);

  const { presetId = null, config = null, useAssignments = true } = opts;
  const byId = page.presets ?? {};
  const assigns = page.assignments ?? {};

  // 调用方已经把 config 取好直传进来（bundle / 指定预设都走这条）
  if (config !== null && config !== undefined) {
    return credIds.map((id) => ({ id, config: clone(config) }));
  }
  // 显式给 presetId：从**本页**的预设里取
  if (presetId) {
    const pr = byId[presetId];
    if (pr) {
      if (canonicalTaskType(pr.taskType) !== canonicalTaskType(taskType)) throw new Error('预设类型不匹配，请重新选择');
      return credIds.map((id) => ({ id, config: clone(pr.config ?? null) }));
    }

    // v1.9.5 以前的 UI 有一个串页错误：页面下拉选择 A，但任务预设下拉仍来自
    // “当前载入”的 B，保存后就会得到 A 页面 + B 预设 ID 的不可能组合。
    // 对旧方案做一次安全自愈：目标页里该任务类型只有一个预设时，答案唯一，直接采用。
    // 如果有多个候选，绝不猜，仍明确报错让用户重新选择。
    const sameType = Object.values(byId).filter(
      (candidate) => canonicalTaskType(candidate?.taskType) === canonicalTaskType(taskType),
    );
    if (sameType.length === 1) {
      return credIds.map((id) => ({ id, config: clone(sameType[0].config ?? null) }));
    }
    const suffix = sameType.length > 1
      ? `；该任务类型有 ${sameType.length} 个候选，无法安全代选`
      : '';
    throw new Error(`配置页「${page.name}」里找不到预设（id=${presetId}）${suffix}`);
  }
  // 按号分配
  if (useAssignments) {
    return credIds.map((id) => {
      const pid = assigns?.[String(id)]?.[taskType] ?? null;
      const pr = pid ? byId[pid] : null;
      return { id, config: pr ? clone(pr.config ?? null) : null };
    });
  }
  return credIds.map((id) => ({ id, config: null }));
}

async function deletePresetPageInternal(id) {
  const pages = await loadPresetPages();
  if (!pages[id]) throw new Error('预设配置页不存在');
  delete pages[id];
  await persistPresetPages(pages);
  return { ok: true };
}

export async function exportPresetPages(ids = null) {
  const pages = await loadPresetPages();
  const wanted = Array.isArray(ids) && ids.length ? new Set(ids) : null;
  return {
    _pokefleet_preset_pages: true,
    version: PRESET_PAGES_VERSION,
    exportedAt: Date.now(),
    pages: Object.values(pages).filter((p) => !wanted || wanted.has(p.id)).map(clone),
  };
}

async function importPresetPagesInternal(data, overwrite = false) {
  if (!data || data._pokefleet_preset_pages !== true || !Array.isArray(data.pages)) {
    throw new Error('不是 PokeFleet 预设配置页导出文件');
  }
  const pages = await loadPresetPages();
  let added = 0;
  let replaced = 0;
  for (const raw of data.pages) {
    if (!raw || typeof raw !== 'object' || !String(raw.name ?? '').trim()) continue;
    const sourceId = String(raw.id ?? '');
    const exists = sourceId && pages[sourceId];
    if (exists && !overwrite) continue;
    if (!exists && Object.keys(pages).length >= MAX_PRESET_PAGES) break;
    const id = sourceId || newPageId();
    pages[id] = {
      id,
      name: String(raw.name).trim(),
      updatedAt: Number(raw.updatedAt) || Date.now(),
      presets: migratePresetMap(raw.presets),
      assignments: migrateAssignmentMap(raw.assignments, migratePresetMap(raw.presets)),
    };
    exists ? replaced++ : added++;
  }
  await persistPresetPages(pages);
  return { added, replaced };
}

// ——— 预设 CRUD ———

/** @returns {Promise<Array>} 按更新时间倒序 */
export async function listPresets() {
  const store = await loadPresets();
  return Object.values(store).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** 内部用：id → preset 的原始 map（dispatch 解析配置时按 id 直取）。 */
export async function listPresetsMap() {
  return loadPresets();
}

async function savePresetInternal(preset) {
  if (!preset || typeof preset !== 'object') throw new Error('预设数据无效');
  const name = String(preset.name ?? '').trim();
  const taskType = canonicalTaskType(preset.taskType);
  if (!name) throw new Error('预设名称不能为空');
  if (!taskType) throw new Error('预设 taskType 不能为空');
  if (!TASK_TYPES.includes(taskType)) throw new Error(`未知任务类型：${taskType}`);

  const store = await loadPresets();
  const id = preset.id && store[preset.id] ? preset.id : preset.id || newId();
  const existing = store[id];
  const saved = {
    id,
    name,
    taskType,
    config: preset.config ?? null,
    source: existing?.source ?? preset.source ?? 'manual',
    updatedAt: Date.now(),
  };
  store[id] = saved;
  await persistPresets();
  return { preset: saved };
}

async function deletePresetInternal(presetId) {
  const store = await loadPresets();
  if (!store[presetId]) throw new Error('预设不存在');
  delete store[presetId];
  await persistPresets();

  // 连带清掉引用了这条预设的分配，避免悬空引用。
  const asg = await loadAssignments();
  let changed = false;
  for (const cid of Object.keys(asg)) {
    for (const tt of Object.keys(asg[cid])) {
      if (asg[cid][tt] === presetId) {
        delete asg[cid][tt];
        changed = true;
      }
    }
    if (!Object.keys(asg[cid]).length) delete asg[cid];
  }
  if (changed) await persistAssignments();
  return { ok: true };
}

/**
 * 只解析 bundle，不写入预设库。
 * 大号独立 Bundle 使用这条纯解析路径，避免污染小号共用的预设库。
 * @param {string|object} json bundle 文本或已解析对象
 * @returns {Array<{name:string,taskType:string,config:object|null,source:string}>}
 */
export function parseBundleEntries(json, { skipped = [], allowEmpty = false } = {}) {
  let data = json;
  if (typeof json === 'string') {
    try {
      data = JSON.parse(json);
    } catch (e) {
      throw new Error(`bundle JSON 解析失败：${e.message}`);
    }
  }
  if (!data || typeof data !== 'object') throw new Error('bundle 格式无效：不是一个对象');

  /** @type {Array<{name:string,taskType:string,config:object|null,source:string}>} */
  const entries = [];

  if (data._lpm_manager_bundle) {
    const tools = data.tools;
    if (!tools || typeof tools !== 'object') throw new Error('bundle 缺少 tools 字段');
    const selected = new Map();
    for (const [rawTaskType, config] of Object.entries(tools)) {
      if (config == null || typeof config !== 'object') continue;
      const taskType = canonicalTaskType(rawTaskType);
      if (!TASK_TYPES.includes(taskType)) { skipped.push(rawTaskType); continue; }
      const candidate = {
        entry: { name: taskType, taskType, config, source: 'bundle' },
        canonical: rawTaskType === taskType,
      };
      const previous = selected.get(taskType);
      // 同时有旧 autoclaim_quests 和新 researcher 时，新键无条件优先，绝不导入两份。
      if (!previous || candidate.canonical || !previous.canonical) selected.set(taskType, candidate);
    }
    entries.push(...[...selected.values()].map((x) => x.entry));
    if (!entries.length && !skipped.length) throw new Error('bundle 的 tools 为空，没有可导入的预设');
  } else if (!data._lpm_preset && Object.keys(data).length === 1 && data.nursery
      && typeof data.nursery === 'object' && !Array.isArray(data.nursery)) {
    entries.push({ name: 'nursery', taskType: 'nursery', config: data.nursery, source: 'bundle' });
  } else if (data._lpm_preset) {
    const taskType = canonicalTaskType(data.task_type);
    if (!taskType) throw new Error('_lpm_preset 缺少 task_type');
    if (!TASK_TYPES.includes(taskType)) skipped.push(String(data.task_type));
    else entries.push({ name: String(data.name || taskType), taskType, config: data.config ?? null, source: 'preset' });
  } else {
    throw new Error('无法识别的格式：既不是 _lpm_manager_bundle 也不是 _lpm_preset');
  }

  if (!entries.length && !allowEmpty) throw new Error(`没有支持的预设；已忽略不支持项：${skipped.join('、')}`);
  return entries;
}

/**
 * 解析并导入 bundle 到共用预设库。解析失败一律抛明确错误，绝不静默吞掉。
 * 主任务区和“预设”页沿用这条路径；大号独立 Bundle 不调用它。
 * @param {string|object} json bundle 文本或已解析对象
 */
async function importBundleInternal(json, {preview = false, fingerprint} = {}) {
  const skipped = [];
  const entries = parseBundleEntries(json, { skipped, allowEmpty: true });

  const store = await loadPresets();
  // 同名同类型同来源的旧条目直接覆盖，不新建：
  // ① 重复导入同一份 bundle 不该成倍堆出垃圾预设（实测点两次就有 16 条）；
  // ② 必须复用旧 id —— pokefleet_assignments 是按 preset id 引用的，
  //    换新 id 会让用户已经配好的按号分配全部悬空。
  const keyOf = (p) => `${p.source}\x00${p.taskType}\x00${p.name}`;
  const existingByKey = new Map(Object.values(store).map((p) => [keyOf(p), p]));

  if (preview || fingerprint !== undefined) {
    // Match import semantics exactly. Same display name with a different source
    // or type is kept alongside the new entry and is never overwritten.
    const matches = entries.map(entry => existingByKey.get(keyOf(entry)) ?? null);
    const names = new Set(Object.values(store).map(p => p.name));
    const token = await configFingerprint({entries, matches, skipped,
      named:entries.map(e => names.has(e.name))});
    if (preview) {
      const changes = entries.map((e, i) => ({
        name:e.name, taskType:e.taskType,
        state:!matches[i] ? 'new' : JSON.stringify(matches[i].config) === JSON.stringify(e.config) ? 'same' : 'changed',
        duplicate:names.has(e.name),
      }));
      return {fingerprint:token, changes, skipped};
    }
    if (token !== fingerprint) throw Error('预设或导入内容已改变，请重新预览');
  }
  const created = [];
  const updated = [];
  const byTaskType = {};
  for (const e of entries) {
    const hit = existingByKey.get(keyOf(e));
    const preset = {
      id: hit?.id ?? newId(),
      name: e.name,
      taskType: e.taskType,
      config: e.config,
      source: e.source,
      updatedAt: Date.now(),
    };
    store[preset.id] = preset;
    (hit ? updated : created).push(preset);
    byTaskType[e.taskType] = (byTaskType[e.taskType] ?? 0) + 1;
  }
  await persistPresets();
  const all = [...created, ...updated];
  return {
    imported: all.length,
    skipped,
    skippedCount: skipped.length,
    created: created.length,
    updated: updated.length,
    byTaskType,
    presets: all,
  };
}

// ——— dispatch 配置解析（每个号取各自 resolvedConfig，background 派发与轮换引擎共用一条链） ———

/**
 * 优先级：configByCredential[id] > 该号 assignments 里该 taskType 的预设 config > config > null。
 *
 * useAssignments=false 时跳过按号分配那一级 —— 轮换引擎的 configSource='preset'/'server'
 * 语义是"显式指定，全员统一"，不能被单号的本地分配悄悄覆盖（SPEC §3.2 dispatch）。
 *
 * @param {number[]} credentialIds
 * @param {string} taskType
 * @param {{config?: object|null, configByCredential?: object|null, useAssignments?: boolean}} [opts]
 * @returns {Promise<Array<{id: number, config: object|null}>>}
 */
export async function resolveDispatchItems(credentialIds, taskType, { config = null, configByCredential = null, useAssignments = true } = {}) {
  const assignments = useAssignments ? await loadAssignments() : null;
  const presetMap = useAssignments ? await loadPresets() : null;
  const byCred = configByCredential ?? {};

  return credentialIds.map((id) => {
    if (Object.hasOwn(byCred, id) && byCred[id] != null) {
      return { id, config: byCred[id] };
    }
    if (useAssignments) {
      const presetId = assignments?.[String(id)]?.[taskType];
      const preset = presetId ? presetMap[presetId] : null;
      if (preset && preset.config != null) {
        return { id, config: preset.config };
      }
    }
    return { id, config: config ?? null };
  });
}

// ——— 按号分配 ———

/** @returns {Promise<object>} {[credentialId]: {[taskType]: presetId}} */
export async function listAssignments() {
  return loadAssignments();
}

// Each storage.set replaces the complete map. Only publish a staged copy after it
// has been persisted, and stop the batch at the first storage error.
const ASSIGN_CHUNK = 1000;

function sameAssignments(a, b) {
  return b && typeof b === 'object' && !Array.isArray(b)
    && Object.keys(a).length === Object.keys(b).length
    && Object.entries(a).every(([task, id]) => Object.hasOwn(b, task) && b[task] === id);
}

export function assignPresetBatch({ rows, preset, clearAll = false } = {}) {
  return serializePresetMutation(async () => {
    if (!Array.isArray(rows) || !rows.length) throw Error('请选择要分配的账号');
    const seen = new Set();
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || row.id <= 0 || seen.has(row.id) || !Object.hasOwn(row, 'before')) {
        throw Error('账号编号无效、重复或缺少分配快照，请重新选择');
      }
      seen.add(row.id);
    }
    if (clearAll !== true) {
      const store = await loadPresets();
      const current = preset && Object.hasOwn(store, preset.id) && store[preset.id];
      if (!current || current.id !== preset.id || current.taskType !== preset.taskType ||
          current.name !== preset.name || current.updatedAt !== preset.updatedAt ||
          JSON.stringify(current.config) !== JSON.stringify(preset.config)) {
        throw Error('预设已变更或删除，请刷新后重新选择');
      }
    }
    const result = {succeeded: [], failed: [], notAttempted: [], reasons: {}};
    const fail = (id, reason) => {
      result.failed.push(id);
      result.reasons[id] = reason;
    };
    const done = value => clearAll === true ? !Object.keys(value ?? {}).length
      : value?.[preset.taskType] === preset.id;
    let current = await loadAssignments();
    for (let start = 0; start < rows.length; start += ASSIGN_CHUNK) {
      const staged = {...current};
      const pending = [];
      for (const {id, before} of rows.slice(start, start + ASSIGN_CHUNK)) {
        const old = current[id] ?? {};
        if (done(old)) {
          result.succeeded.push(id);
          continue;
        }
        const matches = clearAll === true ? sameAssignments(old, before) : (old[preset.taskType] ?? null) === before;
        if (!matches) {
          fail(id, '分配已变更，请重新核对');
          continue;
        }
        if (clearAll === true) delete staged[id];
        else staged[id] = {...old, [preset.taskType]:preset.id};
        pending.push(id);
      }
      if (!pending.length) continue;
      try {
        await chrome.storage.local.set({[ASSIGN_KEY]:staged});
        assignCache = current = staged;
        result.succeeded.push(...pending);
      } catch {
        // A missing acknowledgement may mean the storage backend committed.
        assignCache = assignLoad = null;
        let actual;
        try {
          actual = await loadAssignments();
        } catch {
          assignCache = assignLoad = null;
        }
        result.error = actual ? '保存分配失败，请查看未完成名单' : '写入结果未确认，重试前会先核对已有分配';
        for (const id of pending) {
          if (actual && done(actual[id])) result.succeeded.push(id);
          else fail(id, actual ? '写入失败' : '未确认');
        }
        result.notAttempted = rows.slice(start + ASSIGN_CHUNK).map(row => row.id);
        break;
      }
    }
    return result;
  });
}

async function assignPresetInternal(credentialId, taskType, presetId) {
  if (credentialId == null) throw new Error('缺少 credentialId');
  if (!taskType) throw new Error('缺少 taskType');
  const asg = await loadAssignments();
  const key = String(credentialId);

  if (presetId == null) {
    if (asg[key]) {
      delete asg[key][taskType];
      if (!Object.keys(asg[key]).length) delete asg[key];
    }
  } else {
    const store = await loadPresets();
    const preset = store[presetId];
    if (!preset) throw new Error('预设不存在');
    if (preset.taskType !== taskType) {
      throw new Error(`预设类型不匹配：该预设是 ${preset.taskType}，不能分配到 ${taskType}`);
    }
    asg[key] = asg[key] ?? {};
    asg[key][taskType] = presetId;
  }
  await persistAssignments();
  return { ok: true };
}

// Bulk edits share the preset cache and persist saved pages and shared roles too.
// Selection identity includes the page, since snapshots reuse preset IDs.
const REPLACE_BACKUP_KEY = 'pokefleet_preset_replace_backup_v1';
const ROLE_KEY = 'pokefleet_role_presets_v1';
const serializeReplacement = serializePresetMutation;
async function replacementState() {
  await loadPresets(); // finish legacy migration before reading storage
  const raw = await chrome.storage.local.get([PRESETS_KEY, PRESET_PAGES_KEY, ROLE_KEY, REPLACE_BACKUP_KEY, ASSIGN_KEY]);
  return { assignments:clone(raw[ASSIGN_KEY] ?? {}), current:clone(raw[PRESETS_KEY] ?? {}), pages:clone(raw[PRESET_PAGES_KEY] ?? {}), roles:clone(raw[ROLE_KEY] ?? {}), backup:raw[REPLACE_BACKUP_KEY] };
}
function replacementEntries(state) {
  const out=[];
  const add = (scope, pageId, pageName, map) => {
    for(const [id,p] of Object.entries(map ?? {})) if(p && typeof p === 'object') out.push({key:JSON.stringify([scope,pageId,id]),scope,pageId,id,pageName,name:p.name||id,taskType:p.taskType,config:clone(p.config),record:p});
  };
  add('current','','当前预设库',state.current);
  for(const [id,page] of Object.entries(state.pages)) add('page',id,`配置页 · ${page.name||id}`,page.presets);
  for(const [id,role] of Object.entries(state.roles)) for(const [taskType,config] of Object.entries(role.bundleConfigs ?? {})) out.push({key:JSON.stringify(['role',id,taskType]),scope:'role',pageId:id,id:taskType,pageName:`角色预设 · ${role.name||id}`,name:taskType,taskType,config:clone(config),record:role});
  return out;
}
export async function listPresetReplacementEntries() {
  const state=await replacementState();
  return {entries:replacementEntries(state).map(({record,config,...e})=>({...e,hasTargets:!!config && typeof config === 'object' && ('target_boss_keys' in config || 'target_boss_dex_ids' in config || Array.isArray(config.filters)),hasCoordinates:!!config && typeof config === 'object' && (Array.isArray(config.areas) || 'center_lat' in config)})),canUndo:!!state.backup};
}
export async function previewPresetReplacement({keys,patch}) {
  const {replacePresetConfig}=await import('./preset_replace.js');
  const all=new Map(replacementEntries(await replacementState()).map(e=>[e.key,e]));
  if(!Array.isArray(keys)||!keys.length) throw Error('请勾选要替换的预设');
  return [...new Set(keys)].map(key=>{
    const e=all.get(key); if(!e) throw Error('选中的预设已删除，请重新打开快速替换');
    const {config,changes}=replacePresetConfig(e.config,patch);
    return {key:e.key,pageName:e.pageName,name:e.name,taskType:e.taskType,before:e.config,after:config,changes};
  });
}
export function applyPresetReplacement({preview,patch}) {
  return serializeReplacement(async()=>{
    const {replacePresetConfig}=await import('./preset_replace.js');
    if(!Array.isArray(preview)||!preview.length) throw Error('请先预览修改');
    const state=await replacementState(),all=new Map(replacementEntries(state).map(e=>[e.key,e]));
    const saved=[],seen=new Set(),now=Date.now();
    for(const row of preview) {
      if(seen.has(row.key)) throw Error('预览含重复条目'); seen.add(row.key);
      const e=all.get(row.key);
      if(!e||JSON.stringify(e.config)!==JSON.stringify(row.before)) throw Error('预设在预览后发生变化；未保存任何修改，请重新预览');
      const result=replacePresetConfig(e.config,patch);
      if(JSON.stringify(result.config)!==JSON.stringify(row.after)) throw Error('输入已变化，请重新预览');
      if(!result.changes.length) continue;
      saved.push({key:e.key,before:clone(e.config),after:clone(result.config)});
      if(e.scope==='role') e.record.bundleConfigs[e.id]=result.config; else e.record.config=result.config;
      e.record.updatedAt=now;
      if(e.scope==='page') state.pages[e.pageId].updatedAt=now;
    }
    if(!saved.length) return {changed:0,unchanged:preview.length};
    // One storage write: error leaves the in-memory cache unchanged.
    await chrome.storage.local.set({[PRESETS_KEY]:state.current,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[REPLACE_BACKUP_KEY]:{at:now,entries:saved}});
    presetCache=state.current;
    return {changed:saved.length,unchanged:preview.length-saved.length};
  });
}
export function undoPresetReplacement() {
  return serializeReplacement(async()=>{
    const state=await replacementState(),backup=state.backup;
    if (backup?.version === 2) return undoGroupedReplacement(state);
    if(!backup?.entries?.length) throw Error('没有可撤销的批量替换');
    const all=new Map(replacementEntries(state).map(e=>[e.key,e]));
    for(const row of backup.entries) {
      const e=all.get(row.key);
      if(!e||JSON.stringify(e.config)!==JSON.stringify(row.after)) throw Error('替换后有预设被修改或删除，不能覆盖这些新修改；未撤销任何条目');
      if(e.scope==='role') e.record.bundleConfigs[e.id]=clone(row.before); else e.record.config=clone(row.before);
      e.record.updatedAt=Date.now();
      if(e.scope==='page') state.pages[e.pageId].updatedAt=Date.now();
    }
    await chrome.storage.local.set({[PRESETS_KEY]:state.current,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[REPLACE_BACKUP_KEY]:null});
    presetCache=state.current;return {restored:backup.entries.length};
  });
}

function replacementGroups(state) {
  const groups=[];
  if(Object.keys(state.current).length) groups.push({key:'current',scope:'current',id:'',name:'当前预设库',record:{name:'当前预设库',presets:state.current,assignments:state.assignments}});
  for(const [id,record] of Object.entries(state.pages)) groups.push({key:`page:${id}`,scope:'page',id,name:record.name||id,record});
  for(const [id,record] of Object.entries(state.roles)) groups.push({key:`role:${id}`,scope:'role',id,name:record.name||id,record});
  return groups;
}
export async function listPresetReplacementGroups() {
  const state=await replacementState();
  return {groups:replacementGroups(state).map(({record,...g})=>({...g,tasks:[...new Set(g.scope==='role'?Object.keys(record.bundleConfigs||{}):Object.values(record.presets||{}).map(p=>p.taskType))]})),canUndo:!!state.backup};
}
async function groupedReplacementPlan(state, options) {
  const {editPresetGroup,suggestPresetName,uniquePresetName}=await import('./preset_replace_plan.js');
  const {groupKeys,taskTypes,patch,mode,names={},location='',oldPlace=''}=options||{};
  if(!Array.isArray(groupKeys)||!groupKeys.length) throw Error('请先选择要处理的预设方案');
  if(!Array.isArray(taskTypes)||!taskTypes.length||taskTypes.some(t=>!TASK_TYPES.includes(t))) throw Error('请选择对应任务');
  if(!['replace','copy'].includes(mode)) throw Error('请选择替换原预设或另存为新方案');
  const all=replacementGroups(state),lookup=new Map(all.map(g=>[g.key,g]));
  const used={page:new Set(Object.values(state.pages).map(p=>String(p.name).toLocaleLowerCase())),role:new Set(Object.values(state.roles).map(p=>String(p.name).toLocaleLowerCase()))};
  const rows=[];
  for(const key of [...new Set(groupKeys)]) {
    const g=lookup.get(key);if(!g)throw Error('选择的预设已删除，请重新载入');
    const {after,tasks,missing}=editPresetGroup(g.record,g.scope,[...new Set(taskTypes)],patch);
    let name=names[key] == null ? suggestPresetName(g.name,location,oldPlace,mode==='copy') : String(names[key]).trim();
    if(mode==='replace' && g.scope==='current') name=g.name;
    if(!name||name.length>80)throw Error('新方案名称需为 1–80 个字符');
    if(mode==='copy') {
      const set=used[g.scope==='role'?'role':'page'];
      if(names[key]!=null && set.has(name.toLocaleLowerCase()))throw Error(`名称「${name}」已存在，请修改名称`);
      name=uniquePresetName(name,set);
    } else if(name!==g.name) {
      const siblings=all.filter(x=>x.scope===g.scope&&x.key!==key);
      if(siblings.some(x=>x.name.toLocaleLowerCase()===name.toLocaleLowerCase()) || rows.some(x=>x.scope===g.scope&&x.name.toLocaleLowerCase()===name.toLocaleLowerCase())) throw Error(`名称「${name}」已存在，请修改名称`);
    }
    after.name=name;
    const changedFields=tasks.reduce((n,t)=>n+t.changes.length,0);
    // A missing selected task never produces or renames an unrelated plan.
    const actionable=tasks.length>0&&(mode==='copy'||changedFields>0||name!==g.name);
    rows.push({key,scope:g.scope,id:g.id,oldName:g.name,name,before:clone(g.record),after,tasks,missing,changedFields,actionable});
  }
  const newPages=mode==='copy'?rows.filter(r=>r.actionable&&r.scope!=='role').length:0;
  if(Object.keys(state.pages).length+newPages>MAX_PRESET_PAGES) throw Error(`另存后超过 ${MAX_PRESET_PAGES} 个预设配置页，请减少选择或清理旧配置页`);
  return {mode,rows};
}
export async function previewGroupedPresetReplacement(options) {
  return groupedReplacementPlan(await replacementState(),options);
}
export function applyGroupedPresetReplacement({options,preview}) {
  return serializeReplacement(async()=>{
    const state=await replacementState(),plan=await groupedReplacementPlan(state,options);
    if(!preview || JSON.stringify(preview)!==JSON.stringify(plan)) throw Error('预设或输入在预览后发生变化；未保存任何修改，请重新预览');
    const saved=[],now=Date.now();
    for(const row of plan.rows) {
      if(!row.actionable)continue;
      const after=clone(row.after);after.updatedAt=now;
      const scope=plan.mode==='copy'&&row.scope==='current'?'page':row.scope;
      const id=plan.mode==='copy'?(scope==='role'?crypto.randomUUID():newPageId()):row.id;
      if(scope!=='current')after.id=id;
      if(plan.mode==='copy' && (scope==='role'?state.roles[id]:state.pages[id]))throw Error('生成的方案标识冲突，请重试');
      saved.push({scope,id,before:plan.mode==='copy'?null:clone(row.before),after:clone(after)});
      if(scope==='current')state.current=after.presets;
      else if(scope==='role')state.roles[id]=after;else state.pages[id]=after;
    }
    if(!saved.length)return {changed:0,created:0,skipped:plan.rows.length};
    await chrome.storage.local.set({[PRESETS_KEY]:state.current,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[REPLACE_BACKUP_KEY]:{version:2,at:now,entries:saved}});
    presetCache=state.current;
    return {changed:plan.mode==='replace'?saved.length:0,created:plan.mode==='copy'?saved.length:0,skipped:plan.rows.length-saved.length,names:plan.rows.filter(r=>r.actionable).map(r=>r.name)};
  });
}
async function undoGroupedReplacement(state) {
  const entries=state.backup.entries;
  for(const row of entries) {
    const current=row.scope==='current'?{name:'当前预设库',presets:state.current,assignments:state.assignments,updatedAt:row.after.updatedAt}:row.scope==='role'?state.roles[row.id]:state.pages[row.id];
    if(JSON.stringify(current)!==JSON.stringify(row.after))throw Error('保存后有方案被修改或删除，不能覆盖新修改；未撤销任何条目');
  }
  for(const row of entries) {
    if(row.scope==='current')state.current=clone(row.before.presets);
    else {
      const map=row.scope==='role'?state.roles:state.pages;
      if(row.before===null)delete map[row.id];else map[row.id]=clone(row.before);
    }
  }
  await chrome.storage.local.set({[PRESETS_KEY]:state.current,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[REPLACE_BACKUP_KEY]:null});
  presetCache=state.current;return {restored:entries.length};
}

export function savePresetPage(...args) { return serializePresetMutation(async () => { try { return await savePresetPageInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function loadPresetPage(...args) { return serializePresetMutation(async () => { try { return await loadPresetPageInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function deletePresetPage(...args) { return serializePresetMutation(async () => { try { return await deletePresetPageInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function importPresetPages(...args) { return serializePresetMutation(async () => { try { return await importPresetPagesInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function savePreset(...args) { return serializePresetMutation(async () => { try { return await savePresetInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function deletePreset(...args) { return serializePresetMutation(async () => { try { return await deletePresetInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function previewPresetBundle(json) {
  return serializePresetMutation(() => importBundleInternal(json, {preview:true}));
}
export function importBundle(...args) { return serializePresetMutation(async () => { try { return await importBundleInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }
export function assignPreset(...args) { return serializePresetMutation(async () => { try { return await assignPresetInternal(...args); } catch (error) { presetCache = null; presetLoad = null; assignCache = null; assignLoad = null; throw error; } }); }

const DELETE_BACKUP_KEY = 'pokefleet_preset_delete_backup_v1';
export async function previewPresetDeletion({groupKeys} = {}) {
  if (!Array.isArray(groupKeys) || !groupKeys.length) throw Error('请选择要删除的预设');
  const groups = new Map(replacementGroups(await replacementState()).map(g => [g.key,g]));
  return [...new Set(groupKeys)].map(key => {
    const g = groups.get(key); if (!g) throw Error('预设列表已变化，请重新选择');
    return {key:g.key,scope:g.scope,id:g.id,name:g.name,record:clone(g.record)};
  });
}
export function deletePresetGroups({groupKeys,preview} = {}) {
  return serializePresetMutation(async () => {
    const rows = await previewPresetDeletion({groupKeys});
    if (JSON.stringify(rows) !== JSON.stringify(preview)) throw Error('预设在预览后发生变化；未删除，请重新预览');
    const state = await replacementState();
    for (const row of rows) {
      if (row.scope === 'current') { state.current = {}; state.assignments = {}; }
      else delete (row.scope === 'role' ? state.roles : state.pages)[row.id];
    }
    await chrome.storage.local.set({[PRESETS_KEY]:state.current,[ASSIGN_KEY]:state.assignments,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[DELETE_BACKUP_KEY]:{rows,at:Date.now()}});
    presetCache = state.current; assignCache = state.assignments;
    return {deleted:rows.length};
  });
}
export function undoPresetDeletion() {
  return serializePresetMutation(async () => {
    const { [DELETE_BACKUP_KEY]:backup } = await chrome.storage.local.get(DELETE_BACKUP_KEY);
    if (!backup?.rows?.length) throw Error('没有可撤销的预设删除');
    const state = await replacementState();
    for (const row of backup.rows) {
      if (row.scope === 'current') {
        if (Object.keys(state.current).length || Object.keys(state.assignments).length) throw Error('当前预设库已有新内容，请先保存为配置页后再撤销，避免覆盖');
        state.current=clone(row.record.presets);state.assignments=clone(row.record.assignments);
      } else {
        const map=row.scope==='role'?state.roles:state.pages;
        if (map[row.id]) throw Error('原预设标识已被使用，未覆盖任何新内容');
        map[row.id]=clone(row.record);
      }
    }
    if(Object.keys(state.pages).length>MAX_PRESET_PAGES)throw Error(`恢复后超过 ${MAX_PRESET_PAGES} 个配置页，请先清理新建副本`);
    await chrome.storage.local.set({[PRESETS_KEY]:state.current,[ASSIGN_KEY]:state.assignments,[PRESET_PAGES_KEY]:state.pages,[ROLE_KEY]:state.roles,[DELETE_BACKUP_KEY]:null});
    presetCache=state.current;assignCache=state.assignments;
    return {restored:backup.rows.length};
  });
}
