# PokeFleet Desktop 0.3.109

Based on the restored 0.3.103 tree (bc8132d / eb47a23), without reapplying 0.3.104–0.3.108.

- Stopping cultivation terminates the batch. It immediately cancels dispatch across all lanes, aborts client waits, releases scheduling ownership, and starts bounded background logout of sessions owned by this batch. Stop timestamps, logout progress and per-account failures are visible. Restart never resumes a stopped batch.
- Uncertain spending remains in an independent audit journal. Only affected accounts are isolated; new cultivation batches exclude those accounts. Clearing the current display archives records instead of deleting unresolved intents. Existing borrowed/protected accounts are not logged out.
- Unified cultivation edits reach every target. Editing one row's skills preserves the other rows' strengthening settings. A final preview shows the exact payload and requires confirmation before execution. Missing skill controls block submission with an explanation.
- Candy, evolution, strengthening and skills can be combined or disabled per target. Different accounts may train skills concurrently, or the user can serialize TM requests; each individual account always serializes resource use.
- Ordinary and XL Rare Candy have independent quotas, reserves and batch budgets (blank budget means unlimited). Allocation follows the target list, with optional use-all overflow. Confirmed consumption is separate from planned amounts.
- A consumed random TM is recorded as consumption, not proof that the target move was attained.
- Verified global emergency cleanup automatically releases the emergency hold; old schedules and batches remain stopped.

Validation uses simulated LPM responses, including 2,836 selected accounts, 54 lanes and never-returning candy/TM requests. No real accounts were used or modified during development.
