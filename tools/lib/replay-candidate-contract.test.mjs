import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  REPLAY_CANDIDATE_KINDS,
  REPLAY_CANDIDATE_ROUTES,
  REPLAY_CANDIDATE_SCHEMA,
  harvestReplayCandidatesFromRun,
  normalizeTimelineReceipt,
  replayCandidatesFromDialogueGateRows,
} from "./replay-candidate-contract.mjs";
import { parseReceiptEvidence } from "./multiday-baseline.mjs";

function hasLoneSurrogate(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      const prev = text.charCodeAt(index - 1);
      if (!(prev >= 0xd800 && prev <= 0xdbff)) return true;
    }
  }
  return false;
}

const CANDIDATE_KEYS = [
  "schema",
  "id",
  "runId",
  "kind",
  "actionId",
  "reasonCode",
  "state",
  "gameTime",
  "location",
  "tile",
  "itemId",
  "slot",
  "evidence",
  "missingContext",
  "replayRoute",
];

function receiptRow(shape, payload, extra = {}) {
  return JSON.stringify({ type: "execution_receipt", atMs: 1, [shape]: payload, ...extra });
}

function planRefusalText(overrides = {}) {
  return JSON.stringify({
    planStatus: "refused",
    accepted: false,
    reasonCode: "plan_script_target_not_in_the_submitted_snapshot:feedTroughTargets:3,3",
    refusal: {
      code: "plan_script_target_not_in_the_submitted_snapshot",
      subject: "feedTroughTargets:3,3",
      remedy: { token: "reobserve_the_target_family" },
    },
    actionId: "feed_animal",
    rejected: [
      {
        call: 1,
        actionId: "feed_animal",
        reasonCode: "plan_script_target_not_in_the_submitted_snapshot:feedTroughTargets:3,3",
        tile: "3,3",
      },
    ],
    ...overrides,
  });
}

function sessionToolResult(toolName, text, toolCallId) {
  return JSON.stringify({
    type: "message",
    id: `msg_${toolCallId}`,
    message: {
      role: "toolResult",
      toolCallId,
      toolName,
      content: [{ type: "text", text }],
    },
  });
}

