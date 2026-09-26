# Verification — 0.3.59

- 31 focused checks passed across grouped replacement, previous replacement compatibility, preset binding and role presets; the preset import/filter regression file also passed (32 focused checks total).
- New checks cover group-level catalog, task-only edits, complete copies, original preservation, assignment preservation, stable IDs on overwrite, fresh group IDs on copy, location naming, duplicate names, missing tasks, page limit, stale preview, repeated-submit protection, storage failure/retry and conflict-safe undo.
- Electron fake API UI passed: preset-first selection, separate task selection, copy/overwrite modes, location names, original and unselected-task preservation, undo, light/dark wizard with fixed footer and independent scrolling.
- 229 packaged source/core files match the prepared application. Native Windows/macOS installation and live-account operations were not performed.
- Final Mac DMG: 279 application files/symlinks and partition CRCs verified; ad-hoc resource/code seals verified. Windows installer: 72 payload files verified, streaming any short filesystem extraction to compare full SHA-256.
