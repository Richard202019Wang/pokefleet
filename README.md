# PokeFleet

Private automation and inventory-management project.

## Repository layout

- `extension/` — Chrome extension source (current extension: v1.13.4; migration baseline: v1.11.6)
- `tests/` — regression tests for the extension core
- `docs/` — validation notes and migration decisions
- `desktop/` — Electron desktop runtime, native adapters, tests and packaging

## Safety

Do not commit account exports, backups, tokens, credentials, database files, or release ZIPs. The root `.gitignore` covers the usual local artifacts; keep any new sensitive data outside the repository.

## Current work

Desktop 0.3.4 is a cumulative test build on 0.3.3. It adds configurable Pokémon/item unhealthy thresholds, standalone cleanup with explicit saved presets, and reusable main/secondary/solo role presets across symbiosis pages. See [current version notes](docs/desktop-0.3.4.md). Public binary publication remains a separate owner action.

The desktop runtime reuses the extension business core and provides native storage, scheduling, IPC, OAuth and backup adapters. See [migration and usage](docs/DESKTOP_MIGRATION.md), [verified progress](docs/DESKTOP_PROGRESS.md), and [Desktop 0.1.3 delivery](docs/DESKTOP_RELEASE_0.1.3.md). Native Windows/macOS CI exercises real Electron windows with a mock backend and builds installation packages. This is a desktop test build; real LPM accounts, OS credential-store permissions and personal cloud authorization still require acceptance on the user's device.

## v1.11.7

Task-priority background inventory capture, independent capture controls, inventory-only runs, and persistent Smart Finder account exclusions. See [release notes](extension/UPDATE_v1.11.7.md) and [validation](docs/VALIDATION_v1.11.7.md).

## v1.11.8

Whole-batch Raid/Max status monitoring with optional count/percentage thresholds, optional timeout, confirmation and observation mode. Smart Finder can search only selected accounts while preserving exclusions. See [release notes](extension/UPDATE_v1.11.8.md) and [validation](docs/VALIDATION_v1.11.8.md).

## Version delivery

Historical baseline: extension v1.11.12 / desktop 0.1.3 integrates all current main recovery fixes, preserves in-flight safety wakeups, and bounds battle reads and desktop cancellation. Desktop 0.1.3 adds a full-window workspace, responsive navigation, centered login and in-app manual update instructions. See [desktop update notes](docs/DESKTOP_RELEASE_0.1.3.md), [core release notes](extension/UPDATE_v1.11.12.md) and [validation](docs/VALIDATION_v1.11.12.md).

For each completed and verified version, commit the source, regression tests and release notes to this repository, and provide Richard with the commit link and the separately delivered installation ZIP. This is the owner's standing preference; do not commit ZIPs or account data.
