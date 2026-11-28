// Ephemeral diagnostics. Sampling only observes existing work and never calls LPM.
const stages = {
  activate: 'opening', deactivate: 'closing', syncInventory: 'reading',
  syncPokemon: 'reading', getPlayer: 'reading', powerUpPreview: 'reading',
  useRareCandy: 'writing', evolvePokemon: 'writing', powerUpPokemon: 'writing',
  changeTrainingForm:'writing', useTrainingTM: 'writing'
};

export function createTrainingMeter(now = Date.now) {
  const startedAt = now();
  const inflight = new Map(), boxAccounts = new Set(), finished = new Map();
  let extraBoxes = 0, boxReads = 0, rateLimits = 0;

  async function observe(method, cid, work) {
    const phase = stages[method];
    if (!phase || cid == null) return work();
    cid = String(cid);
    const call = Symbol();
    inflight.set(call, {cid, phase});
    if (method === 'syncPokemon') {
      boxReads++;
      if (boxAccounts.has(cid)) extraBoxes++;
      boxAccounts.add(cid);
    }
    try { return await work(); }
    catch (error) {
      if (Number(error?.status) === 429) rateLimits++;
      throw error;
    } finally { inflight.delete(call); }
  }

  function prune(second) {
    for (const at of finished.keys()) {
      if (at > second - 600) break;
      finished.delete(at);
    }
  }

  function complete(count) {
    if (!Number.isSafeInteger(count) || count <= 0) return;
    const second = Math.floor(now() / 1000);
    prune(second);
    finished.set(second, (finished.get(second) || 0) + count);
  }

  function snapshot(lanes, jobKey, sessionKey, stopped) {
    const currentTime = now(), stagesByCid = new Map();
    prune(Math.floor(currentTime / 1000));
    if (!stopped) {
      for (const lane of lanes) {
        const job = lane.values?.[jobKey], session = lane.values?.[sessionKey];
        if (!job || !['running','queued','waiting'].includes(job.state)) continue;
        const cid = session?.cid ?? job.rows?.[job.index]?.credentialId ?? job.selection?.accountIds?.[job.accountIndex];
        if (cid == null) continue;
        const recovering = job.recovery?.nextAt > currentTime;
        const phase = recovering ? 'backoff' : session?.phase === 'activating' ? 'opening' :
          session?.phase === 'closing' ? 'closing' : 'preparing';
        stagesByCid.set(String(cid), phase);
      }
      for (const {cid,phase} of inflight.values()) stagesByCid.set(cid, phase);
    }
    const stages = {opening:0, reading:0, writing:0, closing:0, backoff:0, preparing:0};
    for (const stage of stagesByCid.values()) stages[stage]++;
    return {startedAt, stages, boxReads, extraBoxes, rateLimits,
      completed10m: Array.from(finished.values()).reduce((sum, n) => sum+n, 0)};
  }
  return {observe, complete, snapshot};
}
