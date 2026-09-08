# PokeFleet Desktop 0.1.2 / 插件 1.11.12

整合 main 的 `b10e167`、`d6aa0f7` 及本次补强，并保留 `fc591dc` 中的 0.1.1 发布记录。四阶段桌面迁移已经完成；本次完成的是 LPM 更新期间恢复问题的整合修复。后续文档整合没有改变已验证的运行代码或安装文件。

实现提交：`b6ee9f22d4a7963e2557abc0861249b5dc7bfbfb`。原生 CI 检出的 PR 合并提交为 `3f6c875828883e3d9c82c53747374aac9e40ad6c`，两者完整源码树均为 `fdb44ded99f1578e0d282867d91af9b5e978fe2f`，已核对一致。

## 安装文件

| 文件 | SHA-256 |
| --- | --- |
| PokeFleet_Desktop_0.1.2_Windows_x64_Setup.exe | `44ef36d909ce1ec3f0a0d34fe912c9b1eb03d31c8c9cfe6a39bd34e96c75499f` |
| PokeFleet_Desktop_0.1.2_macOS_AppleSilicon.dmg | `db5396da124092cf46f5496854658b1bc41a3695549b7d9cd0fe1d61ed7f2e25` |
| PokeFleet_Desktop_0.1.2_macOS_Intel.dmg | `44da3f11e097372ea6bccb2b1936c46c5de75ff66bc41ed7a1e093e2b31340c0` |
| PokeFleet_v1.11.12_LpmRecovery.zip | `62f214312680fce677fd5e548c19a9ffe23261e3150c8d9cbd47479a3999dc4e` |

安装文件单独交付，不放入 Git 源码树。原始 Windows/macOS 构建压缩包已与 GitHub artifact SHA-256 一致，并通过 ZIP CRC 校验；上表哈希对应从中提取、仅重命名后的安装文件。

## 验证结果

- 24 个核心 Node 回归脚本、12 项桌面适配器测试通过。
- Windows/macOS 上的实际 Electron 联调通过：模拟 LPM 登录、派发、正常收队、引擎崩溃后恢复原批、库存与备份、整个程序重启后保留配置及库存。
- Windows x64 安装器/ZIP、macOS Intel 和 Apple Silicon DMG/ZIP 构建成功；两个 Mac 应用均通过 ad-hoc 签名验证。
- [完整 CI 记录](https://github.com/Richard202019Wang/pokefleet/actions/runs/34139394299)。此前 PR 构建跳过 ad-hoc 签名的问题已修正，只对本仓库 PR 启用，无签名密钥，保留 fork 保护与签名检查。

## 交接状态

最终整合版保存于 [PR #1](https://github.com/Richard202019Wang/pokefleet/pull/1)，未由本次工作直接发布到 main。自动审批要求先获得对此具体 PR 的明确确认。

插件更新与 [首次桌面迁移](DESKTOP_MIGRATION.md) 见对应说明。Mac 无 Apple Developer 公证、Windows 无商业签名；首次启动可能需要系统批准。未执行真实 LPM 登录、扣糖或真实通知，个人云盘/系统权限和实站恢复表现仍需用户设备确认。
