# PokeFleet Desktop

Electron 桌面运行环境，当前桌面版 0.2.1，复用 `../extension` 的 v1.12.1 业务模块。包含站点更新后轮换检查中断的恢复修复。支持多个 LPM 空间与固定名额多车头分组。0.2.1 修复集章生命周期，并支持独立打开仓库与控制台并排查看；见 [本版说明](../docs/DESKTOP_0.2.1.md)。

开发：Node.js 24，执行 `npm ci`，然后 `npm start`。`npm test` 运行桌面适配器测试，`npm run test:core` 运行原业务回归，`npm run test:desktop` 使用模拟 LPM 启动真实 Electron 窗口。Linux 无桌面时可使用 Xvfb。`npm run dist` 在当前系统构建安装包；`core/` 是自动复制的构建产物，不单独维护。

GitHub Actions 工作流配置为在 Windows 和 macOS 原生构建。macOS 使用 ad-hoc 签名，不含 Apple Developer 身份或 notarization；首次打开仍可能需要系统批准。Windows 未配置商业代码签名证书。跨系统编译出的 macOS ZIP 不能代替原生签名验收。

核心配置及断点保存在用户数据目录的 SQLite 中，通过系统 safeStorage 加密；库存继续使用独立持久会话的 IndexedDB。任务引擎运行于独立隐藏 renderer，UI 重开不重启任务；主进程持久化 scheduler 替代 MV3 生命周期。Node.js 不向网页开放，IPC 校验调用来源，网络请求按角色和域名限制，不关闭 webSecurity。

Windows/macOS 使用系统密钥保护本机数据；迁移到另一台电脑需用便携备份重新导入并重新登录，不能复制密文 SQLite 后假定能解密。

软件内更新及一次性发布配置见 [0.1.5 更新模块说明](../docs/DESKTOP_UPDATES.md)。已安装 0.1.3 或更早版本需要手动安装一次接通渠道的新版本；之后软件内检查和下载：Mac 打开 DMG 手动替换，Windows 确认重启安装。
