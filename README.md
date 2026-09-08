# PokeFleet Desktop

本地运行的 LPM 账号轮换与宝可梦仓库管理工具，支持 macOS（Intel / Apple Silicon）和 Windows x64。桌面版基于 Electron，复用 `extension/` 中的业务核心。

**当前源码：Desktop 0.3.4 / 核心 1.13.4。** 这是包含 0.3.3 全部改动的累积测试版，真实 LPM 使用仍待设备验收。

## 功能

- 多个 LPM 空间独立登录、运行和保存数据；固定名额多组轮换，按各自 Apex 上限执行，闲置组不出借名额。
- 车头/跟随、大号与副号互动、独立小号、共生任务页、任务顺序和预设配置。
- 集章活动追踪与有限复查、战斗/抓捕收尾保护、异常恢复、断点和逐号运行状态。
- 本地精灵与道具仓库、账号健康、Finder、库存采集及配置/库存备份。
- 精灵、道具 unhealthy 阈值分别自定；选定账号后按明确预设单独清理精灵或背包，保留 Rare Candy 操作。
- 大号、副号和独立小号复用已保存配置页或共享角色预设，共生各页保留自己的账号与人数。
- 精灵贴图、背景与特殊标记沿用现有 LPM 资源。

## 从这里开始

| 需要 | 文档 |
| --- | --- |
| 了解 0.3.4 新功能及验证结果 | [当前版本说明](docs/desktop-0.3.4.md) |
| 安装后使用、迁移、备份和换电脑 | [迁移与使用](docs/DESKTOP_MIGRATION.md) |
| 配置多个 LPM 和固定名额分组 | [多空间与分组](docs/DESKTOP_MULTI_WORKSPACE.md) |
| 软件内检查更新与安装方式 | [更新说明](docs/DESKTOP_UPDATES.md) |
| 查旧版本和构建记录 | [文档目录](docs/README.md) |

## 安装包状态

0.3.4 的 Mac / Windows 核心、单元和原生窗口测试通过，安装包编译通过，Mac 两种架构签名检查通过。此前安装包上传因 GitHub Actions 制品存储额度不足失败；旧制品已由用户清理，是否恢复上传以新构建结果为准。

前往 [Actions](https://github.com/Richard202019Wang/pokefleet/actions/workflows/desktop.yml) 查看当前提交的构建。成功上传后，运行详情页底部的 **Artifacts** 提供各平台测试包。仅看到绿色测试步骤不代表安装包已上传。

源码更新到 `main` 与公开 Release 发布分别处理。0.3.4 尚未公开发布，软件内更新渠道不因此自动升级。

## 从源码运行与构建

需要 Node.js 24 和 npm。在仓库目录执行：

```bash
cd desktop
npm ci
npm start
```

验证与构建：

```bash
npm test
npm run test:core
npm run test:desktop
npm run dist
```

原生窗口测试需要桌面图形环境；安装包应在对应的 macOS / Windows 环境构建。`dist` 使用 `--publish never`，不会自动发布 Release。

## 仓库结构

| 路径 | 用途 |
| --- | --- |
| `extension/` | 共用业务核心与原插件界面；核心修改在这里维护 |
| `desktop/` | Electron 运行环境、原生适配、测试与打包 |
| `tests/` | 业务核心回归测试 |
| `docs/` | 使用说明、版本说明与历史验证记录 |
| `.github/workflows/` | 原生测试、构建与发布相关工作流 |

桌面构建自动从 `extension/` 生成 `desktop/core/`，不要手工维护生成目录。账号导出、密码、Token、数据库、备份及安装包不提交到源码仓库。

每个完成的版本同步保存源码、回归测试和版本说明；安装包单独交付。当前自动化使用模拟服务，不向真实 LPM 派发任务或发送测试通知。
