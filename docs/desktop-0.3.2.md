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

Core regression: 33 files passed. Desktop unit tests: 23 passed. Native UI tests and installer builds pending at initial candidate commit. No live LPM accounts were modified during tests.
