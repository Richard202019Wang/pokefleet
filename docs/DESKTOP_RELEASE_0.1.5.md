# Desktop 0.1.5 验证与交付

单窗口工作空间、保留控制台轮换表单与标签、独立后台任务、无 Apple 证书的 Mac DMG 检查/下载/校验/打开流程已完成。Windows 沿用确认后重启安装。

- 验证提交：3c41d52bc76f6b380cffc1dc15035c20c18c1539。
- 源码树：d74796bf809411834c13727189933f78bdd9868b。
- CI 合并提交：2a8f2b5f8819981daf42865f29cd3e9df7df7668，源码树一致。
- Windows/macOS 构建、21 项桌面测试、24 组核心回归、原生 Electron smoke、Mac 两架构 ad-hoc 签名检查全部通过：https://github.com/Richard202019Wang/pokefleet/actions/runs/34154838018 。
- 原生验证覆盖同一窗口 ID、窗口数量、重复点击不刷新、表单/标签保存、切页后轮换 ID 不变，以及崩溃恢复、收队、备份与重启数据保留。Mac 手动 DMG 按钮及 Windows 安装保护均通过。
- 已核对实际安装包内更新渠道和 Mac 模式；本地下载的 CI 归档 SHA-256 与 GitHub 元数据一致，所有发布安装包的 SHA-512、大小与 latest 清单一致。
- GitHub 安全文件名与本地含空格文件名在发布前统一。Mac CI 归档只包含安装包与更新元数据，按架构拆分。
- 发布脚本 4 项离线回归通过：创建草稿后上传发布、损坏文件拒绝、上传失败不发布、固定成功构建来源后下载。测试未创建真实仓库或 Release。

安装包与校验清单见 DESKTOP_RELEASE_0.1.5.json。最终跟进仅更新发布脚本与交付文档，不更改应用运行代码。

## 首次公开发布尚待完成

Richard 已批准独立公开安装包仓库。当前 GitHub 连接没有创建仓库/Release 或上传 Release 资产的能力。交付 PokeFleet-Publish-0.1.5.zip，由 Richard 在电脑上使用 gh auth login 登录后运行 publish-release.py。脚本固定下载上述成功构建，逐文件校验，再创建 Richard202019Wang/pokefleet-releases 并发布 v0.1.5。构建下载须在 2026-09-14 前完成；成功发布后的 Release 不受 CI 保留期影响。

公开仓库、Release 尚未由本任务创建，不能声称真实更新已上线；真实跨版本升级仍需上线后验收。源码保持私有且工作仍在 PR 1。Mac 0.1.5 使用 ad-hoc 签名并手动安装 DMG，不是 Developer ID 原生自动替换。