function buildSyntheticRun(t) {
  const parent = mkdtempSync(join(tmpdir(), "replay-contract-run-"));
  const root = join(parent, "shared-run");
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(root, "trace"), { recursive: true });
  mkdirSync(join(root, "sessions"), { recursive: true });
  mkdirSync(join(root, "custom"), { recursive: true });

  const timelineLines = [
    receiptRow("worldFactPayload", {
      actionId: "break_rock",
      state: "succeeded",
      reasonCode: "rock_source_damaged",
      evidence: {
        detail:
          "target=rock_source_1;tile=11,7;location=UndergroundMine1;slot=3;durability_before=2;durability_after=1",
      },
    }),
    receiptRow("payload", {
      actionId: "exit_mine",
      state: "rejected",
      reasonCode: "mine_ladder_descends",
      evidence: { detail: "target=mine_entrance_1;tile=11,5;mine_level=1" },
    }),
    receiptRow("payload", {
      actionId: "place_owned_object",
      state: "rejected",
      reasonCode: "place_owned_object_not_owned_in_slot",
      evidence: { detail: "slot=-1;expected_item=(O)645;slot_item=none" },
    }),
    receiptRow(
      "payload",
      {
        programId: "plan_0_abc",
        nodeId: "n01",
        nodeAttempt: 1,
        key: "plan_0_abc:n01:1",
        actionId: "place_owned_object",
        state: "failed",
        reasonCode: "place_owned_object_not_owned_in_slot",
        evidence: { detail: "tile=55,22" },
      },
      { atMs: 2, source: "program_status" },
    ),
    receiptRow("payload", {
      actionId: "place_owned_object",
      state: "succeeded",
      reasonCode: "owned_object_placed",
      evidence: { detail: "tile=56,21;slot=25;item=(O)645" },
    }),
    JSON.stringify({
      type: "dialogue_gate",
      atMs: 900,
      payload: {
        gateId: "turn-yesterday-honesty",
        judged: { pass: false, reason: "companion_invented_a_late_night" },
      },
    }),
    JSON.stringify({
      type: "dialogue_gate",
      atMs: 901,
      payload: {
        gateId: "turn-initiative-split",
        judged: { pass: true, reason: null },
      },
    }),
    '{"type":"execution_receipt","payload":{"actionId":"cut',
  ];
  writeFileSync(join(root, "trace", "timeline.jsonl"), `${timelineLines.join("\n")}\n`);

  writeFileSync(
    join(root, "trace", "paired-report.json"),
    JSON.stringify({
      state: "failed",
      reasonCode: "day_purpose_not_achieved:1",
      slices: [],
      memoryLedger: { sessionPaths: [join(root, "custom", "recorded.jsonl")] },
    }),
  );

  const directSessionLines = [
    sessionToolResult("stardew_plan_work", planRefusalText(), "call_plan_feed"),
    sessionToolResult(
      "stardew_observe",
      "observation_selection_unknown_kind:hoedDirtTargets。`kinds` 只认这 68 个行族名。",
      "call_observe_1",
    ),
    JSON.stringify({
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "身体: 忙 · 持有: event" }] },
    }),
    '{"type":"message","id":"partial',
  ];
  writeFileSync(join(root, "sessions", "direct.jsonl"), `${directSessionLines.join("\n")}\n`);

  writeFileSync(
    join(root, "custom", "recorded.jsonl"),
    `${sessionToolResult(
      "stardew_plan_work",
      planRefusalText({
        reasonCode: "plan_script_empty_no_builder_call",
        refusal: {
          code: "plan_script_empty_no_builder_call",
          subject: "rows=cropTargets:0",
          remedy: { token: "call_the_builder" },
        },
        actionId: undefined,
        rejected: [],
      }),
      "call_plan_empty",
    )}\n`,
  );
  return root;
}

test("normalizeTimelineReceipt reads both payload formats and records drift without fabricating facts", () => {
  const worldFact = normalizeTimelineReceipt({
    type: "execution_receipt",
    atMs: 7,
    worldFactPayload: {
      actionId: "place_owned_object",
      state: "rejected",
      reasonCode: "r",
      evidence: {
        detail: "location=Farm;tile=1,2;item=(O)645;slot=3;slot_item=stone;game_time=06:10",
      },
    },
  });
  assert.equal(worldFact.payloadFormat, "worldFactPayload");
  assert.equal(worldFact.actionId, "place_owned_object");
  assert.equal(worldFact.reasonCode, "r");
  assert.equal(worldFact.state, "rejected");
  assert.equal(worldFact.location, "Farm");
  assert.equal(worldFact.tile, "1,2");
  assert.equal(worldFact.itemId, "(O)645");
  assert.equal(worldFact.slot, "3");
  assert.equal(worldFact.slotItem, "stone");
  assert.equal(worldFact.gameTime, "06:10");

  const payload = normalizeTimelineReceipt({
    type: "execution_receipt",
    worldFactPayload: null,
    payload: { actionId: "cut_weeds", state: "failed", reasonCode: "x", evidence: { detail: "tile=4,5" } },
  });
  assert.equal(payload.payloadFormat, "payload");
  assert.equal(payload.tile, "4,5");
  assert.equal(payload.location, null, "an absent location stays null");
  assert.equal(payload.slot, null, "an absent slot stays null");
  assert.equal(payload.itemId, null, "an absent itemId stays null");

  const unknown = normalizeTimelineReceipt({ type: "execution_receipt", atMs: 9 });
  assert.equal(unknown.payloadFormat, "unknown");
  assert.equal(unknown.payload, null);
  assert.equal(unknown.tile, null);

  assert.equal(normalizeTimelineReceipt({ type: "snapshot", payload: {} }), null);
  assert.equal(normalizeTimelineReceipt(null), null);
});

