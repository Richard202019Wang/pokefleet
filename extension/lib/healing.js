import { assertPokemonInstance, ONLINE_STATUSES, TASK_TERMINAL_STATUSES } from './api.js';
import { completePokemonRows } from './inventory_normalize.js';

export const healingKey = cid => 'pokefleet_healing_v1:' + cid;
const active = new Set();
const integer = value => (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value))
  && Number.isSafeInteger(Number(value)) ? Number(value) : null;

export function inspectHealth(payload, cid) {
  for (const root of [payload, payload?.data, payload?.inventory]) {
    if (root?.credential_id != null && String(root.credential_id) !== String(cid)) throw Error('精灵背包账号不符');
  }
  const rows = completePokemonRows(payload), injured = [], seen = new Set();
  let unknown = 0;
  for (const mon of rows) {
    const hp = integer(mon?.hp), max = integer(mon?.max_hp ?? mon?.maxHp);
    if (hp == null || max == null || max <= 0 || hp < 0 || hp > max) { unknown++; continue; }
    if (hp === max) continue;
    const dex = mon.pokedex_id ?? mon.dexId ?? mon.dex_id ?? mon.species_id;
    // Some older snapshots use pokemon_id for the species and id for the instance.
    const raw = mon.id != null && (mon.pokemon_id == null || dex == null || String(mon.pokemon_id) === String(dex))
      ? mon.id : mon.pokemon_id;
    let id = typeof raw === 'string' || Number.isSafeInteger(raw) ? String(raw) : '';
    try { assertPokemonInstance(id); } catch { id = ''; }
    if (id && seen.has(id)) throw Error('背包含重复实例，需重新检查');
    if (id) seen.add(id);
    injured.push({ id, hp, max, cp:integer(mon.cp) ?? 0,
      name:String(mon.nickname || mon.name || mon.pokemon_name || ('#' + (mon.pokedex_id ?? mon.dex_id ?? '?'))) });
  }
  return { total:rows.length, unknown, injured:injured.sort((a,b) => b.cp-a.cp) };
}

export function healthSessionProblem(session, tasks, cid) {
  if (!session || Number(session.credential_id) !== Number(cid) || !ONLINE_STATUSES.has(String(session.status).toLowerCase())) return '账号尚未确认在线';
  if (Number(session.tethered_to) > 0 || Number(session.leader_credential_id) > 0) return '账号仍跟随车头';
  if (!Array.isArray(tasks) || tasks.some(t => Number(t.credential_id) === Number(cid) && !TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()))) return '账号仍有任务或任务状态未知';
  return '';
}

// The snapshot is the complete list from the last observation. A bulk reply
// contains counts only, so it cannot identify which individual is healthy now.
export async function runHealth({api,storage,cid,token,write=false,check=()=>{},authorize}) {
  const key = healingKey(cid);
  if (active.has(key)) throw Error('此账号已有检查或回血正在进行');
  active.add(key);
  try {
    check();
    const old = (await storage.get(key))[key];
    if (old?.token === token && old.state !== 'pending') return old;
    const observed = inspectHealth(await api.syncPokemon(cid, {cache:'no-store',noAuthRetry:true,exactPokemonIds:true}), cid);
    const snapshot = { ...observed, cid, token, at:Date.now(), state:'success' };
    const save = async record => { await storage.set({[key]:record,[key+':summary']:{at:record.at,count:record.injured.length}}); return record; };
    const targets = snapshot.injured.filter(p => p.id);
    const missing = snapshot.injured.length - targets.length;
    const note = [snapshot.unknown && snapshot.unknown+' 只缺少有效 HP', missing && missing+' 只缺少精确实例编号'].filter(Boolean).join(' · ');
    const reason = '检查 '+snapshot.total+' 只 · 需恢复 '+snapshot.injured.length+' 只'+(note?' · '+note:'');
    if (old?.state === 'pending' || old?.uncertain) {
      // A fresh complete read is the sole reconciliation. Never resubmit while
      // any originally targeted instance still needs treatment.
      const concerned = new Set(old.pendingIds || []);
      if (snapshot.unknown || missing || targets.some(p=>concerned.has(p.id))) {
        return save({...snapshot, state:'unknown', uncertain:true, pendingIds:[...concerned],reason:reason+' · 上次用药回执待确认'});
      }
      return save({...snapshot,reason:reason+' · 上次用药目标已无待恢复记录'});
    }
    if (!write || !targets.length) return save({...snapshot,reason,state:missing||snapshot.unknown?'skipped':'success'});
    check();
    const pendingIds=targets.map(p=>p.id);
    await save({...snapshot,state:'pending',pendingIds,reason:'已登记用药请求'});
    let sent=false;
    try {
      await authorize?.();
      check();
      const result=await api.smartHealBulk(cid,targets.map(p=>({pokemon_id:p.id,hp:p.hp,max_hp:p.max})),{
        beforeSend:()=>{check();sent=true;}
      });
      if (result?.credential_id!=null && Number(result.credential_id)!==Number(cid)) throw Error('用药回执账号不符');
      const healed=integer(result?.healed), failed=integer(result?.failed ?? 0);
      if (healed==null||failed==null||healed<0||failed<0||healed+failed>targets.length) throw Error('用药回执不完整');
      return await save({...snapshot,healed,failed,state:healed===targets.length&&!missing&&!snapshot.unknown?'success':'skipped',
        reason:reason+' · 已恢复 '+healed+' 只'+(result.no_items?' · 药品不足':'')+(failed?' · 失败 '+failed+' 只':'')});
    } catch(error) {
      return save({...snapshot,state:sent?'unknown':'skipped',uncertain:sent,pendingIds:sent?pendingIds:[],
        reason:reason+' · '+(sent?'用药回执待确认':'未派发用药')+'：'+error.message});
    }
  } finally { active.delete(key); }
}
