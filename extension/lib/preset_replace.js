/** Pure, field-scoped replacement. No account/network operations. */
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = o => o && typeof o === 'object' && !Array.isArray(o);
const copy = o => structuredClone(o);
export function parseTargetReplacement(text, clear = false) {
  if (clear) return { dexIds: [], bossKeys: [] };
  if (!String(text ?? '').trim()) throw Error('请粘贴目标 JSON，或明确勾选清空目标');
  let data; try { data = JSON.parse(text); } catch { throw Error('目标 JSON 格式不正确'); }
  data = data?.config ?? data;
  if (!object(data)) throw Error('目标必须是 JSON 对象');
  const nodes = [data, ...(Array.isArray(data.filters) ? data.filters : [])].filter(object);
  if (!nodes.some(n => own(n, 'target_boss_dex_ids') || own(n, 'target_boss_keys'))) throw Error('未找到目标编号或 boss key');
  const ids = [], keys = [];
  for (const n of nodes) {
    if (own(n, 'target_boss_dex_ids')) {
      if (!Array.isArray(n.target_boss_dex_ids) || n.target_boss_dex_ids.some(v => !Number.isSafeInteger(v) || v <= 0)) throw Error('目标编号必须是正整数数组');
      ids.push(...n.target_boss_dex_ids);
    }
    if (own(n, 'target_boss_keys')) {
      if (!Array.isArray(n.target_boss_keys) || n.target_boss_keys.some(v => typeof v !== 'string' || !/^\d+:[A-Za-z0-9_-]+$/.test(v) || Number(v.split(':')[0]) <= 0)) throw Error('boss key 格式应为 889:2579-5');
      keys.push(...n.target_boss_keys);
    }
  }
  const dexIds = [...new Set(ids)], bossKeys = [...new Set(keys)];
  if (!dexIds.length && !bossKeys.length) throw Error('目标为空；如需清空，请勾选清空目标');
  if (!dexIds.length) dexIds.push(...new Set(bossKeys.map(k => Number(k.split(':')[0]))));
  if (bossKeys.some(k => !dexIds.includes(Number(k.split(':')[0])))) throw Error('boss key 的精灵编号与目标编号不对应');
  return { dexIds, bossKeys };
}
export function validateReplacement(input) {
  const p = {};
  if (input?.targets) {
    p.targets = parseTargetReplacement(JSON.stringify({target_boss_dex_ids:input.targets.dexIds,target_boss_keys:input.targets.bossKeys}), input.clearTargets === true);
  }
  if (input?.coordinates) {
    const c = input.coordinates;
    if (typeof c.lat !== 'number' || !Number.isFinite(c.lat) || Math.abs(c.lat) > 90 || typeof c.lon !== 'number' || !Number.isFinite(c.lon) || Math.abs(c.lon) > 180) throw Error('纬度需在 -90～90，经度需在 -180～180');
    if (c.area !== 'all' && (!Number.isSafeInteger(c.area) || c.area < 0)) throw Error('请选择要替换的区域序号');
    p.coordinates = {lat:c.lat,lon:c.lon,area:c.area};
  }
  if (!p.targets && !p.coordinates) throw Error('请至少选择替换目标或坐标');
  return p;
}
export function replacePresetConfig(config, input) {
  const p = validateReplacement(input), result = copy(config), changes = [];
  if (!object(result)) return { config:result, changes };
  function target(node, path, force = false) {
    if (!object(node)) return;
    if (p.targets && (force || own(node,'target_boss_dex_ids') || own(node,'target_boss_keys'))) {
      for (const [key,value] of [['target_boss_dex_ids',p.targets.dexIds],['target_boss_keys',p.targets.bossKeys]]) {
        if (JSON.stringify(node[key]) !== JSON.stringify(value)) {
          changes.push({path:`${path}.${key}`,before:copy(node[key] ?? null),after:copy(value)}); node[key] = copy(value);
        }
      }
    }
    // All filters, including disabled rules; never alter IDs or catch predicates.
    if (Array.isArray(node.filters)) node.filters.forEach((f,i) => target(f,`${path}.filters[${i}]`,true));
  }
  target(result, 'config', Array.isArray(result.filters));
  if (p.coordinates) {
    const c = p.coordinates;
    const update = (area,path) => {
      if (!object(area) || (!own(area,'center_lat') && !own(area,'center_lon'))) return;
      for (const [key,value] of [['center_lat',c.lat],['center_lon',c.lon]]) if (area[key] !== value) {
        changes.push({path:`${path}.${key}`,before:copy(area[key] ?? null),after:value}); area[key]=value;
      }
    };
    if (Array.isArray(result.areas)) result.areas.forEach((a,i) => { if(c.area === 'all' || c.area === i) update(a,`config.areas[${i}]`); });
    update(result,'config');
  }
  return { config:result, changes };
}
