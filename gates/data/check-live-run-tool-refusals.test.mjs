// red-proof: history the live-run roots in `.live-runs`. `2026-11-09T07-25-10-632Z-multiday_routine` settles plans `partial`
// after dropping `plant_seed` steps (`dropped[]` entries published as OBJECTS), `2026-11-18T14-41-27-250Z-multiday_routine`
// refuses `observation_selection_unknown_kind:warps`, and 2,394 `stardew_search_interactions` answers in the same tree carry
// `{actions: []}`. The gate this replaced held seven hand-written codes and fired only on three CONSECUTIVE refusals of one
// tool, so it read every one of those runs as clean; each direction below is red under the old reading and green here only
// when the family it names is the family that failed. The split it cannot see either: `multiplayer-loop-cf23f2ae` carries
// one `stardew_observe` answer that is Pi's schema report on `select.0.limit`, which both a list of tool names and a single
// `isError` counter call `tool_call_error` - a call the tool never ran and so never threw. `multiplayer-loop-8c2aa04d`
// (round 28) read `dropped_steps 11 vs limit 0` for a plan answer that ADDRESSED all eleven
// (`n17:plant_seed@46,23:plan_script_tile_sown_twice:...`): the count of dropped steps was the wrong population for an
// invariant about whether a step can be named, and the two directions on either side of that reading are below.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  auditToolRefusals,
  droppedStepAccount,
  exitCodeForVerdict,
  formatAudit,
  frictionFindings,
  REASON_FAMILIES,
} from "./check-live-run-tool-refusals.mjs";
import {
  summarizeHostToolFrictionFromEntries,
  TOOL_ARGUMENTS_REJECTED_BY_SCHEMA,
  unionHostToolFriction,
} from "../../tools/lib/host-tool-friction.mjs";

const call = (id, name, args) => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
});

const answer = (id, toolName, details) => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId: id,
    toolName,
    details,
    content: [{ type: "text", text: JSON.stringify(details) }],
  },
});

/** The result shape `createErrorToolResult` writes: no payload of its own, `isError`, and the failure text alone. */
const errorAnswer = (id, toolName, text) => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId: id,
    toolName,
    details: {},
    isError: true,
    content: [{ type: "text", text }],
  },
});

/** The report Pi's `validateToolArguments` throws, copied from the record of `multiplayer-loop-cf23f2ae`. */
const SCHEMA_REPORT =
  'Validation failed for tool "stardew_observe":\n  - select.0.limit: schema is false\n' +
  "  - select.0: must not have additional properties\n\nReceived arguments:\n" +
  '{\n  "select": [\n    {\n      "limit": 64,\n      "x": {\n        "from": 48,\n        "to": 58\n      },\n      "y": {\n        "from": 13,\n        "to": 34\n      }\n    }\n  ]\n}';

