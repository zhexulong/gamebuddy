/**
 * Compare two live-run result files and report what changed in the system-level
 * signal between them.
 *
 * Usage:
 *   node tools/compare-live-run-findings.mjs <baseline.result.json> <after.result.json>
 *
 * Exit code 0 = no regressions; 1 = a regression was found; 2 = usage error.
 *
 * Why this exists: a live run is feedback for the SYSTEM (its observation
 * design, action contracts, verifier, orchestration). Reading one run tells you
 * what happened; only comparing two tells you whether a system change helped.
 * Before this tool that comparison was done by hand, and a change that removed a
 * blind-guess finding could silently introduce a delivery rejection elsewhere.
 *
 * It reports the facts a system change is expected to move:
 *   - rejected / accepted / total action counts
 *   - every rejection reason code and its count
 *   - every system finding id and its count
 *   - the terminal verdict, per-stage receipts, and interaction-gate result
 * and classifies each difference as an improvement, a regression, or neutral.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { summarizePairedNarrative } from "./lib/companion-narrative-telemetry.mjs";

const [baselinePath, afterPath] = process.argv.slice(2);
if (!(baselinePath && afterPath && existsSync(baselinePath) && existsSync(afterPath))) {
  console.error(
    "usage: node tools/compare-live-run-findings.mjs <baseline.result.json|runDir> <after.result.json|runDir>",
  );
  process.exit(2);
}

function readOptionalSession(runDir, report) {
  // EVERY RECORD THE RUN WROTE, IN ORDER: a paired run keeps one per session segment, so reading the last one recounts
  // the two turns after the dreamer crossing as the run's conversation (see `collectMemoryCacheLedger`'s `sessionPaths`).
  const recordedPaths = Array.isArray(report?.memoryLedger?.sessionPaths) ? report.memoryLedger.sessionPaths : [];
  const texts = recordedPaths.map((recordedPath) => readRecordedSession(runDir, recordedPath)).filter(Boolean);
  return texts.length === 0 ? null : texts.join("\n");
}

function readRecordedSession(runDir, rel) {
  if (typeof rel !== "string" || rel.length === 0) return null;
  const candidate = runDir ? join(runDir, rel) : rel;
  if (existsSync(candidate) && statSync(candidate).isFile()) return readFileSync(candidate, "utf8");
  if (existsSync(rel) && statSync(rel).isFile()) return readFileSync(rel, "utf8");
  return null;
}

/** @param {string} p */
function load(p) {
  const isDir = statSync(p).isDirectory();
  const reportFile = isDir ? join(p, "trace", "paired-report.json") : p;
  if (!existsSync(reportFile)) {
    console.error(
      "usage: node tools/compare-live-run-findings.mjs <baseline.result.json|runDir> <after.result.json|runDir>",
    );
    process.exit(2);
  }
  const parsed = JSON.parse(readFileSync(reportFile, "utf8"));
  const isRejudge = Boolean(parsed?.original && parsed?.narrative);
  const isPaired = isRejudge || (Array.isArray(parsed?.days) && Array.isArray(parsed?.slices));
  const systemFindings = parsed.systemFindings ?? parsed.readings?.systemFindings ?? {};
  let narrative = null;
  if (isRejudge) narrative = parsed.narrative;
  else if (isPaired) narrative = summarizePairedNarrative(parsed, readOptionalSession(isDir ? p : null, parsed));
  const sliceState = (name) =>
    Array.isArray(parsed.slices) ? (parsed.slices.find((s) => s?.slice === name)?.state ?? null) : null;
  return {
    path: p,
    kind: isPaired ? "paired" : "single",
    state: parsed.original?.state ?? parsed.state ?? "unknown",
    ladder: parsed.ladder ?? null,
    findings: systemFindings,
    reasons: systemFindings?.reasonSummaries ?? {},
    interaction: parsed.interactionAssessment ?? null,
    agentTurn: parsed.agentTurn ?? null,
    voice: parsed.voiceResult ?? null,
    s3Night: sliceState("s3_night"),
    s4Memory: sliceState("s4_memory"),
    dialogueDisagreements: Array.isArray(parsed.dialogue?.disagreements) ? parsed.dialogue.disagreements.length : null,
    // THE TOOL-FACE FRICTION THIS RUN PAID, read from the same place the report publishes it. It is `null` rather than
    // zeroes when the run did not measure it, because a counter that was never read and a counter that read zero are two
    // different facts, and a comparison that treats them alike reports an improvement nobody made.
    hostFriction: parsed.toolTiming?.hostFriction ?? parsed.readings?.toolTiming?.hostFriction ?? null,
    narrative,
    receipts: {
      walk: parsed.walkReceipt?.reasonCode ?? null,
      inspect: parsed.inspectReceipt?.reasonCode ?? null,
      load: parsed.loadReceipt?.reasonCode ?? null,
      till: parsed.tillReceipt?.reasonCode ?? null,
      plant: parsed.plantReceipt?.reasonCode ?? null,
      water: parsed.waterReceipt?.reasonCode ?? null,
      harvest: parsed.harvestReceipt?.reasonCode ?? null,
      offer: parsed.offerReceipt?.reasonCode ?? null,
    },
  };
}

