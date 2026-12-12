import { independentGroup } from './sparring.js';
import { liveWinnerIds, occupiedIds } from './fleet_avoidance.js';
import * as singleFleet from './fleet.js';
import { createNotifier } from './notify.js';

export const GROUPS_KEY = 'pokefleet_groups_v1';
export const GROUP_OWNER = 'fleet-groups';
export const needsCleanup = f => !!f && f.state !== 'done' && !(f.state === 'stopped' && f.teardownDone === true);
export function refreshDefaultBudget(catalog,max,reserved){
  const normal=catalog.find(g=>g.id==='default');
  if(!normal)return;
  const automatic=normal.autoRemaining===true||(!normal.manualBudget&&(normal.name==='普通轮换'||(normal.autoRemaining==null&&catalog.length===1)));
  if(!automatic)return;
  const other=catalog.filter(g=>g.id!=='default').reduce((sum,g)=>sum+g.slots,0);
  normal.autoRemaining=true;normal.slots=Math.max(0,max-reserved-other);
}
const unique = ids => [...new Set(ids.map(Number))];
const claimedIds = claim => [...(claim?.ownedIds ?? []), ...(claim?.winnerClaim ? [claim.winnerClaim] : [])];
function groupRules(id, cfg, symbiosis) {
  const pages = symbiosis?.pages ?? [{ cfg }];
  return {
    independent: id === independentGroup && pages.every(p => p.cfg.refill?.enabled && p.cfg.refill.independent),
    anchorClaims: unique(pages.flatMap(p => p.cfg.anchorIds ?? [])),
    capacityExclusive: pages.some(p => p.cfg.inventoryStream || p.cfg.capacityCleanup || p.cfg.capacityCandy),
    winnerClaim: cfg.refill?.sparringWinner || null,
  };
}

// Fixed anchors cannot move to the back of a queue. A manual Winner may be
// included in "all accounts", but can never be taken over from an active job.
function conflicts(a, b) {
  const theirs = new Set(claimedIds(b));
  const overlap = claimedIds(a).filter(cid => theirs.has(cid));
  if (!overlap.length) return overlap;
  const normal = a.id === 'default' ? a : b.id === 'default' ? b : null;
  const independent = normal === a ? b : a;
  if (!normal || !independent.independent) return overlap;
  const fixed = new Set([...normal.anchorClaims, ...independent.anchorClaims]);
  const winner = independent.winnerClaim;
  if (winner && (normal.active?.includes(winner) || normal.ownedIds.every(cid => cid === winner || fixed.has(cid)))) {
    fixed.add(winner);
  }
  return overlap.filter(cid => fixed.has(cid));
}
const serial = () => { let tail = Promise.resolve(); return fn => { const next = tail.then(fn); tail = next.catch(() => {}); return next; }; };

