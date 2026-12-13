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
