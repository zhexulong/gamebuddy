/**
 * The falsifier suite for `gates/stardew/check-action-surface-parity.mjs`: the matrix between the surfaces an action must
 * cross.
 *
 * TWO KINDS OF PROOF, because the gate's own red proofs are worthless if the suite that replays them cannot fail.
 *
 * History first, replayed out of this repository's own commits into a copy under the OS temporary directory - never
 * synthesized, because a synthetic tree proves only that the gate can be turned red on a defect its author already had in
 * mind. Each authority is taken from the path it lived at IN THAT REVISION (the Host's modules moved under
 * `host/src/extensions/stardew/` long after these commits), resolved by the declaration the gate reads out of it, so the bytes
 * stay historical while the paths stay the ones the reader asks for. These trees are real, and each was found by a human
 * noticing a live run that had already failed:
 *
 * red-proof: history  the pre-0d4ce1b2 tree, where the tool schema and the projector omitted `charge` on `till_soil` and
 *   `water_crop` while the wire required it -> `surface_refuses_what_another_accepts:till_soil:charge:tool-schema:catalog`
 *   and `...:till_soil:charge:tool-args:catalog`
 * red-proof: history  the pre-8c53105e tree, where the catalog carried `sweep_scythe` and no tool mounted it ->
 *   `surface_silently_omits_action:sweep_scythe:tool-schema` and `:tool-args`
 * red-proof: inject  the one tool that reaches `put_item_in_fish_tank` deleted, and separately the read-only tool
 *   `stardew_read_scene` deleted -> `surface_silently_omits_action:put_item_in_fish_tank:plan-grammar` with
 *   `action_has_no_route:put_item_in_fish_tank`, and `surface_silently_omits_action:observe_scene:wire` (one per surface)
 *   with `action_has_no_route:observe_scene` - the declaration each of them KEPT on the tree as it stands
 * red-proof: inject  the grammar's expression filter spelled as a hand-written id test, or the registry's
 *   `EXPRESSION_ONLY_ACTION_IDS` renamed -> `plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:*` and
 *   `plan_grammar_expression_declaration_unreadable`
 * red-proof: inject  a `charge` deleted from a mount's `parameters`, one deleted from its `toArgs`, the `sleep` key
 *   deleted from `EXECUTION_REQUEST_ARGUMENT_RULES`, its arm deleted from the Mod's `ExecutionArgumentProperties`, a
 *   `continue` added beside the grammar's declared filters, a `toArgs` spread, an argument deleted from the frozen
 *   table a mount names, a catalogue row that stops declaring `expectedTargetId` resolved at execution, a wire
 *   rule whose key-set construction the reader does not know, a wire whose every rule is such a rule, and an empty
 *   source tree ->
 *   `surface_refuses_what_another_accepts:till_soil:charge:tool-schema:*`,
 *   `surface_refuses_what_another_accepts:till_soil:charge:tool-args:*`,
 *   `surface_silently_omits_action:sleep:wire`, `surface_silently_omits_action:sleep:mod`,
 *   `plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:*`, `tool_args_unreadable:till_soil`,
 *   `tool_args_declaration_unreadable:<action>:<table>`,
 *   `surface_requires_what_another_calls_optional:water_crop:expectedTargetId:catalog:wire`,
 *   `wire_argument_key_set_unreadable:ride_bus`, `wire_argument_key_sets_none_readable:<n>`,
 *   `surface_refuses_what_another_accepts:harvest_bush:expectedTargetId:tool-args:catalog` and
 *   `tool_args_disagrees_with_declaration:harvest_bush`, and `action_surface_population_empty`
 * red-proof: inject  the plan-surface filter renamed to a predicate this reader does not know, the plan-surface predicate
 *   narrowed to the expression exception, and the same exception handed back as a second early return ->
 *   `plan_surface_delivery_not_measured:plan_surface_filter_unreadable:*` and
 *   `plan_surface_delivery_not_measured:plan_surface_predicate_not_the_one_declaration`
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import {
  CODES,
  checkActionSurfaceParity,
  PATHS,
  readActionSurfaceParity,
  readCatalogSurface,
  readExpressionOnlyIds,
  readModSurface,
  readToolSurface,
  readWireSurface,
} from "./check-action-surface-parity.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const real = (path) => readFileSync(resolve(REPOSITORY_ROOT, path), "utf8");
const realCatalog = () => JSON.parse(real(PATHS.catalog));
const sources = () => ({
  catalog: realCatalog(),
  wire: real(PATHS.wire),
  planGrammar: real(PATHS.planGrammar),
  planAtomicBuilder: real(PATHS.planAtomicBuilder),
  // The admission sets the grammar imports: `PLAN_ACTION_LIFECYCLES` is declared in the kernel now, and a fixture that
  // omits it leaves the grammar unreadable - which is `blocked`, so every `failed` expectation below would grade the
  // wrong verdict.
  planLifecycles: real(PATHS.planLifecycles),
  toolSchema: real(PATHS.toolSchema),
  mod: real(PATHS.mod),
  argumentDeclarations: real(PATHS.actionRegistry),
  planSurfaceComposition: real(PATHS.planSurfaceComposition),
  planSurfaceFilter: real(PATHS.planSurfaceFilter),
  // THE PREDICATE'S OWN FILE. It moved out of the action registry in the kernel game-seam refactor, and the gate reads it from
  // here now - a fixture that omits it makes the delivery unmeasurable, which is `blocked`, not agreement.
  planSurfacePredicate: real(PATHS.planSurfacePredicate),
});

/** A named assertion: a matrix finding has to be a whole line, and a near miss is worth reading. */
function assertFinding(report, pattern) {
  const found = report.findings.filter((finding) => pattern.test(finding));
  assert.ok(found.length > 0, `expected ${String(pattern)}; findings were:\n${report.findings.join("\n") || "(none)"}`);
  return found;
}

/**
 * `source` with ONE tool mount removed, the way a hand edit removes it: from the `tools.push(` line that opens the mount
 * holding `anchor` to the `);` that closes it. `anchor` is text inside the mount (a tool name, an action id), never a line
 * number, so the injection survives the mount moving.
 *
 * Both mount shapes in `game-tools.ts` are a `tools.push(` around either `makeGameActionTool({...})` or `defineTool({...})`,
 * and neither is a bare `{` block, which is what this helper used to cut at.
 */
