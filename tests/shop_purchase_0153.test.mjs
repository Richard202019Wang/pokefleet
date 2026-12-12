import test from 'node:test';
import assert from 'node:assert/strict';
import { createShopPurchase, SHOP_ITEM, SHOP_JOB } from '../extension/lib/shop_purchase.js';
import { LpmApi } from '../extension/lib/api.js';

const next = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise };
};
function memory(initial = {}) {
  const data = structuredClone(initial);
  return { data, async get(keys) { return Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, structuredClone(data[k])])); },
    async set(values) { Object.assign(data, structuredClone(values)); } };
}
const item = { sku: SHOP_ITEM.sku, can_be_purchased: true, price: 200, currency_type: 'POKECOIN' };
function fixture(balances, options = {}) {
  const store = options.store || memory(), sessions = new Set(options.online || []), protectedIds = new Set();
  const opened = [], closed = [], buys = [], reads = [], writing = new Set();
  const wallets = new Map(balances.map((n, i) => [i + 1, n]));
  const credentials = [...wallets.keys()].map(id => ({ id, label: '账户' + id, auth_username: 'user' + id }));
  const max = options.max ?? 100;
  let peak = 0, protectedChecks = 0, lockOwner, now = 100000;
  const api = {
    async sessionStatus() { return { max_sessions: max, sessions: [...sessions].map(credential_id => ({ credential_id, status: 'online' })) }; },
    async listTasks() { return []; },
    async activate(cid, opts) { opts.beforeSend(); assert(!sessions.has(cid)); assert(sessions.size < max); opened.push(cid); sessions.add(cid); },
    async deactivate(cid) { assert(cid > 0); closed.push(cid); sessions.delete(cid); },
    async readShop(cid) {
      assert(sessions.has(cid)); reads.push(cid);
      return { pokecoins: wallets.get(cid), items: [{ ...item }], credential_id: cid };
    },
    async purchaseShop(cid, sku, opts) {
      opts.beforeSend(); assert.equal(sku, SHOP_ITEM.sku); assert(sessions.has(cid));
      assert.equal(opts.noAuthRetry, true);
      assert(store.data[SHOP_JOB + ':cid:' + cid].pending?.id, 'intent committed before POST');
      assert(!writing.has(cid), 'simultaneous purchases for one CID'); writing.add(cid); buys.push(cid);
      peak = Math.max(peak, writing.size);
      try {
        await options.onBuy?.(cid, buys);
        assert(wallets.get(cid) >= 200); wallets.set(cid, wallets.get(cid) - 200);
        return { status: 'SUCCESS', new_pokecoins: wallets.get(cid) };
      } finally { writing.delete(cid); }
    }
  };
  const lock = { async acquireOperation({ owner }) { if (lockOwner && lockOwner !== owner) throw Error('occupied'); lockOwner = owner; },
    async releaseOperation(owner) { assert.equal(lockOwner, owner); lockOwner = null; } };
  const engine = createShopPurchase({ api, storage: store, lock, directory: async () => ({ credentials, protectedIds: [...protectedIds] }),
    isProtected: async cid => { protectedChecks++; return protectedIds.has(cid); }, now: () => now, wake() {},
    sessionOptions: { pollInterval: 1, pollAttempts: 3, delay: next } });
  async function begin(count = 1, concurrency = 54, ids = credentials.map(c => c.id)) {
    const draft = await engine.prepare({ count, concurrency, ids });
    await engine.start({ token: draft.token }); return draft;
  }
  async function until(predicate) {
    for (let i = 0; i < 600; i++) {
      await engine.tick(); await next();
      const state = await engine.status(); if (predicate(state)) return state;
      now += 40;
    }
    throw Error('Timed out: ' + JSON.stringify(await engine.status()));
  }
  return { engine, api, store, sessions, buys, reads, opened, closed, protectedIds, wallets, begin, until,
    finish: () => until(s => s?.state === 'done' || s?.state === 'stopped'), peak: () => peak,
    advance(ms) { now += ms; }, lock, credentials };
}