/** One coordinator per LPM login. Slots are reservations, never a shared work queue. */
export class FleetGroups {
  constructor(deps) {
    this.deps = deps; this.instances = new Map([['default', singleFleet]]);
    this.catalog = []; this.admissions = new Map(); this.change = serial(); this.focus = serial(); this.sessions = serial();
    this.ready = this.load();
    singleFleet.initFleet(this.wire('default'));
  }
  async load() {
    const saved = (await chrome.storage.local.get(GROUPS_KEY))[GROUPS_KEY];
    if (Array.isArray(saved)) this.catalog = saved;
    for (const group of this.catalog) this.instance(group.id);
  }
  instance(id = 'default') {
    if (!this.instances.has(id)) {
      if (!this.catalog.some(g => g.id === id)) throw new Error('分组不存在，请重新选择');
      const instance = singleFleet.createFleet({ stateKey: `pokefleet_fleet_group_${id}` });
      this.instances.set(id, instance); instance.initFleet(this.wire(id));
    }
    return this.instances.get(id);
  }
  wire(id) {
    const d = this.deps;
    const name = () => this.catalog.find(g => g.id === id)?.name || '默认组';
    const notifier = createNotifier({ suffix: `_group_${id}`, scope: name });
    const scoped = () => this.catalog.length > 0;
    return { ...d,
      log: (level, text) => d.log(level, scoped() ? `【${name()}】${text}` : text),
      emit: payload => d.emit({ ...payload, groupId: id }),
      otherSessionClaims: async () => {
        const claims = [...this.admissions].filter(([key]) => key !== id).map(([, claim]) => claim);
        for (const row of await this.raw()) {
          if (row.id !== id && needsCleanup(row.fleet)) {
            claims.push(row.fleet.group, { winnerClaim: row.fleet.cfg.refill?.sparringWinner });
          }
        }
        return new Set(claims.flatMap(claimedIds).map(Number));
      },
      // Only active jobs own a shared CID. The broader set above is still
      // used for orphan cleanup so an idle sweep never targets a sibling.
      otherLeases: async () => {
        const ids = new Set(), winners = new Set();
        for (const [key, claim] of this.admissions) {
          if (key !== id && claim.winnerClaim) winners.add(claim.winnerClaim);
        }
        for (const row of await this.raw()) {
          if (row.id === id || !needsCleanup(row.fleet)) continue;
          const winner = row.fleet.cfg.refill?.sparringWinner;
          if (winner) winners.add(winner);
          for (const cid of occupiedIds(row.fleet)) ids.add(cid);
        }
        return {ids, winners};
      },
      returnSparringSlots: fleetId => this.returnSparringSlots(id, fleetId),
      prepareGroup: data => data.cfg.refill?.sparringWinner
        ? this.sessions(() => this.prepare(id, data))
        : this.prepare(id, data),
      checkGroupCapacity: async f => {if(!f.group)return;const result=await this.checkCapacity();const current=this.catalog.find(g=>g.id===id);if(current?.autoRemaining)f.group.slots=current.slots;return result;},
      acquireOperation: async args => {
        try { return await d.lock.acquireOperation(scoped() ? { owner: GROUP_OWNER, kind: 'fleetGroups', label: '多车头分组轮换' } : args); }
        catch (err) { this.admissions.delete(id); throw err; }
      },
      renewOperation: owner => d.lock.renewOperation(scoped() ? GROUP_OWNER : owner),
      releaseOperation: async owner => {
        this.admissions.delete(id);
        if (!scoped()) return d.lock.releaseOperation(owner);
        if (!(await this.raw()).some(row => needsCleanup(row.fleet))) return d.lock.releaseOperation(GROUP_OWNER);
      },
      withFocus: fn => this.focus(fn),
      withSession: fn => scoped() ? this.sessions(fn) : fn(),
      pushState: (f, extra) => scoped() ? notifier.pushState(f, extra) : d.pushState?.(f, extra),
      pushSummary: (...args) => scoped() ? notifier.pushMessage('summary', ...args) : d.pushSummary?.(...args),
      resetCard: () => scoped() ? notifier.resetCard() : d.resetCard?.(),
      onCaptureFleetState: f => d.onCaptureFleetState?.(f, { grouped: scoped() }),
      endGroupAdmission: () => this.admissions.delete(id),
      onSettled: state => { d.onSettled?.(state); },
    };
  }
  async raw() {
    await this.ready;
    return Promise.all([...this.instances].map(async ([id, instance]) => ({ id, fleet: await instance.getRawFleet() })));
  }
  async checkCapacity(catalog = this.catalog) {
    await this.deps.restoreToken();
    const snapshot = await this.deps.api.sessionStatus();
    const max = Math.floor(Number(snapshot?.max_sessions));
    if (!Number.isFinite(max) || max < 1) throw new Error('无法读取此 LPM 的实时 Apex 名额，分组尚未启动');
    const protectedIds = [...await this.deps.keep.protectedIds()];
    refreshDefaultBudget(catalog,max,protectedIds.length);
    const allocated = catalog.reduce((sum, group) => sum + group.slots, 0);
    if (allocated + protectedIds.length > max) throw new Error(`固定分组 ${allocated} + 保留号 ${protectedIds.length} 超过此 LPM 的 Apex 上限 ${max}；请先调整名额`);
    return { max, allocated, reserved: protectedIds.length, available: max - allocated - protectedIds.length };
  }
  async prepare(id, { cfg, symbiosis }) {
    await this.ready;
    if (!this.catalog.length) return null;
    return this.change(async () => {
      if (this.admissions.has(id)) throw new Error('本组正在启动，请等待结果');
      const group = this.catalog.find(g => g.id === id);
      if (!group) throw new Error('分组不存在');
      const current = await this.instance(id).getRawFleet();
      if (needsCleanup(current)) throw new Error('本组尚未收干净，请先停止并等待收队完成');
      // Restore a returned reservation only for a new, validated start.
      const next=this.catalog.map(row=>({...row}));
      const reservation=next.find(row=>row.id===id);
      if(reservation.returnedSlots){
        const normal=next.find(row=>row.id==='default');
        const capacity=await this.checkCapacity(next);
        const needed=Math.max(0,reservation.returnedSlots-capacity.available);
        if(needed>normal.slots || needed&&!normal.autoRemaining&&needsCleanup(await this.instance('default').getRawFleet()))
          throw Error('普通组正在使用归还的名额，请先调整本组名额');
        normal.slots-=needed;
        reservation.slots+=reservation.returnedSlots;
        delete reservation.returnedSlots;
        delete reservation.returnedFor;
      }
      await this.checkCapacity(next);
      const retained = await this.deps.keep.protectedIds();
      const pages = symbiosis?.pages ?? [{ cfg }];
      for (const page of pages) {
        const c = page.cfg;
        const room = reservation.slots - c.anchorIds.filter(cid => !retained.has(cid)).length - c.reserve;
        if (room < 1) throw new Error(`「${page.name || group.name}」的大号和预留占满了本组 ${group.slots} 个名额`);
        if (!c.refill?.enabled && !c.autoBatchSize && c.batchSize > room) throw new Error(`「${page.name || group.name}」每批 ${c.batchSize} 超过本组可用 ${room}；请调小批量或启用智能批量`);
      }
      const ownedIds = unique(pages.flatMap(p => [...p.cfg.poolIds, ...p.cfg.anchorIds]));
      // Snapshot reservations before awaiting state: a save can replace a reservation
      // with its checkpoint while the read is in flight. Never miss both.
      const pendingClaims = [...this.admissions].filter(([other]) => other !== id).map(([, claim]) => claim);
      const claims = [...(await this.raw()).filter(row => row.id !== id && needsCleanup(row.fleet))
        .map(row => ({ id: row.id, ...row.fleet.group, ...groupRules(row.id, row.fleet.cfg, row.fleet.symbiosis),
          active: occupiedIds(row.fleet) })), ...pendingClaims];
      const claim = { id, name: group.name, slots: reservation.slots, ownedIds, ...groupRules(id, cfg, symbiosis) };
      if ((claim.capacityExclusive && claims.length) || claims.some(other => other.capacityExclusive)) throw new Error('仓库采集或容量整理为独立任务，请等待其他组完成收队后再启动');
      for (const other of claims) {
        if (!other.ownedIds) throw new Error('旧单组轮换尚未完成收队，请先停止旧轮换再启用分组');
        const overlap = conflicts(claim, other);
        if (overlap.length) throw new Error(`账号池或大号与「${other.name || other.id}」重叠（CID ${overlap.slice(0, 8).join('、')}）；各组必须使用不同账号`);
      }
      // A manual Winner may exist before the independent group is started.
      // An anchor cannot be deferred and its startup normally stops old tasks.
      if (claim.anchorClaims.length || claim.capacityExclusive) {
        const winners = liveWinnerIds(await this.deps.api.listTasks());
        const cid = winners.find(id => claim.capacityExclusive || claim.anchorClaims.includes(id));
        if (cid) throw new Error(`对战大号 Winner（CID ${cid}）仍在运行，请先结束对战或更换固定大号`);
      }
      if(group.returnedSlots){
        await chrome.storage.local.set({[GROUPS_KEY]:next});
        this.catalog=next;
      }
      this.admissions.set(id, claim); return claim;
    });
  }
  async returnSparringSlots(id,fleetId){
    if(id!==independentGroup)throw Error('只有独立对战组可以归还对战名额');
    return this.change(async()=>{
      const current=await this.instance(id).getRawFleet();
      if(current?.id!==fleetId||current.phase!=='refill'||!current.cfg.refill.releasePair||needsCleanup(current)===false||current.state==='stopped')
        throw Error('轮换状态已变化，未调整分组名额');
      const next=this.catalog.map(row=>({...row}));
      const group=next.find(row=>row.id===id);
      if(group.returnedFor===fleetId)return group.slots;
      group.returnedSlots=Math.min(group.slots,2);
      group.returnedFor=fleetId;
      group.slots-=group.returnedSlots;
      next.find(row=>row.id==='default').slots+=group.returnedSlots;
      await chrome.storage.local.set({[GROUPS_KEY]:next});
      this.catalog=next;
      return group.slots;
    });
  }
  async save({ id, name, slots, autoRemaining = false, manualBudget = false }) {
    await this.ready;
    return this.change(async () => {
      if (!id) id = `g_${crypto.randomUUID().replaceAll('-', '')}`;
      if (!/^g_[a-f0-9]{32}$/.test(id) && id !== 'default') throw new Error('无效分组');
      name = String(name || '分组').trim().slice(0, 40);
      slots = Number(slots);
      if (!Number.isInteger(slots) || slots < 1) throw new Error('固定名额必须是正整数');
      if (!this.catalog.length && id !== 'default') throw new Error('请先给默认组设置固定名额，再添加其他组');
      if (this.admissions.has(id) || needsCleanup(await this.instanceIfExists(id)?.getRawFleet())) throw new Error('请先停止本组并完成收队后修改');
      const next = this.catalog.some(g => g.id === id) ? this.catalog.map(g => g.id === id ? { id, name, slots, autoRemaining, manualBudget } : g) : [...this.catalog, { id, name, slots, autoRemaining, manualBudget }];
      await this.checkCapacity(next);
      await chrome.storage.local.set({ [GROUPS_KEY]: next }); this.catalog = next; this.instance(id);
      return { id };
    });
  }
  instanceIfExists(id) { return this.instances.get(id); }
  async remove(id) {
    await this.ready;
    return this.change(async () => {
      if (this.admissions.has(id) || needsCleanup(await this.instance(id).getRawFleet())) throw new Error('本组仍在运行或收队，不能删除');
      if (id === 'default' && this.catalog.length > 1) throw new Error('请先删除其他分组，再恢复单组模式');
      const independent=id==='g_00000000000000000000000000000094';
      const released=independent?(this.catalog.find(g=>g.id===id)?.slots??0):0;
      const next = this.catalog.filter(g => g.id !== id).map(g=>independent&&g.id==='default'?{...g,slots:g.slots+released}:g);
      await chrome.storage.local.set({ [GROUPS_KEY]: next }); this.catalog = next;
      if (id !== 'default') {
        const instance = this.instance(id);
        await chrome.alarms.clear(instance.FLEET_ALARM); await chrome.alarms.clear(instance.FLEET_WATCHDOG_ALARM);
        await chrome.storage.local.remove(independent?[`pokefleet_fleet_group_${id}`]:[`pokefleet_fleet_group_${id}`, `pokefleet_fleet_form_group_${id}`, `pokefleet_symbiosis_pages_v1_group_${id}`]);
        this.instances.delete(id);
      }
      return { removed: true };
    });
  }
  async list() {
    const rows = await this.raw();
    const capacity = this.deps.api.hasToken === false ? { error: '请先登录此 LPM，再分配固定名额' } : await this.checkCapacity().catch(error => ({ error: error.message }));
    return { enabled: !!this.catalog.length, capacity,
      groups: (this.catalog.length ? this.catalog : [{ id: 'default', name: '默认组', slots: null }]).map(g => ({ ...g, fleet: this.instance(g.id).publicFleet(rows.find(row => row.id === g.id)?.fleet) })) };
  }
  async start(id, cfg) {
    await this.ready;
    return this.instance(id).startFleet(cfg);
  }
  async resume(id, options = {}) { await this.ready; await this.checkCapacity(); return this.instance(id).resumeFleet(options); }
  async stop(id, options = { waitForCleanup: false }) { await this.ready; return this.instance(id).stopFleet(options); }
  async stopAll() { await this.ready; return Promise.all([...this.instances.keys()].map(id => this.stop(id))); }
  async anchors() { await this.ready; return unique((await Promise.all([...this.instances.values()].map(f => f.listAnchorIds()))).flat()); }
  async recover() {
    await this.ready;
    if (this.catalog.length && (await this.raw()).some(row => needsCleanup(row.fleet))) await this.deps.lock.acquireOperation({ owner: GROUP_OWNER, kind: 'fleetGroups', label: '多车头分组恢复' });
    await Promise.all([...this.instances.values()].map(f => f.rehydrateFleet()));
  }
  async resumeAuth() {
    for (const row of await this.raw()) if (row.fleet?.state === 'error' && row.fleet.authHalt) await this.resume(row.id);
  }
  async alarm(name) {
    await this.ready;
    for (const f of this.instances.values()) {
      if (name === f.FLEET_WATCHDOG_ALARM) { await f.rehydrateFleet(); return true; }
      if (name === f.FLEET_ALARM) { await f.advanceFleet().catch(e => f.handleFleetError(e)); return true; }
    }
    return false;
  }
}

