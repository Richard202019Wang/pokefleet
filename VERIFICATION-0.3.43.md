# 0.3.43 verification

- Training regression: 90 cases. Desktop unit regression: 25 cases.
- Fifteen added cases cover partial/maximum evolution gates, zero-step rejection, preview reservations, full-goal continuation, malformed sessions/tasks/inventory, checkpoint retry after evolution, bounded backoff and early-tick suppression, delayed mutation observation without replay, stopped/restarted plans, cleanup recovery, uncertain activation without duplicate login, and permanent authorization denial.
- Electron UI with simulated LPM exercises the default unattended toggle and persistence, partial-evolution label, three transient power-preview failures followed by automatic recovery with a visible retry record, existing account skips/records/clear/IPC, and combined Max/non-shiny batches. Light/dark/narrow layouts checked.
- Packaging: Windows/Mac ASAR identical; all 210 source/core files match; versions and PE integrity checked. All 72 Windows runtime files, 279 DMG bundle files/symlinks, partition CRC and ad-hoc code/resource seals verified. Source ZIP contents and CRC checked.
- No real account debits or native Windows/macOS installation. Electron remains 44.2.0.
