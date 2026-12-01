// Legacy snapshots may have two default false flags even when LPM omitted size.
export function specimenSize(p) {
  const raw = Number(p.size);
  if (raw === 5) return 'XXL';
  if (raw === 1) return 'XXS';
  if ([2,3,4].includes(raw)) return '其他体型';
  const positive = value => value === true || value === 1 || value === '1' || value === 'true';
  const large = positive(p.xxl), small = positive(p.xxs);
  if (large !== small) return large ? 'XXL' : 'XXS';
  if (!large && p.sizeKnown === true) return '其他体型';
  return '体型未知';
}

export function matchesSize(rule, size) {
  if (!rule) return true;
  return rule === 'either' ? size === 'XXL' || size === 'XXS' : size === rule;
}
