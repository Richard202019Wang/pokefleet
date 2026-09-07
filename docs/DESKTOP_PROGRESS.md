# 桌面迁移进度

## 阶段一：运行基础

已实现 Electron 主进程、隔离 preload、独立任务引擎与窗口导航、按 LPM 空间命名的持久会话、SQLite 配置/断点存储、系统加密及主进程调度。适配器测试验证空间隔离、临时 Token 生命周期、断点与 alarm 恢复。

源码仍以扩展目录为核心真源，桌面构建自动复制，不手工维护两套 Fleet/Candy/Research 代码。此阶段是工程检查点，尚不能声称全部功能经过桌面验证。

后续阶段：桌面核心联调；设置/迁移/备份与桌面 Google OAuth；跨平台构建和验证。

设计参考：[Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)、[session partition](https://www.electronjs.org/docs/latest/api/session)、[safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)、[custom protocol](https://www.electronjs.org/docs/latest/api/protocol)。
