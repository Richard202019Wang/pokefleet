# PokeFleet

Private automation and inventory-management project.

## Repository layout

- `extension/` — Chrome extension source (current extension: v1.11.7; migration baseline: v1.11.6)
- `tests/` — regression tests for the extension core
- `docs/` — validation notes and migration decisions
- `desktop/` — planned Electron desktop-app workspace

## Safety

Do not commit account exports, backups, tokens, credentials, database files, or release ZIPs. The root `.gitignore` covers the usual local artifacts; keep any new sensitive data outside the repository.

## Current work

The next engineering stage is an Electron desktop foundation that reuses the REST/API business logic while replacing Chrome-only storage, alarms, and messaging adapters.

## v1.11.7

Task-priority background inventory capture, independent capture controls, inventory-only runs, and persistent Smart Finder account exclusions. See [release notes](extension/UPDATE_v1.11.7.md) and [validation](docs/VALIDATION_v1.11.7.md).