const base = load(baselinePath);
const after = load(afterPath);

/** @type {readonly {kind: string, name: string, before: unknown, after: unknown, verdict: "improvement"|"regression"|"neutral", detail: string}[]} */
const rows = [];

/**
 * A counter that should go DOWN. Lower is better, so a decrease is an
 * improvement and an increase is a regression.
 */
function compareCounter(name, before, after, detail) {
  const b = Number(before ?? 0);
  const a = Number(after ?? 0);
  if (b === a) return;
  rows.push({
    kind: "counter",
    name,
    before: b,
    after: a,
    verdict: a < b ? "improvement" : "regression",
    detail,
  });
}

compareCounter(
  "rejectedCount",
  base.findings.rejectedCount,
  after.findings.rejectedCount,
  "actions the system refused; every one is a system-side signal",
);
compareCounter(
  "findingCount",
  (base.findings.findings ?? []).length,
  (after.findings.findings ?? []).length,
  "distinct system findings raised by this run",
);

// Per reason code: appearing where it did not before is a regression; vanishing
// is an improvement. Both directions stay visible.
const reasonCodes = new Set([...Object.keys(base.reasons), ...Object.keys(after.reasons)]);
for (const code of [...reasonCodes].sort()) {
  const b = Number(base.reasons[code] ?? 0);
  const a = Number(after.reasons[code] ?? 0);
  if (b === a) continue;
  rows.push({
    kind: "reason",
    name: code,
    before: b,
    after: a,
    verdict: a < b ? "improvement" : "regression",
    detail: "rejection reason frequency",
  });
}

// Per finding id: same rule, and a newly introduced finding id is always a
// regression regardless of count, because it names a defect class that was
// absent before.
const countFindings = (run) => {
  const map = {};
  for (const finding of run.findings.findings ?? []) {
    map[finding.id] = Number(finding.count ?? 1);
  }
  return map;
};
const baseFindings = countFindings(base);
const afterFindings = countFindings(after);
const findingIds = new Set([...Object.keys(baseFindings), ...Object.keys(afterFindings)]);
for (const id of [...findingIds].sort()) {
  const b = baseFindings[id] ?? 0;
  const a = afterFindings[id] ?? 0;
  if (b === a) continue;
  rows.push({
    kind: "finding",
    name: id,
    before: b,
    after: a,
    verdict: a < b ? "improvement" : "regression",
    detail: "system finding count",
  });
}

// Stage-level facts that must not silently get worse. Booleans have an obvious
// direction (a settled turn or a passed gate is better), so they are graded;
// opaque values such as a receipt reason code only change, they do not rank.
const compareStage = (name, before, after, detail) => {
  if (before === after) return;
  if (typeof before === "boolean" && typeof after === "boolean") {
    rows.push({
      kind: "stage",
      name,
      before,
      after,
      verdict: after ? "improvement" : "regression",
      detail,
    });
    return;
  }
  if (before === null) {
    rows.push({ kind: "stage", name, before, after, verdict: "improvement", detail });
    return;
  }
  if (after === null) {
    rows.push({ kind: "stage", name, before, after, verdict: "regression", detail });
    return;
  }
  rows.push({ kind: "stage", name, before, after, verdict: "neutral", detail });
};

compareStage("state", base.state, after.state, "terminal verdict of the run");
compareStage(
  "interaction.passed",
  base.interaction?.passed ?? null,
  after.interaction?.passed ?? null,
  "companion interaction gate",
);
compareStage(
  "agentTurn.settled",
  base.agentTurn?.settled ?? null,
  after.agentTurn?.settled ?? null,
  "agent turn settled",
);
compareStage("voice.state", base.voice?.state ?? null, after.voice?.state ?? null, "voice lane result");

for (const stage of Object.keys(base.receipts)) {
  compareStage(`receipt.${stage}`, base.receipts[stage], after.receipts[stage], "stage receipt reason code");
}

function compareMetric(name, before, after, direction, detail) {
  if (typeof before !== "number" || typeof after !== "number" || Number.isNaN(before) || Number.isNaN(after)) return;
  if (before === after) return;
  const improved = direction === "up" ? after > before : after < before;
  rows.push({
    kind: "narrative",
    name,
    before,
    after,
    verdict: improved ? "improvement" : "regression",
    detail,
  });
}

