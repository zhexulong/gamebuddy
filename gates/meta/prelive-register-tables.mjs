/**
 * The prelive register's TABLES: the directory its tree-guarding tests are filed in, the reason classes a row declares,
 * every population member that does not run in prelive, and the gate files no population scan reaches.
 *
 * WHY THEY ARE NOT IN `check-prelive-gate-registry.mjs`. The table grows one row per gate the tree publishes - 141 rows
 * on 2026-11-23 - while the code that judges it does not. That day the register was 1702 lines against the 1700-line
 * `.mjs` ceiling in `tools/scripts/check-file-complexity-gate.mjs`, and its ratchet records any file larger than the
 * last recorded reading, so a new gate's row (+7 lines) was refused by the ceiling rather than by any reading of
 * whether the gate was forgotten: a ceiling was deciding whether a gate could be registered at all. What the register
 * JUDGES is code and stays in the gate; what it judges AGAINST is data and lives here, where a row costs a row.
 *
 * DATA ONLY: no import, no function, no check. The row shapes and both directions of the check are documented on the
 * gate, which is the file a reader opens to ask why a row was refused; this module is where a row is written.
 *
 * `STARDEW_TESTS` is here because a row names it and `POPULATION_SCAN` in the gate derives from it - one spelling, in the
 * module the rows are in.
 */

export const STARDEW_TESTS = "integrations/stardew/action-development/tests";

/**
 * Gate files no scan reaches, because their directory is not one this repository publishes as a gate directory.
 *
 * WHY THIS EXISTS. The derivation is a scan of `GATE_DIRECTORIES`, and two directories hold a command-shaped gate that
 * the tree never published: `tools/scripts/` (where the `check:*` ratchets live beside the pre-commit machinery) and
 * `tools/live-run/chat/` (the live Chat harness). A gate there is invisible to this register AND to
 * `tools/lib/gate-population.mjs` whenever its only launcher is not a `pnpm` script - measured 2026-11-15: the
 * lockfile-freeze gate runs only from the `pre-commit` hook, and the post-history gate is typed by hand, so nothing
 * derived either of them and neither appeared in any population. That is a gate that can stop running with no symptom.
 *
 * WHY PER FILE AND NOT A DIRECTORY. `tools/live-run/chat/` also holds `audit-trace.mjs`, which the name rule calls a
 * gate and which is a library (the chat audit contract, no command). Publishing the directory would make a library a
 * gate; a declared row names the command and its trigger instead. Each row is an exemption like any other, so it is
 * checked the same way - and `unscanned_but_scanned` retires the row the moment a scan reaches the path.
 */
export const UNSCANNED_GATES = Object.freeze([
  {
    path: "tools/live-run/chat/check-post-history-instructions-live.mjs",
    reason:
      "unrun: no package.json script names it or its falsifier and no workflow step does, so an operator types it by " +
      "hand - and no offline rung could run it anyway, because it needs two real Chat turns against a provider with the " +
      "card's post_history_instructions edited between them",
    runsIn: "on-demand",
    expires:
      "expires when a Chat live run with the card's post_history_instructions edited between two turns can be assembled " +
      "offline, which would let a rung read the pair the gate compares",
  },
  {
    path: "tools/scripts/check-lockfile-freeze.mjs",
    reason:
      "fixup: fires only when the commit itself changes a lockfile, so it reads git state rather than the tree; the " +
      "repository's pre-commit hook (core.hooksPath=tools/git-hooks) runs tools/scripts/pre-commit.mjs, which spawns it",
    runsIn: "hook:tools/scripts/pre-commit.mjs",
  },
]);

/** Why a gate in the population does not run in prelive, as closed classes so the count is a measurement. */
export const REASON_CLASSES = Object.freeze({
  elsewhere:
    "runs on every push in the CI gates job through a pnpm script; prelive would be a second copy of a gate that " +
    "already has a home, and the ladder's budget is the ~53 s L0 plus the ~40 s L0b it already spends (measured " +
    "2026-11-13 at 449f0fb0)",
  environment:
    "needs an input this checkout has not got (the decompiled tree, a game install, a built generation, a live DB, the " +
    "design mount) - prelive runs install-free and offline",
  arguments:
    "requires caller-supplied inputs (a run directory, a transcript, a ladder result), so it is a per-run verifier " +
    "with nothing to verify before a run exists",
  installed: "needs a build output or an external toolchain that the ladder does not assemble",
  report: "measures and prints while exiting 0, so a rung would call it green while it reports a disagreement",
  fixup: "reads or repairs git/worktree state rather than the tree",
  debt: "measured red at HEAD; adopting it needs the fix, not the wiring",
  suite:
    "its measurements are made by the named node --test suite, which runs a test file that imports this gate - the " +
    "gate file itself has no run of its own, so its verdict on the real tree has never been produced",
  unrun:
    "nothing runs this gate: no package.json script names it or its falsifier and no workflow step does, so its verdict " +
    "on the real tree has never been produced; the row makes that absence a printed line, and it reddens the moment " +
    "anything names the file",
});

/**
 * Every population member that does not run in prelive, in path order. `elsewhere` entries are the bulk on purpose:
 * they are the gates that already run on every push, and the register's job is to say so rather than to duplicate them.
 */
