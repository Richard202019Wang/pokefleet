# PokeFleet Desktop 0.3.2

Cumulative test release based on Desktop 0.3.1 / core 1.13.1. Includes the previous Chinese configuration, stamp, grouping and recovery changes. No need to install 0.3.1 first.

## Deadline protection

In Plans → Finish → Raid / Max, choose status mode, enable a time limit and enable “到时保护收尾”. The independent deadline threshold defaults to 18 accounts and the configurable maximum tail wait defaults to 5 minutes. Existing saved configurations keep their previous hard-deadline behavior unless enabled.

At the deadline, a batch at or above this threshold protects currently catching Raid accounts. Below threshold, it also protects current battles and rejoining, including their transition to catching. The wait list and absolute deadline are durable. Released accounts cannot rejoin. Fresh stable reads confirm that each protected task has settled. API errors, task replacement and unknown messages do not mean completion. At the tail limit, strict teardown is requested and outstanding accounts are logged/notified. Manual stop retains its existing immediate cleanup semantics. Observation-only mode retains Timer behavior.

Max battle states are supported, but there is no verified Max catching phrase. Unrecognized running states are held as unknown during tail protection, bounded by its time limit. Network/auth failures may prevent the server from accepting cleanup; the app does not claim successful disconnect until confirmed.

## Interface

Running view has per-account state tiles, four live counters, a batch phase indicator, separate pool progress and an event feed. Repeated consecutive battle polls collapse; all original logs remain available for inspection/export. Long account lists expand on demand. Warehouse supports a console pane with group selection and retains its independent window. Shared light/dark styles, aligned switches, capacity bars and collapsible static help apply across Plans, Warehouse and Settings.

## Import pacing

Import interval supports 0–86400 seconds, including decimals, and is stored locally. Zero continues serially after the preceding request completes. Actual rate-limit responses override user pacing; Retry-After and explicit server wait durations survive job reload. No concurrent burst import is introduced. Per-account attempt count is passed through correctly.

## Verification

Core regression: 33 files passed. Desktop unit tests: 23 passed. Publisher tests: 6 passed. Battle fleet integration: 54 assertions passed.

macOS and Windows native UI suites passed, including scheme save/reload, zero/fractional import intervals, twenty-account light/dark layouts, warehouse split view, multi-LPM and multi-group isolation, independent windows and recovery checks. Test services and the labeled twenty-account UI projection use simulated data; no live LPM accounts were modified.

macOS Intel, Apple Silicon and Windows x64 installer builds passed. Both macOS app bundles passed deep strict ad-hoc signature verification. CI run: https://github.com/Richard202019Wang/pokefleet/actions/runs/34185526103 .

Built branch commit: `65e283482eaa9ce4463f983b3f5f0b36fded77b5`. CI merge checkout: `b7c0d413118090f12b6e51bfc3c3e175a706b444`. Both resolve to the verified source tree `9e8f37ccb4009f5682328c78be548acd1d821dad`.

Source changes are committed in stages on the private development branch; main is not merged. The public v0.3.2 update channel has not been published. The standalone installer supports direct cumulative testing; the offline publication kit contains native assets and checksums for upload from the user's authenticated GitHub CLI.
