# Verification — 0.3.58

- 22 focused checks passed across bulk replacement, preset binding, preset imports and shared role presets.
- Bulk checks cover all active/disabled filters, conditions and IDs preserved, coordinates including zero, duplicate targets, inconsistent IDs/keys, cross-page same-ID selection, unselected entries, storage failure/retry, stale preview and conflict-safe undo.
- Core regression: 67 test files passed.
- Electron UI with fake API: current library + two saved pages + shared role selection, JSON replacement, coordinates, preview, save, undo, hidden selection preservation, input validation and light/dark modal.
- Native installation and live account/task operations were not performed.
- Packaged app files and installer contents are checked separately before delivery; signing limitations documented in release notes.

- Final ASAR matches 228 source/core files and version 0.3.58; Mac ad-hoc code/resource seals and 279 DMG application entries verified.
- Windows installer: 72 payload files verified against staged runtime; large executable additionally streamed from installer to verify SHA-256 because filesystem extraction returned a short write.