function withoutToolMount(source, anchor) {
  const at = source.indexOf(anchor);
  assert.ok(at > 0, `no mount carries ${anchor}`);
  const start = source.lastIndexOf("\n  tools.push(", at);
  const close = "\n  );\n";
  const end = source.indexOf(close, at);
  assert.ok(start > 0 && end > at, `the mount carrying ${anchor} is not a tools.push block of its own`);
  return source.slice(0, start + 1) + source.slice(end + close.length);
}

// ---------------------------------------------------------------------------
// The reading itself: every authority contributes a population, and none of
// them is reported as unreadable. A zero here is not a pass - it is the
// matrix having quietly lost a surface.
// ---------------------------------------------------------------------------

test("every authority of the real tree is read, and the catalog is the denominator", () => {
  const report = readActionSurfaceParity();
  assert.deepEqual(report.blocked, []);
  assert.equal(report.surfaces, 6);
  assert.equal(
    report.populations.catalog,
    report.examined,
    "the catalog is the population every surface is crossed with",
  );
  // The catalog carries two kinds: the read-only actions reach none of the five execution surfaces, and every execution
  // action reaches all five. The plan vocabulary is that set minus the grammar's own declared exclusions, so a promotion
  // or a new expression action moves both numbers together instead of leaving a pinned count behind.
  const catalogSurface = readCatalogSurface(realCatalog());
  const execution = [...catalogSurface.actions.values()].filter((entry) => entry.kind === "execution").length;
  assert.ok(execution > 0 && execution < report.examined, `${execution} execution action(s) of ${report.examined}`);
  assert.equal(report.populations.wire, execution);
  assert.equal(report.populations.mod, execution);
  assert.equal(report.populations["tool-schema"], execution);
  assert.equal(report.populations["tool-args"], execution);
  assert.equal(
    report.populations["plan-grammar"],
    execution -
      report.grammar.omittedForLifecycle.length -
      report.grammar.omittedForExpression.length -
      report.grammar.omittedForDeclaration.length -
      report.grammar.omittedForArgumentType.length,
    "the plan vocabulary is every execution action minus the grammar's own declared exclusions",
  );
  // Every action the catalog publishes has a route, and none has none: the experimental ones through the tool
  // `keepsOwnToolOnPlanSurface` keeps, the read-only ones through their hand-written read tools.
  assert.equal(report.routes.reachable, report.examined);
  assert.deepEqual(report.routes.unreachable, []);
  assert.ok(report.pairs > 100, `pairs checked ${report.pairs} does not describe an argument matrix`);
});

test("an action whose row declares no argument carries NO argument and is not reported as omitted", () => {
  const catalog = readCatalogSurface(realCatalog());
  const mod = readModSurface(real(PATHS.mod), catalog);
  assert.deepEqual(mod.problems, []);
  assert.deepEqual([...(mod.actions.get("sleep") ?? new Set(["unreadable"]))], []);
  assert.ok(catalog.actions.has("sleep"));
});

// ---------------------------------------------------------------------------
// The route: what makes an omission a declaration instead of an action that
// disappeared. Both are read from the authorities, neither from a list here.
// ---------------------------------------------------------------------------

test("a route is read for BOTH mount shapes, and the read-only actions have theirs", () => {
  const surface = readToolSurface(
    real(PATHS.toolSchema),
    readCatalogSurface(realCatalog()),
    real(PATHS.actionRegistry),
  );
  assert.deepEqual(surface.problems, []);
  // The hand-written read tools are not `makeGameActionTool` mounts; they name their action inside `execute`.
  assert.equal(surface.routes.get("observe_scene"), "stardew_read_scene");
  assert.equal(surface.routes.get("inspect_world_map"), "stardew_inspect_world_map");
  assert.equal(surface.routes.get("find_destination"), "stardew_find_destination");
  // The per-action mounts are labelled by the name member the mount writes.
  assert.ok(
    surface.routes.get("sweep_scythe")?.startsWith("STARDEW_ACTION_TOOL_NAMES"),
    surface.routes.get("sweep_scythe"),
  );
  assert.ok(surface.routes.get("till_soil")?.startsWith("STARDEW_ACTION_TOOL_NAMES"), surface.routes.get("till_soil"));
});

test("every plan omission is the declaration the registry and the grammar publish, and it names a route", () => {
  const report = readActionSurfaceParity();
  const catalogSurface = readCatalogSurface(realCatalog());
  const expressionOnly = readExpressionOnlyIds(real(PATHS.actionRegistry));
  assert.ok(expressionOnly !== null, `${PATHS.actionRegistry} must publish EXPRESSION_ONLY_ACTION_IDS`);
  assert.deepEqual([...report.grammar.expressionOnly].sort(), [...expressionOnly].sort());
  assert.deepEqual(
    [...report.grammar.omittedForExpression].sort(),
    [...expressionOnly].sort(),
    "an action the registry declares expression-only is exactly one the plan vocabulary omits for it",
  );
  // Cross-checked from the catalog, the other authority: the lifecycle omissions are the execution actions whose
  // published lifecycle the grammar does not admit, minus the expression ones the earlier filter already took.
  const lifecycleOmitted = [...catalogSurface.actions]
    .filter(
      ([actionId, entry]) =>
        entry.kind === "execution" &&
        !report.grammar.lifecycles.includes(entry.lifecycle) &&
        !expressionOnly.includes(actionId),
    )
    .map(([actionId]) => actionId)
    .sort();
  assert.deepEqual([...report.grammar.omittedForLifecycle].sort(), lifecycleOmitted);
  // The pair that makes each of them a declaration rather than a lost capability: a reason AND a route, printed.
  for (const actionId of [...expressionOnly, ...lifecycleOmitted]) {
    const entry = report.omittedWithRoute.find((candidate) => candidate.actionId === actionId);
    assert.ok(entry !== undefined, `${actionId} is omitted from a surface with no route line`);
    assert.ok(entry.surfaces.includes("plan-grammar"), `${actionId} was not omitted from the plan surface`);
    assert.ok(
      entry.declarations.includes("expression-only") || entry.declarations.includes("plan-grammar-lifecycle"),
      `${actionId} is declared ${entry.declarations.join("/")}`,
    );
    assert.ok(entry.route !== null && entry.route !== undefined, `${actionId} is declared with no route named`);
  }
});

