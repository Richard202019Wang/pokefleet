// Numeric constraints shared by draft diagnostics and the editor.
export const planFields=[
 {
  "id": "fleet-sym-loops",
  "min": "1",
  "max": "99",
  "step": "1",
  "label": "整体循环"
 },
 {
  "id": "fleet-batch-size",
  "min": "1",
  "max": "100",
  "step": "1",
  "label": "每批数量"
 },
 {
  "id": "fleet-login-concurrency",
  "min": "1",
  "max": null,
  "step": "1",
  "label": "上号并发"
 },
 {
  "id": "fleet-reserve",
  "min": "0",
  "max": "20",
  "step": "1",
  "label": "预留空位"
 },
 {
  "id": "fleet-soak-min",
  "min": "0.1",
  "max": "1440",
  "step": "0.1",
  "label": "挂机(分)"
 },
 {
  "id": "fleet-loops",
  "min": "1",
  "max": "99",
  "step": "1",
  "label": "循环次数"
 },
 {
  "id": "fleet-gap-sec",
  "min": "0",
  "max": "3600",
  "step": "0.1",
  "label": "批间隔(秒)"
 },
 {
  "id": "fleet-skip-cd",
  "min": "0",
  "max": "720",
  "step": "0.1",
  "label": "跳过冷却(分)"
 },
 {
  "id": "fleet-dispatch-group",
  "min": "0",
  "max": "100",
  "step": "1",
  "label": "启动分组"
 },
 {
  "id": "fleet-dispatch-gap",
  "min": "0",
  "max": "300",
  "step": "0.1",
  "label": "组间隔(秒)"
 },
 {
  "id": "fleet-task-gap",
  "min": "0",
  "max": "300",
  "step": "0.1",
  "label": "任务间隔(秒)"
 },
 {
  "id": "fleet-refill-concurrency",
  "min": "1",
  "max": "100",
  "step": "1",
  "label": "同时运行数量"
 },
 {
  "id": "fleet-refill-onboard",
  "min": "0.1",
  "max": "10",
  "step": "0.1",
  "label": "初始化上限（分）"
 },
 {
  "id": "fleet-refill-max",
  "min": "0.1",
  "max": "1440",
  "step": "0.1",
  "label": "单号运行上限（分）"
 },
 {
  "id": "fleet-refill-idle",
  "min": "0.1",
  "max": "1440",
  "step": "0.1",
  "label": "无进展上限（分）"
 },
 {
  "id": "fleet-refill-protect",
  "min": "0",
  "max": "60",
  "step": "0.1",
  "label": "保护收尾上限（分）"
 },
 {
  "id": "fleet-refill-poll",
  "min": "0.1",
  "max": "300",
  "step": "0.1",
  "label": "检查间隔（秒）"
 },
 {
  "id": "fleet-refill-confirm",
  "min": "0.1",
  "max": "60",
  "step": "0.1",
  "label": "完成复核（秒）"
 },
 {
  "id": "fleet-refill-retries",
  "min": "0",
  "max": "5",
  "step": "1",
  "label": "其他执行失败重试"
 },
 {
  "id": "fleet-refill-retry-startup",
  "min": "0",
  "max": "5",
  "step": "1",
  "label": "登录／启动失败重试"
 },
 {
  "id": "fleet-refill-retry-timeout",
  "min": "0",
  "max": "5",
  "step": "1",
  "label": "运行超时重试"
 },
 {
  "id": "fleet-refill-retry-idle",
  "min": "0",
  "max": "5",
  "step": "1",
  "label": "无进展重试"
 },
 {
  "id": "fleet-refill-gap",
  "min": "0",
  "max": "300",
  "step": "0.1",
  "label": "补位间隔（秒）"
 },
 {
  "id": "fleet-battle-max-min",
  "min": "0.1",
  "max": "1440",
  "step": "0.1",
  "label": "分钟"
 },
 {
  "id": "fleet-battle-value",
  "min": "1",
  "max": "10000",
  "step": "1",
  "label": "fleet-battle-value"
 },
 {
  "id": "fleet-battle-tail-value",
  "min": "1",
  "max": "10000",
  "step": "1",
  "label": "到时收尾门槛"
 },
 {
  "id": "fleet-battle-tail-min",
  "min": "0",
  "max": "1440",
  "step": "0.1",
  "label": "最长收尾等待（分）"
 },
 {
  "id": "fleet-battle-poll",
  "min": "0.1",
  "max": "300",
  "step": "0.1",
  "label": "检查间隔(秒)"
 },
 {
  "id": "fleet-battle-confirm",
  "min": "0.1",
  "max": "60",
  "step": "0.1",
  "label": "复核间隔(秒)"
 },
 {
  "id": "fleet-batch-attempts",
  "min": "1",
  "max": "10",
  "step": "1",
  "label": "重试"
 },
 {
  "id": "fleet-recovery-idle",
  "min": "0.1",
  "max": "30",
  "step": "0.1",
  "label": "恢复无进展（分钟）"
 },
 {
  "id": "fleet-recovery-total",
  "min": "0.1",
  "max": "120",
  "step": "0.1",
  "label": "恢复总上限（分钟）"
 },
 {
  "id": "fleet-solo-count",
  "min": "1",
  "max": "50",
  "step": "1",
  "label": "个"
 },
 {
  "id": "fleet-special-research-retry-sec",
  "min": "0",
  "max": "300",
  "step": "0.1",
  "label": "失败复查等待(秒)"
 },
 {
  "id": "fleet-special-research-focus-gap-sec",
  "min": "0",
  "max": "30",
  "step": "0.1",
  "label": "账号切换间隔(秒)"
 },
 {
  "id": "fleet-candy-min-iv",
  "min": "0",
  "max": "100",
  "step": "0.01",
  "label": "最低 IV %（0 不限制）"
 },
 {
  "id": "fleet-candy-gl-rank",
  "min": "1",
  "max": "4096",
  "step": "1",
  "label": "GL 最大排名"
 },
 {
  "id": "fleet-candy-ul-rank",
  "min": "1",
  "max": "4096",
  "step": "1",
  "label": "UL 最大排名"
 },
 {
  "id": "fleet-candy-regular-amount",
  "min": "0",
  "max": "1000000",
  "step": "1",
  "label": "数量 / 百分比"
 },
 {
  "id": "fleet-candy-regular-reserve",
  "min": "0",
  "max": "1000000",
  "step": "1",
  "label": "每号保留"
 },
 {
  "id": "fleet-candy-regular-account-cap",
  "min": "1",
  "max": "1000000",
  "step": "1",
  "label": "每号最多使用"
 },
 {
  "id": "fleet-candy-regular-budget",
  "min": "1",
  "max": "1000000",
  "step": "1",
  "label": "整批总预算"
 },
 {
  "id": "fleet-candy-xl-amount",
  "min": "0",
  "max": "1000000",
  "step": "1",
  "label": "数量 / 百分比"
 },
 {
  "id": "fleet-candy-xl-reserve",
  "min": "0",
  "max": "1000000",
  "step": "1",
  "label": "每号保留"
 },
 {
  "id": "fleet-candy-xl-account-cap",
  "min": "1",
  "max": "1000000",
  "step": "1",
  "label": "每号最多使用"
 },
 {
  "id": "fleet-candy-xl-budget",
  "min": "1",
  "max": "1000000",
  "step": "1",
  "label": "整批总预算"
 },
 {
  "id": "fleet-candy-bag-threshold",
  "min": "0",
  "max": "100",
  "step": "1",
  "label": "仅在道具背包达到此比例时运行（0 = 每批运行）%"
 },
 {
  "id": "fleet-candy-gap-sec",
  "min": "0.1",
  "max": "60",
  "step": "0.1",
  "label": "账号处理间隔（秒）"
 },
 {
  "id": "fleet-stamp-poll",
  "min": "0.1",
  "max": "300",
  "step": "0.1",
  "label": "每轮结束后间隔(秒)"
 },
 {
  "id": "fleet-stamp-concurrency",
  "min": "1",
  "max": "6",
  "step": "1",
  "label": "读取并发数"
 },
 {
  "id": "fleet-coord-concurrency",
  "min": "1",
  "max": null,
  "step": "1",
  "label": "坐标并发账号数"
 },
 {
  "id": "fleet-coord-dwell",
  "min": "0.1",
  "max": "600",
  "step": "0.1",
  "label": "停留(秒)"
 },
 {
  "id": "fleet-range-from",
  "min": "1",
  "max": null,
  "step": "1",
  "label": "从第 个"
 },
 {
  "id": "fleet-range-to",
  "min": "1",
  "max": null,
  "step": "1",
  "label": "到第 个"
 }
];
