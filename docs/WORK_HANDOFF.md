# PokeFleet recovery handoff

User: Richard. Continue the earlier desktop migration, repair silent Fleet hangs during LPM updates, and save completed stages to GitHub.

The original four desktop migration stages were already complete at 92d9c8f. This task reproduced lost safety wakeups and maintenance HTML incorrectly accepted as success. During work, main advanced to b10e167, d6aa0f7 and the documentation-only fc591dc. All have been integrated; none of their fixes or release records were discarded. The fc591dc documentation integration does not change the tested runtime or installers.

Current review branch: codex/lpm-recovery-v1.11.11 (the historical branch name is retained). Current versions: extension 1.11.12, Desktop 0.1.3. UI implementation head: 358875b5f133016d097e1644e504cb5e325db766; recovery baseline: b6ee9f22d4a7963e2557abc0861249b5dc7bfbfb. PR: https://github.com/Richard202019Wang/pokefleet/pull/1 .

24 core scripts and 12 desktop adapter tests pass. Native Windows/macOS CI: https://github.com/Richard202019Wang/pokefleet/actions/runs/34139394299 . Both native jobs completed successfully, including signing and packaging. Package checksums are recorded in DESKTOP_RELEASE_0.1.2.md. Deliverables: extension ZIP, Windows Setup EXE, macOS Intel/Apple Silicon DMGs, and the Chinese ReadMe.

Approval state: automatic review rejected moving main directly to this task's new commit because the exact direct-to-main change lacked explicit approval. Subsequent work used the isolated branch and draft PR. Do not route around that rejection or retry a main update unless Richard explicitly approves this concrete PR. Main received b10e167/d6aa0f7 independently; those updates were observed, not made by this task.

No live LPM login, game action, candy consumption or real notification was performed. User-device validation of the real LPM and personal cloud/OS credentials remains necessary. Fixed-capacity multi-group mode is still deferred; do not add it implicitly.

## Latest: Desktop UI 0.1.3

Richard next reported that the app occupied only the upper-left area and asked to improve the UI and explain software updates. The fixed 780×600 html/body rules and stylesheet ordering were confirmed as the layout cause. Desktop-only full-viewport sizing, sidebar navigation, centered login, responsive Fleet parameter groups and consistent settings are complete. The core remains extension 1.11.12. Application identity, data paths, storage schema and business logic were preserved. Updates are manual in-place replacement; instructions and version display are built into Settings.

Implementation: 358875b5f133016d097e1644e504cb5e325db766, tree 4b340726b74da2463af36601e3d1733670b375cd. Both Windows/macOS native jobs passed at https://github.com/Richard202019Wang/pokefleet/actions/runs/34147105045 (CI merge 85a3473ef11bc1a486aa529dcb841046643d377a has the identical source tree). 24 core scripts and 12 desktop adapter tests pass, plus native layout/rendering checks and existing workflow, restart and data-retention smoke tests. Light/dark and narrow/wide screenshots were inspected. Installers, previews and the Chinese update guide are delivered separately; checksums and exact scope are in DESKTOP_RELEASE_0.1.3.md.

The user deferred other topics; they did not approve the previous main merge. Keep work in the existing review branch/PR and do not retry main until explicitly approved. The immediate UI/update task is complete.

## Latest: in-app updater 0.1.4

Richard explicitly requested implementing the previously agreed in-app update feature. Added electron-updater 6.8.9, main-process update state, settings actions/progress, sidebar notice, idle-before-install protection, visible errors/logging, a separate manual release workflow and metadata/hash validation. Source/private and exact-main approval constraints remain unchanged. No public binary repository or Apple signing credentials are configured; do not claim live OTA delivery works yet. Read DESKTOP_UPDATES.md before publishing. 19 desktop tests and 24 core regression scripts pass. Native Windows/macOS smoke and packaging passed at https://github.com/Richard202019Wang/pokefleet/actions/runs/34150267835 . Tested implementation: ccef3025c045e3c998a8037cefad943d40a464ee; CI merge 0a44bac14534888b94e624fb4a38438e8dfcaeeb has the same tree 12a39fe431546b207d67be041f93da5b1ae2350a. This final follow-up changes only sidebar update-notice CSS and validation notes. No installer was publicly released; Mac packages remain ad-hoc in ordinary CI, so no real signed cross-version update has been claimed.

## Latest: Desktop 0.1.5 single-window navigation and public distribution

Richard approved a separate public binary repository, keeping source private, and the no-Apple-account approach (Mac in-app DMG download + manual replacement; Windows confirmed installer). This approval persists; do not ask again. He also requested sidebar routes use the same window. Implemented queued single-window routing, console tab/form persistence and independent engine lifetime. Mac uses a pinned AppUpdater DMG adapter with SHA-512 verification and architecture selection, never the native signed-only Squirrel install flow. Default binary repository: Richard202019Wang/pokefleet-releases. Source main merge remains outside prior approval.

20 desktop tests pass locally. Native CI validation pending for this new code. Current connector can save source and read artifacts but exposes no create-repository/create-release/upload-release APIs; installed GitHub plugin inspection confirmed no additional callable capability. No public repository or Release has yet been created by this task. Prepare a verified release bundle and owner-run GitHub CLI publishing helper; do not claim publication until confirmed.