test("the live Game surface delivers a fifth of the tools the adapter builds, and the gate says which", () => {
  const report = readActionSurfaceParity();
  // Built and delivered are different facts. The composition declares `planActionSurface` and mounts one tool per action
  // the PLAN cannot carry, so a green argument face over the built set is a claim about the adapter and not about what the
  // model is handed; the run prints both, and the route an omitted action needs is read from the delivery.
  assert.equal(report.delivery.measured, true);
  assert.equal(report.delivery.declared, true);
  assert.equal(report.delivery.built, report.populations["tool-schema"]);
  assert.equal(
    report.delivery.delivered,
    report.delivery.expressionKept + report.delivery.keptBecauseNotCarried,
    "the delivered tools are the expression ones plus the ones the plan cannot carry",
  );
  assert.equal(
    report.delivery.expressionKept,
    report.grammar.omittedForExpression.length,
    "every expression-only action keeps its own tool on a plan surface",
  );
  assert.equal(
    report.delivery.keptBecauseNotCarried,
    report.grammar.omittedForLifecycle.length +
      report.grammar.omittedForDeclaration.length +
      report.grammar.omittedForArgumentType.length,
    "every other action the plan cannot carry keeps its own tool too",
  );
  assert.deepEqual(report.delivery.droppedWithNoPlanRow, [], "no built action tool is dropped without a plan row");
  assert.equal(
    report.delivery.notApplicable.length,
    report.populations["plan-grammar"],
    "the tool faces that do not exist on the plan surface are the actions the plan carries",
  );
});

// ---------------------------------------------------------------------------
// Red proofs. Two of them are real history, replayed from this repository's
// own commits into a copy outside it; the rest inject the violation the gate
// exists for into the real declarations.
// ---------------------------------------------------------------------------

const treeCache = new Map();
const gitText = (args) =>
  execFileSync("git", args, { cwd: REPOSITORY_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");

/**
 * The authorities a historical tree is made of: the path the gate reads, and the DECLARATION that identifies it.
 *
 * The marker is not a path mapping - it is the same declaration the gate reads out of the file (`PLAN_ACTION_LIFECYCLES`,
 * `EXECUTION_REQUEST_ARGUMENT_RULES`), so a module that moved is followed by asking the revision's own tree which file
 * declares what this reader needs. A marker that matches no file, or more than one, makes the authority unreadable - and
 * the tree says so rather than resolving it by hand.
 */
const HISTORICAL_AUTHORITIES = Object.freeze([
  ["catalog", PATHS.catalog, '"actionId"'],
  ["wire", PATHS.wire, "EXECUTION_REQUEST_ARGUMENT_RULES"],
  ["planGrammar", PATHS.planGrammar, "planActionsFromRegistrations"],
  ["planAtomicBuilder", PATHS.planAtomicBuilder, "function planActionsWithAtomicBuilder"],
  ["planLifecycles", PATHS.planLifecycles, "const PLAN_ACTION_LIFECYCLES"],
  ["toolSchema", PATHS.toolSchema, "createStardewActionTools"],
  ["mod", PATHS.mod, "ExecutionArgumentProperties"],
  ["argumentDeclarations", PATHS.actionRegistry, "STARDEW_ACTION_ADAPTERS"],
  ["planSurfaceComposition", PATHS.planSurfaceComposition, "planActionSurface"],
  ["planSurfaceFilter", PATHS.planSurfaceFilter, "const actionToolsToMount"],
  ["planSurfacePredicate", PATHS.planSurfacePredicate, "function keepsOwnToolOnPlanSurface("],
]);

/** The files one revision's tree carries, cached: `git show <rev>:<path>` per candidate would be a walk of the tree. */
const revisionFiles = new Map();
function filesInTree(revision) {
  if (!revisionFiles.has(revision))
    revisionFiles.set(
      revision,
      gitText(["ls-tree", "-r", "--name-only", revision])
        .split("\n")
        .filter((path) => path.length > 0),
    );
  return revisionFiles.get(revision);
}

/** The files of one revision whose text carries `marker`, found by the revision's own grep rather than by a guess. */
const declaringFiles = new Map();
function filesDeclaring(revision, marker) {
  const key = `${revision}\u0000${marker}`;
  if (!declaringFiles.has(key)) {
    let listing = "";
    try {
      listing = gitText(["grep", "-l", "--fixed-strings", marker, revision]);
    } catch {
      listing = "";
    }
    declaringFiles.set(
      key,
      listing
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => line.slice(revision.length + 1)),
    );
  }
  return declaringFiles.get(key);
}

/**
 * Where one authority lived at `revision`: its current path when the file is still there, else the one file that declares
 * it. Null when the revision has no such declaration - `plan-surface.ts` did not exist before `58ca1f73`, and the filter
 * that revision wrote never consulted it.
 */
function historicalSource(revision, path, marker) {
  try {
    return { path, text: gitText(["show", `${revision}:${path}`]) };
  } catch {
    const sameName = filesInTree(revision).filter((candidate) => candidate.endsWith(`/${path.split("/").at(-1)}`));
    const declaring = sameName.filter((candidate) => filesDeclaring(revision, marker).includes(candidate));
    const candidates = declaring.length > 0 ? declaring : filesDeclaring(revision, marker);
    if (candidates.length !== 1) return null;
    return { path: candidates[0], text: gitText(["show", `${revision}:${candidates[0]}`]) };
  }
}

/** A committed tree's authorities, written under the OS temporary directory - never inside the repository. */
function historicalTree(revision) {
  if (!treeCache.has(revision)) {
    let unavailable = null;
    try {
      execFileSync("git", ["rev-parse", "--verify", `${revision}^{commit}`], {
        cwd: REPOSITORY_ROOT,
        stdio: "ignore",
      });
    } catch {
      unavailable = `${revision} is not in this clone`;
    }
    if (unavailable === null) {
      const root = mkdtempSync(join(tmpdir(), "action-surface-parity-"));
      const absent = [];
      for (const [key, path, marker] of HISTORICAL_AUTHORITIES) {
        const found = historicalSource(revision, path, marker);
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        // An authority the revision does not declare is written EMPTY, never invented and never skipped: the gate reads
        // the file it asks for, and a reader that consults this one on that revision then says so by name instead of
        // passing over an absent path.
        writeFileSync(target, found === null ? "" : found.text);
        if (found === null) absent.push(`${key}:${marker}`);
      }
      treeCache.set(revision, { root, absent });
    } else treeCache.set(revision, { unavailable });
  }
  return treeCache.get(revision);
}

after(() => {
  for (const entry of treeCache.values()) if (entry.root !== undefined) entry.root = null;
});

test("red proof (history, pre-58ca1f73): the plan surface kept no action tool, so seven actions had no route", (t) => {
  const tree = historicalTree("58ca1f73~1");
  if (tree.unavailable !== undefined) {
    t.skip(`not measured: ${tree.unavailable}`);
    return;
  }
  const report = readActionSurfaceParity({ root: tree.root });
  // The filter then read `actionId === null || isExpressionOnlyAction(actionId)`: only non-action tools and the two
  // expression ones survived. `round54`'s seven experimental actions were built, advertised and reachable by nothing,
  // and the tree as it stands called every one of them an explained omission. The predicate `keepsOwnToolOnPlanSurface`
  // did not exist yet (it is introduced BY 58ca1f73), so that authority is empty on this tree and the filter shape above
  // never consults it.
  assert.ok(tree.absent.includes(`planSurfacePredicate:function keepsOwnToolOnPlanSurface(`), tree.absent.join("\n"));
  assert.equal(report.delivery.measured, true);
  assert.equal(report.delivery.expressionKept, report.grammar.omittedForExpression.length);
  assert.equal(report.delivery.keptBecauseNotCarried, 0);
  assert.deepEqual(report.delivery.droppedWithNoPlanRow.sort(), [...report.grammar.omittedForLifecycle].sort());
  assert.ok(report.grammar.omittedForLifecycle.length > 0, "this tree is only a proof while the plan drops something");
  for (const actionId of report.grammar.omittedForLifecycle) {
    assertFinding(report, new RegExp(`^action_has_no_route:${actionId}$`, "u"));
    assertFinding(report, new RegExp(`^surface_silently_omits_action:${actionId}:plan-grammar$`, "u"));
  }
});

test("red proof (inject): a plan-surface filter this reader cannot classify is a FINDING, never a silent pass", () => {
  const read = sources();
  const before = read.planSurfaceFilter;
  // The whole call, not the bare name: this file's PROSE names the predicate too, and a comment that quoted it with a
  // parenthesis would absorb the replace and leave the code this test means to break untouched.
  read.planSurfaceFilter = read.planSurfaceFilter.replace(
    "keepsOwnToolOnPlanSurface(integrationModule?.actionIdForToolName(tool.name) ?? null, planActionIds)",
    "someLaterPredicate(integrationModule?.actionIdForToolName(tool.name) ?? null, planActionIds)",
  );
  assert.notEqual(read.planSurfaceFilter, before, "the injection must have rewritten the filter that runs");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.delivery.measured, false);
  assert.equal(report.status, "failed", "a delivery this gate could not measure must not pass as agreement");
  assertFinding(report, new RegExp(`^${CODES.notMeasured}:plan_surface_filter_unreadable`, "u"));
});

