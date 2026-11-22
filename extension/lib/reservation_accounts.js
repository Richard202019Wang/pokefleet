import { sortAccountCredentials, resolveAccountSelection } from './account_selection.js';
import { bannedCredential } from './banned_cleanup.js';

function pages(cfg) {
  return cfg.symbiosis?.enabled ? cfg.symbiosis.pages : [{cfg}];
}

export function freezeReservationAccounts(input, credentials, protectedIds) {
  const root = structuredClone(input);
  const sorted = sortAccountCredentials(credentials);
  const ordinals = new Map(sorted.map((c, i) => [Number(c.id), i + 1]));
  const unavailable = new Set(protectedIds);
  for (const c of sorted) {
    if (c.locked || c.is_locked || bannedCredential(c)) unavailable.add(Number(c.id));
  }
  root.reservationOrdinals = {};
  for (const {cfg, name} of pages(root)) {
    const anchors = new Set((cfg.anchorIds ?? []).map(Number));
    let ids = cfg.poolIds;
    if (!ids?.length && cfg.accountSelection) {
      ids = resolveAccountSelection(cfg.accountSelection, sorted, [...unavailable]).ids;
    } else if (!ids?.length && !cfg.strictPoolIds) {
      ids = sorted.map(c => Number(c.id));
    }
    cfg.poolIds = [...new Set((ids ?? []).map(Number))].filter(id =>
      ordinals.has(id) && !unavailable.has(id) && !anchors.has(id));
    if (!cfg.poolIds.length) throw Error((name || '预约') + '没有可预约的账号，请检查方案名单');
    for (const id of [...cfg.poolIds, ...anchors]) {
      if (ordinals.has(id)) root.reservationOrdinals[id] = ordinals.get(id);
    }
    delete cfg.accountSelection;
  }
  return root;
}

// An old explicit list already contains the original IDs in their original order.
export function prepareReservationAccounts(input) {
  const root = structuredClone(input);
  for (const {cfg, name} of pages(root)) {
    if (!cfg.poolIds?.length) throw Error((name || '旧预约') + '没有保存原账号名单，请编辑并保存预约以固定当前名单');
    delete cfg.accountSelection;
    cfg.reservationPool = true;
  }
  return root;
}
