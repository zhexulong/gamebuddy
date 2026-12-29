import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WorldFact } from "../../event-pump-contracts.js";
import { provedGoneTargets, provedPackCounts } from "../../fact-brief.js";
import { settledProgramFact } from "../../program-settlement-digest.js";
import type { PlanAnswerNode } from "../../program-status-wait.js";
import {
  PHYSICAL_FRICTION_FILENAME,
  appendPhysicalFrictionObservations,
  extractPhysicalFrictionEntries,
  physicalFrictionPath,
  readPhysicalFrictionSummary,
} from "./physical-friction-ledger.js";

function worldFact(semanticKind: string, payload: Record<string, unknown>, atMs = 1_000): WorldFact {
  return Object.freeze({
    eventId: `${semanticKind}_${String(atMs)}`,
    occurredAtMs: atMs,
    sourceEventId: `${semanticKind}_src_${String(atMs)}`,
    correlationId: `corr_${String(atMs)}`,
    revision: 1,
    source: "game",
    kind: "world_fact",
    semanticKind,
    payload,
  });
}

function receiptFact(payload: Record<string, unknown>, atMs = 1_000): WorldFact {
  return Object.freeze({
    eventId: `receipt_${String(atMs)}`,
    occurredAtMs: atMs,
    sourceEventId: `receipt_src_${String(atMs)}`,
    correlationId: `corr_${String(atMs)}`,
    revision: 1,
    source: "game",
    kind: "execution_receipt",
    payload,
  });
}

function planNode(nodeId: string, actionId: string): PlanAnswerNode {
  return { nodeId, actionId, arguments: {} };
}

function settledFactWithOutcomes(
  outcomes: readonly Readonly<{
    actionId: string;
    state: string;
    reasonCode?: string;
    evidence?: string;
    evicted?: readonly string[];
  }>[],
  atMs: number,
): WorldFact {
  const compiled = outcomes.map((outcome, index) => planNode(`n${String(index + 1)}`, outcome.actionId));
  const rows = outcomes.map((outcome, index) => ({
    nodeId: `n${String(index + 1)}`,
    state: outcome.state,
    ...(outcome.reasonCode === undefined ? {} : { failureCode: outcome.reasonCode }),
    ...(outcome.evidence === undefined ? {} : { evidence: outcome.evidence }),
    ...(outcome.evicted === undefined ? {} : { evicted: outcome.evicted }),
  }));
  const settled = settledProgramFact({
    programId: "plan_friction_parity",
    settledAtMs: atMs,
    nowMs: atMs,
    compiled,
    status: {
      code: "found",
      snapshot: {
        programId: "plan_friction_parity",
        state: "failed",
        catalogRevision: 3,
        stopEpoch: 0,
        eventHighWater: 90,
        nodes: rows,
      },
    },
  });
  assert.ok(settled !== undefined, "the real settlement producer must mint the fact");
  return settled.fact;
}

test("Gate A channel equivalence: failed and refused outcomes agree across execution_receipt and program_settled", () => {
  const atMs = 2_000;
  const settlement = settledFactWithOutcomes(
    [
      { actionId: "water_crop", state: "failed", reasonCode: "missing_ingredients" },
      { actionId: "break_rock", state: "refused", reasonCode: "target_requires_higher_tool_tier" },
      {
        actionId: "harvest_crop",
        state: "succeeded",
        reasonCode: "crop_harvested",
        evidence: "item=(O)472;inventory_after=0",
        evicted: ["crop_source_d94198ebf7480082"],
      },
    ],
    atMs,
  );
  const receipts: WorldFact[] = [
    receiptFact({ actionId: "water_crop", state: "failed", reasonCode: "missing_ingredients" }, atMs),
    receiptFact({ actionId: "break_rock", state: "refused", reasonCode: "target_requires_higher_tool_tier" }, atMs),
    receiptFact(
      {
        actionId: "harvest_crop",
        state: "succeeded",
        reasonCode: "crop_harvested",
        evidence: { detail: "item=(O)472;inventory_after=0", evicted: ["crop_source_d94198ebf7480082"] },
      },
      atMs,
    ),
  ];

  const viaReceipts = extractPhysicalFrictionEntries(receipts, 9_999);
  const viaSettlement = extractPhysicalFrictionEntries([settlement], 9_999);
  assert.deepEqual(
    viaSettlement,
    viaReceipts,
    "the program_settled channel must name the same friction as the standalone execution_receipt channel",
  );
  assert.deepEqual(
    extractPhysicalFrictionEntries([...receipts, settlement], 9_999),
    viaReceipts,
    "one outcome stated on both channels is one entry, not two spellings",
  );

  assert.deepEqual(
    [...provedPackCounts([settlement])],
    [...provedPackCounts(receipts)],
    "proved pack counts agree across both producer channels",
  );
  assert.deepEqual(
    [...provedGoneTargets([settlement])],
    [...provedGoneTargets(receipts)],
    "proved gone targets agree across both producer channels",
  );
});

