# 0.3.54 verification

- 61 focused / desktop unit cases passed. Coverage includes arbitrary old names, success-only protection even with a legacy opt-out, CID/login identity binding, clearing both generations of name-based protection, restoring old failed/skipped rows, candidate regeneration without collisions, no automatic retry loop on restart, explicit failed-only retry and success preservation.
- Unresolved writes remain pending across recovery; unreadable current names do not submit; account identity changes block stale resume.
- 65 core regression test files passed.
- Electron UI with simulated LPM passed: removed prefix and opt-out controls; stale false history released; arbitrary old names accepted; one successful account and one failed account; retry button generates a fresh candidate for the failed account only; both successful accounts protected after reload and a new preview. Screenshot visually reviewed.
- Windows/Mac ASAR bytes match, all 223 source/core files verified, PE version/integrity checked and Mac ad-hoc resource/code seals checked.
- Final DMG bundle bytes/partition checksums and extracted Windows installer payload verified before delivery.
- No real account changes or native Windows/macOS installation performed.
