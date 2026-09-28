# 0.3.65 verification

Scope: existing local source 0.3.64, preset library, shared role presets, symbiosis drafts, scheduling regression, desktop storage/IPC/network/update boundaries, Linux-hosted Electron UI and Windows/macOS payloads.

## Automated checks

- Full core regression: 75 test files, including scheduling, battle/catch tail protection, refill, stopping/recovery, reservations, daily interaction, regional relay, inventory/training/rename and presets.
- New preset bulk suite: 15 tests covering four independent targets, selected pages, preserved accounts/timing/mode, unchanged unrelated roles, ambiguous/missing presets, duplicate choice, old resolved snapshots, task type mismatch, all/selected deletion, undo identity/assignments, stale preview, disk failures and concurrent role saves.
- Desktop node tests: 25 passed; storage/profile isolation, migration, IPC document identity, network allowlist, scheduler/watchdog, file access and update lifecycle included.
- Electron UI: all four selectors; two of three selected pages; actual new coordinates; reload persistence; timing and mode preservation; delete current/saved/role groups and restore exact IDs; light and compact dark modal; no renderer errors.
- Static review: renderer context isolation, disabled Node integration, main-frame IPC origin checks, HTTPS request restrictions/no redirects, encrypted SQLite transactional writes, update/exit gating. No new remote execution or network capability added by this release.

## Packaging checks

Both platform archives carry the same app.asar. Every source/core file is byte-compared against the release; Windows PE version and ASAR integrity are verified. The macOS app's existing ad-hoc code/resource seals are refreshed and checked. The DMG application is compared file-by-file including symlinks against that app. The Windows installer is extracted and its runtime payload compared byte-for-byte.

## Limits

This is a regression and source review, not a guarantee of absence of vulnerabilities or an independent penetration test. No live game account operations, native Windows/macOS installation, or third-party server fault injection were performed. No comprehensive current dependency CVE scan is claimed. Windows is unsigned; macOS is ad-hoc signed and not notarized. Existing schedules and regional relay plans retain their frozen configs until explicitly updated.
