// Summarize the exact outgoing configuration, not a claim that LPM caught it.
// Never change/merge filters: their matching semantics belong to the server.
export function catchConfigSummary(config) {
  if (config == null) return '使用服务端配置（本次未发送本地抓捕参数）';
  const describe = rule => {
    const c = rule.catch;
    if (!c || typeof c !== 'object') return '抓捕参数未明确';
    if (c.enabled === false) return '不抓捕';
    const conditions = [];
    if (c.enabled !== true) conditions.push('抓捕开关未明确');
    if (c.only_if_shiny) conditions.push('仅闪光');
    for (const [key, label] of [['min_iv', 'IV'], ['min_atk', '攻击'], ['min_def', '防御'], ['min_sta', '体力']]) {
      if (c[key] != null && c[key] !== '') conditions.push(`${label}≥${c[key]}`);
    }
    for (const [key, label] of [['only_location_card', '仅背卡'], ['only_xxs', '仅 XXS'], ['only_xxl', '仅 XXL']]) if (c[key]) conditions.push(label);
    return conditions.join('、') || '允许抓捕';
  };
  const rules = Array.isArray(config.filters) && config.filters.length ? config.filters : [config];
  return rules.map((r, i) => {
    const targets = Array.isArray(r.target_boss_dex_ids) ? r.target_boss_dex_ids : [];
    return `${String(r.name || (rules.length === 1 ? '默认规则' : '规则 ' + (i + 1))).replace(/[\r\n]/g, ' ')}${targets.length ? '（图鉴 ' + targets.join('/') + '）' : ''}：${describe(r)}`;
  }).join('；');
}
