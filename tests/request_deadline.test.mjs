import assert from 'node:assert/strict';
import { LpmApi, READ_TIMEOUT_MS, DEFAULT_TIMEOUT_MS } from '../extension/lib/api.js';
const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
const budgets = []; let requests = 0, lastSignal, checks = 0;
globalThis.setTimeout = (fn, ms, ...args) => { budgets.push(ms); return realTimeout(fn, 15, ...args); };
const api = new LpmApi(); api.setToken('test-token');
async function rejects(promise, name) {
  const result = await Promise.race([promise.then(() => 'resolved', e => e),
    new Promise(resolve => realTimeout(() => resolve('hung'), 250))]);
  assert.equal(result?.name, name, `expected ${name}, got ${String(result)}`); checks++;
}
try {
  globalThis.fetch = async (_, options) => { requests++; lastSignal = options.signal; return new Promise(() => {}); };
  await rejects(api.listTasks(), 'TimeoutError');
  assert.equal(budgets.at(-1), READ_TIMEOUT_MS); assert.equal(lastSignal.aborted, true); checks += 2;
  // Headers arrive, then the response body stalls even when the transport ignores abort.
  globalThis.fetch = async (_, options) => { requests++; lastSignal = options.signal;
    return { ok: true, status: 200, json: () => new Promise(() => {}) }; };
  await rejects(api.listTasks(), 'TimeoutError'); assert.equal(lastSignal.aborted, true); checks++;
  const controller = new AbortController();
  const cancel = api.listTasks({ signal: controller.signal });
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await rejects(cancel, 'AbortError');
  const before = requests;
  await rejects(api.listTasks({ signal: controller.signal }), 'AbortError');
  assert.equal(requests, before, 'pre-cancelled calls must not send a request'); checks++;
  // Slow writes retain the existing 150s budget and are never automatically replayed.
  const count = requests;
  await rejects(api.request('/api/test/write', { method: 'POST', body: { value: 1 } }), 'TimeoutError');
  assert.equal(budgets.at(-1), DEFAULT_TIMEOUT_MS); assert.equal(requests, count + 1); checks += 2;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('HTML'); } });
  await assert.rejects(api.listTasks(), e => e.code === 'INVALID_RESPONSE' && e.transport === true); checks++;
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => { throw new SyntaxError('maintenance'); } });
  await assert.rejects(api.listTasks(), e => e.status === 503); checks++;
  globalThis.fetch = async () => ({ ok: true, status: 204, json: async () => { throw new SyntaxError('empty'); } });
  assert.equal(await api.request('/api/test/write', { method: 'DELETE' }), null); checks++;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: [{ id: 7 }] }) });
  assert.deepEqual(await api.listTasks(), [{ id: 7 }]); checks++;
  console.log(`Request deadline: ${checks} assertions passed`);
} finally { globalThis.fetch = realFetch; globalThis.setTimeout = realTimeout; }
