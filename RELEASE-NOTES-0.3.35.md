# PokeFleet Desktop 0.3.35 / Core 1.13.33

This release adds Pokémon training to the warehouse, based on Desktop 0.3.34. Existing threshold cleanup, background mapping, stable warehouse browsing and pagination fixes are retained.

- Open a Pokémon's details and choose **培养这只精灵**, or select inventory cards and choose **培养所选精灵**. **精灵培养 / 队列** reopens the current plan.
- Choose an evolution stage, a specific branch, or the highest reachable stage. Normal evolution excludes temporary Mega/Primal forms. Random branches and unverified special conditions show a reason instead of consuming resources.
- Strengthen to a chosen level or the highest legal, affordable level. Live LPM cost previews determine the upgrade count; rounded level labels are not used to infer half levels. Evolution costs are reserved first. Dust, family candy and XL candy have per-Pokémon budgets and minimum account balances. XL use is off by default.
- Select one or more acceptable Fast/Charged moves by name and ID. Matched slots are preserved. Each request is followed by a fresh result read. Per-type attempt limits and remaining-item reserves prevent unlimited use. A second Charged slot must already be unlocked. Elite TMs require an explicit opt-in and use a chosen target.
- The batch preview reserves shared account dust/items and family candy in selection order. Execution rechecks live resources, session state and LPM tasks before each debit. Choose already-online cultivation or account rotation. Rotation groups exact selections by account, logs in one account at a time for live preview and execution, and logs out only sessions opened by this training operation. Existing sessions and protected accounts remain online. Insufficient session capacity waits without evicting another account.
- The cultivation queue shares the operation lock with rotations and other jobs. Requests persist their intent before submission; ambiguous results pause for readback and are never automatically replayed. Stop prevents subsequent actions while an in-flight request is reconciled. Restart preserves a paused/review checkpoint.
- Selected inventory entries and item balances update without rebuilding the whole warehouse page. The modal supports narrow windows and both appearance themes.

The metadata snapshot is versioned with source hashes. The **更新技能与进化资料** button refreshes LPM move pools and evolution branches; active plans retain their approved metadata snapshot. Special-condition automation, second-move unlocking and automatic Rare Candy conversion are outside this release.

Interface contracts were checked against LPM's public frontend and the supplied recordings. Automated execution tests use simulated accounts and responses; no real Pokémon or items were changed during development. Native Windows/macOS installation and real-account debits still require user testing. Windows packages are unsigned; macOS packages are ad-hoc signed, not notarized.