test('partial and empty wallets skip promptly, exact balance finishes and results name each short account', async () => {
  const h = fixture([0, 199, 310, 600, 620]);
  const preview = await h.begin(3);
  assert.equal(preview.maxCoins, 3000);
  const s = await h.finish();
  assert.equal(s.counts.insufficient, 3); assert.equal(s.counts.success, 2);
  assert.equal(s.purchased, 7); assert.equal(s.spent, 1400);
  assert.deepEqual(s.rows.map(r => [r.bought, r.balance]), [[0,0],[0,199],[1,110],[3,0],[3,20]]);
  assert.match(s.rows[2].reason, /90 金币/); assert.equal(s.rows[2].price, 200);
  assert.equal(h.buys.filter(cid => cid === 1 || cid === 2).length, 0);
  assert.deepEqual(await h.engine.shortageAccounts({ id: s.id }), ['user1','user2','user3']);
  assert.equal((await h.engine.status({ filter: 'insufficient' })).totalFiltered, 3);
  assert.equal(h.sessions.size, 0); assert.equal(h.opened.length, 5); assert.equal(h.closed.length, 5);
});

test('54 simultaneous accounts, one serial write per account, no fixed batch barrier', async () => {
  const hold = deferred(), firstWave = deferred();
  const n = 56;
  const h = fixture(Array(n).fill(400), { max: 54, onBuy: async (cid, buys) => {
    if (buys.length <= 54) await (cid === 1 ? hold : firstWave).promise;
  } });
  await h.begin(2, 280);
  await h.until(() => h.peak() === 54);
  firstWave.resolve();
  await h.until(() => h.buys.filter(cid => cid === 56).length === 2);
  assert.equal(h.buys.filter(cid => cid === 1).length, 1);
  hold.resolve(); const s = await h.finish();
  assert.equal(s.purchased, n * 2); assert.equal(s.concurrency, 280); assert.equal(h.peak(), 54);
  assert.equal(s.pageCount, 2); assert.equal(s.rows.length, 30);
  const last = await h.engine.status({ page: 2 }); assert.equal(last.rows.length, 26);
  assert.deepEqual(await h.engine.status({ page: 2, known: last.key }), { unchanged: true });
});

test('real LPM slots and untouched borrowed sessions, even when all slots are occupied', async () => {
  const gate = deferred();
  const h = fixture([200,200,200], { max: 2, online: [99,2], onBuy: async cid => { if (cid === 2) await gate.promise; } });
  await h.begin(1, 54); await h.until(() => h.buys.length === 1);
  assert.deepEqual(h.buys, [2]); assert.deepEqual(h.opened, []);
  gate.resolve(); h.sessions.delete(99); await h.finish();
  assert.deepEqual(h.closed, [1,3]); assert(h.sessions.has(2)); assert.equal(h.buys.length, 3);
});

test('manual stop immediately fences subsequent purchases and logins but counts the in-flight receipt', async () => {
  const gate = deferred();
  const h = fixture([1000,1000,1000], { onBuy: async () => gate.promise });
  const d = await h.begin(5, 1); await h.until(() => h.buys.length === 1);
  await h.engine.stop({ id: d.token }); assert.equal((await h.engine.status()).halted, true);
  gate.resolve(); const s = await h.finish();
  assert.equal(s.purchased, 1); assert.equal(s.state, 'stopped'); assert.equal(s.counts.stopped, 3);
  assert.deepEqual(h.opened, [1]); assert.deepEqual(h.closed, [1]); assert.deepEqual(h.buys, [1]);
});

test('stop between persistence and outbound transport sends zero writes', async () => {
  const entered = deferred(), release = deferred();
  const h = fixture([1000]); const perform = h.api.purchaseShop;
  h.api.purchaseShop = async (...args) => { entered.resolve(); await release.promise; return perform(...args); };
  const d = await h.begin(5); await h.engine.tick(); await entered.promise;
  await h.engine.stop({ id: d.token }); release.resolve(); const s = await h.finish();
  assert.equal(s.rows[0].pending, null); assert.equal(s.purchased, 0); assert.equal(h.buys.length, 0);
});