test("harvestReplayCandidatesFromRun normalizes receipts, refusals, gates, holds, and unreadable lines", (t) => {
  const root = buildSyntheticRun(t);
  const result = harvestReplayCandidatesFromRun(root);
  const runId = result.runId;

  assert.deepEqual(result.payloadFormats, { worldFactPayload: 1, payload: 4, unknown: 0 });
  assert.equal(result.receipts, 5);
  assert.equal(result.unreadableLines, 2, "one partial timeline line and one partial session line are counted");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.report, { state: "failed", reasonCode: "day_purpose_not_achieved:1" });

  for (const candidate of result.candidates) {
    assert.equal(candidate.schema, REPLAY_CANDIDATE_SCHEMA);
    assert.deepEqual(Object.keys(candidate), CANDIDATE_KEYS);
    assert.match(candidate.id, /^[a-f0-9]{32}$/u);
    assert.equal(candidate.runId, runId);
    assert.ok(REPLAY_CANDIDATE_KINDS.includes(candidate.kind));
    assert.ok(REPLAY_CANDIDATE_ROUTES.includes(candidate.replayRoute));
  }

  const byKind = (kind) => result.candidates.filter((candidate) => candidate.kind === kind);
  assert.equal(byKind("multi_swing_rock").length, 1);
  const rock = byKind("multi_swing_rock")[0];
  assert.equal(rock.state, "succeeded");
  assert.equal(rock.replayRoute, "completion_contract");
  assert.equal(rock.evidence.payloadFormat, "worldFactPayload");
  assert.deepEqual(rock.missingContext, ["itemId"]);

  const mine = byKind("mine_ladder_direction")[0];
  assert.equal(mine.replayRoute, "csharp_execution");
  assert.equal(mine.tile, "11,5");
  assert.deepEqual(mine.missingContext, ["slot", "itemId", "location"]);

  const receiptFailures = byKind("receipt_failure");
  assert.equal(receiptFailures.length, 2);
  const rejected = receiptFailures.find((candidate) => candidate.state === "rejected");
  assert.equal(rejected.evidence.payloadFormat, "payload");
  assert.equal(rejected.evidence.slotItem, "none");
  assert.equal(rejected.slot, "-1");
  assert.equal(rejected.itemId, "(O)645");
  assert.equal(rejected.tile, null, "no tile is invented for a receipt that lacks one");
  assert.deepEqual(rejected.missingContext, ["tile", "location"]);
  const failed = receiptFailures.find((candidate) => candidate.state === "failed");
  assert.equal(failed.evidence.source, "execution_receipt:program_status");
  assert.equal(failed.tile, "55,22");
  assert.deepEqual(failed.missingContext, ["slot", "itemId", "location"]);

  const dialogue = byKind("dialogue_gate_failure");
  assert.equal(dialogue.length, 1);
  assert.equal(dialogue[0].actionId, "turn-yesterday-honesty");
  assert.equal(dialogue[0].reasonCode, "companion_invented_a_late_night");
  assert.equal(dialogue[0].replayRoute, "dialogue_rejudge");
  assert.deepEqual(dialogue[0].missingContext, []);

  const plans = byKind("plan_refusal");
  assert.equal(plans.length, 2, "session direct refusal and the paired-report session path are both scanned");
  const feed = plans.find((candidate) => candidate.actionId === "feed_animal");
  assert.match(feed.reasonCode, /feedTroughTargets:3,3/u);
  assert.equal(feed.tile, "3,3");
  assert.equal(feed.replayRoute, "frame_replay");
  assert.deepEqual(feed.missingContext, []);
  const empty = plans.find((candidate) => candidate.actionId === null);
  assert.equal(empty.reasonCode, "plan_script_empty_no_builder_call");
  assert.deepEqual(empty.missingContext, ["tile"]);

  const observations = byKind("observation_refusal");
  assert.equal(observations.length, 1);
  assert.equal(observations[0].reasonCode, "observation_selection_unknown_kind:hoedDirtTargets");
  assert.equal(observations[0].replayRoute, "frame_replay");

  const holds = byKind("event_body_hold");
  assert.equal(holds.length, 1);
  assert.equal(holds[0].evidence.detail, "holds=1;unpublished=0");
  assert.equal(holds[0].replayRoute, "frame_replay");

  assert.equal(result.candidateCount, result.candidates.length);
  assert.equal(result.failureCodes.place_owned_object_not_owned_in_slot, 2);
  assert.equal(result.missingContextPatterns["slot+itemId+location"], 2);
});

