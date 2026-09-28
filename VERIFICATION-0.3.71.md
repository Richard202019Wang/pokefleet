# Verification — Desktop 0.3.71 / Core 1.13.69

- Full core regression: 81 files passed. Final focused simple/legacy/fleet relay run: 31 tests passed, including 11 simple scheduler cases after start-boundary refinement.
- Scheduler coverage: duration and pause chains; chronological sorting of fixed windows and attached successors; mixed local/computer clocks; current machine timezone changes; midnight/multi-day and DST gaps/ambiguity; explicit overlap priorities; pause priority; approximate coordinate lookup and manual override; strict bulk parse errors; canonical input persistence; legacy validation; frozen immediate anchor; start boundary and fail-closed timezone conflicts.
- Electron simple UI: default simple editor, bulk input, automatic Tokyo timezone, unsaved draft survives reload, sorted preview and gaps, unresolved overlap blocks save, selected priority resolves it, saved input, enable/stop, original preset unchanged.
- Electron legacy relay regression: computer timezone, unequal windows/gap, actual task coordinates, existing battle protection at boundary, remaining accounts continue in the next region, original preset unchanged, manual stop prevents restart and survives reload.
- Preview screenshot visually inspected. Tests use an explicit UTC process timezone for deterministic fixture clocks; runtime uses the actual computer timezone.
- Vendored @photostructure/tz-lookup 11.7.0 (CC0-1.0); ESM export added, license and source notice included. No network lookup required at runtime.
- Native Windows/macOS installation and real account operations were not performed. Windows is unsigned; macOS is ad-hoc signed and not Apple notarized.

Packaging: 253 source/core files match both ASARs; Windows PE metadata/integrity and macOS ad-hoc seals passed. Final NSIS payload matches all 72 runtime files (generated uninstaller excluded); final DMG matches all 279 application files/symlinks and partition CRCs. Source archive contains 574 files.
