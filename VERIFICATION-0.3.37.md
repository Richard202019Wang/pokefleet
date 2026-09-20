# Verification — Desktop 0.3.37 / Core 1.13.35

- 46 training cases and 24 desktop cases passed (70 total).
- Inventory UI/assets: 94 assertions; inventory normalization: 38 assertions.
- Electron UI with simulated LPM: full-list ordinal selection, name-mode switching, existing second-stage priority with final target preserved, attack priority option, hidden automatic-level input, editable specified level, default single Charge, direct continuous evolution across changed IDs, power-up and Fast TM; light/dark/narrow layout; no renderer errors.
- Direct 10-account scenario: 10 logins, 10 logouts, 50 Pokémon reads for initial validation plus four confirmed writes per account. No separate preview rotation.
- Changed-ID and delayed-sync regression scenarios complete both evolution steps. Pre-existing second-stage decoys are never substituted; ambiguous results retain review state without write replay.
- Same ASAR on both platforms; all 208 src/core files match source; Windows PE version and ASAR integrity verified.
- Final Windows NSIS archive test passed; 72 runtime files match prepared payload.
- Final DMG: all 279 bundle files/symlinks match signed app; partition CRCs verified.
- Mac ad-hoc code pages, Info.plist and resource seals verified.
- Native Windows/macOS installation and real-account resource debits were not performed.

## SHA-256

- PokeFleet-Desktop-0.3.37-Windows-x64.exe: `cf128c7012aea9579a7214241440ac3c10c146e6e9094f3b2d137fe1857d9a7f`
- PokeFleet-Desktop-0.3.37-Mac-Apple-Silicon.dmg: `046e6cf764be676f0bfe03a9360000bf7794d41d8af707b5bb842171953f8507`
