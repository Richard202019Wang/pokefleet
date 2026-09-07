# 桌面迁移进度

## 阶段一：运行基础

已实现 Electron 主进程、隔离 preload、独立任务引擎与窗口导航、按 LPM 空间命名的持久会话、SQLite 配置/断点存储、系统加密及主进程调度。适配器测试验证空间隔离、临时 Token 生命周期、断点与 alarm 恢复。

源码仍以扩展目录为核心真源，桌面构建自动复制，不手工维护两套 Fleet/Candy/Research 代码。此阶段是工程检查点，尚不能声称全部功能经过桌面验证。

## 阶段二：核心桌面联调

已通过实际 Electron 窗口联调（模拟 LPM）：登录、REST 上号与派发、完整收队、强制崩溃后的原批次断点恢复、窗口关闭后任务引擎存活、仓库 IndexedDB 跨窗口访问、Finder 页面及 IPC 权限拒绝。桌面请求适配支持 JSON、二进制及 multipart，不自动重放扣糖请求。

原业务核心的 21 个 Node 回归脚本全部通过；修正一个遗留测试写死旧版本号的问题。迁移/备份代码已接入，继续验证恢复流程与跨平台打包。

后续阶段：迁移/备份完整流程；跨平台构建和交付验证。

设计参考：[Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)、[session partition](https://www.electronjs.org/docs/latest/api/session)、[safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)、[custom protocol](https://www.electronjs.org/docs/latest/api/protocol)。
