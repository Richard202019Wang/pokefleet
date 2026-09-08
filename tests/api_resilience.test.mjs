import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LpmApi, ApiError } from '../extension/lib/api.js';

const nativeFetch = globalThis.fetch;
const never = () => new Promise(() => {});
async function mocked(fetcher, run) {
  globalThis.fetch = fetcher;
  try { await run(new LpmApi()); } finally { globalThis.fetch = nativeFetch; }
}
test('deadline releases a hung fetch even when transport ignores abort', async () => {
  let signal;
  await mocked(async (_url, o) => { signal = o.signal; return never(); }, async api => {
    await assert.rejects(api.listTasks({ timeoutMs: 20 }), e => e.name === 'TimeoutError' && /automation\/tasks/.test(e.message));
    assert.equal(signal.aborted, true);
  });
});
test('deadline covers a body stall after HTTP 200 headers', async () => {
  await mocked(async () => ({ ok: true, status: 200, json: never }), async api => {
    await assert.rejects(api.listTasks({ timeoutMs: 20 }), { name: 'TimeoutError' });
  });
});
test('an external signal cannot remove the default request deadline', async () => {
  await mocked(never, async api => {
    await assert.rejects(api.listTasks({ signal: new AbortController().signal, timeoutMs: 20 }), { name: 'TimeoutError' });
  });
});
test('body cancellation propagates and pre-cancelled requests do not dispatch', async () => {
  let calls = 0;
  await mocked(async () => { calls++; return { ok: true, status: 200, json: never }; }, async api => {
    const controller = new AbortController();
    const request = api.listTasks({ signal: controller.signal });
    await Promise.resolve();
    controller.abort(new DOMException('cancelled by owner', 'AbortError'));
    await assert.rejects(request, { name: 'AbortError' });
    await assert.rejects(api.listTasks({ signal: controller.signal }), { name: 'AbortError' });
    assert.equal(calls, 1);
  });
});
test('HTML maintenance response is temporary, and HTTP errors retain their status', async () => {
  for (const status of [200, 401, 429, 503]) {
    await mocked(async () => new Response('<html>maintenance</html>', { status }), async api => {
      await assert.rejects(api.listTasks({ noAuthRetry: true }), e => e instanceof ApiError
        && (status === 200 ? e.code === 'INVALID_RESPONSE' && e.transport === true : e.status === status));
    });
  }
});
test('late mutation reply never retries or blocks subsequent reads; activity is balanced', async () => {
  let resolveLate, calls = 0;
  await mocked(async () => { calls++; return calls === 1 ? new Promise(r => { resolveLate = r; })
    : new Response(JSON.stringify({ success: true, data: [] })); }, async api => {
    const activity = [];
    api.setActivityObserver(event => activity.push(event));
    await assert.rejects(api.request('/api/game/items/use', { method: 'POST', body: {}, timeoutMs: 20 }), { name: 'TimeoutError' });
    assert.equal(calls, 1);
    resolveLate(new Response(JSON.stringify({ success: true, data: { used: true } })));
    assert.deepEqual(await api.listTasks(), []);
    assert.equal(calls, 2);
    assert.deepEqual(activity.filter(e => 'active' in e).map(e => e.active), [true, false, true, false]);
  });
});
test('401 recovery stays bounded and explicit noAuthRetry is preserved', async () => {
  let calls = 0, recoveries = 0;
  await mocked(async () => { calls++; return new Response('{}', { status: 401 }); }, async api => {
    api.setAuthRecoverer(async () => { recoveries++; return true; });
    await assert.rejects(api.listTasks(), { status: 401 });
    assert.equal(calls, 2); assert.equal(recoveries, 1);
    await assert.rejects(api.listTasks({ noAuthRetry: true }), { status: 401 });
    assert.equal(calls, 3); assert.equal(recoveries, 1);
  });
});
