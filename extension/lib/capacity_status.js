// The drawer needs counts and one result page. Old API consumers can still
// request the complete raw journals via their existing commands.
export function createCapacityStatusReader({ fleet, candy, cleanup }) {
  let latest;
  return async ({ command, page = 1, known } = {}) => {
    const current = await fleet.getRawFleet();
    const cmd = current?.cfg?.capacityCandy ? 'inventoryCandyCapacity'
      : current?.cfg?.capacityCleanup ? 'inventoryCleanup' : command;
    const reader = cmd === 'inventoryCleanup' ? cleanup : candy;
    let state = await reader.status(current ?? null);
    // A finished job of the other type belongs to its own results view.
    if (!state.active && command && cmd !== command) state = { active:false, results:[] };
    const pages = Math.max(1, Math.ceil(state.results.length / 50));
    page = Math.min(pages, Math.max(1, Math.trunc(Number(page)) || 1));
    const payload = { command:state.active ? cmd : command, runId:current?.id, active:state.active, message:state.message,
      total:state.total, processed:state.results.filter(r => r.state !== 'running').length,
      resultCount:state.results.length, pages, page, results:state.results.slice((page-1)*50,page*50) };
    const signature = JSON.stringify(payload);
    if (signature !== latest?.signature) latest = { signature, revision:crypto.randomUUID() };
    return known === latest.revision ? { unchanged:true } : { ...payload, revision:latest.revision };
  };
}
