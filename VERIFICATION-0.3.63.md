# 0.3.63 verification

- Baseline: Desktop 0.3.62 / Core 1.13.60 / 684a39773202330ff7b4b3855778c4abfae0f7d3.
- Core regression: 72 test files passed. Targeted daily-interaction suite: 14 tests passed after final changes. Desktop lifecycle suites: 9 tests passed.
- Daily tests cover strict today booleans, incomplete/malformed responses, ambiguous names, protected accounts, owned temporary sessions, cross-main deduplication, frozen presets, preview expiry, state-change rejection, cancellation, terminal-run verification, reload recovery, and update/removal/shutdown gates.
- Electron simulated API: selection using account/LPM names; pending/unknown/unmatched/no-gift cases; copied usernames; deduplicated three-account leader fleet; existing preset contents; actual task dispatch; two-account independent concurrent dispatch; only confirmed interactions cleared; unfinished rows retained; result/history persistence after reload.
- Existing leader/follower mechanism retained: leader receives friend-manager task and followers inherit through LPM. Independent mode dispatches the task to each selected account. Real server follower behavior was not exercised.
- Release verification: source files match packaged core; Windows/Mac ASAR contents identical; Windows version and ASAR-integrity metadata checked; final Windows installer payload and complete DMG bundle compared to staged runtimes; Mac ad-hoc seals checked.
- No native Windows/macOS installation, Apple notarization, real-account run, or live game-server validation performed.