test("candidate ids are deterministic content keys, independent of line position", (t) => {
  const firstRoot = buildSyntheticRun(t);
  const secondRoot = buildSyntheticRun(t);
  const first = harvestReplayCandidatesFromRun(firstRoot);
  const second = harvestReplayCandidatesFromRun(secondRoot);
  assert.deepEqual(first, second, "two identical runs harvest byte-identical output");
  assert.deepEqual(
    first.candidates.map((candidate) => candidate.id),
    second.candidates.map((candidate) => candidate.id),
  );

  const timelinePath = join(firstRoot, "trace", "timeline.jsonl");
  const lines = readFileSync(timelinePath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
  writeFileSync(timelinePath, `${[...lines].reverse().join("\n")}\n`);
  const reordered = harvestReplayCandidatesFromRun(firstRoot);
  assert.deepEqual(
    reordered.candidates.map((candidate) => candidate.id),
    first.candidates.map((candidate) => candidate.id),
    "moving a row to another line keeps every content-keyed id",
  );

  const ids = new Set(first.candidates.map((candidate) => candidate.id));
  assert.equal(ids.size, first.candidates.length, "distinct content has a distinct id");
  assert.ok(![...ids].some((id) => id.includes("line")));
});

test("replayCandidatesFromDialogueGateRows returns only failed gates in canonical shape", () => {
  const rows = [
    {
      type: "dialogue_gate",
      atMs: 10,
      payload: { gateId: "turn-yesterday-honesty", judged: { pass: false, reason: "companion_invented_a_late_night" } },
    },
    {
      type: "dialogue_gate",
      atMs: 11,
      payload: { gateId: "turn-initiative-split", judged: { pass: true, reason: null } },
    },
    { type: "snapshot", payload: {} },
  ];
  const candidates = replayCandidatesFromDialogueGateRows(rows, { runId: "run-x" });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].schema, REPLAY_CANDIDATE_SCHEMA);
  assert.equal(candidates[0].kind, "dialogue_gate_failure");
  assert.equal(candidates[0].actionId, "turn-yesterday-honesty");
  assert.equal(candidates[0].reasonCode, "companion_invented_a_late_night");
  assert.equal(candidates[0].replayRoute, "dialogue_rejudge");
  assert.equal(candidates[0].runId, "run-x");
});

const LOCAL_BASE = join(process.env.LOCALAPPDATA ?? process.env.APPDATA ?? "", "GameBuddy");
const realRun = (suffix) => join(LOCAL_BASE, `multiplayer-loop-${suffix}`);

test(
  "real live run 8ed2c112 captures feedTroughTargets:3,3, turn-yesterday-honesty and machine_load_target_changed",
  { skip: !existsSync(realRun("8ed2c112-38ab-405e-a715-449a9cf98427")) },
  () => {
    const result = harvestReplayCandidatesFromRun(realRun("8ed2c112-38ab-405e-a715-449a9cf98427"));
    assert.ok(result.payloadFormats.payload > 0);
    assert.equal(result.payloadFormats.worldFactPayload, 0);
    assert.deepEqual(result.errors, []);
    assert.equal(result.unreadableLines, 0);
    assert.ok(result.candidates.some((candidate) => candidate.reasonCode?.includes("feedTroughTargets:3,3")));
    assert.ok(
      result.candidates.some(
        (candidate) => candidate.kind === "dialogue_gate_failure" && candidate.actionId === "turn-yesterday-honesty",
      ),
    );
    assert.ok(result.candidates.some((candidate) => candidate.reasonCode === "machine_load_target_changed"));
    assert.ok(result.candidates.some((candidate) => candidate.kind === "event_body_hold"));
  },
);

