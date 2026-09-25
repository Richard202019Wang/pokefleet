# PokeFleet Desktop 0.3.57

特征字母与编号穿插取名：保留原编号数字顺序，自动抽取原标识字母并混入随机字母，5 位编号对应 10–12 位全名；改名、精灵培养、智能用糖、轮换 Candy 和按账号飞坐标可选串行或最多 20 号并发。成功改名保护、进化门槛、资源预算和滚动修复继续保留。详见 [更新说明](RELEASE-NOTES-0.3.57.md)。

# PokeFleet Desktop

A local desktop application for LPM account rotation and Pokémon inventory management, with this release packaged for macOS Apple Silicon and Windows x64. Built with Electron, with a shared business core in `extension/`.

**Current source version: Desktop 0.3.57 / Core 1.13.55.** See [0.3.57 release notes](RELEASE-NOTES-0.3.57.md) for interleaved account digits and recognizable randomized letter fragments; existing selectable cross-account concurrency is retained. Prior disconnect, reservation and search improvements are retained.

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
