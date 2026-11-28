// Transient reads get two scheduled attempts. Never place a debit in this retry loop.
export const retryLimit = 2;
export const unknownKey = cid => 'pokefleet_training_unknown_v1:' + cid;
const terminalRows = new Set(['failed','partial','skipped','done','unknown']);
export function nextRetry(error, count, now, seed) {
  const server = Math.max(0, Number(error?.retryAfterMs) || 0);
  if (count >= retryLimit || server > 10000) return null;
  const spread = Math.abs(Number(seed) || 0) % 601;
  return now + Math.max(server, (count ? 4000 : 1500) + spread);
}
export function sameDebit(intent, before, action) {
  const old = intent?.action, target = intent?.before;
  if (!old || !target || old.kind !== action.kind) return false;
  if (action.kind === 'candy') return old.itemId === action.itemId && target.familyId === before.familyId;
  if(action.kind==='form' && old.partnerId && old.partnerId===action.partnerId)return true;
  if (String(target.instanceId) !== String(before.instanceId)) return false;
  if (action.kind === 'tm') return old.slot === action.slot;
  if (action.kind === 'power') return Number(target.cp) === Number(before.cp);
  return target.speciesId === before.speciesId && String(target.form || 0) === String(before.form || 0);
}
export function issueFor(job, cid, phase, error, now) {
  const rows = job.rows.filter(row => String(row.credentialId) === cid);
  const unknown = !!job.pending || error?.code === 'TRAINING_UNCERTAIN_PREVIOUS';
  return {
    id:job.pending?.id || crypto.randomUUID(), cid, at:now, phase, reason:error.message || String(error),
    status:Number(error.status) || null, attempts:job.retryCounter?.attempt || 0,
    nextAllowedAt:error.retryAfterMs > 0 ? now + error.retryAfterMs : null,
    outcome:unknown ? 'unknown' : phase === 'cleanup' ? 'session' : 'failed',
    retryable:!unknown && phase !== 'cleanup' && !rows.some(row => row.confirmedActions || row.evolved || row.smartDone),
    ...(job.pending ? {intent:job.pending} : {})
  };
}
export function publicIssue(issue) {
  const {intent, ...summary} = issue;
  if (intent) {summary.operation=intent.action?.kind;summary.canInspect=true;}
  return summary;
}
// Replay only confirmed zero-consumption failures, keeping the original batch budget.
export function requeueFailures(job, allowed, at) {
  const issues = (job.accountIssues || []).filter(issue => issue.retryable && !issue.requeuedAt &&
    allowed.has(issue.cid) && !(issue.nextAllowedAt > at));
  const ids = new Set(issues.map(issue => issue.cid));
  for (const issue of job.accountIssues || []) if (issue.outcome === 'unknown' || issue.outcome === 'session' && !issue.resolvedAt) ids.delete(issue.cid);
  for (const row of job.rows) if (row.confirmedActions || row.evolved || row.smartDone) ids.delete(String(row.credentialId));
  if (!ids.size || job.pending || job.stopRequested) return 0;
  const restore = [], kept = [];
  for (const row of job.rows) {
    if (!ids.has(String(row.credentialId)) || !terminalRows.has(row.state)) { kept.push(row); continue; }
    // Rules reselect from a current inventory. Smart allocations and explicitly
    // chosen instances retain their original row and reservation.
    if (!job.selection || row.smartAction) restore.push({...row,state:'queued',message:null,finishedAt:null,phase:'重跑待执行'});
  }
  job.index=kept.length; job.rows=[...kept,...restore];
  if (job.selection) {
    const previous=job.selection.accountIds;
    const processed=previous.slice(0,job.accountIndex).filter(cid=>!ids.has(String(cid)));
    job.selection.accountIds=[...processed,...previous.slice(job.accountIndex).filter(cid=>!ids.has(String(cid))),...ids];
    job.accountIndex=processed.length;
    for (const cid of ids) if (job.attempted) delete job.attempted[cid];
  }
  job.accountResults=(job.accountResults||[]).filter(result=>!ids.has(String(result.credentialId)));
  for (const issue of issues) if(ids.has(issue.cid)) issue.requeuedAt=at;
  job.recovery=null;job.retryCounter=null;job.state='queued';delete job.finishedAt;
  return ids.size;
}
