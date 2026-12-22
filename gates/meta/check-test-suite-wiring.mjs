#!/usr/bin/env node
/**
 * Gate: a `test:`/`suite:` script in `package.json` that no CI step invokes is a suite that rots.
 *
 * THE DEFECT CLASS, measured twice in this tree.
 *
 * `suite:stardew-native-local-smoke` named 70 `node --test` files and 548 tests and no CI step or script NAMED it, so
 * `8def5a025` gave it a step of its own (in the `gates` job, chosen over `stardew-scaffold` because that job's suite
 * steps carry a game-path condition), and twelve of its files went red in the window before that. What that window was
 * NOT, measured here rather than repeated from the commit message: the suite's FILES were already being run. See THE
 * MODEL below - the distinction is this gate's whole reason for reading three rules instead of one.
 *
 * The second measurement is the same shape and is what this gate reports first: `test:tools-extras` is the ONLY script
 * naming eight test files - four gate/canary falsifiers (`gates/product/check-contrast-tokens.test.mjs`,
 * `gates/arch/check-publint.test.mjs`, `gates/product/audit-preset-macro-frequency.test.mjs`,
 * `tools/stardew-soil-itm-canary-gate.test.mjs`) and four `tools/` suites - and nothing invokes the script, so those
 * eight files run nowhere. `gates/meta/check-maintained-test-coverage.mjs` holds exactly three of them in its ledger as
 * `test_file_runner_unreachable`, which is the same fact seen from the file side.
 * *
 * THE MODEL, because it is the finding rather than the rule. A script is REACHABLE when a CI step runs it, OR when a CI
 * step runs a DERIVED AGGREGATE whose membership rule the script satisfies - and this tree has exactly one such
 * aggregate: `test:tool-corpus` runs `tools/run-tool-test-corpus.mjs`, which derives its member scripts from
 * `package.json` on every run. That derivation is READ from the module (imported `corpusMembers`) rather than
 * re-implemented here, because a second spelling of its rule would disagree the first time either learned a shape.
 *
 * The consequence, measured: NAMED and RUN are different questions. At `8def5a025^` - the commit before the smoke
 * suite was given a step - `corpusMembers({root})` already classified `suite:stardew-native-local-smoke` as a members
 * entry with 70 files, `ci.yml` at that rev already ran `pnpm test:tool-corpus`, and
 * `tools/tool-test-corpus-quarantine.json` was empty at both revs: those files were being re-run on every push. What was
 * missing was a NAME. So this gate's reading of that rev is RED for a different script: its own `ci.yml` carries
 * `run: pnpm run test:tools-lib` and `run: pnpm check:csharp-compile` in ONE step, and YAML keeps the last, so
 * `test:tools-lib` was invoked by nothing - the same duplicate-key defect `8def5a025` repaired, caught here from the
 * script side. The replay with the corpus rule SUPPRESSED (`reachableScripts({corpus: []})`) names the smoke suite
 * there, and both directions are pinned in the falsifier suite, so the model above is executable and not prose.
 *
 * THE READING THAT DID NOT EXIST. Four readers already count scripts, and none of them asks this question of the whole
 * namespace: `check-ci-coverage.mjs` owns `check:*`/`audit:*`/`lint*`/`typecheck*` and has never looked at `test:`;
 * `tools/run-tool-test-corpus.mjs` DERIVES the `test:`/`suite:` scripts its own run takes, prints
 * `corpus_untaken:<n> of <m>` for the rest, and does not fail on them; `check-maintained-test-coverage.mjs` judges test
 * FILES, so a `test:` script whose command runs a driver, a `dotnet test` project or a package's own runner is invisible
 * to it; `gates/meta/check-spec-reachability.mjs` judges suite FILES. A script that names no test file in any of those
 * populations can sit unwired forever - `test:tavern-presets` runs `node tools/validate-tavern-card.mjs` and
 * `test:sandbox-configs` runs a python proof, and neither file is anybody's test file.
 * *
 * THE POPULATION is `package.json`'s OWN scripts: every name starting `test:` or `suite:` (326 in this tree). It is
 * derived, never listed, so a new suite joins the reading by existing. `not_measured` and a genuine zero are kept apart:
 * a `package.json` that cannot be read or parsed is exit 2 with `test_suite_wiring_not_measured:package_json_*`, and a
 * package.json that parses and declares NO `test:`/`suite:` script is exit 2 with
 * `test_suite_wiring_blocked:no_test_script` - a reader that found no suite in this tree read the wrong file, and a zero
 * population agrees with itself, so it is never a pass.
 *
 * HOW REACHABILITY IS DECIDED, in three rules, each naming the invoker it records.
 *
 *   1. A CI STEP runs it. The steps are STEP OBJECTS, read by `parseWorkflowSteps` from
 *      `gates/meta/check-workflow-step-shape.mjs` - imported rather than re-parsed, because that scanner is the tree's
 *      only reading whose unit is a step, and it is the reading that sees a `run: |` body. That matters here: three
 *      scripts (`test:game-action-program`, `test:stardew-nogame`, `test:stardew-action-surface-export`) are invoked
 *      inside one block-scalar step body in `ci.yml`, and a line reader that takes `run: |` for the command cannot see
 *      any of them.
 *   2. An AGGREGATE a CI step reaches runs it, transitively: a reached script's own command is read for further `pnpm
 *      [run] <name>` references until the closure stops growing.
 *   3. THE TOOL-TEST CORPUS runs it, when `test:tool-corpus` itself is reached. That runner derives its members from
 *      `package.json` by its own rule, so a `test:` script over gate-root suite files is invoked by CI without a step
 *      naming it; the derivation is IMPORTED (`corpusMembers`) rather than restated, one authority for the corpus. A
 *      member whose every suite file is quarantined in `tools/tool-test-corpus-quarantine.json` runs nothing, so it is
 *      not counted as reached, and a quarantine file that cannot be read is `not_measured` rather than empty.
 *
 * THE LIMITS, stated rather than discovered later.
 *
 *   - An invocation that carries `--dir <path>` or `--filter <selector>` runs ANOTHER package's script, so it never
 *     makes a root script reachable. This is not a convenience: `check-maintained-test-coverage.mjs`'s own derivation
 *     reads a bare script name against any text it has reached, and `test`'s command
 *     (`pnpm --dir vendor/pi-koe run test:all ...`) therefore makes the ROOT `test:all` read REACHABLE today, a false
 *     green measured on this checkout. `test:all` is in this gate's unreachable set, and it is invoked by nothing.
 *   - `npm run`/`yarn` spellings and a script name reached through a shell variable are not read. No workflow in this
 *     tree uses either; a step that did would produce an unreachable finding, which is loud rather than silent.
 *   - A script whose work happens as an INLINE command in a workflow step (not through a script name) is unreachable by
 *     this rule even though the same work runs. That is what an exemption with the step's name is for, not a second
 *     reader.
 *
 * THE EXEMPTION is a record with a REASON from a closed set and a DETAIL that names the measured fact - the run that
 * covers the script, or the prerequisite a hosted runner has not got. It is not an allow-list, and it expires in both
 * directions:
 *
 *   superseded    another reachable run already does this script's work (named in the detail, with the step or script).
 *   environment   the script needs a prerequisite a checkout does not create: a licensed game folder, the gitignored
 *                 decompiled tree.
 *   debt          nothing covers it. The script must be wired or deleted; the detail states which.
 *
 *   test_suite_exemption_stale:<script>        the script is gone from `package.json`; delete the row.
 *   test_suite_exemption_redundant:<script>    the script is reachable now; delete the row, the exemption outlived its fact.
 *   test_suite_exemption_unreasoned:<script>   the reason is outside the closed set, or the detail is empty.
 *   test_suite_exemption_duplicated:<script>   the script is listed twice, so `exempted` counts a row that does not exist.
 *
 * THIRTY EXEMPTIONS IS A TENTH OF THE POPULATION, so this table is the part of the reading most likely to hide a
 * structural flaw, and it is printed rather than counted: every excused script is named on stdout with its reason, and
 * each `debt` row with the fact that would end it. Sixteen of the rows are `superseded`, and eleven of those are ONE
 * SHAPE: a root `test:` script that re-runs a single file of `integrations/stardew/action-development/tests`, whose own
 * runner ci.yml already invokes (`action:ci` -> `src/portfolio.mjs --ci` -> `src/run-tests.mjs` over every
 * `tests/*.test.mjs`). They re-run work that already runs, so deleting them is the fix - not wiring eleven more steps.
 * The shape is not derived here on purpose: the covering run is a three-hop chain no manifest states (workflow step ->
 * package script -> driver -> a directory walk), and a rule that guessed it would be a second authority for the
 * package's own runner. It is named instead, once, per row.
 *
 * TWO OF THE EIGHTEEN `superseded` ROWS WERE DELETED, and sixteen were KEPT, because "superseded" answers only
 * whether another entry runs the WORK. A script can be dead as a runner and alive as a NAME in a record, and deleting
 * it then reds a gate that has nothing to do with tests. The two deleted are named by nothing but this table:
 * `test:stardew-nogame-runner`, whose command is byte-identical to `test:stardew-nogame` (a ci.yml step), and
 * `test:stardew-rejected-layer-verdicts`, whose file `action:ci` runs. Each of the sixteen kept is held by one of five
 * record forms, each with an owning gate that refuses a script which has gone:
 *   `gateRedProofs` in `package.json`          `gates/meta/audit-gate-red-proofs.mjs` reads the map by gate id
 *   `tools/gate-red-proof-execution-baseline.json`  the same gate: `execution_baseline_entry_stale` after "no longer
 *                                              declared"
 *   `runsIn` in `gates/meta/prelive-register-tables.mjs`  `gates/meta/check-prelive-gate-registry.mjs`:
 *                                              `exempt_runs_in_dangling`
 *   `ENTRY_POINT_SCRIPTS` in `tools/run-tool-test-corpus.mjs`  no red, which is worse: `pkg.scripts[name]` reads
 *                                              `undefined`, so corpus membership shifts with no finding at all
 *   `tools/replay-gate-on-history.test.mjs`    that suite's own assertion fails
 * Deleting those is still the right fix; it is an edit to those records first, and a `package.json` row deleted on its
 * own leaves a gate red.
 *
 * Every member of the population lands in exactly ONE bucket, so the printed line adds up:
 *
 *   test_suite_wiring examined N script(s) · reachable R · exempted E (superseded S / environment V / debt D) ·
 *   unreachable U · U finding(s) · workflows W
 *
 * A `debt` row is printed by name on every run beside the counts, so a green carrying nine of them cannot read as a
 * tree with nothing left to wire. Zero workflow files, a workflow the scanner refused, or a corpus derivation that
 * throws are exit 2: a reachability reading taken over a smaller population than the tree's is not a reading.
 *
 * USAGE:
 *   node gates/meta/check-test-suite-wiring.mjs                # this repository
 *   node gates/meta/check-test-suite-wiring.mjs --root <dir>   # another tree's `package.json` + `.github/workflows`
 *
 * `--root` is what makes the red proof real: it is replayed over the two trees' manifests EXTRACTED FROM HISTORY
 * (`.tmp/`), so the reader is pointed at a population it did not build.
 *
 * red-proof: history  `8def5a025^` (before the smoke suite was given a step) extracted under `.tmp/` and read with
 *            `--root`: `examined 323 script(s) · reachable 290 · exempted 30 ... · unreachable 3`, exit 1, naming
 *            `test_suite_unreachable:test:tools-lib` - that rev's ci.yml carries `run: pnpm run test:tools-lib` AND
 *            `run: pnpm check:csharp-compile` in one step, and YAML keeps the last - and, beside it, the two aliases
 *            deleted from this tree, which that revision still declares. `8def5a025`: the same command, `examined 324 ·
 *            reachable 292 · unreachable 2`, exit 1, naming only those two; this tree: `examined 325 · reachable 295 ·
 *            unreachable 0`, exit 0. A replay number is a HISTORICAL reading taken with TODAY's table, and the table
 *            states what today's tree declares, so a revision that still declares a since-deleted script reports it.
 * red-proof: history  the SAME two trees with the corpus rule suppressed (`reachableScripts({corpus: []})`):
 *            `8def5a025^` reads `reachable 29 · unreachable 262`, with `suite:stardew-native-local-smoke` and
 *            `test:wire-contract` named among them - which is what a steps-and-aggregates-only model sees, and the
 *            reason this gate does not use one (gates/meta/check-test-suite-wiring.test.mjs pins both directions).
 * red-proof: inject  a `test:` script no step, aggregate or corpus member names ->
 *            `test_suite_unreachable:<script>` naming the command that would reach it; wiring it as an exemption makes it
 *            `passed`, and deleting the script from `package.json` while the row stays is
 *            `test_suite_exemption_stale:<script>` (gates/meta/check-test-suite-wiring.test.mjs).
 * red-proof: inject  an unreadable `package.json` -> `test_suite_wiring_not_measured:package_json_unreadable`, exit 2,
 *            never a pass; a package.json with no `test:`/`suite:` script -> `test_suite_wiring_blocked:no_test_script`,
 *            exit 2 (the same suite).
 * red-proof: inject  a `run: |` step body naming three scripts -> all three read reachable, while a duplicate `run:` key
 *            in one step leaves the FIRST script unreachable and names it (the same suite).
 */

