/**
 * 离线仿真：用假的 chrome.* 与假服务端跑一遍轮换，验证几处关键修复。
 * 不需要浏览器、不需要真账号。
 */
import { fileURLToPath } from 'url';
import path from 'path';

const store = new Map();
const alarms = new Map();

globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        const ks = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of ks) if (store.has(k)) out[k] = JSON.parse(JSON.stringify(store.get(k)));
        return out;
      },
      async set(obj) { for (const [k, v] of Object.entries(obj)) store.set(k, JSON.parse(JSON.stringify(v))); },
      async remove(keys) { for (const k of (Array.isArray(keys) ? keys : [keys])) store.delete(k); },
    },
  },
  alarms: {
    async create(name, opts) { alarms.set(name, opts); },
    async get(name) { return alarms.get(name) ?? null; },
    async clear(name) { alarms.delete(name); },
    async getAll() { return [...alarms.entries()].map(([name, o]) => ({ name, ...o })); },
    onAlarm: { addListener() {} },
  },
  runtime: { sendMessage: async () => {}, getPlatformInfo: async () => ({}), onMessage: { addListener() {} }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
  tabs: { query: async () => [], sendMessage: async () => ({}) },
};

const dir = path.dirname(fileURLToPath(import.meta.url));
const fleet = await import(new URL('../extension/lib/fleet.js', import.meta.url).href);
const keep = await import(new URL('../extension/lib/keep.js', import.meta.url).href);
const { ApiError } = await import(new URL('../extension/lib/api.js', import.meta.url).href);

