# Verification — Desktop 0.3.73 / Core 1.13.71

- Full core regression: 82 test files passed.
- Focused rename/parallel/diagnostic/native-export: 71 tests passed, including duplicate identities, success protection after duplicate deletion, uncertain pending archival, remaining duplicate online session blocking, incomplete status retention, active-request stop barrier, recent activation guard and large diagnostic writing.
- Desktop Node tests: 26 passed.
- Electron UI with fake API: PASS. A persisted review batch displays account-specific blockers; actual profile scan is refused with actionable text; native diagnostic is saved and JSON-parsed; archive is confirmed through the UI; lock disappears only after safety checks; unresolved login is skipped in new preview; actual profile scan starts after archive.
- Diagnostics over 350KB are written completely, byte-verified and parsed. Summary diagnostics place pending/session information first, bound problem rows to 100 and events to 40, with explicit omission counts.
- Uncertain game outcomes remain uncertain: archive preserves raw job and requests; quarantined login identities cannot be automatically renamed again. No claim that old requests succeeded.
- Windows/Mac application archive equality and 254 source/core matches passed; PE metadata and Mac ad-hoc seal checks passed.
- No real account operations or native Windows/macOS installation. Windows unsigned; Mac ad-hoc, not notarized.

Packaging: 254 source/core files match both ASARs; final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 582 files.
