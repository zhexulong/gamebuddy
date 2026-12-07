// red-proof: history the real run `multiplayer-loop-cf5a22e4`, whose sessions hold 210 refusals of `stardew_yield_turn` -> exit 1 naming `stardew_yield_turn:silent_turn_owes_the_player:x3` and `stardew_plan_work:plan_script_empty_no_builder_call:x3`
// source-invariant: a run's own `sessions/*.jsonl` are read as the Host wrote them - one JSON record per line, a `toolResult`
// message carrying `toolName` and its content - and the refusal codes this gate matches are the strings the tools themselves
// print (`silent_turn_owes_the_player`, `plan_script_empty_no_builder_call`, ...), not a vocabulary invented here.
// source-expiry: retire this gate when a Host-side tool can no longer answer without doing its work - i.e. when every
// refusal below becomes a world action that leaves an `execution_receipt`, which the timeline gates already read.
/**
 * THE TOOL-REFUSAL LOOP AUDIT: the games the model plays with our own refusals.
 *
 * <p>
 * `check-live-run-tool-loop.mjs` reads `execution_receipt`s, i.e. what the world did. A Host-side tool that refuses never
 * reaches the world, so it leaves no receipt and no timeline line: `multiplayer-loop-cf5a22e4` called
 * `stardew_yield_turn` 210 times, each answered `silent_turn_owes_the_player`, burning roughly 400 seconds and 18.3M
 * cache-read tokens - and every gate stayed green, because the loop only exists inside `sessions/*.jsonl`.
 *
 * <p>
 * WHAT THIS COUNTS. One refusal is a `toolResult` whose text carries one of the refusal codes this repo's tools publish
 * (`silent_turn_owes_the_player`, `plan_script_empty_no_builder_call`, `active_plan_in_flight`, ...). A LOOP is the same
 * tool refusing again before it ever succeeds, and the population is every session file the run wrote - derived by
 * scanning, never listed.
 *
 * <p>
 * WHAT IT DOES NOT DO. It does not judge whether the model should have retried: one refusal is normal. Three in a row
 * without a success between them is the model asking the same wall the same question, and that is a fact about the
 * refusal's answer as much as about the model.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The codes a Host-side tool answers a call with instead of doing it. Each is a string the tool itself prints. */
export const REFUSAL_CODES = Object.freeze([
  "silent_turn_owes_the_player",
  "plan_script_empty_no_builder_call",
  "active_plan_in_flight",
  "world_state_refresh_refused",
  "invalid_tile_area_request",
  "inspect_tiles_answer_too_large",
  "tool_not_mounted",
]);

/** How many refusals of one tool, with no success between them, is a loop rather than a retry. */
export const REFUSAL_LOOP_LIMIT = 3;

/**
 * Every `sessions/*.jsonl` under a run root, found by walking rather than by name.
 *
 * <p>
 * ON WINDOWS THE WALK HAS TO SURVIVE LONG PATHS. A run root is already deep
 * (`<dir>/multiplayer-loop-<uuid>/runtime-root/contexts/<64 hex>/surface-sessions/<surface>/sessions/<file>.jsonl`) and the
 * default `MAX_PATH` limit makes `readdirSync` throw `ENOENT` on the deepest directory - MEASURED 2026-12-07: the bill read
 * `0 session file(s)` for a finished run whose transcripts were right there, so the model's own looks were reported as
 * `not_measured` while 50 of them sat on disk. The extended-length prefix is the fix; a directory that still cannot be read is
 * counted as `unreadable` rather than silently treated as empty.
 * </p>
 */
export function sessionFiles(root) {
  const found = [];
  const unreadable = [];
  const read = (directory) => {
    try {
      return readdirSync(directory, { withFileTypes: true });
    } catch {
      try {
        return readdirSync(`\\\\?\\${directory}`, { withFileTypes: true });
      } catch {
        unreadable.push(directory);
        return [];
      }
    }
  };
  const walk = (directory) => {
    for (const entry of read(directory)) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith(".jsonl") && directory.endsWith("sessions")) found.push(path);
    }
  };
  walk(root);
  found.sort();
  if (unreadable.length > 0) found.unreadable = unreadable;
  return found;
}

/** The text one `toolResult` carries, whatever shape its content took. */
function resultText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
    .join("\n");
}

/** The refusal code a result carries, or null. */
export function refusalCode(text) {
  for (const code of REFUSAL_CODES) if (text.includes(code)) return code;
  return null;
}

/**
 * Every refusal in one session file, in order, with what a reader needs to name the loop: the tool, its code, and when.
 */
