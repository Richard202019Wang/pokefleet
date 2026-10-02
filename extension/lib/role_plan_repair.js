// Before 0.3.79 the UI collector lost the secondary role's reference.
// Recover explicit selections from the matching saved form, without resolving
// presets here or touching active/checkpointed runs. Missing presets must still
// fail normal startup validation, never fall back to an old embedded bundle.
export function repairSchemeRoleReferences(record) {
  if (!record) return record;
  const out = structuredClone(record);
  const repair = (snapshot, cfg) => {
    if (!snapshot || !cfg) return;
    for (const plan of cfg.anchorPlans ?? []) {
      const accountKey = { primary: 'fleet-anchor-1', secondary: 'fleet-anchor-2' }[plan.slot];
      const ref = snapshot['fleet-role-' + plan.slot + '-preset'];
      if (!accountKey || typeof ref !== 'string' || !/^(page|role):.+/.test(ref)) continue;
      // Don't attach one account's UI settings to another account's frozen plan.
      if (snapshot[accountKey] != null && Number(snapshot[accountKey]) !== Number(plan.credentialId)) continue;
      if (snapshot['fleet-anchor-own'] === false) continue;
      plan.rolePresetRef = ref;
    }
    const solo = snapshot['fleet-role-solo-preset'];
    if (cfg.soloEnabled && snapshot['fleet-solo-on'] !== false && typeof solo === 'string' && /^(page|role):.+/.test(solo)) cfg.soloRolePresetRef = solo;
  };
  const cfg = out.snapshot?._resolvedCfg;
  if (cfg?.symbiosis?.pages?.length) {
    // Match by stable page identity: disabled/deleted/reordered pages shift indices.
    const pages = out.symbiosis?.pages ?? [];
    for (const page of cfg.symbiosis.pages) {
      const matches = pages.filter(p => p.id === page.id);
      if (matches.length === 1) repair(matches[0].snapshot, page.cfg);
    }
  } else repair(out.snapshot, cfg);
  return out;
}
