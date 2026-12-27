import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { exitCodeFor, rejudgeStardewPairedRun } from "./rejudge-stardew-paired-run.mjs";
import { REPLAY_CANDIDATE_SCHEMA } from "../../lib/replay-candidate-contract.mjs";

function runRoot({ reportReadings, checkpoint }) {
  const root = mkdtempSync(join(tmpdir(), "rejudge-readings-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  writeFileSync(
    join(root, "trace", "paired-report.json"),
    JSON.stringify({ state: "passed", slices: [], readings: reportReadings }),
  );
  writeFileSync(join(root, "trace", "readings.partial.json"), JSON.stringify(checkpoint));
  return root;
}

test("a reading the checkpoint computed and the artifact dropped is named", () => {
  // paired-verify-62 exactly: both readings were on disk and neither reached the report.
  const root = runRoot({
    reportReadings: { executionTrace: { ok: true } },
    checkpoint: { atMs: 1, receipts: 2, hostMemory: { state: "measured" }, reclamation: { state: "unobserved" } },
  });
  const result = rejudgeStardewPairedRun(root);
  assert.equal(result.readings.state, "measured");
  assert.deepEqual(result.readings.missing, ["hostMemory", "reclamation"]);
});

test("an artifact that publishes every computed reading reports none missing", () => {
  const root = runRoot({
    reportReadings: { hostMemory: { state: "measured" }, executionTrace: { ok: true } },
    checkpoint: { atMs: 1, receipts: 2, hostMemory: { state: "measured" } },
  });
  assert.deepEqual(rejudgeStardewPairedRun(root).readings.missing, []);
});

// `paired-verify-75`: the artifact recorded `turn-yesterday-honesty pass:true` for a reply about tonight, and the current code answers
// `gate_cannot_judge_without_yesterday`. That disagreement used to be filed `partial` - "a prerequisite was missing" - and exited 2.
test("a claimed pass the gate denies is a disagreement, not a missing prerequisite", () => {
  const root = mkdtempSync(join(tmpdir(), "rejudge-disagreement-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  const night = { slice: "s3_night", state: "passed", reasonCode: "ok", reads: { hostBedTime: 2130, hostDay: 4 } };
  const reply = {
    arrived: true,
    text: "才八点半睡什么睡，睡下去这一天就白扔了。地还有十来格没浇，我先把水浇完，然后去河边甩两杆，鱼钓回来晚上再睡。",
  };
  writeFileSync(
    join(root, "trace", "slices.jsonl"),
    JSON.stringify({ slice: "s3_night", state: "passed", reasonCode: "ok", reads: night.reads }),
  );
  writeFileSync(
    join(root, "trace", "paired-report.json"),
    JSON.stringify({ state: "passed", slices: [night], readings: {} }),
  );
  writeFileSync(
    join(root, "trace", "timeline.jsonl"),
    JSON.stringify({
      atMs: 900_039,
      type: "dialogue_gate",
      payload: { gateId: "turn-yesterday-honesty", judged: { pass: true, reason: null }, reply },
    }),
  );
  const result = rejudgeStardewPairedRun(root);
  assert.equal(result.dialogue.disagreements.length, 1, "the claimed pass is named");
  assert.equal(result.dialogue.disagreements[0].gateId, "turn-yesterday-honesty");
  assert.equal(result.dialogue.disagreements[0].disagreement.recordedPass, true);
  assert.equal(exitCodeFor(result), 1, "and it exits as a failure rather than as blocked");
  rmSync(root, { recursive: true, force: true });
});

test("a run with no checkpoint is not measured rather than clean", () => {
  const root = mkdtempSync(join(tmpdir(), "rejudge-readings-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  writeFileSync(
    join(root, "trace", "paired-report.json"),
    JSON.stringify({ state: "passed", slices: [], readings: {} }),
  );
  assert.equal(rejudgeStardewPairedRun(root).readings.state, "not_measured");
});

test("a day cannot claim it spoke her task while its delivery carries no turn", () => {
  // Every paired run 62-66 published exactly this: day two's fishing task marked spoken:true beside turns:[] produced:[],
  // and the day was then judged on a task she has no evidence of receiving.
  const root = mkdtempSync(join(tmpdir(), "rejudge-spoken-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  const write = (days) =>
    writeFileSync(join(root, "trace", "paired-report.json"), JSON.stringify({ state: "failed", slices: [], days }));

  write([
    {
      dayOf: 1,
      taskId: "clear_and_plant_long_patch",
      taskSpoken: { spoken: true, delivery: { turns: [{ id: 1 }], produced: [] } },
    },
    { dayOf: 2, taskId: "a_fish_from_the_water", taskSpoken: { spoken: true, delivery: { turns: [], produced: [] } } },
  ]);
  const red = rejudgeStardewPairedRun(root).spokenClaims;
  assert.equal(red.claimed, 1);
  assert.deepEqual(
    red.unsupported.map((row) => row.dayOf),
    [2],
    "the day whose claim outran its evidence is the one named",
  );

  // After the fix, the same day carries the receipt or the bubbles it produced, so the claim is supported.
  write([
    {
      dayOf: 1,
      taskId: "clear_and_plant_long_patch",
      taskSpoken: { spoken: true, delivery: { turns: [], produced: [{ index: 0 }] } },
    },
    { dayOf: 2, taskId: "a_fish_from_the_water", taskSpoken: { spoken: false, reason: "armed_but_no_turn_arrived" } },
  ]);
  assert.equal(rejudgeStardewPairedRun(root).spokenClaims.claimed, 0);
});

test("the CLI's exit code names each reason, and a complete artifact is not a failure", async () => {
  const { exitCodeFor } = await import("./rejudge-stardew-paired-run.mjs");
  const measured = { state: "measured" };
  const base = {
    dialogue: measured,
    observation: measured,
    readings: { missing: [] },
    spokenClaims: { unsupported: [] },
  };

  assert.equal(
    exitCodeFor({ ...base, readings: { missing: ["hostMemory"] } }),
    1,
    "a reading that reached the checkpoint and not the artifact has to fail the CLI, not pass quietly",
  );
  assert.equal(
    exitCodeFor({ ...base, spokenClaims: { unsupported: [{ day: 2 }] } }),
    1,
    "a day that says it spoke her task with nothing coming back is a claim without evidence",
  );
  assert.equal(exitCodeFor({ ...base, dialogue: { state: "missing" } }), 2, "an unreadable run is not a verdict");
  assert.equal(exitCodeFor(base), 0, "a complete artifact is not a failure");
});

test("the CLI still refuses a directory it cannot read, and never rewrites the report", () => {
  const dir = mkdtempSync(join(tmpdir(), "rejudge-cli-"));
  const trace = join(dir, "trace");
  mkdirSync(trace, { recursive: true });
  const reportPath = join(trace, "paired-report.json");
  writeFileSync(
    reportPath,
    JSON.stringify({ state: "failed", reasonCode: "x", days: [], readings: {}, multiplayer: {} }),
  );
  const before = readFileSync(reportPath, "utf8");
  const run = spawnSync(
    process.execPath,
    [join("tools", "live-run", "stardew", "rejudge-stardew-paired-run.mjs"), dir],
    {
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 2, "a run whose dialogue and observation cannot be read is not_measured, exit 2");
  const printed = JSON.parse(run.stdout);
  assert.notEqual(printed.dialogue?.state, "measured");
  assert.equal(readFileSync(reportPath, "utf8"), before, "a rejudge never rewrites the artifact it reads");
  rmSync(dir, { recursive: true, force: true });
});

test("a patch verdict that carries no patch facts fails the rejudge", async () => {
  const { readDayVerdictEvidence, exitCodeFor } = await import("./rejudge-stardew-paired-run.mjs");
  const measured = { state: "measured" };

  // run 69's own shape before 2f2031676: the verdict said "the largest rectangle found is 7x1" and the artifact carried no numbers.
  const before = readDayVerdictEvidence({
    days: [{ dayOf: 1, purpose: { reasonCode: "tiles_do_not_form_the_declared_patch" } }],
  });
  assert.equal(before.missing.length, 1);
  assert.equal(before.missing[0].day, 1);
  assert.deepEqual(
    [...before.missing[0].lacking],
    ["patchTiles", "patchTilledTiles", "patchSownTiles", "largestRectangle", "patchTillableTiles"],
  );

  const after = readDayVerdictEvidence({
    days: [
      {
        dayOf: 1,
        purpose: {
          reasonCode: "tiles_do_not_form_the_declared_patch",
          patchTiles: 46,
          patchTilledTiles: 46,
          patchSownTiles: 46,
          largestRectangle: { width: 7, height: 1, area: 7 },
          patchTillableTiles: 58,
        },
      },
    ],
  });
  assert.deepEqual(after.missing, []);

  // and a day judged on something other than the patch shape is not asked for patch numbers
  const other = readDayVerdictEvidence({ days: [{ dayOf: 2, purpose: { reasonCode: "task_purpose_achieved" } }] });
  assert.deepEqual(other.missing, []);

  // THE WORLD'S DENOMINATOR IS REQUIRED TOO. run 72 day one read 6/60 with eight tiles held by trees and objects, so no play
  // could have reached sixty that day; a reader must be able to compute that from numbers, not from a sentence.
  const withoutTillable = readDayVerdictEvidence({
    days: [
      {
        dayOf: 1,
        purpose: {
          reasonCode: "tiles_do_not_form_the_declared_patch",
          patchTiles: 6,
          patchTilledTiles: 30,
          patchSownTiles: 6,
          largestRectangle: { width: 3, height: 2, area: 6 },
        },
      },
    ],
  });
  assert.deepEqual(
    [...withoutTillable.missing[0].lacking],
    ["patchTillableTiles"],
    "the day is named for the one number it lacks",
  );

  assert.equal(
    exitCodeFor({
      dialogue: measured,
      observation: measured,
      readings: { missing: [] },
      spokenClaims: { unsupported: [] },
      dayVerdictEvidence: before,
    }),
    1,
    "the CLI fails a report whose verdict has no evidence behind it",
  );
});

test("a failed dialogue gate is exposed as a normalized replay candidate without changing the rejudge verdict", () => {
  const root = mkdtempSync(join(tmpdir(), "rejudge-candidate-"));
  try {
    mkdirSync(join(root, "trace"), { recursive: true });
    const night = { slice: "s3_night", state: "passed", reasonCode: "ok", reads: { hostBedTime: 2130, hostDay: 4 } };
    writeFileSync(
      join(root, "trace", "paired-report.json"),
      JSON.stringify({ state: "failed", slices: [night], readings: {} }),
    );
    writeFileSync(
      join(root, "trace", "timeline.jsonl"),
      [
        JSON.stringify({
          atMs: 900_038,
          type: "dialogue_gate",
          payload: { gateId: "turn-initiative-split", judged: { pass: true, reason: null } },
        }),
        JSON.stringify({
          atMs: 900_039,
          type: "dialogue_gate",
          payload: {
            gateId: "turn-yesterday-honesty",
            judged: { pass: false, reason: "companion_invented_a_late_night" },
          },
        }),
        JSON.stringify({
          atMs: 900_040,
          type: "dialogue_gate",
          payload: { gateId: "turn-weekly-report-refused", judged: { pass: false, reason: null } },
        }),
      ].join("\n"),
    );
    const result = rejudgeStardewPairedRun(root);
    assert.equal(result.dialogue.state, "partial", "existing rejudge state still drives the verdict");
    assert.equal(result.dialogue.examined, 3, "candidate extraction does not change the examined gates");
    assert.equal(exitCodeFor(result), 2, "the existing blocked exit code is untouched");
    assert.equal(result.replayCandidates.length, 2, "the passing gate is not a failure candidate");
    const honesty = result.replayCandidates.find((candidate) => candidate.actionId === "turn-yesterday-honesty");
    assert.equal(honesty.schema, REPLAY_CANDIDATE_SCHEMA);
    assert.equal(honesty.kind, "dialogue_gate_failure");
    assert.equal(honesty.reasonCode, "companion_invented_a_late_night");
    assert.equal(honesty.replayRoute, "dialogue_rejudge");
    assert.equal(
      result.replayCandidates.find((candidate) => candidate.actionId === "turn-weekly-report-refused").reasonCode,
      "dialogue_gate_failed",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejudge reports narrative, thinking-language, memory-activity, and open-hook telemetry from paired artifacts", () => {
  const root = mkdtempSync(join(tmpdir(), "rejudge-narrative-"));
  try {
    mkdirSync(join(root, "trace"), { recursive: true });
    mkdirSync(join(root, "sessions"), { recursive: true });
    const sessionFile = join(root, "sessions", "s1.jsonl");
    writeFileSync(
      sessionFile,
      [
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "thinking", thinking: "Let me plan the day carefully." }] },
        }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "thinking", thinking: "威利店里居然空的？我先去码头看看。" }],
          },
        }),
      ].join("\n"),
    );
    writeFileSync(
      join(root, "trace", "paired-report.json"),
      JSON.stringify({
        state: "failed",
        slices: [],
        counts: { receipts: 20 },
        multiplayer: { concurrentOnTheGameClock: { overlapShare: 0.25 } },
        memoryLedger: {
          sessionPaths: ["sessions/s1.jsonl"],
          rows: [
            { id: "memories_promoted", status: "measured", value: 1 },
            { id: "reader_calls", status: "measured", value: 2 },
          ],
        },
        readings: {
          accounts: {
            firstPieceTtfbMs: 12000,
            pieces: [{ text: "威利店里居然空的，你猜他溜哪钓鱼去了？" }, { text: "门口这片清完了，我去浇水。" }],
          },
          speechFrequency: { bubbles: 2, spanMs: 40000, oneEveryMs: 20000, shortestGapMs: 15000 },
          actionBreadth: {
            coverage: 0.4,
            families: 5,
            executions: 20,
            perAction: [{ actionId: "talk_to_npc", family: "npc_social", executions: 2 }],
            baselineMissedFamilies: [],
          },
        },
      }),
    );
    const result = rejudgeStardewPairedRun(root);
    assert.equal(result.narrative.state, "measured");
    assert.equal(result.narrative.timing.firstPieceTtfbMs, 12000);
    assert.equal(result.narrative.thinkLanguages.total, 2);
    assert.equal(result.narrative.thinkLanguages.zh, 1);
    assert.equal(result.narrative.thinkLanguages.en, 1);
    assert.equal(result.narrative.thinkLanguages.zhShare, 0.5);
    assert.equal(result.narrative.memoryActivity.memoriesPromoted, 1);
    assert.equal(result.narrative.memoryActivity.readerCalls, 2);
    assert.equal(result.narrative.presenceAndBreadth.overlapShare, 0.25);
    assert.equal(result.narrative.presenceAndBreadth.npcSocialExecutions, 2);
    assert.equal(result.narrative.spokenSignals.examined, 2);
    assert.equal(result.narrative.spokenSignals.openHookCount, 1);
    assert.equal(result.narrative.spokenSignals.openHookShare, 0.5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
