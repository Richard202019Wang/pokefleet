# PokeFleet Desktop 0.1.1 / 插件 1.11.11

在已完成的四阶段桌面迁移基础上，修复轮换检查停止后的唤醒恢复、完整响应超时与桌面请求取消。插件和桌面复用同一份 v1.11.11 核心；本次不增加独立多组或多 LPM 并行。

## 构建与验证

安装包来自提交 `d6aa0f7b9c4c9dd242ca1414386d1638babc6c90`，对应 [Windows / macOS 原生构建](https://github.com/Richard202019Wang/pokefleet/actions/runs/34138901916)。两个系统的构建、12 项桌面适配器测试、22 个核心回归文件和真实 Electron 窗口联调全部通过。

窗口联调用模拟 LPM 验证登录、任务派发与收队、引擎崩溃恢复、配置导入、库存备份恢复和应用重启。三个架构包内的版本及关键恢复代码均与提交源码核对一致。Mac Intel / Apple Silicon 应用通过 ad-hoc 签名验证；未配置 Apple Developer 公证或 Windows 商业代码签名。

没有登录真实 LPM、消耗 Candy 或发送真实 Discord 消息。旧版过期唤醒不恢复已离线复现，但截图不能确定当时站点更新的具体 HTTP 返回。详见 [修复验证](VALIDATION_v1.11.11.md)。

## 安装文件

| 文件 | 用途 | SHA-256 |
| --- | --- | --- |
| PokeFleet_v1.11.11_UpdateRecovery.zip | 原插件更新，含桌面迁移入口 | `f788cce424b646a78875252435d47553c24725fc580c7c95ec61d41774d793d6` |
| PokeFleet_Desktop_0.1.1_macOS_AppleSilicon.dmg | Mac M 系列 | `68301dfa577495016ed9580256eabc34e01363b46155febeb1c27be2a518570b` |
| PokeFleet_Desktop_0.1.1_macOS_Intel.dmg | Mac Intel | `e5bf3ed9dddc544e214e2b46dd6fb0d7b82034df6d3374d0438d2aa240d78e7a` |
| PokeFleet_Desktop_0.1.1_Windows_x64_Setup.exe | Windows x64 | `5a170b6ce31a842e7e3fb0e524d7217c1106c55e471e192743811f416787a611` |

安装文件单独交付，不提交到 Git 源码树。

插件更新请覆盖原插件文件夹并重新加载，保留原扩展身份，不要先卸载或清除数据。首次迁移桌面按 [迁移与使用](DESKTOP_MIGRATION.md) 导出配置和库存，停止旧插件任务，再导入桌面版并登录。已安装 0.1.0 的用户可直接更新应用，使用原有空间。

先用少量账号完成一批实站验证；个人云盘授权、系统凭据权限和实站维护恢复需要在用户设备确认。
