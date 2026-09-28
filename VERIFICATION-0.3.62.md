# 0.3.62 verification

- Baseline: 0.3.61 / 0767d7231412da373df3bbab5546fc02b94237d5.
- Core regression: 71 files passed, including 14 previous roster checks and 5 new checks for exact username/LPM-label matching, ambiguity/missing-name rejection, name persistence and separate warehouse/run entries.
- Electron simulated API: attribute-first grouping, per-attribute ready/missing/unknown filters, mixed username/LPM-label scope, name clipboard output, independently accessible run-center followup, no followup in warehouse, replay preview without CID, completion/history persistence, training handoff and actual replay admission.
- Version/source/integrity verification: identical Windows/Mac ASAR; final Windows payload and DMG bundle contents compared to prepared runtimes; Mac ad-hoc seals checked.
- No native Windows/macOS installation, notarization or real-account execution.
