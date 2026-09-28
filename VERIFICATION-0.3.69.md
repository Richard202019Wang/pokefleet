# Verification — Desktop 0.3.69 / Core 1.13.67

- Core regression: 79 files passed.
- Focused rename and plain-list export: 43 tests passed. Includes no-digit and very-long-digit logins, ignored numbered-rule leftovers in random mode, candidate uniqueness, taken-name retry, restart/resume, failed retry, successful-account protection, cross-main deduplication, Lucky with already-interacted friends, unmatched exclusion, selected/search scope, all-page export and newline rejection.
- Electron random rename: no-digit login previews 10–12 letter names; numbered controls hidden; first candidate rejected as taken; next candidate succeeds and updates mapping; result survives reload.
- Electron plain export: real player-name reads and rematch; exact login-only clipboard and actual TXT download bytes; pending/Lucky filters; game-name-only option; choice survives reload; no page errors.
- Native Windows/macOS installation and real account operations were not performed. Windows is unsigned; macOS is ad-hoc signed and not Apple notarized.

Packaging: 247 source/core files match both ASARs; Windows PE metadata/integrity and macOS ad-hoc seals passed. Final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 560 files.
