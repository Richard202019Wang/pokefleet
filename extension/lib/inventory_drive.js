import { getAccounts, getAccountSnapshot, replaceAccountSnapshot } from './inventory_db.js';
import { validateInventoryBackup } from './inventory_backup_format.js';

const SETTINGS = 'pokefleet_drive_settings_v1';
const JOB = 'pokefleet_drive_job_v1';
const TOKEN = 'pokefleet_drive_token_v1';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_ALARM = 'pokefleet_inventory_drive';
let running = false;
let starting = false;
const config = async () => (await chrome.storage.local.get(SETTINGS))[SETTINGS] ?? {};
const readJob = async () => (await chrome.storage.local.get(JOB))[JOB] ?? null;
const writeJob = async (job) => chrome.storage.local.set({ [JOB]: job });

export async function driveStatus() {
  const cfg = await config();
  const cached = (await chrome.storage.session.get(TOKEN))[TOKEN];
  const currentJob = await readJob();
  const job = currentJob ? { ...currentJob, total: currentJob.total ?? currentJob.entries?.length ?? 0 } : null;
  if (job) delete job.entries;
  return { clientId: cfg.clientId ?? '', auto: !!cfg.auto,
    redirectUrl: chrome.identity.getRedirectURL('drive'),
    authorized: !!cached && cached.expiresAt > Date.now(), job };
}

export async function saveDriveSettings({ clientId, auto }) {
  if (running || starting || (await readJob())?.state === 'running') throw new Error('备份/恢复进行中，请完成或暂停后再配置');
  const id = String(clientId ?? '').trim();
  if (id && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error('请输入 Google OAuth 客户端 ID，不需要客户端密钥');
  const old = await config();
  if (old.clientId !== id) {
    await chrome.storage.session.remove(TOKEN);
    await chrome.storage.local.remove(JOB);
  }
  await chrome.storage.local.set({ [SETTINGS]: { clientId: id, auto: !!auto } });
  await restoreDriveAlarm();
  return driveStatus();
}

export async function authorizeDrive(interactive = true) {
  if (interactive && (running || starting || (await readJob())?.state === 'running'))
    throw new Error('备份/恢复正在进行，请完成后再切换授权');
  const cfg = await config();
  if (!cfg.clientId) throw new Error('请先配置 Google OAuth 客户端 ID，参见安装包内 Google Drive 设置说明');
  const cached = (await chrome.storage.session.get(TOKEN))[TOKEN];
  if (!interactive && cached?.clientId === cfg.clientId && cached.expiresAt > Date.now() + 60000) return cached.token;
  const state = crypto.randomUUID();
  const redirect = chrome.identity.getRedirectURL('drive');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirect,
    response_type: 'token', scope: SCOPE, state,
    ...(interactive ? { prompt: 'consent' } : { prompt: 'none' }) }).toString();
  let returned;
  try { returned = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive }); }
  catch { throw new Error('Google Drive 需要授权，请点击“连接 Google Drive”；库存与轮换不受影响'); }
  if (!returned || !returned.startsWith(redirect + '#')) throw new Error('Google 授权返回地址不正确');
  const params = new URLSearchParams(new URL(returned).hash.slice(1));
  if (params.get('state') !== state || !params.get('access_token') || params.get('error')) throw new Error('Google 授权未完成');
  if (!params.get('scope')?.split(' ').includes(SCOPE)) throw new Error('未授予应用备份目录权限');
  const expires = Number(params.get('expires_in'));
  if (!Number.isFinite(expires) || expires <= 0) throw new Error('Google 授权有效期无效');
  const token = params.get('access_token');
  await chrome.storage.session.set({ [TOKEN]: { token, clientId: cfg.clientId, expiresAt: Date.now() + expires * 1000 } });
  return token;
}

async function request(url, options = {}) {
  const token = await authorizeDrive(false);
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(25000),
    headers: { ...options.headers, Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    if (response.status === 401) await chrome.storage.session.remove(TOKEN);
    throw new Error(`Google Drive HTTP ${response.status}${response.status === 401 || response.status === 403 ? '：请检查授权、Drive API 是否启用和网盘空间' : '：稍后重试'}`);
  }
  return response;
}

async function listFiles(exactName = '') {
  const files = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1000',
      q: exactName ? `trashed = false and name = '${exactName}'` : "trashed = false and name contains 'pokefleet-account-'",
      fields: 'nextPageToken,files(id,name,appProperties)', ...(pageToken ? { pageToken } : {}) });
    const page = await (await request(`${API}/files?${query}`)).json();
    files.push(...(page.files ?? []).filter((f) => /^pokefleet-account-\d+\.json$/.test(f.name)));
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return files;
}

async function upload(snapshot, previous) {
  validateInventoryBackup(snapshot);
  // A worker can stop after Google accepted a create but before local cursor persistence.
  // Reconcile uncertain creates by name before creating another file.
  if (!previous) previous = (await listFiles(`pokefleet-account-${snapshot.account.credentialId}.json`)).filter((f) => f.name === `pokefleet-account-${snapshot.account.credentialId}.json`)
    .sort((a, b) => Number(b.appProperties?.capturedAt || 0) - Number(a.appProperties?.capturedAt || 0))[0];
  const capturedAt = Number(snapshot.account.capturedAt);
  // Cloud is a backup, never overwrite a newer successful cloud copy with an old local copy.
  if (previous && Number(previous.appProperties?.capturedAt) >= capturedAt) return false;
  const metadata = { name: `pokefleet-account-${snapshot.account.credentialId}.json`,
    mimeType: 'application/json', appProperties: { capturedAt: String(capturedAt), format: 'pokefleet-inventory' },
    ...(!previous ? { parents: ['appDataFolder'] } : {}) };
  const boundary = `pf_${crypto.randomUUID()}`;
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(snapshot)}\r\n--${boundary}--\r\n`;
  await request(`https://www.googleapis.com/upload/drive/v3/files${previous ? '/' + encodeURIComponent(previous.id) : ''}?uploadType=multipart`,
    { method: previous ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  return true;
}

