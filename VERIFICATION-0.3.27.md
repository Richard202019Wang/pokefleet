# 0.3.27 验证记录

- 核心回归：46 个测试文件全部通过（包含新增图册/诊断 26 项断言）。期间一个既有 Timer 测试出现 1 ms 时间偏差；单项复查及全量重跑均通过，未修改该功能。
- 桌面单元测试：25 项通过，包含统计连接的账号隔离、句柄隔离、解码失败和令牌不进入诊断。
- Electron 交互：七个标签页、账号卡片直达、账号搜索不隐藏缺失精灵、装扮/背景图片节点、历史与现有分离、极巨化现有持有展示、诊断内容、亮色/深色及 840 像素窗口通过。
- 图片 URL：抽查精灵、派对帽装扮和背景源均返回 PNG；测试环境的 Chromium 外部图片请求失败，因此界面截图展示了加载失败占位，未声称完成全目录图片验证。
- Windows 安装包 7z 完整性检查通过。包内程序版本与 Electron ASAR 完整性资源匹配。
- Mac DMG 7z 完整性检查通过。包内主程序、Info.plist、CodeResources 和资源摘要验证通过。为 ad-hoc 签名，不是 Apple 公证。
- Windows 和 Mac 内部 ASAR 完全一致，194 个源码/核心文件与当前构建输入一致。
- 没有在原生 Windows/macOS 执行安装，也没有使用真实游戏账号执行读取；平台运行和真实场次返回仍需实测。

## 随包目录数量（不是游戏全部收藏总数）

- species: 937
- variants: 1226
- mappedVariants: 1018
- backgroundCombinations: 345
- mappedBackgroundCombinations: 168

Windows/Mac ASAR identical; 194 source/core files match; Desktop 0.3.27 / Core 1.13.25; PE version and ASAR integrity verified.
ASAR SHA256 5bfe2a5fb56e5d7c70bc3cb0a371e81b63d74dc62ad511e8bbae8e5e74b2b46d
ASAR header SHA256 694c6b9f5a6d805a8da61efb62c174844d334b05d632b314928771c3d4805214
