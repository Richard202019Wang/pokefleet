import {createDiagnostic,diagnosticStep,DIAGNOSTIC_PREFIX} from './collection_diagnostic.js';
import {setMeta} from './inventory_db.js';
import {indexPokemon, readResources} from '../inventory/cultivation-picker.js';
import {extractCollectionData} from './collection_data.js';
import {readPokemonPages,validateStockIndividuals} from './inventory_pages.js';
import { inventoryResponseChecks, normalizeInventorySnapshot,completeInventoryItemCounts,inventoryItemTotal } from './inventory_normalize.js';
import { replaceAccountSnapshot, backupSnapshot, inventoryStats, getAccountSnapshot, retainStockAfterRead,accountHadItems } from './inventory_db.js';

const QUEUE_KEY = 'pokefleet_inventory_capture_queue_v1';
const STATS_KEY = 'pokefleet_inventory_capture_stats_v1';
const BACKOFF_KEY = 'pokefleet_inventory_backoff_until_v1';
const SETTINGS_KEY = 'pokefleet_inventory_capture_settings_v1';
export const CAPTURE_ALARM = 'pokefleet_inventory_capture';
let deps, running = false, generation = 0, controller = null;
let serial = Promise.resolve(), settingsSerial = Promise.resolve(), foreground = 0, quietUntil = 0, stopping = 0;
let wakeTimer = null;
let credentialCache = { at: 0, rows: [] };
let currentId = null, currentManual = false;
const manualRequest = item => item?.source === 'manual-online';
export const captureGeneration = () => generation;
async function recordResult(key) {
  const got = await chrome.storage.local.get(STATS_KEY);
  const stats = { completed: 0, failed: 0, ...(got[STATS_KEY] ?? {}) };
  stats[key]++;
  await chrome.storage.local.set({ [STATS_KEY]: stats });
}
const cancelled = () => new DOMException('采集已停止或让位于任务', 'AbortError');
const infra = (err) => err?.transport || [0, 401, 403, 429].includes(Number(err?.status))
  || Number(err?.status) >= 500 || err?.name === 'TimeoutError'
  || /switching sessions too fast|temporar|unavailable|timeout|failed to fetch/i.test(String(err?.message ?? ''));

