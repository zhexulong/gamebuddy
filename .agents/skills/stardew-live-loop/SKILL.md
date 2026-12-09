---
name: stardew-live-loop
description: How to iterate on the Stardew game path — turn a live failure into a 40-second slice, land the fix together with the gate that catches the whole class, and only then spend a long run. Use before starting any live run, when a run prints a failure code, when a fix needs a guard, or when a gate went green while the product is broken.
---

# The Stardew live loop

One loop, in order. Skipping a step has always cost more than the step.

```
classify → cheapest falsifier → fix + gate → verify → live only for a remaining live question
```

| Question | First check |
| --- | --- |
| Did the paired judge or observation reading get the evidence right? | `node tools/live-run/stardew/rejudge-stardew-paired-run.mjs <run-root>` |
| Does the actual receiver admit what the compiler sends? | Replay the original input through the real compiler and admission gate. |
| Does the action settle in the engine? | Use the action or program slice in §2. |
| Does behaviour hold across two bodies, days, or autonomous decisions? | Run the smallest live scenario that can falsify that claim. |

Offline rejudging compares recorded and current dialogue judgments and recounts rectangle requests and results. It never changes the original verdict. Exit 0 means the replay produced both readings, not that the game passed. Treat `partial` and `not_measured` as evidence gaps, not reasons to patch product behaviour.

## 0. Source-gap discovery (find missing affordances & drifted constants)

Before inventing new actions or radii, audit against the decompiled game source (`ref/external/StardewValleyDecompiled/`):

- `pnpm census:engine-affordances` (`gates/stardew/check-engine-affordance-census.mjs`) — engine affordances vs. exposed Mod/Catalog capabilities.
- `gates/stardew/check-stardew-invented-gates.mjs` — verifies admission radii/bounds match engine constants or declare why.
- Seam & closure audits: `pnpm audit:stardew-decision-closure`, `pnpm audit:stardew-discovery-channels`, `pnpm audit:stardew-state-coverage`, `pnpm audit:stardew-action-seam-terminals`.

## 1. A failure code in a long run is a slice you did not write

The first occurrence of a named code is information. The second is a defect in *your process*.

Measured 2026-11-10 (one 21-minute run, stopped): `door_not_available` ×6, `row_target_identity_unavailable` ×6,
`plan_script_action_after_body_yield` ×4, `insufficient_money` ×2 — every one reproducible outside the run, three of
them without a game at all. The run produced no new verdict after minute 10.

If this failure invalidates the question and no independent question remains, stop the owned run and verify teardown. Otherwise preserve the remaining evidence. Route the failure through the table above before changing code. Before another long run, write down **which question remains that only the live run can answer**.

## 2. The slice is 40 seconds, not 40 minutes

```bash
node tools/live-action.mjs  --action <actionId>      # one action, real world, restore, one JSON block
node tools/live-program.mjs --scenario <scenario> --script <file>   # one plan FORM (for_each etc.)
node tools/live-action.mjs  --action <id> --dry-run  # resolve the plan, spawn nothing
node tools/live-action.mjs  --recover [--dry-run]    # take back a dead run's fixture transaction
```

Both print `state`, the executor's `reasonCode`, the chosen target, the hand before/after, a **fresh re-read** of the
world after the receipt, and `problems: []`. A refusal that measured something is a successful slice: exit 0 with the
population it saw. `--action for_each` is refused by name — forms go through `live-program.mjs`.

Measured today: `enter_exit` 26 s passed, `shop_purchase` 11 s passed, `for_each` over `water_crop` 15.7 s passed,
`fish_here` 14 s blocked on a deadline that two parties disagreed about — found in one slice, fixed once.

## 3. Fix the owning layer, then prove it red first

- The fix goes where the fact is produced, not at the call site (one mapper, not twenty-four).
- Every assertion is seen red on a real injected violation *before* it is green. Paste both readings into the report.
- If a premise of yours turns out wrong, say so and keep the evidence: three lanes today disproved my hypothesis and
  that was worth more than the fix.

## 4. The gate is the deliverable; the fix is the side effect

This is the part that people skip, and it is the only part that keeps paying.

**A fix without a gate buys one instance and leaves the class alive.**

A gate is not a test with a wider name:

- **Population from the authority.** The set of things checked comes from a declaration the product already owns —
  a union type, a registry, a generated artifact, a directory scan. A hand-written list can only catch what its author
  remembered, and it fails open the first time someone adds a member.
- **Assert a property, not a member.** `every optional key is published by its record or carries a stated reason` is a
  gate. `isWarp is the only optional key` is a test.
- **Name the drifting member.** The failure message says which action, field or file broke, and what would have to change.
- **Prove it red on real history.** Prefer checking out the commit before a defect that actually shipped and watching
  the gate fire, over injecting the defect you had in mind.
- **Print the population, and refuse to pass on zero.** `"0 violations"` means nothing without `"examined N"`.
  Zero population is `blocked` with the reason, never green.
- **Report the rules it can red on.** `prelive` l0 runs `checkGateFalsifiers`: gates under `gates/` must print a
  self-verification report (one entry per rule) in their own default run, or be declared in `GATES_WITHOUT_FALSIFIER`
  with a reason. A gate nobody can audit is a gate nobody should trust.
