# PokeFleet Desktop 0.3.6 / Core 1.13.6

This revision implements the Pokémon-themed desktop references supplied by the owner. The earlier 0.3.5 layout pass was not an implementation of those reference images. This version retains its Stamp Rally fixes and all earlier functionality while rebuilding the affected desktop pages around the supplied layouts.

## Reference implementation

| Reference | Implemented behavior |
| --- | --- |
| Run center | Rotom heading, four live metrics, compact grid of Pokémon account identities, per-account progress and read time, a separate detail panel, lifecycle timeline and event log |
| Rotation plan | Four numbered steps, Eevee-assisted quick configuration, ordered task cards with actual switches, and a persistent draft summary and start review |
| Account management | Live account counts, online/offline/error/retained filters, a virtualized avatar list and a right-side inspector for the selected account |
| Batch import | Input, review and results stages; masked preview passwords; live success/failure/pending counters, stop/resume and access to the existing failure report |
| Capacity cleanup | Pokémon/item tabs, account names and usage meters on the left, selected-account summary and the original candy/cleanup rules on the right |
| Warehouse split view | Inventory and the selected group's live control panel in one window; separate native warehouse windows remain available |
| Settings | Selectable light/dark/system preview cards, standard/compact density, reduced interface transitions, and LPM account cards with a current-space/group overview |

Preset management, inventory capture, Finder and backup pages continue using their existing functions inside the same desktop styling. Original LPM inventory Pokémon sprites, forms, backgrounds and special badges remain unchanged. Bundled Pokémon account avatars are decorative stable identities; they do not represent an account's owned Pokémon.

All figures and states in the application come from actual account/session/task data. Unknown readings are not substituted with a leader's progress. The visual QA screenshots use explicitly labeled test fixtures, not live game accounts.

## Retained correctness fixes

The [0.3.5 Stamp Rally corrections](desktop-0.3.5.md) are retained: bounded background probes begin after the retry delay, recovered activities receive priority at the next safe activity boundary, and follower progress is read from each follower's own current activity. Activity switches clear old completion text immediately. The original Timer and completion protection remain intact.

Filtered account selection is recomputed before it changes the selected set. A filtered list containing thousands of accounts stays virtualized. Import creation also parses the latest input before submitting it; no credential fields are included in the new UI status events.

## Validation and distribution

Validation covers the shared-core regression suite, desktop unit tests, native Electron smoke/restart/workspace/capacity tests, and reference-UI checks on a Linux host with mocked LPM services. New UI checks exercise 3,500 virtualized accounts, filtered selection, avatar loading, account inspection, import execution/results, stable progress cards, narrow windows, appearance preferences and cleanup controls.

Native Mac and Windows installer acceptance testing and real LPM account testing are still required. No public Release or new installer download is implied by this local source revision. GitHub synchronization is reported separately from local completion.

Use the [local packaging guide](LOCAL_PACKAGING.md). Apple Silicon outputs include `arm64` in the filename; Intel Mac outputs include `x64`.
