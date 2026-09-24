# Pokémon training

Use the independent Training entry in the desktop sidebar (or the Batch Training tab in the extension warehouse). Select accounts, species/form and per-account attack-IV/IV/CP/all matching policy, then optionally exclude individual candidates. The queue stores selection rules and reranks live inventory before each specimen. No detail-card entry is needed. Never use a species ID as an instance ID: the write endpoints require the original uint64 string plus `X-Credential-ID`.

Execution order is evolution, power-up, Fast TM, first Charged TM, second Charged TM. Preview uses current inventory; power costs are deferred until evolution is confirmed. Shared family resources are reserved in selection order, while user budgets apply per selected Pokémon. Unknown requirements fail closed and appear alongside the affected entry.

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

The execution mode supports current online accounts or sequential account rotation. Direct execution is the default: queue account/species/ranking rules, then read live inventory and resources when each account is online. Optional preview reads live data in a separate rotation. Selections are grouped by account, preserving first-account and within-account selection order. At most one additional account is opened; `max_sessions` is read before admission. Sessions that existed before training are never owned or logged out. Protected accounts are excluded from selection and execution.

`training_sessions.js` persists ownership before activation. A lost activation response is resolved by observing session status, never by repeating activation. Cleanup checks tasks and protected status before logout. Unconfirmed cleanup retains the session journal and operation lock; the warehouse queue exposes cleanup and an explicit offline acknowledgement for an uncertain activation. Restart pauses the queue and retains ownership. Updates, configuration imports and profile removal reject an outstanding training session.

## Checkpoint semantics

`training.js` persists a request intent and its reserved budget before every debit. Writes have no auth replay and no automatic retry. Read-only operations use bounded retries for 429/502/503/504, respecting backoff. After a write, live inventory is read. Missing acknowledgement or inconsistent results enter review. A reviewed but unresolved intent can only be closed with explicit user acknowledgement; it is not replayed.

The queue holds the shared session operation lock and the same-account resource guard, preventing local rotations, cleanup, dispatch and Rare Candy use from interleaving. External LPM tasks are checked before each action, but another client may still modify the account between requests; server rejection or inconsistent readback stops that entry. Application restart pauses active plans. The desktop updater and configuration importer also check for running or uncertain training work.

Second-slot unlocking is not included. Normal evolution with a costume, unknown form or unverified buddy/time/quest/lure requirement stops with a reason. No speculative raw RPC or historical battle-stat connection is introduced.

## Batch training 0.3.36

Targets display full multi-step evolution routes with absolute stage labels. The selector is always available; target move pools follow the selected final form. Incomplete pricing metadata may expose the route but cannot authorize a debit. Random or unverified evolution conditions retain explicit skip reasons.

Existing family Candy and XL Candy permissions are independent. Rare Candy (1301) and Rare Candy XL (1302) are disabled by default. Opting in adds only available, budgeted items to planning balances. Preview reserves conversion items across all Pokémon on an account and subtracts only the original family balance used, avoiding double reservations. During execution each shortfall is converted immediately before its action; the persisted request intent records both Pokémon and resource balances. A conversion is verified only when the item count decreases and the family count increases by exactly the expected amount with unchanged Pokémon identity/state. Unknown outcomes pause for reconciliation and are never replayed.

The legacy exact-instance API still accepts at most 100 instances. The independent batch UI now uses the dynamic selection rules described below.

## Batch training 0.3.37

Account pools use the same full-list label/credential-ID sorting as rotation: all nonprotected accounts, ordinal range, exact name list, or saved selected accounts, in forward/reverse order. A saved rotation selection can be applied directly. Ordinal ranges are sliced before protected accounts are removed. Snapshot retrieval is local and parallel; selection changes invalidate old candidates.

Attack priority sorts attack IV descending, then CP descending. The optional advanced-stage priority selects a closer existing ancestor of the chosen final target before applying the normal ranking. It only includes the selected route, includes a final-stage specimen when it still needs power or moves, and applies per-account limits after sorting. The candidate list always shows the exact selected stage and instance.

Maximum level displays automatic calculation; only a specified level exposes an editable number. Second Charge is hidden by default. Opt-in is offered only for already-unlocked specimens; locked specimens keep their first-slot plan, with no second-slot target or unlock debit.

The direct queue avoids a separate preview login cycle and validates resources immediately before the first debit. Each confirmed readback feeds the next step, removing the duplicate inventory fetch and fixed inter-step delay. Inconsistent inventory is retried read-only at 0.5/1/2 seconds; mutations are never retried. Evolution can replace the instance ID: an exact ID returned by the evolution response is followed, or a unique new target specimen must match all three IVs, level and available invariant flags. Pre-existing target specimens are never used as a substitute. The original selection key stays stable in the job while subsequent writes use the confirmed evolved instance ID. Uncertain results remain reviewable after restart.

## Batch training 0.3.38

