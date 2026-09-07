# PokeFleet Desktop 0.1.3

本版修复桌面界面仍被限制在插件的 780 × 600 区域内的问题。桌面样式在插件样式之后加载，同时覆盖 html 与 body 的尺寸。控制台、仓库与设置采用统一侧边导航，登录页在完整窗口内居中，轮换参数按批次节奏和战斗收队分区，并在窄窗口下排列为单列。

共享插件核心仍为 1.11.12，保留之前的 LPM 更新恢复修复。应用标识 `com.richard.pokefleet`、`PokeFleet Desktop` 名称、primary 空间、数据目录规则与存储格式均保持原值，覆盖安装继续读取原数据。本版没有在线自动更新器；设置页提供当前版本与对应系统的手动更新步骤。

## 更新已安装的软件

### macOS

1. 结束当前任务并确认收队；从 PokeFleet 应用菜单退出。点击窗口红点只会隐藏窗口，后台仍在运行。
2. 下载与你电脑匹配的 DMG：关于本机显示 Apple M 芯片时选 Apple Silicon，显示 Intel 处理器时选 Intel。
3. 打开新版 DMG，将 PokeFleet Desktop 拖入“应用程序”。系统询问时选择“替换”。
4. 从“应用程序”重新打开 PokeFleet，不要一直从挂载的 DMG 内运行。
5. 打开“桌面设置”，确认显示 Desktop 0.1.3，并检查原来的配置、登录账号和仓库。

### Windows

结束任务并从应用菜单退出，运行新版 Setup.exe，安装到原位置。重新打开后在桌面设置中核对版本。

正常覆盖更新无需再次从插件导入，也无需重新导入库存。更新前可以导出配置与库存留一份备份；请保留原应用数据目录。当前 Mac 应用使用 ad-hoc 签名，未做 Apple Developer 公证，Windows 包未配置商业签名。

## 验证

原生 Electron 检查覆盖 840、1400、1920 宽度的页面填充、登录居中、六个控制台页面的水平溢出、轮换按钮可达性，以及仓库与设置的浅色/深色截图。现有登录、任务、恢复、备份和重启保留数据的联调也继续执行。最终 Windows 与 macOS 原生联调、24 个核心回归脚本、12 项桌面适配器测试、安装包构建以及两个 Mac 应用的 ad-hoc 签名验证全部通过。实际截图已经检查，包括轮换顶部、参数区、窄窗口、浅色与深色，以及登录、仓库和设置页。

实现提交：`358875b5f133016d097e1644e504cb5e325db766`。原生 CI 检出提交 `85a3473ef11bc1a486aa529dcb841046643d377a`，两者完整源码树均为 `4b340726b74da2463af36601e3d1733670b375cd`，已核对一致。后续交接文档不改变运行代码。

[完整原生 CI](https://github.com/Richard202019Wang/pokefleet/actions/runs/34147105045)。macOS 托管显示器会限制物理窗口高度，因此还设置 Chromium 视口，完整渲染请求的 840×640、1400×900、1920×1080 布局。

| 安装文件 | SHA-256 |
| --- | --- |
| PokeFleet_Desktop_0.1.3_macOS_AppleSilicon.dmg | `cde3c2c735af01cbb19ba07c1ace1e1a04cc79e3a53974c7833cbfc31de68a6c` |
| PokeFleet_Desktop_0.1.3_macOS_Intel.dmg | `74e86b847e1d1837096c822f7e63782f48107f23758b1006c955b8478554eb19` |
| PokeFleet_Desktop_0.1.3_Windows_x64_Setup.exe | `de5512f394fefbc67dd5ce022799addec21142a81b58c77aa041a9e02cd050ae` |

安装文件从上述原生构建提取，仅更改下载文件名。原始 CI 压缩包均已匹配 GitHub SHA-256 并通过 ZIP CRC 检查。代码与交接保存在 [PR #1](https://github.com/Richard202019Wang/pokefleet/pull/1)。本次专注 UI 和更新说明，没有执行此前尚待确认的 main 合并。
