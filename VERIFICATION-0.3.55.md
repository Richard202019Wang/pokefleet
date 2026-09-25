# 0.3.55 verification

- 61 existing focused rename/preset and desktop unit tests passed.
- 16 targeted account-parallel tests passed: a real simulated 20-account overlap; 3430 accounts / 34300 unique generated prefixes; full suffix preservation; shared history; capacity bounds and borrowed sessions; pending writes across restart; pause; session cleanup without a pending rename; initialization interruption; duplicate-start rejection; independent training and reservation preemption; exact coordinate checkpoints and point barriers.
- 66 core regression files passed. New Candy tests cover concurrent reservations against a shared budget, no lost journals, separate fleet runs, smart-training budget sharing, actual parallel Candy and coordinate execution through the fleet engine.
- Electron UI with simulated LPM passed: parallel rename, success-only protection, failed-only retry with fresh names, diagnostic export, manual and smart 1–20 controls, saved training concurrency after reload of settings. Screenshots reviewed.
- Existing scroll UI regression passed: real mouse-wheel scroll; 3430-account pagination; stable DOM and reading position; pause/resume; old/new CSV; training row, expanded detail, nested log and search focus.
- Final smart-training regression: 10 cases passed, including an empty first account with other concurrent accounts retaining their target report, retry context and Candy allocation summaries.
- Source/core syntax and whitespace checked.
- Windows/Mac ASAR bytes match; 226 source/core files match; Windows PE metadata/integrity and Mac ad-hoc seals verified. Final DMG verifies 279 application files/symlinks and partition CRCs; extracted Windows installer verifies 75 payload files.
- No real account changes or native Windows/macOS installation performed. Simulated concurrency does not establish upstream service capacity.
