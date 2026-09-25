# 0.3.53 verification

- 60 focused / desktop unit cases passed, including the exact `yaJW42600` / `000shadow42600` mismatch, full suffix and leading-zero checks, configurable original prefixes, real-success protection, legacy history cleanup, completed/paused queue repair, empty candidate regeneration and collision avoidance, custom-prefix exhaustion, live name recheck and identity changes before resume.
- Unresolved rename requests remain pending and cannot be automatically retried during recovery.
- 65 core regression test files passed.
- Electron UI with simulated LPM passed: default protection; unknown name skip; adding its original prefix re-enables preview without disabling protection; successful rename and before/after mapping; success remains protected after reload. Screenshot visually inspected.
- Windows/Mac ASAR bytes match, with all 223 source/core files verified and executable version/integrity checked. Mac ad-hoc resource/code seals checked.
- Final DMG bundle bytes and partition checksums and extracted Windows installer payload are verified before delivery.
- No real account changes or native Windows/macOS installation were performed.
