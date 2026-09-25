# 0.3.52 verification

- 51 focused / desktop unit cases passed: original-name allowance, changed-name protection with zero rename calls, success remembered across new batches, legacy paused batches default to protection, unreadable name pauses, CID/login identity binding and custom-prefix allocation only to eligible accounts.
- 65 core regression test files passed.
- Actual Electron UI with simulated LPM passed: default enabled checkbox, changed name skipped before claim, protection record skips subsequent preview, explicit opt-out allows intended rename, recorded success remains protected after reload and new preview.
- Previous uncertain-write reconciliation and stop/resume behavior remain covered by the focused suite.
- Packaging checks cover matching Windows/Mac ASAR, source bytes, executable version/integrity, Mac ad-hoc seals and final installer contents.
- No real account changes or native Windows/macOS installation were performed.
