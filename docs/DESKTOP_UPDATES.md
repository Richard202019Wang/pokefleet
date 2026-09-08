# Desktop 0.1.5 软件内更新

更新渠道固定为 `Richard202019Wang/pokefleet-releases`，源码继续保存在私有仓库。Richard 已同意公开分发安装包；Electron 包内代码可被提取。当前连接无法创建仓库或上传 Release，渠道须由仓库所有者完成首次发布后才生效，不能把“代码已接入”当作“新版已上线”。

## 使用方式

- 首次：0.1.4 及更早版本需要手动安装一次 0.1.5。保留原应用名称、用户数据目录和配置，不卸载数据。
- Mac 无 Apple Developer 账号：软件内检查新版、下载当前应用架构对应的 DMG，校验 SHA-512，点击“打开 DMG 安装包”；停止任务并从应用菜单退出，然后把新应用拖入 Applications 替换旧版。这是手动安装更新，不是无感自动替换。首次启动仍可能需要 macOS 系统批准。
- Windows：软件内检查、下载，用户点击“重启安装”。先确认轮换收队、独立作业、库存采集及请求已结束，冻结新操作后再次检查。安装失败会恢复操作。
- 启动 30 秒后及每 6 小时自动检查；也可在桌面设置立即检查。下载由用户点击，普通退出不会自动安装。
- 校验、网络和超时错误显示在设置页，并写入用户数据目录 `logs/updater.log`。尚无公开 Release 时显示检查失败，不冒充已是最新版。

## 单窗口工作空间

左侧控制台、仓库中心、桌面设置，以及菜单和控制台内仓库入口，复用同一个窗口。点击当前页面不重新加载；切回控制台保留选中的标签和已保存的轮换配置。切页前等待表单保存完成。隐藏任务引擎不随页面切换重启，关闭窗口仍继续后台运行。

## 发布

发布前自动把文件名中的空格转换为清单使用的连字符，并校验每个文件的 SHA-512。只发布安装包、`latest.yml`、`latest-mac.yml` 和 blockmap，不能把源码、QA 截图、用户数据或凭据放进公开安装包仓库。

首次可使用交付的发布包及 `publish-release.py`：在所有者电脑使用 GitHub CLI 登录后运行。脚本先核对固定 CI 构建的来源提交及成功状态，下载安装包，再校验全部文件的 SHA-512，确认仓库属于 Richard、且独立于源码仓库；仓库不存在时创建公开安装包仓库。上传到草稿，全部成功后发布；正式版本不能覆盖，失败的草稿可重新运行续传。首次完成后无需给收件人 GitHub token。首次发布工具须在 CI 安装包的 7 天保留期内运行；发布成功后的 Release 不受此期限影响。

后续自动构建发布：

1. 将审阅通过的代码合并至 main；当前工作仍保存在 PR 1，不自动变更 main。
2. 在源码仓库 Secrets 配置 `POKEFLEET_RELEASE_TOKEN`，仅授予公开安装包仓库 Contents 写权限，不放入客户端。
3. 修改 desktop/package.json 与 package-lock.json 的版本，以及 `docs/DESKTOP_UPDATE_RELEASE_NOTES.md`。
4. 运行 Actions 的 `Publish desktop updates`。默认目标为上述公开仓库，`include_macos=true`，`mac_signed=false`；不需要 Apple 证书。`publish=true` 会在所有平台构建和清单校验成功后发布；false 仅生成草稿。
5. 只有发布高版本 Release 才会给已安装软件提供更新；单纯推送源代码不等于发布。

如将来获得 Developer ID，可启用 `mac_signed=true`，配置 MAC_CSC_LINK、MAC_CSC_KEY_PASSWORD、APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD、APPLE_TEAM_ID。正式签名包允许原生重启安装；旧的临时签名版本仍通过 DMG 手动迁移。不要在聊天或源码中提供密钥。

## 验证范围

21 项桌面回归包含实际更新清单读取、架构选择、SHA-512 错误拒绝、重试、超时和安装保护。原生 smoke 验证窗口数量、同页不重载、切页后配置/任务保留，以及备份、恢复和升级按钮。Mac DMG 下载使用固定 electron-updater 6.8.9 的校验与缓存机制，不经过要求 Developer ID 的原生 Squirrel 安装器。真实公开渠道跨版本更新仍须首次发布后验收。