test('lost success never replays, including after restart and into new batches; explicit review applies only to future jobs', async () => {
  const h = fixture([800,400]); const perform = h.api.purchaseShop;
  h.api.purchaseShop = async (...args) => { const result = await perform(...args); if (args[0] === 1) throw Error('receipt lost'); return result; };
  await h.begin(2); const s = await h.finish();
  assert.equal(s.rows[0].state, 'unknown'); assert.equal(s.rows[0].observed, 600); assert.equal(s.rows[1].bought, 2);
  assert.deepEqual(h.buys.filter(n => n === 1), [1]);
  const fresh = fixture([600], { store: memory(h.store.data) });
  await fresh.begin(2); const s2 = await fresh.finish();
  assert.equal(s2.rows[0].state, 'unknown'); assert.equal(fresh.buys.length, 0);
  await assert.rejects(fresh.engine.acknowledge({ id:s.id, cid:1, intent:s.rows[0].pending }));
  await fresh.engine.acknowledge({ id:s2.id, cid:1, intent:s2.rows[0].pending });
  assert.equal((await fresh.engine.status()).rows[0].state, 'skipped'); assert.equal(fresh.buys.length, 0);
  await fresh.begin(1); await fresh.finish(); assert.deepEqual(fresh.buys,[1]);
});

test('process loss after POST intent restores owned session, unknown debit is never replayed', async () => {
  const gate = deferred(), h = fixture([1000], { onBuy: async () => gate.promise });
  await h.begin(3); await h.until(() => h.buys.length === 1);
  const restored = fixture([800], { store: memory(h.store.data), online:[1] });
  await restored.engine.recover(); const s = await restored.finish();
  assert.equal(s.rows[0].state,'unknown'); assert.deepEqual(restored.buys,[]); assert.deepEqual(restored.closed,[1]);
  gate.resolve(); await h.finish();
});

test('unknown currency, higher price, missing/disabled SKU and mismatched CID never charge', async () => {
  const h = fixture(Array(5).fill(1000));
  h.api.readShop = async cid => ({ pokecoins:1000, credential_id:cid === 5 ? 10 : cid,
    items:[{ ...item, ...[{}, { currency_type:'USD' }, { price:201 }, { sku:'another' }, { can_be_purchased:false }][cid] }] });
  await h.begin(); const s = await h.finish();
  assert.equal(s.counts.skipped,4); assert.equal(s.counts.failed,1); assert.equal(h.buys.length,0);
});

test('purchase-side shortage uses authoritative balance, other ambiguous receipts are quarantined', async () => {
  const h = fixture([1000,1000,1000]);
  h.api.purchaseShop = async (cid, sku, options) => {
    options.beforeSend();
    if (cid === 1) return { status:'INSUFFICIENT_POKECOINS', new_pokecoins:120 };
    if (cid === 2) return { status:'PENDING' };
    return { credential_id:123, status:'SUCCESS', new_pokecoins:800 };
  };
  await h.begin(4); const s = await h.finish();
  assert.equal(s.counts.insufficient,1); assert.equal(s.counts.unknown,2);
  assert.equal(s.rows[0].pending,null); assert.match(s.rows[0].reason,/80 金币/);
});

test('validation, frozen scope, capacity change and protection before spending', async () => {
  const h = fixture([400,400]); await assert.rejects(h.begin(0),/购买次数/);
  await assert.rejects(h.begin(1,-1),/并发/); await assert.rejects(h.begin(1,1,[500]),/名单/);
  h.protectedIds.add(1); await assert.rejects(h.begin(1,1,[1]),/保留/); h.protectedIds.clear();
  const draft = await h.engine.prepare({ count:1, concurrency:54, ids:[2,2,1] });
  assert.equal(draft.accounts.length,2); await assert.rejects(h.engine.start({ token:'stale' }),/失效/);
  await h.engine.start({ token:draft.token }); h.protectedIds.add(2);
  const s = await h.finish(); assert.equal(s.rows[0].state,'skipped'); assert.deepEqual(h.buys,[1]);
});

