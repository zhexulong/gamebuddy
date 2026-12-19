import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  summarizeHostToolFriction,
  summarizeHostToolFrictionFromEntries,
  TOOL_ARGUMENTS_REJECTED_BY_SCHEMA,
  toHostSystemFindingEvents,
} from "./host-tool-friction.mjs";
import { summarizeSystemFindings } from "./system-findings.mjs";

function assistantToolCall(id, name, args) {
  return JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: args }],
    },
  });
}

function toolResult(id, toolName, detailsOrText) {
  const isText = typeof detailsOrText === "string";
  return JSON.stringify({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: id,
      toolName,
      content: [{ type: "text", text: isText ? detailsOrText : JSON.stringify(detailsOrText) }],
      ...(isText ? {} : { details: detailsOrText }),
    },
  });
}

test("unbound or missing session files report not_measured rather than zero friction", () => {
  assert.deepEqual(summarizeHostToolFriction(null, { unboundReason: "session_unbound" }).state, "not_measured");
  assert.equal(summarizeHostToolFriction(null, { unboundReason: "session_unbound" }).reason, "session_unbound");
  const missing = summarizeHostToolFriction(join(tmpdir(), "definitely-missing-session.jsonl"));
  assert.equal(missing.state, "not_measured");
  assert.match(missing.reason, /^session_file_missing:/u);
});

