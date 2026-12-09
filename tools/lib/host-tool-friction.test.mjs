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

test("readToolTiming and collectPairedSharedReadings attach hostFriction and propagate it to systemFindings", async () => {
  const { readToolTiming, TOOL_TIMING_CATEGORIES } = await import("./tool-timing.mjs");
  const { collectPairedSharedReadings } = await import(
    "../run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const dir = mkdtempSync(join(tmpdir(), "shared-friction-wiring-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-09T10:00:00.000Z",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-09T10:00:01.000Z",
          message: {
            role: "toolResult",
            toolCallId: "p1",
            toolName: "stardew_plan_work",
            content: [{ type: "text", text: "{}" }],
            details: { planStatus: "refused", accepted: false, reasonCode: "plan_script_empty_no_builder_call" },
          },
        }),
      ].join("\n"),
    );

    const timing = readToolTiming(sessionPath, {
      executionTraceFlat: null,
      categories: TOOL_TIMING_CATEGORIES,
      categoryOf: () => "plan_work",
      planToolNames: ["stardew_plan_work"],
    });
    assert.equal(timing.hostFriction.state, "measured");
    assert.equal(timing.hostFriction.planWork.refused, 1);

    const shared = collectPairedSharedReadings({
      hostLog: null,
      sessionJsonlPath: sessionPath,
      receipts: [{ actionId: "cut_weeds", state: "succeeded", reasonCode: "weeds_cut", atMs: 1_000 }],
      facts: [],
    });
    assert.equal(shared.toolTiming.hostFriction.state, "measured");
    assert.equal(shared.systemFindings.reasonSummaries.plan_script_empty_no_builder_call, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
