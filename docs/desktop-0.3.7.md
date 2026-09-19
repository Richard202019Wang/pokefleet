# PokeFleet Desktop 0.3.7 / Core 1.13.7

The plan editor now follows the approved selection-first layout: task checkboxes, ordered task cards with saved-preset selectors, and a live execution summary. The natural-language input and its preview button have been removed. Configuration-file import/export remains in Advanced, with preview and explicit apply. No separate configuration layer or automatic run is introduced.

The four existing steps remain: accounts, formation/roles, tasks, and finish rules. Summary edit buttons return to the corresponding step. Preset selection and arrow reordering update the original form fields, scheme storage, and start review. Extra task types remain available under More tasks. Service defaults and per-account assigned presets are retained as explicit source choices. The summary reports incomplete settings, role overrides and the current symbiosis page without claiming that a draft has passed a live preflight.

Task ordering controls dispatch order; it does not imply that each task finishes before the next is created. Use symbiosis pages for complete sequential stages. Original inventory rendering, real account data, and saved schemes are retained.

Stamp Rally follower progress now has two saved scheme settings: the delay after completing a round (5–300 seconds, default 15), and concurrent reads (1–6, default 3). Every round covers the entire follower group. The existing approximately five-second lifecycle scheduler resumes pending reads and starts a new round when due. Network duration and scheduling can extend the effective refresh interval.

Reads share a six-request ceiling across groups in the same engine. A bounded work budget checkpoints unread accounts for the next tick. Finished rounds wait the configured interval, overlapping phase calls remain serialized, and activity changes start a new round. Rate limits pause further follower requests for at least 30 seconds or the server Retry-After, whichever is longer; the run page shows the pause. These controls apply on the next scheme start, not to a running batch.

Task chips use native checkboxes without conflicting pseudo-element offsets. Shorter plan windows reserve more room for the scrollable settings. Deferred activity errors now explicitly state that only that activity is skipped while other current activities continue. Distinct LEGO activity IDs remain distinct; names alone are never used to merge them.

The [0.3.6 UI and correctness behavior](desktop-0.3.6.md) is retained. Validation uses mocked LPM services; Mac/Windows installer and real-account acceptance testing remain separate. This local revision does not imply a GitHub main push or public Release.

Validation: 37 core regression files, 23 desktop unit tests, native Electron smoke/restart checks, and the full workspace UI suite passed. UI checks cover saved-preset projection, task reordering and scheme reload, start-review cancellation, 3,500 virtualized accounts, narrow windows, and screenshots of the editor and other workspace pages. Follower polling tests include all 19 followers, concurrency limits, interrupted rounds, overlapping advances, shared limits across groups, and rate-limit recovery.
