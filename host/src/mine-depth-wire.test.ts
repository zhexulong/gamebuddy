import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { newEnvelope, validateBridgeMessage } from "./extensions/stardew/bridge/protocol.js";

/**
 * THE WIRE ACCEPTS A FARMHAND WHO HAS NEVER BEEN DOWN THE MINE.
 *
 * MEASURED 2026-12-07, three runs in a row: every snapshot was refused, the bridge closed, and the companion player's control
 * pipe hit EOF three seconds after placement - the run died in 30 seconds and no log named the cause. `Farmer.deepestMineLevel`
 * is 0 until she first takes a ladder, so a rule that demanded a positive integer rejected the first frame of every run.
 *
 * Level 0 IS a floor for `deepestMineLevel` (she has never gone deeper than nothing) and is NOT a floor for `mineLevel` (the
 * surface has no shaft, and `null` is what the Mod sends there).
 *
 * THE FRAME IS THE GOLDEN REPLAY'S OWN, not a hand-written projection: a scope built here would be a second spelling of the
 * scope the wire actually carries, and the first version of this file failed on exactly that (`invalid_scope`).
 */
const golden = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "..", "fixtures", "bridge-v1", "golden-sequence.json"), "utf8"),
);
const scope = golden.scope;
const nowMs = golden.nowMs;
const goldenSnapshot = golden.messages.find((message: { type: string }) => message.type === "snapshot").payload;

const admitted = (mineLevel: unknown, deepestMineLevel: unknown): string | null => {
  const frame = newEnvelope(
    "snapshot",
    scope,
    { ...goldenSnapshot, mineLevel, deepestMineLevel },
    "corr_mine_depth",
    nowMs,
  );
  const verdict = validateBridgeMessage(frame, scope, nowMs) as unknown as { ok?: boolean; code?: string } | null;
  if (verdict === null || verdict === undefined) return null;
  return verdict.ok === true ? null : String(verdict.code ?? JSON.stringify(verdict));
};

test("a farmhand who has never gone down a mine is admitted: deepest 0 is a fact, not a missing reading", () => {
  assert.equal(admitted(null, 0), null, "day one on the farm must not be refused");
});

test("a shaft's floor is positive, and the surface is null", () => {
  assert.equal(admitted(12, 12), null, "twelve floors down, twelve reached");
  assert.notEqual(admitted(0, 5), null, "there is no floor 0: the surface sends null");
  assert.notEqual(admitted(12, -1), null, "a negative depth is a frame no Mod wrote");
  assert.notEqual(admitted("12", 12), null, "a string is not a level");
});

test("both fields are optional: a frame from a build that predates them still lands", () => {
  const frame = newEnvelope("snapshot", scope, { ...goldenSnapshot }, "corr_no_depth", nowMs);
  const verdict = validateBridgeMessage(frame, scope, nowMs) as unknown as { ok?: boolean } | null;
  assert.equal(verdict === null || verdict === undefined || verdict.ok === true, true);
});