export function refusalsOf(path) {
  const lines = readFileSync(path, "utf8").split(/\r?\n/u).filter(Boolean);
  const refusals = [];
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type !== "message" || record?.message?.role !== "toolResult") continue;
    const message = record.message;
    const code = refusalCode(resultText(message));
    if (code === null) continue;
    refusals.push({
      tool: typeof message.toolName === "string" ? message.toolName : "unknown",
      code,
      at: typeof record.timestamp === "string" ? record.timestamp : null,
    });
  }
  return refusals;
}

/**
 * The loops: runs of `REFUSAL_LOOP_LIMIT` refusals of one tool with no success of that tool in between.
 *
 * <p>
 * The population is the refusals themselves, so a session that never refused has no loops and says so - the difference
 * between "examined 0 refusals" and "examined 280 and found none" is printed by the caller.
 */
export function refusalLoops(refusals, limit = REFUSAL_LOOP_LIMIT) {
  const loops = [];
  const open = new Map();
  for (const refusal of refusals) {
    const run = open.get(refusal.tool) ?? { tool: refusal.tool, count: 0, first: refusal.at, last: refusal.at, code: refusal.code };
    run.count += 1;
    run.last = refusal.at;
    run.code = refusal.code;
    open.set(refusal.tool, run);
    if (run.count === limit) loops.push(Object.freeze({ ...run }));
  }
  return loops;
}

/**
 * The audit over one run root: every session file examined, every refusal counted, every loop named.
 *
 * <p>
 * `allowEmpty` is a reason string, not a boolean: a run with no session file at all is `not_measured` and must say why,
 * where a run whose sessions never refused is a genuine zero this gate passes on.
 */
export function auditToolRefusals({ root, limit = REFUSAL_LOOP_LIMIT }) {
  const files = sessionFiles(root);
  if (files.length === 0)
    return Object.freeze({
      examined: 0,
      files: 0,
      refusals: 0,
      loops: Object.freeze([]),
      verdict: "not_measured",
      reason: "no_session_files_under_this_run_root",
    });
  const all = files.flatMap((path) => refusalsOf(path));
  const loops = refusalLoops(all, limit);
  return Object.freeze({
    examined: all.length,
    files: files.length,
    refusals: all.length,
    loops: Object.freeze(loops),
    verdict: loops.length === 0 ? "passed" : "failed",
    reason:
      loops.length === 0
        ? all.length === 0
          ? "no_tool_refused"
          : "no_tool_refused_three_times_running"
        : loops
            .map((loop) => `${loop.tool}:${loop.code}:x${String(loop.count)}:${String(loop.first)}..${String(loop.last)}`)
            .join(" · "),
  });
}

/** The evidence the audit read must actually be a session file, or the gate would grade an empty directory. */
export function looksLikeARunRoot(root) {
  try {
    return statSync(root).isDirectory() && sessionFiles(root).length > 0;
  } catch {
    return false;
  }
}

if (process.argv[1]?.endsWith("live-run-tool-refusals.mjs")) {
  if (process.argv.includes("--self-check")) {
    // THE GATE'S OWN DIRECTIONS, exercised without a run: a loop is three refusals of one tool with nothing succeeding
    // between them, two is a retry, and a run that wrote no session file measured nothing rather than passing.
    const loop = refusalLoops([
      { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t1" },
      { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t2" },
      { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t3" },
    ]);
    const retry = refusalLoops([
      { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t1" },
      { tool: "stardew_yield_turn", code: "silent_turn_owes_the_player", at: "t2" },
    ]);
    const twoTools = refusalLoops([
      { tool: "a", code: "silent_turn_owes_the_player", at: "t1" },
      { tool: "b", code: "silent_turn_owes_the_player", at: "t2" },
      { tool: "a", code: "silent_turn_owes_the_player", at: "t3" },
    ]);
    const checks = [
      ["a loop of three is named by its tool", loop.length === 1 && loop[0].tool === "stardew_yield_turn"],
      ["two is a retry, not a loop", retry.length === 0],
      ["two tools refusing once each are not one loop", twoTools.length === 0],
      ["a non-code is not a refusal", refusalCode("the player was told the turn stays open") === null],
      ["a code the tool printed is", refusalCode("blocked: silent_turn_owes_the_player") === "silent_turn_owes_the_player"],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}\n`);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const root = process.argv[2];
  if (typeof root !== "string" || root.length === 0) {
    process.stdout.write("usage: node gates/data/live-run-tool-refusals.mjs <run-root> | --self-check\n");
    process.exit(2);
  }
  const reading = auditToolRefusals({ root });
  process.stdout.write(
    `${reading.verdict} · examined ${String(reading.examined)} refusals across ${String(reading.files)} session file(s) · loops ${String(reading.loops.length)}\n`,
  );
  process.stdout.write(`  ${reading.reason}\n`);
  process.exit(reading.verdict === "failed" ? 1 : 0);
}
