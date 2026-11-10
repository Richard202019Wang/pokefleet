# PokeFleet Desktop 0.3.107 — 0.3.104 stability baseline

This version intentionally restores the 0.3.104 cultivation UI and worker architecture, removing the 0.3.105–0.3.106 UI rework that could throw `Cannot read properties of null (reading 'selectedOptions')`.

Targeted fixes:
- A manual pause immediately prevents new training requests; server acknowledgments and logout remain background work, and unknown results are retained without resubmission.
- Parallel pause is displayed as paused, even when some lanes have unconfirmed requests.
- Newly added batch rows inherit unified power-up and candy resource settings until individually overridden; move targets remain per-row, and the rare-candy and XL mixed allocation from 0.3.104 remains supported.
- Retry after a failed training-page initialization clears the old account-selector container to prevent duplicate selectors.

A request already submitted to LPM cannot be cancelled retroactively. Unconfirmed debits remain in audit history and are never automatically resent.
