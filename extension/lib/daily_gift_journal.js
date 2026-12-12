// Batch history is a separate UI feature. This journal is a write barrier and
// must survive "clear history", restarts and uncertain responses.
export const GIFT_JOURNAL = 'pokefleet_daily_gift_writes_v1';
export const GIFT_JOURNAL_INDEX = 'pokefleet_daily_gift_writes_v2';
export const GIFT_RECEIPT_DAYS = 14;
const dayMs = 86400000;
const dayOf = at => Math.floor(at / dayMs);
const dateOf = at => new Date(at).toISOString().slice(0, 10);
// Old main-account jobs treated codes such as UNKNOWN or TIMEOUT as a
// definite rejection. Preserve their write barrier during the v1 upgrade.
export const ambiguousGiftResult = value => /UNKNOWN|TIME[D_ -]*OUT|PENDING|IN[_ -]*PROGRESS|UNCONFIRMED|PROCESSING|未确认|不明确|超时/i.test(String(value || ''));
const resolved = row => row?.state === 'confirmed' || row?.state === 'rejected';

// Spread a large single batch (even one main gifting 500 friends) across
// bounded-fanout pages. Reads/writes in the hot path touch one page, not the
// complete history. UTC is only for storage rotation, never interaction state.
export function giftJournalPage(key, at) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return GIFT_JOURNAL_INDEX + ':' + dateOf(at) + ':' + (hash & 63);
}

export function createGiftJournal(storage, clock = Date.now) {
  let tail = Promise.resolve(), cache = null;
  async function load(now) {
    if (cache?.day === dayOf(now)) return cache;
    const meta = (await storage.get(GIFT_JOURNAL_INDEX))[GIFT_JOURNAL_INDEX];
    if (meta && (meta.version !== 2 || !Array.isArray(meta.pages))) throw Error('礼物防重索引无法读取，已停止派发');
    const legacy = !meta && (await storage.get(GIFT_JOURNAL))[GIFT_JOURNAL];
    const pages = new Set(meta?.pages || []), byKey = new Map(), changed = {}, unused = [];
    const expired = row => resolved(row) && Number.isFinite(row.at) && now - row.at >= GIFT_RECEIPT_DAYS * dayMs;
    const readPage = async name => {
      const page = (await storage.get(name))[name];
      if (!page || typeof page !== 'object' || Array.isArray(page)) throw Error('礼物防重记录缺失，已停止派发');
      for (const [key, row] of Object.entries(page)) {
        if (expired(row)) { delete page[key]; changed[name] = page; }
        else byKey.set(key, {name, row});
      }
      if (!Object.keys(page).length) {
        pages.delete(name);
        unused.push(name);
        delete changed[name];
      }
    };
    const all = [...pages];
    for (let i = 0; i < all.length; i += 12) await Promise.all(all.slice(i, i + 12).map(readPage));
    if (legacy) {
      if (typeof legacy !== 'object' || Array.isArray(legacy)) throw Error('旧版礼物防重记录无法读取，已停止派发');
      for (const [key,old] of Object.entries(legacy)) {
        const row = old?.state === 'rejected' && ambiguousGiftResult(old.message) ? {...old,state:'unknown'} : old;
        if (expired(row)) continue;
        const name = giftJournalPage(key, Number.isFinite(row?.at) ? row.at : now);
        (changed[name] ??= {})[key] = row;
        pages.add(name);
        byKey.set(key, {name,row});
      }
      // Commit legacy reset, new pages, and index together. A failed write
      // leaves v1 in place and prevents the network request.
      changed[GIFT_JOURNAL] = {};
    }
    if (!meta || unused.length || Object.keys(changed).length) {
      changed[GIFT_JOURNAL_INDEX] = {version:2, pages:[...pages]};
      await storage.set(changed);
      // Only fully expired pages have become unreachable.
      for (const key of unused) {
        if (storage.remove) await storage.remove(key);
        else await storage.set({[key]:{}});
      }
    }
    return {day:dayOf(now), pages, byKey};
  }
  function serial(fn) {
    const task = tail.then(async () => {
      cache = await load(clock());
      return fn(cache);
    });
    tail = task.catch(() => { cache = null; });
    return task;
  }
  async function update(key, transform) {
    return serial(async ({pages,byKey}) => {
      const prev = byKey.get(key), read = async name => {
        if (!pages.has(name)) return {};
        const page = (await storage.get(name))[name];
        if (!page || typeof page !== 'object' || Array.isArray(page)) throw Error('礼物防重记录无法读取，已停止派发');
        return page;
      };
      const now = clock(), from = prev?.name || giftJournalPage(key, now);
      const page = await read(from), current = page[key];
      if (prev && !current) throw Error('礼物防重记录已变化，请重新复核');
      const next = transform(current, now);
      if (next === current) return current;
      const to = next ? giftJournalPage(key, next.at || now) : from;
      const changed = {[from]:page};
      delete page[key];
      if (next) {
        if (to !== from) changed[to] = await read(to);
        changed[to][key] = next;
        if (!pages.has(to)) {
          pages.add(to);
          changed[GIFT_JOURNAL_INDEX] = {version:2,pages:[...pages]};
        }
      }
      await storage.set(changed);
      if (next) byKey.set(key,{name:to,row:next});
      else byKey.delete(key);
      return current;
    });
  }
  return {
    update,
    lookup: keys => serial(({byKey}) => new Map(keys.map(key=>[key,byKey.get(key)?.row]))),
    snapshot: () => serial(({byKey}) => new Map(Array.from(byKey, ([key,{row}]) => [key, row]))),
    maintain: () => serial(() => {})
  };
}
