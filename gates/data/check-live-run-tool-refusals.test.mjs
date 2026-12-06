// red-proof: history the run `multiplayer-loop-cf5a22e4` and these directions are the same population - three refusals of
// one tool is a loop (red, and the loop names the tool and its code), two is a retry (green), two tools refusing once each
// are not one loop (green), a run that wrote no session file is `not_measured` rather than green, and a sentence ABOUT a
// refusal is not the refusal. Before this gate, `cf5a22e4`'s 210 refusals of `stardew_yield_turn` were invisible to every
// gate in the repo because all of them read the world.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { auditToolRefusals, refusalCode, refusalLoops } from "./check-live-run-tool-refusals.mjs";

const result = (tool, text, timestamp = "2026-12-06T10:00:00.000Z") =>
  JSON.stringify({
    type: "message",
    timestamp,
    message: { role: "toolResult", toolName: tool, content: [{ type: "text", text }] },
  });

function runRoot(files) {
  const root = mkdtempSync(join(tmpdir(), "refusal-audit-"));
  mkdirSync(join(root, "surface-sessions", "game-1", "sessions"), { recursive: true });
  for (const [name, lines] of Object.entries(files))
    writeFileSync(join(root, "surface-sessions", "game-1", "sessions", name), `${lines.join("\n")}\n`);
  return root;
}

test("three refusals of one tool with no success between them is a loop, and the loop names the tool", () => {
  const refusals = [
    { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t1" },
    { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t2" },
    { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t3" },
  ];
  const loops = refusalLoops(refusals);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].tool, "stardew_yield_turn");
  assert.equal(loops[0].count, 3);
  // One refusal, or two, is a retry: the gate must not call a model lazy for asking twice.
  assert.equal(refusalLoops(refusals.slice(0, 2)).length, 0);
  // Two tools refusing once each are two retries, not one loop.
  assert.equal(
    refusalLoops([
      { tool: "a", code: "silent_turn_owes_the_player", at: "t1" },
      { tool: "b", code: "silent_turn_owes_the_player", at: "t2" },
    ]).length,
    0,
  );
});

test("the audit reads the run's own session files, and a run with none is not_measured rather than green", () => {
  const withLoop = runRoot({
    "s1.jsonl": [
      result("stardew_yield_turn", "blocked: silent_turn_owes_the_player", "2026-12-06T10:00:01.000Z"),
      result("stardew_yield_turn", "blocked: silent_turn_owes_the_player", "2026-12-06T10:00:03.000Z"),
      result("stardew_yield_turn", "blocked: silent_turn_owes_the_player", "2026-12-06T10:00:05.000Z"),
    ],
    "s2.jsonl": [result("stardew_observe", "ok")],
  });
  const red = auditToolRefusals({ root: withLoop });
  assert.equal(red.verdict, "failed");
  assert.match(red.reason, /^stardew_yield_turn:silent_turn_owes_the_player:x3:/u);
  assert.equal(red.examined, 3);
  // The falsifier in the other direction: a run whose tools answered every time is a pass, and says the zero is real.
  const clean = runRoot({ "s1.jsonl": [result("stardew_observe", "ok"), result("stardew_plan_work", "accepted")] });
  const green = auditToolRefusals({ root: clean });
  assert.equal(green.verdict, "passed");
  assert.equal(green.reason, "no_tool_refused");
  // A run that wrote no session file measured nothing, and must not read as a pass.
  const empty = mkdtempSync(join(tmpdir(), "refusal-audit-empty-"));
  const unmeasured = auditToolRefusals({ root: empty });
  assert.equal(unmeasured.verdict, "not_measured");
  assert.equal(unmeasured.reason, "no_session_files_under_this_run_root");
  for (const path of [withLoop, clean, empty]) rmSync(path, { recursive: true, force: true });
});

test("a code is a code the tool printed, not a word that happens to appear", () => {
  assert.equal(refusalCode("blocked: silent_turn_owes_the_player"), "silent_turn_owes_the_player");
  assert.equal(refusalCode("everything is fine"), null);
  // The words alone are not the code: a message ABOUT the refusal is not a refusal.
  assert.equal(refusalCode("the player was told the turn stays open"), null);
});