test("detects plan refusals, partial dropped steps, zero-match discovery, and repeated retries and feeds systemFindings", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-friction-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        assistantToolCall("c1", "stardew_plan_work", {
          script: "for (const d of (snapshot.debrisTargets || [])) builder.sweep_scythe(d);",
        }),
        toolResult("c1", "stardew_plan_work", {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_empty_no_builder_call",
          snapshotReads: { collections: ["debrisTargets[0]"], emptyReadings: ["debrisTargets"] },
        }),
        assistantToolCall("c2", "stardew_plan_work", {
          script: "for (const d of (snapshot.debrisTargets || [])) builder.sweep_scythe(d);",
        }),
        toolResult("c2", "stardew_plan_work", {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_empty_no_builder_call",
          snapshotReads: { collections: ["debrisTargets[0]"], emptyReadings: ["debrisTargets"] },
        }),
        assistantToolCall("c3", "stardew_search_interactions", { query: "twig" }),
        toolResult("c3", "stardew_search_interactions", { query: "twig", match: "all_words", count: 0, actions: [] }),
        assistantToolCall("c3b", "stardew_observe", { select: [{ kinds: ["toolSlots"] }] }),
        toolResult("c3b", "stardew_observe", {
          reasonCode: "observation_selection_unknown_kind:toolSlots",
          accepted: false,
        }),
        assistantToolCall("c4", "stardew_plan_work", { script: "plant + water" }),
        toolResult("c4", "stardew_plan_work", {
          planStatus: "partial",
          accepted: true,
          droppedCount: 2,
          dropped: [
            "n05:plan_script_tile_sown_twice:seedTargets:52,32:sown_by=n01",
            "n11:plan_script_unknown_argument:water_crop.slot:allowed:x,y,expectedTargetId,charge",
          ],
        }),
      ].join("\n"),
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.state, "measured");
    assert.equal(friction.planWork.calls, 3);
    assert.equal(friction.planWork.refused, 2);
    assert.equal(friction.planWork.partialWithDrops, 1);
    assert.equal(friction.planWork.droppedSteps, 2);
    assert.deepEqual(friction.planWork.refusalReasonCounts, { plan_script_empty_no_builder_call: 2 });
    assert.deepEqual(friction.planWork.droppedReasonCounts, {
      "plan_script_tile_sown_twice:seedTargets": 1,
      "plan_script_unknown_argument:water_crop.slot": 1,
    });
    assert.deepEqual(friction.planWork.emptyReadCollections, { debrisTargets: 2 });
    assert.equal(friction.discovery.zeroMatchCount, 1);
    assert.equal(friction.discovery.zeroMatchQueries[0].query, "twig");
    assert.equal(friction.toolRefusals.count, 1);
    assert.deepEqual(friction.toolRefusals.reasonCounts, { "observation_selection_unknown_kind:toolSlots": 1 });
    assert.equal(friction.repeatedCalls.count, 1);

    const findings = summarizeSystemFindings(toHostSystemFindingEvents(friction));
    assert.ok(findings.rejectedCount >= 6);
    assert.ok(findings.findings.some((f) => f.id === "rejection_observed"));
    assert.equal(findings.reasonSummaries.plan_script_empty_no_builder_call, 2);
    assert.equal(findings.reasonSummaries["plan_script_unknown_argument:water_crop.slot"], 1);
    assert.equal(findings.reasonSummaries["host_discovery_zero_match:stardew_search_interactions"], 1);
    assert.equal(findings.reasonSummaries["observation_selection_unknown_kind:toolSlots"], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE THREE FAILURES `isError: true` CARRIES ARE THREE DIFFERENT FAILURES.
 *
 * MEASURED 2026-12-11 on `multiplayer-loop-cf23f2ae` (`stardew_observe`): the model wrote `limit` inside a `select` item
 * (`{select:[{limit:64, x:{...}, y:{...}}]}`) instead of at the top of the call. Pi validates a call against the tool's
 * closed `parameters` before `execute` and answered
 * `select.0.limit: schema is false · select.0: must not have additional properties`, and this reader wrote
 * `tool_call_error` - the same code a tool that THREW writes, whose fix is nothing like it. The split is read from the
 * result shape each producer writes, never from a list of tool names: Pi's schema report carries two anchors from its own
 * template, a typed refusal carries a `reasonCode`, and everything else that answered `isError` is the tool itself.
 */
test("a schema refusal, a typed refusal and a thrown tool are three codes, read from the result each producer writes", () => {
  const errorResult = (id, toolName, text, details = {}) =>
    JSON.stringify({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName,
        details,
        isError: true,
        content: [{ type: "text", text }],
      },
    });
  const dir = mkdtempSync(join(tmpdir(), "host-friction-shapes-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    writeFileSync(
      sessionPath,
      [
        assistantToolCall("c1", "stardew_observe", { select: [{ limit: 64 }] }),
        errorResult(
          "c1",
          "stardew_observe",
          'Validation failed for tool "stardew_observe":\n  - select.0.limit: schema is false\n' +
            '  - select.0: must not have additional properties\n\nReceived arguments:\n{\n  "select": []\n}',
        ),
        assistantToolCall("c2", "stardew_observe", {}),
        errorResult("c2", "stardew_observe", "TypeError: Cannot read properties of undefined (reading 'length')"),
        assistantToolCall("c3", "stardew_observe", { select: [{ kinds: ["warps"] }] }),
        errorResult("c3", "stardew_observe", "observation_selection_unknown_kind:warps", {
          reasonCode: "observation_selection_unknown_kind:warps",
          accepted: false,
        }),
        assistantToolCall("c4", "stardew_observe", {}),
        errorResult("c4", "stardew_observe", 'Validation failed for tool "stardew_observe": the farm is asleep'),
      ].join("\n"),
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.state, "measured");
    assert.deepEqual(friction.toolRefusals.reasonCounts, {
      [TOOL_ARGUMENTS_REJECTED_BY_SCHEMA]: 1,
      tool_call_error: 2,
      "observation_selection_unknown_kind:warps": 1,
    });
    // The count is every refused call, so naming the class apart never drops one.
    assert.equal(friction.toolRefusals.count, 4);
    // `tool_call_error` keeps the thrown tool AND the tool that answered an error with no code: Pi writes both as the same
    // result, and nothing in the artefact can tell them apart. The halves of Pi's template CAN be told apart, and c4
    // proves it: a sentence that merely opens with `Validation failed for tool` is not the report.
    assert.deepEqual(
      friction.events.filter((event) => event.reasonCode === TOOL_ARGUMENTS_REJECTED_BY_SCHEMA).length,
      1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("genuine zero friction reports measured cleanly with zero findings", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-friction-clean-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        assistantToolCall("c1", "stardew_search_interactions", { query: "twig" }),
        toolResult("c1", "stardew_search_interactions", {
          query: "twig",
          count: 1,
          actions: [{ actionId: "remove_placed_item" }],
        }),
        assistantToolCall("c2", "stardew_plan_work", { script: "ok" }),
        toolResult("c2", "stardew_plan_work", {
          planStatus: "compiled",
          accepted: true,
          acceptedStepsCount: 1,
          droppedCount: 0,
          dropped: [],
        }),
      ].join("\n"),
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.state, "measured");
    assert.equal(friction.planWork.refused, 0);
    assert.equal(friction.planWork.partialWithDrops, 0);
    assert.equal(friction.discovery.zeroMatchCount, 0);
    assert.equal(friction.repeatedCalls.count, 0);
    assert.equal(summarizeSystemFindings(toHostSystemFindingEvents(friction)).rejectedCount, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A TURN THAT DIED IS FRICTION. Measured 2026-12-10: `action_policy_catalogue_not_installed` ended the assistant turn 11 times in
 * `337333d7`, 15 in `36a999cc`, 16 in `a5a59ddf` and 26 in `86d47ab2`, executing no tool at all - and every friction reading was
 * zero, because the reader only looked at `toolCall` parts. This test fails on that reader: it feeds one error turn and one
 * healthy turn and demands the error be counted, named and reachable as a system finding.
 */
test("a turn that stopped with an error is counted, named, and reaches the system findings", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-tool-friction-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    writeFileSync(
      sessionPath,
      [
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            stopReason: "error",
            errorMessage: "action_policy_catalogue_not_installed",
            content: [],
          },
        }),
        assistantToolCall("call-1", "stardew_observe", {}),
        toolResult("call-1", "stardew_observe", { accepted: true }),
        JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stop", content: [] } }),
      ].join("\n"),
      "utf8",
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.turnErrors.count, 1, "one assistant turn stopped with stopReason=error");
    assert.equal(friction.turnErrors.reasonCounts.action_policy_catalogue_not_installed, 1);
    assert.deepEqual(friction.turnErrors.items[0], {
      code: "action_policy_catalogue_not_installed",
      message: "action_policy_catalogue_not_installed",
    });

    const findings = summarizeSystemFindings(toHostSystemFindingEvents(friction));
    assert.ok(
      findings.rejectedCount >= 1,
      "an error turn that executed no tool is the shape a run report cannot otherwise see",
    );
    assert.ok(
      JSON.stringify(findings).includes("host_turn_error:action_policy_catalogue_not_installed"),
      "the finding names the error the runtime wrote down",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A REJECTED SUBMISSION IS A REFUSAL, AND `planStatus: "compiled"` DOES NOT SAY OTHERWISE.
 *
 * <p>
 * MEASURED on run `2a38ff31`: five `stardew_plan_work` answers were `{accepted: false, submitted: "rejected",
 * planStatus: "compiled", verification: {diagnostics: [{code: "plan_action_not_composable_ahead:<action>:modal"}]}}` -
 * the plan compiled and the Mod refused it at submit - and the reader counted every one of them as accepted because
 * `planStatus` said `compiled`. The run reported 9 refusals where it had 14, and `plan_action_not_composable_ahead`
 * appeared in no report at all.
 * </p>
 *
 * <p>
 * The two payloads beside it are the other halves of the same rule: the ACCEPTED submission carries the same
 * `planStatus: "compiled"` (so `compiled` cannot be the discriminator), and the refused-at-compile answer carries
 * `accepted: false` with no `submitted` (so the verdict field decides, not the shape of the reason).
 * </p>
 */
test("a submission the Mod rejected is refused and named even though a plan was compiled", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-friction-rejected-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        assistantToolCall("r1", "stardew_plan_work", { script: "builder.dismiss_modal(); builder.pass()" }),
        toolResult("r1", "stardew_plan_work", {
          accepted: false,
          submitted: "rejected",
          planStatus: "compiled",
          programId: "plan_121_2e00890dc3c3e41d",
          snapshotRevision: 121,
          verification: {
            catalogRevision: 1,
            rejectedNodeIds: ["n01"],
            rejectedNodeIdsCount: 1,
            rejectedNodeIdsOmitted: 0,
            diagnostics: [
              {
                severity: "error",
                code: "plan_action_not_composable_ahead:dismiss_modal:modal",
                nodeId: "n01",
                path: "",
                message:
                  "another programme still has nodes to run, so an action that acts on an open menu would run a node later than the menu that was read",
              },
            ],
            diagnosticsCount: 1,
            diagnosticsOmitted: 0,
          },
        }),
        assistantToolCall("r2", "stardew_plan_work", { script: "builder.sweep_scythe(d)" }),
        toolResult("r2", "stardew_plan_work", {
          accepted: true,
          submitted: "accepted",
          planStatus: "compiled",
          programId: "plan_543_1c58595d22e6d1f6",
          snapshotRevision: 543,
        }),
        assistantToolCall("r3", "stardew_plan_work", { script: "builder.plant(seed)" }),
        toolResult("r3", "stardew_plan_work", {
          planStatus: "refused",
          accepted: false,
          reasonCode: "active_plan_in_flight:plan_111_491b23ea480c50b6:pass_stopActive_true_to_replace",
          acceptedStepsCount: 8,
          droppedCount: 0,
          dropped: [],
        }),
      ].join("\n"),
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.planWork.calls, 3);
    assert.equal(friction.planWork.refused, 2, "a rejected submission and a refused compile are both refusals");
    assert.equal(friction.planWork.accepted, 1, "one of the three submissions really was accepted");
    assert.deepEqual(friction.planWork.refusalReasonCounts, {
      "plan_action_not_composable_ahead:dismiss_modal:modal": 1,
      "active_plan_in_flight:plan_111_491b23ea480c50b6:pass_stopActive_true_to_replace": 1,
    });

    const findings = summarizeSystemFindings(toHostSystemFindingEvents(friction));
    assert.equal(findings.reasonSummaries["plan_action_not_composable_ahead:dismiss_modal:modal"], 1);
    assert.ok(
      findings.findings.some((finding) => finding.id === "rejection_observed"),
      "the refusal reaches systemFindings instead of vanishing into the accepted count",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE CONSTRAINT ON THE RULE ABOVE: a diagnostic does not make a submission a refusal.
 *
 * <p>
 * An ACCEPTED submission can carry diagnostics too, and reading their presence as a refusal would invent a refusal
 * population the Mod never stated. The verdict fields decide, and nothing else.
 * </p>
 */
test("an accepted submission carrying a diagnostic stays accepted", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-friction-accepted-diagnostic-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        assistantToolCall("a1", "stardew_plan_work", { script: "builder.sweep_scythe(d)" }),
        toolResult("a1", "stardew_plan_work", {
          accepted: true,
          submitted: "accepted",
          planStatus: "compiled",
          programId: "plan_543_1c58595d22e6d1f6",
          snapshotRevision: 543,
          verification: {
            diagnostics: [
              {
                severity: "warning",
                code: "plan_action_not_composable_ahead:dismiss_modal:modal",
                nodeId: "n01",
                path: "",
                message: "a warning beside a plan the Mod ran",
              },
            ],
            diagnosticsCount: 1,
            diagnosticsOmitted: 0,
          },
        }),
      ].join("\n"),
    );

    const friction = summarizeHostToolFriction(sessionPath);
    assert.equal(friction.planWork.calls, 1);
    assert.equal(friction.planWork.accepted, 1);
    assert.equal(friction.planWork.refused, 0);
    assert.deepEqual(friction.planWork.refusalReasonCounts, {});
    assert.equal(summarizeSystemFindings(toHostSystemFindingEvents(friction)).rejectedCount, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE POPULATION, NOT THE THREE PAYLOADS. `0c8098b33` fixed one measured shape and pinned it with hand-written cases, which
 * leaves the next field combination free to fall into the accepted bucket the same way `planStatus: "compiled"` did.
 *
 * This walks the CROSS-PRODUCT of the fields the producer varies on a plan-work answer and asserts the rule for every member
 * that is a plan envelope at all (`isPlanEnvelope`: it must publish `planStatus`, or a drop list - a payload with none of
 * those is not this reader's subject and is deliberately not counted here). Any member that states `accepted: false`, or
 * `submitted: "rejected"`, or `planStatus: "refused"` is a refusal and never a success.
 */
test("every plan envelope the producer can state is classified by its own verdict, across the field cross-product", () => {
  const acceptedDomain = [true, false, undefined];
  const submittedDomain = ["accepted", "rejected", undefined];
  const planStatusDomain = ["compiled", "refused", "partial"];
  const combinations = [];
  for (const accepted of acceptedDomain)
    for (const submitted of submittedDomain)
      for (const planStatus of planStatusDomain) combinations.push({ accepted, submitted, planStatus });

  const examined = [];
  const misclassified = [];
  for (const combination of combinations) {
    const isRefusal =
      combination.accepted === false || combination.submitted === "rejected" || combination.planStatus === "refused";
    if (!isRefusal) continue;
    const payload = {
      planStatus: combination.planStatus,
      acceptedStepsCount: 4,
      droppedCount: 0,
      programId: "plan_700_deadbeefdeadbeef",
      snapshotRevision: 700,
      verification: { diagnostics: [] },
    };
    if (combination.accepted !== undefined) payload.accepted = combination.accepted;
    if (combination.submitted !== undefined) payload.submitted = combination.submitted;

    const dir = mkdtempSync(join(tmpdir(), "host-friction-cross-product-"));
    const sessionPath = join(dir, "session.jsonl");
    try {
      writeFileSync(
        sessionPath,
        [
          assistantToolCall("x1", "stardew_plan_work", { script: "builder.sweep_scythe(d)" }),
          toolResult("x1", "stardew_plan_work", payload),
        ].join("\n"),
      );
      const friction = summarizeHostToolFriction(sessionPath);
      examined.push(combination);
      if (friction.planWork.accepted !== 0 || friction.planWork.refused < 1)
        misclassified.push({
          ...combination,
          accepted: friction.planWork.accepted,
          refused: friction.planWork.refused,
        });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  assert.equal(
    combinations.length,
    27,
    "3 x 3 x 3: a domain value added without a rule changes this count and fails here",
  );
  assert.ok(examined.length > 0, "blocked: no refusal combination was examined, so this measures nothing");
  assert.deepEqual(
    misclassified,
    [],
    `examined ${examined.length} refusal combination(s) of ${combinations.length}; these did not count as refusals: ` +
      JSON.stringify(misclassified),
  );
});

test("detects a no-action observation stretch and feeds no_action_exploration into systemFindings", () => {
  const stamp = (ts) => `2026-12-19T${ts.includes(":") ? ts : `13:07:${ts}`}.000Z`;
  const assistant = (ts, id, name, args = {}) => ({
    type: "message",
    timestamp: stamp(ts),
    message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
  });
  const result = (ts, id, name, details = {}, extra = {}) => ({
    type: "message",
    timestamp: stamp(ts),
    message: {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text: JSON.stringify(details) }],
      details,
      ...extra,
    },
  });
  const entries = [
    assistant("22", "o1", "stardew_observe", {}),
    result("22", "o1", "stardew_observe", { text: "<world-state>" }),
    assistant("26", "o2", "stardew_look_up", { query: "npcs", subject: "npcs" }),
    result("26", "o2", "stardew_look_up", { answer: { rows: [] } }),
    assistant("31", "o3", "stardew_look_up", { query: "affordances", subject: "affordances" }),
    result("31", "o3", "stardew_look_up", { answer: { groups: [] } }),
    assistant("35", "o4", "stardew_read_scene", { radius: 30 }),
    result("35", "o4", "stardew_read_scene", { affordances: [] }),
    assistant("45", "o5", "stardew_observe", {}),
    result("45", "o5", "stardew_observe", { text: "<world-state>" }),
    assistant("55", "o6", "stardew_observe", { select: [{ kinds: ["shopTargets"] }] }),
    result(
      "55",
      "o6",
      "stardew_observe",
      { reasonCode: "observation_selection_too_many_tiles:14541:4096" },
      { isError: true },
    ),
    assistant("13:08:01", "o7", "stardew_observe", { select: [{ kinds: ["shopTargets"], x: { from: 0, to: 50 } }] }),
    result("13:08:01", "o7", "stardew_observe", { selected: 0 }),
    assistant("13:08:08", "p1", "stardew_plan_work", { script: "builder.move_to_tile({ x: 28, y: 52 })" }),
    result("13:08:08", "p1", "stardew_plan_work", {
      accepted: true,
      planStatus: "compiled",
      acceptedStepsCount: 1,
      droppedCount: 0,
    }),
    assistant("13:08:18", "o8", "stardew_observe", {}),
    result("13:08:18", "o8", "stardew_observe", { text: "<world-state>" }),
    assistant("13:08:21", "o9", "stardew_read_scene", { radius: 20 }),
    result("13:08:21", "o9", "stardew_read_scene", { affordances: [] }),
    assistant("13:08:24", "o10", "stardew_look_up", { query: "npcs", subject: "npcs" }),
    result("13:08:24", "o10", "stardew_look_up", { answer: { rows: [] } }),
    assistant("13:08:27", "o11", "stardew_observe", { select: [{ kinds: ["shopTargets"], x: { from: 0, to: 20 } }] }),
    result("13:08:27", "o11", "stardew_observe", { selected: 0 }),
  ];
  const friction = summarizeHostToolFrictionFromEntries(entries);
  assert.equal(friction.noActionExploration.stretches, 1);
  assert.equal(friction.noActionExploration.items[0].calls, 7);
  assert.equal(friction.noActionExploration.items[0].rejected, 1);
  assert.ok(friction.noActionExploration.items[0].elapsedMs >= 15000);
  assert.deepEqual(friction.noActionExploration.items[0].tools, [
    "stardew_observe",
    "stardew_look_up",
    "stardew_read_scene",
  ]);

  const findings = summarizeSystemFindings([], {}, friction);
  const finding = findings.findings.find((item) => item.id === "no_action_exploration");
  assert.ok(finding, "the observation-only stretch must be reported in systemFindings");
  assert.equal(finding.component, "observation");
  assert.equal(finding.count, 1);
  assert.match(finding.detail, /7 calls/);

  const clean = summarizeSystemFindings(
    [],
    {},
    {
      state: "measured",
      events: [],
      noActionExploration: { stretches: 0, totalCalls: 0, maxCalls: 0, maxElapsedMs: 0, items: [] },
    },
  );
  assert.equal(
    clean.findings.some((item) => item.id === "no_action_exploration"),
    false,
  );
});

test("a quiet observation stretch while the game clock advances is waitingObservation, not no_action_exploration", () => {
  const entries = [
    {
      type: "message",
      timestamp: "2026-12-19T13:07:00.000Z",
      message: { role: "assistant", content: [{ type: "toolCall", id: "w1", name: "stardew_observe", arguments: {} }] },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:00.100Z",
      message: {
        role: "toolResult",
        toolCallId: "w1",
        toolName: "stardew_observe",
        content: [{ type: "text", text: "世界（revision 3，刚刚更新） 07:20（清晨）" }],
        details: { selection: null },
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:10.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "w2", name: "stardew_look_up", arguments: { subject: "calendar" } }],
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:10.100Z",
      message: {
        role: "toolResult",
        toolCallId: "w2",
        toolName: "stardew_look_up",
        content: [{ type: "text", text: '{"answer":{"timeOfDay":480}}' }],
        details: { answer: { timeOfDay: 480 } },
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:20.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "w3", name: "stardew_observe", arguments: { limit: 30 } }],
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:20.100Z",
      message: {
        role: "toolResult",
        toolCallId: "w3",
        toolName: "stardew_observe",
        content: [{ type: "text", text: "世界（revision 3，刚刚更新） 08:10（清晨）" }],
        details: { selection: null },
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:30.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "w4", name: "stardew_read_scene", arguments: { radius: 30 } }],
      },
    },
    {
      type: "message",
      timestamp: "2026-12-19T13:07:30.100Z",
      message: {
        role: "toolResult",
        toolCallId: "w4",
        toolName: "stardew_read_scene",
        content: [{ type: "text", text: "世界（revision 3，刚刚更新） 08:20（清晨）" }],
        details: { affordances: [] },
      },
    },
  ];
  const friction = summarizeHostToolFrictionFromEntries(entries);
  assert.equal(friction.noActionExploration.stretches, 0);
  assert.equal(friction.waitingObservation.stretches, 1);
  assert.equal(friction.waitingObservation.items[0].calls, 4);
  assert.equal(friction.waitingObservation.items[0].clockAdvanced, true);
  const findings = summarizeSystemFindings([], {}, friction);
  assert.equal(
    findings.findings.some((item) => item.id === "no_action_exploration"),
    false,
  );
});
