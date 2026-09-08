# PokeFleet Desktop 0.3.4 · Core 1.13.4

A cumulative test version based on Desktop 0.3.3, source commit `55f1378b819f4724abdd86d56b7ea6f137f39d79`. It includes earlier Stamp Rally fixes, UI improvements and existing functionality. Sequential installation of intermediate versions is unnecessary. This version has not been publicly released.

## Configurable unhealthy thresholds and standalone cleanup

- Set independent Pokémon and item storage thresholds in account health. Both default to 95%, accept 1–100% including decimals, and use the actual occupancy ratio ≥ threshold without display rounding. Settings persist and synchronize with capacity filters. Banned, suspended and unknown-capacity states remain distinct.
- Open Pokémon cleanup candidates from account health. Item candidates can use existing Rare Candy operations or preset-based bag cleanup. Candidates come from the latest saved snapshots; select accounts and review before confirming a run.
- Select the corresponding `box_cleanup` or `item_cleanup` preset from the current preset library or a saved configuration page. Bundle imports are supported. Each cleanup type remembers its preset, page and per-account time limit of 1–120 minutes. Missing, deleted or mismatched presets produce an error instead of falling back to server defaults.
- Cleanup runs independently, one account per batch, without mixing symbiosis, interactions or Candy operations. It is exclusive across running groups. Protected accounts, unrelated online accounts and existing tasks on selected accounts are checked before starting.
- Confirmation freezes the account list and configuration in a single-use preview valid for five minutes. Capacity is read again immediately before dispatch; recovered or unknown-capacity accounts are skipped. Completion refreshes inventory and distinguishes success, failure, skipped accounts and uncertain results. A timeout is not reported as success.

## Reusable role presets across symbiosis pages

- Primary, secondary and independent solo roles can reference saved configuration pages or a named shared role preset containing tasks, task order and explicit configuration.
- Groups and symbiosis pages within the same LPM workspace can reuse a role preset. Each page retains its own account selection, count and duration.
- Load a preset for editing, then save a copy or update the shared preset. Changes apply on the next run. Active runs and restored checkpoints retain the configurations frozen at startup.
- Configuration pages containing multiple presets for the same task require explicit local selection before saving a role preset; the application does not arbitrarily choose one.
- References persist through saving, copying, switching and reopening pages. A new blank page does not inherit the previous page's reference. The original solo per-task selector now survives redraw and storage restoration; form and symbiosis snapshots are saved together.
- New settings participate in portable backups. LPM workspaces remain isolated.

## Validation

The local suite passed 37 core regression files, 23 desktop unit tests, full native Electron smoke tests, multi-workspace/group recovery and the new capacity/role UI checks.

New coverage includes threshold boundaries, preset freezing and invalidation, startup guards, fresh capacity checks, actual Pokémon/item cleanup dispatch selection, cross-page references, preset edits during an active run and exclusive admission against other groups.

Native UI checks cover save/reopen, copying/adding/switching symbiosis pages, solo selector persistence, separate thresholds and both cleanup confirmation previews. Tests use mocked services and accounts; no tasks are dispatched to real LPM accounts. Live cleanup rules and server behavior require device acceptance testing.

## Build and delivery record — September 8, 2026

Implementation commit: `b29927254c9ff84cfecd7a119b436c06e9b28e2c`. Build: [Actions 34239236275](https://github.com/Richard202019Wang/pokefleet/actions/runs/34239236275). Its PR checkout `b5bcd476decc0dab19d48dfce633a247080901fd` and the locally verified source shared tree `b881e3f23268f644dcd22a407526c5a481ee8844`. That checkout was a CI merge preview, not a main-branch integration.

macOS and Windows passed core, unit and native UI tests and installer compilation. Intel and Apple Silicon Mac packages also passed ad-hoc signature verification. Builds use `--publish never`.

Artifact upload failed with `Artifact storage quota has been hit`. That run produced no downloadable artifacts, so package delivery and local verification of downloaded installers were not completed. The error reported a 6–12-hour storage recalculation cycle; this is not a guaranteed recovery deadline.

## Main integration and documentation

At the owner's explicit request, 0.3.4 and refreshed documentation were merged into `main` at `71e541194ac4618ae4763f2bdee55c7993d38909`. The follow-up changed documentation only, preserving the verified runtime. Repository introductions and current user guides are maintained in English; historical records retain their original version context.

The owner removed older Actions artifacts and runs. The subsequent [main build](https://github.com/Richard202019Wang/pokefleet/actions/runs/34242722471) failed before build steps began; its specific platform-side cause was not available through the connected job logs. Download availability depends on a later successful upload. Updating main does not publish a public Release.
