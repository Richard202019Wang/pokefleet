# PokeFleet Desktop 0.3.5 / Core 1.13.5

This version includes all 0.3.4 features, fixes Stamp Rally scheduling and follower observations, and completes a desktop layout pass across the workspace pages. It is a local test version; no public Release or new installer download is implied by a source commit.

## Stamp Rally corrections

Previously a temporarily missing activity was retried only after all other eligible activities had been processed. A long-running collection could consume the remaining Timer before that retry happened.

Deferred activities now enter read-only background checks after 30 seconds, including while another activity is running. Each tick reads at most two affected accounts within a five-second probe budget. Group recovery checks the leader and the affected members; a recovered leader alone does not establish group recovery. Failed retries remain bounded by the existing two-retry limit.

A recovered activity is queued ahead of untried activities at the next confirmed activity boundary. Probes never stop a current task, create a replacement task, reconnect accounts or extend the original Timer. If the current activity runs until the Timer expires, queued work may still remain unfinished; the app does not promise completion within that Timer.

Follower observations now rotate through two accounts per normal five-second stamp tick while the leader is running. Each displayed progress value comes from that follower's own activity list and a current-activity task record. A 19-follower group normally takes approximately 50 seconds for one observation pass, plus request latency. Failed or ambiguous reads remain unknown. Completion and STOP decisions retain the separate authoritative checks.

Switching activities immediately replaces follower display rows with the new activity and a waiting-for-read state. Old completion text is retained only in a bounded internal history. Expired observations explicitly identify the displayed progress as an old reading.

## Desktop workspace

| Page | Changes |
| --- | --- |
| Run overview | Stable account rows with separate account, current activity, progress, state and last-read columns; expanded details no longer change other accounts' widths; deferred-activity notice and compact lifecycle strip |
| Rotation plans | Four persistent steps, less repeated content, task-specific quick configuration and symbiosis controls, consistent draft summary and fixed action footer |
| Account list | Stable list numbers, wider LPM/game-account columns, explicit session states, aligned headers and virtualized scrolling for large account pools |
| Account import | Input and preview panels, useful empty state, separate execution settings and masked preview passwords |
| Preset library | Separate sections for saved pages, Bundle import, local presets and account assignments |
| Tasks and logs | Consistent headings and log surface; footer recognizes an active Fleet instead of incorrectly reporting idle |
| Warehouse | Compact account summaries, capacity meters, structured threshold controls and grouped Finder help |
| Settings | Shared spacing and section styling for appearance, LPM spaces, backup and updates |

The original LPM Pokémon sprites, backgrounds, badges and Pokémon-card rendering are preserved. Screenshots use QA data rendered by the actual Electron application; they are not live account results or generated mockups.

An additional account-selection race was found with 3,500 test accounts: clicking “select filtered” immediately after typing could act on the previous filter. Filter-based selection now recomputes the query before changing selection. Changing the query also resets the virtual list scroll position.

## Validation

- Shared core regression suite, including 43 Stamp Rally lifecycle cases.
- Desktop adapter/unit tests.
- Native Electron smoke, restart, backup, multi-workspace and capacity/preset checks on the Linux test host.
- Native UI checks with 3,500 accounts, filtered selection, import password masking, expanded-row stability, narrow windows and screenshots of each workspace page.

Local validation uses mocked LPM services. Real LPM acceptance testing and native Mac/Windows installer verification remain necessary. GitHub-hosted builds are currently blocked by the owner's exhausted Actions allowance; this change is pushed without requesting another automatic build.

## Build locally

Use Node.js 24. See [Local packaging](LOCAL_PACKAGING.md) for Apple Silicon, Intel Mac and Windows instructions. Mac output filenames now explicitly include `arm64` or `x64` to avoid selecting the wrong architecture.
