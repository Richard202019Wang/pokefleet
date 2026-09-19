export function recoveryLimits(cfg = {}) {
  const clamp=(v,min,max,fallback)=>Number.isFinite(Number(v))?Math.min(max,Math.max(min,Number(v))):fallback;
  const idleMs=clamp(cfg.recoveryIdleMs,6000,1800000,120000);
  return {idleMs,totalMs:Math.max(idleMs,clamp(cfg.recoveryTotalMs,6000,7200000,1200000))};
}
// Only new verified members/tethers advance the clock. A healthy HTTP reply alone does not.
export function inspectRecovery(previous, {ids,followers=[],leaderId,sessions,now=Date.now(),cfg={}}) {
  if (!Array.isArray(sessions) || sessions.some(s=>!s || s.credential_id==null || !Number.isInteger(Number(s.credential_id)) || Number(s.credential_id)<=0)) throw Error('恢复检查：会话列表字段不完整');
  const map=new Map(sessions.filter(s=>!['offline','disconnected','failed','error','connecting','logging_in','pending'].includes(String(s.status??'').toLowerCase())).map(s=>[Number(s.credential_id),s]));
  const online=ids.filter(id=>map.has(Number(id)));
  const tethered=followers.filter(id=>map.has(Number(id))&&Number(map.get(Number(id)).tethered_to)===Number(leaderId));
  const unknown=followers.filter(id=>map.has(Number(id))&&!Object.hasOwn(map.get(Number(id)),'tethered_to'));
  const progress=[...online.map(id=>'online:'+id),...tethered.map(id=>'tether:'+id)];
  const seen=new Set(previous?.seen??[]), gained=progress.some(key=>!seen.has(key));
  const state={...previous,startedAt:previous?.startedAt??now,lastProgressAt:!previous||gained?now:previous.lastProgressAt,seen:[...new Set([...seen,...progress])],attempts:{...previous?.attempts}};
  const limits=recoveryLimits(cfg);
  return {state,missing:ids.filter(id=>!map.has(Number(id))),untethered:followers.filter(id=>!tethered.includes(id)&&!unknown.includes(id)),unknown,online,
    complete:online.length===ids.length&&tethered.length===followers.length,
    supplement:now-state.lastProgressAt>=limits.idleMs,expired:now-state.startedAt>=limits.totalMs};
}
