# Desktop 0.2.1 / Core 1.12.1

## Stamp Rally lifecycle

- Successful empty/fully completed activity lists are a normal no-op. Stamp-only batches clean up and advance without failure retries. Other tasks in a mixed batch continue.
- Failed, cancelled, invalid, missing-session and incomplete responses are not treated as completion. Failed activity IDs are not blindly refilled; unattended mode uses the configured bounded batch attempts, then cleans up and skips with account/reason logs and existing notifications.
- Stamp status and selected-goal checks run even when early exit is off. Reward mode uses claimed/possible rewards; all-stamps mode uses stamped/stop count. A running stamp task whose goal is reached is stopped and its terminal state confirmed before continuing. Other tasks must finish too.
- Timer caps stamp waiting. A timeout does not replay the same batch; unattended mode cleans up and advances. Existing permitted-time-window Timer accounting remains unchanged.
- Auto-selection overrides ordinary preset activity IDs as before. Independent leader Bundle and non-auto presets retain their selected activity, and completion checks use that task's actual activity. Scope remains editable for pinned and preset activities.
- An LPM error such as `admin_suita not registered ... 0 open stops` remains an upstream activity failure; this release fixes scheduling and diagnostics, not event availability.

## Independent inventory window

Use **独立打开仓库 ↗** in the sidebar to keep the console visible and open the current LPM inventory in a separate window. Repeated clicks reuse that LPM's existing inventory window. Its LPM binding remains fixed when the console switches accounts. Closing it leaves the console and engines running. Ordinary sidebar navigation still switches the main workspace in place.

## Updating

Stop tasks and finish cleanup, quit PokeFleet, then replace the application with the new installer. Configuration, login data and inventory remain in the existing data directory. Export a backup before updating. macOS uses a verified DMG with manual replacement; no Apple Developer account is required for the existing distribution method.

The public update channel changes only after the owner publishes the 0.2.1 release assets. A successful CI build alone does not publish a release.

## Verification and artifact provenance

- Native Windows/macOS run: https://github.com/Richard202019Wang/pokefleet/actions/runs/34167254097 (success).
- Source head: `5a728efa497a8a7ddc4e027e5bc9f693d6a5adb1`; PR merge built by CI: `ba809eb7b55483881ae6af1679e6b3adccd0fd93`.
- Both platforms passed 27 core suites (including 16 stamp lifecycle regressions), 22 desktop tests and native Electron smoke/multi-LPM tests. Both macOS signatures passed verification. All 13 release asset hashes match the update manifests.
- Follow-up changes correct the development-only `chromium-pickle-js` lockfile version label to 0.2.0, matching its unchanged 0.2.0 tarball URL and integrity hash, and record release documentation. This does not change packaged application code or the verified installers.
