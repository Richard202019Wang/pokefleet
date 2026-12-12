import {installSessionOutlook} from './session-outlook.js';
import {avatar} from './pokemon-identity.js';
const call = async (cmd, args = {}) => {
  const reply = await chrome.runtime.sendMessage({ cmd, ...args });
  if (!reply?.ok) throw new Error(reply?.error || '后台未返回结果');
  return reply.data;
};
const node = (tag, text, cls) => { const el = document.createElement(tag); if (text != null) el.textContent = text; if (cls) el.className = cls; return el; };
const stateText = f => !f ? '未启动' : f.phase === 'soak' && ['running', 'waiting'].includes(f.state) ? '挂机中' : f.state === 'stopped' && !f.stopCleanup?.done ? '正在收队' : ({ running: '运行中', waiting: '等待中', stopped: '已停止', done: '已完成', error: '需处理' })[f.state] || f.state;
const busy = f => !!f && f.state !== 'done' && !(f.state === 'stopped' && f.stopCleanup?.done);

export function installWorkspaces(sidebar, page) {
  const box = node('div', null, 'desktop-space-picker');
  const label = node('label', 'LPM 账号'); label.htmlFor = 'desktop-space-select';
  const select = node('select'); select.id = 'desktop-space-select'; select.setAttribute('aria-label', '切换 LPM 账号');
  const manage = node('button', '管理账号'); manage.type = 'button';
  if (new URL(location.href).searchParams.get('detached') === 'inventory') {
    select.disabled = true; label.textContent = '此仓库所属 LPM'; manage.hidden = true;
  }
  box.append(label, select, manage); sidebar.querySelector('.desktop-navigation').after(box);
  select.addEventListener('change', () => pfDesktop.call('profiles.select', { id: select.value }).catch(showError));
  function manageSpaces(){
    if(page==='settings'){document.querySelector('[data-settings-tab=spaces]')?.click();return;}
    sessionStorage.setItem('pf-settings-tab','spaces');
    pfDesktop.open('settings').catch(showError);
  }
  manage.addEventListener('click',manageSpaces);
  function showError(error) { document.querySelector('#desktop-engine-state').textContent = error.message; }
  // The login screen stays centered; its account switcher is in the top bar.
  let loginSelect;
  if (page === 'console') {
    const loginBox = node('div', null, 'desktop-login-spaces');
    loginSelect = node('select'); loginSelect.setAttribute('aria-label', '登录空间');
    loginSelect.addEventListener('change', () => pfDesktop.call('profiles.select', { id: loginSelect.value }).catch(showError));
    const add = node('button', '管理 LPM'); add.type = 'button'; add.addEventListener('click',manageSpaces);
    loginBox.append(loginSelect, add); document.querySelector('#topbar').append(loginBox);
    installGroups();
    installSessionOutlook(call);
  }
  async function refresh() {
    const status = await pfDesktop.call('desktop.status');
    for (const picker of [select, loginSelect].filter(Boolean)) {
      const signature = JSON.stringify(status.spaces.map(s => [s.id, s.name, s.identity]));
      if (picker.dataset.signature !== signature) {
        picker.replaceChildren(...status.spaces.map(space => { const option = node('option', space.name + (space.identity ? ' · ' + space.identity : ' · 未登录')); option.value = space.id; return option; }));
        picker.dataset.signature = signature;
      }
      picker.value = status.profile;
    }
    if (page === 'settings') renderSpaces(status);
  }
  void refresh().catch(showError); setInterval(() => refresh().catch(showError), 15000);
  if (page === 'settings') {
    const section = node('section'); section.id = 'lpm-spaces'; section.className = 'full-width';
    section.innerHTML = '<h2>LPM 账号空间</h2><p>每个空间对应一个 LPM 账号，登录与数据分别保存。切换空间后，其他空间的任务继续运行。</p><div class="spaces-workspace"><div id="desktop-space-list" class="desktop-space-list"></div><aside id="desktop-space-detail" class="space-detail"></aside></div><div class="desktop-inline-form"><label>空间名称<input id="desktop-space-name" maxlength="40" placeholder="例如：主账号 / 第二个 LPM"></label><button id="desktop-space-add" class="primary" type="button">添加并登录</button><button id="desktop-space-rename" type="button">重命名</button><button id="desktop-space-logout" type="button">退出登录</button><button id="desktop-space-delete" class="danger" type="button">删除此空间</button></div><p id="desktop-space-message" role="status" aria-live="polite"></p>';
    document.querySelector('.settings-grid').prepend(section);
    const action = (id, fn) => document.querySelector(id).addEventListener('click', async e => {
      const button = e.currentTarget; button.disabled = true;
      try { await fn(document.querySelector('#desktop-space-name').value); await refresh(); }
      catch (error) { document.querySelector('#desktop-space-message').textContent = error.message; }
      finally { button.disabled = false; }
    });
    action('#desktop-space-add', async name => { const row = await pfDesktop.call('profiles.create', { name }); await pfDesktop.call('profiles.select', { id: row.id }); });
    action('#desktop-space-rename', name => pfDesktop.call('profiles.rename', { name }));
    action('#desktop-space-logout', () => pfDesktop.call('profiles.logout'));
    action('#desktop-space-delete',async()=>{const state=await pfDesktop.call('desktop.status');await pfDesktop.call('profiles.remove',{id:state.profile});});
  }
  function renderSpaces(status) {
    const detail=document.querySelector('#desktop-space-detail');
    if(detail){const current=status.spaces.find(s=>s.id===status.profile);detail.replaceChildren(avatar(status.profile,'space-avatar'),node('h3',current?.name||'当前 LPM'),node('p',status.identity||'等待登录'),node('p',status.ready?'后台已就绪':'等待后台启动','space-ready'));
      const groups=node('div',null,'space-groups');groups.append(node('h4','工作组'),node('p','正在读取…'));detail.append(groups);const key=status.profile;detail.dataset.profile=key;
      call('listFleetGroups').then(c=>{if(detail.dataset.profile!==key)return;groups.replaceChildren(node('h4',`工作组 · 名额 ${c.capacity?.allocated??'—'} / ${c.capacity?.max??'—'}`));for(const g of c.groups??[])groups.append(node('p',`${g.name} · ${g.slots??'动态'} 名额 · ${stateText(g.fleet)}`));}).catch(()=>{groups.replaceChildren(node('h4','工作组'),node('p','当前未能读取，请登录后重试。'));});
      detail.append(node('p','登录、配置、库存与运行断点在此 LPM 空间内单独保存。','muted'));
    }
    const list = document.querySelector('#desktop-space-list'); if (!list) return;
    list.replaceChildren(...status.spaces.map(space => {
      const button = node('button', null, 'desktop-space-card'); button.type = 'button'; button.dataset.active = String(space.id === status.profile);
      button.append(avatar(space.id,'space-avatar'),node('strong', space.name), node('span', space.identity || '等待首次登录'), node('small', space.ready ? '后台已就绪' : '等待后台启动'));
      button.addEventListener('click', () => pfDesktop.call('profiles.select', { id: space.id }).catch(showError)); return button;
    }));
  }
}

