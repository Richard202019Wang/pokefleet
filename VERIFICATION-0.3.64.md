# 0.3.64 verification

Baseline: Desktop 0.3.63 / Core 1.13.61 / db5b02dda69bb54016f996f7dd6ef95a33f3c647.

- Core regression: 74 test files passed. Final targeted relay service/time suite: 19 tests; real fleet-state-machine integration: 36 assertions; desktop update/profile/foundation lifecycle suites: 9 tests.
- Schedule cases: computer-local versus regional IANA time; dynamic computer zone; midnight; custom multi-day one-off dates; DST gaps and folds; unequal durations; priority overlap and return; blank intervals; no replay of expired slots.
- Ownership/progress: off by default; saved identities; continuation across gaps/reload; all configured task pages and inner/outer loops; opt-in new rounds; refill retry budget carry; explicit stop during in-flight start; reservation resume opt-in; blocking existing jobs and update/removal while enabled.
- Engine cases: ongoing raid protected after region end; Max protection limit; ordinary non-battle tasks; early admission cutoff; partial dispatch cutoff; independently refilled battle slots; confirmation of offline state before handoff; unfinished results kept separate from completion.
- Electron simulated API: optional entry separate from primary run controls; computer-time input; custom time windows; full stored scheme; actual task coordinate overrides; protected first-batch closure; remaining identities 3/4 after 1/2; original stored scheme unchanged; explicit stop prevents reactivation; UI reload preserves paused state. Light-theme screenshot review passed.
- Final source/ASAR/version and Windows payload comparisons; complete Mac DMG content and ad-hoc resource/code-seal verification.

No live game-server, real-account, native Windows/macOS installation, Apple notarization, or hardware sleep/wake test performed. Only saved rotation schemes are scheduled; independently launched tools continue to use their own existing controls. Underlying task protection policies and server-side task behavior are unchanged.
