# Stardew decision experiments

Before changing a fact, count independently maintained definitions, not files. Record the producers, any copies that can be derived, and the expected count after the change. Include the relevant row below when handing off a task. Reopen only with new evidence. Keep task-specific fixes out of product prompts and tool descriptions.

Example: L0 membership remains 1 → 1 in prelive-rungs.mjs. The scheduler and registry consume that declaration. Concurrency eligibility is a separate fact: undeclared members run serially.

## Run

From the repository root, with a fresh Host test build:

~~~sh
node tools/eval/stardew/probe-stardew-host-tool-friction.mjs --scenario ground_band_3x20_in_3x21_measured --pairs 4
node tools/eval/stardew/probe-stardew-host-tool-friction.mjs --mine-sessions --latest 5 --export-repros .tmp/repros.json
node gates/product/check-evaluation-spec-isolation.mjs
~~~

The first command spends provider calls, not game time. Predeclare a primary metric and check other shapes before a live run. Each pair uses the same ground scenario and alternates order. Flat is a reconstructed coordinate list, not a historical binary. First-plan success requires a clean compile and a passing ground judge. Empty rate is per plan call, schema mismatch per tool call (mounted schemas via Ajv, not Pi); inputChars counts serialized messages over turns, excluding tool definitions. No planting, execution receipts or game outcome are measured.

Mining is offline. Use an existing parent directory and a new filename. Two complete windows are required. Only new/grown script and schema families are considered. The output distinguishes reduced compiler refusals from local schema mismatches. One second bounds reduction attempts after setup, not CLI startup. Missing snapshot values, unsupported scripts and redaction gaps are not evidence of reproduction. Do not archive raw sessions or snapshots.

## Rejected hypotheses

| Scope | Hypothesis | Counterexample / evidence | Reopen when |
| --- | --- | --- | --- |
| Ground planning | Teach the model the judge's largest_rectangle answer in the prompt | 003a988f3 leaked the evaluator's own criterion. See gates/product/check-evaluation-spec-isolation.mjs and the missed band in 1d1b05d0. | A general observation derives from world facts alone and passes isolation plus held-out shapes. |
| Script reduction | Replace all identifiers by one name | Two distinct const bindings collided, changing the refusal. See reproducer.test.mjs. | Binding identity and the exact compiler refusal both survive. |
| Gate scheduling | Reuse every gate result across harness and L0 by path | tools/lib/gate-default-runs.mjs uses the gate directory; L0 uses repository root and a contained environment. | Inputs, arguments, working directory and environment agree in the same run. |
| Context measurement | Cumulative input character count isolates the cost of a renderer | Follow-up tools changed total input in opposite directions on the measured and horizontal cases. | Compare initialInputChars at identical sample counts and report turns separately. |
| Template reference reuse (S0a) | Parameterized read-only reference templates improve held-out first-call compile/execute valid rate by ≥10pp within the token/retry thresholds | At fcba67d76 on deepseek-v4.1-flash (N=12: 6 dev + 6 held-out), held-out first-call valid was 6/6 control vs 6/6 treatment (0.00pp, not_met); retryOrDropped was 4→0 and billed tokens 152123→49608 (-67.4%), while held-out final task pass was 6/6 control vs 5/6 treatment. | Reopen only after freezing a pre-registered scenario population with control first-call headroom below 90% and a primary metric not saturated at 100% in both arms. |
| Headless dual actor (Stage C Spike C1) | A second real `Farmer` in `Game1.otherFarmers` can run native `Farmer.update`/movement and `Chest.NetMutex` contention headlessly without reconstructing private engine state | `HeadlessDualActorSpikeTests.SpikeC1_SecondFarmerNativeUpdateIsUnavailableWithoutPrivateBaseClassShims`: the stock `PlaceOtherFarmer` body throws `NullReferenceException` in `Character.update` because private base `Character` NetFields are not seeded by `Farmer.GetType().GetFields`; `Chest.NetMutex` contention does enforce real owner exclusion once its own uninitialized fields are seeded, but the second-actor update premise fails. Plan rule therefore degrades the lane to deterministic single-actor interleaving plus the existing real paired runner. | Reopen only if a second Farmer can be constructed and run through native movement/tool swing without reflection into private base-class Character fields or a pseudo-lock. |

