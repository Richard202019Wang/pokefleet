# Verification — Desktop 0.3.74 / Core 1.13.72

- Core regression: 83 test files passed.
- Desktop Node tests: 31 passed.
- Emergency controller, core stop and normal disconnect: 23 tests passed. Coverage includes persist-before-abort ordering, cross-profile isolation, failed engine delivery, remote tasks without sessions, blocked local sources, late activation, uncertain untether/deactivation responses, incomplete/unknown server status, fresh release verification, partially failed release, newly logged-in profiles, idempotent repeated stop and preserved account labels.
- Electron UI with fake API: PASS. Two LPM spaces stop together, including kept leader and tethered sessions plus an active fleet. Direct engine fetch cannot bypass the main-process gate. An actual application restart preserves the hold. Explicit release succeeds after verification; reservations remain paused and no fleet restarts.
- Source snapshots and uncertain request records remain intact. The emergency stop is not a rollback of already submitted game operations and does not claim remote success without live verification.
- Previous rename recovery and duplicate-login protection retained. Test fake API corrected to accept legitimate bodyless POST stop requests.
- No real game account operations or native Windows/macOS installation. Windows unsigned; Mac ad-hoc, not notarized.

Packaging: 256 source/core files match both ASARs; final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 589 files.
