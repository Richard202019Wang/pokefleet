# Pokémon training

The warehouse owns this feature. Start from one account's Pokémon details or select exact inventory entries. Never use a species ID as an instance ID: the write endpoints require the original uint64 string plus `X-Credential-ID`.

Execution order is evolution, power-up, Fast TM, first Charged TM, second Charged TM. Preview uses current inventory and server upgrade costs. Shared family resources are reserved in selection order, while user budgets apply per selected Pokémon. Unknown requirements fail closed and appear alongside the affected entry.

## LPM contract evidence

Checked 2026-09-19 against the public client at `https://play.livepokemap.com/_next/static/chunks/c56c7c10fb263a17.js` and its Pokémon UI. The supplied recordings independently show power-up/evolution success responses, and a TM request with `pokemon_id` as a string and `item_id:1202`.

| Operation | POST endpoint | Body fields |
| --- | --- | --- |
| Power-up preview | `/api/game/power_up_preview` | `pokemon_id`, `current_cp` |
| Power-up | `/api/game/power_up` | `pokemon_id`, `number_of_upgrades`, `current_cp` |
| Evolution | `/api/game/evolve` | `pokemon_id`, `target_dex_id`, optional `target_form`, `item_id`, `item_count` |
| TM | `/api/game/use_tm` | `pokemon_id`, `item_id`, optional `reroll_unlocked_move:true` for second Charged slot, `target_move` for Elite TM |

TM items: 1201 Fast, 1202 Charged, 1203 Elite Fast, 1204 Elite Charged. Read metadata from `/api/game_data`. The bundled snapshot combines LPM data with PokeMiners move translations and Game Master evolution restrictions; its source hashes are embedded in `extension/inventory/catalogs/training.json`. Rebuild using `desktop/scripts/build-training-catalog.py` with the four source files described in that script.

## Account rotation

The execution mode supports current online accounts or sequential account rotation. Preview and execution both read live data. Selections are grouped by account, preserving first-account and within-account selection order. At most one additional account is opened; `max_sessions` is read before admission. Sessions that existed before training are never owned or logged out. Offline protected accounts must be logged in manually.

`training_sessions.js` persists ownership before activation. A lost activation response is resolved by observing session status, never by repeating activation. Cleanup checks tasks and protected status before logout. Unconfirmed cleanup retains the session journal and operation lock; the warehouse queue exposes cleanup and an explicit offline acknowledgement for an uncertain activation. Restart pauses the queue and retains ownership. Updates, configuration imports and profile removal reject an outstanding training session.

## Checkpoint semantics

`training.js` persists a request intent and its reserved budget before every debit. Writes have no auth replay and no automatic retry. Read-only operations use bounded retries for 429/502/503/504, respecting backoff. After a write, live inventory is read. Missing acknowledgement or inconsistent results enter review. A reviewed but unresolved intent can only be closed with explicit user acknowledgement; it is not replayed.

The queue holds the shared session operation lock and the same-account resource guard, preventing local rotations, cleanup, dispatch and Rare Candy use from interleaving. External LPM tasks are checked before each action, but another client may still modify the account between requests; server rejection or inconsistent readback stops that entry. Application restart pauses active plans. The desktop updater and configuration importer also check for running or uncertain training work.

Second-slot unlocking is not included. Normal evolution with a costume, unknown form or unverified buddy/time/quest/lure requirement stops with a reason. No speculative raw RPC or historical battle-stat connection is introduced.
