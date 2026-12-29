// The runner-side bundle contract: the two things a live-run bundle gets wrong when nothing checks it.
//  1. The action trace must carry the game clock, or no failure in it can be replayed at the right moment.
//  2. The bundle must be produced through the ONE validator, and a refusal must be reported by name
//     rather than arriving as a smaller artifact.
// Source-level assertions are the right lever here: the runner drives a real game and cannot be unit-run,
// so what is checkable offline is that it wires the shared implementation instead of its own version.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const RUNNER = new URL("./run-stardew-native-local-agent-ab-live.mjs", import.meta.url);
const SOURCE = readFileSync(RUNNER, "utf8");
/** The category VOCABULARY's own module: the runner imports it rather than declaring a second copy. */
const TIMING_VOCABULARY = readFileSync(new URL("../../lib/tool-timing.mjs", import.meta.url), "utf8");

test("the action trace records the game clock at dispatch, from the bridge snapshot", () => {
  assert.match(SOURCE, /const dispatchClock = \(\) => \{/);
  assert.match(SOURCE, /snapshot\.timeOfDay/);
  assert.match(SOURCE, /const traceClockFields = \(clock\) => \(\{/);
  assert.match(SOURCE, /inGameTime: typeof clock\?\.timeOfDay === "number" \? String\(clock\.timeOfDay\) : null/);
  // Both the success and the rejection path must record it: a rejected dispatch is exactly the kind of step a
  // replay needs to reach again.
  const executeBlock = SOURCE.slice(
    SOURCE.indexOf("client.execute = async (request) => {"),
    SOURCE.indexOf("// Capture the Agent-authored program id"),
  );
  assert.equal(
    (executeBlock.match(/\.\.\.traceClockFields\(clock\)/gu) ?? []).length,
    2,
    "both trace entries must carry the clock",
  );
  assert.equal(
    (executeBlock.match(/^\s+dispatchedAtMs,$/gmu) ?? []).length,
    2,
    "both trace entries must carry the DISPATCH stamp (captured before the call, not after it)",
  );
  assert.equal(
    (executeBlock.match(/settledAtMs: Date\.now\(\),/gu) ?? []).length,
    2,
    "both trace entries must carry the settle stamp, so exec and think can be told apart",
  );
  // An unreadable clock stays null rather than being invented: the bundle contract then refuses the trace.
  assert.doesNotMatch(executeBlock, /inGameTime: "6\d\d"/);
});

test("the runner writes its bundle through the shared validator, and names a refusal", () => {
  assert.match(
    SOURCE,
    /import \{ EVIDENCE_BUNDLE_FILES, writeEvidenceBundle \} from "\.\.\/\.\.\/lib\/evidence-bundle\.mjs";/,
  );
  // THE DUMP COMES FROM THE GAME-FACING CALLER MODULE, WHICH DELEGATES TO THE ONE SHARED IMPLEMENTATION. The facing
  // vocabulary moved out of this runner (`check-tools-boundaries` refuses a `tools/lib/` module that reaches a
  // game-facing generated module), so `./failure-dump-stardew.mjs` is now the caller and `lib/failure-dump.mjs` is still
  // the only producer. Anchored to the DECLARATIONS - the runner's import, and the delegations inside that module -
  // rather than to how the import line is wrapped: this assertion spelled the old import out character for character,
  // so it went red on a change that kept the very fact it was guarding.
  const dumpCaller = readFileSync(new URL("./failure-dump-stardew.mjs", import.meta.url), "utf8");
  assert.match(
    SOURCE,
    /import \{[\s\S]{0,200}?buildStardewFailureSnapshot as buildFailureSnapshot,[\s\S]{0,200}?\} from "\.\/failure-dump-stardew\.mjs";/u,
    "the runner must build the dump through the Stardew-facing caller, which supplies this game's facing names",
  );
  assert.match(
    dumpCaller,
    /import \{ buildFailureSnapshot \} from "\.\.\/\.\.\/lib\/failure-dump\.mjs";/u,
    "the caller wraps the shared producer instead of carrying a second copy of it",
  );
  assert.match(
    dumpCaller,
    /export \{ buildReproPlan, classifyFailure \} from "\.\.\/\.\.\/lib\/failure-dump\.mjs";/u,
    "the two producers the caller does not wrap are re-exported from the shared module, not reimplemented",
  );
  assert.match(SOURCE, /async function writeRunBundle\(\{/);
  assert.match(
    SOURCE,
    /const written = await writeEvidenceBundle\(capture\.dir, \{ bundle, timeline, actionTrace \}\);/,
  );
  // A bundle that cannot be written is reported with its own reason code, never silently dropped.
  assert.match(SOURCE, /return Object\.freeze\(\{ state: "refused", reasonCode \}\);/);
  // The refusal also reports WHICH facts the dump had, so a reason code is not the only clue.
  assert.match(SOURCE, /console\.error\(\s*"EVIDENCE_BUNDLE_REFUSED",\s*JSON\.stringify\(\{/);
  assert.match(SOURCE, /snapshotFields: snapshot === null \? \[\] : Object\.keys\(snapshot\)\.sort\(\),/);
  // Both exits publish it on the result, and through the ONE assembly both use (buildRunResult): the crash path's
  // own copy is what made "the bundle is written" a thing to remember twice.
  assert.match(SOURCE, /result\.bundle = await writeRunBundle\(\{/);
  assert.doesNotMatch(SOURCE, /partialResult/);
  // The recorded timeline count is the fact log's own length, so the on-disk file cannot disagree with the
  // manifest the validator cross-checks.
  assert.match(
    SOURCE,
    /timeline: \{ path: "timeline\.jsonl", records: factLog\.length, sources: \["player", "smapi", "llm"\] \}/,
  );
  assert.match(SOURCE, /const timeline = factLog\.map\(\(entry, index\) => \(\{ index, \.\.\.entry \}\)\);/);
});

test("the failure dump is built from the bridge's own facts and the trace's own budget", () => {
  // A PASSED run has no dump. A KILLED run has none either, and for a different reason: nothing the product did ended
  // it, so there is no moment to locate and no work to replay - and a dump there would let an external interrupt be
  // counted as a product defect. Every other outcome builds one from the bridge's own facts.
  assert.match(
    SOURCE,
    /const failure =\n\s*runState === "passed" \|\| runState === "killed"\n\s*\? null\n\s*: buildFailureSnapshot\(\{/,
  );
  assert.match(
    SOURCE,
    /const repro = failed\n?\s*\? buildReproPlan\(\{[\s\S]{0,300}?slot,\n\s*scenario,\n\s*\/\/ The nights this run had already crossed[\s\S]{0,200}?crossings: multidayOutcome\?\.crossings \?\? 0,/,
  );
  // ...and the plan must say what it can reach: a failure after a night cannot be re-entered by a day-level
  // replay, and the contract refuses a repro that does not state its reach.
  assert.match(SOURCE, /const repro = failed/);
  assert.match(SOURCE, /crossings: multidayOutcome\?\.crossings \?\? 0,/);
  // The manifest may only omit the window probes for the headless window mode, and it has to say so.
  assert.match(SOURCE, /reason: headlessWindowMode \? "headless_environment" : null,/);
  // A non-headless run MEASURES the adapter and the display: leaving them null is what refused every foreground
  // bundle (the contract accepts null facts only for a headless mode, with that reason).
  assert.match(SOURCE, /function measureEnvironmentFacts\(\)/u);
  // Measured at START, not at the end: a query taken while a frozen game eats the machine returns nothing, and a
  // failed query is indistinguishable from a missing adapter.
  assert.match(SOURCE, /const environmentFacts = measureEnvironmentFacts\(\);/u);
});

test("the run's own narrative is judged and folded into the verdict", () => {
  // Reflection's only input is what the Historian wrote, so a run whose prose is a technical changelog has nothing
  // worth reflecting on. The judgement is made ONCE, published in the manifest, and folded into the verdict - a
  // report that says `passed` while the rubric found a violation would be the "gate passes while the behaviour is
  // absent" shape the plan names.
  assert.match(
    SOURCE,
    /import \{ checkHistorianRubric, readCompartments \} from "\.\.\/\.\.\/lib\/historian-rubric\.mjs";/,
  );
  assert.match(SOURCE, /function judgeRunHistorianRubric\(runtimeRoot\) \{/);
  assert.match(SOURCE, /historianRubricOutcome = judgeRunHistorianRubric\(runtimeRoot\);/);
  // AMENDED 2026-10-20 by two independent audits (12 of 12 runs read `passed` while the rubric had measured nothing):
  // `passed` is not the negation of `failed`. An unmeasured obligation is its own state and must NOT be able to turn
  // a run into a pass - that is the "gate passes while the behaviour is absent" shape.
  assert.match(SOURCE, /const historianRubricPassed = historianRubricOutcome\.state === "passed";/);
  assert.ok(!/historianRubricOutcome\.state !== "failed"/.test(SOURCE), "an unmeasured rubric must not read as a pass");
  // And the bundle publishes which obligations nobody measured, instead of a hardcoded empty list.
  assert.ok(
    !/unmeasured: \[\],/.test(SOURCE),
    "the unmeasured list must say what was unmeasured, not be empty by construction",
  );
  // `unmeasured` is deliberately NOT red: "there was nothing to judge" and "the narrative was bad" differ.
  // Formatting-insensitive: what matters is that the no-narrative case is its own named state.
  assert.match(SOURCE, /state: "unmeasured",[\s\S]{0,60}?no_compartments_written/);
  assert.match(SOURCE, /historian_rubric_violation:\$\{entry\.obligation\}@\$\{entry\.where\}/);
  // The verdict reads it, and the manifest carries it next to the voice lane. The obligation is one of the rung's
  // clauses, so a rubric violation reaches the run's verdict through the one derivation every other clause uses.
  assert.match(SOURCE, /passed: historianRubricPassed,/u, "the verdict must read the narrative obligation");
  assert.match(SOURCE, /const rung =\n\s*rungClauses === null\n\s*\? null\n\s*: deriveRungVerdict\(\[/u);
  assert.match(SOURCE, /historianRubric: \{\n {6}state: historianRubricOutcome\.state,/);
  // The failure path reports it too, which is why the variable is declared outside the try.
  assert.match(SOURCE, /let historianRubricOutcome = null;/);
});

test("the world snapshot and the capability face are sampled during the run, not re-read after teardown", () => {
  // Measured live 2026-10-16: the bundle was assembled after the session ended, when the bridge had already
  // cleared `#snapshot`, so the failure dump was all nulls (the contract refused it) and the presence projection
  // saw zero visible actions. Sampling during the run is the only correct source.
  assert.match(SOURCE, /let lastObservedSnapshot = null;/);
  assert.match(SOURCE, /function rememberObservation\(\) \{/);
  // The snapshot is taken at dispatch: the world as the actor saw it just before acting.
  const execute = SOURCE.slice(
    SOURCE.indexOf("client.execute = async (request) => {"),
    SOURCE.indexOf("client.programSubmit"),
  );
  assert.match(execute, /rememberObservation\(\);/);
  assert.match(SOURCE, /settlement: \{ snapshot: lastObservedSnapshot, reasonCode: null, component: null \},/);
  assert.match(
    SOURCE,
    /settlement: \{ snapshot: lastObservedSnapshot, reasonCode: thrown\.reasonCode, component: "runner" \},/,
  );
  assert.match(
    SOURCE,
    /const snapshot =\s*settlement\?\.snapshot \?\? lastObservedSnapshot \?\? lastObservedPose \?\? null;/,
  );
  // The pose comes from the execution receipt's own local observation (the snapshot carries no facing).
  assert.match(SOURCE, /rememberPose\(receipt\?\.observation\);/);
  // No bundle path may fall back to the post-teardown read.
  assert.doesNotMatch(SOURCE, /settlement: \{ snapshot: client\.state\?\.snapshot/);
  assert.match(SOURCE, /const visibleActionIds = \[\.\.\.advertisedActionSamples\];/);
  assert.doesNotMatch(SOURCE, /const visibleActionIds = Array\.isArray\(client\.state\.snapshot/);
});

test("a transport that dies mid-run is recorded, and is its own verdict", () => {
  // Measured live 2026-10-16: the pipe dropped while the Agent was still working. The Agent then wrote a
  // truthful line about losing the connection, nothing presented it (the bridge was gone), and the run reported
  // `silent` - "the companion said nothing" - for a transport fault. Both the record and the verdict are needed:
  // the reason code alone would not say how far in it happened.
  assert.match(SOURCE, /const bridgeDisconnections = \[\];/);
  assert.match(SOURCE, /client\.onConnectionFact\(\(fact\) => \{/);
  assert.match(SOURCE, /flatDispatchesSoFar: actionTrace\.length,/);
  // The total must include the program half, or a program-path run reports "nothing had happened" beside its own
  // thirteen dispatches - measured 2026-10-25.
  assert.match(SOURCE, /dispatchesSoFar: actionTrace\.length \+ \(lastKnownProgramDispatches \?\? 0\),/);
  assert.match(SOURCE, /console\.error\("BRIDGE_DISCONNECTED", JSON\.stringify\(entry\)\);/);
  // The verdict arm sits before `silent`: a dead pipe explains silence, so it must not be reported as silence.
  // Both are arms of ONE derivation now (the multi-day assessment joined it), so the order is read where the
  // arms are decided rather than at the call site.
  const verdict = SOURCE.slice(
    SOURCE.indexOf("function deriveSessionVerdict({"),
    SOURCE.indexOf("function runAgentTurn("),
  );
  assert.ok(verdict.length > 0, "the runner must decide the session verdict in one derivation");
  const disconnectedAt = verdict.indexOf('"bridge_disconnected"');
  const silentAt = verdict.indexOf('"silent"');
  assert.ok(disconnectedAt >= 0 && silentAt > disconnectedAt, "bridge_disconnected must be decided before silent");
  assert.match(SOURCE, /bridgeDisconnections,/);
});

test("a disposable root lives in the repository's own scratch area, never the product root", () => {
  // The product's durable runtime root must never be the target of a test, and the OS temp tree is shared with
  // every other tool. Memory writes and voice preferences made by a run belong in `.tmp/` (git-ignored).
  assert.match(
    SOURCE,
    /const disposableParent = join\(fileURLToPath\(new URL\("\.\.\/\.\.\/\.\.", import\.meta\.url\)\), "\.tmp"\);/,
  );
  assert.match(SOURCE, /await mkdir\(disposableParent, \{ recursive: true \}\);/);
  assert.match(
    SOURCE,
    /const root = usesDisposableRoot \? await mkdtemp\(join\(disposableParent, "gamebuddy-agent-ab-"\)\) : configuredRuntimeRoot;/,
  );
  // The prohibition is `os.tmpdir()`, not `node:os` itself: the runner imports `freemem` from it to record what free
  // memory was doing when a bridge died, and a proxy that banned the whole module made that fix look like this
  // violation. What must never appear is a path under the shared OS temp tree.
  assert.doesNotMatch(SOURCE, /\btmpdir\b/u, "the OS temp tree is shared with every other tool");
});

test("the launcher and the runner agree about the window mode the bundle reports", () => {
  // Measured live 2026-10-16: the launcher set only GAMEBUDDY_LADDER_WINDOW_MODE (which the ORCHESTRATOR reads
  // for the game child), so the runner believed it was `visible`, left GPU/resolution null and still claimed
  // `headless_environment`. The bundle contract refused the bundle - correctly - and the run's own evidence was
  // missing. Both names must be set, from the one vocabulary.
  const launcher = readFileSync(new URL("./launch-ladder-live.mjs", import.meta.url), "utf8");
  assert.match(launcher, /import \{ normalizeLiveRunWindowMode \} from "\.\.\/\.\.\/lib\/stardew-live-run\.mjs";/);
  assert.match(
    launcher,
    /const windowMode = normalizeLiveRunWindowMode\(process\.env\.GAMEBUDDY_LADDER_WINDOW_MODE \?\? "background"\);/,
  );
  assert.match(launcher, /GAMEBUDDY_LADDER_WINDOW_MODE: windowMode,\n\s+GAMEBUDDY_WINDOW_MODE: windowMode,/);
  assert.doesNotMatch(launcher, /GAMEBUDDY_LADDER_WINDOW_MODE: process\.env\.GAMEBUDDY_LADDER_WINDOW_MODE/);
});

test("the launcher tells the runner which slot to return to", () => {
  // Measured live 2026-10-16: no slot reached the runner, so a failed run could not publish a repro command and
  // the bundle contract refused it. The slot is run identity, so the launcher passes it.
  const launcher = readFileSync(new URL("./launch-ladder-live.mjs", import.meta.url), "utf8");
  assert.match(launcher, /GAMEBUDDY_DAY_START_SLOT: saveName,/);
});

test("the runner imports the same failure-dump module the replay engine and the gate use", () => {
  // One implementation: a second copy of "where was the actor and when" is how two tools come to disagree.
  const dump = readFileSync(new URL("../../lib/failure-dump.mjs", import.meta.url), "utf8");
  const engine = readFileSync(new URL("../../lib/replay-engine.mjs", import.meta.url), "utf8");
  assert.match(dump, /export function buildFailureSnapshot/);
  assert.match(dump, /export function buildReproPlan/);
  assert.match(engine, /import \{ decideReplayDispatch \} from "\.\/replay-clock\.mjs";/);
  assert.match(engine, /export async function replayActionTrace/);
});

test("the action cadence is split into exec, think and idle, stamped honestly", () => {
  // A review asked why the companion "feels laggy" and the only answer the data could give was ONE number, which
  // also lied: `dispatchedAtMs` was stamped when the RECEIPT returned, so the "gap" contained the next action's
  // execution while the field name said otherwise. The runner now stamps it before the call, records `settledAtMs`,
  // and publishes the split.
  assert.match(SOURCE, /const dispatchedAtMs = Date\.now\(\);/);
  const stampAt = SOURCE.indexOf("const dispatchedAtMs = Date.now();");
  const callAt = SOURCE.indexOf("const receipt = await originalExecute(request);");
  assert.ok(stampAt > 0 && callAt > stampAt, "the dispatch stamp must precede the call it names");
  assert.match(SOURCE, /settledAtMs: Date\.now\(\),/);
  // Both channels feed the cadence: a run whose work all went through Body Programs has an empty `actionTrace` and a
  // full `programRows`, and reading only the flat trace is how "measured: 0" was published for 379 executions.
  assert.match(SOURCE, /actionCadence: publishCadence\(summarizeActionCadence\(actionTrace, programRows\)\),/);
  assert.match(SOURCE, /import \{ summarizeActionCadence \} from "\.\.\/\.\.\/lib\/action-cadence\.mjs";/);
  // AND `thinkMs` IS ONLY PUBLISHED WHEN A DISPATCH GAP CAN BE THE MODEL DECIDING. On a program-path run the gap holds
  // the programs, the turns and the harness's waits: `round87b` published `thinkMs.sum 1345.4 s` and it was read as
  // "22.4 minutes of thinking" beside 468.5 s of acting, so the field now says `not_measured` when it cannot answer.
  assert.match(SOURCE, /import \{ publishCadence \} from "\.\/action-cadence-reading\.mjs";/);
});

test("both result paths carry the run window, so the tail is measurable even when the bundle is refused", () => {
  // The review asked where a 15-minute run's time went and the artifacts could not say: the deepest run's directory
  // held a result with no window at all (its bundle was refused, so no manifest). The TAIL - last dispatch to the
  // end - is the number that question needs, and it must survive the failure path too, which is why the window is
  // written ONCE in the assembly both paths use rather than once per literal.
  const builder = SOURCE.slice(
    SOURCE.indexOf("async function buildRunResult({"),
    SOURCE.indexOf("async function writeRunBundle("),
  );
  assert.ok(builder.length > 0, "buildRunResult must exist");
  assert.match(builder, /startedAtMs: phaseTimings\.runStartedAtMs,/u, "the result must carry the start");
  assert.match(builder, /endedAtMs: Date\.now\(\),/u, "the result must carry the end");
  // Both exits go through it: a window written on only one of them is the defect this test exists for.
  const exits = SOURCE.slice(SOURCE.indexOf("\ntry {\n"), SOURCE.indexOf("\n} finally {"));
  assert.equal((exits.match(/await buildRunResult\(\{/gu) ?? []).length, 2);
  // THE START IS THE LAUNCH'S, NOT THIS MODULE'S. `phaseTimings.runStartedAtMs` used to be `Date.now()` taken part-way
  // through module evaluation, so the seconds spent resolving the import graph and measuring the environment were
  // outside every window the artifact published. The clock now continues the launcher's own (`launch-phase.mjs`) and
  // falls back to this process's start only when there is no handover, so the assertion is on that derivation: "some
  // reading of now" is what the old spelling pinned, and it was the wrong reading.
  assert.match(
    SOURCE,
    /const phaseTimings = \{ runStartedAtMs: launchPhases\.startedAtMs, marks: \{\} \};/u,
    "the phase clock is the start the results publish",
  );
  assert.match(
    SOURCE,
    /startedAtMs: launcherPhases === null \? processStartedAtMs : launcherPhases\.startedAtMs,/u,
    "the clock continues the launcher's handover, or this process's own start when there is none",
  );
});

// THIS CASE WAS NESTED INSIDE THE ONE ABOVE, declared in that test's body: it ran only while the enclosing test ran, and
// after that test went red it did not run at all. It is the case that makes "a shipped path that runs nothing" visible,
// and a case nothing runs is the defect it exists for, so it is its own top-level test.
test("every program submission is recorded, because a shipped path that runs nothing must be visible", () => {
  // Measured 2026-10-20 by an audit of the Pi session logs: one run submitted ten programs, executed zero actions
  // through them, and its result said nothing about it - `agentProgramId` only ever proves a program EXISTS. The
  // falsifier is the shape: a submissions array beside it, with the code and whether the Mod accepted each one.
  assert.match(SOURCE, /const programSubmissions = \[\];/);
  assert.match(SOURCE, /programSubmissions\.push\(/);
  assert.match(SOURCE, /programSubmissions: Object\.freeze\(\[\.\.\.programSubmissions\]\)/);
  // Recording must not be able to claim an execution nobody observed.
  assert.match(SOURCE, /accepted: submit\?\.code === "accepted"/);
});

test("a tool call's duration names its owner: nested agent, planning, program, or flat dispatch", () => {
  // A run's wall clock was split into segments and its 533 s of "long actions" (the execute response had returned
  // and the tool result landed 5-60 s later, over 19 dispatches) was read as bridge latency - while the same audit
  // named `delegate_game_task`, a nested agent, separately. `actionTrace` cannot separate them: it only stamps the
  // bridge call. The fix is attribution by the tool actually called, so these are the assertions that keep it honest.
  //
  // 1. One category per real thing, spelled once - in `tools/lib/tool-timing.mjs`, which the runner IMPORTS. This
  // assertion read the runner for a literal the runner never had, so it was red on the file it was written for while the
  // vocabulary it meant to guard lived one directory away.
  assert.match(
    TIMING_VOCABULARY,
    /export const TOOL_TIMING_CATEGORIES = Object\.freeze\(\[\n\s+"delegate",\n\s+"plan_shape",\n\s+"plan_work",\n\s+"program_status",\n\s+"flat_dispatch",\n\]\);/,
  );
  assert.match(SOURCE, /TOOL_TIMING_CATEGORIES,/);
  assert.match(SOURCE, /if \(toolName === DELEGATE_TOOL_NAME\) return "delegate";/);
  assert.match(SOURCE, /if \(PLAN_SHAPE_TOOL_NAMES\.includes\(toolName\)\) return "plan_shape";/);
  assert.match(SOURCE, /if \(PLAN_WORK_TOOL_NAMES\.includes\(toolName\)\) return "plan_work";/);
  assert.match(SOURCE, /if \(PROGRAM_STATUS_TOOL_NAMES\.includes\(toolName\)\) return "program_status";/);
  assert.match(SOURCE, /if \(ACTION_TOOL_NAMES\.has\(toolName\)\) return "flat_dispatch";/);
  // `program_submit` IS GONE WITH THE TOOL THAT OWNED IT: `stardew_submit_action_program` was retired and
  // `stardew_plan_work` is the only tool that submits, so its submit is part of the `plan_work` call the payer already
  // prices. A category whose tool no longer exists publishes a zero nobody can attribute.
  assert.doesNotMatch(SOURCE, /program_submit/);
  // The tools are named from the mounted vocabulary, one by one: a renamed tool would otherwise land in NO category and
  // silently disappear from the breakdown. `stardew_plan_work` compiles a script and `stardew_plan_shape` reads a step's
  // shape - neither dispatches, so neither may fall through to dispatch latency. The plan builder's category is its
  // TOOL's name because one call is four stages (compile, submit, settlement hold, world re-read) and a name taken from
  // any one of them is a claim about where the time went that this record cannot make
  // (`tools/live-run/analysis/plan-work-timing.mjs` reads that split from the artifacts that own each stage).
  assert.match(SOURCE, /const PLAN_WORK_TOOL_NAMES = Object\.freeze\(\["stardew_plan_work"\]\);/);
  assert.match(SOURCE, /const PLAN_SHAPE_TOOL_NAMES = Object\.freeze\(\["stardew_plan_shape"\]\);/);
  // `PROGRAM_SUBMIT_TOOL_NAMES` IS RETIRED WITH ITS TOOL. `stardew_submit_action_program` was the only member, and
  // `stardew_plan_work` compiles AND submits, so a name list for the submit tool would be a list nothing can match.
  assert.doesNotMatch(SOURCE, /PROGRAM_SUBMIT_TOOL_NAMES/);
  // Formatting-insensitive: what is asserted is the two names in ONE list, not how the formatter wrapped it (the
  // wrapped form is what this regex used to demand, and the committed source is a single line - so the assertion failed
  // on the file it was written for).
  assert.match(
    SOURCE,
    /const PROGRAM_STATUS_TOOL_NAMES = Object\.freeze\(\[\s*"stardew_action_program_status",\s*"stardew_action_program_events",?\s*\]\);/,
  );
  // A name PATTERN is what the 45-dispatch lie would need to recur: `stardew_observe`, `stardew_execution_status` and
  // `stardew_plan_work` all wear the prefix and none dispatches an action.
  assert.doesNotMatch(SOURCE, /startsWith\("stardew_"\)/);
  // An action dispatch is decided by the Host's own tool-name table, not by that prefix. The table is reached through
  // the one seam (`loadHostTestModule`), which is also what the decoupling suite requires: the flat
  // `host/dist-test/action-registry.js` import this assertion used to demand is exactly the form that moved.
  assert.match(
    SOURCE,
    /const \{ STARDEW_ACTION_TOOL_NAMES \} = await loadHostTestModule\("extensions\/stardew\/tools\/action-registry\.js"\);/,
  );
  assert.match(SOURCE, /const ACTION_TOOL_NAMES = new Set\(Object\.values\(STARDEW_ACTION_TOOL_NAMES\)\);/);
  // 2. The aggregate is built from that vocabulary, so a category cannot be dropped or invented. Read from the
  // READER's own module (`tools/lib/tool-timing.mjs`): `readToolTiming` moved there and the runner imports it, so an
  // assertion against the runner source would be looking for a body that is one directory away.
  assert.match(
    TIMING_VOCABULARY,
    /for \(const category of categories \?\? \[\]\) \{\n\s+const durations = durationsByCategory\.get\(category\) \?\? \[\];/,
  );
  assert.match(TIMING_VOCABULARY, /byCategory\[category\] = summarizeCategoryTiming\(durations\);/);
  // ...and the runner hands that vocabulary in, so the aggregate cannot drop a category or invent one: the reader is one
  // function for both topologies and the LIST is the caller's, which is why this pair is asserted on both files.
  assert.match(SOURCE, /categories: TOOL_TIMING_CATEGORIES,/);
  // 3. Published on the result, and on the failure path too: the run that crashed mid-turn is the one whose time
  // most needs an owner. That is why it is published by the one assembly both exits use, not by a literal each.
  // The record it reads is the one BOUND to this run's own surface session; an unbound record publishes its reason
  // instead of a path, which is what stops a neighbouring run's numbers standing in for this one's.
  assert.match(
    SOURCE,
    /const toolTiming = readToolTimingFromRecord\(runSessionRecord\.path, \{\n\s+executionTraceFlat: executionTrace\?\.flat \?\? null,\n\s+unboundReason: runSessionRecord\.reason \?\? "no_session_record",/,
  );
  assert.equal(
    (SOURCE.match(/readToolTimingFromRecord\(runSessionRecord\.path/gu) ?? []).length,
    1,
    "one read, in the assembly both exits use",
  );
  assert.match(SOURCE, /^ {4}toolTiming,$/mu);
  assert.match(SOURCE, /const sessionSearch = findRunSessionJsonl\(gameSessionPaths\.sessionDir\);/);
  assert.match(SOURCE, /runSessionRecord = Object\.freeze\(\{\n\s+path: sessionSearch\.path,/);
  // 4. The category cannot over-count silently: the tool-call count is checked against the frames the runner sent, and
  // a disagreement is logged by name where the trace invariant already is.
  assert.match(TIMING_VOCABULARY, /const TOOL_TIMING_INVARIANT_VIOLATED = "TOOL_TIMING_INVARIANT_VIOLATED";/);
  assert.match(
    SOURCE,
    /if \(toolTiming\.invariant\.ok === false\)\n\s+console\.error\(TOOL_TIMING_INVARIANT_VIOLATED,/,
  );
  assert.match(
    TIMING_VOCABULARY,
    /const invariant = toolTimingInvariant\(\{ calls: byCategory\.flat_dispatch\?\.calls \?\? null, frames \}\);/,
  );
  // A disagreement WITHHOLDS the timings: the invariant is published, the categories and the list are not, because a
  // number with a caveat gets quoted and these numbers were quoted (2026-10-22 audit).
  assert.match(
    TIMING_VOCABULARY,
    /if \(invariant\.ok === false\) return noTiming\("tool_timing_invariant_violated", record, invariant\);/,
  );
  assert.match(
    TIMING_VOCABULARY,
    /Object\.freeze\(\{\n\s+observed: false,\n\s+reason,\n\s+record,\n\s+byCategory: null,\n\s+longest: null,\n\s+modelTurns: null,\n\s+planCalls: null,\n\s+toolBatches: null,\n\s+invariant,\n\s+\}\)/,
  );
  // 5. Bounded. The long list is the head of a sorted list, never the whole thing.
  assert.match(TIMING_VOCABULARY, /const TOOL_TIMING_LONGEST_LIMIT = 10;/);
  assert.match(TIMING_VOCABULARY, /longest\.sort\(\(left, right\) => right\.ms - left\.ms\);/);
  assert.match(TIMING_VOCABULARY, /longest: Object\.freeze\(longest\.slice\(0, TOOL_TIMING_LONGEST_LIMIT\)\)/);
  assert.equal(
    (TIMING_VOCABULARY.match(/\.slice\(0, TOOL_TIMING_LONGEST_LIMIT\)/gu) ?? []).length,
    1,
    "one cap, applied where the list is published",
  );
  // An unreadable record is its own answer, so an empty aggregate can never be read as a measured zero: no timing is
  // published as `null` categories with the reason that says why.
  assert.match(TIMING_VOCABULARY, /return noTiming\(unboundReason, null\);/);
  assert.match(TIMING_VOCABULARY, /return noTiming\("session_not_readable", record\);/);
  // A call with no result yet (session cut off mid-call) carries no duration: it is left out, not given one.
  assert.match(TIMING_VOCABULARY, /if \(call === undefined\) continue;/);
});

test("program submissions are published on the failure path too, through the bundle both results write", () => {
  // Measured 2026-10-21: the runner recorded every `stardew_submit_action_program` call, but published the record
  // only on its progress line - so a run that ended badly, the exact case where "the companion chose batching and
  // nothing ran through it" matters most, said nothing about it. Two publications, and neither is a new mechanism:
  // the result carries it, and `writeRunBundle`'s OWN bundle literal carries it for EVERY result path - that is the
  // same place `multiday` reaches a failed run, because both exits build their bundle through this one function.
  const builder = SOURCE.slice(
    SOURCE.indexOf("async function buildRunResult({"),
    SOURCE.indexOf("async function writeRunBundle({"),
  );
  assert.ok(builder.length > 0, "buildRunResult must exist");
  assert.match(
    builder,
    /^ {4}programSubmissions: Object\.freeze\(\[\.\.\.programSubmissions\]\),$/mu,
    "the run's own result must publish the submissions",
  );
  const bundleFn = SOURCE.slice(
    SOURCE.indexOf("async function writeRunBundle({"),
    SOURCE.indexOf("function buildRunObservation("),
  );
  assert.ok(bundleFn.includes("const bundle = {"), "writeRunBundle must exist and build the bundle");
  const bundleLiteral = bundleFn.slice(
    bundleFn.indexOf("const bundle = {"),
    bundleFn.indexOf("const timeline = factLog.map"),
  );
  assert.match(
    bundleLiteral,
    /programSubmissions: Object\.freeze\(\[\.\.\.programSubmissions\]\),/u,
    "the bundle every result path writes must carry the submissions",
  );
  // Read from the run's own record, not synthesized at publication time: the array is filled by the submit hook.
  assert.match(SOURCE, /const programSubmissions = \[\];/u);
  assert.match(SOURCE, /programSubmissions\.push\(/u);
  // The guarantee is the shared function: a publication on one exit alone would fail the bundle assertion above, and
  // an exit that stopped calling writeRunBundle would fail here.
  assert.match(SOURCE, /result\.bundle = await writeRunBundle\(\{/u);
  assert.equal(
    (SOURCE.match(/await buildRunResult\(\{/gu) ?? []).length,
    3,
    "both exits and the escaped-error dump use the one assembly",
  );
  assert.doesNotMatch(SOURCE, /partialResult/u);
});

test("the iteration report prints the reason the artifact carries, never a code it re-derived", () => {
  // MEASURED 2026-11-06 (`round38`): the bundle named `failure.reasonCode: "multiday_routine_blocked"` and the report
  // beside it printed `reason       (none)`, because the line read `multiday.reasonCode` - the multi-day assessment's
  // own field, which is null on a run the assessment did not block. A reader was told there was no reason at all.
  const iterate = readFileSync(new URL("../multiday-iterate.mjs", import.meta.url), "utf8");
  const line = iterate.split("\n").find((entry) => entry.includes("reason       ${"));
  assert.ok(line !== undefined, "the iteration report must print the run's reason");
  const expression = line.slice(line.indexOf("${") + 2, line.lastIndexOf("}"));
  const render = (parsed) =>
    new Function("parsed", "multiday", `return \`\${${expression}}\`;`)(parsed, parsed.multiday ?? {});
  assert.equal(
    render({ state: "blocked", failure: { reasonCode: "summary_too_long" }, multiday: { reasonCode: null } }),
    "summary_too_long",
    "the reason printed is the one the artifact names",
  );
  assert.equal(render({ state: "passed", failure: null }), "(none)", "a passed run has no reason, and says so");
  // The exact round38 shape: the multi-day field is empty and the artifact's own code is not.
  assert.equal(
    render({ state: "blocked", failure: { reasonCode: "multiday_routine_blocked" }, multiday: { reasonCode: null } }),
    "multiday_routine_blocked",
    "reading the assessment's field printed (none) beside a blocked run",
  );
});

// ── The two fields an auditor reads, wired where they are measured ───────────────────────────────────────────────
//
// MEASURED 2026-11-09 (`round40`): 46 per-turn memory samples in the runner's log and a complete teardown, and a bundle
// that published neither - no `hostMemory` at all, and `reclamation: {state: "unobserved", steps: [], reflection:
// "completed"}`. These assertions are the wiring's own gate: each names the member that would have to drift to make the
// artifact unreadable again.

test("the run's memory reaches the artifact, from the sampler that measured it and no second reading", () => {
  // ONE projection, published on the result AND in the bundle, so a reader holding either sees the same series.
  assert.match(SOURCE, /const hostMemoryRecord = summarizeHostMemory\(\{/u);
  assert.match(SOURCE, /^ {4}hostMemory: hostMemoryRecord,$/mu, "the result carries it");
  assert.match(
    SOURCE,
    /hostMemory: summarizeHostMemory|hostMemory,\n/,
    "the bundle carries the same record, not a re-derived one",
  );
  const bundleFn = SOURCE.slice(
    SOURCE.indexOf("async function writeRunBundle({"),
    SOURCE.indexOf("const timeline = factLog.map"),
  );
  assert.match(bundleFn, /^ {4}hostMemory,$/mu, "the bundle literal publishes what the caller projected");
  // The turn's own reading is what fills the series: the log line is not the instrument any more.
  assert.match(
    SOURCE,
    /const turnMemory = appendTurnMemory\(\{\n\s+series: hostMemory\.turns,\n\s+point: turnMemoryPoint\(\{ turn: agentTurnCount,/u,
  );
  assert.match(SOURCE, /hostMemory\.turnsOmitted = turnMemory\.omitted;/u);
  // Bounded by the shared cap, which the bundle contract also enforces - one constant, two readers.
  assert.match(
    SOURCE,
    /import \{ appendTurnMemory, summarizeHostMemory, turnMemoryPoint \} from "\.\.\/\.\.\/lib\/live-run-memory\.mjs";/u,
  );
});

test("the teardown account is stamped by the process that measured it, into the artifacts that exist", () => {
  // The runner owns the runtime, the binding and the bridge; it appends what it measured, AFTER the unwind.
  const unwindAt = SOURCE.indexOf("// THE UNWIND, AND ITS ACCOUNT");
  assert.ok(unwindAt > 0, "the runner must have one teardown path");
  const unwind = SOURCE.slice(unwindAt, unwindAt + 4_000);
  for (const step of ["runtime_close", "binding_close", "bridge_detach"]) {
    assert.ok(unwind.includes(`step: "${step}"`), `the unwind must record ${step}, or the account cannot name it`);
  }
  assert.match(
    unwind,
    /stampReclamation\(\{\n\s+paths: \[RESULT_FILE, capture === null \? null : join\(capture\.dir, EVIDENCE_BUNDLE_FILES\.manifest\)\],/u,
    "one call writes the result AND the bundle's manifest, so two artifacts of one run cannot disagree",
  );
  assert.match(unwind, /RECLAMATION_NOT_STAMPED/u, "a run that published no artifact says so by name");
  // The bundle no longer hand-writes a completed reflection over an empty step list: it publishes the explicit
  // `unobserved` record until the unwind has actually run.
  assert.match(SOURCE, /^ {4}reclamation: reclamationRecord\(\{\}\),$/mu);
  assert.doesNotMatch(SOURCE, /^\s*reflection: settlement \?/mu, "a completed reflection over an empty step list");
});

test("the launcher completes the account with the two steps only it can measure, and names a missing one", () => {
  const launcher = readFileSync(new URL("./launch-ladder-live.mjs", import.meta.url), "utf8");
  // The game it did not launch but does own to reap, and the transaction it holds.
  assert.match(launcher, /launcherReclamationSteps\(\{/u);
  assert.match(launcher, /survivors: liveGameProcesses\(\)/u, "zero survivors is a measurement, not an inference");
  assert.match(launcher, /GAMEBUDDY_PROCESS_RECLAMATION_FILE: processReclamationPath,/u);
  assert.match(launcher, /run_reclamation_step_missing:/u, "the gate names the step, not just a boolean");
  assert.match(launcher, /missingReclamationSteps\(stamped\.record\)/u, "the gate reads the record it wrote");
  assert.match(
    launcher,
    /firstToLeave: record\?\.firstToLeave \?\? null,/u,
    "who left first is a fact of the account, beside the steps",
  );
  // A restore that refused is a fact the artifact owes: the stamp happens BEFORE the throw, never instead of it.
  const restoreAt = launcher.indexOf("const fixtureRestore = { ok: true, error: null };");
  assert.ok(restoreAt > 0, "the restore's outcome must be measured");
  assert.ok(
    launcher.indexOf("stampReclamationAccount(fixtureRestore);") > restoreAt &&
      launcher.indexOf("if (!fixtureRestore.ok) throw new Error(fixtureRestore.error);") >
        launcher.indexOf("stampReclamationAccount(fixtureRestore);"),
    "the account is written before the launcher refuses",
  );
  // …and the orchestrator, which alone holds the game's and the Host's handles, hands over one row per child.
  const orchestrator = readFileSync(new URL("../../_ladder-live-orchestrator.mjs", import.meta.url), "utf8");
  assert.match(orchestrator, /GAMEBUDDY_PROCESS_RECLAMATION_FILE/u);
  assert.match(orchestrator, /children: childRoster\.record\(\)\.children,/u);
});

// ── The input a run was handed, written beside the result ───────────────────────────────────────────────────────────
//
// MEASURED 2026-11-14: `round53` -> `round54` went from 0 to 10 submitted plans and no artifact held the input, so the
// cause was reconstructed by hand from a session record, wrongly, three times in one day. The runner drives a real game
// and cannot be unit-run, so what is checkable here is the wiring: the manifest comes from the shared builder, reads
// THIS run's session record, runs on the one assembly every exit path uses, and lands beside the result.

test("the input manifest is written beside the result, from the one assembly every exit uses", () => {
  assert.match(SOURCE, /import \{ writeInputManifest \} from "\.\.\/core\/input-manifest\.mjs";/u);
  const assembly = SOURCE.slice(
    SOURCE.indexOf("async function buildRunResult({"),
    SOURCE.indexOf("async function writeRunBundle({"),
  );
  assert.match(assembly, /result\.inputManifest = writeInputManifest\(\{/u);
  // The record this run bound - the same binding the player-text reading uses - never a neighbour's.
  assert.match(assembly, /sessionPath: runSessionRecord\.path \?\? null,/u);
  // Beside the result both the launcher and the iteration loop read, and before that result is written so the result
  // itself carries what the manifest says.
  assert.match(assembly, /resultPath: RESULT_FILE \}\);/u);
  assert.ok(
    assembly.indexOf("writeInputManifest({") < assembly.indexOf("await writeFile(RESULT_FILE"),
    "the manifest must be written before the result that reports it",
  );
  // And the refusals that keep a missing manifest from reading as a run handed nothing.
  const builder = readFileSync(new URL("../core/input-manifest.mjs", import.meta.url), "utf8");
  assert.match(builder, /session_record_not_bound/u);
  assert.match(builder, /input_manifest_empty/u);
});
