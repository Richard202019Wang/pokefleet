# v1.11.11 / Desktop 0.1.1 验证

## 证据与边界

截图只能确认检查停止、下一次检查过期和日志停更，不能据此认定具体 HTTP 返回或浏览器终止原因。

在旧 v1.11.10 代码运行同一恢复回归，已有但过期的 `pokefleet_fleet` 唤醒未被修复，首个断言失败。修复后同一场景通过。普通 Service Worker 唤醒不触发 onStartup/onInstalled，原后台代码仅在这两类生命周期事件重排；现在另有独立本地自检。

官方依据：[Chrome Service Worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)、[chrome.alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms)。Chrome 调度仍可能延迟，休眠时无法执行自检；本修复不承诺电脑休眠期间继续工作。

## 本地通过

- 12 项桌面适配器测试，包含底层请求不响应取消、正文一直不返回、IPC 不返回，以及取消期间序列化完成后不得再发送写请求。
- 22 个核心 Node 回归文件，覆盖 Candy、保留账号、车头与跟随、预设、仓库、战斗门槛与执行时段。
- 新增请求期限回归：响应不返回、正文不返回、取消、已取消请求不发送、写操作期限与单次提交、HTTP 200 HTML、503 维护页、204 空正文、成功恢复。
- 新增轮换恢复回归：过期/丢失唤醒、独立周期自检、去重、保留任务和 cursor、维护退避、预登录等待、批间隔、未完成收队、终态不运行、临时存储失败恢复、不与在飞操作并发、长时间等待告警。

测试使用模拟 API；没有操作真实账号、消耗 Candy 或发送真实 Discord 消息。Windows/macOS 的桌面窗口联调和安装包结果见本版本 GitHub Actions 构建记录。
