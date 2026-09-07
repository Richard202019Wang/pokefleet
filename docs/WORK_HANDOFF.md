# PokeFleet recovery handoff

User: Richard. Continue the earlier desktop migration, repair silent Fleet hangs during LPM updates, and save completed stages to GitHub.

The original four desktop migration stages were already complete at 92d9c8f. This task reproduced lost safety wakeups and maintenance HTML incorrectly accepted as success. During work, main advanced to b10e167, d6aa0f7 and the documentation-only fc591dc. All have been integrated; none of their fixes or release records were discarded. The fc591dc documentation integration does not change the tested runtime or installers.

Current review branch: codex/lpm-recovery-v1.11.11 (the historical branch name is retained). Final versions: extension 1.11.12, Desktop 0.1.2. Implementation head: b6ee9f22d4a7963e2557abc0861249b5dc7bfbfb. PR: https://github.com/Richard202019Wang/pokefleet/pull/1 .

24 core scripts and 12 desktop adapter tests pass. Native Windows/macOS CI: https://github.com/Richard202019Wang/pokefleet/actions/runs/34139394299 . Both native jobs completed successfully, including signing and packaging. Package checksums are recorded in DESKTOP_RELEASE_0.1.2.md. Deliverables: extension ZIP, Windows Setup EXE, macOS Intel/Apple Silicon DMGs, and the Chinese ReadMe.

Approval state: automatic review rejected moving main directly to this task's new commit because the exact direct-to-main change lacked explicit approval. Subsequent work used the isolated branch and draft PR. Do not route around that rejection or retry a main update unless Richard explicitly approves this concrete PR. Main received b10e167/d6aa0f7 independently; those updates were observed, not made by this task.

No live LPM login, game action, candy consumption or real notification was performed. User-device validation of the real LPM and personal cloud/OS credentials remains necessary. Fixed-capacity multi-group mode is still deferred; do not add it implicitly.
