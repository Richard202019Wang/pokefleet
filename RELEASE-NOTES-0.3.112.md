# 0.3.112 — cultivation request reduction and clearer controls

Based on 0.3.111. Explicit SUCCESS for normal/XL candy updates shared local resource balances and persists the successful action before continuing; missing acknowledgements and ambiguous writes retain their existing non-replay checks. Candy followed by power-up avoids the intermediate full inventory read. Power-up still reads back actual level/CP; evolution and random skill outcomes still require verification.

Within the same active account, recently read inventory may be reused for up to ten seconds for candidate selection and initial row processing. Writes invalidate it, except acknowledged candy which updates the resource ledger. Pure candy batches refresh once at account completion. No cached read substitutes for a pending-write verification. Account changes, new batches and cancellation invalidate reuse.

Concurrent session/task reads share an in-flight request, without caching the completed global response. This reduces simultaneous duplicate reads without inventing LPM rate-limit quotas.

UI: sticky primary operation controls above history, account progress bar, compact concurrency/retry summary, collapsed active-account list instead of 54 IDs occupying the main screen. Stop/release behavior from 0.3.111 is preserved.

Regression checks include exact request ordering: read → normal candy → XL candy → final read, plus hung-request cancellation at 54 lanes, missing specimens, uncertain consumption, UI configuration and desktop tests. No live-account throughput claim is made.
