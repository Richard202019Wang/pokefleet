# Desktop 0.1.4 软件内更新

0.1.4 加入 electron-updater 6.8.9：启动 30 秒后检查，此后每 6 小时检查；侧栏提示新版；设置页检查、下载、显示进度和重启安装。下载与安装均由用户确认，关闭窗口和普通退出不会自动安装。失败原因显示在设置页，并记录到用户数据目录 logs/updater.log（轮转，下载 URL 脱敏）。

安装前确认轮换已收队、没有运行/等待/暂停的独立作业、没有未结束的采集和请求。临近安装时冻结新操作和预约投递，再检查一次。拒绝安装保留下载包，解除冻结；安装器报错也恢复调度。不会借更新重放任务或扣糖请求。配置、登录数据和库存仍使用原路径。

## 当前交付边界

功能代码与发布流程已加入；尚未配置实际公开二进制仓库和 Apple Developer ID 证书。普通 CI 构建会明确显示“尚未接入更新发布渠道”，不会假装已是最新版；未正式签名的 Mac 包禁止自动下载/安装更新。开发运行默认不联网检查。

0.1.3 及更早没有更新模块，必须手动安装一次**已配置渠道且正式签名的 Mac 首版**（Windows 无需 Apple 签名），之后才能接收新版。请勿把未接通渠道的预览包称为自动更新已上线。Mac 的签名身份应保持一致；现有 ad-hoc 包必须手动替换为 Developer ID 签名包。

## 一次性发布配置

1. 保持 `Richard202019Wang/pokefleet` 私有。由 Richard 确认后创建同账号下单独的公开二进制仓库，例如 `Richard202019Wang/pokefleet-releases`。安装包可公开下载；Electron 安装包包含可提取的应用代码，因此“源码仓库私有”并不等于二进制里的代码保密。未获确认前不创建/发布公开仓库。
2. 在私有源码仓库设置 `POKEFLEET_RELEASE_TOKEN`：仅授予二进制仓库 Contents 写权限的 fine-grained token。它只用于 GitHub Actions 发布，不进入安装包，不要求用户提供 token。
3. Mac 正式发布还需仓库 Secrets：`MAC_CSC_LINK`（Developer ID Application 的 p12 文件 base64）、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。在 GitHub Secrets 中设置，不通过聊天发送私钥/密码。工作流使用签名、公证、codesign 和 stapler 验证；缺少凭据会停止构建，不降级成临时签名并冒充自动更新包。
4. 合并审阅完成的代码后，在 Actions 运行 `Publish desktop updates`，输入已批准的公开仓库；`include_macos` 决定是否构建签名 Mac 包；`publish=false` 先生成草稿供审阅。`publish=true` 才会在校验全部安装包后上线供客户端检查。默认 PR 验证流程没有发布权限，也不注入签名凭据。

## 每次推送新版

- 修改 desktop/package.json 和 package-lock.json 的版本，并更新 DESKTOP_UPDATE_RELEASE_NOTES.md。
- 运行发布工作流；自动原生构建 Windows NSIS、Mac Intel/Apple Silicon DMG 与 ZIP，生成 latest.yml / latest-mac.yml / blockmap。
- 校验清单版本、每个资产 SHA-512、文件大小和两种 Mac ZIP；只上传安装包、latest 清单和 blockmap，不上传调试配置、源码 ZIP、用户数据或凭据。
- 发布对应 `v<version>` Release 后，已安装且配置相同渠道的客户端将在下次检查时看到更新，也可立即点击“检查更新”。单纯 git push 不是发布。
- 不覆盖已有正式版本；修复发布失败或撤回版本时使用更高版本号。若只发布 Windows，后续新增 Mac 用更高版本，避免重复创建同一个 tag。

## 验证

Node 回归包含实际 electron-updater 读取本机测试源、下载、拒绝 SHA-512 错误及重试；不执行测试安装包。状态测试覆盖并发、超时、迟到事件、未配置渠道、未签名 Mac、运行中拒绝安装与安装失败恢复。原生 Electron smoke 覆盖设置页按钮、下载完成提示、运行中保护和模拟安装失败后的可用性。真实 GitHub Release 跨版本安装和 Mac 签名升级仍需配置渠道/证书后验证，不能用模拟测试代替。

官方参考：https://www.electron.build/docs/features/auto-update/ 。本项目锁定 6.8.9，使用 autoInstallOnAppQuit=false；不混用 v7 的 autoInstallEvent 接口。

验证记录：19 项桌面测试、24 组核心回归通过；Windows/macOS 原生 smoke 和打包通过 [CI 34150267835](https://github.com/Richard202019Wang/pokefleet/actions/runs/34150267835)。运行验证版本 ccef3025c045e3c998a8037cefad943d40a464ee；之后仅调整侧栏提示按钮的 CSS 与文档。原生测试发现并修正了原始 Fleet 的 teardownDone 与界面 stopCleanup.done 字段差异，以及取消安装后返回旧 busy 状态的问题。截图检查完成。普通 CI 包仅作构建验证，尚未配置真实更新渠道；未作为自动更新首版发布。
