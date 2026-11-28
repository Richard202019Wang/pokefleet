import {createDiagnostic,diagnosticStep,DIAGNOSTIC_PREFIX} from './collection_diagnostic.js';
import {setMeta} from './inventory_db.js';
import {indexPokemon, readResources} from '../inventory/cultivation-picker.js';
import { inventoryResponseChecks, normalizeCompleteInventorySnapshot } from './inventory_normalize.js';
import { replaceAccountSnapshot, backupSnapshot, inventoryStats, getAccountSnapshot } from './inventory_db.js';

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
async function captureOne(item, standalone = false) {
  const g = generation;
  const own = new AbortController();
  let timedOut = false;
  const diagnostic=createDiagnostic(item.id);
  controller = own; currentId = item.id; currentManual = manualRequest(item);
  try {
    const cfg = await settings();
    await wait(Math.max(0, (item.queuedAt || 0) + 2000 - Date.now()), own.signal);
    const read = async (method) => {
      const decision = await guard(item, g, own.signal, standalone);
      const timeout = setTimeout(() => { timedOut = true; own.abort(); }, Math.min(15_000, decision.until ? Math.max(1, decision.until - Date.now()) : 15_000));
      try {
        const options = { signal: own.signal, backgroundRead: true, noAuthRetry: true, validateResponse:inventoryResponseChecks[method] };
        return await diagnosticStep(diagnostic,method,()=>method === 'listCredentials' ? deps.api.listCredentials(options) : deps.api[method](item.id, options));
      }
      catch (error) { if (timedOut) throw new DOMException('仓库读取超时', 'TimeoutError'); throw error; }
      finally { clearTimeout(timeout); }
    };
    let credential = item;
    if (!item.label || !item.auth_username) {
      if (Date.now() - credentialCache.at > 60_000) {
        credentialCache = { at: Date.now(), rows: await read('listCredentials') };
        await wait(standalone ? 250 : cfg.gapMs, own.signal);
      }
      credential = credentialCache.rows.find(row => Number(row.id) === item.id) ?? item;
    }
    const player = await read('getPlayer');
    await wait(standalone ? 250 : cfg.gapMs, own.signal);
    const pokemon = await read('syncPokemon');
    await wait(standalone ? 250 : cfg.gapMs, own.signal);
    const inventory = await read('syncInventory');
    await guard(item, g, own.signal, standalone);
    let state=null, readError=null;
    if(typeof deps.api.gameState==='function'){try{await wait(standalone?250:cfg.gapMs,own.signal);await guard(item,g,own.signal,standalone);state=await diagnosticStep(diagnostic,'gameState',()=>deps.api.gameState(item.id,{signal:own.signal,timeoutMs:4000,backgroundRead:true,noAuthRetry:true}));}catch(error){if(own.signal.aborted)throw error;readError=error.message;}}
    await guard(item,g,own.signal,standalone);
    const snapshot = normalizeCompleteInventorySnapshot({ credential, player, pokemon, inventory, state, readError, capturedAt: Date.now() });
    await (deps.saveSnapshot ?? replaceAccountSnapshot)(snapshot,{captureStartedAt: diagnostic.startedAt});
    diagnostic.status='complete';
    await recordResult('completed');
    // Local backup never holds up Fleet or the next foreground request.
    void (async()=>{const saved=deps.saveSnapshot?snapshot:await getAccountSnapshot(item.id);await (deps.backup ?? backupSnapshot)(saved??snapshot);})().catch(() => false);
    deps.emit?.({ evt: 'inventoryCaptured', credentialId: item.id });
    return snapshot;
  } catch(error) {diagnostic.status=own.signal.aborted&&!timedOut?'cancelled':'failed';if(error?.captureRetry)diagnostic.reason=error.message;throw error;} finally {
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
  const read=(method,timeoutMs)=>diagnosticStep(diagnostic,method,()=>{
    check();
    return deps.api[method](cid,{signal,timeoutMs,beforeSend:check,validateResponse:inventoryResponseChecks[method]});
  });
  try {
    const player=await read('getPlayer',15000);
    const pokemon=await read('syncPokemon',20000);
    const inventory=await read('syncInventory',15000);
    let state=null,readError=null;
    if(typeof deps.api.gameState==='function'){
      try{state=await read('gameState',5000);}
      catch(error){check();if(error?.auth||error?.status===401||error?.status===429||error?.isRateLimited)throw error;readError=error.message;}
    }
    const snapshot=normalizeCompleteInventorySnapshot({credential,player,pokemon,inventory,state,readError});
    const a=snapshot.account, forms=await (deps.captureForms??captureForms)();
    const row={id:String(cid),runId,complete:true,stamp:a.capturedAt,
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
