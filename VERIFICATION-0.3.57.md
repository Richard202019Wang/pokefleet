# Verification — 0.3.57

- 54 focused cases passed: 53 in combined rename/concurrency run, followed by the 18-case concurrency suite including one additional parallel manual-exclusion case.
- 34,300 generated candidates retain numeric order and leading zeros, use variable short lengths, and have unique case-insensitive letter combinations. Additional feature-source cases validate recognizable source letters and split five-digit runs.
- Manual confirmation is identity-bound; new previews, old failed rows, parallel workers and restart recovery preserve the completed account. Pending writes remain reviewable and never replay automatically.
- 66 core regression files passed. Electron UI covers new controls and manual-exclusion notice plus existing rename and training controls.
- Both runtime ASAR files match all 226 packaged source/core files; PE metadata and ASAR integrity verified. Mac ad-hoc code/resource seals verified. Final DMG and installer payloads are verified before delivery.
- No real account rename or native OS installation performed. Mac is ad-hoc signed and not notarized; Windows is unsigned. Successful upstream rename is not guaranteed.
