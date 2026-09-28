# Verification — Desktop 0.3.67 / Core 1.13.65

- Full core regression: 77 test files passed. After final readiness changes, 51 focused roster/daily/identity assertions and the smart-candy regression passed.
- Desktop Node suite: 25 tests passed.
- New 12-test suite covers per-attribute uncertainty, unrelated ordinary Pokémon, read-only family fallback, missing level/Fast fields, confirmed minimum deficits, partial snapshots, saved selection, strict Lucky flags, relationship/name pairing and stale/error exclusion.
- Electron UI: daily form persistence, Lucky search/copy including already-interacted friends, both identity fields, shared rotation ranges/search, power form reload persistence and explicit empty-selection rejection passed.
- Existing roster Electron UI regression passed: attribute state filters, names, clipboard, saved rules, separate followup entry, training handoff and replay admission.
- Account directory endpoint is read-only and restricted to the popup and warehouse. The existing training sender restriction remains in place.
- Windows and Mac share one ASAR; 245 source/core files match. Windows PE metadata and ASAR integrity, Mac ad-hoc code pages and resource hashes verified.

ASAR SHA256: `aa2581c73541a5fd182950bacffc0fe600087f438e8b3b608f10d853511bb303`

ASAR header SHA256: `dff38695ecbaeff5046264b9487046210069382b8c5c5d931f826a736c53c2c1`

No real account operations or native Windows/macOS installation tests were performed. Windows is unsigned; Mac is ad-hoc signed and not Apple notarized. Linux screenshot rendering lacks CJK fonts, so Chinese UI was checked through DOM assertions rather than treating those screenshots as a visual proof.

Final packages: 72 Windows payload files match the runtime; 279 Mac application files/symlinks match the signed app and DMG partition CRCs verify.
