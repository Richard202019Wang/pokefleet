# Local packaging

Use Node.js 24 and the source revision you intend to test. Check `desktop/package.json` before building: updating `main` and receiving a local patch are separate operations. Builds write to `desktop/dist` and use `--publish never`. They do not consume GitHub Actions minutes or publish an update.

## Apple Silicon and Intel macOS

Run from the repository root on a Mac:

```bash
git checkout main &&
git pull --ff-only origin main &&
cd desktop &&
npm ci &&
npm test &&
npm run dist -- --mac dmg zip --arm64 --x64 &&
open dist
```

An M1 Pro uses `PokeFleet Desktop-0.3.7-arm64.dmg`. Intel users use `PokeFleet Desktop-0.3.7-x64.dmg`. Drag the application into Applications, quit the older app completely, then launch the replacement. Existing application data is retained.

For an Apple Silicon-only build:

```bash
npm run dist -- --mac dmg zip --arm64
```

Mac builds retain ad-hoc signatures; Apple Developer notarization is not configured.

## Windows x64 on Windows

From the repository root, run these commands in a terminal, stopping if any command fails:

```text
cd desktop
npm ci
npm test
npm run dist -- --win nsis zip --x64
```

Validate the resulting installer on Windows before distributing it. Windows installers do not currently have a commercial code-signing certificate.

## Windows x64 from an Apple Silicon Mac

Docker Desktop must be installed and running. Run from the repository root (the directory containing `desktop` and `extension`):

```bash
docker run --rm --platform linux/amd64 \
  -v "$PWD:/project" \
  -v pokefleet-win-node-modules:/project/desktop/node_modules \
  -v pokefleet-win-electron-cache:/root/.cache/electron \
  -v pokefleet-win-builder-cache:/root/.cache/electron-builder \
  -w /project/desktop \
  electronuserland/builder:wine \
  bash -lc 'npm ci && npm run dist -- --win nsis zip --x64'
```

The entire repository is mounted because preparing the desktop core reads `extension/`. Container dependencies use a separate volume so they do not overwrite the Mac's native `node_modules`. This route uses x64 emulation on Apple Silicon and can be slow; a successful cross-build still requires a Windows launch test. The current patch was not installer-tested through this Docker route.

Other users install the produced DMG or EXE normally. They do not need Node.js, Docker, a source checkout, or a connection to the build machine.

## Applying the local 0.3.7 update

`PokeFleet-0.3.7-from-0.3.6.patch` applies to the successfully patched 0.3.6 source (local revision `53444a2`). Do not apply it directly to 0.3.4 or apply the old cumulative patch again. From the repository root:

```bash
git apply --check /path/to/PokeFleet-0.3.7-from-0.3.6.patch &&
git apply /path/to/PokeFleet-0.3.7-from-0.3.6.patch
```

If the check reports a conflict, stop without forcing it. After applying, `desktop/package.json` must report `0.3.7`. Build from this patched checkout without pulling or switching to another source revision. For an M1 Pro, use the resulting `PokeFleet Desktop-0.3.7-arm64.dmg` and replace the old application after safely finishing active tasks and quitting it.