test("red proof (inject): a predicate that stops being the ONE live declaration is a FINDING, never a guess", () => {
  // The rule has one home (`host/src/action-policy/plan-surface.ts`) and one declaration: the plan vocabulary alone. Both
  // ways of putting a second authority back are proofs here - the predicate narrowed to the expression exception alone
  // (the shape the plan surface had before `58ca1f73`, which left seven actions with no route), and that exception
  // returned early beside the live rule.
  const narrowed = sources();
  narrowed.planSurfacePredicate = narrowed.planSurfacePredicate.replace(
    "return !planActionIds.has(actionId);",
    "return isExpressionOnlyAction(actionId);",
  );
  assert.notEqual(
    narrowed.planSurfacePredicate,
    sources().planSurfacePredicate,
    "the narrowing must have rewritten it",
  );
  const narrowedReport = checkActionSurfaceParity(narrowed);
  assert.equal(narrowedReport.delivery.measured, false);
  assert.equal(narrowedReport.status, "failed");
  assertFinding(
    narrowedReport,
    new RegExp(`^${CODES.notMeasured}:plan_surface_predicate_not_the_one_declaration$`, "u"),
  );

  const secondDeclaration = sources();
  secondDeclaration.planSurfacePredicate = secondDeclaration.planSurfacePredicate.replace(
    "  if (actionId === null) return true;",
    "  if (actionId === null) return true;\n  if (isExpressionOnlyAction(actionId)) return true;",
  );
  const secondReport = checkActionSurfaceParity(secondDeclaration);
  assert.equal(secondReport.delivery.measured, false);
  assert.equal(secondReport.status, "failed");
  assertFinding(secondReport, new RegExp(`^${CODES.notMeasured}:plan_surface_predicate_not_the_one_declaration$`, "u"));
});

test("red proof (history, pre-0d4ce1b2): the wire required `charge` and the tool surface did not offer it", (t) => {
  const tree = historicalTree("0d4ce1b2~1");
  if (tree.unavailable !== undefined) {
    t.skip(`not measured: ${tree.unavailable}`);
    return;
  }
  const report = readActionSurfaceParity({ root: tree.root });
  assert.notEqual(report.status, "passed", "the historical tree this proof replays is not a clean matrix");
  // Both refusals are named: the schema the model is handed, and the projector that builds the wire args.
  assertFinding(report, new RegExp(`^${CODES.refuses}:till_soil:charge:tool-schema:[a-z-]+$`, "u"));
  assertFinding(report, new RegExp(`^${CODES.refuses}:till_soil:charge:tool-args:[a-z-]+$`, "u"));
  assertFinding(report, new RegExp(`^${CODES.refuses}:water_crop:charge:tool-schema:[a-z-]+$`, "u"));
});

test("red proof (history, pre-8c53105e): the catalog carried `sweep_scythe` and no tool mounted it", (t) => {
  const tree = historicalTree("8c53105e~1");
  if (tree.unavailable !== undefined) {
    t.skip(`not measured: ${tree.unavailable}`);
    return;
  }
  const report = readActionSurfaceParity({ root: tree.root });
  assert.notEqual(report.status, "passed", "the historical tree this proof replays is not a clean matrix");
  assertFinding(report, /^surface_silently_omits_action:sweep_scythe:tool-schema$/u);
  assertFinding(report, /^surface_silently_omits_action:sweep_scythe:tool-args$/u);
});

