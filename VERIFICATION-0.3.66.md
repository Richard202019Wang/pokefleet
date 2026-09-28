# 0.3.66 verification

- 76 core regression files passed, including 14 existing daily interaction tests and 6 new nickname identity tests.
- 25 desktop node tests passed.
- New Electron UI test verifies unsaved draft input and run settings after close/reopen and page reload, stable preset identity, selected list/account/filter restoration, and rematching cached friend results using a game name while preserving the original interaction timestamp.
- Both platform ASARs are identical, with 244 source/core files compared byte-for-byte. Windows PE version/integrity and Mac ad-hoc resource/code seals verified.
- Installation payloads checked against the prepared runtime; source archive validated.

No live account operations or native Windows/macOS installation were performed. Existing unknown game-name mappings cannot be inferred from arbitrary labels: the fix uses current LPM fields, previously read player names, successful rename records and account-bound inventory names. Old names and unsuccessful rename candidates are not used. No security audit beyond the regression scope is claimed.
