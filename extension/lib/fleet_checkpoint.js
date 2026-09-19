// Public checkpoint metadata contains no presets or credentials.
export function checkpointInfo(fleet) {
  if (!fleet || fleet.state !== 'stopped') return null;
  if(fleet.refill&&fleet.phase==='refill')return {
    key:[fleet.id,fleet.stoppedAt??'legacy',fleet.batchNo,fleet.loop,fleet.symbiosis?.pageIndex??0].join(':'),
    individual:true,ready:fleet.teardownDone===true,reason:fleet.teardownDone?'':'正在确认所有补位账号收队',
    needsSkip:false,canRetry:false,accounted:false,confirmed:false,batchNo:fleet.batchNo,
    nextIds:[...Object.values(fleet.refill.active).map(j=>j.cid),...fleet.refill.pending,...fleet.refill.retry].slice(0,fleet.cfg.refill.concurrency),afterCursor:fleet.cursor};
  const b = fleet.batch ?? {}, ids = b.ids ?? [];
  const boundary = b.gapAdvanced ? null : b.selectionAfter;
  const afterCursor = boundary?.cursor ?? fleet.cursor;
  const deferred = boundary?.deferred ?? fleet.deferred ?? [];
  const safeCursor = b.gapAdvanced || !!boundary || fleet.phase !== 'connect' || !ids.length;
  const accounted = b.gapAdvanced || b.accounted === true || fleet.phase === 'gap';
  const confirmed = b.completionVerified === true;
  const needsSkip = ids.length > 0 && !accounted && !confirmed;
  return {
    key: [fleet.id, fleet.stoppedAt ?? 'legacy', fleet.batchNo, fleet.loop, fleet.symbiosis?.pageIndex ?? 0].join(':'),
    ready: fleet.teardownDone === true && safeCursor,
    reason: !fleet.teardownDone ? '正在确认本批收队，完成后可恢复' : !safeCursor ? '旧断点缺少上号游标，无法安全恢复；请按剩余账号范围新建方案' : '',
    batchNo: fleet.batchNo, needsSkip, accounted, confirmed,
    canRetry: ids.length > 0 && !accounted && safeCursor,
    nextIds: [...new Set([...deferred, ...(fleet.cfg.poolIds ?? []).slice(afterCursor)])]
      .slice(0, fleet.cfg.autoBatchSize ? ids.length || fleet.cfg.batchSize : fleet.cfg.batchSize),
    afterCursor,
  };
}

export function resumeStoppedSnapshot(fleet, action, now = Date.now()) {
  const info = checkpointInfo(fleet);
  if (!info?.ready) throw new Error(info?.reason || '没有可恢复的停止断点');
  if (!['next','retry'].includes(action.mode)) throw new Error('请选择继续下一批或重做当前批');
  if (action.key !== info.key) throw new Error('断点已经变化，请刷新后重试');
  if (action.mode === 'next' && info.needsSkip && action.allowSkip !== true) throw new Error('当前批未确认完成，需要明确选择跳过本批');
  if (action.mode === 'retry' && !info.canRetry) throw new Error('本批已经收尾记账，不能作为未完成批重试');
  if(info.individual){
    const refill=structuredClone(fleet.refill),unfinished=Object.values(refill.active).map(j=>j.cid);
    for(const cid of unfinished)refill.attempts[cid]=Math.max(0,(refill.attempts[cid]??1)-1);
    refill.pending=[...new Set([...unfinished,...refill.pending])];refill.active={};refill.nextAdmission=now;refill.awaitingPage=false;
    return {...fleet,refill,admissionsPaused:false,state:'running',phase:'connect',teardownDone:false,stoppedAt:null,stopRetryAt:null,stopLastError:'',
      authHalt:false,maintenanceHalt:false,serviceRetryAt:null,sessionRecovery:null,sessionCheckedAt:0,netRetries:0,
      nextWakeAt:null,soakClock:null,soakUntil:null,forcedBatchIds:[],batchFailure:null,cleanupAttempt:0,
      batch:{...fleet.batch,ids:[],activated:[],taskIds:[],taskOwners:{},battleMonitor:null,taskIntents:{},accounted:false},
      lastManualResume:{key:info.key,mode:action.mode,at:now},message:'继续补位断点：保留已完成结果，重新启动未完成账号'};
  }
  const retry = action.mode === 'retry', ids = fleet.batch.ids;
  const cursor = info.afterCursor, deferred = [...((fleet.batch.gapAdvanced ? null : fleet.batch.selectionAfter?.deferred) ?? fleet.deferred ?? [])];
  const skipped = !retry && info.needsSkip;
  const stats = { ...fleet.stats };
  if (!retry && ids.length && !info.accounted) {
    stats.batches = (stats.batches ?? 0) + 1;
    if (skipped) stats.skippedBatches = (stats.skippedBatches ?? 0) + 1;
  }
  return { ...fleet, admissionsPaused:false,loginResume:null,state:'running', phase:retry || fleet.batch.gapAdvanced ? 'connect' : 'gap', cursor, deferred,
    stats, authHalt:false, maintenanceHalt:false, serviceRetryAt:null, sessionRecovery:null,
    sessionCheckedAt:0, netRetries:0, nextWakeAt:null, soakClock:null, soakUntil:null,
    preloginUntil:null, teardownDone:false, stoppedAt:null,
    forcedBatchIds:retry ? [...ids] : [], batchFailure:null, batchAttempt:1, cleanupAttempt:0,
    stopRetryAt:null, stopLastError:'',
    skippedIds:skipped ? [...new Set([...(fleet.skippedIds ?? []), ...ids])] : fleet.skippedIds,
    // Keep the old batch for gap/page rollover; connect replaces it before any POST.
    batch:{...fleet.batch, accounted:!retry, completionVerified:retry ? false : fleet.batch.completionVerified},
    lastManualResume:{key:info.key, mode:action.mode, at:now},
    checkpointHistory:[...(fleet.checkpointHistory ?? []), {batchNo:fleet.batchNo, loop:fleet.loop,
      pageIndex:fleet.symbiosis?.pageIndex ?? 0, ids:[...ids], outcome:retry ? 'retry' : skipped ? 'skipped' : 'continued', at:now}],
    message:retry ? `从断点重做第 ${fleet.batchNo} 批` : skipped ? `已明确跳过第 ${fleet.batchNo} 批，从下一批继续` : '从已保存断点继续下一批',
  };
}