// source-invariant: whether a `test:`/`suite:` script is invoked is a fact about two manifests no compiler relates -
//   package.json's scripts and the workflows' step bodies - and a script nothing names is not a type error.
// source-expiry: when a runner derives its own suite population from its own manifest and refuses to start on a suite no
//   entry point invokes, retire this reading.

export const gateDeclaration = {
  id: "check-test-suite-wiring",
  domain: "meta",
  tier: "l0",
  kind: "totality",
};

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { rootFromArgv } from "../../tools/lib/gate-preamble.mjs";
import { corpusMembers } from "../../tools/run-tool-test-corpus.mjs";
import { parseWorkflowSteps } from "./check-workflow-step-shape.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOW_DIRECTORY = join(".github", "workflows");
const WORKFLOW_FILE = /\.ya?ml$/u;
/** The corpus runner's own population rule, restated because that module does not export it. */
const TEST_NAMESPACE = /^(?:test|suite):/u;
/** The script whose derivation invokes a corpus member without any step naming that member. */
const CORPUS_DRIVER = "test:tool-corpus";
const CORPUS_QUARANTINE = "tools/tool-test-corpus-quarantine.json";
/**
 * A `pnpm` invocation of a script of THIS package: `pnpm <name>` or `pnpm run <name>`.
 *
 * The optional-`run` group cannot be widened over a flag: `pnpm --dir vendor/pi-koe run test:all` reads as the token
 * `--dir`, which is no script here, so another package's script of the same name is never mistaken for this one.
 */