test("red proof (inject): an argument deleted from the mount's parameters is the schema refusing it", () => {
  const read = sources();
  const before = read.toolSchema;
  read.toolSchema = read.toolSchema.replace('charge: declaredIntegerArgument("till_soil", "charge"),\n', "");
  assert.notEqual(read.toolSchema, before, "the argument must have left the mount's parameters");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "failed");
  assertFinding(report, new RegExp(`^${CODES.refuses}:till_soil:charge:tool-schema:[a-z-]+$`, "u"));
});

test("red proof (inject): an argument the schema declares and `toArgs` drops is an intent thrown away", () => {
  const read = sources();
  const before = read.toolSchema;
  read.toolSchema = read.toolSchema.replace(
    "toArgs: (params) => ({ x: params.x, y: params.y, charge: params.charge }),",
    "toArgs: (params) => ({ x: params.x, y: params.y }),",
  );
  assert.notEqual(read.toolSchema, before, "the projector must have stopped forwarding the argument");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "failed");
  assertFinding(report, new RegExp(`^${CODES.refuses}:till_soil:charge:tool-args:[a-z-]+$`, "u"));
});

test("red proof (inject): an action deleted from the wire declaration is a surface that omits it", () => {
  const read = sources();
  read.wire = read.wire.replace(`  sleep: [exactArgs([], "invalid_args")],\n`, "");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "failed");
  assertFinding(report, /^surface_silently_omits_action:sleep:wire$/u);
});

// ---------------------------------------------------------------------------
// The wire's key set is REQUIRED ∪ OPTIONAL. `8264f967` let the five tile-addressed
// actions leave `expectedTargetId` to the executor; the reader looked for the
// literal `exactArgs(` call whose one argument is the list, found no set, and
// blocked fourteen actions. The block was right and the reading was wrong.
// ---------------------------------------------------------------------------

test("the wire's key set is required ∪ optional, so the actions that leave their identity to the executor read", () => {
  const surface = readWireSurface(real(PATHS.wire));
  assert.deepEqual(surface.problems, []);
  assert.equal(surface.keysets.unreadable, 0, surface.problems.join("\n"));
  assert.equal(surface.keysets.readable, surface.keysets.examined, "every rule in the declaration resolves to a set");
  // The population is the wire's OWN statement of an omission, not a list here: every rule that lets a name be left out
  // must still read a key set that carries it, or the reader lost the tile when it read the optional half.
  // `pickup_forage` is not among them because the Mod retired it into `pickup_item` (`2a3450562`); the incident's other
  // four remain, and are named below.
  const optional = [...surface.optional.keys()].sort();
  assert.ok(optional.length > 0, "no row declares an omission, so this test examined nothing");
  for (const actionId of optional) {
    const names = surface.actions.get(actionId);
    assert.ok(names !== undefined, `${actionId}: its row declares an omission but no key set was read`);
    for (const name of surface.optional.get(actionId))
      assert.ok(names.has(name), `${actionId}: ${name} is optional but absent from its key set`);
  }
  // The four the incident blocked on: the tile, the pair and the exemplar are all still pinned, and the identity is a
  // name the row says the body mints. `harvest_crop` also lets `expectedQualifiedItemId` be resolved, which is the wire
  // being more permissive than the one-name shape this test used to pin.
  for (const actionId of ["pickup_item", "water_crop", "harvest_crop", "plant_seed"]) {
    assert.ok(
      surface.optional.get(actionId)?.has("expectedTargetId") === true,
      `${actionId} no longer leaves its identity to the executor`,
    );
  }
  assert.deepEqual([...(surface.optional.get("water_crop") ?? [])], ["expectedTargetId"], "water_crop optional half");
  assert.deepEqual([...(surface.actions.get("water_crop") ?? [])].sort(), ["charge", "expectedTargetId", "x", "y"]);
  assert.deepEqual([...(surface.actions.get("plant_seed") ?? [])].sort(), [
    "expectedQualifiedItemId",
    "expectedTargetId",
    "slot",
    "x",
    "y",
  ]);
  // A row that pins every name it carries declares no omission, and is not reported as one.
  assert.equal(surface.optional.has("till_soil"), false);
});

test("red proof (inject): a surface that still requires an argument the wire lets be omitted is named", () => {
  const read = sources();
  // The permission the wire states is the catalogue's own flag (`resolvedAtExecution`), which the Mod's parser reads. A
  // descriptor that stops declaring it while the wire goes on admitting the omission is one of the two permissions being
  // false - and the wire's permission is the one that reaches the game.
  const water = read.catalog.actions.find((action) => action.actionId === "water_crop");
  delete water.argumentSchema.expectedTargetId.resolvedAtExecution;
  const report = checkActionSurfaceParity(read);
  // The verdict is `blocked` the moment ANY authority is unreadable, so the proof here is the finding by name. What the
  // assertion pins is that this disagreement can never pass: a reader that compared only which names exist would call
  // these two surfaces agreed.
  assert.notEqual(report.status, "passed", "a requiredness disagreement is never green");
  assertFinding(report, /^surface_requires_what_another_calls_optional:water_crop:expectedTargetId:catalog:wire$/u);
  assert.equal(report.wireKeysets.disagreeing, 1, "one cell disagrees, and the count says so");
  // The key sets themselves still agree, which is the point: this defect is invisible to a reader that only compares
  // which names exist.
  assert.equal(report.wireKeysets.readable, report.wireKeysets.examined);
});

