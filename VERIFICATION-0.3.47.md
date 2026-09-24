# Verification — Desktop 0.3.47 / Core 1.13.45

Date: 2026-09-24. Baseline: 0.3.46, GitHub `93d9f947dd23e22f40e2c2e20099d509d0d2b254`.

## Behavior

- 62 regression files passed with `node desktop/scripts/test-core.mjs`.
- 57 focused tests passed: smart-candy (0.3.46/0.3.47), smart-training, batch candy, fleet integration, capacity candy and desktop unit tests.
- The 9 new multi-attribute tests cover legacy config migration, validation/deduplication, explicit priority under insufficient candy, a different specimen for each attribute, next-candidate fallback, cross-attribute shared-family budgeting, independent XL priority, existing balances, overflow after gaps, absent attributes, already-ready specimens, and rotation journal replay protection.
- Electron mock UI passed: select/remove/reorder attributes; persist and reload named training settings; save/load/reload a rotation scheme with the same order; run a multi-attribute plan with absent attributes skipped and 500 ordinary candy converted once. Stored per-account type order was asserted.
- Screenshot of the selection and order controls visually inspected. An initial UI test locator matched both the training and hidden capacity controls; the harness was corrected to use unique control IDs, then rerun successfully.

## Package validation

- Windows and Mac app ASARs are identical; all 217 packaged application/core source files match the source tree.
- ASAR SHA-256: `706c9175735a460d3cdc5364bdc1b18f81aacb3e0894e78e95f8bc77cf92c872`.
- ASAR header SHA-256: `94d9afa4095eae116dbcaeb568f5f6b9c52e484c571e2b546d521ce8de57888e`.
- Windows PE metadata and embedded ASAR integrity match 0.3.47.
- Mac ad-hoc code-page/resource seals and Info.plist version verify.
- All 72 Windows installer payload files match the prepared runtime by SHA-256.
- All 279 application files/symlinks in the final DMG match the signed app; partition CRCs verified.

## Limits

No real account resources were consumed; tests use simulated LPM responses. Native Windows/macOS installation and Gatekeeper/notarization were not performed. Windows remains unsigned and Mac remains ad-hoc signed without notarization. The 0.3.46 public-parameter output reference and its disclosed model limits are unchanged.