/** A run root holding exactly the session records handed in, written the way the Host writes them. */
function runRoot(records) {
  const root = mkdtempSync(join(tmpdir(), "friction-audit-"));
  mkdirSync(join(root, "surface-sessions", "game-1", "sessions"), { recursive: true });
  for (const [name, entries] of Object.entries(records))
    writeFileSync(
      join(root, "surface-sessions", "game-1", "sessions", name),
      `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
  return root;
}

/** The finding one set of records produces, read through the same union, the same answer account and the same findings. */
function findingOf(entries, id) {
  const findings = frictionFindings(
    unionHostToolFriction([summarizeHostToolFrictionFromEntries(entries)]),
    droppedStepAccount(entries),
  );
  const finding = findings.find((candidate) => candidate.id === id);
  assert.notEqual(finding, undefined, `no finding named ${id}: ${findings.map((c) => c.id).join(",")}`);
  return finding;
}

/** One plan answer, as the compiler writes it: the account of what became of every call the author wrote. */
function planAnswer(id, details) {
  return [call(id, "stardew_plan_work", { script: "plant + water" }), answer(id, "stardew_plan_work", details)];
}

test("a dropped step the plan answer names is not silent, and the gate counts the steps it does not name", () => {
  // The reading this gate was written to fix, from `multiplayer-loop-8c2aa04d`: eleven dropped steps, each addressed the way
  // a receipt addresses a node - `n<call>:<action>@<tile>:<its own code>` - and a gate that counted the eleven was failing a
  // plan the model could act on. The invariant is the NAMING, not the count.
  const addressed = findingOf(
    planAnswer("p1", {
      planStatus: "partial",
      accepted: true,
      acceptedStepsCount: 2,
      droppedCount: 3,
      dropped: [
        "n17:plant_seed@46,23:plan_script_tile_sown_twice:seedTargets:46,23:sown_by=n01:rows_for_tile=3",
        "n18:plant_seed@46,24:plan_script_tile_sown_twice:seedTargets:46,24:sown_by=n02:rows_for_tile=2",
        "n27:plant_seed@46,23:plan_script_orphaned_by_a_refused_predecessor:n27:plant_seed:n17:plant_seed",
      ],
    }),
    "dropped_steps",
  );
  // Three entries, three counted steps (the answer says so), and each one names its node and its own code.
  assert.equal(addressed.observed, 0);
  assert.equal(addressed.verdict, "passed");
  assert.equal(
    droppedStepAccount(planAnswer("p1", { planStatus: "partial", droppedCount: 3, dropped: [] })).examined,
    3,
  );

  // The shape `794b7e9fb` was written against: a plan that settles `partial` and says only HOW MANY steps it dropped.
  const counted = findingOf(
    planAnswer("p2", { planStatus: "partial", accepted: true, acceptedStepsCount: 2, droppedCount: 3, dropped: [] }),
    "dropped_steps",
  );
  assert.equal(counted.observed, 3);
  assert.equal(counted.verdict, "failed");
  assert.equal(counted.limit, 0);
  assert.deepEqual(counted.top, [{ code: "dropped_step_unnamed:unidentified", count: 3 }]);

  // A step the answer names but gives no code is half a name: the node is findable, the refusal is not.
  const halfNamed = findingOf(
    planAnswer("p3", {
      planStatus: "partial",
      accepted: true,
      droppedCount: 2,
      dropped: [
        "n05:plan_script_argument_not_canonical:harvest_crop.expectedQualifiedItemId:got:missing",
        "n06:cut_weeds@52,20",
      ],
    }),
    "dropped_steps",
  );
  assert.deepEqual(halfNamed.top, [{ code: "dropped_step_unnamed:n06", count: 1 }]);

  // The object shape is the one 143 real session files carry, and it addresses its step too (`call` + `reasonCode`).
  const objectShaped = findingOf(
    planAnswer("p4", {
      planStatus: "partial",
      accepted: true,
      droppedCount: 1,
      dropped: [{ call: 2, actionId: "plant_seed", reasonCode: "plan_script_missing_argument:plant_seed.slot" }],
    }),
    "dropped_steps",
  );
  assert.equal(objectShaped.observed, 0);

  // A count larger than the list the answer carried is the same silence with a different cause: the answer rendered fewer
  // steps than it says it dropped, so the rest exist only as a number.
  const truncated = findingOf(
    planAnswer("p5", {
      planStatus: "partial",
      accepted: true,
      droppedCount: 4,
      droppedOmitted: 2,
      dropped: [
        "n01:break_rock@51,17:plan_script_argument_not_canonical:break_rock.slot:got:missing",
        "n02:break_rock@43,20:plan_script_argument_not_canonical:break_rock.slot:got:missing",
      ],
    }),
    "dropped_steps",
  );
  assert.equal(truncated.observed, 2);
  assert.deepEqual(truncated.top, [{ code: "dropped_step_unnamed:unidentified", count: 2 }]);

  // A plan that settled clean is not a drop, in the other direction - and the ranking the reader sees still names the
  // code the parser derives, so a passing run teaches where the model stumbled.
  assert.equal(
    findingOf(
      planAnswer("p6", { planStatus: "compiled", accepted: true, acceptedStepsCount: 2, droppedCount: 0, dropped: [] }),
      "dropped_steps",
    ).verdict,
    "passed",
  );
  const root = runRoot({
    "s1.jsonl": planAnswer("p7", {
      planStatus: "partial",
      accepted: true,
      droppedCount: 1,
      dropped: [{ call: 2, actionId: "plant_seed", reasonCode: "plan_script_missing_argument:plant_seed.slot" }],
    }),
  });
  const reading = auditToolRefusals({ root });
  assert.equal(reading.top.droppedReasons[0].code, "plan_script_missing_argument:plant_seed.slot");
  assert.equal(reading.top.droppedReasons[0].count, 1);
  rmSync(root, { recursive: true, force: true });
});

test("a drop the two readers of one plan answer disagree about is its own defect, not a quiet zero", () => {
  // An answer the parser never reaches - a result whose call is not in the record - is a step the friction reading counts
  // zero of and the answer account counts one of. Either number could be trusted; the gate refuses to trust either, and
  // names both, because a silent undercount here is exactly the silence this finding exists to end.
  const root = runRoot({
    "s1.jsonl": [
      call("o1", "stardew_observe", {}),
      answer("o1", "stardew_observe", { available: true }),
      answer("p1", "stardew_plan_work", {
        planStatus: "partial",
        accepted: true,
        droppedCount: 1,
        dropped: ["n05:cut_weeds@52,20:plan_script_tile_sown_twice:seedTargets:52,20"],
      }),
    ],
  });
  const reading = auditToolRefusals({ root });
  assert.equal(reading.reading.planWork.droppedSteps, 0);
  assert.equal(reading.drops.examined, 1);
  assert.equal(reading.drops.named, 1);
  const finding = reading.findings.find((candidate) => candidate.id === "dropped_steps");
  assert.equal(finding.observed, 1);
  assert.equal(finding.verdict, "failed");
  assert.deepEqual(finding.top, [{ code: "dropped_step_population_drift:answers_1:parser_0", count: 1 }]);
  // AND IT PRINTS THE POPULATION BESIDE THE COUNT IT NAMED, so a green line still says how large the population was.
  assert.ok(
    formatAudit(reading).some((line) => line.includes("examined 1 dropped step(s) · named 1")),
    formatAudit(reading).join("\n"),
  );
  rmSync(root, { recursive: true, force: true });
});

test("the seven string families are gone: a refusal is sorted by its own prefix and a new code still fails", () => {
  const refusal = (reasonCode) =>
    findingOf(
      [call("p1", "stardew_observe", {}), answer("p1", "stardew_observe", { reasonCode, accepted: false })],
      REASON_FAMILIES.find((family) => family.matches.test(reasonCode)).id,
    );
  // `observation_selection_unknown_kind:fishableWaterTiles` - the spatial hallucination one family over from `toolSlots`.
  assert.equal(refusal("observation_selection_unknown_kind:fishableWaterTiles").observed, 1);
  // `plan_script_unknown_argument:navigate_to_destination.kind` - the model flattened `{destination:{...}}`.
  assert.equal(refusal("plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination").observed, 1);
  // `plan_script_threw:ReferenceError` - a thrown script is not a refusal code a list can hold.
  assert.equal(refusal("plan_script_threw:ReferenceError").observed, 1);
  // A thrown tool call itself.
  assert.equal(refusal("tool_call_error").observed, 1);
  // The catch-all: a code from a family nobody has named yet is counted, printed and failed on, never skipped.
  const newFamily = refusal("something_the_host_learned_to_say_last_week");
  assert.equal(newFamily.observed, 1);
  assert.equal(newFamily.verdict, "failed");
  assert.deepEqual(
    newFamily.top.map((entry) => entry.code),
    ["something_the_host_learned_to_say_last_week"],
  );
});

test("a resource budget and an in-flight plan are their own findings, not ordinary compiler argument errors", () => {
  const planRefusal = (reasonCode) =>
    findingOf(
      [
        call("p1", "stardew_plan_work", { script: "x" }),
        answer("p1", "stardew_plan_work", { planStatus: "refused", accepted: false, reasonCode }),
      ],
      REASON_FAMILIES.find((family) => family.matches.test(reasonCode)).id,
    );
  assert.equal(planRefusal("plan_script_exceeds_the_seeds_held:(O)472:planned=2:held=0").observed, 1);
  assert.equal(planRefusal("plan_script_not_enough_water:planned=55:held=40").observed, 1);
  assert.equal(planRefusal("active_plan_in_flight:plan_7f21:pass_stopActive_true_to_replace").observed, 1);
  // The two prefixes are ordered: a resource refusal must not be read as the ordinary `plan_script` family.
  assert.equal(
    findingOf(
      [
        call("p1", "stardew_plan_work", { script: "x" }),
        answer("p1", "stardew_plan_work", {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_not_enough_water:planned=55:held=40",
        }),
      ],
      "plan_script",
    ).observed,
    0,
  );
});

test("a call the harness refused on its schema is not a tool that threw, and the gate says which of the three it was", () => {
  const refusedArguments = [
    call("p1", "stardew_observe", { select: [{ limit: 64, x: { from: 48, to: 58 }, y: { from: 13, to: 34 } }] }),
    errorAnswer("p1", "stardew_observe", SCHEMA_REPORT),
  ];
  const rejected = findingOf(refusedArguments, TOOL_ARGUMENTS_REJECTED_BY_SCHEMA);
  assert.equal(rejected.observed, 1);
  assert.equal(rejected.verdict, "failed");
  assert.equal(rejected.limit, 0);
  // The tool never ran, so the tool cannot be blamed: the same record used to be counted as `tool_call_error`.
  assert.equal(findingOf(refusedArguments, "tool_call_error").observed, 0);

  const threw = [
    call("p2", "stardew_observe", { select: [] }),
    errorAnswer("p2", "stardew_observe", "TypeError: Cannot read properties of undefined (reading 'length')"),
  ];
  assert.equal(findingOf(threw, "tool_call_error").observed, 1);
  assert.equal(findingOf(threw, TOOL_ARGUMENTS_REJECTED_BY_SCHEMA).observed, 0);

  // Two thresholds, printed apart, because the fixes have nothing in common.
  const root = runRoot({
    "s1.jsonl": [
      call("p1", "stardew_observe", { select: [{ limit: 64 }] }),
      errorAnswer("p1", "stardew_observe", SCHEMA_REPORT),
    ],
  });
  const reading = auditToolRefusals({ root });
  assert.equal(reading.verdict, "failed");
  assert.match(reading.reason, /^tool_arguments_rejected_by_schema:1>0/u);
  assert.doesNotMatch(reading.reason, /tool_call_error/u);
  const thresholds = formatAudit(reading).find((line) => line.includes("thresholds "));
  assert.ok(thresholds.includes(`${TOOL_ARGUMENTS_REJECTED_BY_SCHEMA}=0`), thresholds);
  assert.ok(thresholds.includes("tool_call_error=0"), thresholds);
  rmSync(root, { recursive: true, force: true });
});

test("a tool's own failure text that merely reads like a validator report is not called a schema refusal", () => {
  const ownSentence = [
    call("p1", "stardew_observe", {}),
    errorAnswer("p1", "stardew_observe", 'Validation failed for tool "stardew_observe": the farm is asleep, try again'),
  ];
  assert.equal(findingOf(ownSentence, "tool_call_error").observed, 1);
  assert.equal(findingOf(ownSentence, TOOL_ARGUMENTS_REJECTED_BY_SCHEMA).observed, 0);
});

test("a discovery answer of `{actions: []}` is a zero-match query, and its query comes from the call's arguments", () => {
  const root = runRoot({
    "s1.jsonl": [
      call("d1", "stardew_search_interactions", { query: "move" }),
      answer("d1", "stardew_search_interactions", { actions: [] }),
      call("d2", "stardew_search_interactions", { query: "twig" }),
      answer("d2", "stardew_search_interactions", { actions: [{ actionId: "remove_placed_item" }] }),
    ],
  });
  const reading = auditToolRefusals({ root });
  const zeroMatch = reading.findings.find((finding) => finding.id === "zero_match_discovery");
  assert.equal(zeroMatch.observed, 1);
  assert.equal(reading.reading.discovery.calls, 2);
  assert.deepEqual(
    reading.top.zeroMatchQueries.map((entry) => entry.code),
    ["stardew_search_interactions:move"],
  );
  // A run that never asked a discovery tool has not measured "nothing matched": the reading says so instead of a zero.
  const noDiscovery = findingOf(
    [call("o1", "stardew_observe", {}), answer("o1", "stardew_observe", { available: true })],
    "zero_match_discovery",
  );
  assert.equal(noDiscovery.verdict, "not_measured");
  rmSync(root, { recursive: true, force: true });
});

test("a clean run passes and still prints its thresholds and Top 3, so a green run teaches the reader something", () => {
  const root = runRoot({
    "s1.jsonl": [
      call("o1", "stardew_observe", {}),
      answer("o1", "stardew_observe", { available: true }),
      call("p1", "stardew_plan_work", { script: "x" }),
      answer("p1", "stardew_plan_work", {
        planStatus: "compiled",
        accepted: true,
        acceptedStepsCount: 1,
        droppedCount: 0,
        dropped: [],
      }),
      call("d1", "stardew_search_interactions", { query: "twig" }),
      answer("d1", "stardew_search_interactions", { actions: [{ actionId: "remove_placed_item" }] }),
    ],
  });
  const reading = auditToolRefusals({ root });
  assert.equal(reading.verdict, "passed");
  assert.equal(reading.examined, 0);
  const lines = formatAudit(reading);
  assert.ok(
    lines.some((line) => line.includes("thresholds dropped_steps=0")),
    lines.join("\n"),
  );
  assert.ok(
    lines.some((line) => line.includes("top refusal reasons: (none)")),
    lines.join("\n"),
  );
  assert.ok(
    lines.some((line) => line.includes("top dropped reasons: (none)")),
    lines.join("\n"),
  );
  rmSync(root, { recursive: true, force: true });
});

test("a failed run names every family it failed on, in one line, with its Top 3 reason codes", () => {
  const root = runRoot({
    "s1.jsonl": [
      call("p1", "stardew_plan_work", { script: "x" }),
      answer("p1", "stardew_plan_work", {
        planStatus: "refused",
        accepted: false,
        reasonCode: "plan_script_empty_no_builder_call",
      }),
      call("p2", "stardew_observe", {}),
      answer("p2", "stardew_observe", { reasonCode: "observation_selection_unknown_kind:warps", accepted: false }),
    ],
  });
  const reading = auditToolRefusals({ root });
  assert.equal(reading.verdict, "failed");
  assert.match(reading.reason, /^observation_selection:1>0 · plan_script:1>0/u);
  assert.match(reading.reason, /plan_script_empty_no_builder_call x1/u);
  assert.match(reading.reason, /observation_selection_unknown_kind:warps x1/u);
  // The failed findings carry the reason their limit is that number; a passing one does not need it printed.
  const failed = reading.findings.filter((finding) => finding.verdict === "failed").map((finding) => finding.id);
  assert.deepEqual(failed, ["observation_selection", "plan_script"]);
  rmSync(root, { recursive: true, force: true });
});

test("a run that measured nothing says which nothing: no session file, or none that carried a turn", () => {
  const empty = mkdtempSync(join(tmpdir(), "friction-audit-empty-"));
  const unmeasured = auditToolRefusals({ root: empty });
  assert.equal(unmeasured.verdict, "not_measured");
  assert.equal(unmeasured.reason, "no_session_files_under_this_run_root");
  // AND IT BLOCKS. A gate that exits zero on a population it could not read is indistinguishable from a green one.
  assert.equal(exitCodeForVerdict(unmeasured.verdict), 1);
  // A record the run wrote before the model said anything is a different nothing, with a different reason.
  const silent = runRoot({ "s1.jsonl": [answer("x1", "stardew_observe", { available: true })] });
  const silentReading = auditToolRefusals({ root: silent });
  assert.equal(silentReading.verdict, "not_measured");
  assert.match(silentReading.reason, /^no_session_record_carried_an_assistant_turn:/u);
  assert.equal(exitCodeForVerdict(silentReading.verdict), 1);
  // The genuine zero is the other thing: measured, `examined 0`, and green.
  assert.equal(exitCodeForVerdict("passed"), 0);
  assert.equal(exitCodeForVerdict("failed"), 1);
  for (const path of [empty, silent]) rmSync(path, { recursive: true, force: true });
});
