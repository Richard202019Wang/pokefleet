# Combined recovery validation — extension 1.11.12 / desktop 0.1.2

Initial baseline: `92d9c8f`. During development, main advanced independently to `b10e167` and `d6aa0f7`. All 143 initial files in that newer main tree were checked against their Git blob hashes, and its changes were adopted before applying the supplemental fixes. The subsequent desktop cancellation changes are also retained. The existing request-deadline helper, read timeout, popup delay indicator, cache-load recovery, desktop version display and regression tests are retained.

Two tests demonstrated failures on the original `92d9c8f` source: a consumed safety alarm was not replaced while a phase was pending, and HTTP 200 maintenance HTML was returned as null success. Both now pass. The combined suite also retains the new main branch's deadline and watchdog tests.

New scenarios test hanging headers and bodies, ignored aborts, caller signals with no timeout, body cancellation, already-cancelled mutations, late replies, activity balance, bounded 401 recovery, HTML HTTP 429/503, worker restart, lost alarms, saved future wake/backoff, and terminal/auth-halted runs. Desktop tests cover owner-scoped cancellation and IPC that does not return.

The screenshot-shaped integration fixture starts at batch 2, #721–740, leader #721, cursor 40, 173 checks. It continues to check 174 with 6/20 done, preserves the batch, and cannot issue an activate/create-task request. Failed reads produce 20 unknown states, preserve the last successful timestamp and reset completion confirmation; resumed reads keep the original batch.

Local verification: 24 core Node scripts and 12 desktop adapter tests. Native Windows/macOS Electron smoke and package results are recorded in [Desktop 0.1.2 handoff](DESKTOP_RELEASE_0.1.2.md). All APIs and notifications in tests are mocked.

The separate periodic watchdog follows [Chrome alarm persistence guidance](https://developer.chrome.com/docs/extensions/reference/api/alarms#persistence). It repairs wakeups; it does not clear an in-flight phase lock or infer successful battle completion from missing data.
