# 0.3.41 verification

- Training regression: 66 cases. Desktop unit regression: 25 cases, including fragment-only IPC identity matching and rejection of changed workspace/path/group.
- New records tests verify account/step/change details, confirmed spend separate from rejected attempts, persistent clearing without inventory deletion or mutation replay, active/uncertain request protection, stale job IDs and explicit paused-plan termination.
- Electron UI with simulated LPM: detached warehouse → training → warehouse → training IPC; dedicated records tab, result counts/filters, expanded step details, clearing; view-only hiding preserves active rows/statistics and restores all rows, resets on new batches, and accepts legacy logs without sequences; combined Max/non-shiny selection and consecutive batches. Light/dark/narrow layouts checked.
- Packaging: Windows/Mac ASAR identical; all 210 source/core files match; versions and PE integrity checked. All 72 Windows runtime files, 279 DMG bundle files/symlinks, partition CRC and ad-hoc code/resource seals verified. Source ZIP contents and CRC checked.
- No real account debits or native Windows/macOS installation. Electron remains 44.2.0.
