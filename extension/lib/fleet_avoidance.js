import { TASK_TERMINAL_STATUSES } from './api.js';

// A queue is intent, not a session lease. Both admission paths execute inside
// FleetGroups.withSession and checkpoint their chosen IDs before starting I/O.
// Reconstruct leases from those same checkpoints, including interrupted stops.
export function releasedBatch(f) {
  const b = f.batch;
  return f.teardownDone === true || b?.cleanupSnapshot?.ids?.length === 0 ||
    (b?.gapAdvanced || b?.accounted || f.phase === 'gap') && !b?.cleanupSnapshot?.ids?.length;
}

export function occupiedIds(f) {
  if (!f || f.state === 'done' || f.state === 'stopped' && f.teardownDone) return [];
  const ids = new Set();
  const add = list => { for (const id of list ?? []) ids.add(Number(id)); };
  if (!releasedBatch(f)) {
    add(f.batch?.ids);
    add(f.batch?.activated);
    add(f.loginResume?.ids);
    add(Object.keys(f.refill?.active ?? {}));
  }
  return [...ids];
}

export function liveWinnerIds(tasks) {
  if (!Array.isArray(tasks)) throw Error('无法核对对战大号，等待重新读取任务');
  return tasks.filter(t => (t.type ?? t.task_type) === 'sparring' &&
    String(t.config?.role).toLowerCase() === 'winner' &&
    !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))
    .map(t => Number(t.credential_id)).filter(Number.isSafeInteger);
}

// Retain an avoided account until it is actually admitted. Repeated polls
// never inflate the number of deferred accounts or consume any retry budget.
export function updateAvoidance(fleet, blocked, admitted, queued) {
  const ids = new Set(fleet.avoidance?.ids ?? []);
  let resumed = fleet.avoidance?.resumed ?? 0;
  for (const cid of blocked) ids.add(cid);
  for (const cid of admitted) if (ids.delete(cid)) resumed++;
  if (ids.size) {
    const pending = new Set(queued);
    for (const cid of ids) if (!pending.has(cid)) ids.delete(cid);
  }
  return { ids: [...ids], waiting: ids.size, resumed };
}

// Winner protection is independent of whether automatic logout was chosen.
// Pending admissions and pre-0.3.184 checkpoints both count.
export async function admissionLeases(read) {
  const {ids = new Set(), winners = new Set()} = await read?.() ?? {};
  for (const cid of winners) ids.add(cid);
  return {occupied:ids, winners};
}

export function avoidanceMessage(ids, winners) {
  if (ids.length && ids.every(cid => winners.has(cid))) {
    return '正在等待对战大号 Winner（CID ' + ids.join('、') + '）释放。若未开启自动释放，请在对战结束后手动停止 Winner，轮换会自动补跑。';
  }
  return '动态避让 · ' + ids.length + ' 个账号仍在其他任务中，释放后自动补跑';
}
