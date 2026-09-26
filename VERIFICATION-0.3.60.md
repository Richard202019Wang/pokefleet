# 0.3.60 validation

- Baseline: 0.3.59, source tree 150d9d7315cc8d7caa4d70d53c53b6825445b35a.
- Core regression: 69 files, including grouped stop/admission, auth recovery, watchdog, inventory/training, rename, reservations and preset changes.
- New stop/recovery test: 35 checks. Inject anchor HTTP 502, retain batch/cursor and retry on recovery; persist stop while the original task read is blocked; do not clean up concurrently; stop from error; malformed session payload does not establish offline; manual confirmation requires quiescent engine, matching run and explicit confirmation; reports and counters survive; confirmed stop remains stopped after recreation.
- Electron UI with simulated API: reproduce old error snapshot, inject HTTP 502 at network gateway, click real stop action, observe pending cleanup, confirm prior LPM disconnection, preserve completed records, keep reservations paused, reload still stopped.
- Installer checks: exact packaged source/core comparison, Windows version and ASAR integrity, Mac ad-hoc code/resource seals and final DMG application byte comparison. See SOURCE-VERSION.json for hashes and counts.
- Did not perform native Windows/macOS installation or use real game accounts. Mac ad-hoc signed, not notarized; Windows unsigned.
