# 0.3.51 verification

- 47 focused and desktop unit cases passed, including immutable original name through candidate rejection, pause/resume, late result reconciliation and existing uncertain-write protection.
- 65 core regression test files passed.
- Actual Electron browser with simulated LPM: rename page scrolls using wheel input; 3430-account results paginate to 100 rows; an unrelated background row update keeps visible DOM, page and inner/outer scroll positions.
- Actual rename pause/resume workflow: successful rows retain names and are not renamed again; original/new names and login account appear in exported CSV.
- Actual training components inside desktop warehouse scrolling area: newly completed row retains the opened record at the same screen position, including a record pushed beyond the default 50-row limit; nested log scroll, expanded state, search text and input focus remain stable.
- Existing 3430-account preview, error presentation, timeout/retry and diagnostics tests passed.
- Windows and Mac ASAR are identical; 223 packaged source/core files match source; PE version/header integrity and Mac ad-hoc resource/code seals verified.
- Final DMG: 279 bundle entries and partition CRCs verified.
- Real account writes and native Windows/macOS installation were not performed.
