# 0.3.45 verification

- 165 automated cases passed: 109 training cases (including 16 new target/deficit cases), 25 desktop cases, 10 disconnect/handoff cases, and 21 API/reservation regressions.
- New target cases cover: one affordable evolution with partial level and two blocked copies; insufficient specimens; counting existing finals; multiple level tiers without duplicate assignment; partial evolution gating all power/TMs; exhausted TMs after evolution/power; separate Max types and non-shiny rules; missing-instance fallback; one-read blocked-account skip; maximum target with XL disabled; uncertain writes; read-only previews; input bounds; CSV IDs/deficits; preserving the only Gigantamax for a dedicated target; rejected power-up cost accounting; missing trainer level entering unattended recovery instead of lowering the goal.
- New 0.3.45 Electron UI passed with simulated LPM: default target mode, add/edit/remove multiple targets, subtype selection, preview without debit, actual partial evolution/level/TM report, light/dark layouts, missing-account filtering, and fresh rerun without repeating consumed steps.
- Existing 0.3.43 Electron training UI passed in legacy count mode: live backpack replacement, changed evolution IDs, non-shiny/Max filters, evolution gate, unattended recovery, log filters/clearing, and detached-page IPC.
- Existing 0.3.44 disconnect UI passed: leader/tether/kept logout, zero-session verification, persistent hold/release, paused reservations, and expandable search help. The test now bounds Electron shutdown to avoid a hung test process after assertions pass.
- Windows/Mac share one ASAR; 213 source/core files match current source. PE version/integrity, Mac ad-hoc seals, 279 DMG bundle entries and partition CRCs are verified by release scripts. Windows installer extraction is compared with its 72-file runtime. Source ZIP is compared byte-for-byte with source.
- Tests used a simulated LPM. No real account resources were consumed. Native Windows/Mac installation was not performed. Mac uses ad-hoc signing without Apple notarization; Windows is unsigned.

Commands:
```
node desktop/scripts/prepare-core.mjs
node --test tests/training_0335.test.mjs tests/training_rotation_0335.test.mjs tests/training_batch_0336.test.mjs tests/training_0337.test.mjs tests/training_0338.test.mjs tests/training_0345.test.mjs tests/api_resilience.test.mjs tests/disconnect_all_0344.test.mjs tests/changes_0324.test.mjs desktop/test/*.test.cjs
PF_QA_TOOLS=<local-tools> node desktop/test/training-0345.mjs
PF_QA_TOOLS=<local-tools> node desktop/test/training-0343.mjs
PF_QA_TOOLS=<local-tools> node desktop/test/disconnect-0344.mjs
```