The independent UI submits account IDs, species/form, attack-IV/IV/CP policy, per-account quota, advanced-stage preference and exclusions. These are rules, not a frozen list of preview IDs. Each account is read live; already-achieved goals and previously attempted identities (including confirmed evolved aliases) are excluded. A missing or unsuitable candidate is replaced by the next eligible specimen. Exhausted accounts continue to the next account. The quota counts specimens with a confirmed resource-changing action; a partial result that already spent resources consumes a quota slot. Explicit pre-effect rejections do not. All-matching mode continues through eligible specimens. A mutation with an unknown result pauses for reconciliation and never causes substitution or replay.

Every direct specimen follows evolution → power → Fast → Charge 1 → optional unlocked Charge 2. Evolution planning does not validate future move targets or power costs. After evolution, power costs use the confirmed new ID and CP; a cached power plan is reused only for the same fingerprint. Invalid move targets skip that slot and allow the other slots to proceed. Normal form zero/string-zero and costume zero are canonicalized. Second-slot unlocking remains unsupported.

Full readbacks atomically replace the account inventory index: disappeared IDs are removed and all current/evolved IDs are inserted. Older snapshots cannot overwrite newer ones. The source species and final target are independent of the transient candidate list, so reread and batch completion retain stage, level and move selections. Explicit live reread clears stale candidates, rotates accounts and replaces their snapshots; quick account selection uses local display data, while execution always reads live. Optional preview never pins the execution identities and defers post-evolution power pricing.

## Batch training 0.3.39

The optional “仅培养非闪光精灵” checkbox defaults off and adds `nonShinyOnly` to the persisted selection rule. Filtering happens before ranking and per-account limits, including advanced-stage priority and all-matching mode. Preview, direct execution, replacement candidates and resumed rules share this constraint. Each debit additionally checks the current normalized shiny flag. Unknown local flags are not selected by the restricted rule; live snapshots use the established inventory normalizer. Live reread and goal changes preserve the checkbox. If an account has only shiny candidates, it continues to the next account without filling the quota with shinies.

## Batch training 0.3.40

The optional “仅培养极巨化或超极巨化精灵” checkbox defaults off and persists `maxOnly` in the selection rule. Either normalized Dynamax or Gigantamax capability qualifies; this uses the existing inventory traits parser (bread modes 1, 2 and 3 or explicit capability aliases), never a species-name inference. Ordinary, unknown and Eternamax-only flags do not qualify. Filtering precedes stage/attack/CP ranking and quota limits. It composes with `nonShinyOnly` by intersection and applies to preview, live queue, automatic fallback and each debit check. Reread and goal changes preserve both checkboxes. Accounts without matching candidates continue to the next account. This option selects eligible specimens for the existing evolution/power/move pipeline; it does not upgrade Max Moves or convert ordinary specimens into Max-capable ones.

## Batch training 0.3.41

Training settings and current-batch records are separate tabs. Starting a batch opens records, with current account/step, outcome counts, verified resource totals, latest-first structured operation entries, result filters, CID/specimen search and expandable before/current/step details. Each new batch replaces the current record. The UI may hide already-finished rows and older log entries to follow subsequent work; this changes only the view and can be reversed.

Confirmed action readbacks record per-row events and confirmed spend separately from reserved/submitted budget. Explicit rejection never enters verified spend. Reconciliation records a confirmed action only when its pending result is verified. The job log retains the latest 300 entries and each row retains the latest 100 step entries. Lists page in increments of 50.

`trainingClearRecords` requires the current job ID, no active processing/preview, no pending debit and no owned session. Completed/closed jobs may be cleared. A paused job requires explicit `endPaused:true`, which discards remaining work. Clearing deletes only the training job, preview and stop marker; warehouse snapshots/settings remain intact. Stale-window cleanup cannot clear a newer batch. Unknown write outcomes retain the existing review flow.

Desktop IPC source matching ignores only URL fragments. Workspace host, document path, query/group and main-frame ownership remain checked, so warehouse ↔ training hash navigation works without weakening cross-workspace isolation.

## 0.3.42：无法培养的账号快速跳过

每个账号读取一次最新背包后，在本地批量检查进化路线、道具、糖果和条件；全部候选无法执行时，合并原因并直接换下一个账号。不会为了同一种缺道具原因逐只重读库存。仍有适用精灵则按原排序继续，已有最终形态可强化或洗技能的不会因缺进化道具被误跳过。仅洗技能且没有可用学习器也合并跳过。

本次记录显示跳过账号数量，操作记录和账号结果保留原因及排除数量。账号级跳过不生成大量逐只失败记录。已允许的神奇糖果、部分培养、保留量和预算仍参与判断；结果不确定时仍须先核对。

## 0.3.43：进化目标门槛与培养值守

“资源不足时做到可达部分”只允许先完成能够执行的进化步骤；未达到所选目标阶段（或唯一分支末段）时，不再强化或洗技能。达到阶段后才执行后续步骤，强化仍按原来的部分培养、预算与保留量规则处理。

新建培养界面默认启用值守，可取消勾选。暂时读取失败使用 5、10、20、40、60 秒退避，最长间隔 60 秒；保留精灵、步骤和待核对请求。已发送的消耗请求只读回核对，确认后继续，不重发。缺失或不完整的背包响应不会清空仓库或直接跳号。永久权限错误保留断点等待处理。