const SCRIPT_INVOCATION = /\bpnpm\s+(?:run\s+)?([\w:@.-]+)/gu;

/** Why a script in the population does not run in CI, in a closed set - an entry naming anything else is unreasoned. */
export const WIRING_REASONS = Object.freeze(["superseded", "environment", "debt"]);

/**
 * The scripts that do not run because nothing invokes them, each with the measured fact behind it.
 *
 * Every row is a claim about TODAY's tree that a reader can check: the run that covers the script, or the prerequisite
 * that is absent, or the debt nobody has paid. A row whose script disappears or becomes reachable is a finding, so the
 * table cannot outlive the facts it records.
 */
export const EXEMPTIONS = Object.freeze([
  {
    script: "test:all",
    reason: "superseded",
    detail:
      "its two halves run as their own steps: `pnpm test` (ci.yml, the host job) and the three `--filter " +
      "@gamebuddy/dialogue-web test:static|test:artifact|test:mounted` steps that are `test:dialogue-web`'s whole " +
      "command. The aggregate itself has no caller, and `pnpm --dir vendor/pi-koe run test:all` is another package's " +
      "script of the same name",
  },
  {
    script: "test:dialogue-web",
    reason: "superseded",
    detail:
      "its three parts are three ci.yml steps of their own: `pnpm --filter @gamebuddy/dialogue-web test:static`, " +
      "`test:artifact` and `test:mounted`",
  },
  {
    script: "test:stardew-action-candidates",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-action-candidates.test.mjs` in the action-development package, and ci.yml runs " +
      "`pnpm --dir integrations/stardew/action-development action:ci`, whose `src/portfolio.mjs --ci` runs " +
      "`src/run-tests.mjs` over every `tests/*.test.mjs` of that package",
  },
  {
    script: "test:stardew-action-inventory-reconciliation",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-action-inventory-reconciliation.test.mjs` in the action-development package, which " +
      "ci.yml's `action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-action-seam-terminals",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-action-seam-terminals-audit.test.mjs` in the action-development package, which " +
      "ci.yml's `action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-branch-writeset",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-branch-writeset.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-method-resolution",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-method-resolution.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-player-reachable-exits",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-player-reachable-exits.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-reachable-exits-reconciliation",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-reachable-exit-reconciliation.test.mjs` in the action-development package, which " +
      "ci.yml's `action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-remaining-actions",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-remaining-actions-report.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-tile-action-selectors",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-tile-action-selectors.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-uncovered-exit-expansion",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-uncovered-exit-expansion.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-uncovered-exit-table",
    reason: "superseded",
    detail:
      "its file is `tests/stardew-uncovered-exit-table.test.mjs` in the action-development package, which ci.yml's " +
      "`action:ci` step runs through `src/run-tests.mjs`",
  },
  {
    script: "test:stardew-completion-evidence",
    reason: "superseded",
    detail:
      "its file is `host/src/stardew-completion-evidence-coverage.test.ts`, which `host/tsconfig.test.json`'s " +
      "`src/**/*.ts` include compiles into the Host suite that `pnpm test` runs",
  },
  {
    script: "test:stardew:core",
    reason: "superseded",
    detail:
      "ci.yml's stardew-scaffold job runs the same project as its own step, " +
      "`dotnet test integrations/stardew/tests/GameBuddy.Stardew.Core.Tests --no-restore`",
  },
  {
    script: "test:stardew:integration",
    reason: "environment",
    detail:
      "`GameBuddy.Stardew.Integration.Tests` references the Mod project, so the Mod build package demands a licensed game " +
      "folder a hosted checkout has not got; ci.yml runs the same project only where `GAMEBUDDY_STARDEW_GAME_PATH` is set",
  },
  {
    script: "test:stardew:all",
    reason: "environment",
    detail:
      "`tools/test-stardew-all.mjs` builds and runs every Mod test project including the six game-dependent ones, whose " +
      "build registers that refusal by name in `check:csharp-compile`; it also reads `GAMEBUDDY_STARDEW_GAME_DIR`",
  },
  {
    script: "test:stardew-soil-itm-canary",
    reason: "environment",
    detail:
      "its runner says so itself: the five cases read their witnesses out of the gitignored decompiled Stardew tree and " +
      "`node --test` exits 0 when every case skips, so its own runner reports exit 2 (blocked) on a checkout",
  },
  {
    script: "test:stardew-loop-closure-mutation",
    reason: "environment",
    detail:
      "it mutates `check-stardew-loop-closure.mjs` and re-runs the gate, whose population is the gitignored decompiled " +
      "tree: on a checkout with no decompiled source every case skips and the run is a verdict about nothing",
  },
  {
    script: "test:stardew-multi-day-smoke-mutation",
    reason: "environment",
    detail:
      "it writes mutations into the multi-day smoke runner and re-runs it, and that runner drives the real game through " +
      "the native pipe - a hosted runner has neither the game nor the bridge",
  },
  {
    script: "test:sandbox-configs",
    reason: "debt",
    detail:
      "`tools/sandbox/validate-sandbox-configs.py` parses every `.wsb` this project writes and needs nothing but python; " +
      "no step invokes it, so a malformed sandbox configuration is found by the dialog the platform shows instead",
  },
  {
    script: "test:sandbox-verdict",
    reason: "debt",
    detail:
      "`tools/sandbox/prove-verdict-rule.ps1` says in its own header that it runs anywhere - no sandbox, no share, no " +
      "previous run - and no step invokes it",
  },
  {
    script: "test:sandbox-wiring",
    reason: "debt",
    detail:
      "its two python proofs (`prove-recorder-isolates-runs.py`, `prove-driver-gate-paths.py`) need nothing but python, " +
      "and no step invokes either",
  },
  {
    script: "test:stardew-attachment-telemetry",
    reason: "debt",
    detail:
      "`tools/stardew-attachment-telemetry.test.ps1` is a powershell suite the windows runner could run, and no step " +
      "invokes it",
  },
  {
    script: "test:stardew-method-resolution-mutation",
    reason: "debt",
    detail:
      "it mutates `integrations/stardew/action-development/src` and re-runs `tests/stardew-method-resolution.test.mjs`, " +
      "which ci.yml's `action:ci` step runs: the mutation instrument itself has no caller",
  },
  {
    script: "test:stardew-rejected-layer-verdicts-mutation",
    reason: "debt",
    detail:
      "it mutates `stardew-action-inventory-reconciliation.mjs` and re-runs the rejected-layer suite that ci.yml's " +
      "`action:ci` step runs: the mutation instrument itself has no caller",
  },
  {
    script: "test:tavern-presets",
    reason: "debt",
    detail:
      "`tools/validate-tavern-card.mjs` validates every tavern card and world book against the CCv2 schemas and needs " +
      "nothing but node; no step invokes it, and its files are in no test population either, so no other reader sees it",
  },
  {
    script: "test:tools-extras",
    reason: "debt",
    detail:
      "it is the ONLY script naming eight test files - `tools/new-lane-worktree.test.mjs`, `tools/live-program.test.mjs`, " +
      "`tools/live-run/round-verdict.test.mjs`, `tools/live-run/round-verdict.standstill.test.mjs`, " +
      "`tools/stardew-soil-itm-canary-gate.test.mjs`, `gates/product/check-contrast-tokens.test.mjs`, " +
      "`gates/arch/check-publint.test.mjs`, `gates/product/audit-preset-macro-frequency.test.mjs` - so those eight run " +
      "nowhere, which `gates/meta/check-maintained-test-coverage.mjs` already records for three of them as " +
      "`test_file_runner_unreachable`",
  },
  {
    script: "test:voice-protocol",
    reason: "debt",
    detail:
      "`vendor/pi-koe`'s voice-gateway job builds the protocol package and runs pi-koe's own `test` (which compiles " +
      "`dist/**/*.test.js` from `src/`), and `packages/voice-protocol`'s own `node --test --import tsx src/**/*.test.ts` " +
      "is invoked by nothing - so the protocol package's tests run nowhere while its build runs",
  },
  {
    script: "test:action-argument-bound-parity",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:action-deadline-agreement",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:baseline-paths",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:code-duplication",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:description-plan-vocabulary",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:dotnet-target-and-language",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:fact-authority",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:fixture-splices-are-live",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:frontend-turn-gate",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:gameplay-capability-catalog",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:gate-inputs",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:gate-premises",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:hand-written-schema-constants",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:inventory-row-field-rendering",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:manual-field-forwarding",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:model-tool-text-efficiency",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:observation-not-pinned",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:plan-legal-fixpoint",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:planner-guidance-observation-tools",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:release-live-evidence",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:replay-gate-on-history",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stale-line-age",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-automation-cadence",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-crop-row-derivation",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-decision-closure",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-lifecycle-pins",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-native-local-runner-entry",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-observation-consumers",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-receipt-transition-provenance",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-scaffold",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stardew-state-coverage",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:stub-subject-collision",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:surface-journeys",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:tools-host-import-exports",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
  {
    script: "test:vendor-patches-apply",
    reason: "debt",
    detail:
      "every suite file is recorded in tools/tool-test-corpus-quarantine.json; the corpus runner runs nothing for this script until that debt is repaired",
  },
]);

const normalize = (path) => path.replaceAll("\\", "/");

/** The scripts of one command line, by the spellings `SCRIPT_INVOCATION` reads and this package declares. */
function invocationsOf({ command, scripts }) {
  const found = [];
  for (const match of command.matchAll(SCRIPT_INVOCATION)) if (match[1] in scripts) found.push(match[1]);
  return found;
}

/** This tree's `package.json` scripts, or the reason they could not be read. */
export function readScripts(root) {
  let text;
  try {
    text = readFileSync(join(root, "package.json"), "utf8");
  } catch (error) {
    return { error: { reason: "package_json_unreadable", detail: String(error?.message ?? error) } };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: { reason: "package_json_malformed", detail: String(error?.message ?? error) } };
  }
  const scripts = parsed?.scripts;
  if (scripts === null || typeof scripts !== "object" || Array.isArray(scripts))
    return { error: { reason: "package_json_without_scripts", detail: "`scripts` is not an object of command lines" } };
  return { scripts };
}

/**
 * Every workflow step's `run:` body under `root`, as the step scanner reads it, plus what stopped the scanner.
 *
 * `file` and `line` are the `run:` key's own, so a finding and its invoker can be traced to the step that holds it.
 */
export function workflowRuns(root) {
  const directory = join(root, WORKFLOW_DIRECTORY);
  let names;
  try {
    names = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && WORKFLOW_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    return { files: [], runs: [], problems: [{ file: normalize(WORKFLOW_DIRECTORY), ...unreadable(error) }] };
  }
  const runs = [];
  const problems = [];
  for (const name of names) {
    const path = join(directory, name);
    const file = normalize(relative(root, path));
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      problems.push({ file, ...unreadable(error) });
      continue;
    }
    const reading = parseWorkflowSteps({ text });
    for (const problem of reading.problems)
      problems.push({ file, line: problem.line, reason: problem.reason, detail: problem.detail });
    for (const step of reading.steps) {
      const run = step.entries.get("run");
      if (run === undefined) continue;
      runs.push({ file, line: run.line, body: run.body === null ? run.value : run.body.join("\n") });
    }
  }
  return { files: names, runs, problems };
}

const unreadable = (error) => ({ line: 0, reason: "workflow_unreadable", detail: String(error?.message ?? error) });

/**
 * The suite files the corpus runner has quarantined, or a reason the list could not be read.
 *
 * `null` from `readQuarantine` is "no quarantine file in this tree" - the corpus runner would refuse to run without one,
 * so a tree that has none reads as no quarantine rather than as an unreadable list.
 */
export function readQuarantine(root) {
  let text;
  try {
    text = readFileSync(join(root, CORPUS_QUARANTINE), "utf8");
  } catch {
    return { files: new Set() };
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed?.exclusions))
      return { error: { reason: "corpus_quarantine_malformed", detail: "`exclusions` is not a list" } };
    return { files: new Set(parsed.exclusions.map((entry) => entry?.file).filter((file) => typeof file === "string")) };
  } catch (error) {
    return { error: { reason: "corpus_quarantine_malformed", detail: String(error?.message ?? error) } };
  }
}

/**
 * The corpus's contribution: the member names its run invokes, minus the members whose every file is quarantined.
 *
 * The derivation is imported, so a rule the runner learns is a rule this gate learns. A member whose files the corpus
 * skips is not invoked at all, which is why the quarantine is subtracted rather than ignored.
 */
export function corpusReached({ root }) {
  let members;
  try {
    members = corpusMembers({ root }).members;
  } catch (error) {
    return { error: { reason: "corpus_derivation_unreadable", detail: String(error?.message ?? error) } };
  }
  const quarantine = readQuarantine(root);
  if (quarantine.error !== undefined) return { error: quarantine.error };
  const reached = members
    .filter((member) => !member.files.every((file) => quarantine.files.has(file)))
    .map((member) => member.name);
  return { reached, quarantined: quarantine.files.size };
}

/**
 * The whole reachability closure: the steps, the aggregates they reach, and the corpus runner's own derivation.
 *
 * Every entry records the invoker that reached it, because "reachable" without a name is a claim nobody can check.
 */
export function reachableScripts({ scripts, runs, corpus }) {
  const reachable = new Map();
  const queue = [];
  const admit = (name, invoker) => {
    if (reachable.has(name)) return;
    reachable.set(name, invoker);
    queue.push(name);
  };
  for (const run of runs)
    for (const name of invocationsOf({ command: run.body, scripts })) admit(name, `step:${run.file}:${run.line}`);
  while (queue.length > 0) {
    const name = queue.shift();
    for (const target of invocationsOf({ command: scripts[name], scripts })) admit(target, `aggregate:scripts.${name}`);
  }
  if (reachable.has(CORPUS_DRIVER))
    for (const name of corpus) if (!reachable.has(name)) admit(name, `corpus:scripts.${CORPUS_DRIVER}`);
  return reachable;
}

/**
 * What the exemption table says about today's population: the rows that excuse a script, and every row that has stopped
 * describing the tree.
 *
 * A row is an EXCUSE only when its script is in the population and nothing reaches it. A row whose script is gone, or
 * which is reachable now, is a finding: an exemption that outlives its fact is an allow-list.
 */
export function judgeExemptions({ population, reachable, exemptions }) {
  const byName = new Map(population.map((name) => [name, name]));
  const excused = new Map();
  const findings = [];
  const seen = new Set();
  for (const entry of exemptions) {
    const { script, reason, detail } = entry;
    if (seen.has(script)) {
      findings.push({
        code: "test_suite_exemption_duplicated",
        script,
        detail: "listed twice, so `exempted` counts a row that is not there",
      });
      continue;
    }
    seen.add(script);
    if (!WIRING_REASONS.includes(reason) || typeof detail !== "string" || detail.trim() === "") {
      findings.push({
        code: "test_suite_exemption_unreasoned",
        script,
        detail: `reason \`${reason}\` must be one of ${WIRING_REASONS.join("|")}, with a detail naming the fact`,
      });
      continue;
    }
    if (!byName.has(script)) {
      findings.push({
        code: "test_suite_exemption_stale",
        script,
        detail: `no such script in package.json any more - delete the row from EXEMPTIONS`,
      });
      continue;
    }
    if (reachable.has(script)) {
      findings.push({
        code: "test_suite_exemption_redundant",
        script,
        detail: `reachable now via ${reachable.get(script)} - delete the row, the exemption outlived its fact`,
      });
      continue;
    }
    excused.set(script, entry);
  }
  return { excused, findings };
}

