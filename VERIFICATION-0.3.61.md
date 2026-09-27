# 0.3.61 verification

- Baseline: Desktop 0.3.60, commit 847eaaaccf6ca01188bdb6b0beb6f6be5beebc95.
- Core regression: 70 test files passed, including stop recovery, group isolation, reservations, training, inventory normalization and preset changes.
- New roster suite: 14 tests covering actual Dmax output, fixed Gmax output, level/quantity/shiny thresholds, incomplete snapshots, empty vs unrestricted account scope, protected accounts, page/loop obligations, exact replay mapping, unconfirmed results, idempotence, history persistence, concurrent storage updates and legacy reports.
- Electron UI with isolated data and simulated API: local snapshot analysis, save a rule, extract the user's example failure classes and ordinal display, preview replay, confirmed completion removes one account while unknown result stays, reload retains both lists, dynamic-list handoff to training, actual replay admission carries the list linkage and only the outstanding account.
- Runtime reuse: Electron 44.2.0 is unchanged; application src/core/package metadata and integrity/version records are rebuilt from this source. Final source/ASAR, Windows payload and complete Mac application/seals are verified.
- No native Windows/macOS installation or real game-account execution performed.
