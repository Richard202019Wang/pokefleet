# 0.3.39 verification

- `node --test tests/training_0338.test.mjs`: 13 cases, including three new cases for non-shiny preview/start persistence, missing-candidate fallback and shiny-only account exhaustion, and a live shiny mismatch preventing subsequent debits. Existing sequential-step, inventory refresh and uncertain-request cases also pass.
- `node desktop/test/training-0339.mjs`: actual Electron window with simulated LPM; unchecked default, checkbox activation, preview, live reread, rule persistence, two non-shiny batches followed by zero repeated mutations. A higher-CP shiny remains at its original species/level/CP. Disabling the filter makes it eligible; enabling it removes it. Light/dark/narrow UI and renderer errors checked.
- Identical Windows/Mac ASAR; 208 source/core files match; version and PE integrity checks pass. Windows installer 72 runtime files match. DMG 279 app files/symlinks, partition CRC and ad-hoc resource/code seals match. Source ZIP contents and CRC verified.
- No real account spending or native Windows/macOS installation. Runtime remains Electron 44.2.0.
