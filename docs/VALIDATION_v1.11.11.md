# v1.11.11 / Desktop 0.1.1 validation

Baseline: GitHub `92d9c8fdc89229315e97185aa7225033b2337009`. All 138 source files were checked against the remote Git blob hashes; the complete source tree matched `3595d948e43231ca8ee4301b47d0ebc4865e61d2`.

## Reproduction and regression

The same two regression tests fail on the unchanged baseline and pass after the fix:

1. While a Fleet phase is pending, consume its safety alarm and call `advanceFleet` again. The baseline returns its pending promise without replacing the alarm. The fix retains the same promise and restores a durable wake without a second API call.
2. Return a maintenance HTML page with status 200. The baseline returns null as success; the fix raises a temporary `INVALID_RESPONSE` error.

Additional scenarios cover a fetch that ignores abort, a body that never completes after headers, a supplied signal without its own deadline, body cancellation, a cancelled request that must never dispatch, late mutation results, balanced API activity, bounded 401 recovery, HTTP 429/503 status preservation, ordinary worker restart, lost alarms, unchanged future alarms, service backoff, and terminal/auth-halted runs.

The screenshot-shaped Fleet fixture keeps batch 2, accounts #721–740, leader #721, cursor 40 and 173 prior checks. After recovery the same batch reaches check 174 with 6/20 done. No activate/create-task API is available in this fixture, so unexpected replay fails the test. Service failures leave all 20 statuses unknown, preserve the last successful check, and reset completion confirmation. Continuing failures and restored reads produce logs.

Desktop tests also cancel a transport/body that ignores abort, verify owner isolation and a single mutation attempt, and ensure cancellation during renderer body serialization prevents dispatch.

## Local results

- 22 Node core regression scripts passed (20 existing, 2 new).
- 12 desktop adapter tests passed after preparing the shared extension core.
- Existing battle integration: 44 assertions passed; execution-window integration: 51 assertions passed (included in the 22 scripts).
- Native Electron smoke tests and Windows/macOS packages are produced by the existing [Desktop build and verification workflow](https://github.com/Richard202019Wang/pokefleet/actions/workflows/desktop.yml) after the implementation checkpoint is pushed. Final outcome is recorded in the desktop release handoff.

All API tests use mocks. No real LPM login, game action, candy consumption, or notification was performed.

## Scheduling reference

Chrome may delay alarms and does not emit browser startup/install events for every ordinary worker wake. The recovery design follows the official [alarm persistence guidance](https://developer.chrome.com/docs/extensions/reference/api/alarms#persistence) and [service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle). A sleeping or closed computer cannot be made to continue work by this watchdog; on wake, saved deadlines are rechecked.
