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
      if (err?.transport === true || err?.status === 0) return { kind: 'network', retryable: true, infra: true, reasonLabel: '网络/连接失败', message: String(err?.message) };
      if (err?.status === 401 || err?.status === 403) return { kind: 'auth', retryable: false, reasonLabel: '登录态失效', message: String(err?.message), auth: true };
      return { kind: 'unknown', retryable: true, reasonLabel: '未知错误', message: String(err?.message ?? err) };
    },
    startHeartbeat: () => null,
    stopHeartbeat: () => {},
    pushState: () => {}, pushSummary: () => {}, resetCard: () => {},
  };
}


async function reset(){store.clear();alarms.clear();}
const creds=Array.from({length:60},(_,i)=>({id:100+i,label:String(i),auth_username:`u${i}`}));
function baseCfg(o={}){return{anchorIds:[],anchorPlans:[],poolIds:creds.map(c=>c.id),loops:1,batchSize:20,
 autoBatchSize:false,reserve:0,tether:true,onboardEnabled:false,taskTypes:['raider'],configSource:'server',
 activateConcurrency:4,quarantineAfter:3,skipCooldownMs:0,soakMs:60000,earlyExit:true,batchGapMs:0,
 presetIds:{},dispatchGroupSize:0,dispatchGapMs:0,taskGapMs:0,stampAuto:false,stampScope:'rewarded',
 stampRallyId:'',stampCatchOnlyShiny:false,strictBatch:false,batchAttempts:3,tetherAttempts:3,
 taskAttempts:3,cleanupAttempts:3,anchorTaskTypes:[],anchorConfigSource:'inherit',anchorPresetIds:{},
 coordEnabled:false,coordPoints:[],coordMode:'tour',coordCursor:0,coordScan:true,coordDwellMs:10000,
 coordOrder:'by_account',windowEnabled:false,windows:[],windowMode:'only',
 leaderPlanEnabled:false,leaderTaskTypes:[],leaderConfigSource:'inherit',leaderPresetIds:{},
 soloEnabled:false,soloIds:[],soloCount:0,soloTaskTypes:[],soloConfigSource:'inherit',soloPresetIds:{},
 ...o};}
function baseFleet(o={}){return{id:'fx',state:'running',phase:'connect',
 batch:{ids:[],activated:[],leaderId:null,tethered:[],taskIds:[],dispatchedIds:[],stampDone:[],
   onboarded:[],stampOwners:{},soloIds:[],coordDone:0,failureReason:''},
 loop:0,cursor:0,batchNo:0,deferred:[],soakUntil:null,quarantine:{},
 stats:{batches:0,loopsDone:0,tasksStarted:0,accountsRun:0,failed:0,quarantined:0},
 teardownDone:false,authHalt:false,message:'',forcedBatchIds:[],batchAttempt:1,cleanupAttempt:0,
 batchFailure:null,...o,cfg:baseCfg(o.cfg??{})};}