export function standaloneCaptureAllowed(fleet) {
  return !!fleet && ((fleet.phase === 'dispatch' && (fleet.cfg.inventoryOnly || fleet.cfg.capacityCandy))
    || (fleet.phase === 'soak' && fleet.cfg.capacityCleanup));
}
export function initInventoryCapture(injected) { deps = injected; }
async function settings() {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  return { enabled: true, paused: false, gapMs: 1500, ...(got[SETTINGS_KEY] ?? {}) };
}
export function interruptInventoryCapture() { controller?.abort(); }
// Called synchronously before normal API work. It never delays foreground requests.
function backoff() {
  quietUntil = Math.max(quietUntil, Date.now() + 60_000);
  void chrome.storage.local.set({ [BACKOFF_KEY]: quietUntil }).catch(() => {});
}
export function observeApiActivity(event) {
  if (event.active === true) { foreground++; interruptInventoryCapture(); }
  if (event.active === false) { foreground = Math.max(0, foreground - 1); quietUntil = Math.max(quietUntil, Date.now() + 1500); }
  if (event.error && infra(event.error)) {
    backoff();
    interruptInventoryCapture();
  }
}
function updateSettings(change) {
  const write = settingsSerial.then(async () => {
    const cfg = await settings();
    Object.assign(cfg,change);
    await chrome.storage.local.set({[SETTINGS_KEY]:cfg});
    return cfg;
  });
  settingsSerial = write.catch(()=>{});
  return write;
}
export async function configureCapture({ enabled, gapMs } = {}) {
  const change = {};
  if (typeof enabled === 'boolean') change.enabled = enabled;
  if (gapMs != null) change.gapMs = Math.max(250, Math.min(60_000, Number(gapMs) || 1500));
  const cfg = await updateSettings(change);
  if (enabled === false && !currentManual) interruptInventoryCapture();
  return cfg;
}
export const setCaptureGap = (gapMs) => configureCapture({ gapMs });
async function readQueue() {
  const got = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(got[QUEUE_KEY]) ? got[QUEUE_KEY] : [];
}
function mutateQueue(fn) {
  const run = serial.then(async () => {
    const next = await fn(await readQueue());
    await chrome.storage.local.set({ [QUEUE_KEY]: next });
    return next;
  });
  serial = run.catch(() => {});
  return run;
}
async function wake(ms = 1500) {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => { void processInventoryQueue().catch(() => {}); }, ms);
  await chrome.alarms.create(CAPTURE_ALARM, { when: Date.now() + ms, persistAcrossSessions: true });
}
export async function stopInventoryCapture() {
  generation++;
  stopping++;
  clearTimeout(wakeTimer);
  interruptInventoryCapture();
  try {
    await updateSettings({paused:true});
    await mutateQueue(() => []);
    await chrome.alarms.clear(CAPTURE_ALARM);
    return {stopped:true};
  } finally {stopping--;}
}
export async function resumeInventoryCapture() {
  await updateSettings({paused:false});
  await wake();
}
export async function enqueueInventoryCapture(credentials, source = 'online', scope = {}) {
  const g = scope.generation ?? generation;
  const cfg = await settings();
  if (stopping || g !== generation || (source !== 'manual-online' && (cfg.paused || !cfg.enabled))) return { queued: 0, pending: (await readQueue()).length };
  const rows = (credentials ?? []).map(entry => {
    const item = typeof entry === 'object' ? entry : { id: entry };
    return { id: Number(item.id ?? item.credential_id), label: item.label ?? '', auth_username: item.auth_username ?? '',
      account_status: item.account_status, is_active: item.is_active, source, fleetId: scope.fleetId, batchNo: scope.batchNo,
      queuedAt: Date.now(), ticket: `${Date.now()}-${Math.random()}` };
  }).filter(row => Number.isFinite(row.id));
  const next = await mutateQueue(current => {
    if (stopping || g !== generation) return current;
    const map = new Map(current.map(row => [Number(row.id), row]));
    for (const row of rows) if (!manualRequest(map.get(row.id)) || manualRequest(row)) map.set(row.id, row);
    return [...map.values()];
  });
  if(stopping||g!==generation)return {queued:0,pending:next.length};
  await wake();
  void processInventoryQueue().catch(() => {});
  return { queued: g === generation ? rows.length : 0, pending: next.length };
}
async function policy(item, standalone = false) {
  const stored = await chrome.storage.local.get(BACKOFF_KEY);
  quietUntil = Math.max(quietUntil, Number(stored[BACKOFF_KEY]) || 0);
  if (foreground || Date.now() < quietUntil) return { allow: false, global: true };
  return deps.policy ? deps.policy(item, standalone) : { allow: false };
}
async function guard(item, g, signal, standalone) {
  if (stopping || signal.aborted || g !== generation) throw cancelled();
  const cfg = await settings();
  if (!manualRequest(item) && (cfg.paused || (!standalone && !cfg.enabled))) throw cancelled();
  const decision = await policy(item, standalone);
  if (!decision.allow || (decision.until && Date.now() >= decision.until)) throw cancelled();
  if (signal.aborted || g !== generation || foreground || Date.now() < quietUntil) throw cancelled();
  return decision;
}
async function wait(ms, signal) {
  if (signal.aborted) throw cancelled();
  await new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
// An invalid bag must not veto verified Pokémon, and a partial box must not
// remove previous individuals. Authentication and cancellation still stop the job.
async function readWarehouse(credential,read,check,diagnostic,verifyCount=false){
  const cid=credential.id;
  function checkOwner(payload){
    let node=payload;
    for(let depth=0;depth<6 && node && typeof node==='object';depth++){
      const owner=node?.credential_id??node?.credentialId;
      if(owner!=null && String(owner)!==String(cid))throw Object.assign(Error('回包账号与当前 CID 不一致'),{captureRetry:true});
      node=node.data??node.inventory;
    }
  }
  const scoped=(method,ms)=>read(method,ms,{cache:'no-store',validateResponse:payload=>{checkOwner(payload);inventoryResponseChecks[method]?.(payload);}});
  function localFailure(e){
    if(e?.name==='AbortError'||e?.noSession||e?.status===412||e?.auth||[401,403,429].includes(e?.status)||e?.isRateLimited)throw e;
    return e;
  }
  let player=null, box=null, inventory=null, counts=null, state=null, stockError=null, itemError=null;
  let reportedCount = null;
  const readPair = async () => {
    player = null;
    reportedCount = null;
    try {
      player = await scoped('getPlayer',15000);
      checkOwner(player);
      const profile = inventoryResponseChecks.getPlayer(player);
      const raw = profile.pokemon_count ?? profile.pokemonCount ?? profile.currentPokemonStorage;
      if ((typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))) &&
          Number.isSafeInteger(Number(raw)) && Number(raw) >= 0) reportedCount = Number(raw);
    } catch (err) {
      localFailure(err);
      player = null;
      if (verifyCount || err.captureRetry) throw err;
    }
    box = await readPokemonPages(path => read('syncPokemon',20000,{
      pagePath:path, wireEnvelope:true, validateResponse:undefined
    }),cid);
  };
  const countReading = () => '玩家 '+reportedCount+' 只，清单 '+box.pokemon.length+' 只';
  try {
    await readPair();
    if (verifyCount && reportedCount !== null && reportedCount !== box.pokemon.length) {
      const first = countReading();
      await check();
      await readPair();
      if (reportedCount === null || reportedCount !== box.pokemon.length) {
        const second = reportedCount === null ? '玩家数量缺失，清单 '+box.pokemon.length+' 只' : countReading();
        throw Object.assign(Error('CID '+cid+' 数量未核实。第一轮：'+first+'；第二轮：'+second),{countCheckFinal:true});
      }
    }
    if (verifyCount && reportedCount === null)
      throw Object.assign(Error('CID '+cid+' 玩家资料缺少有效精灵数量，无法核对清单'),{countCheckFinal:true});
  } catch (err) {stockError=localFailure(err);}
  try {
    for (let pass=0; pass<2; pass++) {
      inventory=await scoped('syncInventory',15000);
      checkOwner(inventory);
      counts=completeInventoryItemCounts(inventory);
      if (Object.values(counts).some(n => n>0)) break;
      const total = inventoryItemTotal(inventory,player);
      if (total === 0) break;
      if (pass) throw Error(total > 0 ? '再次读取后，道具总数仍与空清单不符' :
        '两次读取都为空，未核实道具总数，保留上次快照');
      // Only a transition from actual stock warrants an extra remote request.
      // A custom persistence adapter can supply its own account-summary lookup.
      const hadItems = deps.accountHadItems ?? (deps.saveSnapshot ? null : accountHadItems);
      if (!await hadItems?.(cid)) {
        if (total > 0) throw Error('道具总数与空清单不符');
        break;
      }
      await check();
      diagnostic.bagRechecked = true;
    }
  } catch(e) {
    itemError=localFailure(e);
    counts=null;
    diagnostic.itemWarning=itemError.message;
  }
  let snapshot;
  if(!stockError && box){
    snapshot=normalizeInventorySnapshot({credential,player,pokemon:box.pokemon,inventory:itemError?{}:inventory,capturedAt:Date.now()},null,counts??{});
    try{
      // The player and box requests can straddle a catch or transfer.
      // Use this list for both the snapshot and its displayed count.
      const rows = snapshot.pokemon;
      if (!rows.length && box.total !== 0 && !box.end &&
          (snapshot.emptyPokemonUnconfirmed || snapshot.account.pokemonCount !== 0)) {
        throw Error('精灵清单为空且未确认，保留上次快照');
      }
      validateStockIndividuals(rows);
      snapshot.account.pokemonCount = rows.length;
      if (!verifyCount && reportedCount !== null && reportedCount !== rows.length)
        snapshot.account.stockCountReading = {player:reportedCount, listed:rows.length, at:snapshot.capturedAt};
    }catch(e){stockError=e;}
  }
  if(stockError){
    await check();
    const reason=stockError.message;
    const priorSaved = await (deps.retainStock??retainStockAfterRead)(credential,diagnostic.startedAt,reason,itemError?null:{player,inventory,counts},itemError?.message);
    diagnostic.bagSaved=!itemError;
    if (stockError.countCheckFinal) {
      stockError.message += priorSaved ? '。已保留上次精灵快照' : '。本次精灵未保存，暂无历史快照';
      diagnostic.reason = stockError.message;
      throw stockError;
    }
    throw Object.assign(stockError,{captureRetry:true});
  }
  let readError=null;
  if(typeof deps.api.gameState==='function'){
    try{state=await read('gameState',5000);}
    catch(e){readError=localFailure(e).message;}
  }
  await check();
  if(state||readError)snapshot.account.collection=extractCollectionData({player,inventory:itemError?{}:inventory,state,readError,capturedAt:snapshot.capturedAt});
  snapshot.stockVerified=true;
  snapshot.account.stockReadStartedAt=diagnostic.startedAt;
  snapshot.account.pokemonComplete=true;
  if(itemError)snapshot.itemReadError=itemError.message;
  return snapshot;
}
async function captureOne(item, standalone = false) {
  const g = generation;
  const own = new AbortController();
  const diagnostic=createDiagnostic(item.id);
  controller = own; currentId = item.id; currentManual = manualRequest(item);
  try {
    const cfg = await settings();
    await wait(Math.max(0, (item.queuedAt || 0) + 2000 - Date.now()), own.signal);
    const read = async (method,timeoutMs,extra={}) => {
      const decision = await guard(item, g, own.signal, standalone);
      const budget=Math.min(timeoutMs??15000,decision.until?Math.max(1,decision.until-Date.now()):Infinity);
      const options={signal:own.signal,timeoutMs:budget,backgroundRead:true,noAuthRetry:true,validateResponse:inventoryResponseChecks[method],...extra};
      return diagnosticStep(diagnostic,method,()=>method==='listCredentials'?deps.api.listCredentials(options):deps.api[method](item.id,options));

    };
    let credential = item;
    if (!item.label || !item.auth_username) {
      if (Date.now() - credentialCache.at > 60_000) {
        credentialCache = { at: Date.now(), rows: await read('listCredentials') };
        await wait(standalone ? 250 : cfg.gapMs, own.signal);
      }
      credential = credentialCache.rows.find(row => Number(row.id) === item.id) ?? item;
    }
    let firstRead=true;
    const readPart=async(...args)=>{
      if(!firstRead)await wait(standalone?250:cfg.gapMs,own.signal);
      firstRead=false;return read(...args);
    };
    const snapshot=await readWarehouse(credential,readPart,()=>guard(item,g,own.signal,standalone),diagnostic,standalone && item.verifyCount === true);
    await (deps.saveSnapshot ?? replaceAccountSnapshot)(snapshot,{captureStartedAt: diagnostic.startedAt});
    diagnostic.status='complete';
    await recordResult('completed');
    // Local backup never holds up Fleet or the next foreground request.
    void (async()=>{const saved=deps.saveSnapshot?snapshot:await getAccountSnapshot(item.id);await (deps.backup ?? backupSnapshot)(saved??snapshot);})().catch(() => false);
    deps.emit?.({ evt: 'inventoryCaptured', credentialId: item.id });
    return snapshot;
  } catch(error) {diagnostic.status=own.signal.aborted?'cancelled':'failed';if(error?.captureRetry)diagnostic.reason=error.message;throw error;} finally {
    diagnostic.finishedAt=Date.now();
    await (deps.saveDiagnostic??((id,data)=>setMeta(DIAGNOSTIC_PREFIX+id,data)))(item.id,diagnostic).catch(()=>{});
    deps.emit?.({evt:'collectionDiagnosticUpdated',credentialId:item.id});
    if (controller === own) { controller = null; currentId = null; currentManual = false; }
  }
}
const remove = item => mutateQueue(q => q.filter(row => row.ticket !== item.ticket));
let lastChecked = null;
async function hasRunnableQueue() {
  const [cfg, queue] = await Promise.all([settings(),readQueue()]);
  return cfg.paused ? queue.some(manualRequest) : queue.length > 0;
}
export async function processInventoryQueue() {
  if (stopping || running || controller || !deps) return;
  running = true;
  let retryMs = 2000;
  const hb = deps.startHeartbeat?.();
  try {
    const epoch = generation;
    const [cfg, queue] = await Promise.all([settings(),readQueue()]);
    const candidates = cfg.paused ? queue.filter(manualRequest) : queue;
    const start = candidates.findIndex(row => row.ticket === lastChecked) + 1;
    const due = candidates.find(row => row.readFailures && row.nextReadAt<=Date.now());
    const slice = due ? [due] : [];
    // Bound per-account policy reads when thousands of CIDs are waiting on
    // different fleets. A workspace-wide hold needs only one check.
    for (let i=0; i<Math.min(16,candidates.length); i++) {
      const item = candidates[(start+i)%candidates.length];
      if(item!==due)slice.push(item);
    }
    for(const item of slice){
      lastChecked = item.ticket;
      if (epoch !== generation) break;
      if (!cfg.enabled && !manualRequest(item)) { await remove(item); continue; }
      if (Number(item.nextReadAt)>Date.now()) continue;
      const decision = await policy(item);
      if (epoch !== generation || decision.global) break;
      if (decision.drop) { await remove(item); continue; }
      if (!decision.allow) continue;
      try { await captureOne(item); await remove(item); }
      catch (err) {
        if (err?.name === 'AbortError' || epoch !== generation) break;
        if (err?.captureRetry || err?.name === 'TimeoutError') {
          const attempt = (item.readFailures ?? 0) + 1;
          if (attempt < 3) {
            await mutateQueue(q => q.map(row => row.ticket === item.ticket ?
              {...row,readFailures:attempt,nextReadAt:Date.now()+attempt*2000} : row));
            continue;
          }
        } else if (infra(err)) { backoff(); retryMs = 60_000; break; }
        await recordResult('failed'); await remove(item);
        await deps.log?.('warn', `仓库采集失败，保留旧快照：CID ${item.id}：${err?.message ?? err}`);
      }
      // Yield to the alarm after each account; avoids a tight background loop.
      retryMs = cfg.gapMs; break;
    }
  } finally {
    running = false; deps.stopHeartbeat?.(hb);
    if (await hasRunnableQueue()) await wake(Math.max(retryMs, quietUntil - Date.now()));
  }
}
// Only the exclusive inventory-only Fleet path awaits capture. Regular Fleet never does.
export async function captureStandalone(item) {
  const epoch=generation;
  if (controller) { interruptInventoryCapture(); throw cancelled(); }
  if (!(await policy(item, true)).allow || epoch!==generation || controller) throw cancelled();
  return captureOne(item, true);
}
export function onCaptureFleetState(fleet, { grouped = false } = {}) {
  if (!['soak','refill'].includes(fleet?.phase) || !['running', 'waiting'].includes(fleet?.state)) interruptInventoryCapture();
  void mutateQueue(q => q.filter(item => !item.fleetId || (grouped && item.fleetId !== fleet?.id) ||
    (item.fleetId === fleet?.id && item.batchNo === fleet?.batchNo && ['soak','refill'].includes(fleet.phase) && ['running', 'waiting'].includes(fleet.state) && (fleet.phase!=='refill'||fleet.refill?.active[Number(item.id)]?.stage==='running'))))
    .catch(() => {});
}
export async function captureStatus() {
  const [got,cfg,queue] = await Promise.all([chrome.storage.local.get(STATS_KEY),settings(),readQueue()]);
  return { ...cfg, pending: queue.length, manualPending: queue.filter(manualRequest).length, currentId, currentManual, completed: 0, failed: 0, ...(got[STATS_KEY] ?? {}),
    waiting: foreground > 0 || Date.now() < quietUntil, ...(await inventoryStats()) };
}
export async function restoreCaptureAlarm() {
  if (await hasRunnableQueue()) await wake();
}

