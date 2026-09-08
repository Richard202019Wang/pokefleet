# Multiple LPM Workspaces and Rotation Groups

Available since Desktop 0.2.0. Existing logins, inventories and rotation settings remain in the default LPM workspace after upgrading. Upgrades do not split account pools or start new groups automatically.

## Fixed-slot groups

1. Open rotation group management in the console.
2. Assign a name and fixed slot count to the default group, then save it. For example, with Apex 20 and no protected accounts, allocate 10 slots to the first group.
3. Add another group and allocate its slots, such as the remaining 10.
4. Select a group and configure its account pool, tasks, symbiosis pages and duration. Each group starts, stops and completes independently.

A group's allocation includes its primary/secondary accounts and manual reserve. With 10 slots, two anchor accounts and one reserved slot, at most seven worker accounts fit in a batch. LPM-wide protected accounts occupy additional slots. Total group allocations plus protected accounts must not exceed the live Apex limit. Idle groups do not lend slots. Automatic batch sizing uses only the selected group's available allocation.

Running groups cannot share worker or anchor accounts. All symbiosis pages are checked and frozen at startup. Pages within a group execute sequentially and may reuse that group's accounts. Stop a group and wait for cleanup before editing its allocation or deleting it. Remaining sessions after an error also require cleanup.

Stopping all groups in one LPM workspace does not stop other LPM workspaces. Scheduled runs currently belong to the default group; other groups start independently. Schemes, presets, account lists and inventory are shared within an LPM workspace, while rotation forms and symbiosis pages are saved per group.

In 0.3.4, shared role presets can be reused across groups and symbiosis pages in the same LPM workspace. Standalone capacity cleanup is exclusive and cannot run alongside other groups.

## LPM workspaces

1. Open account management from the sidebar and select LPM workspaces in Desktop Settings.
2. Add a workspace name and sign in with another LPM site account.
3. Switch using the sidebar selector. Other workspaces continue running in the background.

Each LPM workspace has separate credentials, checkpoints, account configuration, inventory, notifications, backups and Apex capacity. The same LPM login cannot be duplicated across two workspaces; the application directs you to the existing one.

Configuration exports cover the current LPM, including group settings, but exclude passwords, tokens, notification secrets and running tasks. Inventory backups also belong to their LPM workspace. Closing the window leaves the engine running; quit through the application menu. Installing an update requires all workspaces and groups to finish cleanup.
