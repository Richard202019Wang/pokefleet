import {runHealth,healthSessionProblem} from './healing.js';
import {batchActivity} from './batch_overview.js';
// This SKU spends PokéCoins. Persist an intent before sending it and retire it
// only after a definitive result. Each worker owns just one CID at a time.
import { createTrainingSessions } from './training_sessions.js';

export const SHOP_ITEM = Object.freeze({ sku: 'pgorelease.itemstorageupgrade.1', name: '道具背包扩容', maxPrice: 200 });
export const SHOP_JOB = 'pokefleet_shop_purchase_v1';
export const SHOP_ALARM = 'pokefleet_shop_purchase_wake';
const busyStates = ['running', 'stopping'];
const runnable = state => ['queued', 'opening', 'buying'].includes(state);
const messages = {
  queued: '排队中', opening: '正在上线', buying: '正在购买', success: '已买足',
  insufficient: '金币不足', skipped: '已跳过', failed: '失败', unknown: '结果待确认', stopped: '已停止'
};
export const SHOP_STATES = Object.freeze(messages);

function positiveInteger(value, label) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw Error(label + '请填大于 0 的整数');
  return n;
}
function coins(n) {
  if (typeof n !== 'number' && !(typeof n === 'string' && /^\d+$/.test(n))) return null;
  return Number.isSafeInteger(Number(n)) && Number(n) >= 0 ? Number(n) : null;
}
function verifyCid(snapshot, cid) {
  if (snapshot?.credential_id != null && Number(snapshot.credential_id) !== cid)
    throw Error('商店响应中的账号与当前账号不一致');
  return snapshot;
}
function indexCredentials(credentials) {
  if (!Array.isArray(credentials)) throw Error('账号列表不完整，请刷新后重新预览');
  const result = new Map();
  for (const account of credentials) {
    const cid = Number(account?.id);
    if (!Number.isSafeInteger(cid) || cid < 1 || result.has(cid))
      throw Error('账号列表中的 CID 缺失或重复，请刷新后重新预览');
    result.set(cid, account);
  }
  return result;
}
function identityIssue(expected, current) {
  const name = 'CID ' + expected.cid + '（' + (expected.username || '未知账号') + '）';
  if (!current) return name + ' 已不在账号列表';
  if (typeof expected.username !== 'string' || !expected.username.trim() ||
      typeof current.auth_username !== 'string' || !current.auth_username.trim()) return name + ' 登录账号缺失';
  if (expected.username !== current.auth_username) return name + ' 登录账号已变为 ' + current.auth_username;
  if (current.locked || current.is_locked) return name + ' 已锁定';
  return '';
}
function quote(shop) {
  const balance = coins(shop?.pokecoins);
  if (balance === null || !Array.isArray(shop?.items)) throw Error('商店余额或商品列表读取不完整');
  const offers = shop.items.filter(item => item?.sku === SHOP_ITEM.sku);
  if (offers.length !== 1) return { state: 'skipped', balance, reason: '商店没有唯一匹配的背包扩容商品' };
  const item = offers[0], price = coins(item.price);
  if (item.currency_type !== 'POKECOIN' || price === null || price < 1 || price > SHOP_ITEM.maxPrice)
    return { state: 'skipped', balance, reason: '币种或售价超出预览范围' };
  if (balance < price) return { state: 'insufficient', balance, price, reason: '还差 ' + (price - balance) + ' 金币' };
  if (item.can_be_purchased !== true) return { state: 'skipped', balance, price, reason: '当前商店不允许购买此商品' };
  return { balance, price };
}
function insufficient(value) {
  return /(?:insufficient|not[ _-]enough)[ _-]*(?:poke[ _-]?)?(?:coins?|funds?|currency)|(?:金币|宝可币)不足/i.test(String(value ?? ''));
}
const readOptions = { noAuthRetry: true, timeoutMs: 15000, cache: 'no-store' };
const stoppedError = () => Object.assign(Error('已停止派发'), { shopStopped: true });

