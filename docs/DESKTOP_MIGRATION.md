# Desktop migration plan

## Goal

Create PokeFleet Desktop for Windows and macOS without rewriting the REST/API business logic.

## First phase

1. Add an Electron shell with a renderer, preload bridge, and main process.
2. Introduce adapters for storage, scheduler, window/navigation, and IPC.
3. Keep the existing extension unchanged while desktop adapters are proven by tests.
4. Preserve checkpoint recovery, API-error pause/retry, and local inventory backups.

## Later phases

- Move persistent data to SQLite while retaining import/export compatibility.
- Replace Chrome OAuth and token plumbing with desktop authentication.
- Port UI screens in small, testable slices.
- Package and test Windows plus macOS Intel/Apple Silicon builds.

No desktop runtime code has been added by this organizational commit.
