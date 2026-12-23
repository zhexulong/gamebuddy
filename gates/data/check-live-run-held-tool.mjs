// red-proof: history a finished run whose receipts name five tool categories while every snapshot says the same hand - measured
//   on `multiplayer-loop-93c8a5dd`: 59 receipts carry `;tool=`, the categories include hoe, can, pickaxe, scythe and axe, and
//   `currentTool` is `(T)Axe@0` in every one of 300+ snapshots -> exit 1 naming the categories she used and the single hand
// source-invariant: the run directory is read as the Mod wrote it - receipts from `trace/timeline.jsonl` and the hand from the
//   same file's snapshots - so this gate declares no schema of its own
// source-expiry: when the Mod publishes a typed tool-selection ledger, read that instead of `currentTool` inside the snapshot
/**
 * THE HAND THAT NEVER MOVES, as a gate.
 *
 * WHY (measured 2026-12-06 on `multiplayer-loop-93c8a5dd`, reported by the player as "she never changes tool"): the body
 * controller selects the declared tool, runs the swing and RESTORES the previous slot in a `finally`
 * (`farmhandexecutioncontroller.resourcetoolactions.cs` `WithRestoredTool` -> `RestoreToolSelection`), all inside one frame.
 * The world block therefore never sees the hoe, the can, the pickaxe or the scythe in her hand, and neither does the screen:
 * 59 receipts named a tool, and `currentTool` said `(T)Axe@0` for the whole run.
 *
 * THE PROPERTY IS NOT "the hand moves with every swing". It is that a run which USED several tool categories must be a run
 * whose published hand took at least two values - a body that swings four tools while its own state says it holds one is a
 * body whose hand is not being published, and no later reader can tell that from a body that refused to switch.
 *
 *   node gates/data/check-live-run-held-tool.mjs --run-dir <dir>
 *   node gates/data/check-live-run-held-tool.mjs --self-check
 *
 * Exit 0 passed, 1 failed, 2 blocked (no readable run), 3 unmeasured (no tool receipts).
 */
export const gateDeclaration = {
  id: "check-live-run-held-tool",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";

/** How many tool receipts a run must have before "the hand never moved" is a statement rather than a small sample. */
export const MIN_TOOL_RECEIPTS = 10;

/** `tool=hoe` / `tool=(T)Hoe` / `tool=axe` - the category or item a receipt says it used. */
const TOOL_IN_EVIDENCE = /;tool=([A-Za-z0-9_()]+)/gu;

/** The hand one snapshot publishes, or undefined when the reading carries no hand at all. */
export function heldHand(world) {
  const tool = world?.currentTool;
  if (typeof tool !== "string" || tool.length === 0) return undefined;
  const slot = world?.currentToolSlot;
  return `${tool}@${String(slot ?? "?")}`;
}

/** Every receipt that names a tool, and every hand the run published, in one walk. */
export function readRun(runDir) {
  const path = `${runDir}/trace/timeline.jsonl`;
  if (!existsSync(path)) return null;
  const tools = new Set();
  const hands = new Set();
  let receipts = 0;
  let toolReceipts = 0;
  let snapshots = 0;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (line.length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type === "snapshot") {
      snapshots += 1;
      const hand = heldHand(event.payload?.snapshot ?? event.payload ?? {});
      if (hand !== undefined) hands.add(hand);
      continue;
    }
    if (event?.type !== "execution_receipt") continue;
    receipts += 1;
    // THE EVIDENCE ARRIVES IN TWO SHAPES: the bridge's own receipts carry a string, and the timeline records the Mod's as an
    // object with `chore`/`detail`. Both are read the same way - the gate asks what the receipt SAID, not how it was packed.
    const raw = event.payload?.evidence;
    const evidence = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    for (const match of evidence.matchAll(TOOL_IN_EVIDENCE)) {
      toolReceipts += 1;
      tools.add(String(match[1]));
    }
  }
  return Object.freeze({
    receipts,
    toolReceipts,
    snapshots,
    tools: Object.freeze([...tools].sort()),
    hands: Object.freeze([...hands].sort()),
  });
}

/** The verdict: a run that used several tools must publish more than one hand. */
export function heldToolVerdict(run) {
  if (run === null) return Object.freeze({ state: "blocked", reasons: Object.freeze(["run_unreadable"]) });
  if (run.toolReceipts < MIN_TOOL_RECEIPTS)
    return Object.freeze({
      state: "unmeasured",
      reasons: Object.freeze([`too_few_tool_receipts:${String(run.toolReceipts)}`]),
    });
  if (run.snapshots === 0) return Object.freeze({ state: "blocked", reasons: Object.freeze(["no_snapshots"]) });
  const reasons = [];
  if (run.tools.length >= 2 && run.hands.length < 2)
    reasons.push(
      `one_hand_for_several_tools: used ${run.tools.join(",")} · published hand ${run.hands.join(",") || "none"}`,
    );
  if (run.hands.length === 0) reasons.push("no_hand_published");
  return Object.freeze({ state: reasons.length === 0 ? "passed" : "failed", reasons: Object.freeze(reasons) });
}

function report(runDir) {
  const run = readRun(runDir);
  const verdict = heldToolVerdict(run);
  const examined = run === null ? 0 : run.toolReceipts;
  const line =
    `examined ${String(examined)} tool receipts · receipts ${String(run?.receipts ?? 0)} · snapshots ${String(run?.snapshots ?? 0)}` +
    ` · tools ${run?.tools.join(",") || "none"} · hands ${run?.hands.join(",") || "none"} · ${verdict.state}`;
  process.stdout.write(`${line}\n`);
  for (const reason of verdict.reasons) process.stdout.write(`  ! ${reason}\n`);
  return verdict.state === "passed" ? 0 : verdict.state === "blocked" ? 2 : verdict.state === "unmeasured" ? 3 : 1;
}

function selfCheck() {
  const failing = {
    receipts: 20,
    toolReceipts: 20,
    snapshots: 20,
    tools: ["axe", "hoe", "watering_can"],
    hands: ["(T)Axe@0"],
  };
  const passing = { ...failing, hands: ["(T)Axe@0", "(T)Hoe@3", "(T)WateringCan@4"] };
  const small = { ...failing, toolReceipts: 2 };
  const cases = [
    ["one hand for several tools", heldToolVerdict(failing).state, "failed"],
    ["several hands for several tools", heldToolVerdict(passing).state, "passed"],
    ["too few tool receipts to say anything", heldToolVerdict(small).state, "unmeasured"],
    ["an unreadable run", heldToolVerdict(null).state, "blocked"],
  ];
  let bad = 0;
  for (const [label, actual, expected] of cases) {
    const ok = actual === expected;
    if (!ok) bad += 1;
    process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${label}: ${actual} (expected ${expected})\n`);
  }
  process.stdout.write(`self-check examined ${String(cases.length)} cases · mismatched ${String(bad)}\n`);
  return bad === 0 ? 0 : 1;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/gu, "/")}`) {
  const args = process.argv.slice(2);
  if (args.includes("--self-check")) process.exit(selfCheck());
  const runDirIndex = args.indexOf("--run-dir");
  if (runDirIndex === -1 || args[runDirIndex + 1] === undefined) {
    process.stderr.write("usage: check-live-run-held-tool.mjs --run-dir <dir> | --self-check\n");
    process.exit(2);
  }
  process.exit(report(args[runDirIndex + 1]));
}
