# 0.3.36 verification

- `node --test tests/training_0335.test.mjs tests/training_rotation_0335.test.mjs tests/training_batch_0336.test.mjs`: 34 cases passed.
- `node --test desktop/test/*.test.cjs`: 24 cases passed.
- `desktop/test/training-0336.mjs`: actual Electron UI with simulated LPM; independent sidebar entry, account/species selection, selectable stage 3, evolution → power → target TM, light/dark and narrow layout, no renderer errors.
- Batch regression executes 10 accounts with exact instance IDs, two evolution steps, target level and target move. Preview sends zero resource-debit requests.
- Added rare Candy/XL permissions, caps/reserves, shared family/item reservation, unknown balance handling, interrupted conversion readback and no replay after restart.
- Evolution examples include Bulbasaur, Charmander, Dratini and Rhyhorn; third stage is shown for both base and middle forms. String numeric metadata and missing priced edge coverage included.
- Rotation preview skips an unfundable account and continues to the next account, cleaning owned sessions.

Limits: no real-account mutations and no native Windows or macOS launch/installation test. Mac signature is ad-hoc, not Apple-notarized. Windows installer is unsigned.

Package checks: Windows/Mac ASAR identical and all 207 generated core/application files match source. Windows executable version and ASAR header integrity match 0.3.36. Mac Mach-O code pages, Info.plist and CodeResources hashes pass ad-hoc signature verification.
