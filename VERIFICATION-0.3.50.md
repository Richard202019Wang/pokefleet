# 0.3.50 validation

- 65 core regression files passed.
- 46 focused / desktop unit cases passed.
- Actual Electron UI with simulated LPM: 3430 accounts, 34300 unique prefix candidates, per-page rendering, immediate progress, error presentation, timeout/retry and persisted page diagnostics passed. Previews did not start rename work.
- Existing Electron rename workflow passed: unavailable-name succession, suffix preservation, verified mapping export, result filters and reload.
- Windows and Mac package ASAR identical; 222 source/core files match working source. Windows resource versions/integrity and Mac ad-hoc code/resource seals verified.
- Final DMG application files and symlinks match the prepared bundle (279 entries).
- Real LPM account writes and native Windows/macOS installation were not performed.

The original user-side stall cannot be conclusively reproduced from a screenshot alone. The release removes the repeated network lookup at preview time and fixes the confirmed lack of progress/error visibility, with explicit timeout recovery.
