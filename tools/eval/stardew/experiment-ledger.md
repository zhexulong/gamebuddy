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
