# 0.3.33 验证记录

50 个核心回归文件通过。新增测试覆盖：旧本地预设清理、关联分配清理、旧配置页载入/导入/导出、14 项输入仅导入 13 项有效预设、重复导入保持 ID、Researcher 旧名称兼容、不支持类型单独导入、非法 JSON 提示、routing 正常保留。

Electron 实际界面验证通过：导入数量为 13，routard 只出现在“已忽略”说明中，不出现在预设库；重复导入仅更新原有预设；仅含不支持项的文件不会改变有效预设；重新加载后结果保持。浅色界面截图已检查。

Windows EXE 和 Mac DMG 完整性检查通过。从实际安装包中提取验证：两端 app.asar 完全相同，199 个桌面/核心文件逐一匹配源码；Windows PE 版本、ASAR 完整性字段通过；Mac Mach-O 代码页、Info.plist、CodeResources 和被封存资源哈希通过。

版本：Desktop 0.3.33 / Core 1.13.31 / Electron 44.2.0。
ASAR SHA-256：2fcb989a39cdb39c4ce1c6d76c300d6b81bd3edcb806e73fa7253e9a99e8adea
ASAR header SHA-256：0fdd723ccfe5a62ba6b5465455317977042c5dc51e29c3bfc0aa82b58a7d7002

测试使用模拟业务服务及测试预设，没有使用真实游戏账号。没有在原生 Windows/macOS 上安装或运行。Windows 未签名，Mac 为 ad-hoc 签名且未 Apple 公证。安装包内部验证不等于原生安装验证。