export const EXEMPTIONS = Object.freeze([
  {
    path: "gates/stardew/check-stardew-catalog-references.mjs",
    reason:
      "elsewhere: runs on every push through `pnpm check:stardew-catalog-references` (ci.yml) and reads our own source with no game folder, so it belongs with the offline runner gates rather than the prelive rung. Population is derived both ways - every `HarmonyEngineTargetCatalog.<Name>` reference outside the catalog files, against every member those files declare - and a miss is named with its file and line · measured HEAD `6e3e82ec3`: `failed · 4 member(s)` (ShippingMenuOkClicked, LevelUpMenuCurrentSkill, LevelUpMenuCurrentLevel, ResolveField), the same four the compiler rejected in that tree",
    runsIn: "pnpm check:stardew-catalog-references",
  },
  {
    path: "gates/data/check-world-fact-consumption.mjs",
    reason:
      "elsewhere: runs on every prelive pass through `pnpm check:world-fact-consumption` and now FAILS by name - every kind the Mod builds a `BridgeWorldFact` with must be rendered into the line the model reads (`fact-brief.ts`) or be able to wake a turn (`event-pump.ts`). MEASURED 2026-12-07 it found two facts published into the void (`crop_field_ledger` from 3018bea5a, `noticed_critter` from 7dbd15c43); both now have branches, so the reading is `examined 6 · consumed 6 · unconsumed 0 · passed`. A kind expression the scan cannot resolve is printed with its line and counted, never dropped",
    runsIn: "pnpm check:world-fact-consumption",
  },

  {
    path: "gates/stardew/check-stardew-verb-seams.mjs",
    reason:
      "elsewhere: runs on every push through `pnpm check:stardew-verb-seams --fail-on-unruled`, which reads the item ids " +
      "`Object.performUseAction` / `Object.placementAction` branch on out of the decompiled tree and fails by name when one has " +
      "no ruling. A ruling is either the published action that performs the verb or one sentence of product decision - the " +
      "readings are `passed` with all 24 ids ruled after the 2026-12-07 `notAnAction` pass (the three placeable explosives " +
      "individually, the other 21 under one named decision) · measured 24 ids across 2 seams (use 10, place 14)",
    runsIn: "pnpm check:stardew-verb-seams",
  },
  {
    path: "gates/product/check-viewport-population.mjs",
    reason:
      "elsewhere: static scan of the first-viewport population, runs on every push in the CI gates job through `check:viewport-population`",
    runsIn: "pnpm check:viewport-population",
  },
  {
    path: "tools/check-live-run-closures.mjs",
    reason:
      "arguments: it reconciles the run directories under a live-run root (`--root DIR`, default `.live-runs`) - every one of" +
      " them is a run that has already happened - so before any run exists there is nothing for it to examine, and it says so" +
      " with `run_closures_not_measured` (exit 2) rather than passing on an empty population. Its rule and its falsifiers live" +
      " in `tools/check-live-run-closures.test.mjs`, whose fixtures are real run directories including round67's own shape (a" +
      " launch receipt with no closure, named and red); the record it reads is written by the ladder launcher on every exit," +
      " and `tools/live-run/round-verdict.mjs` prints the same reading as its first row",
    runsIn: "suite:test:live-run-closures",
  },
  {
    path: "tools/check-paired-run-locale.mjs",
    reason:
      "arguments: it answers which locale each client of ONE paired run applied, and takes that run root" +
      " (`--run-root DIR`); before a pair has run there is nothing to attribute, and it says so with" +
      ' `status: "not_measured"` (exit 2) rather than passing on an empty population. Its red proof is a run' +
      " directory plus the two SMAPI logs its clients wrote - the shape `paired-verify-26`/`-27` left behind, where" +
      " the host spoke English beside a Chinese farmhand and no report carried a line about it - so `--smapi-dir`" +
      " exists to let `tools/check-paired-run-locale.test.mjs` write them. Those falsifiers run through" +
      " `pnpm test:paired-run-locale`.",
    runsIn: "suite:test:paired-run-locale",
  },
  {
    path: "gates/data/check-presentation-delivery-account.mjs",
    reason:
      "arguments: it reconciles ONE finished run's bundle - `--run-dir DIR` or the newest under `.live-runs` - so before a" +
      " run exists there is nothing for it to examine, and it says so with `delivery_account_not_measured` (exit 2) rather" +
      " than passing on an empty population. Its verdict is also an arm of every run's own rung in the runner" +
      " (`deliveryAccountClause`), which is what keeps a bundle whose pieces and account disagree from being published as" +
      " passed without anyone remembering to run this entry · its entry point is exercised by" +
      " gates/data/check-presentation-delivery-account.entry.test.mjs in suite:tools-utilities",
    runsIn: "suite:suite:tools-utilities",
  },
  {
    path: "gates/product/audit-chat-live-run.mjs",
    reason:
      "arguments: requires `--audit <chat-run-dir>` pointing at an existing Chat live-run directory (same entry as " +
      "gates/meta/check-ci-coverage.mjs's register), so there is nothing to verify before a run exists",
    runsIn: "pnpm audit:chat-live-run",
  },
  {
    path: "tools/audit-gate-inputs.mjs",
    reason:
      "elsewhere: derives each gate's own input population from the paths its code reads, following its relative " +
      "imports - a static reading of the gate files, so it needs no install, no build and no run; it runs on every " +
      "push in the CI gates job through `pnpm audit:gate-inputs`",
    runsIn: "pnpm audit:gate-inputs",
  },
  {
    path: "gates/meta/audit-gate-red-proofs.mjs",
    reason: "elsewhere: static gate-red-proof audit, runs on every push in the CI gates job",
    runsIn: "pnpm audit:gate-red-proofs",
  },
  {
    path: "gates/product/check-release-generation-self-contained.mjs",
    reason:
      "elsewhere: reads the generation `host/dist/current.json` points at and the modules `production-artifact.config.json` " +
      "declares; runs in the CI `gates` job, where it reports `not_measured` when no generation is on disk, and in " +
      "`release-windows.yml` immediately after the generation is assembled, which is the only place one exists",
    runsIn: "pnpm check:release-generation-self-contained",
  },
  {
    path: "gates/arch/check-vendored-bundle-leaks.mjs",
    reason:
      "elsewhere: reads every `dist` under `vendor/`, i.e. bundles a submodule builds; runs in the CI `gates` job " +
      "after `pnpm build:magic-context`, so it needs an install and a vendor build the rungs before launch do not have",
    runsIn: "pnpm check:vendored-bundle-leaks",
  },
  {
    path: "gates/product/check-preset-macros.mjs",
    runsIn: "pnpm check:preset-macros",
    reason:
      "elsewhere: reads a SillyTavern preset document and asks whether every macro it spells is declared in PRESET_MACROS, which is a judgement about a source file that exists before any install or build." +
      " It runs through its `pnpm check:` script in the derived gate corpus, not in a prelive rung.",
  },
  {
    path: "gates/product/check-preset-round-trip.mjs",
    runsIn: "pnpm check:preset-round-trip",
    reason:
      "elsewhere: imports a preset, exports it and re-imports it to prove nothing was dropped on the way through the store, which needs no rung and no environment." +
      " It runs through its `pnpm check:` script in the derived gate corpus, not in a prelive rung.",
  },
  {
    path: "gates/arch/check-vendor-build-artifacts.mjs",
    reason:
      "elsewhere: asks whether the files the workspace's `file:` dependencies promise exist, so it must run AFTER " +
      "`vendor/magic-context` is built and BEFORE the install that imports it; that seam is " +
      "the `host` and `gates` CI jobs, not a prelive rung (a rung that ran it before the build would only measure " +
      "an unbuilt checkout)",
    runsIn: "pnpm check:vendor-build-artifacts",
  },
  {
    path: "gates/meta/check-test-suite-wiring.mjs",
    reason:
      "elsewhere: derives its population from `package.json`'s own `test:*`/`suite:*` scripts and their reachability from " +
      "`.github/workflows/*.yml` (importing `tools/run-tool-test-corpus.mjs`'s derivation rather than restating it), so it " +
      "reads the same files the CI `gates` job runs against; a prelive rung would examine a machine that has no workflows " +
      "of its own and no CI steps to find",
    runsIn: "pnpm check:test-suite-wiring",
  },
  {
    path: "gates/meta/check-ci-operation-redundancy.mjs",
    reason:
      "elsewhere: reads the workflow/package-script/tool-corpus operation graph for duplicate leaf " +
      "operations in one CI job; runs in the CI gates job beside the workflow gates",
    runsIn: "pnpm check:ci-operation-redundancy",
  },
  {
    path: "gates/meta/check-workflow-step-shape.mjs",
    reason:
      "elsewhere: reads `.github/workflows/*.yml` as STEP OBJECTS (exactly one of `run`/`uses`, no duplicate key inside a " +
      "step), the shape `65833b48d` broke while all four line-reading workflow gates stayed green; it runs in the CI `gates` " +
      "job beside `check-workflow-expressions`, and a prelive rung would examine the same files twice on a machine that has " +
      "no workflows of its own",
    runsIn: "pnpm check:workflow-step-shape",
  },
  {
    path: "gates/meta/check-workflow-expressions.mjs",
    reason:
      "elsewhere: reads `.github/workflows/*.yml`; runs in the CI `gates` job, and a prelive rung that examined them " +
      "would be checking the same files twice on a machine that has no workflows of its own",
    runsIn: "pnpm check:workflow-expressions",
  },
  {
    path: "gates/product/check-configuration-surfaces.mjs",
    reason:
      "elsewhere: reads the Type.Union of OperationId in host/src/tavern/browser-contract/index.ts and every .tsx/.ts in " +
      "dialogue-web, and its default run is report-only (exit 0 unless --fail) - measured 2026-11-09: examined 58, " +
      "violations 0. A rung that ran it without --fail would call it green whatever it found, and the contrast/persona " +
      "rungs already read the same dialogue-web sources",
    runsIn: "pnpm check:configuration-surfaces",
  },
  {
    path: "gates/product/check-config-field-classification.mjs",
    reason:
      "elsewhere: classifies every field of `ModConfig`, `StardewPlayerSettings` and `PlayerPreference` against " +
      "`contracts/config-field-classifications.v1.json`, reading a `.cs` through tree-sitter and a `.ts` through the " +
      "TypeScript AST. Nothing it reads needs a game folder, an install or a build, and it exits 1 on a finding - so a " +
      "prelive rung would be a second copy of a gate the derived CI gates job already runs · measured HEAD `36b8940c3`: " +
      "`config fields examined 38 · classified 38 · findings 0`",
    runsIn: "pnpm check:config-field-classification",
  },
  {
    path: "gates/arch/check-policy-literal-ownership.mjs",
    reason:
      "elsewhere: a ratchet over `host/src` and `integrations/stardew` policy literals, with its own recorded baseline " +
      "(`tools/policy-literal-ownership-baseline.json`). It reads source text only and exits 1 on a new unanchored " +
      "timeout/budget/retry/cap, so the derived CI gates job is where it runs · measured HEAD `36b8940c3`: " +
      "`policy literals examined 103 · anchored 0 · recorded debt 102 · findings 0`",
    runsIn: "pnpm check:policy-literal-ownership",
  },
  {
    path: "gates/product/check-frontend-reads-have-producers.mjs",
    runsIn: "pnpm check:frontend-reads-have-producers",
    reason:
      "elsewhere: compares every `/api/` route literal in `dialogue-web/src` against the routes `host/src` registers in a " +
      "descriptor `path:` or an exact `pathname ===`, so it judges two source trees that exist before any install or build. " +
      "It exits 1 on a read with no producer, which makes a prelive rung a second copy of a gate the derived CI gates job " +
      "already runs. Measured 2026-11-10 at HEAD f383b9bb: `examined 101 frontend route literal(s) and 76 host route(s)`, " +
      "three reads with no producer - `/api/tavern/v1/presets` and `/api/tavern/v1/settings/ui-language` (stub_only: their " +
      "only other mention was a Playwright stub) and `/api/tavern/v1/world-info/export` (named nowhere else at all).",
  },
  {
    path: "tools/audit-hotspots.mjs",
    reason:
      "report: it is a churn x size ranking and says so in its own header (`--why-not-a-gate` prints the measurement " +
      "that refused to become a gate), so it exits 0 over every ranking it prints; its `hotspots:` script is in neither " +
      "the `check:`/`audit:` namespace the CI gates job derives nor the ladder's, and its falsifiers run in " +
      "`test:hotspots` on every push · measured files examined 3530, with a revision in the window 2849 at 2f815e6c",
    runsIn: "suite:test:hotspots",
  },
  {
    path: "gates/product/audit-preset-macro-frequency.mjs",
    reason:
      "environment: the population is presets, and the only real ones in this tree live in the design/library mount - " +
      "`ref/` supplies the SillyTavern checkout whose `default/content/presets/openai/Default.json` is the single " +
      "member, so a checkout without that mount reads zero presets and the census BLOCKS with " +
      "`preset_macro_frequency_no_presets` by design rather than passing; measured 2026-11-09 with the mount: " +
      "`examined 1 preset file(s), 4 macro occurrences` (char 3, user 1, and neither `{{if}}` nor `{{random}}`), 1087 " +
      "json document(s) read and 1033 rejected by the preset shape",
    runsIn: "suite:test:tools-extras",
  },
  {
    path: "gates/data/audit-run-reading-shape.mjs",
    reason:
      "elsewhere: static scan of the analysis scripts for a count that never reached tools/lib/reading.mjs, so it " +
      "needs no game, no run and no artifact; runs on every push in the CI gates job",
    runsIn: "pnpm audit:run-reading-shape",
  },
  {
    path: "gates/stardew/audit-stardew-action-admission-ledger.mjs",
    reason:
      "report: re-derives the ledger of design/architecture/stardew-action-execution-kernel.md and prints the drift " +
      "to stderr while exiting 0, so a rung would report it green while it is reporting a disagreement; its entry point " +
      "is exercised by gates/stardew/audit-stardew-action-admission-ledger.entry.test.mjs in suite:stardew-tooling ·" +
      " measured 2026-12-28 on this worktree: 12 ledger rows re-derived, drift printed with requestHandlers document 42" +
      " vs source 104, revisionIncrements 74 vs 90, executionIds 45 vs 9 at 8642c4f72",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/stardew/audit-stardew-admission-fork-delta.mjs",
    reason:
      "report: static audit of the forked admission sites - a migration decision aid that prints the delta and " +
      "exits 0, so it is a report rather than a gate and the register removed its `audit:` script for exactly that " +
      "reason, because a gate that cannot fail occupies a covered position while measuring nothing; its rule is still " +
      "exercised by `test:stardew-admission-fork-delta` · measured examined 50 file(s), forked 0 at 2f815e6c",
    runsIn: "suite:test:stardew-admission-fork-delta",
  },
  {
    path: "gates/stardew/audit-stardew-open-ground-claims.mjs",
    reason:
      "elsewhere: a static census over the Mod's runtime sources for members whose only walking answer is " +
      "`GameLocation.isTilePassable`, plus the assertion that the one predicate it accepts in corroboration " +
      "(`StardewBodyController.IsPlannerAdmissibleTile`) still performs `isCollidingPosition`; it runs on every push in " +
      "the CI gates job through the derived `audit:*` set. Measured 2026-11-10 at HEAD: `examined 3 call sites, 0 lies, " +
      "3 corroborated` - the fence tile's own placement ground, the engine's `onlyNeedsToBePassable` buildable arm and " +
      "one refusal's published evidence, each beside the body's answer in the same member. It is red when a member " +
      "answers walking from the map alone, or when the predicate it corroborates through is gutted. The sixteen members " +
      "this entry used to report are gone: they now answer through the one predicate, and the reason that used to say " +
      '"measured red at HEAD - 16 lies" expired with the corroboration test that demanded the literal spelling',
    runsIn: "pnpm audit:stardew-open-ground-claims",
  },
  {
    path: "gates/stardew/audit-stardew-clearing-vocabulary.mjs",
    reason:
      "suite: nothing runs this file as a gate; the vocabulary its own scan reports over `TileOccupantKind` is exercised " +
      "by `tools/audit-stardew-clearing-vocabulary.test.mjs`, a member of `suite:stardew-tooling` that ci.yml runs on " +
      "every push, so the row changed class the day that suite started naming the falsifier. " +
      "`tools/check-code-duplication.mjs` names the gate as a subject, which is friction in a baseline and not a run",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/stardew/audit-stardew-decision-closure.mjs",
    reason: "elsewhere: static decision-closure audit over the action surface, runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-decision-closure",
  },
  {
    path: "gates/stardew/audit-stardew-handler-actor-guard.mjs",
    reason:
      "elsewhere: reads `integrations/stardew/` out of HEAD (`git ls-tree -r HEAD`) to audit handler actor guards, " +
      "runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-handler-actor-guard",
  },
  {
    path: "gates/stardew/audit-stardew-native-local-runner-contract.mjs",
    reason: "elsewhere: static audit of the native-local runners' two habits, runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-native-local-runner-contract",
  },
  {
    path: "gates/stardew/audit-stardew-nogame-subset.mjs",
    reason:
      "environment: reads the decompiled tree under ref/external/StardewValleyDecompiled to decide which " +
      "Integration.Tests files can run without a game",
    runsIn: "ci:.github/workflows/ci.yml",
  },
  {
    path: "gates/stardew/audit-stardew-scene-kind-projection.mjs",
    reason: "elsewhere: static nine-hop projection audit for `observe_scene`, runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-scene-kind-projection",
  },
  {
    path: "gates/stardew/audit-stardew-state-coverage.mjs",
    reason: "elsewhere: static state-coverage audit over the Mod and the snapshot families, runs on every push",
    runsIn: "pnpm audit:stardew-state-coverage",
  },
  {
    path: "gates/stardew/check-async-slot-exit-coverage.mjs",
    reason:
      "environment: reads the gitignored decompiled tree under ref/external/StardewValleyDecompiled to diff AST exit signals against ActiveBodySlots handlers",
    runsIn: "pnpm check:async-slot-exit-coverage",
  },
  {
    path: "gates/stardew/audit-stardew-test-shape.mjs",
    reason: "elsewhere: static audit of source-shape pins in the C# test projects, runs on every push",
    runsIn: "pnpm audit:stardew-test-shape",
  },
  {
    path: "gates/stardew/check-action-coverage.mjs",
    reason:
      "report: counts dispatches out of `.live-runs/game-ladder` artifacts and exits 0 by design until someone puts a " +
      "number on what well-covered means (`--fail-under`), so there is nothing to fail before a run exists, and no " +
      "script gives it a rung · measured " +
      "published actions 106, succeeded at least once 40, attempted 46, never attempted 60 at 95dd6efe",
    runsIn: "suite:suite:tools-utilities",
  },
  {
    path: "gates/data/check-assertion-hooks.mjs",
    reason:
      "elsewhere: static scan of assertion hooks, runs on every push in the CI gates job through `check:assertion-hooks`",
    runsIn: "pnpm check:assertion-hooks",
  },
  {
    path: "gates/data/check-assertion-substance.mjs",
    reason: "elsewhere: static surface-journey assertion scan, runs on every push in the CI gates job",
    runsIn: "pnpm check:assertion-substance",
  },
  {
    path: "gates/data/check-baseline-paths.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-baseline-paths.test.mjs`, inside `test:baseline-paths`, a member of the tool-test corpus that ci.yml runs on every push",
    runsIn: "suite:test:baseline-paths",
  },
  {
    path: "gates/stardew/check-body-owner-hold-bounds.mjs",
    reason:
      "suite: nothing runs this file as a gate - no package.json script names it or its falsifier - so its rule is " +
      "exercised by `tools/check-body-owner-hold-bounds.test.mjs`, a member of `suite:stardew-tooling` that ci.yml runs " +
      "on every push; the verdict its own default run would produce on the real tree has never been produced",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/arch/check-build-artifact-producers.mjs",
    reason: "elsewhere: static scan of every documented artifact path against its producer, runs on every push",
    runsIn: "pnpm check:build-artifact-producers",
  },
  {
    path: "gates/product/check-chat-conversational-quality-gate.mjs",
    reason:
      "environment: needs the Host's live DB (`--require-db`) and a synthetic transcript fixture, which the smoke " +
      "script supplies and the ladder does not have",
    runsIn: "pnpm smoke:chat-conversational-quality-gate",
  },
  {
    path: "gates/product/check-chat-reads-the-chat-route.mjs",
    reason:
      "elsewhere: parses every module under `dialogue-web/src` and classifies each `readState(...)`/`bootstrap(...)` " +
      "call by the receiver's own declaration - the Chat half's route against the composed aggregate - so it judges a " +
      "source tree that exists before any install or build, and it exits 2 (blocked) rather than passing when the " +
      "population is empty; the defect it catches needs a Game fault beside a live Chat read, which no rung reproduces. " +
      "Runs on every push in the CI gates job through `check:chat-reads-the-chat-route`",
    runsIn: "pnpm check:chat-reads-the-chat-route",
  },
  {
    path: "gates/product/check-game-mount-does-not-depend-on-the-chat.mjs",
    reason:
      "elsewhere: parses every module under `dialogue-web/src/components` and reads the root schema's two halves, so it " +
      "judges a source tree that exists before any install or build, and it exits 2 (blocked) rather than passing when any " +
      "of its six populations is empty; the defect it catches needs a mount whose Chat half cannot be read, which no rung " +
      "reproduces. Runs on every push in the CI gates job through `check:game-mount-does-not-depend-on-the-chat`",
    runsIn: "pnpm check:game-mount-does-not-depend-on-the-chat",
  },
  {
    path: "gates/product/check-companion-observability-parity.mjs",
    reason:
      "elsewhere: static scan of the activity states against both browser contracts' event arms, runs on every push in the CI gates job through `check:companion-observability-parity`",
    runsIn: "pnpm check:companion-observability-parity",
  },
  {
    path: "gates/product/check-browser-state-projection-fields.mjs",
    reason:
      "elsewhere: static scan of the fields the browser projection declares, runs on every push in the CI gates job through `check:browser-state-projection-fields`",
    runsIn: "pnpm check:browser-state-projection-fields",
  },
  {
    path: "gates/meta/check-ci-dead-conditions.mjs",
    reason:
      "elsewhere: reads every workflow's `if:` expressions against every writer of the variables they name, runs " +
      "on every push in the CI gates job",
    runsIn: "pnpm check:ci-dead-conditions",
  },
  {
    path: "gates/meta/check-ci-coverage.mjs",
    reason:
      "elsewhere: it IS the CI gate that runs in ci.yml's gates job (`--run`), and it registers the gates a checkout " +
      "does not run - this register consumes it for exactly that fact",
    runsIn: "ci:.github/workflows/ci.yml",
  },
  {
    path: "gates/arch/check-class-name-declarations.mjs",
    reason: "elsewhere: static scan for undeclared class names, runs on every push in the CI gates job",
    runsIn: "pnpm check:class-name-declarations",
  },
  {
    path: "gates/meta/check-commit-staging.mjs",
    reason:
      "fixup: a committer's preflight over the staged set against the paths the commit names, so it describes a " +
      "commit in flight; bare mode says it cannot see the commit's intent and exits 0 · its entry point is exercised by" +
      " gates/meta/check-commit-staging.entry.test.mjs in suite:tools-utilities",
    runsIn: "suite:suite:tools-utilities",
  },
  {
    path: "gates/product/check-contrast-tokens.mjs",
    reason:
      "elsewhere: measures every declared token pair in dialogue-web/src/style.css against AA, per theme, and runs on " +
      "every push in the CI gates job through `pnpm check:contrast-tokens --fail`; it used to have no script at all, " +
      "so it exited 0 over every pair it measured and no command invoked it - a token edit below AA blocked nothing",
    runsIn: "pnpm check:contrast-tokens",
  },
  {
    path: "gates/data/check-crab-pot-output-fixture-contract.mjs",
    reason:
      "arguments: requires `--contract <path>` to a provenance contract; without it the gate exits 1 with its own " +
      "usage line, so bare running is not a reading of the tree",
    runsIn: "suite:suite:tools-utilities",
  },
  {
    path: "gates/arch/check-child-output-parsing.mjs",
    reason:
      "debt: measured red at HEAD — 3 sites hand-parse subprocess output and all three are files another lane holds " +
      "uncommitted (`tools/sandbox/sandbox-bus.mjs`, `tools/scripts/check-workspace-debris.mjs`), " +
      "so adopting it needs their fix, not the wiring · measured examined 135 files, violations 47, exit 1 at 449f0fb0",
    runsIn: "suite:test:child-output-parsing",
  },
  {
    path: "gates/meta/check-gate-population-agreement.mjs",
    reason:
      "elsewhere: reads the four gate populations (check-ci-coverage, check-prelive-gate-registry, the red-proof census " +
      "and the tool-test corpus) plus the workflows and the registers, and needs no game or network, so it runs on every " +
      "push in the CI gates job rather than duplicating a full run inside the ladder",
    runsIn: "pnpm check:gate-population-agreement",
  },
  {
    path: "gates/arch/check-head-self-contained.mjs",
    reason:
      "elsewhere: reads the commit's own module graph (`git ls-tree HEAD`, not the index), runs on every push in " +
      "the CI gates job",
    runsIn: "pnpm check:head-self-contained",
  },
  {
    path: "gates/product/check-credential-export-isolation.mjs",
    reason: "elsewhere: static scan that no long-lived credential reaches an artifact, runs on every push",
    runsIn: "pnpm check:credential-export-isolation",
  },
  {
    path: "gates/stardew/check-csharp-compile.mjs",
    reason: "elsewhere: compiles the committed C# projects, which ci.yml runs as its own step",
    runsIn: "pnpm check:csharp-compile",
  },
  {
    path: "gates/data/check-cross-language-value-reads.mjs",
    reason:
      "suite: nothing runs this file as a gate - no package.json script names it or its falsifier - so its rule is " +
      "exercised by `tools/check-cross-language-value-reads.test.mjs`, a member of `suite:stardew-tooling` that ci.yml " +
      "runs on every push; the verdict its own default run would produce on the real tree has never been produced, and " +
      "that run currently dies in `node:fs` (gates/meta/check-harness-conformance.mjs reports it as " +
      "`falsifier_signature_missing`)",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/stardew/check-deadline-ceiling-declaration.mjs",
    reason:
      "elsewhere: static comparison of the two Host files that size a deadline against the Mod's own " +
      "`action-deadline-windows.v1.json` - `game-tools.ts`'s watchdog clamp and `protocol.ts`'s admission - so it needs " +
      "no install, no build and no run; it runs on every push in the CI gates job through " +
      "`pnpm check:deadline-ceiling-declaration`",
    runsIn: "pnpm check:deadline-ceiling-declaration",
  },
  {
    path: "gates/product/check-declared-deleted-facts.mjs",
    reason:
      "arguments: its `check:declared-deleted-facts` script passes `--log <a recorded run's fact log> --expect " +
      "accepted=46,...`, so its reading is of a run that has already happened and there is nothing to count before one " +
      "exists; it also reads `design/fact-authority.md`, and its rule is exercised by `test:declared-deleted-facts`, " +
      "which ci.yml runs on every push",
    runsIn: "suite:test:declared-deleted-facts",
  },
  {
    path: "gates/product/check-description-plan-vocabulary.mjs",
    reason:
      "elsewhere: static scan of the two strings that teach plan syntax - the bridge schema's `tileAreaRow.occupantKind` " +
      "and `stardew_observe`'s own text - against the vocabulary the compiler still accepts, so it needs no install and " +
      "no run; it runs on every push in the CI gates job through `pnpm check:description-plan-vocabulary`",
    runsIn: "pnpm check:description-plan-vocabulary",
  },
  {
    path: "gates/arch/check-dependency-audit.mjs",
    reason: "elsewhere: validates the recorded advisory dispositions, runs on every push in the CI gates job",
    runsIn: "pnpm check:dependency-audit",
  },
  {
    path: "gates/arch/check-dependency-risk.mjs",
    reason: "elsewhere: validates the frozen risk snapshot and lock hashes, runs on every push",
    runsIn: "pnpm check:dependency-risk",
  },
  {
    path: "gates/meta/check-diff.mjs",
    reason:
      "fixup: `git diff --check` over the worktree, so it reads uncommitted whitespace rather than the tree's contents",
    runsIn: "pnpm check:diff",
  },
  {
    path: "gates/arch/check-dotnet-target-and-language.mjs",
    reason:
      "elsewhere: the framework it names as the replacement is now the one every project targets - measured at 2026-11-16, " +
      "projects examined 30, supported 16, forced by an external constraint 12, declared 2, unsupported 0 - so a rung would " +
      "add a reading with no work left in it; the gate reddens on its own the day a framework leaves support",
    runsIn: "pnpm check:dotnet-target-and-language",
  },
  {
    path: "gates/product/check-dist-runtime-exports.mjs",
    reason:
      "installed: imports `vendor/magic-context/packages/pi-plugin/dist` (a build output), which nothing in the " +
      "ladder assembles; runs in CI after build-magic-context",
    runsIn: "pnpm check:dist-runtime-exports",
  },
  {
    path: "gates/product/check-draft-declaration-coverage.mjs",
    reason: "elsewhere: static draft-surface coverage scan, runs on every push in the CI gates job",
    runsIn: "pnpm check:draft-declaration-coverage",
  },
  {
    path: "gates/arch/check-duplicated-authority.mjs",
    reason: "elsewhere: static duplicated-authority scan, runs on every push in the CI gates job",
    runsIn: "pnpm check:duplicated-authority",
  },
  {
    path: "gates/stardew/check-engine-affordance-census.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-engine-affordance-census.test.mjs`, inside `test:engine-affordance-census`, a member of the tool-test corpus that ci.yml runs on every push; the file's own only launcher is `census:engine-affordances`, a prefix neither the gate namespace nor the corpus derives",
    runsIn: "suite:test:engine-affordance-census",
  },
  {
    path: "gates/arch/check-error-identity-classification.mjs",
    reason: "elsewhere: static scan for failure classification by message text, runs on every push",
    runsIn: "pnpm check:error-identity-classification",
  },
  {
    path: "gates/data/check-evidence-bundle.mjs",
    reason: "elsewhere: validates the documented evidence-bundle shape, runs on every push in the CI gates job",
    runsIn: "pnpm check:evidence-bundle",
  },
  {
    path: "gates/product/check-fact-authority.mjs",
    reason:
      "environment: it reads `design/fact-authority.md` - the mount declaring which traces are not facts - beside the " +
      "Mod's sources, so a checkout without that mount has nothing to judge; its rule is exercised by " +
      "`tools/check-fact-authority.test.mjs`, a member of `test:fact-authority` that ci.yml runs on every push",
    runsIn: "suite:test:fact-authority",
  },
  {
    path: "gates/product/check-fail-closed-forward-path.mjs",
    reason:
      "elsewhere: reads every refusal the two browser contracts declare and the step its own sentence owes " +
      "the player, runs on every push in the CI gates job",
    runsIn: "pnpm check:fail-closed-forward-path",
  },
  {
    path: "gates/product/check-game-historian-rubric.mjs",
    reason: "elsewhere: static rubric gate over the historian prompt, runs on every push in the CI gates job",
    runsIn: "pnpm check:game-historian-rubric",
  },
  {
    path: "gates/stardew/check-gameplay-capability-catalog.mjs",
    reason: "environment: reads design/gameplay-capability-catalog.json from the design/ mount",
    runsIn: "pnpm check:gameplay-capability-catalog",
  },
  {
    path: "tools/check-hand-written-schema-constants.mjs",
    reason:
      "elsewhere: static scan of the Game Action tool schemas written inline in `host/src/extensions/stardew/tools/game-tools.ts` for a bound a " +
      "shared constant already owns - two source files that exist before any install or build - so it runs on every push " +
      "in the CI gates job through `pnpm check:hand-written-schema-constants`",
    runsIn: "pnpm check:hand-written-schema-constants",
  },
  {
    path: "gates/meta/check-gate-premises.mjs",
    reason:
      "environment: reads design/ mount documents and the gitignored ref/external/StardewValleyDecompiled tree; a hosted checkout has neither",
    runsIn: "pnpm check:gate-premises",
  },
  {
    path: "gates/arch/check-head-build.mjs",
    reason:
      "elsewhere: builds HEAD itself in both languages - `tsc` over `host/tsconfig.json` and the Mod build the live-run " +
      "kit's build phase runs - in a detached worktree at the commit, so a green working tree cannot complete it; runs " +
      "on every push as its own step",
    runsIn: "pnpm check:head-build",
  },
  {
    path: "gates/product/check-host-diagnostic-output.mjs",
    reason: "elsewhere: static scan of Host diagnostic output shape, runs on every push",
    runsIn: "pnpm check:host-diagnostic-output",
  },
  {
    path: "gates/product/check-host-game-physical-seam.mjs",
    reason: "elsewhere: static scan of the Host/Game physical seam, runs on every push in the CI gates job",
    runsIn: "pnpm check:host-game-physical-seam",
  },
  {
    path: "gates/product/check-host-production-import-boundary.mjs",
    reason: "elsewhere: static import-boundary scan over host/src, runs on every push in the CI gates job",
    runsIn: "pnpm check:host-production-import-boundary",
  },
  {
    path: "gates/arch/check-host-source-directories.mjs",
    reason:
      "elsewhere: static scan of `host/src` directories and the modules they quote, install-free, and it lands in the " +
      "derived CI gates job by being named `check:*`",
    runsIn: "pnpm check:host-source-directories",
  },
  {
    path: "gates/product/check-host-windows-test-preflight.mjs",
    reason: "elsewhere: static preflight over the Windows Host test entry, runs on every push",
    runsIn: "pnpm check:host-windows-test-preflight",
  },
  {
    path: "gates/product/check-inventory-row-field-rendering.mjs",
    reason:
      "elsewhere: static scan of inventory-row field rendering, runs on every push in the CI gates job through `check:inventory-row-field-rendering`",
    runsIn: "pnpm check:inventory-row-field-rendering",
  },
  {
    path: "gates/product/check-observation-not-pinned.mjs",
    reason:
      "elsewhere: reads the wire schema's row types and consts beside the Mod's own record constructions and discovery predicates, which exist before any install, build or run; runs on every push in the CI gates job through `check:observation-not-pinned`, and its falsifiers through `test:observation-not-pinned` in the derived tool-test corpus",
    runsIn: "pnpm check:observation-not-pinned",
  },
  {
    path: "gates/data/check-live-run-failure-dump.mjs",
    reason: "elsewhere: static scan of the live-run failure dump, runs on every push in the CI gates job",
    runsIn: "pnpm check:live-run-failure-dump",
  },
  {
    path: "gates/data/check-live-run-isolation.mjs",
    reason:
      "environment: builds lanes from %LOCALAPPDATA%/GameBuddy/stardew-profiles/native-local-stable and the Steam " +
      "install (measured exit 1 with live_run_isolation_source_profile_config_missing on a bare tree)",
    runsIn: "pnpm check:live-run-isolation",
  },
  {
    path: "gates/data/check-live-run-multiday-baseline.mjs",
    reason: "elsewhere: static comparison against the recorded multi-day baseline, runs on every push",
    runsIn: "pnpm check:live-run-multiday-baseline",
  },
  {
    path: "gates/product/check-live-run-preset-surface.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/live-run/core/persona.test.mjs`, inside `suite:live-run-harness`, a member of the tool-test corpus that ci.yml runs on every push",
    runsIn: "suite:suite:live-run-harness",
  },
  {
    path: "gates/data/check-live-run-silence.mjs",
    reason: "elsewhere: static scan for silent live-run outcomes, runs on every push in the CI gates job",
    runsIn: "pnpm check:live-run-silence",
  },
  {
    path: "gates/data/check-live-run-held-tool.mjs",
    reason:
      "elsewhere: reads a finished run's own receipts and snapshots to ask whether a run that swung several tools ever " +
      "published more than one hand, which needs a run directory a prelive rung does not have; the script runs on every " +
      "push in the CI gates job and its test drives both directions",
    runsIn: "pnpm check:live-run-held-tool",
  },
  {
    path: "gates/data/check-live-run-game-thread-cost.mjs",
    reason:
      "elsewhere: reads a FINISHED run's own Mod trace (a Chrome trace the Mod writes) to bill the game's main thread by " +
      "dispatch family, which needs a run directory a prelive rung does not have; GameThreadCost wraps only " +
      "mod.execute.*, so this is the only reading that sees mod.dispatch:* (measured cf5a22e4: 139.69 s of " +
      "observe_request with a 700 ms worst frame and no report said so), and its own test drives both directions plus " +
      "not_measured and unreadable",
    runsIn: "pnpm check:live-run-game-thread-cost",
  },
  {
    path: "gates/product/check-observe-asker-vocabulary.mjs",
    runsIn: "pnpm check:observe-asker-vocabulary",
    reason:
      "elsewhere: a source-shape gate over three declarations (the schema's `asker` enum, the Host's `OBSERVE_ASKERS`, the" +
      " Mod's `DeclaredAskers`), so it has no run to read and no rung to join - it runs as" +
      " `pnpm check:observe-asker-vocabulary` on every push. Its falsifier is named in" +
      " `tools/lib/harness-conformance-declarations.mjs`: a seventh word injected into the Host list, with" +
      " `cross_language_wire_parity` still green beside it (measured 2026-12-08).",
  },
  {
    path: "gates/data/check-observe-entry-seams.mjs",
    runsIn: "pnpm check:observe-entry-seams",
    reason:
      "elsewhere: a source-shape gate over `host/src` and `tools`, so it has no run to read and no rung to join - it runs as" +
      " `pnpm check:observe-entry-seams` on every push, beside the other tree-shape gates. Its falsifier is named in" +
      " `tools/lib/harness-conformance-declarations.mjs` and is the real pre-fix tree (`830a18dcf^`, `55b97f1c9^`).",
  },
  {
    path: "gates/data/check-live-run-observe-bill.mjs",
    reason:
      "elsewhere: reads a FINISHED run's own Mod trace - found through the SMAPI log directory the run's " +
      "trace/mod-log-sources.json names, because the trace is not archived into the run root - beside its own " +
      "sessions/*.jsonl, which needs a run directory a prelive rung does not have; the game-thread gate grades the trace by " +
      "family and no gate read the observe bill the run's reader sees (measured cf5a22e4: 2,103 observe_request " +
      "dispatches, 151.9 s, a 700.7 ms worst frame = 42 dropped frames, against 33 stardew_observe calls), and its own test " +
      "drives both ceilings, both directions of the ratio, the three zeroes and a trace another launch wrote",
    runsIn: "pnpm check:live-run-observe-bill",
  },
  {
    path: "gates/data/check-live-run-stalled-execution.mjs",
    reason:
      "elsewhere: reads a finished run's own trace/timeline.jsonl for one execution named by consecutive snapshots " +
      "with no receipt arriving, which needs a run directory a prelive rung does not have; measured multiplayer-loop-2c047365: " +
      "the timeline stopped at 133 225 ms still naming move_to_tile/799650d2 with ownerKind body_owned_by_movement, and no " +
      "wake ever fired (stall wakes 0) because the pump refuses while an activeExecution is set; the loop itself can call " +
      "it per finished run, and its own test drives the held-at-end, held-long, settled and no-snapshot directions",
    runsIn: "pnpm check:live-run-stalled-execution",
  },
  {
    path: "gates/data/check-live-run-report-consistency.mjs",
    reason:
      "arguments: reads a finished run's own artefacts - the verdict in `trace/paired-report.json` and the gate records and receipts in " +
      "`trace/timeline.jsonl` - which a prelive rung does not have; the paired runner calls it per finished run, its own test drives " +
      "the contradicting and the consistent report, and `multiplayer-loop-b7aa8017` is its red proof",
    runsIn: "pnpm check:live-run-report-consistency",
  },
  {
    path: "gates/data/check-live-run-tool-loop.mjs",
    reason:
      "elsewhere: reads a finished run's own receipts for one action refused the same way five times in a row, which needs a " +
      "run directory a prelive rung does not have; the loop itself calls it per finished run, and its own test drives both " +
      "directions",
    runsIn: "pnpm check:live-run-tool-loop",
  },
  {
    path: "gates/data/check-live-run-tool-refusals.mjs",
    reason:
      "elsewhere: reads a finished run's own sessions/*.jsonl and judges the whole friction reading - dropped steps on a " +
      "`partial` plan, refusals outside a known family, resource-budget refusals, `active_plan_in_flight`, zero-match " +
      "searches - which needs a run directory a prelive rung does not have; every live gate that only reads the world is " +
      "blind to it (measured cf5a22e4: 210 refusals of stardew_yield_turn, ~400 s), and its own test drives both directions " +
      "plus a run with no session file answering not_measured",
    runsIn: "pnpm check:live-run-tool-refusals",
  },
  {
    path: "gates/data/check-live-run-speech-delivery.mjs",
    reason:
      "elsewhere: reads a FINISHED run's own console capture - the `*.log` files under `probe/logs`, the `actionResult` " +
      "the driver persisted in `driver-result.json` and the copy it echoes into `driver.stdout.txt` - for a turn that " +
      "produced player text and presented none, which needs a run directory a prelive rung does not have (measured " +
      "7773bb92: two such turns, three parts, `no_native_presenter`); its own directions run in the CI gates job",
    runsIn: "pnpm check:live-run-speech-delivery",
  },
  {
    path: "gates/data/check-live-run-speech.mjs",
    reason:
      "elsewhere: reads the card's declared conduct against a finished run's own `result.json` bubbles, and its " +
      "`check:live-run-speech` script passes `--rules`, which judges the conduct the card declares without a run - that " +
      "script runs on every push in the CI gates job, where a rung would have no run directory to read",
    runsIn: "pnpm check:live-run-speech",
  },
  {
    path: "tools/check-local-ci-parity.mjs",
    reason:
      "elsewhere: subtracts `tools/prelive.mjs`'s own `PRELUDE_RUNGS` and `LADDER_RUNGS` from the workflows' steps, so " +
      "it reads the ladder's declaration and the CI files and needs neither install nor run; ci.yml runs it as its own " +
      "step (`pnpm check:local-ci-parity`), and a rung inside the ladder it judges would be the ladder grading itself",
    runsIn: "pnpm check:local-ci-parity",
  },
  {
    path: "tools/check-loose-assertions.mjs",
    reason:
      "elsewhere: reads the journey specs for the `expect` calls no test reaches - the slices before a file's first " +
      "`test(`, the module-level ones and the helpers nothing calls - which is a static reading of " +
      "`dialogue-web/tests`, so it runs on every push in the CI gates job through `pnpm check:loose-assertions`",
    runsIn: "pnpm check:loose-assertions",
  },
  {
    path: "gates/stardew/check-native-local-runner-scaffold.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-native-local-runner-scaffold.test.mjs`, inside `test:stardew-native-local-runner-scaffold`, a member of the tool-test corpus that ci.yml runs on every push",
    runsIn: "suite:test:stardew-native-local-runner-scaffold",
  },
  {
    path: "gates/arch/check-parser-agreement.mjs",
    reason: "elsewhere: static parser-agreement scan, runs on every push in the CI gates job",
    runsIn: "pnpm check:parser-agreement",
  },
  {
    path: "gates/data/check-perf-budget.mjs",
    reason: "elsewhere: re-measures recorded budgets, runs on every push in the CI gates job",
    runsIn: "pnpm check:perf-budget",
  },
  {
    path: "gates/product/check-persona-example-behaviours.mjs",
    reason:
      "elsewhere: static scan of the card's shipped examples against the sentence that permits or forbids each " +
      "behaviour - the defect behind it was one clause deleted from `system_prompt` while every example still performed " +
      "it - so it reads committed documents and runs on every push through `pnpm check:persona-example-behaviours`",
    runsIn: "pnpm check:persona-example-behaviours",
  },
  {
    path: "gates/product/check-planner-guidance-observation-tools.mjs",
    reason:
      "elsewhere: reads two source declarations - the observation tools the adapter mounts, and the text `stardew_plan_work` " +
      "hands the model - so it needs no install, no build and no run, and it runs on every push in the derived CI gates job " +
      "through `pnpm check:planner-guidance-observation-tools`; a prelive rung would be a second copy of that reading. " +
      "Measured at HEAD: `observation tools examined 9 · named 3 · with a reason 6`",
    runsIn: "pnpm check:planner-guidance-observation-tools",
  },
  {
    path: "gates/stardew/check-policy-change-is-learned-by-polling.mjs",
    reason:
      "elsewhere: static scan of the Mod's sources for a running world learning an action-policy change by re-reading " +
      "`config.json` instead of from a message, so it needs no install, no build and no game; it runs on every push in " +
      "the CI gates job through `pnpm check:policy-change-is-learned-by-polling`",
    runsIn: "pnpm check:policy-change-is-learned-by-polling",
  },
  {
    path: "gates/product/check-production-pack-load.mjs",
    reason:
      "environment: measured pointer_missing on host/dist/current.json, a generation only the release lane builds",
    runsIn: "pnpm check:production-pack-load",
  },
  {
    path: "gates/arch/check-publint.mjs",
    reason: "elsewhere: package-format gate over the built packages, runs as its own step on every push",
    runsIn: "pnpm check:publint",
  },
  {
    path: "gates/meta/check-red-proof-markers.mjs",
    reason:
      "elsewhere: a static scan of the tracked files that hold the red-proof marker for a U+00D7 where the marker's " +
      "glyph belongs, so it needs no install, no build and no run; it runs on every push in the derived CI gates job " +
      "through `pnpm check:red-proof-markers`. What it reports today is carried in `tools/baselines/red-proof-markers.json` " +
      "because it is owed to the lanes that own those files, and an entry whose line is repaired reds the gate until it is " +
      "deleted, so the record cannot outlive the damage · measured examined 116 file(s), corrupted 110 marker line(s) in 6 " +
      "file(s), baselined 110, violations 0, stale 0",
    runsIn: "pnpm check:red-proof-markers",
  },
  {
    path: "gates/arch/check-rederivation-parity.mjs",
    reason:
      "debt: it is red at HEAD on the two declared re-derivations whose parity test does not exist " +
      "(`MeleeWeapon.getAreaOfEffect`'s arc, whose 4096-position claim is prose, and " +
      "`GameLocation.getFishFromLocationData`'s row filter, whose parity is a live-run claim), and a rung that ran it " +
      "would stop a prelive run on exactly the state this register exists to report; its falsifier suite does run in " +
      "the derived corpus, green, through `test:rederivation-parity`. What would make it schedulable is the two parity " +
      "tests, not the wiring · measured rederivations examined 4 · with a parity test 2 · engine members 4 · " +
      "without parity 2 · call sites examined 1 at 1b906910",
    runsIn: "suite:test:rederivation-parity",
  },
  {
    path: "gates/product/check-refusal-action-names.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule - the 2679 refusal codes its scan reports, cited by `<c>` doc " +
      "comments in `integrations/stardew/**` where the product names the gate - is exercised by " +
      "`tools/check-refusal-action-names.test.mjs`, a member of `suite:stardew-tooling` that ci.yml runs on every push",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/data/check-release-live-evidence.mjs",
    reason:
      "elsewhere: runs in the protected release lane, where the evidence it reads is the release claim - " +
      "release-windows.yml invokes it by path on tag pushes (not every push, which is why runsIn names that workflow " +
      "rather than a pnpm script). prelive would be the wrong home for it: the ladder asks whether a live run can " +
      "start, and this gate asks whether the last committed live evidence still describes this tree",
    runsIn: "ci:.github/workflows/release-windows.yml",
  },
  {
    path: "gates/data/check-run-walking.mjs",
    reason:
      "arguments: its `check:run-walking` script takes `--log <a recorded run's log> --expect walked=647,...`, so it " +
      "reads a run that has already happened; its rule is exercised by `test:run-walking`, which ci.yml runs on every push",
    runsIn: "suite:test:run-walking",
  },
  {
    path: "gates/arch/check-scope-references.mjs",
    reason:
      "elsewhere: static scope-reference scan of tools/ that runs on every push in the CI gates job through the derived " +
      "`check:scope-references` corpus; measured 2026-12-28 on this worktree: `scope-reference gate: 1187 files scanned, " +
      "0 findings, 0 unparsed`",
    runsIn: "pnpm check:scope-references",
  },
  {
    path: "gates/arch/check-silent-failure.mjs",
    reason: "elsewhere: static silent-failure scan, runs on every push in the CI gates job",
    runsIn: "pnpm check:silent-failure",
  },
  {
    path: "gates/meta/check-spec-reachability.mjs",
    reason: "elsewhere: derives which tools/ suites a checkout runs, and runs on every push in the CI gates job",
    runsIn: "pnpm check:spec-reachability",
  },
  {
    path: "tools/check-spec-waiver-comments.mjs",
    reason:
      "elsewhere: classifies the journey comments that encode a capability the product denies as waivers, and reads " +
      "each declared waiver's expiry out of the product's own source - no install, no build and no run - so it runs " +
      "on every push in the CI gates job through `pnpm check:spec-waiver-comments`",
    runsIn: "pnpm check:spec-waiver-comments",
  },
  {
    path: "gates/product/check-stale-line-age.mjs",
    reason:
      "elsewhere: static scan for the state line that prints a value without its age - the defect was `<world-state>` " +
      "showing a seed count she had already spent - so it reads the Host's prompt assembly rather than a run, and runs " +
      "on every push in the CI gates job through `pnpm check:stale-line-age`",
    runsIn: "pnpm check:stale-line-age",
  },
  {
    path: "gates/stardew/check-stardew-companion-production-admission.mjs",
    reason:
      "arguments: reports admission_cli_required_flag_missing without a caller's evidence paths (same entry as " +
      "gates/meta/check-ci-coverage.mjs's register)",
    runsIn: "pnpm check:stardew-companion-production-admission",
  },
  {
    path: "gates/stardew/check-stardew-dialogue-autonomy.mjs",
    reason:
      "arguments: takes `<ladder-result.json> [--session <file>]` or `--stream <result.json> [--expect-speaker] " +
      "[--session]` and judges one run's autonomy or dialogue stream, so there must be a run first",
    runsIn: "suite:test:stardew-dialogue-autonomy",
  },
  {
    path: "gates/stardew/check-stardew-discovery-collection-coverage.mjs",
    reason: "elsewhere: static discovery-collection coverage gate, runs on every push as its own step",
    runsIn: "pnpm check:stardew-discovery-collection-coverage",
  },
  {
    path: "gates/stardew/check-stardew-execution-receipt-field-parity.mjs",
    reason: "elsewhere: static receipt-field parity gate, runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-execution-receipt-field-parity",
  },
  {
    path: "gates/stardew/check-stardew-execution-terminal-uniqueness.mjs",
    reason:
      "arguments: requires `--artifact <path>` pointing at one FINISHED run's receipt reading (the frames its fact" +
      " listeners emitted, and the answers its caller received), so there is nothing to compare before a run exists;" +
      " measured 2026-11-08 on a recorded run it examines 159 terminal frames and reports `duplicated: 0`, because the" +
      " Mod publishes each receipt once and the duplicate this gate exists for was the client counting the answer" +
      " beside the push",
    runsIn: "pnpm check:stardew-execution-terminal-uniqueness",
  },
  {
    path: "gates/stardew/check-stardew-family-size.mjs",
    reason:
      "elsewhere: static scan of the action family sizes, runs on every push in the CI gates job through `check:stardew-family-size`",
    runsIn: "pnpm check:stardew-family-size",
  },
  {
    path: "gates/stardew/check-stardew-game-thread-affinity.mjs",
    reason:
      "elsewhere: static scan of the Mod's sources for a `StardewValley` entity read or written from a thread that is " +
      "not the game loop, so it needs no game, no build and no SMAPI; it runs on every push in the CI gates job through " +
      "`pnpm check:stardew-game-thread-affinity`",
    runsIn: "pnpm check:stardew-game-thread-affinity",
  },
  {
    path: "gates/stardew/check-stardew-fixture-scenario-wiring.mjs",
    reason: "elsewhere: static fixture-scenario wiring gate, runs on every push in the CI gates job",
    runsIn: "pnpm audit:stardew-fixture-scenario-wiring",
  },
  {
    path: "gates/stardew/check-stardew-fixture-key-reachability.mjs",
    reason:
      "elsewhere: static fixture-lane reachability gate, runs on every push in the CI gates job · it answers a question " +
      "its sibling cannot see (a lane KEY is neither a scenario id nor a Mod declaration): the key `enter_mine_ladder` " +
      "armed a world no run entered for four days while the wiring gate stayed green, measured at d14b0aa3d",
    runsIn: "pnpm audit:stardew-fixture-key-reachability",
  },
  {
    path: "gates/stardew/check-stardew-gameplay-completeness.mjs",
    reason: "arguments: requires `--report <direct-inspector-report.json>`, a report a live lane produces",
    runsIn: "pnpm check:stardew-gameplay-completeness",
  },
  {
    path: "gates/stardew/check-stardew-geometry-coverage.mjs",
    reason:
      "elsewhere: static decompiled-tree geometry coverage scan, runs on every push in the CI gates job through " +
      "`pnpm check:stardew-geometry-coverage`",
    runsIn: "pnpm check:stardew-geometry-coverage",
  },
  {
    path: "gates/stardew/check-stardew-lifecycle-pins.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-stardew-lifecycle-pins.test.mjs`, inside `test:stardew-lifecycle-pins`, a member of the tool-test corpus that ci.yml runs on every push",
    runsIn: "suite:test:stardew-lifecycle-pins",
  },
  {
    path: "gates/stardew/check-stardew-live-runner-coverage.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-stardew-live-runner-coverage.test.mjs`, inside `test:stardew-live-runner-coverage`, a member of the tool-test corpus that ci.yml runs on every push",
    runsIn: "suite:test:stardew-live-runner-coverage",
  },
  {
    path: "gates/stardew/check-stardew-task-gap-reasons.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-stardew-task-gap-reasons.test.mjs`, inside `test:stardew-task-gap-reasons`, a member of the tool-test corpus that ci.yml runs on every push. Its tier is l2 because the population it reads - `tools/lib/task-purpose.mjs` - imports the built `host/dist-test` adapter, and the ladder's L0 rung runs before that artifact is assembled",
    runsIn: "suite:test:stardew-task-gap-reasons",
  },
  {
    path: "gates/stardew/check-stardew-instance-property-coverage.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule is exercised by `tools/check-stardew-observation-gap.test.mjs`, inside `test:stardew-observation-gap`, a member of the tool-test corpus that ci.yml runs on every push, which is `tools/check-stardew-observation-gap.mjs`'s own falsifier",
    runsIn: "suite:test:stardew-observation-gap",
  },
  {
    path: "gates/stardew/check-stardew-loop-closure.mjs",
    reason:
      "environment: measured stardew_decompile_root_missing; it counts call sites in ref/external/StardewValleyDecompiled",
    runsIn: "pnpm check:stardew-loop-closure",
  },
  {
    path: "gates/stardew/check-stardew-mod-folder-name.mjs",
    reason: "elsewhere: static three-file scan of the deployed folder name, runs on every push in the CI gates job",
    runsIn: "pnpm check:stardew-mod-folder-name",
  },
  {
    path: "gates/stardew/check-stardew-native-mechanism-review-register.mjs",
    reason: "arguments: requires `--mechanism-report`, `--register` and `--source-root`",
    runsIn: "pnpm check:stardew-native-mechanism-review-register",
  },
  {
    path: "gates/stardew/check-stardew-native-multiplayer-sensitivity.mjs",
    reason:
      "environment: reads the gitignored decompiled tree; its own script passes " +
      "`--source-root ref/external/StardewValleyDecompiled/Stardew Valley`",
    runsIn: "pnpm check:stardew-native-multiplayer-sensitivity",
  },
  {
    path: "gates/stardew/check-stardew-native-normal-player-ingress-register.mjs",
    reason: "arguments: requires `--register`, `--mechanism-report` and `--source-root`",
    runsIn: "pnpm check:stardew-native-normal-player-ingress-register",
  },
  {
    path: "gates/stardew/check-stardew-native-notice-coverage.mjs",
    reason: "environment: counts call sites in the gitignored decompiled tree, which a checkout reports as 0 files",
    runsIn: "pnpm check:stardew-native-notice-coverage",
  },
  {
    path: "gates/stardew/check-stardew-native-pathfinder-source.mjs",
    reason: "elsewhere: static pathfinder-source gate, runs on every push in the CI gates job",
    runsIn: "pnpm check:stardew-native-pathfinder-source",
  },
  {
    path: "gates/stardew/check-stardew-native-router-exit-classifier.mjs",
    reason: "arguments: requires `--inventory` and `--classifier`",
    runsIn: "pnpm check:stardew-native-router-exit-classifier",
  },
  {
    path: "gates/stardew/check-stardew-native-source-closure.mjs",
    reason: "arguments: requires a certificate, universe, boundary model, source root, assembly and content manifest",
    runsIn: "pnpm check:stardew-native-source-closure",
  },
  {
    path: "gates/stardew/check-stardew-native-transition-ledger.mjs",
    reason: "arguments: requires a ledger, mechanism report, review register, scope manifest and source root",
    runsIn: "pnpm check:stardew-native-transition-ledger",
  },
  {
    path: "gates/stardew/check-stardew-receipt-attribution.mjs",
    reason: "elsewhere: static receipt-attribution gate, runs on every push in the CI gates job",
    runsIn: "pnpm check:stardew-receipt-attribution",
  },
  {
    path: "gates/stardew/check-stardew-shop-purchase-pays-for-goods.mjs",
    reason:
      "suite: nothing runs this file as a gate; its rule - the receipt fixture it reads, and the invariant the Mod's shop " +
      "handlers cite in `<c>` comments - is exercised by `tools/check-stardew-shop-purchase-pays-for-goods.test.mjs`, a " +
      "member of `suite:stardew-tooling` that ci.yml runs on every push",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/stardew/check-stardew-snapshot-family-bounds.mjs",
    reason:
      "suite: its rule is exercised by gates/stardew/check-stardew-snapshot-family-bounds.test.mjs in" +
      " test:stardew-snapshot-family-bounds, which ci.yml runs in the tool corpus on every push · measured 2026-12-28 on" +
      " this worktree: 82 families derived from the Mod wire record and the Host cap table, every producer ceiling" +
      " readable and within the Host cap, exit 0 at 8642c4f72",
    runsIn: "suite:test:stardew-snapshot-family-bounds",
  },
  {
    path: "gates/stardew/check-stardew-tick-handler-allocation.mjs",
    reason:
      "elsewhere: static scan of the handlers the Mod registers on the game loop's tick for an allocation per frame - a " +
      "cost no test catches because the result is correct - so it needs no game and no build; it runs on every push in " +
      "the CI gates job through `pnpm check:stardew-tick-handler-allocation`",
    runsIn: "pnpm check:stardew-tick-handler-allocation",
  },
  {
    path: "gates/stardew/check-stardew-tool-family-stamina-evidence.mjs",
    reason: "elsewhere: static stamina-evidence gate over the tool families, runs on every push",
    runsIn: "pnpm check:stardew-tool-family-stamina-evidence",
  },
  {
    path: "gates/stardew/check-stardew-wia-agent-loop.mjs",
    reason:
      "arguments: judges ONE ladder-6 run from its result/session artifacts, so it is a post-run verdict with " +
      "nothing to read before the run; its rule is exercised by `tools/check-stardew-wia-agent-loop.test.mjs`, a member " +
      "of `suite:stardew-tooling` that ci.yml runs on every push",
    runsIn: "suite:suite:stardew-tooling",
  },
  {
    path: "gates/data/check-stub-subject-collision.mjs",
    reason: "elsewhere: static stub-subject collision report over the surface journeys, runs on every push",
    runsIn: "pnpm check:stub-subject-collision",
  },
  {
    path: "gates/product/check-surface-journeys.mjs",
    reason: "elsewhere: static surface-journey coverage gate, runs on every push in the CI gates job",
    runsIn: "pnpm check:surface-journeys",
  },
  {
    path: "gates/product/check-tavern-release-prerequisites.mjs",
    reason: "environment: needs live provider turns and an assembled generation; it exits 2 (blocked) without them",
    runsIn: "pnpm check:tavern-release-prerequisites",
  },
  {
    path: "gates/data/check-test-store-teardown.mjs",
    reason: "elsewhere: static scan for unclosed test stores, runs on every push as its own step",
    runsIn: "pnpm check:test-store-teardown",
  },
  {
    path: "gates/data/check-text-hygiene.mjs",
    reason:
      "debt: measured red on this worktree on 2026-12-28 - committed files are missing a final newline or carry" +
      " trailing whitespace, mixed EOL, BOM, invalid UTF-8 or NUL · measured files examined 5336, violations 192," +
      " verdict blocked at 8642c4f72",
    runsIn: "pnpm check:text-hygiene",
  },
  {
    path: "gates/arch/check-unreported-catch.mjs",
    reason: "elsewhere: static scan of catch clauses through the workspace's TypeScript compiler, runs on every push",
    runsIn: "pnpm check:unreported-catch",
  },
  {
    path: `${STARDEW_TESTS}/stardew-reachable-exit-reconciliation.test.mjs`,
    reason:
      "environment: recomputes the reachable-exit inventory from ref/external/StardewValleyDecompiled, which a " +
      "checkout has not got; its own suite owns the run",
    runsIn: "suite:test:stardew-reachable-exits-reconciliation",
  },
  {
    path: "gates/product/check-model-tool-text-efficiency.mjs",
    reason:
      "elsewhere: the gate exits 0 on this tree - all five of its AST defect classes (unbounded list output, repeated row " +
      "envelope keys, description budget, a tool superseded by a mounted higher-level tool, and planReadingsNote per-node " +
      "reading repetition) are clean - and it runs on every push through its own falsifier suite " +
      "(`pnpm test:model-tool-text-efficiency`), a `test:*` script the tool-test corpus runs in the CI gates job, so " +
      "prelive would be a second copy of a gate that already has a home",
    runsIn: "suite:test:model-tool-text-efficiency",
  },
  {
    path: "gates/product/check-world-facts-population.mjs",
    reason:
      "elsewhere: a product contract over the compiled Host fact-brief composer, asserting O(1) growth per failure cause " +
      "and per counted success family while preserving distinct refusal causes and all tiles - runs on every push " +
      "through its own falsifier suite (`pnpm test:world-facts-population`)",
    runsIn: "suite:test:world-facts-population",
  },
  {
    path: "gates/product/check-observation-entity-fragmentation.mjs",
    reason:
      "elsewhere: static scan of protocol/bridge-v1.schema.json against the declared entity groups, runs via test:observation-entity-fragmentation on every push; the four fragments it was filed for (crop, crab pot, hoe-dirt, tree) are one family each, and a family that asks WHERE a pot may go is declared as a placement site rather than grouped with the object",
    runsIn: "suite:test:observation-entity-fragmentation",
  },
  {
    path: "tools/check-rust-crates-hygiene.mjs",
    reason:
      "elsewhere: scans the two Wave 2a Rust crate manifests, lockfiles and pinned toolchains without an install, and " +
      "runs on every push in the rust-native CI job through `node tools/check-rust-crates-hygiene.mjs`, so a prelive " +
      "rung would be a second copy of a gate that already has a home",
    runsIn: "pnpm check:rust-hygiene",
  },
]);
