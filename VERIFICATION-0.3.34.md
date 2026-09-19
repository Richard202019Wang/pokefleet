# 0.3.34 验证记录

## 运行逻辑

- 52 个核心回归文件通过，包含新增的门槛判断和完整 Fleet 流程测试。
- 19 个账号、18 个确认完成、门槛 17、1 个缺少胜负计数：复核后可结束本批，未知账号仍为 unknown。
- 完整运行测试验证达标收队早于 150 秒上限；未知账号不会自动补跑；保护账号的任务保持运行。
- 真正的战斗／抓奖励阻止提前收队；全列表读取失败不触发达标；要求全员完成时 18/19 不通过。
- 严格数字字符串可计数；空值、布尔值、负值、非整数不被当成完成；修复字符串 null 任务绑定。
- 24 个桌面单元测试通过。

## Electron 界面

在 Linux Electron 44.2.0、模拟 LPM 下验证运行看板组件：未知 CID、任务 ID、原因可见；重复更新保留展开状态；问题消失后隐藏；实际战斗时显示等待战斗与抓奖励。人工检查浅色 1100×900、深色 780×850 截图。

## 实际安装包

- Windows EXE 与 Mac DMG 均通过 7-Zip 完整性测试。
- 从最终 EXE／DMG 中提取应用文件验证，Windows 与 Mac 的 app.asar 完全一致。
- 199 个程序与核心文件逐一匹配本次源码。
- Desktop 0.3.34 / Core 1.13.32，Windows PE 版本与 ASAR 完整性值一致。
- Mac 主程序代码页、Info.plist、CodeResources 和资源摘要匹配，采用 ad-hoc 签名。
- Windows 首次打包出现 ASAR 尾部复制不完整，已修复复制并重新生成；最终包通过上述逐文件比对。打包脚本现增加完整长度及复制内容检查。

Windows/Mac ASAR identical; 199 source/core files match; Desktop 0.3.34 / Core 1.13.32; PE version and ASAR integrity verified.
ASAR SHA256 89c937fc8b3bdcd98c9174a31d3f6e174d142297a6e5606c53ddd0b00636d9fa
ASAR header SHA256 6bf0c7a4e6d9964bd5138033d36d9a8819f9cf7f7eccab6dfacb406684a04c15

## 验证边界

没有在原生 Windows/macOS 实机安装，也没有连接用户真实 LPM 账号。Mac 未经 Apple 公证；Windows 未签名。用户历史日志没有单个未知账号完整任务字段，因此本报告不声称已确认那次未知的唯一原因。
