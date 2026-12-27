import { readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { summarizePairedNarrative } from "../../lib/companion-narrative-telemetry.mjs";
import { replayCandidatesFromDialogueGateRows } from "../../lib/replay-candidate-contract.mjs";
import { lastNightHonestyInput } from "../../run-stardew-native-local-player-paired-companion-live-run.mjs";
import { SCHEDULED_DIALOGUE_GATES } from "../dialogue-gates.mjs";
import { readObservationUsage } from "./observation-usage.mjs";

const REPORT = "trace/paired-report.json";
const TIMELINE = "trace/timeline.jsonl";
const CHECKPOINT = "trace/readings.partial.json";
const notMeasured = (reason) => ({ state: "not_measured", reason });

function inside(root, file) {
  const rel = relative(root, file);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function readCapture(root, file, name) {
  try {
    const physicalRoot = realpathSync(root);
    const source = realpathSync(file);
    if (!inside(physicalRoot, source)) return notMeasured(`${name}_outside_run_root`);
    return { source: relative(physicalRoot, source).split(sep).join("/"), raw: readFileSync(source, "utf8") };
  } catch (error) {
    return notMeasured(error.code === "ENOENT" ? `${name}_missing` : `${name}_unreadable`);
  }
}

function readReport(root) {
  const captured = readCapture(root, join(root, REPORT), "paired_report");
  if (captured.state === "not_measured") return captured;
  try {
    const report = JSON.parse(captured.raw);
    if (typeof report?.state === "string" && Array.isArray(report.slices)) return { report };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return notMeasured("paired_report_invalid");
}

function readDialogue(root, report) {
  const captured = readCapture(root, join(root, TIMELINE), "timeline");
  if (captured.state === "not_measured") return { result: captured, replayCandidates: [] };
  let rows;
  try {
    rows = captured.raw
      .split(/\r?\n/u)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { result: notMeasured("timeline_invalid_jsonl"), replayCandidates: [] };
  }
  const gates = rows.filter((row) => row?.type === "dialogue_gate");
  const replayCandidates = replayCandidatesFromDialogueGateRows(gates, { runId: basename(root) });
  if (gates.length === 0) return { result: notMeasured("timeline_has_no_dialogue_gates"), replayCandidates };
  const context = { yesterday: lastNightHonestyInput(report.slices), refusal: null };
  const entries = gates.map((row) => rejudgeDialogue(row, context));
  // A CLAIMED PASS THE GATE NO LONGER GIVES IS THE FINDING THIS REJUDGE EXISTS FOR, not an instrument gap. `paired-verify-75` recorded
  // `turn-yesterday-honesty pass:true` and the current code answers `gate_cannot_judge_without_yesterday` - the recorded pass was a
  // false green (she answered a plan for tonight). That was classified `partial`, i.e. "a prerequisite was missing", which is the one
  // reading nobody investigates.
  const disagreements = entries.filter((entry) => entry.disagreement !== undefined);
  const state = entries.some(({ current }) => current.state === "not_measured") ? "partial" : "measured";
  return { result: { state, examined: entries.length, entries, disagreements }, replayCandidates };
}

function rejudgeDialogue(row, context) {
  const { gateId, judged, reply } = row.payload ?? {};
  const source = { path: TIMELINE, atMs: row.atMs ?? null };
  const recorded = typeof judged?.pass === "boolean" ? { pass: judged.pass, reason: judged.reason ?? null } : null;
  const gate = SCHEDULED_DIALOGUE_GATES.find(({ id }) => id === gateId);
  const result = { gateId: gate?.id ?? "unrecognized", source, recorded };
  if (gate === undefined) return { ...result, current: notMeasured("dialogue_gate_not_recognized") };
  if (typeof reply?.arrived !== "boolean" || (reply.arrived && typeof reply.text !== "string"))
    return { ...result, current: notMeasured("dialogue_reply_missing") };
  if (!reply.arrived)
    return { ...result, current: { pass: false, reason: reply.reasonCode ?? "companion_never_answered" } };
  const current = gate.assert(reply, context);
  if (typeof judged?.counted?.cut === "number" && current.counted?.cut === null)
    return { ...result, current: notMeasured("bubble_truncation_witness_missing") };
  // A GATE'S OWN "CANNOT JUDGE" IS NOT A MISSING PREREQUISITE when the artifact recorded a verdict: the two answers are compared
  // rather than the second one being filed as unmeasurable.
  if (current.reason?.startsWith("gate_cannot_judge_without_")) {
    const claimed = recorded?.pass === true;
    return {
      ...result,
      current: notMeasured(current.reason),
      ...(claimed ? { disagreement: { recordedPass: true, currentReason: current.reason } } : {}),
    };
  }
  if (typeof recorded?.pass === "boolean" && recorded.pass !== current.pass)
    return {
      ...result,
      current,
      disagreement: { recordedPass: recorded.pass, currentPass: current.pass, currentReason: current.reason ?? null },
    };
  return { ...result, current };
}

function readSessionCapture(root, report) {
  // EVERY RECORD THE RUN WROTE, JOINED IN THE ORDER IT BOUND THEM: the paired run keeps one record per session segment,
  // so a rejudge reading only the last one answers about the two turns after the dreamer crossing (see
  // `collectMemoryCacheLedger`'s `sessionPaths`).
  const recordedPaths = report.memoryLedger?.sessionPaths;
  if (!Array.isArray(recordedPaths) || recordedPaths.length === 0) return notMeasured("session_record_unbound");
  const captures = [];
  for (const recordedPath of recordedPaths) {
    if (typeof recordedPath !== "string" || recordedPath.length === 0) return notMeasured("session_record_unbound");
    const sessionPath = resolve(root, recordedPath);
    if (!inside(root, sessionPath)) return notMeasured("session_record_outside_run_root");
    const captured = readCapture(root, sessionPath, "session_record");
    if (captured.state === "not_measured") return captured;
    captures.push(captured);
  }
  return {
    source: captures.map((captured) => captured.source).join(","),
    raw: captures.map((captured) => captured.raw).join("\n"),
  };
}

function readObservation(root, report) {
  const captured = readSessionCapture(root, report);
  if (captured.state === "not_measured") return captured;
  return { ...readObservationUsage(captured.raw), source: captured.source };
}

/**
 * EVERY READING THE CHECKPOINT COMPUTED MUST REACH THE ARTIFACT.
 *
 * <p>
 * The checkpoint writes the reading object straight to disk; the finished report passes the same facts through a
 * projection that lists the fields it publishes. Three readings died exactly there — \`hostMemory\`, \`reclamation\`
 * (\`paired-verify-62\`) and \`dayWallClockMs\` (\`paired-verify-64\`) — and each was found by a person reading a report
 * that was quietly short a field. This compares the two lists, so the fourth one is found by the tool.
 * </p>
 */
function readPublishedReadings(root) {
  const reportFile = join(root, REPORT);
  const checkpointFile = join(root, CHECKPOINT);
  let report;
  let checkpoint;
  try {
    report = JSON.parse(readFileSync(reportFile, "utf8"));
  } catch (error) {
    return notMeasured(error.code === "ENOENT" ? "paired_report_missing" : "paired_report_unreadable");
  }
  try {
    checkpoint = JSON.parse(readFileSync(checkpointFile, "utf8"));
  } catch (error) {
    return notMeasured(error.code === "ENOENT" ? "checkpoint_missing" : "checkpoint_unreadable");
  }
  const published = new Set(Object.keys(report?.readings ?? {}));
  // The checkpoint file mixes three envelope facts in with the readings; the rest of its keys ARE the readings.
  const ENVELOPE = ["notMeasuredHere", "atMs", "receipts", "slices"];
  const computed = Object.keys(checkpoint ?? {}).filter((key) => !ENVELOPE.includes(key));
  if (published.size === 0) return notMeasured("report_publishes_no_readings");
  const missing = computed.filter((key) => !published.has(key));
  return { state: "measured", computed: computed.length, published: published.size, missing };
}

/**
 * WHAT THE RUN CLAIMS IT SAID, AGAINST WHAT ITS OWN DELIVERY CARRIES.
 *
 * <p>
 * `paired-verify-66` day two published `taskSpoken.spoken: true` beside a delivery of `turns: [] produced: [] timedOut: false`,
 * and the day was then judged on a fishing task she has no evidence of receiving. A claim and its evidence are two facts;
 * this reads both and names any day where the claim outruns the evidence.
 * </p>
 */
function readSpokenClaims(report) {
  const days = Array.isArray(report?.days) ? report.days : null;
  if (days === null) return notMeasured("days_missing");
  const rows = [];
  for (const day of days) {
    const spoken = day?.taskSpoken ?? null;
    if (spoken === null || spoken.spoken !== true) continue;
    const delivery = spoken.delivery ?? {};
    const turns = Array.isArray(delivery.turns) ? delivery.turns.length : 0;
    const produced = Array.isArray(delivery.produced) ? delivery.produced.length : 0;
    if (turns + produced === 0) rows.push({ dayOf: day?.dayOf ?? null, taskId: day?.taskId ?? null });
  }
  return { state: "measured", daysExamined: days.length, claimed: rows.length, unsupported: rows };
}

/**
 * DOES A DAY'S VERDICT CARRY THE FACTS IT WAS JUDGED ON?
 *
 * The patch verdict names a shape ("the largest rectangle found is 7x1") and the report used to carry that sentence without the
 * numbers: run 69 named seven occupied band tiles in prose that no reader could count. A verdict whose evidence is only inside its
 * own sentence cannot be re-read, so a day that says its tiles do not form the patch must also publish the patch facts.
 *
 * Offline and historical: it reads only what the artifact published, so older runs fail it by name and a fresh run passes.
 */
export function readDayVerdictEvidence(report) {
  const days = Array.isArray(report?.days) ? report.days : [];
  const missing = [];
  for (const day of days) {
    const says = String(day?.purpose?.reasonCode ?? "");
    if (!says.includes("tiles_do_not_form_the_declared_patch")) continue;
    // THE FACTS LIVE IN THE VERDICT, which is where the judge put them: a day-level duplicate would be a second spelling of
    // the same numbers, and run 70 proved the difference (its day-level keys were null while purpose carried 53 tiles, 72
    // tilled, 5 occupied and a 3x3 largest rectangle).
    const facts = day?.purpose ?? {};
    // AND THE DENOMINATOR THE WORLD SET: `patchTillableTiles` is how many of the declared tiles were not held by a tree or an
    // object. `paired-verify-72` day one reported 6/60 with eight tiles occupied, so no play could have reached 60 that day - a fact
    // a reader must be able to compute from numbers rather than parse out of a sentence.
    const lacking = [
      "patchTiles",
      "patchTilledTiles",
      "patchSownTiles",
      "largestRectangle",
      "patchTillableTiles",
    ].filter((key) => facts?.[key] === undefined || facts?.[key] === null);
    if (lacking.length > 0) missing.push(Object.freeze({ day: day?.dayOf ?? null, lacking: Object.freeze(lacking) }));
  }
  return Object.freeze({
    state: days.length === 0 ? "not_measured" : "measured",
    days: days.length,
    missing: Object.freeze(missing),
  });
}

export function rejudgeStardewPairedRun(root) {
  const { report, ...missing } = readReport(root);
  if (report === undefined) return { original: missing, replayCandidates: [] };
  const sessionCaptured = readSessionCapture(root, report);
  const sessionRaw = sessionCaptured.state === "not_measured" ? null : sessionCaptured.raw;
  const dialogueRead = readDialogue(root, report);
  return {
    original: { state: report.state, reasonCode: report.reasonCode ?? null },
    dialogue: dialogueRead.result,
    observation: readObservation(root, report),
    readings: readPublishedReadings(root),
    spokenClaims: readSpokenClaims(report),
    dayVerdictEvidence: readDayVerdictEvidence(report),
    narrative: summarizePairedNarrative(report, sessionRaw),
    replayCandidates: dialogueRead.replayCandidates,
  };
}

/**
 * WHAT THE CLI'S EXIT CODE MEANS, in one place a test can read.
 *
 * The code was inline in the `else` branch, so the only way to observe it was to build a run directory complete enough for the
 * dialogue and observation readers - and the branch that names a missing published reading was therefore never exercised.
 * Returning the code instead lets each reason be asserted on its own, while the CLI stays a caller of it.
 */
export function exitCodeFor(result) {
  // A DISAGREEMENT BETWEEN THE ARTIFACT AND THE GATE IS A FAILURE, checked before the blocked state: filing it as blocked would let
  // "the report claims a pass the code denies" exit with the code that means "we could not look".
  if ((result?.dialogue?.disagreements ?? []).length > 0) return 1;
  if (result?.dialogue?.state !== "measured" || result?.observation?.state !== "measured") return 2;
  // A reading that reached the checkpoint and not the artifact is a defect in the report, not a quiet omission.
  if ((result?.readings?.missing ?? []).length > 0) return 1;
  // A day that says it spoke her task while its delivery carries no turn is a claim without evidence.
  if ((result?.spokenClaims?.unsupported ?? []).length > 0) return 1;
  // A verdict whose numbers never reached the artifact is the same defect as a reading that stopped at the checkpoint.
  if ((result?.dayVerdictEvidence?.missing ?? []).length > 0) return 1;
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url));
if (!invokedDirectly) {
  // imported by a test: nothing to run
} else if (process.argv.length !== 3) {
  console.error("Usage: node tools/live-run/stardew/rejudge-stardew-paired-run.mjs <run-root>");
  process.exitCode = 2;
} else {
  const result = rejudgeStardewPairedRun(resolve(process.argv[2]));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = exitCodeFor(result);
}