记录显示重试次数、原因和下次时间。手动停止取消自动恢复；未停止的值守计划在应用重启后自动恢复，旧计划或关闭值守的计划仍手动继续。未知登录不重复发送；收尾读取失败重试会话清理。

## 0.3.44 预约与全部断开
定时预约选择抢断时会停止后续培养和值守，并等待在途消耗结果确认、培养会话清理。原培养保留进度与抢断记录，不会自动续跑；未知请求须先在培养记录中人工核对，预约继续等待。选择“等待当前方案结束”则不停止培养。

账号页“全部断开（含 tether）”覆盖当前 LPM 空间全部在线账号（包括保留号），停止自动任务并暂停预约；断开保护跨重启保留，解除保护只允许手动启动新的操作。


## 0.3.45 每账号数量目标与缺口报告

新建界面默认按持有数量补足目标。选择账号、精灵、每号数量、进化阶段、等级和技能即可直接开始；要设置不同等级或种类，逐条加入“每账号目标清单”。等级表示至少达到；每只精灵只占一个名额。清单非空时只执行清单中的目标，当前未加入的设置不参与本次培养。可独立指定不限 / 两种 Max 均可 / 仅极巨化 / 仅超极巨化。

目标模式始终尽量完成可做部分，但未到目标进化阶段不得强化或洗技能；已到目标阶段时资源不足就升到当前可达等级，记录实际等级与缺口。部分培养占一个目标名额，不会因为技能卷随机未命中就额外培养其他精灵。无效或消失且未发生培养的候选会补选；共同缺材料的候选在一次库存上检查后直接换号。

“本次记录 → 每账号目标与缺口”显示达标数、数量不足、阶段不足、等级不足及技能未达标；可展开逐只信息、筛选 CID、只看未达标、导出 CSV。进化道具同时给出合计需求；资源缺口以最后读取余额为准，同账号余额共享。尚未读取最终形态强化费用时不推算精确强化缺口。普通学习器次数随机，只报告现有卷、当前/目标招式和停止原因。

结束且无待核对请求 / 未清理会话时，点“仅重跑未达标账号”，按原目标重新读取并补足。取消“按持有数量补足目标”可继续使用旧版按本次培养数量的模式。

## 0.3.46 智能彩糖与设置复用

培养设置页先应用账号池，再选择「智能分配彩色糖果」。普通彩糖默认全部使用、XL 默认关闭、默认只转换；需要进化强化时勾选「转换后继续培养」。自动补齐以各属性达标主力数量为第一顺位、模型输出参考比例为下一顺位；指定属性则按输出潜力由高到低。缺口按同族资源合并。全部使用同时勾选剩余储备时才会在候选可用的情况下用尽；没有可信候选时会保留剩余糖果并说明原因。

账号查找支持名称、`#10` 序号和 `CID 13025`；多结果逐条展示，点击设为起始 / 结束即可套用范围。命名保存设置后可随时载入；载入只填表，不执行。源数据、适用范围与输出模型见 0.3.46 发布说明。
# 0.3.47 多属性与顺序

智能模式的「输出属性」可选择「自选多个属性 · 按我的顺序」。勾选后通过上移/下移排序，普通彩糖与 XL 分别按该顺序补缺口，再处理可选的剩余储备。一个个体只占一个属性名额，后续属性继续寻找未占用的候选；找不到则记录并跳过。顺序随培养设置、轮换方案保存。原有单属性和自动模式继续可用。

## 0.3.48 顺位补糖、主力替换与清糖兜底

普通彩糖和 XL 分别计算余额与缺口。某个家族普通糖果已够时，普通预算继续下一属性，XL 仍可补该家族；缺少 XL 余额不阻止已知的普通缺口。默认按最新背包重选排名更高的合格主力，已有达标精灵不会固定占用属性名额。可以关闭「发现更强合格候选时，替换已达标主力」保留旧策略。转换后培养通过候选 key 绑定选中个体及确认的进化别名，防止同家族旧的满级个体误占替换目标。

启用某种彩糖并选择全部使用后，该种类补完所有属性缺口即执行清糖兜底，不再受旧的剩余储备开关影响。兜底名单可按顺序填写图鉴编号；留空使用 890 → 888 → 889，有填写则完整替换默认名单。须有实际持有的精灵及可核对的该种糖果余额。兜底只转换，不创建培养目标，不受 Max、非闪、等级或 IV 筛选限制；轮换显式排除名单仍生效。所有缺口请求先于兜底请求，不把后序兜底合并到前序扣糖中。普通 / XL / 兜底记录使用独立行标识。

无效或已消失且未发送请求的兜底对象，以及接口明确的非权限、非限流拒绝，可换下一对象；401、403、429 和未知结果保留原处理流程。结果不明的写请求只核对，不重发、不切换去向。轮换批次预算仍生效；全部对象不可用时报告残留，不能伪称清空。每账号诊断保存读取时库存、排除计数、属性候选、普通 / XL 缺口与分配、兜底名单及预计库存；实际消耗仍以核对成功记录为准。
