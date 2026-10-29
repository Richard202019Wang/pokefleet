# Desktop 0.3.88 / Core 1.13.86

Adds Trick or Treat to the shared task registry. LPM bundles and single presets now retain this task, expose it in task selectors and use its configuration unchanged when dispatching accounts. Existing account concurrency, rotation, task ownership, and stop/recovery mechanisms apply.

The running view shows taps / target and distinguishes stopping from completion. Failed tasks retain their error messages. No new reward editor or guessed reward configuration is introduced.

Validation: 18 automated test entries passed, including preset round-trip and assignment, recorded start/stop request contracts, progress states, existing role/preset tests, and the Trick or Treat fleet stop/recovery harness (35 assertions). Packages verified for archive integrity and embedded application versions. No native installation or live LPM account execution performed.