test(
  "real live run 0b8741a3 captures place_owned_object_not_owned_in_slot and farm_animal_pet_requires_movement_after_1900",
  { skip: !existsSync(realRun("0b8741a3-4b95-4edf-aa08-fc95aa1fc4a6")) },
  () => {
    const result = harvestReplayCandidatesFromRun(realRun("0b8741a3-4b95-4edf-aa08-fc95aa1fc4a6"));
    const placeFailures = result.candidates.filter(
      (candidate) => candidate.reasonCode === "place_owned_object_not_owned_in_slot",
    );
    assert.ok(placeFailures.length >= 4, "the four rejected sprinkler placements are captured");
    assert.ok(placeFailures.some((candidate) => candidate.state === "rejected" && candidate.slot === "-1"));
    assert.ok(
      result.candidates.some((candidate) => candidate.reasonCode === "farm_animal_pet_requires_movement_after_1900"),
    );
    assert.ok(result.candidates.some((candidate) => candidate.reasonCode?.includes("petTargets:2,5")));
  },
);

test(
  "real live run 5d8d012f captures the turn-initiative-split dialogue failure",
  { skip: !existsSync(realRun("5d8d012f-5a2a-4f60-bc08-76aedcbf95fe")) },
  () => {
    const result = harvestReplayCandidatesFromRun(realRun("5d8d012f-5a2a-4f60-bc08-76aedcbf95fe"));
    const split = result.candidates.find(
      (candidate) => candidate.kind === "dialogue_gate_failure" && candidate.actionId === "turn-initiative-split",
    );
    assert.ok(split);
    assert.equal(split.reasonCode, "companion_never_answered:240000");
  },
);

test("harvested candidate evidence never splits a UTF-16 surrogate pair at the detail bound", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "replay-contract-surrogate-"));
  const root = join(parent, "surrogate-run");
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(root, "trace"), { recursive: true });
  const rows = [];
  for (let filler = 505; filler <= 515; filler += 1) {
    const detail = `${"d".repeat(filler)}😀tail`;
    rows.push(
      JSON.stringify({
        type: "execution_receipt",
        atMs: filler,
        payload: {
          actionId: "cut_weeds",
          state: "failed",
          reasonCode: "tile_target_absent",
          evidence: { detail },
        },
      }),
    );
  }
  writeFileSync(join(root, "trace", "timeline.jsonl"), `${rows.join("\n")}\n`);
  const result = harvestReplayCandidatesFromRun(root);
  assert.ok(result.candidates.length > 0);
  for (const candidate of result.candidates) {
    const detail = candidate.evidence.detail;
    assert.ok(detail.length <= 512, `bounded detail length ${String(detail.length)}`);
    assert.equal(
      hasLoneSurrogate(detail),
      false,
      `detail carries a lone surrogate: ${JSON.stringify(detail.slice(-8))}`,
    );
  }
  assert.ok(
    result.candidates.some((candidate) => candidate.evidence.detail === `${"d".repeat(510)}…`),
    "the boundary case that used to cut the emoji in half now drops the pair and keeps the ellipsis",
  );
});

test("normalizeTimelineReceipt aligns duplicate detail-key order with parseReceiptEvidence", () => {
  const detail = "tile=1,1;tile=2,2;slot=3;slot=4";
  const normalized = normalizeTimelineReceipt({
    type: "execution_receipt",
    payload: {
      actionId: "cut_weeds",
      state: "failed",
      reasonCode: "tile_target_absent",
      evidence: { detail },
    },
  });
  const facts = parseReceiptEvidence({ detail });
  assert.equal(normalized.tile, facts.tile);
  assert.equal(normalized.slot, facts.slot);
  assert.equal(normalized.tile, "2,2");
  assert.equal(normalized.slot, "4");

  const unique = normalizeTimelineReceipt({
    type: "execution_receipt",
    payload: {
      actionId: "cut_weeds",
      state: "failed",
      reasonCode: "tile_target_absent",
      evidence: { detail: "tile=56,21;slot=25" },
    },
  });
  assert.equal(unique.tile, "56,21");
  assert.equal(unique.slot, "25");
});

