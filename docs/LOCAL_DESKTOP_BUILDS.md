# PokeFleet 构建方式（不用 GitHub Actions）

GitHub Actions 的 3 个旧构建/发布工作流已从源代码库及发布库移除。今后 `git push` 不应触发云端构建，避免使用 Actions 分钟数和 Artifact 存储。正式安装包仍应发布到 [pokefleet-releases](https://github.com/Richard202019Wang/pokefleet-releases/releases)。

## macOS 本机打包

在 Mac 终端中：

```bash
git clone git@github.com:Richard202019Wang/pokefleet.git
cd pokefleet/desktop
npm ci
npm test
npm run test:training-contract
npm run prepare:core
npx electron-builder --config electron-builder.cjs --mac dmg zip --x64 --arm64 --publish never
```

安装包在 `desktop/dist/`。M 系列和 Intel 分别检查对应 DMG，使用本地签名配置，不代表 Apple Developer ID 公证。

## Windows 本机打包

在 Windows（PowerShell，安装 Node.js 24）中：

```powershell
git clone https://github.com/Richard202019Wang/pokefleet.git
cd pokefleet/desktop
npm ci
npm test
npm run test:training-contract
npm run prepare:core
npx electron-builder --config electron-builder.cjs --win nsis zip --x64 --publish never
```

EXE 安装包在 `desktop/dist/`。建议用 Windows 本机构建，避免 macOS 跨平台打 Windows 的兼容性和签名问题。

## 发布

先完成两平台打包和测试，然后在本机用 GitHub CLI 上传到现有 Releases 仓库（不能只上传 DMG/EXE：自动更新需要对应的 `latest*.yml`、blockmap 等文件，且需执行校验）：

```bash
gh auth login
gh release create v版本号 --repo Richard202019Wang/pokefleet-releases --draft --title "PokeFleet Desktop 版本号"
# 验证完整资产/更新清单后，使用 gh release upload 上传相应文件
# 最后人工确认版本与资产，再取消 draft
```

不要重新启用 Actions 工作流。不要将私有源代码上传到公开发布仓库。

## 清理历史 GitHub Actions Artifacts

```bash
bash scripts/cleanup-actions-artifacts.sh          # 只预览
bash scripts/cleanup-actions-artifacts.sh --delete # 删除两个仓库所有 Actions Artifacts
```

这**不会**删除 GitHub Releases、历史提交或源码。删除后，已产生的账单周期用量不会立刻归零。
