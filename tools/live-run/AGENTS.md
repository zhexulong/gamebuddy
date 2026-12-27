# Live Run & Action Verification Guidelines

## The five-tier ladder: cheapest rung that can answer the question

```
1  pnpm prelive                                  static gates, no game, no provider      ~150 s
2  node tools/eval/stardew/probe-stardew-host-tool-friction.mjs   no-game LLM blind eval, real provider   ~20-40 s / scenario
3  node tools/live-action.mjs --action <id>      one action in the real game             ~40 s
4  node tools/live-checkpoint.mjs save|list|inspect|restore   checkpoint slice, no game   seconds
5  tools/live-run/stardew/run-stardew-*.mjs      a whole day, real game + real provider   ~25 min
```

Checkpoint slice (fixed workflow rung): save a Day-1-end run once, then jump straight to Day 2 instead of re-running
15-20 minutes of Day-1 setup; `restore` prints the ready-to-run `node tools/run-stardew-multiplayer-live-loop.mjs` command
(and warns when the restored `runtime-root` path differs from `sourceRuntimeRoot`, where `projectIdentity` can drift):

```
node tools/live-checkpoint.mjs save --name day1-end --from-run <runDir> --save-dir <saveDir>
node tools/live-checkpoint.mjs list --store <dir> --json
node tools/live-checkpoint.mjs inspect --name day1-end --store <dir> --json
node tools/live-checkpoint.mjs restore --name day1-end --to-dir <dir> --store <dir> --json
```

Start at rung 1 and move down only when the rung above cannot answer. A tool description, an argument schema or a refusal
code is rung 2's question and costs a minute; spending a rung-5 night on it is the mistake this ladder exists to stop. Every
rung-5 `VERDICT` reads `hostToolFriction` and runs `tools/compare-live-run-findings.mjs` against the previous run - a run whose
action trace looks unchanged can still have paid five refusals and eleven dropped steps.

## Action Live Run vs. Game Live Run
- **Action Live Run** (`node tools/live-action.mjs --action <actionId>`, `node tools/live-program.mjs --scenario <scenario> --script <file>`, ≤60 s): Verifies one action or one plan form end-to-end (`request → admission → native commit → terminal receipt → fresh postcondition → teardown`). Never spend a multi-day game run to test whether a single action works.
- **Game Live Run** (`tools/live-run/chat/`, `tools/live-run/frontend/`, `tools/start-farmhand-launcher.ps1`):
  - *Composition / Frontend / Chat live runs* (seconds): Launch the real product composition via `launchDesktopCompositionGateChild`, drive real routes with a stub provider, print labelled **control** (absent feature = no-op) and **paired** (same-run comparison) readings, and prove the script fails non-zero when the target input is emptied.
  - *Multi-day Game live runs*: Measure companion decision breadth, cross-day continuity, settlement delivery, and pacing only. Freeze quantitative criteria beforehand; on any new failure code, stop by exact PID and turn it into a ≤60 s slice + gate before running long again.

## Action Live Run Requirements (Defect-Catching Rules)
1. **Wait for actionable state & distinguish 4 target outcomes**: Wait for `actionable: true` before first observation (do not mistake warp fade-in for a missing family). Distinguish `action_not_advertised`, `family_absent`, `family_empty`, and `target_chosen`; never print `count: 0` when unmeasured.
2. **Fresh re-read**: Always re-read world/snapshot state after the receipt (inventory delta, stamina, target absence); never trust a receipt's self-report alone.
3. **Held-state perturbation**: Test with both wrong tool (`--held <tool>`) and ordinary held item (`--held-item <qualifiedItemId>`) to prove the action either switches/succeeds or refuses by name—never stalls silently.
4. **Executor-matched terminal**: Match the terminal carrying the executor's `reasonCode` so intentional negative/repeat-refusal probes are not misread as failures.
5. **Clean world & measured teardown**: Refuse dirty working saves before launch; stop processes by exact PID and verify process exit + fixture restoration before reporting success.

## Measurement Discipline
- Print `population`, `source`, `method`, and `window` for every reading.
- Key comparison identities on content (never on line number, list position, or reflection order), or explicitly mark ceiling readings.
- Clean up only PIDs this run started, and leave the run root on disk for inspection.
- Before launching a rung-5 run, run `pnpm --dir host build:test` and confirm all three armed Mod copies match Release SHA256 (`integrations/stardew/AGENTS.md`). Do not edit or commit `host/src` while a live run is active (`s4_memory` checks `build-manifest.json` content parity and fails `live_run_artifact_stale`).
- For prompt/preset tweaks, test at rung 2 (`companion-voice-rubric.mjs` / `scaffolding-visibility-ab.mjs`) before spending a rung-5 multi-day run.

## Change Type → Empirical Verification / A/B Routing
Static gates run automatically via `pnpm prelive`; pick the cheapest **empirical** rung below for changes whose real LLM/game behavior static checks cannot prove:

| Change type | First empirical rung (zero-game / fast) | Escalation rung |
| --- | --- | --- |
| Preset / character card / `stardew_say` tone | `node tools/eval/companion-voice-rubric.mjs --preset-a <old> --preset-b <new> --order alternate` | Rung-5 paired live run |
| `stardew_look_up` / mechanism visibility | `node tools/eval/stardew/scaffolding-visibility-ab.mjs` (multi-arm + permutations) | Rung-5 paired live run |
| Tool descriptions / arg schema / refusal codes | `node tools/eval/stardew/probe-stardew-host-tool-friction.mjs`, `host-tool-blind-eval.mjs` (~20–40 s) | `tools/live-action.mjs` |
| `otherFarmers` / `同伴动态` perception & compression | `node tools/eval/companion-partner-trace-ab.mjs` (real trace → compressor → 1-turn LLM) | Rung-5 paired follow run |
| Memory / Dreamer reflect / cross-day recall | `companion-long-context-recall-eval.mjs`, `companion-reflect-quality-eval.mjs`, `companion-seven-night-sim.mjs`, `companion-zh-recall-matrix.mjs` | Rung-5 `s4_memory` |
| Single action / `ActionProgram` / historical red | `tools/live-action.mjs --action <id>`, `tools/live-program.mjs`, `tools/replay-stardew-historical-actions.mjs` | Rung-5 paired live run |
| Cross-day / Day-2 continuation | `tools/live-checkpoint.mjs` (fork Day-1-end) | `tools/run-stardew-multiplayer-live-loop.mjs` |
