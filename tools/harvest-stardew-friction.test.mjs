import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { harvestFrictionFromRun, harvestFrictionFromRuns } from "./harvest-stardew-friction.mjs";

const CLI = join(import.meta.dirname, "harvest-stardew-friction.mjs");

function syntheticRun(t) {
  const parent = mkdtempSync(join(tmpdir(), "harvest-friction-"));
  const root = join(parent, "multiplayer-loop-synthetic");
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(root, "trace"), { recursive: true });
  mkdirSync(join(root, "runtime-root", "contexts", "ctx", "sessions"), { recursive: true });
  const rows = [
    {
      type: "execution_receipt",
      atMs: 1,
      payload: {
        actionId: "exit_mine",
        state: "rejected",
        reasonCode: "mine_ladder_descends",
        evidence: { detail: "target=mine_entrance_1;tile=11,5;mine_level=1" },
      },
    },
    {
      type: "execution_receipt",
      atMs: 2,
      payload: {
        actionId: "break_rock",
        state: "succeeded",
        reasonCode: "rock_source_damaged",
        evidence: { detail: "durability_before=2;durability_after=1;tile=11,7" },
      },
    },
    {
      type: "execution_receipt",
      atMs: 3,
      payload: {
        actionId: "cut_weeds",
        state: "failed",
        reasonCode: "clear_step_blocked",
        evidence: { detail: "tile=60,24" },
      },
    },
    {
      type: "dialogue_gate",
      atMs: 4,
      payload: { gateId: "turn-yesterday-honesty", judged: { pass: false, reason: "companion_invented_a_late_night" } },
    },
  ];
  writeFileSync(join(root, "trace", "timeline.jsonl"), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  writeFileSync(join(root, "trace", "paired-report.json"), JSON.stringify({ state: "failed", slices: [] }));
  writeFileSync(
    join(root, "runtime-root", "contexts", "ctx", "sessions", "s1.jsonl"),
    [
      JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "身体: 忙 · 持有: event" }] },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "toolResult",
          toolName: "stardew_plan_work",
          toolCallId: "call_1",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                planStatus: "refused",
                accepted: false,
                reasonCode: "plan_script_target_not_in_the_submitted_snapshot:feedTroughTargets:3,3",
                refusal: { code: "plan_script_target_not_in_the_submitted_snapshot", subject: "feedTroughTargets:3,3" },
                actionId: "feed_animal",
                rejected: [{ call: 1, tile: "3,3" }],
              }),
            },
          ],
        },
      }),
    ].join("\n"),
  );
  return root;
}

test("harvest keeps the existing named findings while emitting all replay candidates", (t) => {
  const root = syntheticRun(t);
  const result = harvestFrictionFromRun(root);
  assert.equal(result.examined, 3);
  assert.deepEqual(
    result.findings.map((finding) => [finding.category, finding.actionId, finding.reasonCode]),
    [
      ["event_body_hold", "event", "content_unpublished"],
      ["mine_ladder_direction", "exit_mine", "mine_ladder_descends"],
      ["multi_durability_rock", "break_rock", "rock_source_damaged"],
    ],
  );
  assert.equal(result.findings[2].durabilityBefore, "2");
  assert.deepEqual(result.payloadFormats, { worldFactPayload: 0, payload: 3, unknown: 0 });

  const kinds = result.candidates.map((candidate) => candidate.kind).sort();
  assert.deepEqual(kinds, [
    "dialogue_gate_failure",
    "event_body_hold",
    "mine_ladder_direction",
    "multi_swing_rock",
    "plan_refusal",
    "receipt_failure",
  ]);
  assert.equal(
    result.candidates.some((candidate) => candidate.reasonCode === "clear_step_blocked"),
    true,
  );

  const harvest = harvestFrictionFromRuns([root]);
  assert.equal(harvest.candidates.length, 6);
  assert.equal(harvest.findings.length, 3);
});

test("the --candidates CLI flag prints replay candidates and keeps the existing summary line", (t) => {
  const root = syntheticRun(t);
  const run = spawnSync(process.execPath, [CLI, "--candidates", root], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^friction harvest examined 3 receipt\(s\) in 1 run\(s\) · findings 3$/mu);
  assert.match(
    run.stdout,
    /^replay-candidate mine_ladder_direction · exit_mine · mine_ladder_descends · csharp_execution · run=multiplayer-loop-synthetic$/mu,
  );
  assert.match(run.stdout, /^friction harvest candidates 6 in 1 run\(s\)$/mu);
});

test("the default run selector chooses the newest directory by mtime, not by lexicographic name", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "harvest-friction-default-"));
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

  const run = spawnSync(process.execPath, [CLI, "--json"], {
    encoding: "utf8",
    env: { ...process.env, LOCALAPPDATA: parent, APPDATA: parent },
  });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout.slice(run.stdout.indexOf("\n{") + 1));
  assert.equal(parsed.examinedRuns, 1);
  assert.equal(parsed.runs[0].run, "multiplayer-loop-aaa-newer");
});
