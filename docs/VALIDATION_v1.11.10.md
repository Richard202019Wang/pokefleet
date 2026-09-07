# v1.11.10 验证记录

底版：v1.11.9，提交 `06f17f1ce6935d022f5b4ba6af09ef9790c1a369`。

## 结果

- 19 个 Node 核心测试脚本，548 个断言全部通过。
- Chromium 浏览器交互测试，25 个断言全部通过。
- 29 个扩展 JavaScript 文件通过 `node --check`。
- 没有访问实际 LPM 游戏账号、没有花费 Candy、没有实际发送 Discord 消息。

## 本次重点

- Timer 在 23 分暂停、31 分恢复，只累计允许时段；断点恢复不重新开始整段 Timer。
- 多窗口延迟、跨小时、重叠窗口、反向 skip 模式，关闭执行时段时保留原 Timer。
- 纯 Timer 在休息时不收队；状态模式在休息时继续检查与复核，并可正常收队。
- 已满足门槛但仍有 Battle in progress 时继续等待；变为 waiting 后可以通过原有保护与复核。
- 上一批严格下线后才预登录下一批；预登录只保留一批，不启动初始化、编队、任务、后台采集或状态监控。
- 预登录等待断点可恢复，不读取旧任务作为完成依据；到点在线复查失败则不派任务，重试同一冻结批次。
- 手动停止预登录批次完成清理，主号和保留账号继续在线。
- 共生页切换使用下一页自己的账号池、执行时段与预登录开关。
- 浏览器表单保存、恢复、旧方案默认关闭、共生页独立设置、运行时暂停 Timer 和预登录倒计时显示。
- Discord 卡片包含暂停剩余时间、恢复时间及预登录状态；阶段摘要的调用通过模拟回调检查。
- 原有战斗、Candy、Researcher、预设配置页、独立账号、库存归一化、分页及搜索范围、采集、锁释放测试全部通过。

测试命令示例：

```sh
TZ=UTC node tests/window_timer.test.mjs
TZ=UTC node tests/window_fleet.test.mjs
node tests/battle_fleet.test.mjs
node tests/battle_notify.test.mjs
CHROMIUM_PATH=/path/to/chromium node tests/battle_scope_ui.test.mjs
```

库存测试需安装 `fake-indexeddb` 并通过 `FAKE_INDEXEDDB_AUTO_URL` 指向其 `auto/index.mjs`。浏览器测试使用运行环境中的 Playwright。模拟 Chrome storage/alarms 和服务端接口验证流程；不能替代实际服务端联调。浏览器截图检查了明暗配色与结构，测试容器缺少中文字库；文本内容和控件行为通过 DOM 断言核验。
