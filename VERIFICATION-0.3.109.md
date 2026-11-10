# Verification: 0.3.109

Required build gate: `npm run test:training-contract` in `desktop`.

Coverage includes cancellation during admission and in-flight debits; 2,836-account/54-lane cancellation with never-returning requests; bounded cleanup failure; preserved unknown intents and CID isolation; no restart replay; sequential TM option; combined candy/strengthening/skills without evolution; random TM debit without target attainment; per-type candy quotas/reserves/budgets; strict filters; exact-payload preview; individual-vs-common setting propagation; repeated UI open/mode changes; missing-field errors; verified emergency unlock.

The broader affected regression selection passed 178 tests locally (training, parallel workers, API deadlines, disconnect and emergency cleanup). DOM tests and API fixtures are simulated. Real LPM account validation and large-scale live execution were not performed.

The local Linux runtime did not permit launching Chromium's process singleton socket. Desktop packaging and Electron checks run on the Windows and macOS build hosts. Packaging success alone is not a claim that every historical optional test passed; the new cultivation contract is a mandatory build gate.