let formsPromise;
async function captureForms() {
  formsPromise ??= fetch(chrome.runtime.getURL('inventory/catalogs/identity.json')).then(async response => {
    if(!response.ok) throw Error('无法读取本地形态目录');
    return (await response.json()).forms;
  }).catch(error => { formsPromise=null; throw error; });
  return formsPromise;
}

let backupPolicy=null, backupPolicyAt=0;
async function backupFullAccount(snapshot){
  if(deps.backup)return deps.backup(snapshot);
  // Avoid sending the entire warehouse across desktop IPC when file backups are off.
  if(globalThis.pfDesktop?.call){
    if(!backupPolicy||Date.now()-backupPolicyAt>=10000){
      backupPolicyAt=Date.now();
      backupPolicy=globalThis.pfDesktop.call('desktop.status').then(s=>!!s.backup?.directory).catch(()=>true);
    }
    if(!await backupPolicy)return;
  }
  return backupSnapshot(snapshot);
}

// The exclusive collector owns these sessions. Its requests have individual CID headers,
// and share only the run's cancellation signal, never the passive capture queue's controller.
export async function captureFullAccount(credential,runId,signal) {
  const cid=credential.id, diagnostic=createDiagnostic(cid);
  const check=()=>signal.throwIfAborted();
  const read=(method,timeoutMs,extra={})=>diagnosticStep(diagnostic,method,()=>{
    check();
    return deps.api[method](cid,{signal,timeoutMs,beforeSend:check,validateResponse:inventoryResponseChecks[method],...extra});
  });
  try {
    const snapshot=await readWarehouse(credential,read,check,diagnostic,true);
    const a=snapshot.account, forms=await (deps.captureForms??captureForms)();
    const row={id:String(cid),runId,complete:true,sizeIndexed:true,stamp:a.capturedAt,
      label:[a.label,a.gameAccount,a.playerName].filter(Boolean).join(' · '),
      ...readResources(a),traits:indexPokemon(snapshot.pokemon,forms)};
    check();
    const saved=await (deps.saveSnapshot??replaceAccountSnapshot)(snapshot,{captureRank:row,captureStartedAt:diagnostic.startedAt});
    diagnostic.status='complete';
    void backupFullAccount(saved?.account?saved:snapshot).catch(()=>{});
  } catch(error){diagnostic.status=signal.aborted?'cancelled':'failed';if(error?.captureRetry)diagnostic.reason=error.message;throw error;}
  finally{
    diagnostic.finishedAt=Date.now();
    void (deps.saveDiagnostic??((id,data)=>setMeta(DIAGNOSTIC_PREFIX+id,data)))(cid,diagnostic).catch(()=>{});
  }
}
