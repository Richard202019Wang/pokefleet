// User-portable configuration only. Never export tokens, passwords, live task
// IDs, pending jobs, Candy spend journals or automatic restart checkpoints.
export const PORTABLE_KEYS=['pokefleet_adventure_config_v1','pokefleet_power_lists_v1','pokefleet_training_presets_v1','pokefleet_account_lists_v1','pokefleet_reservations_v2','pokefleet_presets','pokefleet_assignments','pokefleet_preset_pages_v1',
 'pokefleet_role_presets_v1','pokefleet_capacity_settings_v1','pokefleet_capacity_cleanup_settings_v1',
 'pokefleet_groups_v1','pokefleet_schemes_v1','pokefleet_schedules_v1','pokefleet_fleet_form','pokefleet_symbiosis_pages_v1',
 'pokefleet_capacity_candy_config_v1','pokefleet_keep','pokefleet_theme','pokefleet_inventory_capture_settings_v1',
 'pokefleet_inventory_excluded_accounts_v1','pokefleet_inventory_included_accounts_v1'];
export const isPortableKey = key => PORTABLE_KEYS.includes(key) || /^pokefleet_scheme_history_sch_[a-z0-9_]+$/.test(key) || /^pokefleet_(fleet_form|symbiosis_pages_v1)_group_g_[a-f0-9]{32}$/.test(key);
export function exportPortableSettings(values) {
 const settings=Object.fromEntries(Object.keys(values).filter(isPortableKey).map(k=>[k,structuredClone(values[k])]));
 if (settings.pokefleet_groups_v1) settings.pokefleet_groups_v1 = settings.pokefleet_groups_v1.map(({id,name,slots})=>({id,name,slots}));
 if(settings.pokefleet_reservations_v2){settings.pokefleet_reservations_v2={paused:true,items:(settings.pokefleet_reservations_v2.items??[]).map(({id,name,schemeId,schemeName,schemeRevision,snapshotAt,cfg,mode,at,repeat,preempt,missed,expiryMs})=>({id,name,schemeId,schemeName,schemeRevision,snapshotAt,cfg,mode,at,repeat,preempt,missed,expiryMs,enabled:false,status:'pending'}))};}
 return {format:'PokeFleetSettings',version:1,exportedAt:Date.now(),settings};
}
export function importPortableSettings(input) {
 if(input?.format!=='PokeFleetSettings'||input.version!==1||!input.settings||typeof input.settings!=='object'||Array.isArray(input.settings))throw new Error('不是有效的 PokeFleet 配置备份');
 const settings=exportPortableSettings(input.settings).settings;
 if (settings.pokefleet_groups_v1 != null) {
  const groups = settings.pokefleet_groups_v1;
  if (!Array.isArray(groups) || (groups.length && groups[0]?.id !== 'default') || new Set(groups.map(g=>g.id)).size !== groups.length || groups.some(g=>!(/^(default|g_[a-f0-9]{32})$/.test(g.id)) || !Number.isInteger(g.slots) || g.slots < 1 || typeof g.name !== 'string' || g.name.length > 40)) throw new Error('分组配置无效');
 }
 if(Array.isArray(settings.pokefleet_schedules_v1))settings.pokefleet_schedules_v1=settings.pokefleet_schedules_v1.map(s=>({...s,enabled:false}));
 return settings;
}
