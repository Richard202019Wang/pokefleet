# PokeFleet

Private automation and inventory-management project.

## Repository layout

- `extension/` — Chrome extension source (current extension: v1.11.12; migration baseline: v1.11.6)
- `tests/` — regression tests for the extension core
- `docs/` — validation notes and migration decisions
- `desktop/` — Electron desktop runtime, native adapters, tests and packaging

## Safety

Do not commit account exports, backups, tokens, credentials, database files, or release ZIPs. The root `.gitignore` covers the usual local artifacts; keep any new sensitive data outside the repository.

## Current work

The desktop runtime reuses the extension business core and provides native storage, scheduling, IPC, OAuth and backup adapters. See [migration and usage](docs/DESKTOP_MIGRATION.md), [verified progress](docs/DESKTOP_PROGRESS.md), and [Desktop 0.1.0 delivery](docs/DESKTOP_RELEASE_0.1.0.md). Native Windows/macOS CI exercises real Electron windows with a mock backend and builds installation packages. This is a first desktop test build; real LPM accounts, OS credential-store permissions and personal cloud authorization still require acceptance on the user's device.

## v1.11.7

Task-priority background inventory capture, independent capture controls, inventory-only runs, and persistent Smart Finder account exclusions. See [release notes](extension/UPDATE_v1.11.7.md) and [validation](docs/VALIDATION_v1.11.7.md).

## v1.11.8

Whole-batch Raid/Max status monitoring with optional count/percentage thresholds, optional timeout, confirmation and observation mode. Smart Finder can search only selected accounts while preserving exclusions. See [release notes](extension/UPDATE_v1.11.8.md) and [validation](docs/VALIDATION_v1.11.8.md).

## Version delivery

Latest: extension v1.11.11 / desktop 0.1.1 repairs missed Fleet wakeups and bounds stalled API responses through the entire body read. Recovery is visible in logs and configured notifications, without starting a parallel task chain. See [release notes](extension/UPDATE_v1.11.11.md) and [validation](docs/VALIDATION_v1.11.11.md).

For each completed and verified version, commit the source, regression tests and release notes to this repository, and provide Richard with the commit link and the separately delivered installation ZIP. This is the owner's standing preference; do not commit ZIPs or account data.

Current recovery integration: extension **1.11.12** / desktop **0.1.2**. See [update notes](extension/UPDATE_v1.11.12.md), [validation](docs/VALIDATION_v1.11.12.md), and [desktop delivery](docs/DESKTOP_RELEASE_0.1.2.md).
