# Verification — Desktop 0.3.48 / Core 1.13.46

Date: 2026-09-24. Baseline: Desktop 0.3.47, GitHub `59cf6279eac637e27841ec33f7ab9ba60675c7e1`.

## Behavior

- 63 core regression files passed with `node desktop/scripts/test-core.mjs`.
- 69 focused tests passed across smart-candy 0.3.46–0.3.48, smart-training, batch candy, fleet integration, capacity candy and desktop unit tests (67 plus 2 batch integration tests).
- 12 new cases cover independent ordinary/XL succession, stronger candidates despite an existing ready specimen, opt-out preservation, ordered default and explicit fallback lists, fallback filtering independent of Max/shiny/level, missing balances, all-mode ignoring the old overflow toggle, no candidate residuals, gaps before reserves, config validation, rejection succession, journal replay, uncertain results, and training the selected stronger individual through evolution.
- Simulated training verified a non-Max shiny fallback with continue-training enabled converts 80 ordinary and 7 XL without cultivating that fallback. A definite rejection advances 890 → 888; an uncertain write does not advance or resubmit. A same-family ready Lv.50 Pokémon does not satisfy the pinned stronger candidate's evolution/power goal.
- Simulated rotation verified 890 rejection → 888 success, a 40-candy batch cap from a 100-candy inventory, replay without another debit, and a single uncertain request stopping succession.
- Electron mock UI passed: attribute selection/removal/reordering, named training settings reload, rotation scheme save/load/reload, stronger preference defaults, and 500 ordinary + 11 XL consumed once. The primary goal receives 373 ordinary; default Eternatus receives the remaining 127 ordinary and 11 XL despite being non-Max/shiny.
- The expanded per-account diagnostic screen was visually inspected after removing its nested height limit. It shows allocation balances, no-candidate reasons, default recipients and zero projected leftover.

## Package validation

- Windows and Mac app ASARs are identical; all 217 packaged application/core source files match the source tree.
- ASAR SHA-256: `e6b21335a04e0ed259a0a164f2e1bb339e9e534a8b4a6913393ed24af7219746`.
- ASAR header SHA-256: `2942fcb7853676294b05a53da4f6038ab286586f6d0fbb2c0147df198b12a861`.
- Windows PE version and embedded ASAR integrity match 0.3.48. Mac ad-hoc code-page/resource seals and Info.plist version verify.
- All 72 Windows installer payload files match the prepared runtime by SHA-256.
- All 279 application files/symlinks in the final DMG match the signed app; partition CRCs verified.

## Limits

No real account resources were consumed; all API behavior tests use simulated LPM responses. Native Windows/macOS installation and Gatekeeper/notarization were not performed. Windows is unsigned; Mac uses ad-hoc signing without notarization. The output reference and model limits from 0.3.46 are unchanged. Fully clearing requires an enabled all-mode candy type, a held valid recipient with readable family balance, sufficient batch budget, and confirmed responses; otherwise the remaining amount is reported.
