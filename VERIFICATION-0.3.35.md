# PokeFleet 0.3.35 verification

- Desktop 0.3.35 / Core 1.13.33, based on the recovered 0.3.34 baseline and previous 0.3.35 training implementation.
- 54 core regression files passed. The training suites contain 24 cases covering resource reservations, half levels, branch restrictions, exact uint64 IDs, TM limits, uncertain-write recovery, ordered multi-account rotation, spare-session capacity, protected and pre-existing sessions, lost activation responses, stop, restart and failed cleanup.
- 24 desktop unit tests passed, including update admission checks for active or uncertain training sessions.
- Linux Electron 44.2.0 UI exercised warehouse single and batch entry, rotation mode, evolution to Rhyperior, strengthening to 21.5, one-hit TM stop, exact instance identity, light/dark layouts and narrow windows. No renderer errors. One initial UI run encountered engine startup timing; a fresh complete run passed.
- Windows NSIS EXE and macOS Apple Silicon DMG passed 7-Zip integrity tests. Final Windows installer ASAR and executable were compared with the prepared runtime. Windows and Mac ASAR archives are identical and all 205 source/core files match this source tree.
- Windows PE version and ASAR integrity match. Mac main-executable code pages, Info.plist and CodeResources hashes match its ad-hoc signature. All 279 app files and symlinks were compared directly against the final DMG HFS catalog, bypassing a partial large-file write observed during 7-Zip extraction. The Electron framework was restored and verified from the original HFS file fork before signing.

ASAR SHA256: `7563fe4c7ad5a559ddccf64472ab0b8aacd95dc8e949ea49d1046e5683aa00c2`

ASAR header SHA256: `14627930ee2cdffaf5c733a3d4722e0a7991f8df29e439966fa4d498eb916ee7`

No real accounts, Pokémon or items were changed by the tests. Native Windows/macOS installation was not performed in this Linux environment. Windows is unsigned; macOS is ad-hoc signed and not Apple-notarized. The delivered Mac installer targets Apple Silicon; existing GitHub build workflows retain both Intel and Apple Silicon targets.