test('purchase transport binds each GET/POST to X-Credential-ID and 401 never replays a debit', async () => {
  const api = new LpmApi(); const sent = [], fetchBefore = globalThis.fetch;
  let recoveries = 0; api.setAuthRecoverer(async () => { recoveries++; return true; }); api.setToken('local-test');
  globalThis.fetch = async (url, opts) => {
    const cid = opts.headers['X-Credential-ID'], path = new URL(url).pathname;
    sent.push([cid, path, opts.method, opts.body && JSON.parse(opts.body)]);
    if (cid === '7') return Response.json({ success:false, error:'test' }, { status:401 });
    return Response.json({ success:true, data: { cid } });
  };
  try {
    const result = await Promise.all([api.readShop(2),api.purchaseShop(3,SHOP_ITEM.sku)]);
    assert.deepEqual(result,[{ cid:'2' },{ cid:'3' }]);
    await assert.rejects(api.purchaseShop(7,SHOP_ITEM.sku),/test/);
    assert.equal(recoveries,0); assert.deepEqual(sent.map(s => s[1]),['/api/game/shop','/api/game/shop/purchase','/api/game/shop/purchase']);
    assert.deepEqual(sent[1],['3','/api/game/shop/purchase','POST',{ sku:'pgorelease.itemstorageupgrade.1' }]);
    assert.throws(()=>api.purchaseShop(null,SHOP_ITEM.sku),/编号/);
  } finally { globalThis.fetch = fetchBefore; }
});

test('delayed activation after stop is cancelled by CID and verified offline automatically', async () => {
  const h = fixture([500]); let attempts = 0;
  h.api.activate = async (cid, opts) => { opts.beforeSend(); attempts++; throw Object.assign(Error('no activation receipt'),{transport:true}); };
  await h.begin(1); await h.until(s => s.rows[0].reason?.includes('原会话'));
  await h.engine.stop(); h.advance(31000); const s = await h.finish();
  assert.equal(s.cleaning,0); assert.equal(attempts,1); assert.deepEqual(h.closed,[1]); assert.deepEqual(h.buys,[]);
});

test('a changed quote is rechecked before the next debit without relogging the account', async () => {
  const h = fixture([1000]); const read = h.api.readShop;
  h.api.readShop = async cid => {
    const snapshot = await read(cid); if(h.buys.length)snapshot.items[0].price = 350; return snapshot;
  };
  await h.begin(5); const s = await h.finish(); assert.equal(s.rows[0].state,'skipped'); assert.equal(s.rows[0].bought,1);
  assert.deepEqual(h.buys,[1]); assert.deepEqual(h.opened,[1]); assert.deepEqual(h.closed,[1]);
});

test('a missing success checkpoint never charges twice', async () => {
  const store = memory(), write = store.set.bind(store);
  let failed = false;
  store.set = async data => {
    if (!failed && Object.values(data).some(row => row?.bought === 1 && row?.pending === null)) {
      failed = true; throw Error('simulated storage error');
    }
    await write(data);
  };
  const h = fixture([800], { store });
  await h.begin(2); const s = await h.finish(); assert.equal(failed,true);
  assert.deepEqual(h.buys,[1]); assert.equal(s.rows[0].state,'unknown'); assert(s.rows[0].pending);
});

test('stale offline rows do not consume a real session slot or delay the next login', async () => {
  const h = fixture([400], { max:1 }); const status = h.api.sessionStatus;
  h.api.sessionStatus = async () => { const result = await status(); result.sessions.push({ credential_id:77, status:'offline' }); return result; };
  await h.begin(2); const s = await h.finish(); assert.equal(s.purchased,2); assert.deepEqual(h.opened,[1]);
});

test('a slow activation keeps its original slot and resumes the existing login', async () => {
  const h = fixture([400,400], { max:1 }); let starts = 0;
  const activate = h.api.activate;
  h.api.activate = async (cid,opts) => {
    if (cid !== 1) return activate(cid,opts);
    opts.beforeSend(); starts++;
  };
  await h.begin(1,54); await h.until(s => s.rows[0].reason?.includes('原会话'));
  assert.equal(starts,1); assert.deepEqual(h.opened,[]);
  h.sessions.add(1); h.advance(700); const s = await h.finish();
  assert.equal(s.counts.success,2); assert.equal(starts,1); assert.deepEqual(h.opened,[2]);
});

