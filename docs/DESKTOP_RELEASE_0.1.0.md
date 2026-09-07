# PokeFleet Desktop 0.1.0

首个桌面测试版，复用扩展 v1.11.10 的业务核心。四阶段完成：桌面运行基础、核心功能接入、配置及库存迁移、跨平台验证和安装包。未登录用户真实 LPM、未扣糖、未发送真实通知。

## 已交付安装文件

| 文件 | 系统 | SHA-256 |
| --- | --- | --- |
| PokeFleet_Desktop_0.1.0_Windows_x64_Setup.exe | Windows x64 | `32547583fcd3eef26d4dd0edf12d49693bba90fced08f1bdcb2f30e0243e722b` |
| PokeFleet_Desktop_0.1.0_macOS_AppleSilicon.dmg | Mac M 系列 | `b1156f4c2fa21cbb3a84d1120e6aafa8e740ff40a8eff7630822694a683ea210` |
| PokeFleet_Desktop_0.1.0_macOS_Intel.dmg | Mac Intel | `89534dcd58ead6c1f525fcb53a6885017ba79ba8cdfa353f1177f8bbdf70e96f` |
| PokeFleet_Extension_1.11.10_MigrationHelper.zip | 原插件迁移助手 | `9695a24a4e49f94853474c0899d8c6c1365d23996f325dfbe73c882c1ece1943` |

安装文件通过本次会话单独交付，不提交到 Git 源码树。Windows 安装器来自 `8c7eced8ff2dcb066944d60562574680811eadb8` 的原生 Windows 构建；Mac 两个 DMG 来自 `ff14f108f25ab6d52a3b75563bfe9033a6cb05f1` 的原生 Mac 构建。之后的提交修正跨平台测试路径和测试退出等待，未更改这些安装包内的运行时代码。后续重新构建的压缩包因构建时间不同，文件哈希可以不同。

## 验证

- 9 项桌面适配器测试，20 个原业务核心 Node 回归脚本。
- Windows / macOS CI 中的真实 Electron：模拟登录、上号与派发、完整收队、引擎崩溃恢复、跨窗口库存、JSON/ZIP 备份恢复、配置导入、整程序重启后配置和库存保留。
- macOS Intel / Apple Silicon 应用通过 ad-hoc 签名检查；不含 Apple Developer 公证。Windows 未配置商业代码签名。
- CI 记录：[Desktop build and verification](https://github.com/Richard202019Wang/pokefleet/actions/workflows/desktop.yml)。

## 第一次使用

按 [迁移与使用](DESKTOP_MIGRATION.md) 导出旧插件配置和库存，再导入桌面版。不要先卸载旧插件；迁移助手覆盖原插件目录后重新加载。桌面版重新登录 LPM，并重新填写通知及个人云盘授权设置。

先验证少量账号的一批真实任务，再扩大范围。系统凭据存储、真实账号状态、个人 Google 授权和 WPS 云端同步，均需在用户设备上确认。本版保留现有共生页和保留账号规则；独立多组与多个 LPM 同时运行尚未开放。