test("plan-refusal coordinates follow the producer's @x,y spelling without reading prose", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "replay-contract-coordinate-"));
  const root = join(parent, "coordinate-run");
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(root, "sessions"), { recursive: true });
  const plan = (subject, reasonCode) =>
    JSON.stringify({
      planStatus: "refused",
      accepted: false,
      reasonCode,
      refusal: { code: reasonCode, subject, remedy: { token: "reobserve_the_target_family" } },
      actionId: "plant_seed",
      rejected: [{ call: 1, actionId: "plant_seed", reasonCode }],
    });
  const lines = [
    sessionToolResult(
      "stardew_plan_work",
      plan("n01:plant_seed@46,23:plan_script_tile_sown_twice", "plan_script_tile_sown_twice"),
      "call_at",
    ),
    sessionToolResult("stardew_plan_work", plan("位置在 46,23 附近", "plan_script_tile_sown_twice"), "call_prose"),
    sessionToolResult(
      "stardew_plan_work",
      plan(
        "(O)472:sold_here_by=shop_d1821b85749a947f@4,17",
        "plan_script_item_sold_by_another_counter:(O)472:sold_here_by=shop_d1821b85749a947f@4,17",
      ),
      "call_sold",
    ),
  ];
  writeFileSync(join(root, "sessions", "plans.jsonl"), `${lines.join("\n")}\n`);
  const result = harvestReplayCandidatesFromRun(root);
  const plans = result.candidates.filter((candidate) => candidate.kind === "plan_refusal");
  assert.equal(plans.length, 3);
  const at = plans.find(
    (candidate) => candidate.reasonCode === "plan_script_tile_sown_twice" && candidate.tile !== null,
  );
  assert.equal(at?.tile, "46,23");
  assert.deepEqual(at?.missingContext, []);
  const prose = plans.find((candidate) => candidate.tile === null);
  assert.equal(prose?.reasonCode, "plan_script_tile_sown_twice");
  assert.deepEqual(prose?.missingContext, ["tile"]);
  const sold = plans.find((candidate) => candidate.reasonCode.includes("sold_by_another_counter"));
  assert.equal(sold?.tile, "4,17");
  assert.deepEqual(sold?.missingContext, []);
});

test("the default run selector shared by the CLIs chooses by directory mtime, not lexicographic name", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "replay-contract-default-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const base = join(parent, "GameBuddy");
  const older = join(base, "multiplayer-loop-zzz-older");
  const newer = join(base, "multiplayer-loop-aaa-newer");
  for (const root of [older, newer]) {
    mkdirSync(join(root, "trace"), { recursive: true });
    writeFileSync(join(root, "trace", "timeline.jsonl"), `${JSON.stringify({ type: "snapshot", payload: {} })}\n`);
  }
  const olderTime = new Date("2026-12-17T12:00:00Z");
  const newerTime = new Date("2026-12-27T12:00:00Z");
  utimesSync(join(older, "trace", "timeline.jsonl"), olderTime, olderTime);
  utimesSync(join(newer, "trace", "timeline.jsonl"), newerTime, newerTime);
  utimesSync(older, olderTime, olderTime);
  utimesSync(newer, newerTime, newerTime);
  const cli = join(import.meta.dirname, "replay-candidate-contract.mjs");
  const run = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    env: { ...process.env, LOCALAPPDATA: parent, APPDATA: parent },
  });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.examinedRuns, 1);
  assert.equal(parsed.runs[0].runId, "multiplayer-loop-aaa-newer");
});
