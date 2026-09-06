# v1.11.7 validation

Base: repository commit 7e7b3304ff413b0946cebc29161250d7758823cd, extension v1.11.6.
All 64 baseline extension files matched the GitHub blobs before editing.

Verified with mocked APIs and local browser fixtures:

- No collection request when the scheduling policy disallows it.
- Foreground API activity aborts collection and is not delayed by collection.
- Stop/disable/phase changes prevent subsequent reads and partial snapshot saves.
- Old batch queue entries are removed during teardown.
- HTTP 429 pauses the entire capture queue; background 401 cannot trigger auth recovery/replay.
- Ordinary API calls retain foreground activity bracketing.
- Inventory-only Fleet captures all three fixture accounts across two batches, without tasks, and disconnects after capture.
- Normal leader Fleet queues each batch only after the soak state is committed.
- Account exclusion is applied before pagination/counting and supports multiple numeric/string CIDs.
- Browser checks cover exclusion persistence/clear, capture command controls, account filters/pagination, Candy confirmation, light/dark themes, and mobile width.
- Historical normalization, inventory DB/filter/archive/Drive, Candy, Fleet, login concurrency, preset dispatch, Researcher, solo dispatch and lock-settling suites passed.
- Test paths were repaired for the prior repository restructure from PokeFleet/ to extension/.

No real LPM login, task, account operation, or Candy consumption was performed. No live-server latency or backend load guarantee is claimed. Cancelling fetch locally does not undo work already accepted by the server.

Run Node tests from any directory; DB suites need FAKE_INDEXEDDB_AUTO_URL pointing to fake-indexeddb/auto/index.mjs. Browser suites need Playwright and CHROMIUM_PATH. The browser tests intercept remote resources and API responses with fixtures.
