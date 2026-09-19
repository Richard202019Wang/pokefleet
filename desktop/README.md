# PokeFleet Desktop

Electron runtime for **Desktop 0.3.35 / Core 1.13.33**, sharing the business modules in `../extension`. Supports independent LPM workspaces, fixed-slot rotation groups, standalone inventory windows, configurable capacity cleanup and reusable role presets. See the [current version notes](../RELEASE-NOTES-0.3.35.md).

## Development

Use Node.js 24. Run `npm ci`, then `npm start` from this directory.

| Command | Purpose |
| --- | --- |
| `npm test` | Prepare the core and run desktop unit tests |
| `npm run test:core` | Run shared core regressions |
| `npm run test:desktop` | Exercise real Electron windows with a mocked LPM backend |
| `npm run test:ui` | Validate desktop pages and capture UI previews with mock data |
| `npm run dist` | Build installers for the host platform without publishing |

Native tests require a graphical environment; Linux can use Xvfb. `core/` is generated from the extension source and is not maintained separately.

## Runtime and data

The hidden task renderer survives UI navigation and window reopening. The main process supplies persistent scheduling, replacing the extension's MV3 lifecycle. Node.js is not exposed to web pages; IPC validates callers and network access is restricted by role and destination.

Configuration and checkpoints use SQLite with system safeStorage encryption. Inventories use persistent IndexedDB sessions isolated by LPM workspace. Moving computers requires portable backups and a fresh login; copied encrypted SQLite data may not decrypt on another machine.

## Packaging and updates

GitHub Actions builds natively on Windows and macOS. Mac packages use ad-hoc signatures without Apple Developer notarization; Windows packages do not have a commercial signing certificate. Cross-built Mac archives do not replace native signature verification.

See the [update guide](../docs/DESKTOP_UPDATES.md). Mac updates download the matching DMG for manual application replacement; Windows updates require confirmation before restarting the installer. Source changes alone do not publish updates.

For host and cross-build commands, see [Local packaging](../docs/LOCAL_PACKAGING.md).
