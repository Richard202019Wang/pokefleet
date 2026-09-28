# Verification — Desktop 0.3.72 / Core 1.13.70

- Full core regression: 81 test files passed.
- Focused rename/parallel/simple-relay tests: 73 passed, including 5 new rename-lock regressions.
- Electron UI with fake API: PASS. No manual add-pause entry; natural time gaps rendered automatically; bulk input, timezone lookup, draft persistence, priority conflicts, save/enable/stop and preset preservation exercised. An injected completed legacy parallel rename envelope and lock were repaired through the actual startInventoryOnly command; no rename or capture writes were sent.
- New rename cases: final tick releases lock; stale running aggregate repairs without replay; pending results and failed cleanup retain lock; in-flight work stays protected; serial repair never clears another owner's lock.
- Windows and Mac ASAR contain identical application source. Native metadata and ad-hoc signature checks passed.
- No live account operations or native Windows/macOS installation performed. Windows unsigned; Mac ad-hoc, not notarized.

Packaging: 253 source/core files match both ASARs; final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 576 files.
