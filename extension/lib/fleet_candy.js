import {readPokemonPages,stockIsVerified} from './inventory_pages.js';
import {smartCandyOptions,planSmartCandy} from './smart_candy.js';
import { ONLINE_STATUSES } from './api.js';
import { normalizeInventorySnapshot, completeInventoryItemCounts, inventoryItemCounts, isPerfectPokemon, hasCostume } from './inventory_normalize.js';
import { withCandyAccount, CANDY_INTENT_PREFIX } from './candy_guard.js';

export const CANDY_RULES = [
  ['perfect', '4★ / 100% IV', 100], ['gigantamax', 'Gigantamax 超极巨化', 90],
  ['shadow', 'Shadow 暗影', 80], ['shiny', 'Shiny 闪光', 70],
  ['gl', 'GL 排名达标', 60], ['ul', 'UL 排名达标', 60],
  ['dynamax', 'Dynamax 极巨化', 50], ['costume', 'Costume 装扮', 40],
  ['background', 'Location Card 背卡', 30], ['xxl', 'XXL', 20], ['xxs', 'XXS', 20],
  ['favorite', '收藏标记', 10], ['any', '任意其他种类', 1],
];
export const BATCH_CANDY_KEY = 'pokefleet_batch_candy_journal_v1';
const journalWrites = new WeakMap();
export const candyJournalFor = (value, runId) => value?.runId === runId ? value : value?.previousRuns?.[runId];
const integer = (v, fallback, max = 1_000_000) => Number.isSafeInteger(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : fallback;
export function parseCandySpecies(value) {
  const parts = Array.isArray(value) ? value : String(value ?? '').split(/[\s,，;；]+/).filter(Boolean);
  if (parts.some(v => !/^#?\d+$/.test(String(v)) || Number(String(v).replace('#', '')) < 1 || Number(String(v).replace('#', '')) > 9999))
    throw new Error('Candy 名单请填写图鉴编号（1–9999），用逗号或换行分隔，例如 150,384,483');
  return [...new Set(parts.map(v => Number(String(v).replace('#', ''))))];
}
export function normalizeCandyConfig(raw = {}) {
  if (raw.enabled === true) {
    for (const type of ['regular', 'xl']) if (raw[type]?.enabled === true) {
      for (const field of ['amount', 'reserve', 'accountCap', 'budget']) {
        const value = raw[type][field];
        if (value != null && (!Number.isSafeInteger(Number(value)) || Number(value) < 0 || Number(value) > 1_000_000))
          throw new Error(`自动 Candy：${type}.${field} 必须是 0–1000000 的整数`);
      }
    }
  }
  const typeCfg = (v = {}, regular = false) => ({
    enabled: v.enabled === true,
    mode: ['fixed', 'percent', 'excess', 'all', 'slots'].includes(v.mode) ? v.mode : 'fixed',
    amount: integer(v.amount, regular ? 10 : 1), reserve: integer(v.reserve, regular ? 100 : 20),
    accountCap: integer(v.accountCap, regular ? 50 : 5), budget: integer(v.budget, regular ? 200 : 20),
  });
  return {
    enabled: raw.enabled === true, preview: raw.preview !== false,
    concurrency: Math.max(1, integer(raw.concurrency, 1, Number.MAX_SAFE_INTEGER)),
    strategy: ['priority', 'priority_weighted', 'weighted', 'highest', 'smart'].includes(raw.strategy) ? raw.strategy : 'priority_weighted',
    smart:smartCandyOptions(raw.smart), preferred: parseCandySpecies(raw.preferred), excluded: parseCandySpecies(raw.excluded),
    weights: Object.fromEntries(CANDY_RULES.map(([id, , weight]) => [id, integer(raw.weights?.[id], raw.weights ? 0 : (id === 'any' ? 0 : weight), 10000)])),
    minIv: Math.min(100, Math.max(0, Number(raw.minIv) || 0)),
    glRank: Math.max(1, integer(raw.glRank, 100, 4096)), ulRank: Math.max(1, integer(raw.ulRank, 100, 4096)),
    excludeCapped: raw.excludeCapped !== false,
    bagThreshold: Math.min(100, Math.max(0, Number(raw.bagThreshold) || 0)),
    gapMs: Math.max(250, integer(raw.gapMs, 1500, 60000)),
    regular: typeCfg(raw.regular, true), xl: typeCfg(raw.xl),
  };
}
export function validateCandyConfig(cfg) {
  if (!cfg.enabled) return;
  if (!cfg.regular.enabled && !cfg.xl.enabled) throw new Error('自动 Candy：至少启用普通或 XL 中的一种');
  if (cfg.strategy === 'priority' && !cfg.preferred.length) throw new Error('自动 Candy：仅固定名单模式需要填写图鉴编号');
  if (cfg.strategy!=='smart' && !cfg.preferred.length && !Object.values(cfg.weights).some(w => w > 0)) throw new Error('自动 Candy：请填写固定名单或启用至少一项候选权重');
  for (const [label, c] of [['普通', cfg.regular], ['XL', cfg.xl]]) if (c.enabled) {
    if (!['excess','all'].includes(c.mode) && c.amount < 1) throw new Error(`自动 Candy：${label}数量/比例必须大于 0`);
    if (c.mode === 'percent' && c.amount > 100) throw new Error(`自动 Candy：${label}比例不能超过 100%`);
    if (c.accountCap < 1 || c.budget < 1) throw new Error(`自动 Candy：${label}每号上限和整批预算必须为正整数`);
  }
}
function ruleMatches(row, id, cfg) {
  if (id === 'any') return true;
  if (id === 'perfect') return isPerfectPokemon(row);
  if (id === 'costume') return hasCostume(row);
  if (id === 'background') return Number(row.locationCardId) > 0 || !!row.locationCardAsset || !!row.locationCardName;
  if (id === 'gl' || id === 'ul') {
    const p = id === 'gl' ? row.pvpGreat : row.pvpUltra;
    return !!p && p.rank > 0 && p.rank <= cfg[id + 'Rank'] && (!cfg.excludeCapped || !p.capped);
  }
  return row[id] === 1 || row[id] === true;
}
export function selectCandySpecies(rows, cfg, random = Math.random) {
  const excluded = new Set(cfg.excluded);
  const candidates = new Map();
  for (const row of rows ?? []) {
    if (!Number.isSafeInteger(row.speciesId) || row.speciesId <= 0 || row.speciesId > 9999 || excluded.has(row.speciesId)) continue;
    if (cfg.minIv > 0 && (!Number.isFinite(row.iv) || row.iv < cfg.minIv)) continue;
    const matched = CANDY_RULES.filter(([id]) => cfg.weights[id] > 0 && ruleMatches(row, id, cfg));
    const score = matched.reduce((sum, [id]) => sum + cfg.weights[id], 0);
    const prior = candidates.get(row.speciesId);
    // Duplicated Pokémon never give a species extra lottery tickets. Use its best individual.
    if (!prior || score > prior.score) candidates.set(row.speciesId, {
      speciesId: row.speciesId, name: row.name || '#' + row.speciesId, score,
      reason: matched.map(([id, label]) => `${label}(${cfg.weights[id]})`).join(' + '),
    });
  }
  if (cfg.strategy.startsWith('priority')) {
    for (const id of cfg.preferred) if (candidates.has(id)) return { ...candidates.get(id), reason: `固定名单第 ${cfg.preferred.indexOf(id) + 1} 位` };
    if (cfg.strategy === 'priority') return null;
  }
  let eligible = [...candidates.values()].filter(c => c.score > 0).sort((a, b) => a.speciesId - b.speciesId);
  if (!eligible.length) return null;
  if (cfg.strategy === 'highest') {
    const max = Math.max(...eligible.map(c => c.score));
    eligible = eligible.filter(c => c.score === max);
    return eligible[Math.min(eligible.length - 1, Math.floor(Math.max(0, random()) * eligible.length))];
  }
  let ticket = Math.min(0.9999999999999999, Math.max(0, random())) * eligible.reduce((sum, c) => sum + c.score, 0);
  for (const c of eligible) { ticket -= c.score; if (ticket < 0) return c; }
  return eligible.at(-1);
}
export function candyAmount(stock, cfg, budgetLeft) {
  if (!cfg.enabled || !Number.isSafeInteger(stock) || stock < 0) return 0;
  if(cfg.mode==='all')return Math.max(0,Math.min(stock,budgetLeft));
  const excess = Math.max(0, stock - cfg.reserve);
  const desired = cfg.mode === 'percent' ? Math.floor(excess * cfg.amount / 100) : cfg.mode === 'excess' ? excess : cfg.amount;
  return Math.max(0, Math.min(desired, excess, cfg.accountCap, budgetLeft));
}
const uncertain = intent => intent && (intent.needsReview || ['submitting', 'unknown'].includes(intent.state));

/** No automatic retry of a consuming request. All writes precede POST. A failed
 * final journal write is safe: the persisted `submitting` entry blocks replay. */
export function createBatchCandy({ api, storage, saveItems = async () => {}, saveSnapshot = async () => {}, onSuccess = async () => {}, random = Math.random, loadSmartData }) {
  return { runAccount: (args) => withCandyAccount(args.credential.id, async cid => {
    const { runId, scope, batchKey, credential, assertActive = async () => {} } = args;
    const cfg = normalizeCandyConfig(args.config);
    if (!cfg.enabled) return { state: 'skipped', reason: '功能未开启', actions: [] };
    validateCandyConfig(cfg);
    await assertActive();
    const store = (await storage.get(BATCH_CANDY_KEY))[BATCH_CANDY_KEY];
    const journal = candyJournalFor(store, runId) || { runId, entries: {} };
    const entryKey = `${scope}:${cid}`;
    let entry = journal.entries[entryKey];
    // Reserve from the latest shared balance inside one storage transaction.
    // The mutex ends before POST, so separate accounts still run concurrently.
    const updateJournal = fn => {
      const task = (journalWrites.get(storage) || Promise.resolve()).then(async () => {
        const envelope = (await storage.get(BATCH_CANDY_KEY))[BATCH_CANDY_KEY];
        const current = candyJournalFor(envelope, runId) || {runId, entries:{}};
        const result = fn(current);
        const previousRuns = {...envelope?.previousRuns};
        if (envelope?.runId && envelope.runId !== runId) {
          const {previousRuns: ignored, ...prior} = envelope;
          previousRuns[envelope.runId] = prior;
        }
        delete previousRuns[runId];
        if (journal.smartData) current.smartData = journal.smartData;
        try { await storage.set({[BATCH_CANDY_KEY]: {...current, previousRuns}}); }
        catch (error) {
          if (entry?.actions?.some(a => ['submitting','success','unknown'].includes(a.state))) error.candyUncertain = true;
          throw error;
        }
        return result;
      });
      journalWrites.set(storage, task.catch(() => {}));
      return task;
    };
    const persist = () => updateJournal(current => {current.entries[entryKey] = entry;});
    // Finished accounts remain finished on strict whole-batch retries.
    if (entry?.done) return { ...entry, replaySkipped: true, servicePause: null };
    const intentKey = CANDY_INTENT_PREFIX + cid;
    const previousIntent = (await storage.get(intentKey))[intentKey];
    if (uncertain(previousIntent) || entry?.actions?.some(a => ['submitting', 'unknown'].includes(a.state))) {
      entry = { ...entry, batchKey, done: true, state: 'unknown', reason: '上次扣糖结果未知，自动使用已锁住；请到仓库读取余额并人工核对', actions: entry?.actions ?? [] };
      await persist(); return entry;
    }
    if (entry?.actions?.some(a => a.state === 'rejected')) {
      entry.done = true; entry.state = 'rejected'; await persist(); return entry;
    }
    const online = async () => {
      await assertActive();
      const status = await api.sessionStatus();
      return (status?.sessions ?? []).some(s => String(s.credential_id) === cid && ONLINE_STATUSES.has(String(s.status).toLowerCase()));
    };
    const skip = async reason => {
      entry = { ...entry, batchKey, done: true, state: 'skipped', reason, actions: entry?.actions ?? [] };
      await persist(); return entry;
    };
    if (!await online()) return skip('当前账号未在线，不登录、不切换账号');
    await assertActive();
    const player = await api.getPlayer(Number(cid));
    await assertActive();
    const stockReadStartedAt=Date.now();
    const pokemon = await readPokemonPages(pagePath=>api.syncPokemon(Number(cid),{pagePath,wireEnvelope:true}),cid);
    await assertActive();
    const inventory = await api.syncInventory(Number(cid));
    const snapshot = normalizeInventorySnapshot({ credential, player, pokemon, inventory },null,completeInventoryItemCounts(inventory));
    await assertActive();
    if(!snapshot.pokemon.length && snapshot.account.pokemonComplete===false)throw Error('精灵清单不完整，保留上次仓库');
    snapshot.stockVerified=stockIsVerified(snapshot,pokemon,player);
    snapshot.account.stockReadStartedAt=stockReadStartedAt;
    if(snapshot.stockVerified)await saveSnapshot(snapshot,{captureStartedAt:stockReadStartedAt});
    if (cfg.bagThreshold) {
      const { maxItemStorage, itemCount, itemCountReliable } = snapshot.account;
      if (!(maxItemStorage > 0) || itemCountReliable !== true || !Number.isFinite(Number(itemCount)))
        return skip('未读到该账号真实背包占用量，不推测是否达到触发线');
      if (itemCount / maxItemStorage * 100 < cfg.bagThreshold) return skip(`背包 ${itemCount}/${maxItemStorage}（${(itemCount / maxItemStorage * 100).toFixed(1)}%），未达到 ${cfg.bagThreshold}% 触发线 · 读取于 ${new Date(snapshot.capturedAt).toLocaleTimeString()}`);
    }
    const smart=cfg.strategy==='smart';
    let selected=entry?.selected ?? (smart?null:selectCandySpecies(snapshot.pokemon,cfg,random));
    if(smart&&!entry?.smartPlan){
      if(!loadSmartData)throw Error('智能极巨资料未接入');
      const {catalog,reference}=journal.smartData??=await loadSmartData();
      const rows=snapshot.pokemon.filter(r=>!cfg.excluded.includes(r.speciesId)&&(!cfg.minIv||r.iv>=cfg.minIv));
      const amounts=Object.fromEntries(['regular','xl'].map((type,i)=>[type,candyAmount(Number(snapshot.items[1301+i]||0),cfg[type],cfg[type].budget)]));
      const plan=planSmartCandy({catalog,reference,rows,fallbackRows:snapshot.pokemon.filter(r=>!cfg.excluded.includes(r.speciesId)),inventory,config:{...cfg.smart,excluded:cfg.excluded,clearTypes:['regular','xl'].filter(t=>cfg[t].enabled&&cfg[t].mode==='all')},amounts,limits:cfg});
      if(!plan.actions.length)return skip(plan.skipped.join('；')||'没有符合极巨输出规则的糖果缺口 / 候选');
      entry={batchKey,selected:{name:'智能极巨主力',reason:reference.version},smartPlan:plan.actions,diagnostics:plan.diagnostics,skipped:plan.skipped,actions:[],done:false};
    }
    if(!smart&&!selected)return skip('当前仓库没有符合名单/排除/IV/权重规则的种类');
    if(!smart&&!snapshot.pokemon.some(p=>p.speciesId===selected.speciesId))return skip('之前选中的种类已不在当前仓库，不改选后继续扣糖');
    entry ??= {batchKey,selected,actions:[],done:false};
    await persist();
    let items=snapshot.items;
    const operations=smart?entry.smartPlan:[{type:'regular',itemId:1301,...selected},{type:'xl',itemId:1302,...selected}];
    for(const [operationIndex,operation] of operations.entries()){
      const {type,itemId}=operation;selected=operation;
      if(!cfg[type].enabled||entry.actions.some(a=>smart?a.operationIndex===operationIndex:a.itemId===itemId))continue;
      await assertActive();
      if (!cfg.preview) {
        if (!await online()) { entry.reason = '提交前账号离线，剩余操作跳过'; break; }
        // A preview/cached item balance is never authority for a real debit.
        await assertActive();
        items = inventoryItemCounts(await api.syncInventory(Number(cid)));
      }
      const before = Number(items[String(itemId)] ?? 0);
      await assertActive();
      const action = await updateJournal(current => {
        const committed = Object.values(current.entries).filter(e => e.batchKey === batchKey)
          .flatMap(e => e.actions ?? []).filter(a => a.itemId === itemId && a.state !== 'rejected' && a.state !== 'skipped')
          .reduce((sum, a) => sum + a.count, 0);
        const allowance = candyAmount(before, cfg[type], Math.max(0, cfg[type].budget - committed));
        const already = smart ? entry.actions.filter(a => a.itemId === itemId && a.state !== 'rejected').reduce((n,a) => n+a.count,0) : 0;
        const limit = cfg[type].mode === 'all' ? Infinity : cfg[type].accountCap;
        const count = smart ? Math.min(operation.count, allowance, Math.max(0,limit-already)) : allowance;
        const action = {operationIndex, speciesId:selected.speciesId, name:selected.name, reason:selected.reason, itemId, count, before,
          state: count ? (cfg.preview ? 'preview' : 'submitting') : 'skipped'};
        if (!count) action.reason = '余额/保留量/每号上限/整批预算限制，无可用数量';
        entry.actions.push(action);
        current.entries[entryKey] = entry;
        return action;
      });
      const {count} = action;
      if (!count) continue;
      if(cfg.preview){items={...items,[itemId]:before-count};continue;}
      // Single atomic storage.set for the per-account unknown guard. The batch
      // journal is already submitting, so either write can independently block replay.
      const intent = { source: 'batch', token: crypto.randomUUID(), credentialId: cid,
        speciesId: selected.speciesId, name: selected.name, itemId, count, before, state: 'submitting', createdAt: Date.now() };
      await storage.set({ [intentKey]: intent });
      await assertActive();
      try {
        const response = await api.useRareCandy(Number(cid), selected.speciesId, count, itemId);
        action.state = response?.status === 'SUCCESS' || (response?.success === true && !response?.status)
          ? 'success' : response?.status ? 'rejected' : 'unknown';
        if (action.state !== 'success') action.reason = response?.status || '响应未明确确认成功';
      } catch (error) {
        const status = Number(error?.status);
        // 408/timeouts/5xx may have applied the action: never infer no debit.
        action.state = status >= 400 && status < 500 && status !== 408 ? 'rejected' : 'unknown';
        action.reason = /raid.*progress/i.test(error?.message ?? '') ? '正在团战，服务端拒绝；不重试、不停止团战' : String(error?.message ?? error);
        if (!status || [401, 403, 408, 429].includes(status) || status >= 500) entry.servicePause = { status: status || 0, message: action.reason };
      }
      await persist();
      await storage.set({ [intentKey]: { ...intent, state: action.state, needsReview: action.state === 'unknown', result: { state: action.state, message: action.reason ?? '自动 Candy 已完成' } } });
      if (action.state === 'success') {
        try {
          await assertActive();
          const inventory = await api.syncInventory(Number(cid));
          items = inventoryItemCounts(inventory);
          action.after = Number(items[String(itemId)] ?? 0);
          await assertActive();
          const player = await api.getPlayer(Number(cid));
          await saveItems(cid, items, Date.now(), { inventory, player });
        } catch { action.refreshPending = true; }
        await onSuccess(Number(cid)).catch(() => {});
      }
      // Only a definitive rejection may advance an explicit fallback list.
      if(action.state==='rejected'&&!entry.servicePause&&operation.reserve){const nextIndex=(operation.fallbackIndex||0)+1,next=operation.fallbacks?.[nextIndex];if(next){action.supersededFallback=true;operations.splice(operationIndex+1,0,{...operation,...next,fallbackIndex:nextIndex,reason:'清糖兜底 · 前序被明确拒绝，继续 '+next.name});await persist();continue;}}
      if (action.state !== 'success') break;
    }
    entry.done = true;
    entry.state = entry.actions.some(a => ['unknown', 'submitting'].includes(a.state)) ? 'unknown'
      : entry.actions.some(a => a.state === 'rejected'&&!a.supersededFallback) ? 'rejected'
        : entry.actions.some(a => a.state === 'success') ? 'success'
          : entry.actions.some(a => a.state === 'preview') ? 'preview' : 'skipped';
    await persist(); return entry;
  }) };
}

