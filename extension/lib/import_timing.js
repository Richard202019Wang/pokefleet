export function normalizeImportGap(value, fallback = 90000) {
  if (value == null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 86400000) throw new Error('导入间隔必须为 0–86400 秒，支持小数');
  return Math.round(number);
}
export function retryAfterMs(header, now = Date.now()) {
  if (header == null || header === '') return 0;
  const value = Number(header);
  return Number.isFinite(value) ? Math.max(0, value * 1000) : Math.max(0, Date.parse(header) - now) || 0;
}
export function importRetryWait(gapMs, failure, attempt = 1) {
  const message = String(failure?.error ?? '');
  const seconds = message.match(/(?:every|retry (?:again )?after|wait(?: for)?)\s+(\d+(?:\.\d+)?)\s*(?:seconds?|s)\b/i);
  const specified = Math.max(Number(failure?.retryAfterMs) || 0, seconds ? Number(seconds[1]) * 1000 : 0);
  return Math.max(gapMs, specified, failure?.kind === 'ratelimit' && !specified ? Math.min(300000, 30000 * 2 ** (attempt - 1)) : 0);
}