/** The command that would reach one script, which is what a finding names. */
const wiringCommand = (script) => `- run: pnpm run ${script}`;

/** The two readings a completed population can end in, so no expression in this file nests a conditional. */
const failedOrPassed = (findings) => (findings.length > 0 ? "failed" : "passed");

/** The process exit status per reading: a blocked reading measured nothing, a failed one found something. */
const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/**
 * The whole reading: the population, the three reachability rules, the exemptions, and every finding.
 *
 * `status` is `blocked` whenever a population could not be read (package.json, the workflows, the corpus derivation),
 * `failed` for an unreachable script or an exemption that has expired, `passed` otherwise. `population` is the number the
 * verdict rests on: zero is a blocked reading, never a pass.
 */
export function auditTestSuiteWiring({ root = REPOSITORY_ROOT, exemptions = EXEMPTIONS, corpus = null } = {}) {
  const read = readScripts(root);
  if (read.error !== undefined)
    return blocked(root, { problems: [{ file: "package.json", ...read.error }], why: "the population cannot be read" });

  const population = Object.keys(read.scripts)
    .filter((name) => TEST_NAMESPACE.test(name))
    .sort();
  if (population.length === 0)
    return blocked(root, {
      population,
      why: "package.json declares no `test:` or `suite:` script, so no suite was measured",
    });
  const workflows = workflowRuns(root);
  const problems = [...workflows.problems];
  const derived = { reached: [], quarantined: 0 };
  // The corpus is a rule of this reading, so its derivation is only taken when the workflow half was readable: a
  // reachability answer built on half a tree is the reading this gate exists to refuse. A caller may pass the reached
  // set instead (`corpus: []` suppresses the rule), which is how the falsifier pins what the rule is doing.
  if (corpus === null && workflows.files.length > 0 && problems.length === 0) {
    const derivation = corpusReached({ root });
    if (derivation.error !== undefined) problems.push({ file: CORPUS_QUARANTINE, ...derivation.error });
    else Object.assign(derived, derivation);
  }
  // A blocked reading reports NO findings: `unreachable` is a claim about a reachability answer this run could not
  // take, and printing thirty of them beside a `workflow_unreadable` line would blame the scripts for the input.
  if (problems.length > 0)
    return blocked(root, {
      population,
      problems,
      workflowFiles: workflows.files.length,
      why: "a reachability input could not be read, so the answer would describe a smaller tree",
    });
  const corpusReachedNames = corpus === null ? derived.reached : corpus;
  const reachable = reachableScripts({ scripts: read.scripts, runs: workflows.runs, corpus: corpusReachedNames });
  const { excused, findings } = judgeExemptions({ population, reachable, exemptions });
  const reachablePopulation = population.filter((name) => reachable.has(name));
  const unreachable = population.filter((name) => !(reachable.has(name) || excused.has(name)));
  for (const name of unreachable)
    findings.push({
      code: "test_suite_unreachable",
      script: name,
      detail:
        `no workflow step, reached aggregate or corpus member invokes it; add \`${wiringCommand(name)}\` to a workflow ` +
        "step, name it from a script a step already runs, or delete it - a suite nobody runs is a suite that rots",
    });

  const reasonCounts = Object.fromEntries(
    WIRING_REASONS.map((reason) => [reason, [...excused.values()].filter((entry) => entry.reason === reason).length]),
  );
  return {
    root,
    status: failedOrPassed(findings),
    population,
    examined: population.length,
    reachable,
    reachablePopulation,
    excused,
    reasonCounts,
    unreachable,
    findings,
    problems,
    workflowFiles: workflows.files.length,
    quarantined: derived.quarantined,
  };
}

