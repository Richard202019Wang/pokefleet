# PokeFleet Desktop 0.3.82

修复极巨粒子不足暂停未触发单号补位，新增开始收队日志。详见 [更新说明](RELEASE-NOTES-0.3.82.md)。

每日互动新增好友等级筛选、所属大号筛选、等级关系表和分组 TXT 导出。详见 [更新说明](RELEASE-NOTES-0.3.81.md)。

主号、副号与独立小号新增预设内容卡片和“查看预设”，显示当前选择的坐标、抓捕条件及完整任务配置。详见 [更新说明](RELEASE-NOTES-0.3.80.md)。

修复副大号忽略所选预设及旧方案预约沿用旧配置；选择配置后自动生效，派发时显示抓捕规则摘要。详见 [更新说明](RELEASE-NOTES-0.3.79.md)。

每日互动顶部新增大号开送礼物运行进度与日志，逐好友结果折叠；支持一键清空已结束记录。详情见 [更新说明](RELEASE-NOTES-0.3.78.md)。

大号补开送礼物改为所选大号的全部未互动好友，包含未匹配 LPM 的好友，无需勾选小号。详情见 [更新说明](RELEASE-NOTES-0.3.77.md)。

新增背卡编号精确筛选、每日互动小号开礼物排除名单，并修复切回 App 重置页面与仓库搜索状态丢失。详情见 [更新说明](RELEASE-NOTES-0.3.76.md)。

每日互动新增大号定向补开／送礼物；任务与配置新增冒险效果（一次、指定次数、持续开启），支持预设、角色配置与轮换停止清理。详情见 [更新说明](RELEASE-NOTES-0.3.75.md)。

运行中心新增“紧急停止全部”：覆盖本软件全部已登录 LPM 空间，持久阻止新操作，核实远端停止结果后手动解除；旧预约与接力保持暂停。详情见 [更新说明](RELEASE-NOTES-0.3.74.md)。

批量改名按登录账号去重；新增结束并归档批次，恢复暂停后的占用；诊断导出校验完整性。详情见 [更新说明](RELEASE-NOTES-0.3.73.md)。

新增预设批量删除与撤销，以及按统一选择、互动主副号、小号自主分别批量替换共生页预设。完成全量回归与桌面边界检查；保留每日互动和地区接力。详情见 [更新说明](RELEASE-NOTES-0.3.65.md)。

本次修复 LPM 更新／HTTP 502 后收队停摆与停止按钮失效，加入已在 LPM 下线后的手动确认入口。详情见 [更新说明](RELEASE-NOTES-0.3.60.md)。


批量修改改为先选整套预设，再选对应任务；支持替换原预设或另存完整新方案，并按地点简称批量命名，例如互动 日本 → 互动 ny。详见 [更新说明](RELEASE-NOTES-0.3.59.md)。

# PokeFleet Desktop

A local desktop application for LPM account rotation and Pokémon inventory management, with this release packaged for macOS Apple Silicon and Windows x64. Built with Electron, with a shared business core in `extension/`.

**Current source version: Desktop 0.3.81 / Core 1.13.79.** See [0.3.57 release notes](RELEASE-NOTES-0.3.57.md) for interleaved account digits and recognizable randomized letter fragments; existing selectable cross-account concurrency is retained. Prior disconnect, reservation and search improvements are retained.

## Features

- Independent batch Pokémon training: select accounts and species, rank live candidates by attack-IV/IV/CP, complete evolution stages, optional Rare Candy top-ups, shared-resource previews and bounded Fast/Charged TM plans.
- Optional 1–20-account concurrency for rename, training, Candy allocation and per-account coordinate tours; same-account steps stay ordered, with persistent checkpoints and shared budget reservations.
- Persistent training checkpoints, result readback, explicit uncertain-request review, and operation locks shared with rotations.

- Independent LPM workspaces with separate logins, runtime state and data.
- Multiple rotation groups with fixed slot allocations, bounded by each LPM's Apex limit. Idle groups do not lend their slots.
- Leader/follower formations, primary and secondary account interactions, independent solo accounts, ordered tasks and symbiosis pages.
- Selection-first plan editor with task chips, saved-preset choices, ordered task cards and a live execution summary.
- Configurable whole-group Stamp Rally follower reads, with saved interval/concurrency settings and rate-limit backoff.
- Stamp Rally tracking, background bounded rechecks and live follower observations, battle/catch completion protection, recovery, checkpoints and per-account status.
- Local Pokémon and item inventories, account health, Smart Finder, inventory capture and backups.
- Separate configurable Pokémon/item unhealthy thresholds and standalone cleanup using explicit saved presets; existing Rare Candy operations remain available.
- Reusable role presets and saved configuration pages for primary, secondary and solo accounts across symbiosis pages.
- Existing LPM Pokémon artwork, backgrounds and special markers.

## Documentation

| Topic | Guide |
| --- | --- |
| Current features and validation | [0.3.9 release notes](docs/desktop-0.3.9.md) |
| Migration, daily use and backups | [User guide](docs/DESKTOP_MIGRATION.md) |
| Multiple LPM workspaces and fixed-slot groups | [Workspace guide](docs/DESKTOP_MULTI_WORKSPACE.md) |
| In-app updates and installation | [Update guide](docs/DESKTOP_UPDATES.md) |
| Earlier versions and development records | [Documentation index](docs/README.md) |

## Release packages

This delivery includes Windows x64 NSIS and macOS Apple Silicon DMG installers, plus a source ZIP. The public in-app release channel is separate from these locally generated installers. See the release notes for verification and installation limitations.

## Development

Install Node.js 24 and npm, then run from the repository root:

```bash
cd desktop
npm ci
npm start
```

Validation and packaging:

```bash
npm test
npm run test:core
npm run test:desktop
npm run dist
```

Native UI tests require a graphical desktop environment. Build installers on the corresponding macOS or Windows platform. The `dist` command uses `--publish never` and does not publish a Release.

## Repository layout

| Path | Purpose |
| --- | --- |
| `extension/` | Shared business core and original extension UI |
| `desktop/` | Electron runtime, native adapters, tests and packaging |
| `tests/` | Core regression tests |
| `docs/` | User guides, version notes and historical validation records |
| `.github/workflows/` | Native verification, packaging and release workflows |

The desktop build generates `desktop/core/` from `extension/`; edit the source rather than the generated copy. Do not commit account exports, credentials, tokens, databases, backups or installer binaries.

Completed versions retain their source, regression tests and notes in Git. Installers are delivered separately. Automated validation uses mocked services and does not dispatch tasks to real LPM accounts or send real test notifications.