test('if an external task takes over an owned session after the purchase, the next account still runs', async () => {
  const h = fixture([400,400], { max:2 });
  h.api.listTasks = async () => h.buys.includes(1) ? [{ credential_id:1,status:'running' }] : [];
  await h.begin(1,1); const s = await h.finish();
  assert.equal(s.counts.success,2); assert(h.sessions.has(1)); assert.deepEqual(h.closed,[2]);
  assert.match(s.rows[0].cleanup,/其他任务/);
});

test('the entire preview is rechecked before a purchase job opens any account', async () => {
  const h = fixture([400,400,400,400]);
  const draft = await h.engine.prepare({count:1, concurrency:4, ids:[1,2,3,4]});
  draft.accounts[0].username = 'replacement'; // the UI cannot rewrite the engine's preview
  h.credentials[0].auth_username = 'replacement';
  h.credentials[1].is_locked = true;
  h.credentials[2].id = 44;
  h.protectedIds.add(4);
  await assert.rejects(h.engine.start(draft), error => {
    assert.match(error.message, /CID 1.*user1.*replacement/);
    assert.match(error.message, /CID 2.*已锁定/);
    assert.match(error.message, /CID 3.*不在/);
    assert.match(error.message, /CID 4.*保留/);
    return true;
  });
  await assert.rejects(h.engine.start(draft),/失效/);
  assert.equal(await h.engine.status(),null);
  assert.deepEqual(h.opened,[]);
  assert.deepEqual(h.buys,[]);
});

test('credential changes during the queue fence login, each debit and release of a reassigned CID', async () => {
  const h = fixture([1000,1000,1000],{onBuy(cid) {
    if (cid === 1) h.credentials[0].auth_username='other';
  }});
  const read = h.api.readShop;
  h.api.readShop = async cid => {
    const result = await read(cid);
    if (cid === 2) h.credentials[1].locked = true;
    return result;
  };
  await h.begin(2,1);
  h.credentials[2].auth_username = 'swapped';
  const result=await h.finish();
  assert.deepEqual(h.opened,[1,2]);
  assert.deepEqual(h.buys,[1]);
  assert.deepEqual(h.closed,[]);
  assert.equal(result.rows[0].bought,1);
  assert.match(result.rows[0].reason,/user1.*other/);
  assert.match(result.rows[0].cleanup,/未自动下线/);
  assert.match(result.rows[1].reason,/锁定/);
  assert.match(result.rows[2].reason,/swapped/);
  assert.equal(result.counts.skipped,3);
  assert.ok(result.rows.every(row=>!row.pending));
});

test('54 simultaneous purchases coalesce fresh directory checks but never reuse a previous debit check', async () => {
  const h=fixture(Array(54).fill(400),{online:Array.from({length:54},(_,i)=>i+1)});
  let reads=0;
  h.api.listCredentials=async opts=>{
    assert.equal(opts.cache,'no-store');
    reads++;
    return h.credentials.map(c=>({...c,locked:reads===2&&c.id===1}));
  };
  await h.begin(2,54);
  const result=await h.finish();
  assert.equal(reads,2);
  assert.equal(result.purchased,107);
  assert.equal(result.rows[0].bought,1);
  assert.match(result.rows[0].reason,/锁定/);
});

test('stopping during the new directory recheck fences the queued purchase', async () => {
  const h=fixture([1000],{online:[1]});
  const entered=deferred(),release=deferred();
  h.api.listCredentials=async()=>{entered.resolve();await release.promise;return h.credentials;};
  const d=await h.begin();
  await h.engine.tick();await entered.promise;
  await h.engine.stop({id:d.token});release.resolve();
  const s=await h.finish();
  assert.equal(s.purchased,0);assert.deepEqual(h.buys,[]);
  assert.equal(s.rows[0].pending,null);
});