async function latestByName() {
    const files = await listFiles();
    const byName = new Map();
    for (const file of files) {
      if (!byName.has(file.name) || Number(file.appProperties?.capturedAt || 0) > Number(byName.get(file.name).appProperties?.capturedAt || 0)) byName.set(file.name, file);
    }
    return byName;
}
export async function previewDriveRestore(){
 await authorizeDrive(false);
 const [byName,accounts]=await Promise.all([latestByName(),getAccounts()]);
 const local=new Map(accounts.map(a=>[String(a.credentialId),a]));
 const plan={added:0,updated:0,skipped:0,unknown:0};
 for(const entry of byName.values()){
   const cid=/^pokefleet-account-(\d+)\.json$/.exec(entry.name)?.[1],at=Number(entry.appProperties?.capturedAt);
   if(!cid||!Number.isFinite(at)||at<=0){plan.unknown++;continue;}
   const prior=local.get(cid);
   if(!prior)plan.added++;else if(at>Number(prior.capturedAt))plan.updated++;
   else plan.skipped++;
 }
 return plan;
}
export async function startDriveJob(mode) {
  if (!['backup', 'restore'].includes(mode)) throw new Error('未知备份操作');
  if (starting || running || (await readJob())?.state === 'running') throw new Error('已有备份/恢复正在进行');
  starting = true;
  try {
    await authorizeDrive(false);
    // Enumerate fresh remote metadata after every authorization; never reuse another user's file IDs.
    const byName=await latestByName();
    const entries = mode === 'restore' ? [...byName.values()]
      : (await getAccounts()).map((account) => ({ credentialId: account.credentialId, capturedAt: account.capturedAt, previous: byName.get(`pokefleet-account-${account.credentialId}.json`) }))
        .filter((entry) => entry.credentialId && (!entry.previous || Number(entry.previous.appProperties?.capturedAt || 0) < Number(entry.capturedAt)));
    const job = { mode, state: 'running', entries, cursor: 0, saved: 0, skipped: 0, failed: 0, error: '', startedAt: Date.now() };
    await writeJob(job);
    await chrome.alarms.create(DRIVE_ALARM, { when: Date.now() + 500, periodInMinutes: 5 });
  } finally { starting = false; }
  void processDriveJob();
  return driveStatus();
}

export async function resumeDriveJob() {
  const old = await readJob();
  if (!old || old.state !== 'paused') throw new Error('没有暂停的备份任务');
  // Re-enumerate to support switching Google accounts and remote changes safely.
  return startDriveJob(old.mode);
}

export async function processDriveJob() {
  if (running || starting) return;
  running = true;
  let job;
  try {
    job = await readJob();
    if (job?.state !== 'running') return;
    // Bound each worker turn and persist progress after every account.
    for (let n = 0; n < 5 && job.cursor < job.entries.length; n++) {
      const entry = job.entries[job.cursor];
      if (job.mode === 'backup') {
        const snapshot = await getAccountSnapshot(entry.credentialId);
        if (snapshot && await upload(snapshot, entry.previous)) job.saved++; else job.skipped++;
      } else {
        const response = await request(`${API}/files/${encodeURIComponent(entry.id)}?alt=media`);
        try {
          const snapshot = await response.json();
          validateInventoryBackup(snapshot);
          if (entry.name !== `pokefleet-account-${snapshot.account.credentialId}.json`) throw new Error('备份名称与账号不符');
          if (await replaceAccountSnapshot(snapshot, { onlyNewer: true })) job.saved++; else job.skipped++;
        } catch (error) { job.failed++; job.error = `已跳过无效备份：${error.message}`; }
      }
      job.cursor++;
      await writeJob(job);
    }
    if (job.cursor >= job.entries.length) {
      job.state = 'done'; job.finishedAt = Date.now();
      job.total = job.entries.length; job.entries = [];
      await writeJob(job);
    } else await chrome.alarms.create(DRIVE_ALARM, { when: Date.now() + 1000, periodInMinutes: 5 });
  } catch (error) {
    if (job) { job.state = 'paused'; job.error = error.message; await writeJob(job); }
  } finally {
    running = false;
    // Continue while this worker is alive; the alarm is a restart fallback, not a
    // forced half-minute wait between every five accounts.
    if (job?.state === 'running') queueMicrotask(() => { void processDriveJob(); });
  }
}

export async function onDriveAlarm() {
  const job = await readJob();
  if (job?.state === 'running') return processDriveJob();
  // Paused jobs require an explicit retry; never turn restore errors into automatic uploads.
  if (job?.state === 'paused') return;
  if ((await config()).auto) {
    try { await startDriveJob('backup'); }
    catch (error) { await writeJob({ mode: 'backup', state: 'paused', error: error.message, cursor: 0, saved: 0, skipped: 0, failed: 0 }); }
  }
}

export async function restoreDriveAlarm() {
  if ((await config()).auto || (await readJob())?.state === 'running')
    await chrome.alarms.create(DRIVE_ALARM, { delayInMinutes: 1, periodInMinutes: 5 });
  else await chrome.alarms.clear(DRIVE_ALARM);
}
