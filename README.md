# PokeFleet Desktop

A local desktop application for LPM account rotation and Pokémon inventory management, available for macOS (Intel and Apple Silicon) and Windows x64. Built with Electron, with a shared business core in `extension/`.

**Current source version: Desktop 0.3.4 / Core 1.13.4.** This cumulative test version includes all changes from 0.3.3. Acceptance testing with real LPM accounts is still required.

## Features

- Independent LPM workspaces with separate logins, runtime state and data.
- Multiple rotation groups with fixed slot allocations, bounded by each LPM's Apex limit. Idle groups do not lend their slots.
- Leader/follower formations, primary and secondary account interactions, independent solo accounts, ordered tasks and symbiosis pages.
- Stamp Rally tracking and bounded rechecks, battle/catch completion protection, recovery, checkpoints and per-account status.
- Local Pokémon and item inventories, account health, Smart Finder, inventory capture and backups.
- Separate configurable Pokémon/item unhealthy thresholds and standalone cleanup using explicit saved presets; existing Rare Candy operations remain available.
- Reusable role presets and saved configuration pages for primary, secondary and solo accounts across symbiosis pages.
- Existing LPM Pokémon artwork, backgrounds and special markers.

## Documentation

| Topic | Guide |
| --- | --- |
| Current features and validation | [0.3.4 release notes](docs/desktop-0.3.4.md) |
| Migration, daily use and backups | [User guide](docs/DESKTOP_MIGRATION.md) |
| Multiple LPM workspaces and fixed-slot groups | [Workspace guide](docs/DESKTOP_MULTI_WORKSPACE.md) |
| In-app updates and installation | [Update guide](docs/DESKTOP_UPDATES.md) |
| Earlier versions and development records | [Documentation index](docs/README.md) |

## Download status

The 0.3.4 core, unit and native UI tests passed on macOS and Windows. Installer builds passed, including ad-hoc signature verification for both Mac architectures. Artifact uploads were subsequently blocked by the GitHub Actions storage quota. Older artifacts have been removed by the owner; upload availability depends on a successful subsequent run.

See [Actions](https://github.com/Richard202019Wang/pokefleet/actions/workflows/desktop.yml) for the current commit. Once uploads succeed, platform test packages appear under **Artifacts** on the run summary. Passing tests alone does not mean packages are available.

Updating `main` and publishing a public Release are separate operations. Version 0.3.4 has not been publicly released, and a source update does not automatically update the in-app release channel.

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
