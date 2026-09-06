# PokeFleet v1.11.6 validation

Base: PokeFleet v1.11.5.

The item-bag regression was reproduced from the implementation: when no explicit total was present, all Inventory resource rows were summed and compared with the ordinary bag capacity. v1.11.6 removes that fallback, marks the total as reliable only when LPM supplies an explicit current-total field, and treats older unmarked snapshots as unknown.

Verified behavior:

- An explicit item total remains available and participates in capacity health.
- A payload with 12,000 mixed Inventory resources and a 500-slot bag produces `itemCount: null`, not 12,000.
- Rare Candy item 1301 and Rare Candy XL item 1302 remain readable when the total is unknown.
- Unknown item usage does not produce full/overflow health and does not match the 95% item-bag filter.
- Automatic Candy with a bag threshold safely skips unknown usage and performs no consuming POST.
- A Candy-only item refresh does not reconstruct or overwrite the total from mixed Inventory resources.
- Snapshot schema 4 is accepted by ZIP backup/restore; schemas 1-3 remain accepted.

Regression suites: 436 assertions passed across normalization, inventory database/UI/filter/archive/Drive, batch Candy selection and fleet/browser integration, login concurrency, preset-page dispatch, Researcher, solo/leader/follower dispatch and operation-lock release. All extension JavaScript passed syntax checks. The ZIP passed archive integrity validation.

No live LPM account was accessed and no Candy was consumed. If LPM does not expose an explicit current item total for an account, the UI intentionally shows `? / capacity` until an authoritative field is available.
