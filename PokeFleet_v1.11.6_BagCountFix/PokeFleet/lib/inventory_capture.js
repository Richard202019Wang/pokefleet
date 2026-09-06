import { ApiError } from './api.js';
import { delay } from './util.js';
import { normalizeInventorySnapshot } from './inventory_normalize.js';
import { replaceAccountSnapshot, backupSnapshot, inventoryStats } from './inventory_db.js';

const QUEUE_KEY = 'pokefleet_inventory_capture_queue_v1';
const SETTINGS_KEY = 'pokefleet_inventory_capture_settings_v1';
export const CAPTURE_ALARM = 'pokefleet_inventory_capture';
const DEFAULT_GAP_MS = 1500;
let deps = null;
let running = false;
let pendingKick = false;
let queueMutation = Promise.resolve();
let credentialCache = { at: 0, rows: [] };

export function initInventoryCapture(injected) { deps = injected; }

async function settings() {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  return { enabled: true, gapMs: DEFAULT_GAP_MS, ...(got[SETTINGS_KEY] ?? {}) };
}

export async function setCaptureGap(gapMs) {
  const current = await settings();
  const value = Math.max(250, Math.min(60_000, Number(gapMs) || DEFAULT_GAP_MS));
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...current, gapMs: value } });
  return { ...current, gapMs: value };
}

async function readQueue() {
  const got = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(got[QUEUE_KEY]) ? got[QUEUE_KEY] : [];
}

function mutateQueue(fn) {
  queueMutation = queueMutation.then(async () => {
    const current = await readQueue();
    const next = await fn(current);
    await chrome.storage.local.set({ [QUEUE_KEY]: next });
    return next;
  });
  return queueMutation;
}

async function hydrateCredential(id, supplied = {}) {
  if (supplied.label || supplied.auth_username) return { ...supplied, id };
  if (Date.now() - credentialCache.at > 60_000) {
    credentialCache = { at: Date.now(), rows: await deps.api.listCredentials() };
  }
  return credentialCache.rows.find((row) => Number(row.id) === Number(id)) ?? { id };
}

export async function enqueueInventoryCapture(credentials, source = 'online') {
  const cfg = await settings();
  if (!cfg.enabled) return { queued: 0 };
  const rows = (credentials ?? []).map((entry) => {
    const item = typeof entry === 'object' ? entry : { id: entry };
    return { id: Number(item.id ?? item.credential_id), label: item.label ?? '', auth_username: item.auth_username ?? '', source, queuedAt: Date.now() };
  }).filter((item) => Number.isFinite(item.id));
  const next = await mutateQueue((current) => {
    const map = new Map(current.map((item) => [Number(item.id), item]));
    for (const item of rows) map.set(item.id, { ...map.get(item.id), ...item });
    return [...map.values()];
  });
  await chrome.alarms.create(CAPTURE_ALARM, { when: Date.now() + 500, persistAcrossSessions: true });
  if (running) pendingKick = true;
  void processInventoryQueue();
  return { queued: rows.length, pending: next.length };
}

function infrastructureError(err) {
  const status = Number(err?.status);
  return err?.transport === true || status === 0 || status === 401 || status === 403 || status === 429 || status >= 500
    || /failed to fetch|switching sessions too fast|temporar|unavailable|timeout/i.test(String(err?.message ?? err));
}

async function captureOne(item) {
  const credential = await hydrateCredential(item.id, item);
  // Newly activated sessions can report online before the three read models are ready.
  const readyWait = Math.max(0, Number(item.queuedAt) + 2000 - Date.now());
  if (readyWait) await delay(readyWait);
  const player = await deps.api.getPlayer(item.id);
  const pokemon = await deps.api.syncPokemon(item.id);
  const inventory = await deps.api.syncInventory(item.id);
  const snapshot = normalizeInventorySnapshot({ credential, player, pokemon, inventory, capturedAt: Date.now() });
  await replaceAccountSnapshot(snapshot);
  await backupSnapshot(snapshot).catch(() => false);
  return snapshot;
}

export async function processInventoryQueue() {
  if (running || !deps) return;
  running = true;
  let infrastructurePause = false;
  try {
    const cfg = await settings();
    if (!cfg.enabled) return;
    while (true) {
      const queue = await readQueue();
      const item = queue[0];
      if (!item) break;
      try {
        await captureOne(item);
        await mutateQueue((current) => current.filter((row) => Number(row.id) !== Number(item.id)));
        deps.emit?.({ evt: 'inventoryCaptured', credentialId: item.id });
      } catch (err) {
        if (err instanceof ApiError && err.noSession || Number(err?.status) === 412) {
          // Offline is normal. Preserve previous successful snapshot and remove this attempt.
          await mutateQueue((current) => current.filter((row) => Number(row.id) !== Number(item.id)));
        } else if (infrastructureError(err)) {
          infrastructurePause = true;
          await chrome.alarms.create(CAPTURE_ALARM, { when: Date.now() + 60_000, persistAcrossSessions: true });
          break;
        } else {
          // Payload/one-account failures must not block the whole queue or overwrite old data.
          await mutateQueue((current) => current.filter((row) => Number(row.id) !== Number(item.id)));
          await deps.log?.('warn', `仓库后台采集跳过账号 ${item.id}：${err?.message ?? err}`);
        }
      }
      await delay(cfg.gapMs);
    }
  } finally {
    running = false;
    if (pendingKick && !infrastructurePause) {
      pendingKick = false;
      queueMicrotask(() => { void processInventoryQueue(); });
    }
  }
}

export async function captureStatus() {
  const queue = await readQueue();
  return { ...(await settings()), pending: queue.length, ...(await inventoryStats()) };
}

export async function restoreCaptureAlarm() {
  if ((await readQueue()).length) await chrome.alarms.create(CAPTURE_ALARM, { when: Date.now() + 1000, persistAcrossSessions: true });
}
