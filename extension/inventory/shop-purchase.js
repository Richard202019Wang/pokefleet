import { createRotationAccountPicker } from '../ui/rotation_account_picker.js';
import { SHOP_STATES } from '../lib/shop_purchase.js';

const PREFS = 'pokefleet_shop_form_v1';
const number = value => Number(value).toLocaleString('zh-CN');
const running = job => ['running', 'stopping'].includes(job?.state);
const cell = (parent, tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text; parent.append(node); return node;
};

export function createShopPurchaseUI({ send, container }) {
  let form, picker, draft, latest, timer, reading = false, refreshAgain = false, known;
  let mounted, directoryReady = false, directoryRead, saving = Promise.resolve(), initial = true;
  let filter = 'all', page = 1, previewPage = 1, reviewed, busyAction = false, formVersion = 0;
  const get = key => container.querySelector('[data-shop="' + key + '"]');
  async function request(cmd, args = {}) {
    const response = await send({ ...args, cmd });
    if (!response?.ok) throw Error(response?.error || '购买后台未响应');
    return response.data;
  }
  function message(text, error = false) {
    get('message').textContent = text; get('message').classList.toggle('shop-error', error);
  }
  function selection() {
    try { return picker.read().accountIds.length; } catch { return 0; }
  }
  function changed() {
    draft = null;
    get('selection').textContent = directoryReady ? '已选 ' + number(selection()) + ' 个账号' : '选择购买账号';
    if (initial) return;
    formVersion++;
    const data = { count: form.count.value, concurrency: form.concurrency.value, picker: picker.settings() };
    saving = saving.then(() => chrome.storage.local.set({ [PREFS]: data })).catch(e => message('设置保存失败：' + e.message, true));
  }
  async function loadDirectory() {
    if (!directoryRead) directoryRead = picker.refresh().then(() => {
      directoryReady = true; get('selection').textContent = '已选 ' + number(selection()) + ' 个账号';
    }).finally(() => { directoryRead = null; });
    return directoryRead;
  }
  function dialog(show = true) {
    const box = get('dialog');
    if (show) { if (!box.open) box.showModal(); }
    else if (box.open) box.close();
  }
  function showPreview() {
    const preview = draft;
    const start = (previewPage - 1) * 12;
    const names = preview.accounts.slice(start, start + 12).map(a => [a.label && a.label !== a.username ? a.label : '', a.username, 'CID ' + a.cid].filter(Boolean).join(' · '));
    get('dialog-title').textContent = '确认购买道具背包扩容';
    get('dialog-detail').textContent = number(preview.accounts.length) + ' 个账号 · 每号 ' + number(preview.count)
      + ' 次 · 并发 ' + number(preview.concurrency) + ' 个账号';
    get('budget').hidden = false;
    get('budget').textContent = '合计最多 ' + number(preview.maxCoins) + ' 金币，每号最多 ' + number(preview.count * preview.maxPrice) + ' 金币';
    get('names').replaceChildren();
    get('names').scrollTop = 0;
    for (const name of names) cell(get('names'), 'span', name);
    get('preview-nav').hidden = preview.accounts.length <= 12;
    get('preview-prev').disabled = previewPage === 1;
    get('preview-next').disabled = start + 12 >= preview.accounts.length;
    get('preview-page').textContent = previewPage + ' / ' + Math.ceil(preview.accounts.length / 12);
    get('confirm').textContent = '开始轮换购买';
    dialog();
  }
  async function action(operation) {
    if (busyAction) return;
    busyAction = true; message(''); get('preview').disabled = true; get('confirm').disabled = true;
    try { await operation(); }
    catch (e) { dialog(false); message(e.message, true); get('message').scrollIntoView?.({block:'nearest'}); }
    finally {
      busyAction = false; get('confirm').disabled = false; get('preview').disabled = running(latest);
    }
  }
  async function preview() {
    if (!form.reportValidity()) return;
    if (!directoryReady) await loadDirectory();
    const ids = picker.read().accountIds;
    const version = formVersion;
    const result = await request('shopPreview', { ids, count: Number(form.count.value), concurrency: Number(form.concurrency.value) });
    if (version !== formVersion) throw Error('购买设置已变化，请重新预览');
    const previewIds = new Set(result?.accounts?.map(a => String(a.cid)));
    if (!previewIds.size || previewIds.size !== ids.length || ids.some(cid => !previewIds.has(String(cid))))
      throw Error('预览账号与所选范围不一致，请刷新账号列表');
    draft = result;
    reviewed = null; previewPage = 1; showPreview();
  }
  function review(row) {
    draft = null; reviewed = { id: latest.id, cid: row.cid, intent: row.pending };
    get('dialog-title').textContent = '标记这笔购买已核对';
    get('dialog-detail').textContent = (row.username || row.label || 'CID ' + row.cid) + ' 有一笔未收到回执。请先在游戏中核对背包容量和金币。';
    get('budget').hidden = true; get('preview-nav').hidden = true;
    get('names').textContent = '标记后，本批跳过这个号。以后新开的批次可以再次选择它。';
    get('confirm').textContent = '我已核对'; dialog();
  }
  async function confirm() {
    if (reviewed) await request('shopReviewed', reviewed);
    else if (draft) {
      const token = draft.token;
      draft = null;
      await request('shopStart', { token });
    }
    else throw Error('设置已变化，请重新预览');
    dialog(false); reviewed = null; draft = null; known = undefined;
    await refresh();
  }
  function showRow(tbody, row) {
    const tr = document.createElement('tr'); tr.dataset.pfCid=row.cid; tbody.append(tr);
    const who = cell(tr, 'td', '');
    cell(who, 'strong', row.username || row.label || 'CID ' + row.cid);
    cell(who, 'small', [row.label && row.label !== row.username ? row.label : '', 'CID ' + row.cid].filter(Boolean).join(' · '));
    const state = cell(tr, 'td', ''); const badge = cell(state, 'span', SHOP_STATES[row.state] || row.state);
    badge.className = 'shop-state'; badge.dataset.state = row.state;
    cell(tr, 'td', number(row.bought) + '/' + number(latest.count));
    cell(tr, 'td', row.balance == null ? '—' : number(row.balance));
    const detail = cell(tr, 'td', '');
    const reason = row.reason || (row.state === 'success' ? '已完成' : '—');
    cell(detail, 'span', reason);
    if (row.state === 'insufficient' && row.price != null) cell(detail, 'small', '单价 ' + number(row.price) + ' 金币');
    if (row.state === 'unknown' && row.observed != null) cell(detail, 'small', '复查余额 ' + number(row.observed) + ' 金币');
    if (row.cleanup) cell(detail, 'small', row.cleanupAt ? '自动收队中 · ' + row.cleanup : row.cleanup);
    if (row.state === 'unknown' && row.pending) {
      const button = cell(detail, 'button', '核对这笔'); button.type = 'button'; button.onclick = () => review(row);
    }
  }
  let showRequestedResults=new URLSearchParams(globalThis.location?.search).get('overview')==='records';
  function render() {
    const active = running(latest);
    get('preview').disabled = active || busyAction; get('stop').hidden = !active;
    get('stop').disabled = latest?.state === 'stopping';
    get('results').hidden = !latest;
    if (!latest) return;
    if(showRequestedResults){
      showRequestedResults=false;
      requestAnimationFrame(()=>get('results').scrollIntoView?.({block:'start'}));
    }
    const done = Object.entries(latest.counts).reduce((sum, [state, count]) =>
      sum + (['queued', 'opening', 'buying'].includes(state) ? 0 : count), 0);
    get('run-state').textContent = ({ running: '购买中', stopping: '已停止派发 · 正在收队', stopped: '已停止', done: '本批已结束' })[latest.state];
    get('progress').textContent = number(done) + ' / ' + number(latest.total);
    get('bar').max = latest.total; get('bar').value = done;
    get('purchased').textContent = number(latest.purchased);
    get('spent').textContent = number(latest.spent);
    get('short').textContent = number(latest.counts.insufficient || 0);
    get('run-info').textContent = '每号 ' + number(latest.count) + ' 次 · 并发 ' + number(latest.concurrency)
      + (active ? ' · 正在处理 ' + number(latest.active) + ' 个账号' : '')
      + (latest.cleaning ? ' · 收队中 ' + number(latest.cleaning) + ' 个' : '')
      + (latest.scheduleError ? ' · ' + latest.scheduleError : '');
    get('copy').disabled = !latest.counts.insufficient;
    const body = get('rows'); body.replaceChildren(); latest.rows.forEach(row => showRow(body, row));
    if (!latest.rows.length) { const tr = document.createElement('tr'); cell(tr, 'td', '此筛选下没有账号').colSpan = 5; body.append(tr); }
    page = latest.page; get('page').textContent = '第 ' + page + ' / ' + latest.pageCount + ' 页';
    get('prev').disabled = page <= 1; get('next').disabled = page >= latest.pageCount;
    get('pages').hidden = latest.pageCount <= 1;
  }
  async function refresh() {
    if (!form || container.hidden) return;
    if (reading) { refreshAgain = true; return; }
    clearTimeout(timer); reading = true;
    const requestedFilter = filter, requestedPage = page;
    try {
      const data = await request('shopStatus', { filter, page, known });
      if (!data?.unchanged && requestedFilter === filter && requestedPage === page) {
        latest = data; known = data?.key; render();
      }
    } catch (e) { message('购买进度读取失败：' + e.message, true); }
    finally {
      reading = false;
      const ms = refreshAgain ? 0 : running(latest) ? 900 : 5000;
      refreshAgain = false; if (!container.hidden) timer = setTimeout(refresh, ms);
    }
  }
  function changePage(n) { page = n; known = undefined; void refresh(); }
  async function mount() {
    container.innerHTML = `
    <form class="shop-card" data-shop="form">
      <div class="shop-head"><div><h2>购买设置</h2><p>用每个账号自己的金币购买，余额不足时自动换号。</p></div></div>
      <div class="shop-product"><div><small>购买道具</small><strong>道具背包扩容</strong></div><span>每次最多 <b>200</b> 金币</span></div>
      <div class="shop-fields">
        <label>每号购买次数<input name="count" type="number" min="1" step="1" value="1" required></label>
        <label>并发账号数<input name="concurrency" type="number" min="1" step="1" value="54" required></label>
      </div>
      <details data-shop="picker"><summary><strong data-shop="selection">选择购买账号</strong><span>修改选号</span></summary><div data-shop="picker-host"></div></details>
      <div class="shop-actions"><button data-shop="preview" class="shop-primary" type="submit">预览购买</button></div>
    </form>
    <p data-shop="message" role="status" aria-live="polite"></p>
    <section class="shop-card" data-shop="results" hidden>
      <div class="shop-head"><div><h2>购买记录 <span data-shop="run-state"></span></h2><p data-shop="run-info"></p></div><button data-shop="stop" type="button">停止本批</button></div>
      <div class="shop-stats">
        <div><small>已处理账号</small><strong data-shop="progress"></strong><progress data-shop="bar"></progress></div>
        <div><small>已购买次数</small><strong data-shop="purchased"></strong></div>
        <div title="按成功购买前的商店报价汇总"><small>已用金币</small><strong data-shop="spent"></strong></div>
        <div><small>金币不足账号</small><strong data-shop="short"></strong></div>
      </div>
      <div class="shop-tools"><label>筛选 <select data-shop="filter"><option value="all">全部账号</option><option value="insufficient">金币不足</option><option value="unknown">结果待确认</option><option value="success">已买足</option><option value="failed">失败</option><option value="skipped">已跳过</option><option value="stopped">已停止</option><option value="cleanup">收队中</option></select></label><button data-shop="copy" type="button">复制金币不足账号</button></div>
      <div class="shop-pages warehouse-result-nav" data-shop="pages"><button data-shop="prev">上一页</button><span data-shop="page"></span><button data-shop="next">下一页</button></div>
      <div class="shop-table"><table><thead><tr><th>账号</th><th>状态</th><th>已买 / 目标</th><th>余额</th><th>说明</th></tr></thead><tbody data-shop="rows"></tbody></table></div>
    </section>
    <dialog data-shop="dialog" aria-labelledby="shop-preview-heading"><div class="shop-dialog-body">
      <h2 id="shop-preview-heading" data-shop="dialog-title"></h2><p data-shop="dialog-detail"></p>
      <p data-shop="budget" class="shop-budget"></p>
      <div data-shop="preview-nav" class="shop-pages"><button data-shop="preview-prev">上一页</button><span data-shop="preview-page"></span><button data-shop="preview-next">下一页</button></div>
      <p data-shop="names" class="shop-names"></p>
      <div class="shop-dialog-actions"><button data-shop="cancel">返回</button><button class="shop-primary" data-shop="confirm"></button></div>
    </div></dialog>`;
    form = get('form');
    picker = createRotationAccountPicker({ load: () => request('shopAccounts'), onChange: changed, title: '购买账号' });
    get('picker-host').append(picker.host);
    const saved = (await chrome.storage.local.get(PREFS))[PREFS] || {};
    form.count.value = saved.count ?? 1; form.concurrency.value = saved.concurrency ?? 54;
    picker.set(saved.picker || { mode: 'selected' }); initial = false;
    get('picker').ontoggle = () => { get('picker').querySelector('summary span').textContent=get('picker').open?'收起选号':'修改选号'; if (get('picker').open && !directoryReady) void loadDirectory().catch(e => message(e.message, true)); };
    for (const field of [form.count, form.concurrency]) field.oninput = changed;
    form.onsubmit = event => { event.preventDefault(); void action(preview); };
    get('confirm').onclick = () => void action(confirm);
    get('cancel').onclick = () => dialog(false);
    get('preview-prev').onclick = () => { previewPage--; showPreview(); };
    get('preview-next').onclick = () => { previewPage++; showPreview(); };
    get('stop').onclick = () => void action(async () => {
      await request('shopStop', { id: latest.id }); message('已停止派发，正在自动收队。'); known = undefined; await refresh();
    });
    get('filter').onchange = () => { filter = get('filter').value; changePage(1); };
    get('prev').onclick = () => changePage(page - 1); get('next').onclick = () => changePage(page + 1);
    get('copy').onclick = () => void action(async () => {
      const accounts = await request('shopShortages', { id: latest.id });
      await navigator.clipboard.writeText(accounts.join('\n')); message('已复制 ' + number(accounts.length) + ' 个金币不足账号');
    });
    if (saved.picker) void loadDirectory().catch(e => message(e.message, true));
  }
  return {
    async open() {
      try { mounted ??= mount(); await mounted; await refresh(); }
      catch (error) { mounted = null; if (get('message')) message(error.message, true); }
    },
    close() { clearTimeout(timer); if (get('dialog')?.open) dialog(false); }
  };
}
