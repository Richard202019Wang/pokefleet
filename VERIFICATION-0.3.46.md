# Verification — Desktop 0.3.46 / Core 1.13.44

Date: 2026-09-24. Baseline: Desktop 0.3.45, GitHub main `36bb58f0952faf74b20128d72a351aeca346d904`.

## Automated checks

- `node desktop/scripts/test-core.mjs`: 61 regression files passed, including rotation, pause/resume, scheduling, warehouse, training and candy flows.
- Focused Node run: 48 tests passed, including 17 new smart-candy / smart-training cases and existing batch-candy, fleet, capacity and desktop unit tests.
- Smart-training engine rerun after the final account-error handling change: all 5 cases passed.
- Electron smart UI with simulated LPM: account lookup and range selection; named settings save/load across page reload; 500 ordinary Rare Candy converted exactly once; no evolution/power-up/skill action in conversion-only mode.
- Existing training Electron UI: quota training and partial-resource handling; attained/all/missing report filters; retry workflow; light/dark rendering.
- Coverage includes evolution candy counted from the source-excluded path, XL deficits, one family balance shared across candidates, no eligible Max candidate, missing balances, dynamic game-data cache/fallback, multi-family batch conversion, confirmed debit readback after a lost reply, and unresolved requests not replayed.

The unrestricted initial all-test glob included browser fixtures that could not run without their browser executable / fixture environment. The supported core runner and the relevant Electron UI harnesses above were run successfully. Screenshots were visually inspected.

## Packaged artifacts

- Windows and Mac contain identical `app.asar` files. 217 packaged application/core source files match this source tree.
- ASAR SHA-256: `a92b79b7ecdfb8990d4bebac778cac058aff5c17c762b659c4ef96f544c95901`.
- ASAR header SHA-256: `cd37509fcf91c4025e697edd59d64a59df776ca9e45f8092aa5ed23b5de9c9f6`.
- Windows PE version and embedded ASAR integrity match 0.3.46. All 72 installer payload files match the prepared runtime by SHA-256.
- Mac code pages, Info.plist and resource hashes verify against the ad-hoc signature. All 279 files/symlinks in the final DMG match the signed app; partition CRCs verified.
- Electron runtime: 44.2.0, carried forward from the verified 0.3.45 runtime.

## Limits

No live account resources were consumed. Native Windows/macOS installation, Apple Gatekeeper/notarization, and live LPM protocol behavior were not exercised here. Mac is ad-hoc signed, not notarized; Windows is unsigned.

The smart reference is a local, disclosed neutral-output model over public Game Master parameters, not copied third-party rankings or battle simulation. No Max-move upgrade costs/actions, charging/survival simulation, boss-specific matchups, or special Crowned/Eternatus mechanisms are claimed. Source version is checked on use at most once per day; offline execution retains the last valid data, and running jobs pin their reference version.