// ——— 假服务端 ———
class FakeApi {
  constructor(opts = {}) {
    this.maxSessions = opts.maxSessions ?? 20;
    this.sessions = new Map();       // id -> {credential_id, status, tethered_to}
    this.tasks = [];                 // {id, credential_id, type, status}
    this.nextTaskId = 1000;
    this.credentials = opts.credentials ?? [];
    this.netDown = opts.netDown ?? false;
    // 这些号的任务"停不下来"，模拟 raider 结算慢
    this.stubbornUntil = opts.stubbornUntil ?? new Map();
    this.calls = { activate: 0, deactivate: 0, stopTask: 0, deactivateAll: 0 };
    this.log = [];
  }
  #net() {
    if (this.netDown) {
      const e = new ApiError('网络错误: Failed to fetch', { status: 0, code: 'NETWORK' });
      e.transport = true;
      throw e;
    }
  }
  async listCredentials() { this.#net(); return this.credentials; }
  async sessionStatus() {
    this.#net();
    return { max_sessions: this.maxSessions, focused_credential_id: null, sessions: [...this.sessions.values()] };
  }
  async activate(id) {
    this.#net();
    this.calls.activate++;
    if (this.sessions.size >= this.maxSessions && !this.sessions.has(id)) {
      throw new ApiError('An internal error occurred', { status: 500 });
    }
    this.sessions.set(id, { credential_id: id, status: 'online', tethered_to: null });
    return { ok: true };
  }
  async deactivate(id) {
    this.#net();
    if (id == null) { this.calls.deactivateAll++; this.sessions.clear(); return { ok: true }; }
    this.calls.deactivate++;
    const active = this.tasks.some((t) => t.credential_id === id && !['completed', 'stopped', 'failed'].includes(t.status));
    if (active) throw new ApiError('automation still active', { status: 409, code: 'automation_active' });
    this.sessions.delete(id);
    return { ok: true };
  }
  async tether(l, f) { this.#net(); const s = this.sessions.get(f); if (s) s.tethered_to = l; return { ok: true }; }
  async untether(f) { this.#net(); const s = this.sessions.get(f); if (s) s.tethered_to = null; return { ok: true }; }
  async listTasks() {
    this.#net();
    // 到点的顽固任务自动落终态
    for (const t of this.tasks) {
      if (t.status === 'stopping') {
        const until = this.stubbornUntil.get(t.credential_id) ?? 0;
        if (Date.now() >= until) t.status = 'stopped';
      }
    }
    return this.tasks.slice(-200);
  }
  async stopTask(tid) {
    this.#net();
    this.calls.stopTask++;
    const t = this.tasks.find((x) => x.id === tid);
    if (!t) return { ok: true };
    const until = this.stubbornUntil.get(t.credential_id) ?? 0;
    t.status = Date.now() < until ? 'stopping' : 'stopped';   // ← 中间态，正是旧代码判定不出来的
    return { ok: true };
  }
  async createTask(cid, type, cfg) {
    this.#net();
    if (!this.sessions.has(cid)) throw new ApiError('no active game session for credential', { status: 409, code: 'TASK_ERROR' });
    const t = { id: this.nextTaskId++, credential_id: cid, type, status: 'running', config: cfg ?? null };
    this.tasks.push(t);
    return t;
  }
  async createTaskEnsured(cid, type, cfg) { return this.createTask(cid, type, cfg); }
  async listConfigs() { this.#net(); return [{ task_type: 'raider' }, { task_type: 'routing' }, { task_type: 'collector' }, { task_type: 'incubator' }, { task_type: 'max_battler' }]; }
  async getPlayer(cid) { this.#net(); return { name: `p${cid}`, team: 1 }; }
  async onboard() { return { team: 1, codename_set: true }; }
  async listStampRallies() { return []; }
  async focus() { return { ok: true }; }
}

// ——— 测试脚手架 ———
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${detail}`); }
}

function makeDeps(api, logs) {
  return {
    api,
    log: async (lvl, txt) => { logs.push(`[${lvl}] ${txt}`); },
    emit: () => {},
    restoreToken: async () => {},
    classifyFailure: (err) => {
      if (err?.kept === true) return { kind: 'kept', retryable: false, reasonLabel: '保留账号已保护', message: String(err?.message), protectedAcct: true };
      if (err?.transport === true || err?.status === 0) return { kind: 'network', retryable: true, infra: true, temporary: true, reasonLabel: '网络/连接失败', message: String(err?.message) };
      if (Number(err?.status) >= 500) return { kind: 'service', retryable: true, infra: true, temporary: true, reasonLabel: '站点更新或服务暂不可用', message: String(err?.message) };
      if (err?.status === 401 || err?.status === 403) return { kind: 'auth', retryable: false, reasonLabel: '登录态失效', message: String(err?.message), auth: true };
      return { kind: 'unknown', retryable: true, reasonLabel: '未知错误', message: String(err?.message ?? err) };
    },
    startHeartbeat: () => null,
    stopHeartbeat: () => {},
    pushState: () => {}, pushSummary: () => {}, resetCard: () => {},
  };
}


async function reset(){store.clear();alarms.clear();}
const creds=Array.from({length:20},(_,i)=>({id:100+i,label:String(i),auth_username:`u${i}`}));
const L=await import('../extension/lib/operation_lock.js');
function baseCfg(o={}){return{anchorIds:[],anchorPlans:[],poolIds:[100,101],loops:1,batchSize:2,
 autoBatchSize:false,reserve:0,tether:false,onboardEnabled:false,taskTypes:['raider'],configSource:'server',
 activateConcurrency:4,quarantineAfter:99,skipCooldownMs:0,soakMs:1,earlyExit:true,batchGapMs:0,
 presetIds:{},dispatchGroupSize:0,dispatchGapMs:0,taskGapMs:0,stampAuto:false,stampScope:'rewarded',
 stampRallyId:'',stampCatchOnlyShiny:false,strictBatch:false,batchAttempts:2,tetherAttempts:2,
 taskAttempts:2,cleanupAttempts:2,anchorTaskTypes:[],anchorConfigSource:'inherit',anchorPresetIds:{},
 coordEnabled:false,coordPoints:[],coordMode:'tour',coordCursor:0,coordScan:true,coordDwellMs:10,
 coordOrder:'by_account',windowEnabled:false,windows:[],windowMode:'only',
 leaderPlanEnabled:false,leaderTaskTypes:[],leaderConfigSource:'inherit',leaderPresetIds:{},
 soloEnabled:false,soloIds:[],soloCount:0,soloTaskTypes:[],soloConfigSource:'inherit',
 soloPresetIds:{},soloBundleConfigs:{},onBatchFailure:'halt',presetPageId:'',...o};}
let settled=[];
function mkDeps(api,logs){
  const d=makeDeps(api,logs);
  d.acquireOperation=(o)=>L.acquireOperation(o);
  d.releaseOperation=(o)=>L.releaseOperation(o);
  d.onSettled=(st)=>settled.push(st);
  return d;
}
const C=Number(process.argv[2]||1);

if(C===1){
  console.log('\n【AN】终态时锁有没有被释放（排队预约能不能接上）');
  await reset(); settled=[];
  const api=new FakeApi({credentials:creds,maxSessions:20});
  fleet.initFleet(mkDeps(api,[]));
  await fleet.startFleet(baseCfg());
  check('启动后持有 session 锁', !!(await L.currentOperation('session')));
  for(let i=0;i<20;i++){
    await fleet.advanceFleet();
    const f=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
    if(f.state==='done'||f.state==='error')break;
    for(const t of api.tasks) t.status='completed';
    await new Promise(r=>setTimeout(r,3));
  }
  check('★ onSettled 被触发了', settled.length>0, JSON.stringify(settled));
  check('done 之后锁已释放', (await L.currentOperation('session'))===null);
}

if(C===2){
  console.log('\n【AO】error 终态：锁会不会漏放（老 bug）');
  await reset(); settled=[];
  const api=new FakeApi({credentials:creds,maxSessions:20});
  fleet.initFleet(mkDeps(api,[]));
  await fleet.startFleet(baseCfg());
  await fleet.handleFleetError(new Error('模拟：批次失败停摆'));
  const lock=await L.currentOperation('session');
  check('★ onSettled 在 error 时也被触发', settled.includes('error'), JSON.stringify(settled));
  check('★ error 之后锁也要释放', lock===null, `锁还被 ${lock?.owner} 持有`);
}

if(C===3){
  console.log('\n【AP】认证失效停摆：锁必须保留');
  await reset(); settled=[];
  const api=new FakeApi({credentials:creds,maxSessions:20});
  const d=mkDeps(api,[]);
  d.classifyFailure=(e)=> (e?.auth||/401/.test(String(e?.message)))
    ? {kind:'auth',reasonLabel:'登录态失效',message:String(e?.message),auth:true}
    : {kind:'unknown',retryable:true,reasonLabel:'未知错误',message:String(e?.message)};
  fleet.initFleet(d);
  await fleet.startFleet(baseCfg());
  const e=new Error('401 Unauthorized'); e.auth=true;
  await fleet.handleFleetError(e);
  const f=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
  check('标记为 authHalt', f.authHalt===true);
  check('★ 认证失效时锁保留', (await L.currentOperation('session'))!==null);
  check('★ 认证失效时也发终态通知', settled.includes('error'));
}

if(C===4){
  console.log('\n【AQ】error 之后能不能正常起新轮换（老 bug 的实际影响）');
  await reset(); settled=[];
  const api=new FakeApi({credentials:creds,maxSessions:20});
  fleet.initFleet(mkDeps(api,[]));
  await fleet.startFleet(baseCfg());
  await fleet.handleFleetError(new Error('模拟：批次失败停摆'));
  let ok=true,msg='';
  try { await fleet.startFleet(baseCfg({poolIds:[102,103]})); }
  catch(err){ ok=false; msg=err.message; }
  check('★ 轮换出错后能起新的轮换', ok, msg+' ← 老问题：锁不放，之后什么都起不来');
}

if(C===5){
  console.log('\n【AR】站点更新/503：保留断点并自动重试');
  await reset(); settled=[];
  const api=new FakeApi({credentials:creds,maxSessions:20});
  fleet.initFleet(mkDeps(api,[]));
  await fleet.startFleet(baseCfg());
  const before=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
  await fleet.handleFleetError(new ApiError('Service Unavailable', {status:503,code:'SERVICE_UNAVAILABLE'}));
  const after=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
  check('★ 503 不进入永久 error', after.state==='waiting', JSON.stringify(after));
  check('★ 标记站点维护等待', after.maintenanceHalt===true && after.serviceRetryAttempt===1);
  check('★ phase/cursor/当前批次保持不变',
    after.phase===before.phase && after.cursor===before.cursor
      && JSON.stringify(after.batch)===JSON.stringify(before.batch));
  check('★ 已安排自动恢复 alarm', !!(await chrome.alarms.get(fleet.FLEET_ALARM)));
  check('★ 等待期间 session 锁仍保留', (await L.currentOperation('session'))!==null);
}
console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail?1:0);