| Real-window modal parity | The existing native-local modal fixtures (`native_wia_eat_interrupt_v1`, `native_wia_answer_question_v1`, `native_level_up_branch_v1`) can produce real-window baselines for the DialogueBox and LevelUpMenu cases from the generic fixture/launch stack, and `ItemListMenu` is event-only/heavy-lane | Live 2026-12-18: `dialogue_plain` (eat-interrupt real DialogueBox) and `dialogue_question` (real answer-question fixture via move_to_tile interruption, answer_dialogue responseKey=yes, outro drain, follow-up dismiss) match headless exactly; `level_up` (real `native_level_up_branch_v1` rollover raises `LevelUpMenu`, respond_level_up branch_a succeeds, accompanying `ShippingMenu` drains via existing pump before postcondition read, follow-up dismiss returns nothing_to_dismiss) also matches headless among the four fields. `ItemListMenu` remains a named `excluded_to_stage_e` case because it opens only by the death/lost-items event command (`Event.cs:252`) and its drawn list needs real layout/font measurement. Baseline recorded in `tools/eval/stardew/modal-real-window-baseline.json`; `modal-dual-run.mjs` now passes with that exclusion surfaced. | Reopen if a native ItemListMenu fixture or Stage E heavy window lane lands; add its real baseline and remove the exclusion. |
| Stage D schema-derived radar + Stage E real-window heavy lane | The Stage D deterministic radar can enumerate contract-divergence variants from the published action-surface (bounds, tool claims, consume effects) and shrinks accepted divergences by real worker replay; a Stage E background-window real game session can measure cold launch vs full save reload and exercise the rollover save path | 2026-12-18: `headless-variant-radar.mjs` generates 8 validated scenarios from `action-surface.v1.json` (till soil tile/tool/charge-boundary/schema-max ablations; machine missing input/two same-item stacks/unsupported input); fixed seed harvest is stable and shrinking a two-stack divergence to one stack replays identically. `test:stardew-headless-eval` 21/21; deterministic matrix Succeeded receipts rose 7→12 and all 12 pass Host `judgeStardewCompletionEvidence`. Real Stardew+SMAPI background heavy lane measured cold ready 9.32s and full save-reload ready 8.70s with exact PID cleanup and fixture/save restore; its rollover night did not yet reach `day_advanced` in the first attempt (`actor_held_by_cutscene` observed after a fresh idle snapshot; direct production `sleep` rollover is now the lane's path) and `ItemListMenu` remains blocked without a native fixture. | Reopen when the heavy lane can run without a concurrent lane's Stardew process and proves the background rollover save gate, or a native `showItemsLost`/ItemListMenu fixture exists; do not treat the measured cold/reload timings as proof of the rollover gate. |

## Matched pilot (1ff2ec368)

Provider: deepseek-v4.1-flash, two pairs per shape, order AB then BA. The first case uses measured geometry, the second is a synthetic edge proxy, the third a horizontal holdout. No historical conversation or native actions. Run each ID with --scenario and --pairs 2. Each cell: first-plan successes / pairs / tool calls / local schema rejections / empty plans / cumulative input characters.

| Scenario | Coordinate list | Host grid |
| --- | --- | --- |
| ground_band_3x20_in_3x21_measured | 2/2 / 6 / 0 / 0 / 18038 | 2/2 / 7 / 0 / 0 / 34178 |
| ground_c0483a92_edge_proxy | 1/2 / 5 / 0 / 0 / 31417 | 1/2 / 5 / 0 / 0 / 18349 |
| ground_horizontal_holdout | 2/2 / 4 / 0 / 0 / 12229 | 2/2 / 2 / 0 / 0 / 2510 |

Do not treat tool-call differences as renderer size. Measure initialInputChars on the first request of each sample; inputChars includes repeated history. No evidence here about execution-result aggregation or live game completion.

The five latest measured runs in the baseline ending 2026-12-13T08:18:35Z produced 15 rising script refusal events. Rechecking the multiplayer window with a0f34c400 yielded four independently replayed empty-read witnesses (two distinct codes), nine missing inputs and two redaction gaps. A zero-length collection is evidence only with matching reads and exact refusal, never from the absence of a field.

## Compiler witnesses (474b0ec9f)

For the same 15 rising multiplayer refusals, four recorded empty reads reproduced. Five synthetic inputs reproduced the complete code. Five matched the refusal family only (including two older water diagnostics with no measured capacity). One required further redaction. All 14 exported cases replayed their own emitted code on fresh surfaces. Do not count the ten projections as historical replays. The diagnostic producer reports counts of selected accessed collections, never a copy of the world.

## Compiler readCounts + slow-check measurements (2cc8741cc)

- **Reproducer readCounts (`2cc8741cc`)**: Emitting sanitized `readCounts` at the compiler refusal boundary and handling frozen-array `.sort()` `TypeError` + observed-rectangle pre-reads in `reproducer.mjs` shifted the 6-run `plan_script` reproducer sample from `{ reproduced: 4, synthetic: 5, family_only: 6, missing_snapshot: 7, redaction_required: 1 }` to `{ reproduced: 4, synthetic: 12, family_only: 6, missing_snapshot: 1 }` (the remaining 1 is a pre-`readCounts` `TypeError` case).
- **Prelive vs standalone slow-check breakdown (`af8bceaa7` / standalone)**:
  - Full `prelive` (`406224ms`): `l2b` `check-head-build.mjs` `152738ms` (`head_build_layer:mod` `111031ms`, `head_build_layer:host` `16583ms`), `l2` `build-test-artifact.mjs` `44595ms`, `l0` `check-harness-conformance.mjs` `28139ms`, `check-tools-host-import-exports.mjs` `22243ms`, `l0b` `stardew-action-inventory-reconciliation.test.mjs` `27824ms`, `check-stardew-observation-gap.mjs` `22537ms`.
  - Independent standalone runs: `check-head-build.mjs` `124763ms` (`mod` cold build `68175ms`), `check-harness-conformance.mjs` `56888ms` (examines 611 gates, re-spawns 254 default commands outside `l0`), `stardew-action-inventory-reconciliation.test.mjs` `24963ms`, `check-stardew-observation-gap.mjs` `18735ms`, `check-tools-host-import-exports.mjs` `17125ms`.
  - `.NET` standalone runs: `GameBuddy.Stardew.Core.Tests` (`-c Release --no-restore`) `21841ms` (`1146/1146`); full `GameBuddy.Stardew.Integration.Tests` (`-c Release --no-restore`) `93674ms` (`4053` pass, `2` fail in `WarpArrivalPostconditionTests`, `2` skip), whereas `--filter "FullyQualifiedName~WarpArrivalPostconditionTests"` ran `5/5` in `145ms` test time (`~14s` total).
  - Because `check-head-build.mjs` (`125–153s`), `Integration.Tests` (`94s`), and `check-harness-conformance.mjs` (`28–57s`) dominate daily runs, `tools/verify-changed.mjs` now extends traced `Focused`/`Fast` selection to `tools/lib/*.mjs`, `tools/live-action.mjs`, Host->Tools `loadHostTestModule` edges, and `integrations/stardew/**/*.cs` (with per-class `--filter` on `*Tests.cs`) while still escalating shared wire/protocol/fixture changes and dynamic imports to `Full`.