test("red proof (inject): a wire rule whose key-set construction this reader does not know still BLOCKS", () => {
  const read = sources();
  read.wire = read.wire.replace(
    `  ride_bus: [exactArgs([], "invalid_args")],\n`,
    `  ride_bus: [exactArgsOfBuiltList("invalid_args")],\n`,
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(report.blocked.includes("wire_argument_key_set_unreadable:ride_bus"), report.blocked.join("\n"));
  assert.equal(report.wireKeysets.unreadable, 1);
});

test("red proof (inject): a wire whose every rule this reader cannot resolve is BLOCKED, never green", () => {
  const read = sources();
  read.wire = read.wire.replace(
    /export const EXECUTION_REQUEST_ARGUMENT_RULES = Object\.freeze\(\{[\s\S]*?\n\} satisfies Record</u,
    "export const EXECUTION_REQUEST_ARGUMENT_RULES = Object.freeze({\n  ride_bus: [exactArgsByNumber(3)],\n} satisfies Record<",
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.equal(report.wireKeysets.readable, 0);
  assert.ok(report.wireKeysets.unreadable > 0);
  assert.ok(
    report.blocked.includes(`wire_argument_key_sets_none_readable:${report.wireKeysets.examined}`),
    report.blocked.join("\n"),
  );
});

test("an exclusion the grammar names by CONSTANT is read, and the property replaces the count", () => {
  const report = readActionSurfaceParity();
  // `equip_tool` is out of the plan vocabulary because `EQUIP_TOOL_ACTION_ID` says so, not because a list here says
  // three exclusions exist: the action leaves the population, and the reason it left is the declaration that removed it.
  assert.deepEqual(report.grammar.excluded, ["equip_tool"]);
  assert.deepEqual(report.grammar.excludedDeclarations, { equip_tool: "EQUIP_TOOL_ACTION_ID" });
  assert.deepEqual(report.grammar.omittedForDeclaration, ["equip_tool"]);
  const entry = report.omittedWithRoute.find((candidate) => candidate.actionId === "equip_tool");
  assert.ok(entry !== undefined, "a declared exclusion nobody wrote down an omission for");
  assert.deepEqual(entry.declarations, ["plan-grammar-declared-exclusion:EQUIP_TOOL_ACTION_ID"]);
  assert.deepEqual(entry.surfaces, ["plan-grammar"]);
  assert.ok(entry.route !== null, "a declared exclusion with no route would be the action disappearing");
  assert.equal(report.routes.reachable, report.examined);
});

test("red proof (inject): a FIFTH exclusion spelled as a literal is unattributable, even beside the declared one", () => {
  const read = sources();
  // The shape a maintained vocabulary takes: the declared exclusion keeps its constant and a second one is written past
  // it. A reader that accepts a line because it CONTAINS a known constant passes this, which is how a count dies - one
  // plausible extension at a time.
  read.planAtomicBuilder = read.planAtomicBuilder.replace(
    "    const action = buildAction(registration);",
    '    if (registration.actionId === "sweep_scythe") continue;\n    const action = buildAction(registration);',
  );
  const report = checkActionSurfaceParity(read);
  const reported = [...report.blocked, ...report.findings];
  assert.ok(
    reported.some((entry) => entry.startsWith("plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:")),
    reported.join("\n"),
  );
  assert.notEqual(report.status, "passed");
});

test("red proof (inject): a Mod reader that stops deriving from the row BLOCKS, never reads as agreement", () => {
  // The surface is the catalogue's execution rows. What can go wrong is therefore not "the switch forgot an action" but
  // "the derivation stopped being a derivation": a projection that no longer names the catalogue, the execution filter,
  // or the descriptor's own `.Arguments` is a vocabulary this reader cannot see, and it blocks by name.
  const withBody = (body) => {
    const source = sources().mod;
    const at = source.indexOf("public static string[]? ExecutionArgumentProperties(");
    const end = source.indexOf(";", at);
    assert.ok(at > 0 && end > at, "the Mod reader must still be an expression-bodied member to be replaced here");
    return source.slice(0, at) + `${body};` + source.slice(end + 1);
  };

  const copied = sources();
  copied.mod = withBody("public static string[]? ExecutionArgumentProperties(string? action) => null");
  assert.notEqual(copied.mod, sources().mod, "the injection must have rewritten the reader");
  const copiedReport = checkActionSurfaceParity(copied);
  assert.notEqual(copiedReport.status, "passed", copiedReport.status);
  for (const required of ["FarmhandActionCatalog.Registrations", "FarmhandOperationKind.Execution", ".Arguments"])
    assert.ok(
      copiedReport.blocked.some((entry) => entry.includes(`mod_argument_properties_not_catalog_derived:${required}`)),
      `expected the ${required} dependency to be named; blocked were:\n${copiedReport.blocked.join("\n")}`,
    );

  // A body this reader cannot reduce to one expression is the other way the reading stops being a reading.
  const statements = sources();
  statements.mod = withBody(
    "public static string[]? ExecutionArgumentProperties(string? action) { return FarmhandActionCatalog.Registrations.Select(row => row.Descriptor?.Arguments).FirstOrDefault(); }",
  );
  const statementsReport = checkActionSurfaceParity(statements);
  assert.notEqual(statementsReport.status, "passed", statementsReport.status);
  assert.ok(
    statementsReport.blocked.some((entry) => entry.includes("mod_argument_properties_multi_statement")),
    statementsReport.blocked.join("\n"),
  );
});

test("red proof (inject): a skip the grammar adds beside its two declared filters BLOCKS the vocabulary reading", () => {
  const read = sources();
  // A hand-written skip inside the derivation: the shape a maintained vocabulary takes, and the one the lifecycle rule
  // exists to refuse. This gate cannot enumerate an arbitrary condition, so the honest verdict is blocked - not a green
  // matrix over the actions the skip removed. Changing `PLAN_ACTION_LIFECYCLES` instead is a DECLARATION and stays green.
  read.planAtomicBuilder = read.planAtomicBuilder.replace(
    "    const action = buildAction(registration);",
    '    if (registration.actionId === "move_to_tile") continue;\n    const action = buildAction(registration);',
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.some((entry) => entry.startsWith("plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:")),
    report.blocked.join("\n"),
  );
});

test("red proof (inject): a plan-surface declaration whose route is gone is the action disappearing", () => {
  const read = sources();
  // The tool that reaches this action is the descriptor-derived mount, and the loop mounts exactly the ids this table
  // publishes: the id deleted is the mount gone. The action keeps its `plan-grammar-lifecycle` reason and loses its only
  // way to be carried out, so the reason stops being an excuse - which is what `keepsOwnToolOnPlanSurface` prevents and
  // what nothing checked until the route was read.
  const before = read.argumentDeclarations;
  // Anchored on the table's own neighbourhood, not on the bare id line: `put_item_in_fish_tank` is also an adapter entry,
  // indented two spaces deeper, and the bare line matched that one first - the loop kept mounting the tool.
  read.argumentDeclarations = read.argumentDeclarations.replace(
    '  "put_item_in_fish_tank",\n  "place_item_on_pedestal",',
    '  "place_item_on_pedestal",',
  );
  assert.notEqual(read.argumentDeclarations, before, "the id must have left the descriptor-derived table");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "failed");
  assertFinding(report, /^surface_silently_omits_action:put_item_in_fish_tank:plan-grammar$/u);
  assertFinding(report, /^action_has_no_route:put_item_in_fish_tank$/u);
  assert.deepEqual(report.routes.unreachable, ["put_item_in_fish_tank"]);
  assert.ok(
    !report.omittedWithRoute.some((entry) => entry.actionId === "put_item_in_fish_tank"),
    "a declaration with no route is not an omission a route explains",
  );
});

test("red proof (inject): a read-only action that loses its read tool is named on every surface it is absent from", () => {
  const read = sources();
  // `read_only` is the declaration for five surfaces at once, so its route has to hold for it to be any excuse at all.
  const before = read.toolSchema;
  read.toolSchema = withoutToolMount(read.toolSchema, 'name: "stardew_read_scene"');
  assert.notEqual(read.toolSchema, before, "the mount must have been removed");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "failed");
  assert.deepEqual(report.routes.unreachable, ["observe_scene"]);
  assertFinding(report, /^action_has_no_route:observe_scene$/u);
  assertFinding(report, /^surface_silently_omits_action:observe_scene:wire$/u);
  assertFinding(report, /^surface_silently_omits_action:observe_scene:plan-grammar$/u);
});

test("red proof (inject): the expression filter spelled as ids by hand BLOCKS the vocabulary reading", () => {
  const read = sources();
  read.planAtomicBuilder = read.planAtomicBuilder.replace(
    "    if (isExpressionOnlyAction(registration.actionId) && !atomic) continue;\n",
    '    if (registration.actionId === "express_emote" || registration.actionId === "face_direction") continue;\n',
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.some((entry) => entry.startsWith("plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:")),
    report.blocked.join("\n"),
  );
});

test("red proof (inject): a missing expression declaration BLOCKS instead of reading as `no action is expression`", () => {
  const read = sources();
  read.argumentDeclarations = read.argumentDeclarations.replace(
    "EXPRESSION_ONLY_ACTION_IDS = Object.freeze([",
    "EXPRESSION_ONLY_ACTION_IDS_RENAMED = Object.freeze([",
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.some((entry) => entry.startsWith("plan_grammar_expression_declaration_unreadable")),
    report.blocked.join("\n"),
  );
});

test("red proof (inject): a surface this reader cannot enumerate is BLOCKED, never green", () => {
  const read = sources();
  read.toolSchema = read.toolSchema.replace(
    "toArgs: (params) => ({ x: params.x, y: params.y, charge: params.charge }),",
    "toArgs: (params) => ({ ...params }),",
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(report.blocked.includes("tool_args_unreadable:till_soil"), report.blocked.join("\n"));
});

test("red proof (inject): an empty source tree is a blocked population, not a clean matrix", () => {
  const report = checkActionSurfaceParity({
    catalog: { actions: null },
    wire: "",
    planGrammar: "",
    toolSchema: "",
    mod: "",
    argumentDeclarations: "",
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.examined, 0);
  assert.ok(report.blocked.includes("action_surface_population_empty"));
});

test("the tool reader takes its identity fields from `callerRequestIds`, not from a list", () => {
  const surface = readToolSurface(
    real(PATHS.toolSchema),
    readCatalogSurface(realCatalog()),
    real(PATHS.actionRegistry),
  );
  assert.deepEqual([...surface.identity].sort(), ["idempotencyKey", "requestId"]);
  // ... and therefore the schema for an action carries its ACTION arguments only.
  assert.deepEqual([...surface.actions.get("till_soil")].sort(), ["charge", "x", "y"]);
});
test("a mount that forwards its descriptor is read through the DECLARATION, not through a literal it could have written", () => {
  const surface = readToolSurface(
    real(PATHS.toolSchema),
    readCatalogSurface(realCatalog()),
    real(PATHS.actionRegistry),
  );
  assert.deepEqual(surface.problems, []);
  // The descriptor-derived loop forwards `declaredArguments(descriptor, params)`: the set is the action's own published
  // arguments, which is the set the catalog already projects - not a names list written in this file.
  assert.deepEqual([...surface.forwarded.get("harvest_bush")].sort(), ["expectedTargetId", "x", "y"]);
  assert.deepEqual([...surface.forwarded.get("machine_inspect")].sort(), ["expectedTargetId", "x", "y"]);
});

test("both shapes of one mount resolve to the same set for the same action", () => {
  const catalog = readCatalogSurface(realCatalog());
  const registry = real(PATHS.actionRegistry);
  const literal = readToolSurface(real(PATHS.toolSchema), catalog, registry);
  // `water_crop` writes its names; the same mount rewritten to forward its descriptor must read the SAME set, which is the
  // point of reading a declaration instead of parsing a call's syntax.
  const derivedSource = real(PATHS.toolSchema).replace(
    "toArgs: (params) => ({\n        x: params.x,\n        y: params.y,\n        expectedTargetId: params.expectedTargetId,\n        charge: params.charge,\n      }),",
    "toArgs: (params) => declaredArguments(descriptor, params),",
  );
  assert.notEqual(derivedSource, real(PATHS.toolSchema), "the injection must have rewritten water_crop's projector");
  const derived = readToolSurface(derivedSource, catalog, registry);
  const sets = (surface) =>
    Object.fromEntries([...surface.forwarded].map(([actionId, names]) => [actionId, [...names].sort()]));
  assert.deepEqual(sets(derived), sets(literal), "a hand-written mount and a forwarded one must read the same");
  assert.deepEqual([...derived.forwarded.get("water_crop")].sort(), ["charge", "expectedTargetId", "x", "y"]);
});

test("red proof (inject): an argument deleted from the frozen table a forwarded mount names is a finding", () => {
  const read = sources();
  // No mount spells a names list any more, so the table needs a mount that names it before deleting from it can mean
  // anything: the descriptor-derived loop is the one block every action the Mod publishes goes through, and a mount that
  // forwards `TILE_TARGET_ARGUMENTS` instead of its descriptor is the shape this reader follows by DECLARATION.
  const loop = "toArgs: (params) => declaredArguments(descriptor, params),";
  const forwarded = read.toolSchema.replace(
    loop,
    "toArgs: (params) => forwardDeclaredArguments(TILE_TARGET_ARGUMENTS, params),",
  );
  assert.notEqual(forwarded, read.toolSchema, "the loop must be the mount that forwards its descriptor");
  read.toolSchema = forwarded;
  const before = read.argumentDeclarations;
  read.argumentDeclarations = read.argumentDeclarations.replace(
    'export const TILE_TARGET_ARGUMENTS = Object.freeze(["x", "y", "expectedTargetId"] as const);',
    'export const TILE_TARGET_ARGUMENTS = Object.freeze(["x", "y"] as const);',
  );
  assert.notEqual(read.argumentDeclarations, before, "the argument must have left the frozen table");
  const report = checkActionSurfaceParity(read);
  // A finding, not a block: both readings were taken and they are what disagree.
  assert.equal(report.status, "failed");
  assertFinding(report, /^tool_args_disagrees_with_declaration:harvest_bush$/u);
  assertFinding(report, new RegExp(`^${CODES.refuses}:harvest_bush:expectedTargetId:tool-args:[a-z-]+$`, "u"));
});

// ---------------------------------------------------------------------------
// The Host's OWN action tables. Six surfaces were crossed with the catalog and none of them was the one the Host
// publishes a name FROM: `STARDEW_ACTION_ADAPTERS` and the three tables that project it. A name that only ever existed
// in one of those was an offer -- the model could be told the action exists -- with nothing in the tree asking whether
// the Mod had ever declared it.
// ---------------------------------------------------------------------------

test("every action the Host publishes is one the Mod declares, and the census prints both sides", () => {
  const report = readActionSurfaceParity();
  assert.deepEqual(report.blocked, []);
  assert.deepEqual(report.hostActions.namedNowhere, [], "a Host action name the Mod never declared");
  // Both sides of the crossing, derived: the Host's tables against the Mod's published surface, whose population this
  // gate already states as `catalog`. A hand-written pair of counts here would be the disagreement, not the check.
  assert.equal(report.hostActions.declaredInMod, report.populations.catalog);
  for (const [surfaceId, named] of Object.entries(report.hostActions.bySurface))
    assert.ok(named > 0, `${surfaceId} named no action, so its crossing examined nothing`);
  // The adapter table and the tool-name table are the same action set - `STARDEW_ACTION_TOOL_NAMES` is typed against
  // `StardewActionId`, which IS the adapter table - and both are the Mod's execution actions, which the wire and the
  // Mod's own reader already count. Three independent readings of one number.
  assert.equal(report.hostActions.bySurface["host-adapters"], report.hostActions.bySurface["host-tool-names"]);
  assert.equal(report.hostActions.bySurface["host-adapters"], report.populations.mod);
  assert.equal(report.hostActions.named, report.populations.mod);
});

test("red proof (inject): the phantom the brief names is caught in the adapter table, with its surface", () => {
  const read = sources();
  read.argumentDeclarations = read.argumentDeclarations.replace(
    "export const STARDEW_ACTION_ADAPTERS = Object.freeze([",
    'export const STARDEW_ACTION_ADAPTERS = Object.freeze([\n  actionAdapter(\n    "place_decor_or_furniture",\n' +
      '    "Place decor",\n    "Place one piece of furniture.",\n    ["world_object"],\n  ),',
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.includes("action_not_in_catalog:place_decor_or_furniture:host-adapters"),
    report.blocked.join("\n"),
  );
  assert.deepEqual(report.hostActions.namedNowhere, ["place_decor_or_furniture"]);
});

test("red proof (inject): a descriptor-derived id the Mod never declared is named by ITS table", () => {
  const read = sources();
  const before = read.argumentDeclarations;
  // The table's first row, so the id is inside the declaration rather than in whichever list happens to carry it too.
  read.argumentDeclarations = read.argumentDeclarations.replace(
    'STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS = Object.freeze([\n  "place_owned_object",',
    'STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS = Object.freeze([\n  "tool_transform_object",\n  "place_owned_object",',
  );
  assert.notEqual(read.argumentDeclarations, before, "the phantom id must have entered the descriptor-derived table");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.includes("action_not_in_catalog:tool_transform_object:host-descriptor-derived"),
    report.blocked.join("\n"),
  );
});

test("red proof (inject): a tool-name table that publishes a name for nothing is caught", () => {
  const read = sources();
  read.argumentDeclarations = read.argumentDeclarations.replace(
    "export const STARDEW_ACTION_TOOL_NAMES = {",
    'export const STARDEW_ACTION_TOOL_NAMES = {\n  place_tapper: "stardew_place_tapper",',
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(report.blocked.includes("action_not_in_catalog:place_tapper:host-tool-names"), report.blocked.join("\n"));
});

test("red proof (inject): a Host action table this reader cannot find BLOCKS, never reads as `no names`", () => {
  const read = sources();
  read.argumentDeclarations = read.argumentDeclarations.replace(
    "export const STARDEW_ACTION_ADAPTERS",
    "export const STARDEW_ACTION_ADAPTERS_RENAMED",
  );
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(report.blocked.includes("host_action_table_unreadable:host-adapters"), report.blocked.join("\n"));
});

test("red proof (inject): a Host action table that names nothing is BLOCKED, not a clean crossing", () => {
  const read = sources();
  const start = read.argumentDeclarations.indexOf("export const STARDEW_ACTION_ADAPTERS");
  const end = read.argumentDeclarations.indexOf("satisfies readonly StardewActionAdapter[]");
  assert.ok(start > 0 && end > start);
  read.argumentDeclarations = `${read.argumentDeclarations.slice(0, start)}export const STARDEW_ACTION_ADAPTERS = Object.freeze([\n${read.argumentDeclarations.slice(end)}`;
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(report.blocked.includes("host_action_table_empty:host-adapters"), report.blocked.join("\n"));
});

test("red proof (inject): a forwarded table the declarations do not carry is BLOCKED by name", () => {
  const read = sources();
  // Same carrier as the table proof above: the descriptor-derived loop, rewritten to name a table the registry does not
  // declare. A mount that names a declaration this gate cannot resolve is blocked for EVERY action it mounts - the honest
  // answer, because the alternative is reading it as "this action forwards no arguments".
  const before = read.toolSchema;
  read.toolSchema = read.toolSchema.replace(
    "toArgs: (params) => declaredArguments(descriptor, params),",
    "toArgs: (params) => forwardDeclaredArguments(TILE_TARGET_ARGUMENTS_MISSING, params),",
  );
  assert.notEqual(read.toolSchema, before, "the loop must be the mount that forwards its descriptor");
  const report = checkActionSurfaceParity(read);
  assert.equal(report.status, "blocked");
  assert.ok(
    report.blocked.includes("tool_args_declaration_unreadable:harvest_bush:TILE_TARGET_ARGUMENTS_MISSING"),
    report.blocked.join("\n"),
  );
});
