import fs from 'node:fs';

let passed = 0;
let failed = 0;
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

console.log('\n【CON】轮换上号并发可配置');
const html = fs.readFileSync(new URL('../extension/popup/popup.html', import.meta.url), 'utf8');
const popup = fs.readFileSync(new URL('../extension/popup/popup.js', import.meta.url), 'utf8');
const fleet = fs.readFileSync(new URL('../extension/lib/fleet.js', import.meta.url), 'utf8');

check('轮换页提供最小为 1 的上号并发输入框且不写死 max=8',
  /id="fleet-login-concurrency"[^>]*value="3"[^>]*min="1"/.test(html)
    && !/id="fleet-login-concurrency"[^>]*max="8"/.test(html));
check('界面上限读取当前账号 max_sessions',
  /function fleetLoginConcurrencyLimit\(\)[\s\S]*?S\.user\?\.max_sessions/.test(popup)
    && /input\.max = String\(limit\)/.test(popup));
check('启动配置按当前 Apex 上限钳制用户输入',
  /fleetLoginConcurrencyLimit\(\) \?\? Number\.MAX_SAFE_INTEGER/.test(popup));
check('输入框位于 fleet-form 内，会随方案和共生页快照保存',
  html.indexOf('id="fleet-login-concurrency"') > html.indexOf('id="fleet-form"'));
check('引擎对旧方案默认 3，但不再写死限制 8',
  /activateConcurrency:\s*3/.test(fleet)
    && !/clampInt\(cfg\.activateConcurrency,\s*1,\s*8/.test(fleet));
check('引擎用实时 max_sessions 生成实际并发',
  /Math\.min\(cfg\.activateConcurrency, maxSessions\)/.test(fleet));
check('实际上号使用按 Apex 校准后的并发值',
  /mapConcurrent\(toActivate,\s*activateConcurrency,/.test(fleet));
check('运行状态会显示本批实际并发数', /并发 \$\{activateConcurrency\}/.test(fleet));

console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