/** A reading whose population could not be taken, in the same shape, so no caller needs a second branch. */
function blocked(root, { population = [], problems = [], workflowFiles = 0, why }) {
  return {
    root,
    status: "blocked",
    population,
    examined: population.length,
    reachable: new Map(),
    reachablePopulation: [],
    excused: new Map(),
    reasonCounts: Object.fromEntries(WIRING_REASONS.map((reason) => [reason, 0])),
    unreachable: [],
    findings: [],
    problems,
    workflowFiles,
    quarantined: 0,
    why,
  };
}

/** The `{gate, checks[]}` verdict the conformance suite reads, with the population, so a zero can never read as a pass. */
export function buildReport(reading) {
  const count = (code) => reading.findings.filter((finding) => finding.code === code).length;
  const rule = (code) => ({
    id: code,
    status: count(code) === 0 ? "passed" : "failed",
    detail: `${count(code)} member(s)`,
  });
  return {
    gate: "test-suite-wiring",
    status: reading.status,
    population: reading.examined,
    examined: reading.examined,
    reachable: reading.reachablePopulation.length,
    exempted: reading.excused.size,
    unreachable: reading.unreachable.length,
    exemptReasons: reading.reasonCounts,
    workflowFiles: reading.workflowFiles,
    quarantined: reading.quarantined,
    unreachableScripts: reading.unreachable,
    exemptedScripts: [...reading.excused].map(([script, entry]) => `${script}:${entry.reason}`),
    notMeasured: reading.problems,
    findings: reading.findings.map((finding) => `${finding.code}:${finding.script}`),
    checks: [
      rule("test_suite_unreachable"),
      rule("test_suite_exemption_stale"),
      rule("test_suite_exemption_redundant"),
      rule("test_suite_exemption_unreasoned"),
      rule("test_suite_exemption_duplicated"),
    ],
  };
}