function installGroups() {
  const section = node('section', null, 'desktop-groups'); section.id = 'desktop-groups';
  section.innerHTML = '<div class="desktop-group-heading"><div><h3>车头分组</h3><p id="desktop-group-budget">正在读取分组…</p></div><button id="desktop-group-stop-all" type="button" hidden>停止此 LPM 全部组</button></div><div id="desktop-group-list" class="desktop-group-list"></div><section id="desktop-group-editor"><h4>固定名额</h4><p>名额包含本组大号及预留位。各组独立上下号、挂机和收队；空余名额不借给其他组。</p><div class="desktop-inline-form"><label>分组名称<input id="desktop-group-name" maxlength="40"></label><label>固定名额<input id="desktop-group-slots" type="number" min="1" step="1"></label><button id="desktop-group-save" type="button">保存本组</button><button id="desktop-group-add" type="button">新增分组</button><button id="desktop-group-remove" type="button">删除本组</button></div></section><p id="desktop-group-message" role="status" aria-live="polite"></p>';
  document.querySelector('#tab-fleet .desktop-page-heading').after(section);
  let editing, current = new URL(location.href).searchParams.get('group') || 'default', catalog, initial = true, refreshing = false;
  const message = text => { document.querySelector('#desktop-group-message').textContent = text; };
  async function refresh() {
    if (refreshing) return; refreshing = true;
    try {
      catalog = await call('listFleetGroups');
      document.dispatchEvent(new CustomEvent('pokefleet:groups',{detail:{current,groups:catalog.groups,capacity:catalog.capacity}}));
      const c = catalog.capacity;
      document.querySelector('#desktop-group-budget').textContent = c.error || (catalog.enabled ? `此 LPM：已分配 ${c.allocated} / ${c.max} · 保留号 ${c.reserved} · 未分配 ${c.available}` : '当前为单组模式。设置默认组的固定名额后，即可添加更多车头。');
      const allStop=document.getElementById('desktop-group-stop-all');
      allStop.hidden=!catalog.enabled||!catalog.groups.some(g=>busy(g.fleet));
      const list = document.querySelector('#desktop-group-list');
      list.replaceChildren(...catalog.groups.map(group => {
        const row = node('div', null, 'desktop-group-card'); row.dataset.active = String(current === group.id);
        const choose = node('button'); choose.type = 'button'; choose.append(node('strong', group.name), node('span', `${group.slots == null ? '动态名额' : group.slots + ' 个名额'} · ${stateText(group.fleet)}`), node('small', group.fleet?.batch?.leaderDisplay ? '车头 ' + group.fleet.batch.leaderDisplay : current === group.id ? '正在编辑此组配置' : '点击切换此组'));
        choose.addEventListener('click', () => { if (current !== group.id) pfDesktop.call('groups.select', { id: group.id }).catch(error => message(error.message)); });
        const {waiting=0,resumed=0}=group.fleet?.avoidance??{};
        if(waiting || resumed)choose.append(node('small','待补跑 '+waiting+' · 已补位 '+resumed,'avoidance-count'));
        row.append(choose);
        if (busy(group.fleet)) {
          const stop = node('button', '停止本组'); stop.type = 'button'; stop.addEventListener('click', async () => { stop.disabled = true; try { await call('stopFleetGroup', { id: group.id }); await refresh(); } catch (error) { message(error.message); } }); row.append(stop);
        }
        return row;
      }));
      if (initial) { initial = false; editCurrent(); }
      const group = catalog.groups.find(g => g.id === current);
      if (group) { const changed = globalThis.pfDesktopGroupBudget?.slots !== group.slots; globalThis.pfDesktopGroupBudget = { slots: group.slots, id: current }; if (changed) document.querySelector('#fleet-auto-size')?.dispatchEvent(new Event('change', { bubbles: true })); }
      if (current !== 'default') {
        const schedule = document.querySelector('#btn-schedule'); if (schedule) { schedule.disabled = true; schedule.title = '预约在默认组管理；本组使用独立启动和停止'; }
      }
    } finally { refreshing = false; }
  }
  function editCurrent() {
    const group = catalog?.groups.find(g => g.id === current); if (!group) return;
    editing = current; document.querySelector('#desktop-group-name').value = group.name;
    document.querySelector('#desktop-group-slots').value = group.slots ?? catalog.capacity.max ?? 1;
    document.querySelector('#desktop-group-save').textContent = '保存本组';
    document.querySelector('#desktop-group-remove').textContent = current === 'default' ? '恢复单组模式' : '删除本组';
  }
  const action = (id, fn) => document.querySelector(id).addEventListener('click', async e => {
    const button = e.currentTarget; button.disabled = true; message('处理中…');
    try { await fn(); await refresh(); } catch (error) { message(error.message); } finally { button.disabled = false; }
  });
  action('#desktop-group-save', async () => {
    const row = await call('saveFleetGroup', { id: editing, name: document.querySelector('#desktop-group-name').value, manualBudget: true, slots: Number(document.querySelector('#desktop-group-slots').value) });
    message('固定名额已保存'); if (row.id !== current) await pfDesktop.call('groups.select', { id: row.id });
  });
  action('#desktop-group-add', async () => {
    if (!catalog?.enabled) throw new Error('请先保存默认组的固定名额，再添加其他组');
    editing = null;
    document.querySelector('#desktop-group-remove').textContent='取消新建';
    document.querySelector('#desktop-group-name').value = `分组 ${catalog.groups.length + 1}`;
    document.querySelector('#desktop-group-slots').value = Math.max(1, catalog.capacity.available || 1);
    document.querySelector('#desktop-group-save').textContent = '创建分组'; message('填好名称和名额后，点击「创建分组」');
  });
  action('#desktop-group-remove', async () => {
    if(editing===null){editCurrent();message('已取消新建，原分组未变更');return;}
    const group=catalog?.groups.find(g=>g.id===current);
    if(!group||editing!==current)throw Error('请等待读取当前分组');
    const prompt=current==='default'?'恢复单组模式并取消固定名额？':'确认删除分组「'+group.name+'」并释放名额？';
    if(!confirm(prompt)){message('未更改分组');return;}
    await call('removeFleetGroup', { id: current }); await pfDesktop.call('groups.select', { id: 'default' }); initial = true; message('已移除分组设置'); });
  action('#desktop-group-stop-all', async () => {
    if(!confirm('停止当前 LPM 的全部轮换组并收队？本空间内的普通轮换、独立小号和其他分组都会停止，其他 LPM 空间继续运行。')){
      message('已取消，所有组继续运行');return;
    }
    await call('stopAllFleets'); message('此 LPM 的所有组正在分别收队；其他 LPM 继续运行'); });
  document.querySelector('#fleet-auto-size')?.addEventListener('change',()=>{if(!refreshing)void refresh().catch(error=>message(error.message));});
  document.addEventListener('pokefleet:keep-saved',()=>void refresh().catch(error=>message(error.message)));
  void refresh().catch(error => message(error.message)); setInterval(() => refresh().catch(error => message(error.message)), 10000);
  chrome.runtime.onMessage.addListener(msg => { if (msg.evt === 'fleet') void refresh().catch(() => {}); });
}

