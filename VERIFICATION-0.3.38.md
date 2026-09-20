# 0.3.38 verification

- Core training regression: 56 cases, including sequential evolution/power/moves, per-account fallback, missing candidate rejection, completed-specimen filtering, ordinary zero form/costume, full snapshot replacement and uncertain-request recovery.
- Desktop unit regression: 24 cases.
- Inventory UI assertions: 94. Inventory normalization assertions: 38.
- Electron UI with simulated LPM: actual independent training window, rotation range selection, live reread removing a ghost, stage/level/skill retention, second-stage priority, first batch of two middle stages, second batch of the remaining first stage, third batch with zero repeated mutations. Optional preview and direct queue both checked. Light/dark/narrow layouts and renderer errors checked.
- Packaging: Windows and Mac ASAR bytes identical; all 208 src/core files match source; Desktop/Core versions, Windows PE version and Electron ASAR integrity verified. All 72 Windows runtime files verified against installer contents. All 279 Mac bundle files/symlinks, DMG partition CRC, and ad-hoc code/resource seals verified. Source ZIP CRC and tracked-file completeness checked.
- Runtime reused unchanged from 0.3.37: Electron 44.2.0. Application source, version metadata and integrity records replaced.
- Real account debits and native Windows/macOS installation were not performed. Mac is ad-hoc signed and not notarized; Windows is unsigned.

Reproduce core regression:

```sh
node --test tests/training_0335.test.mjs tests/training_rotation_0335.test.mjs tests/training_batch_0336.test.mjs tests/training_0337.test.mjs tests/training_0338.test.mjs desktop/test/*.test.cjs
node tests/inventory_ui.test.mjs
node tests/inventory_normalize.test.mjs
cd desktop && npm run test:training-ui
```
