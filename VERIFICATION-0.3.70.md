# Verification — Desktop 0.3.70 / Core 1.13.68

- Full core regression: 80 files passed. Desktop Node tests: 25 passed.
- Seven batch regression scenarios: default 20 overlapping reads, fixed batch barrier and cleanup-before-next, 20/20/1 completion, partial capacity and borrowed sessions, stop and resume with changed batch size, concurrent cache persistence and failed-only retry, partial cleanup failures and restart including legacy ownership, stop-before-activation, invalid size rejection and orphan-session update/removal guards.
- Final focused daily/name/batch regressions passed after cleanup-finally refinement.
- Electron UI: default 20 simultaneous reads, stop after first batch with 21 remaining, persisted batch size 7 across reload, resume 7/7/7, automatic friend rematch and no page errors. Screenshot visually reviewed.
- Native Windows/macOS installation and real account operations were not performed. Windows is unsigned; macOS is ad-hoc signed and not Apple notarized.

Packaging: 248 source/core files match both ASARs; Windows PE metadata/integrity and macOS ad-hoc seals passed. Final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 565 files.
