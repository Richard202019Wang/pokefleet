# 0.3.44 verification

- 149 automated tests passed: training, desktop, API resilience, reservation regression, and new disconnect/handoff cases.
- New disconnect tests cover leader/tether sessions, explicit confirmation, kept-account scope, in-flight drain, late successful logout after timeout, malformed state, bounded retry, task/tether fallback, persistent hold/release, network guard and waiting versus preempting reservations.
- Three additional training tests verify preemption during unattended retry, ambiguous debit preservation, and preemption during evolution readback without following power/TM calls; included in the 149 total.
- Existing 0.3.43 Electron training UI suite passed with simulated LPM (live selection, evolution gate, unattended recovery, records/clear, IPC, Max/non-shiny and changed specimen IDs).
- New 0.3.44 Electron UI passed with simulated LPM: disconnect leader/tether/kept accounts, confirm zero sessions, reject activation while held, retain hold across page reload, explicit release without resuming reservations, and visible expandable search instructions.
- Windows and Mac use the same application ASAR; all 211 runtime source/core files are compared with current source. PE version/integrity, Mac ad-hoc seals and DMG resource/partition content are validated by the release scripts. Windows installer extraction is compared against the 72-file runtime. Source ZIP contents are compared byte-for-byte with tracked source.
- No real account resources were consumed. Native installation, Apple notarization and Windows code signing were not performed.

Commands:
```
node desktop/scripts/prepare-core.mjs
node --test tests/training_0335.test.mjs tests/training_rotation_0335.test.mjs tests/training_batch_0336.test.mjs tests/training_0337.test.mjs tests/training_0338.test.mjs tests/api_resilience.test.mjs tests/disconnect_all_0344.test.mjs tests/changes_0324.test.mjs desktop/test/*.test.cjs
PF_QA_TOOLS=<local-tools> node desktop/test/training-0343.mjs
PF_QA_TOOLS=<local-tools> node desktop/test/disconnect-0344.mjs
```