if (base.kind === "paired" || after.kind === "paired") {
  for (const [label, bVal, aVal] of [
    ["slice.s3_night", base.s3Night, after.s3Night],
    ["slice.s4_memory", base.s4Memory, after.s4Memory],
  ]) {
    if (bVal !== aVal && bVal !== null && aVal !== null) {
      let sliceVerdict = "neutral";
      if (aVal === "passed") sliceVerdict = "improvement";
      else if (bVal === "passed") sliceVerdict = "regression";
      rows.push({
        kind: "stage",
        name: label,
        before: bVal,
        after: aVal,
        verdict: sliceVerdict,
        detail: "paired continuity slice verdict",
      });
    }
  }
  if (base.dialogueDisagreements !== null && after.dialogueDisagreements !== null) {
    compareCounter(
      "dialogue.disagreements",
      base.dialogueDisagreements,
      after.dialogueDisagreements,
      "rejudge disagreements against recorded dialogue verdicts",
    );
  }
  const bn = base.narrative;
  const an = after.narrative;
  if (bn && an && bn.state === "measured" && an.state === "measured") {
    compareMetric(
      "narrative.firstPieceTtfbMs",
      bn.timing?.firstPieceTtfbMs,
      an.timing?.firstPieceTtfbMs,
      "down",
      "time until first companion bubble",
    );
    compareMetric(
      "narrative.thinkZhShare",
      bn.thinkLanguages?.zhShare,
      an.thinkLanguages?.zhShare,
      "up",
      "share of pure Chinese first-person thinking",
    );
    compareMetric(
      "narrative.memoriesPromoted",
      bn.memoryActivity?.memoriesPromoted,
      an.memoryActivity?.memoriesPromoted,
      "up",
      "memories promoted to durable store",
    );
    compareMetric(
      "narrative.readerCalls",
      bn.memoryActivity?.readerCalls,
      an.memoryActivity?.readerCalls,
      "up",
      "active memory reader calls",
    );
    compareMetric(
      "narrative.overlapShare",
      bn.presenceAndBreadth?.overlapShare,
      an.presenceAndBreadth?.overlapShare,
      "up",
      "host/companion game-clock overlap",
    );
    compareMetric(
      "narrative.actionCoverage",
      bn.presenceAndBreadth?.actionCoverage,
      an.presenceAndBreadth?.actionCoverage,
      "up",
      "addressable action breadth coverage",
    );
    compareMetric(
      "narrative.npcSocialExecutions",
      bn.presenceAndBreadth?.npcSocialExecutions,
      an.presenceAndBreadth?.npcSocialExecutions,
      "up",
      "npc_social interactions",
    );
    compareMetric(
      "narrative.openHookShare",
      bn.spokenSignals?.openHookShare,
      an.spokenSignals?.openHookShare,
      "up",
      "share of bubbles leaving an open curiosity hook or surprise",
    );
    compareMetric(
      "narrative.over120Count",
      bn.spokenSignals?.over120Count,
      an.spokenSignals?.over120Count,
      "down",
      "spoken bubbles exceeding 120 chars",
    );
  }
}

// THE TOOL FACE IS A SYSTEM SIGNAL OF ITS OWN, and it moves independently of the action trace: a run can cut the same weeds,
// succeed at every step, and pay for it in refusals and dropped steps. `tools/lib/host-tool-friction.mjs` already counts
// those five facts for every surface, so the comparison reads them from the report rather than re-deriving them.
//
// A COUNTER THAT WENT UP IS A REGRESSION even when the action trace is identical - that is the reading this tool was
// missing: measured on `multiplayer-loop-fbfeb709` (2026-12-09), five `active_plan_in_flight` refusals and 11 dropped steps
// beside a day whose receipts looked ordinary.
if (base.hostFriction?.state === "measured" && after.hostFriction?.state === "measured") {
  const frictionRows = [
    ["hostFriction.planWork.refused", base.hostFriction.planWork?.refused, after.hostFriction.planWork?.refused],
    [
      "hostFriction.planWork.droppedSteps",
      base.hostFriction.planWork?.droppedSteps,
      after.hostFriction.planWork?.droppedSteps,
    ],
    [
      "hostFriction.discovery.zeroMatchCount",
      base.hostFriction.discovery?.zeroMatchCount,
      after.hostFriction.discovery?.zeroMatchCount,
    ],
    ["hostFriction.toolRefusals.count", base.hostFriction.toolRefusals?.count, after.hostFriction.toolRefusals?.count],
    [
      "hostFriction.repeatedCalls.count",
      base.hostFriction.repeatedCalls?.count,
      after.hostFriction.repeatedCalls?.count,
    ],
  ];
  for (const [name, before, afterValue] of frictionRows) {
    const b = Number(before ?? 0);
    const a = Number(afterValue ?? 0);
    if (b === a) continue;
    rows.push({
      kind: "host-friction",
      name,
      before: b,
      after: a,
      verdict: a < b ? "improvement" : "regression",
      detail: "tool-face friction: a turn the model spent without a decisive next step",
    });
  }
}

const regressions = rows.filter((row) => row.verdict === "regression");
const improvements = rows.filter((row) => row.verdict === "improvement");

console.log(
  JSON.stringify(
    {
      schema: "gamebuddy_live_run_findings_comparison/v1",
      baseline: base.path,
      after: after.path,
      summary: {
        improvements: improvements.length,
        regressions: regressions.length,
        neutral: rows.length - improvements.length - regressions.length,
      },
      rows,
    },
    null,
    2,
  ),
);

if (regressions.length > 0) {
  console.error(
    `REGRESSION: ${regressions.length} system signal(s) got worse: ${regressions.map((row) => row.name).join(", ")}`,
  );
  process.exit(1);
}
process.exit(0);
