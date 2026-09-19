# Migration and Daily Use

Current source: **Desktop 0.3.7 / Core 1.13.7**. The application supports independent LPM workspaces, fixed-slot groups, symbiosis pages, primary/secondary interactions, solo roles, Research, Candy, inventory, notifications and backups. See the [workspace guide](DESKTOP_MULTI_WORKSPACE.md).

## Updating an existing installation

Finish tasks and confirm cleanup, then quit through the application menu. On Mac, replace the installed application with the build matching your architecture. On Windows, run the new installer. Normal replacement preserves the local data directory and does not require migration again. Package availability is recorded in the [current version notes](desktop-0.3.7.md) and Actions upload results.

## First migration from the extension

1. Stop rotations and independent jobs in the old extension and confirm cleanup. Use the desktop application for that account set after migration.
2. Export an inventory ZIP from the extension's backup panel. If using the historical migration helper, replace files in the existing extension folder and reload that extension in Chrome; do not uninstall it or switch folders first. Export `PokeFleetSettings.json` from its desktop migration entry.
3. Install the desktop application, import the configuration in Desktop Settings, sign in to the same LPM and restore the inventory ZIP.
4. Re-enter notification credentials. Review protected accounts, presets, symbiosis pages, execution windows and Candy rules. Imported schedules are disabled until reviewed and re-enabled.
5. Validate a small batch with real accounts before expanding the pool.

Portable settings include presets, assignments, saved configuration pages, schemes, schedules, rotation forms, symbiosis pages, protected accounts, capture settings, Finder scope, shared role presets, capacity thresholds and cleanup options. They exclude passwords, tokens, notification secrets, active sessions/jobs and unresolved Candy transactions. Finish old work before migrating; do not assume another application can safely take over an unconfirmed transaction.

## Windows, background work and quitting

The console and inventory can open independently. Closing the console hides it while the engine continues; reopen it through the tray, application menu or application launcher. Sleep, shutdown and full application exit prevent local scheduling. The application requests that the system remain active but cannot guarantee execution through lid closure, forced sleep or power loss.

The application menu supports cancelling exit, stopping rotations and quitting, or saving a checkpoint and quitting. Cleanup must finish before a stop-and-quit completes. Independent jobs must be stopped from their task controls. Protected account rules remain in effect.

Restarting reloads persisted checkpoints and schedules. Saving a checkpoint and quitting does not stop tasks already running on the server. UI navigation does not restart the engine.

## Local and synchronized-folder backups

Select a backup directory in Desktop Settings or inventory. Each successful complete capture updates that account's latest JSON; configuration changes also write a settings file. Accounts are not combined into one large JSON.

If the selected folder is synchronized by WPS or Google Drive's desktop client, that client handles uploading. A normal local folder provides only a local backup. Manual inventory ZIP export/import remains available.

The displayed backup path follows `PokeFleetBackup/<workspace>/accounts/{CID}.json`, with `identity.json` and `PokeFleetSettings.json` alongside the accounts directory. Restore inventory from the directory containing `accounts`, and restore settings from their JSON file. Only newer valid account snapshots are merged; damaged or mismatched records do not overwrite existing data.

## Personal Google Drive

Google API backups are controlled from inventory and require a **Desktop app** OAuth client. An extension Web client cannot be reused directly as the desktop client.

1. Enable the Drive API and configure the OAuth audience in your Google Cloud project. Add your account as a test user when required by the project's test status.
2. Create a Desktop app client. Enter its Client ID in the inventory Drive settings and any required client secret in the corresponding desktop field.
3. Connect through the system browser. The application uses a temporary `127.0.0.1` callback port and closes it afterward; no Bridge is required.
4. Enable automatic backups and verify the first successful backup. Revoked or expired authorization and application restrictions may require signing in again.

Keep a local inventory ZIP before migration. Access to prior app backups depends on the Google account and OAuth application; changing projects may affect access.

## Data location and moving computers

Desktop Settings displays the data directory. SQLite stores settings and checkpoints using system safeStorage encryption; inventories use persistent IndexedDB. Each account retains its latest successful inventory snapshot.

Normal application replacement preserves this directory. The uninstaller is configured to retain data, but manual cleanup or disk failure still requires an external backup. On another computer, import portable settings and inventory backups and sign in again; copied encrypted SQLite data may not decrypt there.

## Validation

Version 0.3.7 passed 37 core regression files, 23 desktop unit tests and native Electron checks on the Linux test host, including mocked login and dispatch, cleanup, recovery, workspace/group isolation, backups, restart persistence, capacity previews, role presets and desktop page coverage. Native Mac and Windows installer acceptance testing is still required. See the [version notes](desktop-0.3.7.md).

Windows x64 installers/ZIPs and Intel/Apple Silicon Mac DMGs/ZIPs are built on their respective operating systems. Mac ad-hoc signature verification does not constitute Apple notarization; first launch may require system approval. Windows packages have no commercial code-signing certificate.

Real LPM accounts, personal cloud authorization, system credential access and actual Candy/cleanup outcomes still require testing on the user's device. Automated success does not establish that every live-service scenario has been verified.
