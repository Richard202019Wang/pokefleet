# Verification — Desktop 0.3.68 / Core 1.13.66

- Full core regression: 78 test files passed; final focused daily/identity/Lucky/name-reader run: 44 assertions passed.
- Desktop Node tests: 25 passed.
- New 12-test name-reader suite: cold-cache mapping, untouched online sessions, missing-only/forced refresh, login-bound cache, protected/main exclusions, removed identities, other operation locks, failed-only retry, stop during reading, restart/resume, uncertain disconnect, diagnosis, and updater/workspace-removal guards.
- Electron end-to-end: friends initially unmatched; real fake-API player reads; one empty-name response fails without creating an empty mapping; retry only that account; range/progress survive page reload; both accounts rematch automatically; original friend timestamps, interaction and Lucky flags preserved; Lucky clipboard includes both game names and login accounts.
- Existing 0.3.67 Electron regression: daily draft persistence, Lucky search/copy with already-interacted friends, power ranges/search/persistence and empty-selection rejection passed.
- UI screenshot inspected with Chinese fonts installed; pagination, progress, identity fields and controls render without overlap.

Native Windows/macOS installation and real account operations were not performed. Windows is unsigned; macOS is ad-hoc signed and not Apple notarized.

Packaging: 246 source/core files match both ASARs; Windows PE metadata/integrity and macOS ad-hoc seals passed. Final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 554 files.