/** The reading as lines, then the verdict line, then the JSON report the conformance suite parses. */
export function report(reading, { out = process.stdout, err = process.stderr } = {}) {
  const { reasonCounts } = reading;
  out.write(
    `test_suite_wiring examined ${reading.examined} script(s) · reachable ${reading.reachablePopulation.length} · ` +
      `exempted ${reading.excused.size} (superseded ${reasonCounts.superseded} / environment ` +
      `${reasonCounts.environment} / debt ${reasonCounts.debt}) · unreachable ${reading.unreachable.length} · ` +
      `${reading.findings.length} finding(s) · workflows ${reading.workflowFiles}\n`,
  );
  // Every excused script by name, not only the counts: a third of this population is excused, and a table a reader has
  // to open the source to audit is a table nobody audits. The `debt` rows carry the fact that would end them.
  for (const entry of reading.excused.values())
    out.write(
      entry.reason === "debt"
        ? `  debt:${entry.script}: ${entry.detail}\n`
        : `  exempt:${entry.script} · ${entry.reason} · ${entry.detail}\n`,
    );
  for (const finding of reading.findings) out.write(`\u2716 ${finding.code}:${finding.script}: ${finding.detail}\n`);
  for (const problem of reading.problems)
    err.write(
      `test_suite_wiring_not_measured:${problem.file}:${problem.line ?? 0}:${problem.reason} ${problem.detail}\n`,
    );
  if (reading.status === "blocked" && reading.examined === 0 && reading.problems.length === 0)
    err.write(
      "test_suite_wiring_blocked:no_test_script: package.json declares no `test:` or `suite:` script, so no suite was " +
        "measured - a zero population agrees with itself and is never a pass\n",
    );
  out.write(`${JSON.stringify(buildReport(reading))}\n`);
  return EXIT_STATUS[reading.status];
}

async function main(argv) {
  return report(auditTestSuiteWiring({ root: rootFromArgv(argv, REPOSITORY_ROOT) }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