const C=Number(process.argv[2]||1);
async function runTo(phase,max=6){for(let i=0;i<max;i++){await fleet.advanceFleet();
  const f=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet; if(f.phase===phase)return f;}
  return (await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;}

if(C===1){
  console.log('\n【S】小号互动：20 号 = 1 独立 + 19（1 车头 + 18 跟随）');
  await reset();
  const api=new FakeApi({credentials:creds,maxSessions:25});
  const logs=[];fleet.initFleet(makeDeps(api,logs));
  const ids=Array.from({length:20},(_,i)=>100+i);
  const SOLO=100;
  await chrome.storage.local.set({pokefleet_fleet:baseFleet({phase:'connect',
    cfg:{poolIds:ids,batchSize:20,tether:true,soloEnabled:true,soloIds:[SOLO],
         soloTaskTypes:['collector'],taskTypes:['raider']}})});
  const f=await runTo('soak');
  console.log('   车头:',f.batch.leaderId,' 独立:',JSON.stringify(f.batch.soloIds));
  check('独立小号不是车头', f.batch.leaderId!==SOLO, `车头是 ${f.batch.leaderId}`);
  check('车头来自其余 19 个', ids.includes(f.batch.leaderId)&&f.batch.leaderId!==SOLO);
  check('独立小号被正确识别', (f.batch.soloIds??[]).includes(SOLO));
  const tethered=new Set(f.batch.tethered??[]);
  check('独立小号没有被编队', !tethered.has(SOLO));
  check('其余 18 个都跟随了车头', tethered.size===18, `实际 ${tethered.size}`);
  check('独立小号的 tethered_to 为空', !api.sessions.get(SOLO)?.tethered_to);
  const byCred={}; for(const t of api.tasks){(byCred[t.credential_id]??=[]).push(t.type);}
  console.log('   派发:',JSON.stringify(byCred));
  check('独立小号跑自己的 collector', JSON.stringify(byCred[SOLO])===JSON.stringify(['collector']));
  check('车头跑通用的 raider', JSON.stringify(byCred[f.batch.leaderId])===JSON.stringify(['raider']));
  const order=api.tasks.map(t=>t.credential_id);
  check('独立小号最后启动', order[order.length-1]===SOLO, `顺序 ${order.join(',')}`);
  check('日志说明了小号互动模式', logs.some(l=>/小号互动模式/.test(l)));
}

if(C===2){
  console.log('\n【T】soloCount：不指定 ID，自动取前 N 个');
  await reset();
  const api=new FakeApi({credentials:creds,maxSessions:25});
  const logs=[];fleet.initFleet(makeDeps(api,logs));
  const ids=Array.from({length:10},(_,i)=>200+i);
  await chrome.storage.local.set({pokefleet_fleet:baseFleet({phase:'connect',
    cfg:{poolIds:ids,batchSize:10,tether:true,soloEnabled:true,soloCount:2,
         soloTaskTypes:['incubator'],taskTypes:['raider']}})});
  const f=await runTo('soak');
  console.log('   独立:',JSON.stringify(f.batch.soloIds),' 车头:',f.batch.leaderId);
  check('自动取到 2 个独立小号', (f.batch.soloIds??[]).length===2);
  check('车头不在独立小号里', !(f.batch.soloIds??[]).includes(f.batch.leaderId));
  check('跟随数 = 10 - 2 - 1 = 7', (f.batch.tethered??[]).length===7, `实际 ${(f.batch.tethered??[]).length}`);
  const byCred={}; for(const t of api.tasks){(byCred[t.credential_id]??=[]).push(t.type);}
  check('两个独立小号都跑 incubator',
    (f.batch.soloIds??[]).every(id=>JSON.stringify(byCred[id])===JSON.stringify(['incubator'])),
    JSON.stringify(byCred));
}

if(C===3){
  console.log('\n【U】不开独立小号时，行为与旧版完全一致');
  await reset();
  const api=new FakeApi({credentials:creds,maxSessions:25});
  const logs=[];fleet.initFleet(makeDeps(api,logs));
  const ids=Array.from({length:5},(_,i)=>300+i);
  await chrome.storage.local.set({pokefleet_fleet:baseFleet({phase:'connect',
    cfg:{poolIds:ids,batchSize:5,tether:true,soloEnabled:false}})});
  const f=await runTo('soak');
  check('没有独立小号', (f.batch.soloIds??[]).length===0);
  check('车头正常选出', f.batch.leaderId!=null);
  check('4 个全部跟随', (f.batch.tethered??[]).length===4, `实际 ${(f.batch.tethered??[]).length}`);
  const byCred={}; for(const t of api.tasks){(byCred[t.credential_id]??=[]).push(t.type);}
  check('只有车头拿到任务（车头模式）', Object.keys(byCred).length===1, JSON.stringify(byCred));
}
console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail?1:0);
