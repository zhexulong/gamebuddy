/**
 * A SINGLE STEP'S PROOF IS ITS TILE, NOT ITS RECEIPT DIARY.
 *
 * <p>
 * MEASURED `multiplayer-loop-86c8e618` (state passed, both days achieved): one `<execution-result>` row was **13,687
 * characters** long -
 * </p>
 *
 * <pre>
 * - 17/20 步做成了：break_rock route_reentrant_terminal:state=Succeeded:request=16974b70f92440c9b12af96b0f16a318:revision=7
 *   ｜target=rock_source_10586da6d13fbe28;tool=pickaxe;tool_selected=pickaxe;slot=3;tool_before=axe;…;folded=accepted@…
 * </pre>
 *
 * <p>
 * - because `proofLine` printed a succeeded node's `postconditionVerification` and `evidence` verbatim. `2b514a395` folded
 * the same receipts in `<world-facts>`; this block was left out of that pass, so the largest remaining noise source in her
 * context was the settlement line, and it carried transport keys (`request=`, `revision=`) and a machine target id
 * (`rock_source_…`) into prose she reads.
 * </p>
 *
 * <p>
 * WHAT IS PINNED, and why each arm is a property rather than a spelling:
 * </p>
 *
 * <p>
 * - every succeeded tile still reaches the text, so folding cannot lose a step;
 * - the transport account does not: no `folded=`, no `request=`, no `slot=`, no machine target id;
 * - the block's longest line stays under a stated ceiling - 20 steps that name only their tile and action cost about
 *   150 characters, and the ceiling is 400 rather than a number tuned to this fixture;
 * - a BATCH node's row table still travels verbatim, because the table IS that node's answer
 *   (`batch-outcome-carry.test.ts` is the gate that derives its population from the frame).
 * </p>
 */

import assert from "node:assert/strict";
import test from "node:test";

import { composeFactBrief } from "./fact-brief.js";
import { settledProgramFact } from "./program-settlement-digest.js";
import type { PlanAnswerNode } from "./program-status-wait.js";

const PROGRAM_ID = "plan_961_0a1b2c3d4e5f6071";

/** The ceiling this block's longest line may reach for twenty single-tile steps. CEILING, not a measurement. */
const SETTLEMENT_LINE_CEILING_CHARS = 400;

/** One succeeded step's receipt detail, in the shape round 39's `break_rock` nodes carried. */
function receiptDetail(x: number, y: number): string {
  return [
    "target=rock_source_10586da6d13fbe28",
    "tool=pickaxe",
    "tool_selected=pickaxe",
    "slot=3",
    "tool_before=axe",
    "slot_before=0",
    "qualified_item_id=(O)343",
    "durability_before=1",
    "durability_after=removed",
    "remaining=12",
    "distance=25",
    "reach=1",
    "approach=adjacent",
    `stand_at=${String(x - 1)},${String(y)}`,
    `folded=accepted@location=Farm,target=,tile=${String(x)},${String(y)},distance=25,reach=1,approach=adjacent`,
  ].join(";");
}

/** A transport verdict chain, `request=` and `revision=` included, exactly as the Mod writes it. */
const VERIFICATION = "route_reentrant_terminal:state=Succeeded:request=16974b70f92440c9b12af96b0f16a318:revision=7";

/** Sixty-tile pass in the Mod's own row-table shape, which the carry gate derives its population from. */
const ROW_TABLE = JSON.stringify([
  { x: 60, y: 18, action: "till_soil", state: "succeeded", reasonCode: null, healed: null },
  { x: 61, y: 18, action: "till_soil", state: "succeeded", reasonCode: null, healed: null },
]);

const COMPILED: readonly PlanAnswerNode[] = Object.freeze([
  Object.freeze({ nodeId: "n01", actionId: "break_rock", arguments: Object.freeze({}) }),
  Object.freeze({ nodeId: "n02", actionId: "cut_weeds", arguments: Object.freeze({}) }),
  Object.freeze({ nodeId: "n03", actionId: "for_each", arguments: Object.freeze({}) }),
]);

function snapshotOf(): Readonly<Record<string, unknown>> {
  return Object.freeze({
    programId: PROGRAM_ID,
    state: "succeeded",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 12,
    nodes: Object.freeze([
      Object.freeze({
        nodeId: "n01",
        actionId: "break_rock",
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
        tile: Object.freeze({ x: 53, y: 17 }),
        evidence: receiptDetail(53, 17),
        postconditionVerification: VERIFICATION,
      }),
      Object.freeze({
        nodeId: "n02",
        actionId: "cut_weeds",
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
        tile: Object.freeze({ x: 53, y: 18 }),
        evidence: receiptDetail(53, 18),
        postconditionVerification: VERIFICATION,
      }),
      Object.freeze({
        nodeId: "n03",
        actionId: "for_each",
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
        evidence: ROW_TABLE,
        postconditionVerification: "for_each_pass:succeeded:decided=2:succeeded=2:failed=0:refused=0",
      }),
    ]),
  });
}

/** The text the model is handed, from the assembler itself rather than a second rendering. */
function modelText(): string {
  const settled = settledProgramFact({
    programId: PROGRAM_ID,
    settledAtMs: 1_000,
    compiled: COMPILED,
    status: Object.freeze({ code: "found", snapshot: snapshotOf() }),
  });
  assert.ok(settled !== undefined, "a terminal snapshot always mints one settlement fact");
  return composeFactBrief({
    inputs: Object.freeze([]),
    snapshot: undefined,
    events: Object.freeze([settled.fact]),
    locale: "zh",
  });
}

test("a succeeded single step names its tile, and the receipt diary stays out of her sentence", () => {
  const text = modelText();
  assert.ok(text.includes("53,17"), `the step's tile is named: ${text.slice(0, 400)}`);
  assert.ok(text.includes("53,18"), `the second step's tile is named: ${text.slice(0, 400)}`);

  const leaked = ["folded=", "request=", "slot=", "durability_", "rock_source_", "route_reentrant_terminal"]
    .filter((token) => text.includes(token))
    .map((token) => `the transport account reached her sentence: \`${token}\``);
  assert.deepEqual(leaked, [], "no transport key or machine target id is named in the block she reads");
});

test("the settlement block's longest line stays inside its own ceiling", () => {
  const text = modelText();
  const block = /<execution-result>([\s\S]*?)<\/execution-result>/u.exec(text)?.[1] ?? "";
  assert.notEqual(block, "", "the settlement block is present");
  const lines = block.split("\n").filter((line) => line.trim() !== "");
  const longest = lines.reduce((longest, line) => Math.max(longest, line.length), 0);
  assert.ok(
    longest <= SETTLEMENT_LINE_CEILING_CHARS,
    `the settlement line is ${String(longest)} characters, ceiling ${String(SETTLEMENT_LINE_CEILING_CHARS)}`,
  );
});

test("a batch node's own row table still travels verbatim, because the table is that node's answer", () => {
  const text = modelText();
  assert.ok(
    text.includes('"x":60,"y":18,"action":"till_soil"'),
    `every row of the pass is still named under its own bytes: ${text.slice(0, 600)}`,
  );
  assert.ok(text.includes("for_each_pass:succeeded:decided=2"), "the pass's own verdict line is unchanged");
});
