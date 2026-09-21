# 0.3.42 verification

- Training regression: 75 cases. Desktop unit regression: 25 cases.
- Nine added cases cover 150 missing-item candidates with one inventory read and next-account continuation; grouped evolution-condition rejection with lower-ranked fallback; already-evolved eligible specimens; consuming the final item; permitted Rare Candy; family candy shortage; TM-only item shortage; highest evolution with zero possible steps; and explicit partial evolution.
- Electron UI with simulated LPM verifies grouped candidate rejection, account skip reason/count without per-specimen failure rows, records/filter/clear, detached navigation IPC, and combined Max/non-shiny consecutive batches. Light/dark/narrow layouts checked.
- Packaging: Windows/Mac ASAR identical; all 210 source/core files match; versions and PE integrity checked. All 72 Windows runtime files, 279 DMG bundle files/symlinks, partition CRC and ad-hoc code/resource seals verified. Source ZIP contents and CRC checked.
- No real account debits or native Windows/macOS installation. Electron remains 44.2.0.