test("extractPhysicalFrictionEntries captures crop loss, unmeasured ledger, stalls, and refused receipts without noise or crow assumptions", () => {
  const facts: WorldFact[] = [
    worldFact(
      "crop_field_ledger",
      { day: 3, censusBefore: 20, censusAfter: 20, lost: 0, lostToCrow: 0, lostUnattributed: 0 },
      100,
    ),
    worldFact(
      "crop_field_ledger",
      { day: 4, censusBefore: 20, censusAfter: 18, lost: 2, lostToCrow: 1, lostUnattributed: 1 },
      200,
    ),
    worldFact("crop_field_ledger", { day: 5, censusAfter: 18, unmeasured: "census_before_none" }, 300),
    worldFact(
      "execution_stalled",
      { actionId: "navigate_to_destination", reason: "entity_block", waitedMs: 8000 },
      400,
    ),
    receiptFact({ actionId: "break_rock", state: "refused", reasonCode: "target_requires_higher_tool_tier" }, 500),
    receiptFact({ actionId: "water_crop", state: "cancelled", reasonCode: "cancelled" }, 600),
  ];

  const entries = extractPhysicalFrictionEntries(facts, 1_000);
  const lines = entries.map((e) => e.line);
  assert.equal(
    lines.some((line) => line.includes("第3天")),
    false,
  );
  assert.equal(
    lines.some((line) => line.includes("cancelled")),
    false,
  );
  assert.equal(lines.includes("[作物减损] 第4天地里少了 2 株（乌鸦 1 · 不明 1）"), true);
  assert.equal(lines.includes("[作物减损] 第5天没有地里的清点（census_before_none）"), true);
  assert.equal(lines.includes("[动作阻塞] navigate_to_destination 卡住（entity_block）"), true);
  assert.equal(lines.includes("[执行受阻] break_rock 未完成（target_requires_higher_tool_tier）"), true);
});

test("appendPhysicalFrictionObservations deduplicates, bounds file growth, and filters by lastRunAt watermark", () => {
  const root = mkdtempSync(join(tmpdir(), "gb-physical-friction-"));
  try {
    appendPhysicalFrictionObservations(
      root,
      [worldFact("crop_field_ledger", { day: 2, lost: 1, lostToCrow: 0, lostUnattributed: 1 }, 1_000)],
      1_000,
    );
    appendPhysicalFrictionObservations(
      root,
      [worldFact("crop_field_ledger", { day: 2, lost: 1, lostToCrow: 0, lostUnattributed: 1 }, 1_001)],
      1_100,
    );
    appendPhysicalFrictionObservations(
      root,
      [receiptFact({ actionId: "craft_item", state: "failed", reasonCode: "missing_ingredients" }, 2_000)],
      2_000,
    );

    const all = readPhysicalFrictionSummary(root, 0);
    assert.deepEqual(all, [
      "[作物减损] 第2天地里少了 1 株（乌鸦 0 · 不明 1）",
      "[执行受阻] craft_item 未完成（missing_ingredients）",
    ]);

    const afterWatermark = readPhysicalFrictionSummary(root, 1_500);
    assert.deepEqual(afterWatermark, ["[执行受阻] craft_item 未完成（missing_ingredients）"]);

    const fileLines = readFileSync(physicalFrictionPath(root), "utf8").trim().split(/\r?\n/);
    assert.equal(fileLines.length, 2);
    assert.equal(physicalFrictionPath(root), join(root, PHYSICAL_FRICTION_FILENAME));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
