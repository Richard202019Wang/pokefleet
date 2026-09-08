# In-App Updates and Release Delivery

The updater uses `Richard202019Wang/pokefleet-releases`, separately from the private source repository. Installer contents can be extracted; a private source repository does not make distributed application code confidential. Version 0.3.4 has not been publicly released. See the [current version notes](desktop-0.3.4.md) for test-package availability.

## Installing updates

- Install an updater-capable version manually if upgrading from an early release without the current update channel.
- **Mac:** check for updates, download the DMG matching the running architecture and verify its SHA-512 checksum. Finish tasks, quit through the application menu and replace the application in Applications. This is a manual replacement flow; first launch may require macOS approval.
- **Windows:** check and download, then explicitly confirm restart and installation. The application checks that rotations, cleanup, independent jobs, inventory capture and outstanding requests have finished, blocks new work and checks again. An installer failure restores operation.
- Automatic checks run 30 seconds after startup and every six hours. Desktop Settings can also check immediately. Downloads require user action, and ordinary exit does not install an update.
- Network, checksum and timeout errors appear in settings and in `logs/updater.log` under the user data directory. A failed release lookup is not reported as “up to date.”

## Navigation

Sidebar navigation reuses the console window. Selecting the current page does not reload it, and returning to the console retains the selected section and saved rotation form. Navigation waits for form persistence. The inventory also supports an independent window. The hidden engine continues across navigation and window closure.

## Publishing

Publishing is a separate owner-authorized operation. Updating `main` does not publish binaries or advance the updater channel.

Release preparation normalizes filenames and verifies asset SHA-512 checksums. Public release assets consist of installers, platform ZIPs, `latest.yml`, `latest-mac.yml` and blockmaps. Do not include source archives, QA screenshots, user data or credentials in the public distribution repository.

The historical `publish-release.py` delivery flow validates its pinned CI source and successful build, downloads artifacts, verifies assets and checks the destination repository before uploading a draft and then publishing it. It must run while those CI artifacts remain available; published Release assets have their own lifecycle. Follow that script's version-specific guide before using it for another build.

For the repository's release workflow:

1. Integrate reviewed source into `main`.
2. Configure `POKEFLEET_RELEASE_TOKEN` as a repository secret with Contents write permission limited to the binary distribution repository. Never embed it in the client.
3. Update desktop package versions and the release notes.
4. Run `Publish desktop updates` only for an authorized release. Review its target and inputs: `include_macos`, `mac_signed` and `publish`. Publishing occurs only after platform builds and manifest checks succeed; a draft is not an available updater release.
5. A published higher version is required for installed applications to receive an update.

The existing unsigned-developer Mac path uses ad-hoc signing and DMG replacement. A future Developer ID flow requires the appropriate signing and notarization credentials and separate validation. Do not put those credentials in source or chat.

## Verification

Updater regressions cover manifest reads, architecture selection, checksum rejection, retries, deadlines and installation guards. Native tests cover window navigation, saved forms, active task persistence, backups and update controls. The Mac adapter uses pinned electron-updater 6.8.9 verification and caching without relying on the Developer ID-dependent Squirrel installation path. Live cross-version delivery must be verified against the actual published release.
