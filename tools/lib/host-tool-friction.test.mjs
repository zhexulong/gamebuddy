import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { summarizeHostToolFriction, toHostSystemFindingEvents } from "./host-tool-friction.mjs";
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