- **An exemption must expire**, and a gate nobody calls is not a gate: it is reachable from `pnpm prelive` (`node tools/prelive.mjs --no-game`).
- **Check perf & cost budgets** when touching hot paths, tick loops, journals, or action pace: `tools/perf/run-benchmarks.mjs`, `tools/perf/report-run-cost.mjs`, `tools/perf/action-pace.test.mjs`, `tools/perf/turn-waste.test.mjs`, `tools/perf/budget.test.mjs`.

Gates that exist because of one defect today: `check-plan-legal-fixpoint` (a permitted pair must actually run both
steps), `check-stardew-invented-gates` (a radius that gates admission must be the engine's number or say why),
`check-action-deadline-agreement` (what a sender writes must fit what the receiver admits),
`check-planner-guidance-observation-tools` (an observation tool the planner's text never names is one nobody calls),
plus the drift gates for the modal-clearing projection and the loop family ids.

## 5. The ladder, before any A/B or long run

```bash
dotnet build integrations/stardew/GameBuddy.Stardew.csproj -c Release     # 0 warnings 0 errors
pnpm --dir host build:test                                              # dist-test must be newer than src
pnpm prelive                                                            # l0 gates + check:head-build + static ladder
```

When adding or modifying an action runner, also run `pnpm audit:stardew-native-local-runner-contract` and `pnpm test:stardew-native-local-runner-fixture-contract`.

A build is not 0/0 only because `GameBuddy.Setup` needs a signing certificate — for a solution-wide build that is
expected; build the Mod project.

The freshness gate refusing you (`live_run_artifact_stale`, `live_run_mod_stale`) is the gate working: build, then run.

## 6. Controlled eval & A/B before full game runs

- **Offline/stubbed eval & A/B**: `pnpm eval` (`tools/eval.mjs`), `tools/ab-historian-voice.mjs`, `tools/run-stardew-native-local-player-machine-ab-smoke.mjs`.
- **Live agent A/B**: `tools/live-run/stardew/run-stardew-native-local-agent-ab-live.mjs`.
- **Rule out input drift first**: diff `input-manifest.json` between two runs with `node tools/compare-run-inputs.mjs <runA> <runB>` before attributing behavioural differences.
- **Composition / Chat / Frontend live checks** (seconds, stubbed provider): `pnpm run:post-history-live`, `pnpm run:chat-live-audit`, `pnpm run:frontend`, `pnpm run:memory-live`.

## 7. Game live run & post-run analysis (measures her, not the action)

A multi-day run (`pnpm run:stardew-companion-live`, `tools/start-farmhand-launcher.ps1`) is the only instrument for: what she chose across a day (breadth), whether a night crossed, whether the settlement that tells her what happened actually arrived, how long a silence lasted, what she forgot and could not recall. It is the wrong instrument for "does this action work".

- Freeze the criteria **before** the run, write what each number must be, and list explicitly what may not be read as a pass afterwards (second-launch willingness, human blind rating, a second session ≥24 h apart).
- Score and inspect runs with `tools/live-run/analysis/` (`action-breadth.mjs`, `airp-scorecard.mjs`, `long-session-metrics.mjs`, `plan-work-timing.mjs`, `session-reading.mjs`, `round3-verdict.mjs`) and `tools/perf/report-run-cost.mjs`.
- Any new failure code in a long run loops back to **§1–§2** (stop by exact PID, ≤60 s slice, fix + gate).

## 8. Never
- Never print a number without its population, its source, its method and its window. `26 of 26 toolCall parts (session.jsonl, structured parse, 09:01–09:21)` is a reading; `26 calls` is a rumour. The constructor is `tools/lib/reading.mjs` and the gate is `gates/data/audit-run-reading-shape.mjs`.
- Never key a comparison on position, order or serialisation form. A hash, an id, a baseline index and a dedupe identity come from content: the same run, diffed against itself, must print no change. Four readings today invented one — an anonymous lambda keyed by line number (`<anonymous@407>` became `@432` after 25 lines were inserted above it, reported as "grew" when nothing grew), a clone group keyed by its representative site, a wire payload whose member order came from reflection (same world, different bytes, a flaky snapshot test), a complexity score stored in a byte (255 was a ceiling, so four unrelated functions tied as "the worst"). Where content-keying is impossible, the reading carries the marker saying it is a floor or an approximation.
- Never resolve two disagreeing methods by preference: a `disagree` reading blocks the verdict.
- Never explain behaviour before proving the mechanism was available — count the refusals beside the calls (AGENTS.md, attribution discipline).
- Never report a point-in-time reading as a whole-run verdict, and never a parallel-run test count as the suite's state: say which mode produced it.

- Never kill a run you did not start by exact PID; never `killall`/`Get-Process -Name node`.
- Never rebuild or redeploy into the game's Mod folder during a run.
- Never let a long run's absence of evidence read as a pass: `not_measured` is a third answer.
- Never accept a receipt's claim where a fresh re-read is available.

Deeper operational detail lives in the private handbook: `design/handbook/live-run-patterns.md` (§ rung rule, § "a
named failure code is a slice that was not written") and `tools/live-run/ITERATION-LOOP.md`.
