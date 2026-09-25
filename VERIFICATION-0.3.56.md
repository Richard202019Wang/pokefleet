# Verification — 0.3.56

- 49 focused rename/concurrency cases passed, including 34,300 variable-length candidates, preserved zero-prefixed suffixes, prefix uniqueness, paused serial/parallel batch migration, verified-success protection, and pending-request protection.
- 66 core regression files passed; the final shared prefix check/reserve serialization change was rechecked by all 49 focused cases.
- Electron UI harness passed for parallel rename, failed-only retry, successful-account protection, diagnostic JSON export and saved training concurrency settings.
- Windows and Mac ASAR files match all 226 packaged source/core files. PE version and integrity hashes verified.
- Mac ad-hoc resource and code-page hashes verified; final DMG payload and Windows installer payload checked separately before delivery.
- No native OS installation, Apple notarization, Windows signing or real account rename performed. Server-side name rejection remains unconfirmed; this release changes candidate generation and does not claim to resolve every upstream rejection.
