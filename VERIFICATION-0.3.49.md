# Verification — Desktop 0.3.49 / Core 1.13.47

Baseline: GitHub main 5db7d9ad4daf658c30a183446659ef4a363d1b7f (Desktop 0.3.48).

- New rename and preset-binding tests cover numeric suffixes with leading zeros, 600 accounts × 10 unique candidates, name conflict succession, account denial, unknown outcomes, late success, durable restart, account identity changes, stop during reads and writes, mapping refresh, pause/resume, page-local reference migration, ambiguity and missing-page rejection, saved reservation snapshots and preflight before preemption.
- 45 focused tests pass, including all 25 desktop unit tests.
- Electron mock UI passes: dedicated navigation, account search, preview, first candidate rejected then next succeeds, numeric suffix preserved, mapping CSV updated, result filtering, persisted reload. Screenshots reviewed.
- The supplied 临时 scheme and preset-page exports reproduce the mismatch. The repair resolves preset_mtt73q5f_hlpf3 to preset_mu3d7rsn_2e55f within 背景三小. The supplied account lists are not included in source or installers.
- Real account renaming and native Windows/macOS installation were not performed. Failure-code handling is conservative; unrecognized responses require reconciliation.

- Full regression: 65 core test files passed after the final changes.
- Both platforms contain identical ASARs; all 222 application/core files match source.
- Windows PE version and embedded ASAR integrity verified. Mac ad-hoc code-page and resource seals verified; all 279 DMG application files/symlinks and partition CRCs verified.
- ASAR SHA-256: `32ac1c48a1f436b3e222fa1c4734d40a8e56358603f5ef561ac8b3218becf65c`.
- Final Windows installer: all 72 payload files match the prepared runtime by SHA-256.