// Group simultaneous checkpoints into one storage transaction. A worker may
// submit a debit only after its own promise resolves.
function checkpointWriter(storage) {
  let buffer = [], flushing = false;
  async function flush() {
    while (buffer.length) {
      const batch = buffer; buffer = [];
      try {
        await storage.set(Object.fromEntries(batch.map(r => [r.key, r.value])));
        batch.forEach(r => r.resolve());
      } catch (error) { batch.forEach(r => r.reject(error)); }
    }
    flushing = false;
  }
  return (key, value) => new Promise((resolve, reject) => {
    buffer.push({ key, value: structuredClone(value), resolve, reject });
    if (!flushing) { flushing = true; queueMicrotask(flush); }
  });
}

export function createShopPurchase({ api, storage, lock, directory, isProtected, isProtectedNow = () => false, interruptCapture,
  setAlarm = async () => {}, wake, now = Date.now, sessionOptions = {}, health = false }) {
  const jobKey = health ? 'pokefleet_health_rotation_v1' : SHOP_JOB;
  const SCOPE = jobKey + ':accounts', accountKey = cid => jobKey + ':cid:' + cid;
  const label = health ? '轮换回血' : '轮换购买';
  const persist = checkpointWriter(storage);
  const active = new Set(), reads = new Map();
  let retainedScope = new Set(), scopeByCid = new Map();
  function setScope(list) {
    accounts = list;
    retainedScope = new Set(accounts.filter(a => a.retained).map(a => a.cid));
    scopeByCid = new Map(accounts.map(a => [a.cid, a]));
  }
  // Share one fresh account index across a wave of workers. A request arriving
  // after a read started joins the NEXT wave, never a cached or older verdict.
  let nextDirectory, directoryTail = Promise.resolve();
  function freshIndex() {
    if (!nextDirectory) {
      nextDirectory = directoryTail.then(async () => {
        nextDirectory = null;
        return indexCredentials(api.listCredentials
          ? await api.listCredentials(readOptions) : (await directory()).credentials);
      });
      directoryTail = nextDirectory.then(() => {}, () => {});
    }
    return nextDirectory;
  }
  async function verifyIdentity(cid) {
    const expected = scopeByCid.get(cid);
    if (!expected) throw Error('账号不在预览名单中，请重新预览');
    const issue = identityIssue(expected, (await freshIndex()).get(cid));
    if (issue) throw Object.assign(Error(issue), { identityChanged: true });
  }
  async function recheckPreview(draft) {
    const data = await directory(), current = indexCredentials(data.credentials);
    const blocked = new Set(data.protectedIds.map(Number));
    const retained = new Set((health ? data.onlineRetained || [] : []).map(Number));
    const changes = [];
    for (const a of draft.accounts) {
      const issue = identityIssue(a, current.get(a.cid));
      if (issue) changes.push(issue);
      else if (blocked.has(a.cid) || retained.has(a.cid) !== !!a.retained)
        changes.push('CID ' + a.cid + '（' + a.username + '）的保留或在线状态已变化');
    }
    if (changes.length) {
      preview = null;
      const extra = changes.length > 5 ? '，另有 ' + (changes.length - 5) + ' 个账号变化' : '';
      throw Error('未启动，' + changes.slice(0, 5).join('、') + extra + '。请刷新账号列表并重新预览。');
    }
  }
  let job, accounts = [], rows = new Map(), loading, preview, revision = 0;
  let scheduling = false, rerun = false, starting = false, halted = false, stopSequence = 0;
  let metaWrites = Promise.resolve(), scheduleError = '', cooldown = 0, heldId, leaseAt = 0, finishing, reviewing = false;
  async function acquire(id) {
    if (heldId === id && now() - leaseAt < 3600000) return;
    await lock.acquireOperation({ owner: owner(id), kind: health ? 'healthRotation' : 'shopPurchase', label });
    heldId = id; leaseAt = now();
  }
  function headerWrite(value) {
    const copy = structuredClone(value);
    const next = metaWrites.then(() => storage.set({ [jobKey]: copy }));
    metaWrites = next.catch(() => {});
    return next;
  }
  function sharedRead(method) {
    if (!reads.has(method)) reads.set(method, Promise.resolve().then(() => api[method](readOptions)).then(value => {
      if (method !== 'sessionStatus' || !Array.isArray(value?.sessions)) return value;
      const sessions = value.sessions.filter(s => !['offline', 'inactive', 'disconnected'].includes(String(s.status).toLowerCase()));
      return { ...value, sessions };
    }).finally(() => reads.delete(method)));
    return reads.get(method);
  }
  async function loadRows(header, scope) {
    const next = new Map();
    for (let i = 0; i < scope.length; i += 128) {
      const part = scope.slice(i, i + 128), saved = await storage.get(part.map(a => accountKey(a.cid)));
      for (const { cid } of part) {
        const old = saved[accountKey(cid)];
        let row = old?.jobId === header.id ? { ...old } : { cid, jobId: header.id, state: 'queued', bought: 0, spent: 0 };
        if (old?.pending) {
          row.pending = old.pending; row.state = 'unknown';
          row.reason = old.jobId === header.id ? '购买回执未确认，本笔不会重发' : '上批有购买结果待确认，本批已跳过';
        }
        if (runnable(row.state) && row.state !== 'queued') row.state = 'queued';
        next.set(cid, row);
      }
    }
    return next;
  }
  async function load() {
    if (job !== undefined) return;
    loading ??= (async () => {
      const stored = await storage.get([jobKey, SCOPE]);
      const header = stored[jobKey];
      if (!header) { job = null; return; }
      const scope = stored[SCOPE];
      if (scope?.id !== header.id || scope.accounts?.length !== header.total) throw Error(label + '名单断点不完整，已停止派发');
      const recovered = await loadRows(header, scope.accounts);
      setScope(scope.accounts); rows = recovered; job = header; halted = header.state !== 'running'; revision++;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function save(cid, patch) {
    const next = { ...rows.get(cid), ...patch };
    await persist(accountKey(cid), next);
    rows.set(cid, next); revision++;
    return next;
  }
  function check(id) {
    if (halted || job?.id !== id || job.state !== 'running') throw stoppedError();
  }
  function beforeWrite(id, cid, treating=false) {
    check(id);
    if (isProtectedNow(cid) && !(health && treating && retainedScope.has(cid))) throw Object.assign(Error('账号已设为保留'), { shopProtected: true });
  }
  async function authorize(id, cid, treating = false) {
    beforeWrite(id, cid, treating);
    await verifyIdentity(cid);
    const protectedAccount = await isProtected(cid);
    if (retainedScope.has(cid) && (!protectedAccount || !treating))
      throw Object.assign(Error('CID ' + cid + ' 预览时为在线保留号，当前保留或在线状态已变化'), {identityChanged:true});
    if (protectedAccount && !retainedScope.has(cid))
      throw Object.assign(Error('账号已设为保留'), { shopProtected: true });
    beforeWrite(id, cid, treating);
  }
  const owner = id => (health ? 'healthRotation:' : 'shopPurchase:') + id;
  async function prepare({ ids, count, concurrency, treatment = false }) {
    if (starting) throw Error('正在核对账号，请稍后重新预览');
    if (!Array.isArray(ids) || !ids.length) throw Error('请先选择账号');
    const wanted = [...new Set(ids.map(cid => positiveInteger(cid, '账号编号')))];
    count = positiveInteger(count, '每号购买次数'); concurrency = positiveInteger(concurrency, '并发账号数');
    const maxCoins = count * SHOP_ITEM.maxPrice * wanted.length;
    if (!Number.isSafeInteger(maxCoins)) throw Error('购买次数过大，无法准确计算预算');
    const data = await directory();
    const indexed = indexCredentials(data.credentials);
    const protectedSet = new Set(data.protectedIds.map(Number));
    const retained = new Set((health ? data.onlineRetained || [] : []).map(Number));
    const scope = wanted.map(cid => {
      const c = indexed.get(cid);
      if (!c || protectedSet.has(cid)) throw Error('CID ' + cid + ' 名单已变化或包含保留账号，请刷新选号');
      const issue = identityIssue({ cid, username: c.auth_username }, c);
      if (issue) throw Error(issue + '，请刷新选号');
      return { cid, label: c.label || '', username: c.auth_username || '', ...(retained.has(cid)?{retained:true}:{}) };
    });
    if (starting) throw Error('正在核对账号，请稍后重新预览');
    preview = { token: crypto.randomUUID(), at: now(), ...(health ? {treatment: treatment === true} : {}), count, concurrency, accounts: scope, maxCoins };
    return { ...structuredClone(preview), sku: SHOP_ITEM.sku, maxPrice: SHOP_ITEM.maxPrice };
  }
  async function start({ token }) {
    if (starting || reviewing) throw Error('正在保存' + label + '批次，请稍后重试');
    starting = true;
    const sequence = stopSequence;
    let acquired, committed = false;
    try {
      await load();
      if (finishing) await finishing;
      if (busyStates.includes(job?.state) || active.size) throw Error('上一批仍在执行或收队');
      const draft = preview;
      if (!draft || token !== draft.token || now() - draft.at > 300000) throw Error('预览已失效，请重新选择');
      await recheckPreview(draft);
      if (sequence !== stopSequence) throw stoppedError();
      if (preview !== draft || now() - draft.at > 300000) throw Error('预览已失效，请重新选择');
      const header = { id: token, count: draft.count, concurrency: draft.concurrency, total: draft.accounts.length,
        state: 'running', startedAt: now(), ...(health ? {treatment:draft.treatment} : {sku:SHOP_ITEM.sku}) };
      await acquire(token);
      acquired = token;
      await interruptCapture?.();
      const next = await loadRows(header, draft.accounts);
      if (sequence !== stopSequence) throw stoppedError();
      await setAlarm(true);
      await storage.set({ [jobKey]: header, [SCOPE]: { id: token, accounts: draft.accounts } });
      committed = true; preview = null; job = header; setScope(draft.accounts); rows = next;
      halted = sequence !== stopSequence; cooldown = 0; scheduleError = ''; revision++;
      if (halted) { job.state = 'stopping'; await headerWrite(job); }
      wake(0);
      return { id: token, total: header.total };
    } catch (error) {
      if (acquired && !committed) { heldId = null; await setAlarm(false); await lock.releaseOperation(owner(acquired)); }
      throw error;
    } finally { starting = false; }
  }

  function sessionsFor(cid, id) {
    return createTrainingSessions({ now, ...sessionOptions, activityLabel: label, sessionKey: 'session', isProtected,
      storage: {
        get: async () => ({ session: rows.get(cid).session }),
        set: async ({ session }) => { await save(cid, { session }); }
      },
      api: {
        sessionStatus: () => sharedRead('sessionStatus'), listTasks: () => sharedRead('listTasks'),
        activate: async (account, opts) => {
          let sent = false;
          try {
            await authorize(id, cid);
            return await api.activate(account, { ...opts, beforeSend: () => { beforeWrite(id, cid); sent = true; } });
          }
          catch (error) {
            if (!sent) { await save(cid, { session: null }); throw Object.assign(error, { requestNotSent: true }); }
            throw error;
          }
        },
        deactivate: (account, opts) => api.deactivate(account, opts)
      }
    });
  }
  async function uncertain(cid, explanation) {
    // Wallet changes alone do not identify a purchase. Keep the durable intent.
    await save(cid, { state: 'unknown', reason: explanation });
    try {
      const snapshot = verifyCid(await api.readShop(cid, readOptions), cid);
      const observed = coins(snapshot?.pokecoins);
      if (observed !== null) await save(cid, { observed });
    } catch { /* A read failure cannot authorize another debit. */ }
  }
  async function buy(cid, id) {
    let row = rows.get(cid);
    while (row.bought < job.count) {
      check(id);
      const shop = await api.readShop(cid, readOptions);
      const offer = quote(verifyCid(shop, cid));
      if (offer.state) { await save(cid, offer); return; }
      if (await isProtected(cid)) { await save(cid, { state: 'skipped', reason: '账号已设为保留' }); return; }
      check(id);
      const intent = { id: crypto.randomUUID(), jobId: id, number: row.bought + 1, balance: offer.balance, price: offer.price, at: now() };
      await save(cid, { state: 'buying', ...offer, pending: intent, reason: '' });
      let result, sent = false;
      try {
        await authorize(id, cid);
        result = await api.purchaseShop(cid, SHOP_ITEM.sku, {
          noAuthRetry: true, timeoutMs: 20000, beforeSend: () => { beforeWrite(id, cid); sent = true; }
        });
      } catch (error) {
        if (!sent) {
          await save(cid, { pending: null });
          throw error;
        }
        if (insufficient(error.code) || insufficient(error.message)) result = { status: 'INSUFFICIENT_FUNDS' };
        else {
          if (error.status === 429) cooldown = Math.max(cooldown, now() + (error.retryAfterMs || 3000));
          await uncertain(cid, '购买回执未确认：' + error.message); return;
        }
      }
      try { verifyCid(result, cid); } catch (error) { await uncertain(cid, error.message); return; }
      if (insufficient(result?.status)) {
        let balance = coins(result?.new_pokecoins);
        if (balance === null) { try { balance = coins(verifyCid(await api.readShop(cid, readOptions), cid)?.pokecoins); } catch {} }
        await save(cid, { state: 'insufficient', pending: null, balance, reason: balance !== null && balance < offer.price
          ? '还差 ' + (offer.price - balance) + ' 金币' : '商店返回金币不足' });
        return;
      }
      if (result?.status !== 'SUCCESS') { await uncertain(cid, '购买结果待确认：' + String(result?.status || '缺少成功回执')); return; }
      const balance = coins(result.new_pokecoins), bought = row.bought + 1;
      const mismatch = balance !== null && offer.balance - balance !== offer.price;
      row = await save(cid, { pending: null, bought, spent: row.spent + offer.price, balance,
        state: mismatch ? 'skipped' : bought === job.count ? 'success' : 'buying',
        reason: mismatch ? '购买已成功，余额变动与报价不符，已停止此账号后续购买' : '' });
      if (mismatch || bought === job.count) return;
      if (balance !== null && balance < offer.price) {
        await save(cid, { state: 'insufficient', reason: '还差 ' + (offer.price - balance) + ' 金币' }); return;
      }
    }
  }

  async function cleanup(cid, sessions) {
    const row = rows.get(cid);
    async function transfer(note) {
      await save(cid, { session: null, cleanup: note, cleanupAt: 0,
        ...(runnable(row.state) && !row.pending ? { state: 'skipped', reason: note } : {}) });
    }
    if (!row.session) { if (row.cleanup) await save(cid, { cleanup: '', cleanupAt: 0 }); return; }
    try {
      if (await isProtected(cid)) {
        await transfer('账号已转为保留，保留在线会话'); return;
      }
      // A reassigned CID no longer identifies our original session.
      await verifyIdentity(cid);
      // An activation may have reached LPM after a timeout. Cancel only our
      // journaled CID after its grace period and verify absence before retiring it.
      if (row.session.phase === 'activating' && now() - row.session.at >= 30000) {
        const status = await sharedRead('sessionStatus');
        const absent = s => Array.isArray(s?.sessions) && !s.sessions.some(x => Number(x.credential_id) === cid);
        if (absent(status)) {
          try { await api.deactivate(cid, { noAuthRetry: true, timeoutMs: 15000 }); }
          catch (error) { if (![404, 412].includes(error.status)) throw error; }
          if (absent(await sharedRead('sessionStatus'))) {
            await save(cid, { session: null, cleanup: '', cleanupAt: 0 }); return;
          }
        }
      }
      await sessions.release();
      if (row.cleanup) await save(cid, { cleanup: '', cleanupAt: 0 });
    } catch (error) {
      if (error.identityChanged) { await transfer(error.message + '，未自动下线，请在 LPM 核对'); return; }
      // Shopping creates no session tasks or tethers. A new fleet/task has
      // explicitly taken over this account, so relinquish only our ownership.
      if (error.code === 'TRAINING_BUSY') { await transfer('其他任务正在使用此号，保留在线会话'); return; }
      if (error.code === 'TRAINING_SESSION_REVIEW') {
        const status = await sharedRead('sessionStatus').catch(() => null);
        const current = status?.sessions?.find(s => Number(s.credential_id) === cid);
        if (current?.tethered_to || current?.leader_credential_id) { await transfer('账号已加入编队，保留在线会话'); return; }
      }
      const n = (rows.get(cid).cleanupAttempts || 0) + 1;
      await save(cid, { cleanup: error.message, cleanupAttempts: n, cleanupAt: now() + Math.min(30000, n * 2000) });
    }
  }
  async function runAccount(cid, id) {
    const sessions = sessionsFor(cid, id);
    let keepOpening = false;
    try {
      check(id);
      if (await isProtected(cid) && !(health && retainedScope.has(cid))) {
        await save(cid,{state:'skipped',reason:'账号已设为保留'});return;
      }
      await save(cid, { state: 'opening', retryAt: 0 });
      await sessions.ensure(cid);
      check(id);
      if (health) {
        const [status,tasks]=await Promise.all([sharedRead('sessionStatus'),sharedRead('listTasks')]);
        const session=status?.sessions?.find(s=>Number(s.credential_id)===cid);
        const reason=healthSessionProblem(session,tasks,cid);
        if(reason){await save(cid,{state:'skipped',reason});return;}
        await authorize(id, cid, true);
        const result = await runHealth({ api, storage, cid, token:id, write:job.treatment === true,
          check:() => beforeWrite(id, cid, true), authorize:() => authorize(id, cid, true) });
        await save(cid,{state:result.state,reason:result.reason});
      } else await buy(cid, id);
    } catch (error) {
      const row = rows.get(cid);
      if (row.pending) await uncertain(cid, '购买结果待确认，不会重复提交');
      else if (halted || error.shopStopped) await save(cid, { state: 'stopped', reason: '已停止派发' });
      else if (error.identityChanged) await save(cid, { state: 'skipped', reason: error.message + '，已停止此账号' });
      else if (error.code === 'TRAINING_SESSION_PENDING' && row.session?.phase === 'activating' && now() - row.session.at < 90000) {
        keepOpening = true;
        await save(cid, { state: 'queued', retryAt: now() + 600, reason: '上线稍慢，正在确认原会话' });
      }
      else if (error.shopProtected || error.code === 'TRAINING_PROTECTED') await save(cid, { state: 'skipped', reason: '账号已设为保留' });
      else if ((error.code === 'TRAINING_BUSY' || error.status === 429 || error.transport || error.name === 'TimeoutError')
          && (row.retries || 0) < 3) {
        const retries = (row.retries || 0) + 1;
        const retryAt = now() + Math.max(1000 * retries, error.retryAfterMs || 0);
        if (error.status === 429) cooldown = Math.max(cooldown, retryAt);
        await save(cid, { state: 'queued', retries, retryAt, reason: error.message });
      } else await save(cid, { state: 'failed', reason: error.message });
    } finally {
      if (!keepOpening || halted) await cleanup(cid, sessions);
    }
  }
  function launch(row, onlyCleanup) {
    const id = job.id;
    active.add(row.cid);
    const work = onlyCleanup ? cleanup(row.cid, sessionsFor(row.cid, id)) : runAccount(row.cid, id);
    void work.catch(error => {
      // A failed durable checkpoint stops future dispatch. On recovery an
      // unretired intent is always treated as unknown.
      scheduleError = '无法保存' + label + '断点，' + error.message;
      halted = true;
    }).finally(() => { active.delete(row.cid); revision++; wake(0); });
  }
  async function finish() {
    const id = job.id;
    const final = { ...job, state: halted ? 'stopped' : 'done', finishedAt: now() };
    await headerWrite(final);
    await lock.releaseOperation(owner(id));
    heldId = null;
    await setAlarm(false);
    job = final; revision++;
  }
  async function pump() {
    await load();
    if (!busyStates.includes(job?.state) || starting) return;
    const id = job.id;
    await acquire(id);
    if (halted && job.state !== 'stopping') { job.state = 'stopping'; await headerWrite(job); revision++; }
    const all = [...rows.values()];
    const waiting = row => runnable(row.state) && !row.pending;
    const due = row => !active.has(row.cid) && (row.retryAt || 0) <= now();
    const owned = all.filter(row => row.session && (halted || !waiting(row) || row.cleanup));
    if (!active.size && !owned.length && (halted || !all.some(waiting))) { finishing = finish(); try { await finishing; } finally { finishing = null; } return; }
    // Clean owned slots independently of the purchase queue. A slow CID
    // never makes other completed workers wait for the end of a batch.
    for (const row of owned) {
      if (active.size >= job.concurrency) break;
      if (!active.has(row.cid) && (row.cleanupAt || 0) <= now()) launch(row, true);
    }
    if (halted || active.size >= job.concurrency) { if (!active.size) wake(1500); return; }
    const candidates = all.filter(row => waiting(row) && due(row) && !row.cleanup);
    if (!candidates.length || now() < cooldown) { if (!active.size) wake(Math.max(1000, cooldown - now())); return; }
    const status = await sharedRead('sessionStatus');
    if (id !== job.id || halted) return;
    if (!Array.isArray(status?.sessions) || !Number.isSafeInteger(Number(status.max_sessions)) || Number(status.max_sessions) < 1)
      throw Error('无法读取 LPM 会话名额');
    const online = new Set(status.sessions.map(s => Number(s.credential_id)));
    const occupied = new Set([...online, ...active]);
    for (const row of all) if (row.session) occupied.add(row.cid);
    let free = Math.max(0, Number(status.max_sessions) - occupied.size);
    scheduleError = '';
    for (const row of candidates) {
      if (active.size >= Math.min(job.concurrency, Number(status.max_sessions))) break;
      if (!online.has(row.cid) && !row.session) { if (!free) continue; free--; }
      launch(row, false);
    }
    if (!active.size) { scheduleError = '正在等待 LPM 空闲会话'; wake(2000); }
  }
  async function tick() {
    if (scheduling) { rerun = true; return; }
    scheduling = true;
    try { do { rerun = false; await pump(); } while (rerun); }
    catch (error) { scheduleError = error.message; revision++; wake(3000); }
    finally { scheduling = false; }
  }
  async function stop({ id } = {}) {
    if (id && job === undefined) await load();
    if (id && id !== job?.id) throw Error(label + '批次已变化，请刷新');
    stopSequence++;
    halted = true;
    await load();
    if (id && id !== job?.id) throw Error(label + '批次已变化，请刷新');
    if (finishing) await finishing;
    if (job && busyStates.includes(job.state)) {
      halted = true; job.state = 'stopping'; await headerWrite(job); revision++; wake(0);
    }
    return { id: job?.id, busy: busyStates.includes(job?.state) };
  }
  function shown(row) {
    if (row.pending && !active.has(row.cid)) return 'unknown';
    if (halted && runnable(row.state) && !active.has(row.cid)) return 'stopped';
    return row.state;
  }
  async function status({ filter = 'all', page = 1, known } = {}) {
    await load(); if (!job) return null;
    const key = [job.id, revision, filter, page, active.size, scheduleError].join('/');
    if (known === key) return { unchanged: true };
    const counts = {}, filtered = [];
    let purchased = 0, spent = 0, cleaning = 0;
    for (const account of accounts) {
      const row = rows.get(account.cid), state = shown(row);
      counts[state] = (counts[state] || 0) + 1; purchased += row.bought; spent += row.spent;
      const closing = row.session && (row.cleanup || !runnable(state) || halted);
      if (closing) cleaning++;
      if (filter === 'all' || filter === state || (filter === 'cleanup' && closing))
        filtered.push({ account, row, state });
    }
    const pageCount = Math.max(1, Math.ceil(filtered.length / 30));
    page = Math.min(pageCount, Math.max(1, Number(page) || 1));
    const batchRows = filtered.slice((page - 1) * 30, page * 30).map(({ account, row, state }) =>
      ({ ...account, ...row, state, pending: row.pending?.id || null, session: undefined }));
    return { ...job, halted, counts, purchased, spent, cleaning, scheduleError, active: active.size,
      rows: batchRows, totalFiltered: filtered.length, page, pageCount, key };
  }
  let lastOverviewKey, lastOverview;
  async function overview() {
    await load(); if (!job) return null;
    const key = [job.id, revision, job.state, halted, active.size, scheduleError].join('/');
    if (lastOverviewKey === key) return lastOverview;
    let done = 0, pending = 0;
    const sessions = [];
    for (const row of rows.values()) {
      const state = shown(row);
      if (!runnable(state)) done++;
      if (state === 'unknown') pending++;
      if (row.session) sessions.push({ cid: row.cid, owned: true,
        phase: row.cleanup || !runnable(state) || halted ? 'closing' : row.session.phase });
      else if (state === 'buying' && active.has(row.cid)) sessions.push({ cid: row.cid, owned: false, phase: 'in-use' });
    }
    lastOverview = batchActivity({ kind: health ? 'heal' : 'purchase', id: job.id, state: job.state, done, total: job.total,
      pending, sessions, reason: scheduleError || (halted && job.state === 'stopping' ? '已停止派发，正在收队' : '') });
    lastOverviewKey = key; return lastOverview;
  }
  // The on-demand exception viewer must not request every 30-row result page
  // or receive the stored purchase intent.
  async function issueRows() {
    await load();
    if (!job) return null;
    const summary = [];
    for (const {cid,label,username} of accounts) {
      const row = rows.get(cid), visible = shown(row);
      const state = health && visible === 'skipped' && /药品不足|失败|未派发用药/.test(row.reason) ? 'partial' : visible;
      if (row.cleanup || ['failed','unknown','insufficient','partial'].includes(state))
        summary.push({cid,label:label||username,state,reason:row.reason,cleanup:row.cleanup});
    }
    return {state:job.state,rows:summary};
  }
  async function shortageAccounts({ id }) {
    await load();
    if (job?.id !== id) throw Error('购买批次已变化');
    return accounts.filter(a => rows.get(a.cid).state === 'insufficient').map(a => a.username || a.label || String(a.cid));
  }
  async function acknowledge({ id, cid, intent }) {
    await load(); cid = Number(cid);
    if (starting || reviewing) throw Error('正在保存' + label + '批次，请稍后重试');
    const row = rows.get(cid);
    if (!job || job.id !== id || active.has(cid) || row?.session || !row?.pending || row.pending.id !== intent || shown(row) !== 'unknown')
      throw Error('待确认记录已变化，请刷新');
    reviewing = true;
    try { await save(cid, { state: 'skipped', pending: null, reason: '已人工核对，本批不再购买' }); }
    finally { reviewing = false; }
  }
  async function recover() {
    await load();
    if (!busyStates.includes(job?.state)) return;
    await setAlarm(true); wake(0);
  }
  return { prepare, start, stop, tick, status, overview, issueRows, shortageAccounts, acknowledge, recover,
    inFlight: () => starting || active.size > 0, busy: async () => { await load(); return starting || busyStates.includes(job?.state); } };
}
