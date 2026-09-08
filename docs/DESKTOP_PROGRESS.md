# 桌面迁移进度

> Historical record: entries below describe their original versions. See the [README](../README.md) and [0.3.4 notes](desktop-0.3.4.md) for the current source and validation status.

## 阶段一：运行基础

已实现 Electron 主进程、隔离 preload、独立任务引擎与窗口导航、按 LPM 空间命名的持久会话、SQLite 配置/断点存储、系统加密及主进程调度。适配器测试验证空间隔离、临时 Token 生命周期、断点与 alarm 恢复。

源码仍以扩展目录为核心真源，桌面构建自动复制，不手工维护两套 Fleet/Candy/Research 代码。此阶段是工程检查点，尚不能声称全部功能经过桌面验证。

## 阶段二：核心桌面联调

已通过实际 Electron 窗口联调（模拟 LPM）：登录、REST 上号与派发、完整收队、强制崩溃后的原批次断点恢复、窗口关闭后任务引擎存活、仓库 IndexedDB 跨窗口访问、Finder 页面及 IPC 权限拒绝。桌面请求适配支持 JSON、二进制及 multipart，不自动重放扣糖请求。

原业务核心的 20 个 Node 回归脚本全部通过；修正一个遗留测试写死旧版本号的问题。迁移/备份代码已接入，继续验证恢复流程与跨平台打包。

## 阶段三：配置迁移与备份

已完成系统文件对话框、按账号原子写入、较新快照合并、库存 ZIP 导出/恢复、配置导出/导入及引擎重新载入。Electron 联调实际写入和恢复了 JSON、ZIP 与 IndexedDB；Google PKCE/state/scope/refresh 路径及退出清理等待通过模拟测试。

WPS 使用本地同步目录或原有手动 ZIP；Google 使用系统浏览器 Desktop app 授权。真实个人云盘授权尚未执行。操作步骤见 [桌面迁移说明](DESKTOP_MIGRATION.md)。

## 阶段四：构建、验证与交付

已生成桌面测试版 0.1.0：Windows x64 安装器/ZIP、macOS Intel 和 Apple Silicon DMG/ZIP，以及原插件配置导出的迁移助手。Windows 与 Mac 安装包由对应系统的 GitHub Actions 构建，Mac 两种架构通过 ad-hoc 签名检查。安装包不包含测试模拟器、QA 数据或开发依赖。

9 项桌面适配器测试、20 个核心 Node 回归脚本及实际 Electron 窗口联调已通过；联调检查登录、派发、完整收队、崩溃恢复、库存与备份、完整应用重启后数据保留。Windows 的旧测试 ESM 路径和启动目录问题、macOS 测试退出时的调试连接竞争已修正。

四阶段均已提交 GitHub。源码与构建方式见 [desktop](../desktop/README.md)，首次迁移见 [使用说明](DESKTOP_MIGRATION.md)，验证记录见 [Desktop build and verification](https://github.com/Richard202019Wang/pokefleet/actions/workflows/desktop.yml)。真实 LPM 和个人云盘的首次授权、实站结果仍待用户设备验收。

设计参考：[Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)、[session partition](https://www.electronjs.org/docs/latest/api/session)、[safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)、[custom protocol](https://www.electronjs.org/docs/latest/api/protocol)。

## 后续恢复修复：0.1.2 / 核心 1.11.12

在原四阶段完成后，整合 main 的 b10e167、d6aa0f7 及本次补强：独立轮换自检、在飞安全唤醒补排、完整请求截止时间、桌面 IPC 取消、延迟检查提示和可见恢复日志。24 个核心回归脚本及 12 项桌面适配器测试通过；原生构建与安装文件见 [0.1.2 交付记录](DESKTOP_RELEASE_0.1.2.md)。代码保存在 [PR #1](https://github.com/Richard202019Wang/pokefleet/pull/1)，等待对具体整合版本的主分支发布确认。

## 桌面 UI 修复：0.1.3

修正从插件继承的固定页面尺寸，改为完整桌面工作区；统一导航、登录页和设置页，重新分区轮换参数。保留原业务核心、应用标识和数据目录。版本与系统对应的手动覆盖更新说明已加入设置页；界面验证和安装文件见 [0.1.3 交付记录](DESKTOP_RELEASE_0.1.3.md)。
