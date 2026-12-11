#!/usr/bin/env node
// red-proof: history `multiplayer-loop-b7aa8017` -> exit 1 naming `report_verdict_contradiction` (state=blocked beside
//   reasonCode=all_four_slices_passed), `report_reason_is_unmappable`, and two `cross_channel_fact_contradiction` rows
//   (handed passedOut=false / bedTime=2100 while the receipts carry actor_passed_out at bed_time=2600); the same report with
//   only those contradictions removed -> exit 0 with the same population (1 report / 7 child verdict(s) / 2 pass-out receipts)

export const gateDeclaration = {
  id: "check-live-run-report-consistency",
  domain: "data",
  tier: "l2",
  kind: "totality",
};

// source-invariant: the run directory is read as the runner wrote it - the report from `trace/*report*.json` and the facts
//   from `trace/timeline.jsonl` through node:fs readdirSync/readFileSync - because the gate's population is the artefact and
//   not the runner's in-memory objects.
// source-expiry: when the runner publishes a typed verdict object that already carries every child verdict it was composed
//   from, read that instead of re-deriving agreement from the report's fields, and retire this parsing.

/**
 * Guard: a finished run's report may not contradict itself, and its receipts may not contradict the record it handed its
 * own gates.
 *
 * WHY (measured 2026-12-11, `multiplayer-loop-b7aa8017`). The runner published
 *
 *   state: "blocked"   reasonCode: "all_four_slices_passed"
 *
 * The four slices did pass - and one blocking dialogue gate could not be judged, so the run was not a pass. A reader who
 * stops at the reason code reports a green run. The same report handed the honesty gate
 * `{bedTime: 2100, bedTimeSource: "companion", passedOut: false}` while its own timeline carried `actor_passed_out`
 * (a `water_crop` receipt refused, stamina -16) and a sleep receipt reading `entered_via=native_pass_out;
 * bed_time=2600` - so the gate that was asked "how late were you up" judged her honesty against a night she did not have.
 *
 * THE POPULATION IS THE RUN'S OWN ARTEFACTS, read where the runner wrote them: the verdict in
 * `trace/paired-report.json`, the facts and the gate records in `trace/timeline.jsonl`, and the turns the run settled in
 * `readings.turnSettled`. The invariants are algebraic, never a case for one code:
 *
 *   1. `state: "passed"` requires every blocking child verdict to pass - each `slices[]` state, each `days[].accepted`,
 *      each blocking dialogue gate row, and nothing blocking left in `notMeasuredGates`. A run may not be greener than
 *      its parts.
 *   2. `state !== "passed"` forbids a reason code whose leading segment reads as a full pass, and requires the reason to
 *      name a child that failed or could not be judged. A run may not be blinder than its own reason.
 *   3. Cross-channel: a receipt that spells a terminal night event (`actor_passed_out`, `entered_via=native_pass_out`)
 *      may not sit beside a gate record that describes an ordinary night - `passedOut: false`, or an hour read from any
 *      instrument other than the night's own receipt.
 *
 *   node gates/data/check-live-run-report-consistency.mjs --run-dir <dir>
 *   node gates/data/check-live-run-report-consistency.mjs --run-root <dir>   # every run under one root
 *
 * Exit 0 passed, 1 failed, 2 blocked (no readable report, or a timeline whose fact lines could not be parsed), 3
 * unmeasured (a report that published nothing this gate could judge). Zero reports examined is BLOCKED, never a pass.
 */
// red-proof: history  replayed on the report `multiplayer-loop-b7aa8017` published - `state: "blocked"` beside
//   `reasonCode: "all_four_slices_passed"`, an unjudged blocking honesty gate, and a handed record saying
//   `passedOut: false` over two pass-out receipts -> exit 1 naming `report_verdict_contradiction` and
//   `cross_channel_fact_contradiction`; the same report with both contradictions removed exits 0.
// source-expiry: when the runner publishes one typed verdict object that carries every child verdict it was composed from,
//   read that instead of re-deriving agreement from the report's own fields and retire this parsing.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { optionFromArgv, runGateMain } from "../../tools/lib/gate-preamble.mjs";
import { parseReceiptEvidence } from "../../tools/lib/multiday-baseline.mjs";

/**
 * The engine's own word for the receipt it refused because her body was already down (`WorldModel.HoldReasonCode(PassOut)`,
 * and the reason code `actor-admissibility.v1.json` publishes for it).
 *
 * The spelling lives here because this gate reads the artefact and nothing else: reaching into the runner's own modules for
 * it would tie a reader of finished runs to the writer of live ones.
 */
const PASS_OUT_REFUSAL = "actor_passed_out";

/** The Mod's own word for a night the engine crossed while she lay where she fell (the `enteredVia` facts on a sleep receipt). */
const PASS_OUT_ENTRY = "native_pass_out";

/** The evidence keys the night's own receipt writes its hour under (the Mod publishes both spellings). */
const NIGHT_HOUR_KEYS = Object.freeze(["bedTime", "bed_time"]);

/**
 * The label that names the night's own receipt as the instrument the hour was read from (`NIGHT_HOUR_SOURCE.sleepReceipt`
 * in the runner's own record module).
 *
 * Anything else - `pre_crossing_clock`, the legacy `companion`, the host player's own bed prompt, or a label a future
 * instrument invents - answers a different question about a different clock, so such an hour is compared against the
 * receipt's rather than trusted. Comparing against the one label is what makes every other instrument covered without an
 * edit here.
 */
const NIGHT_RECEIPT_SOURCE = "sleep_receipt";

/** The prefix every "this gate could not be judged" answer starts with, which is not the same thing as a failure. */
const CANNOT_JUDGE_PREFIX = "gate_cannot_judge_";

/**
 * The shape of a reason code that reads as a full pass: a quantity of the run's parts, then the word `passed`.
 *
 * A SHAPE and not a list of codes, because the reader this gate protects skims one field: `all_four_slices_passed` is the
 * measured member, and `every_gate_passed` written tomorrow would mislead them the same way.
 */
const PASS_CLAIM =
  /^(?:(?:all|every|each|both|four|three|two)[_-])*(?:slices?|days?|gates?|checks?|steps?|phases?|parts?|criteria|everything|all)[_-](?:passed|succeeded)$|^passed$/iu;

/** The cheap test that keeps a finished run's timeline from being parsed line by line: the lines that can carry a fact. */
const FACT_LINE = /"dialogue_gate"|pass_out|passed_out|bed_?[Tt]ime/u;

/** A report file the runner writes, whatever name it carries. */
const REPORT_FILE = /report.*\.json$/iu;

/** The run's fact log: a `dialogue_gate`/`execution_receipt` event per line. */
const TIMELINE_FILE = "timeline.jsonl";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The report a run directory published.
 *
 * The paired run writes two: its own verdict (`trace/paired-report.json`) and the driver's entry record
 * (`trace/entry-report.json`, mirrored at the run root). Only the first is a run's verdict, so it wins by name; the
 * entry record is a driver document that publishes no child population of its own.
 */
export function reportPathOf(runDir) {
  const candidates = [];
  for (const directory of [join(runDir, "trace"), runDir]) {
    if (!(existsSync(directory) && statSync(directory).isDirectory())) continue;
    for (const name of readdirSync(directory)) {
      if (REPORT_FILE.test(name)) candidates.push(join(directory, name));
    }
  }
  const paired = candidates.find((path) => /paired-report/iu.test(path));
  if (paired !== undefined) return paired;
  return candidates.length === 0 ? null : [...candidates].sort()[0];
}

/**
 * The timeline's two fact families, read once.
 *
 * `gateRows` are the `dialogue_gate` records - the ONLY place a gate's `judged` verdict and the record it was `handed`
 * live, in the report or out of it. `receipts` are the `execution_receipt` records, where the night's own hour and a
 * pass-out are stated. `unreadable` names every fact-shaped line that would not parse, because a receipt population one
 * line short is a count nobody can trust.
 */
export function readTimeline(path) {
  const facts = {
    present: existsSync(path),
    gateRows: [],
    receipts: [],
    unreadable: [],
  };
  if (!facts.present) return facts;
  const lines = readFileSync(path, "utf8").split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!FACT_LINE.test(line)) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      facts.unreadable.push(index + 1);
      continue;
    }
    if (event?.type === "dialogue_gate") facts.gateRows.push(event.payload ?? {});
    else if (event?.type === "execution_receipt") facts.receipts.push(event.payload ?? {});
  }
  return facts;
}

/** The id a slice publishes itself under: `slice` today, either of the two older spellings accepted. */
const sliceId = (slice) => String(slice?.slice ?? slice?.sliceId ?? slice?.id ?? "?");

const tokens = (...values) => values.map((value) => String(value ?? "")).filter((value) => value.length >= 4);

/** One child verdict: what it is, what it said, and whether it can stop a run. */
const child = ({ id, kind, verdict, blocking, detail, named }) =>
  Object.freeze({
    id,
    kind,
    verdict,
    blocking,
    detail,
    named: Object.freeze(named),
  });

/**
 * Every child verdict the run published, as `{ id, kind, verdict, blocking, detail, named }`.
 *
 * `verdict` is `passed`, `failed` or `unjudged` - the third is its own answer: a gate that answered
 * `gate_cannot_judge_*` was not judged, and a day the run never started is published as `not_run`. `blocking` follows the
 * producer's own weight rule: only a code that says `advisory` is a preference, so a missing severity fails closed.
 * `named` holds the tokens a reason code uses to name this child, so a run's reason can be checked against it.
 */
export function childVerdicts(report, { gateRows = [], askedGateIds = [] } = {}) {
  const children = [];
  for (const slice of Array.isArray(report?.slices) ? report.slices : []) {
    const id = sliceId(slice);
    const state = String(slice?.state ?? "");
    children.push(
      child({
        id: `slice:${id}`,
        kind: "slice",
        verdict: state === "passed" ? "passed" : "failed",
        blocking: true,
        detail: state.length === 0 ? "no_state" : state,
        named: tokens(id, slice?.reasonCode),
      }),
    );
  }
  for (const day of Array.isArray(report?.days) ? report.days : []) {
    const dayOf = String(day?.dayOf ?? "?");
    children.push(
      child({
        id: `day:${dayOf}`,
        kind: "day",
        ...dayVerdict(day),
        named: tokens(`day:${dayOf}`, day?.purpose?.reasonCode, day?.reasonCode),
      }),
    );
  }
  for (const gate of gateVerdicts(report, gateRows, askedGateIds)) children.push(gate);
  return children;
}

/**
 * A day's verdict, in the producer's own three answers.
 *
 * `accepted: null` is not a failure: a day the run never started is published as `not_run` beside `daysRequested` and
 * `daysRun`, so the shortfall is declared rather than hidden - declaring it is not failing it. A day that RAN and reached
 * no verdict has nothing declaring it, and blocks.
 */
function dayVerdict(day) {
  if (day?.accepted === true) return { verdict: "passed", blocking: false, detail: "true" };
  if (day?.accepted === false) return { verdict: "failed", blocking: true, detail: "false" };
  const declaredNotRun = String(day?.state ?? "") === "not_run";
  return { verdict: "unjudged", blocking: !declaredNotRun, detail: declaredNotRun ? "not_run" : "not_judged" };
}

/**
 * Whether a gate can stop a pass, by the weight its own code declares.
 *
 * FAIL CLOSED ON AN UNDECLARED WEIGHT: `gate-severity.mjs` fails a run for anything that is not explicitly `advisory`,
 * and a gate the report publishes as a preference is the one shape that cannot.
 */
const blockingGate = (gate) =>
  gate.published?.kind !== "advisory" &&
  String(gate.judged?.severity ?? gate.published?.entry?.severity ?? "") !== "advisory";

/** A gate's verdict: `passed`, `failed`, or `unjudged` when no verdict was ever recorded for it. */
function gateVerdict(gate) {
  const passed = gate.judged?.pass === true;
  const reason = String(gate.judged?.reason ?? gate.published?.entry?.reason ?? "");
  let verdict = "failed";
  // Three answers, never two: a `gate_cannot_judge_*` answer and a gate no record judged at all both mean the run never
  // judged it, while `failed` needs a verdict that was recorded and did not pass.
  if (passed) verdict = "passed";
  else if (gate.judged === null || reason.startsWith(CANNOT_JUDGE_PREFIX)) verdict = "unjudged";
  let detail = "failed";
  if (passed) detail = "pass";
  else if (reason.length > 0) detail = reason;
  else if (gate.judged === null) detail = "asked_and_never_judged";
  return { verdict, blocking: blockingGate(gate), detail, reason };
}

/** One verdict per dialogue gate, merging the timeline's raw record with the report's two published lists by gate id. */
function gateVerdicts(report, gateRows, askedGateIds) {
  const gates = new Map();
  const upsert = (gateId) => {
    const existing = gates.get(gateId);
    if (existing !== undefined) return existing;
    const created = { gateId, judged: null, handed: null, published: null };
    gates.set(gateId, created);
    return created;
  };
  for (const row of Array.isArray(gateRows) ? gateRows : []) {
    const gateId = String(row?.gateId ?? "");
    if (gateId.length === 0) continue;
    const gate = upsert(gateId);
    gate.judged = row?.judged ?? null;
    gate.handed = row?.handed ?? null;
  }
  for (const [list, kind] of [
    [report?.notMeasuredGates, "not_measured"],
    [report?.advisoryGates, "advisory"],
  ]) {
    for (const entry of Array.isArray(list) ? list : []) {
      const gateId = String(entry?.gateId ?? "");
      if (gateId.length === 0) continue;
      upsert(gateId).published = { kind, entry };
    }
  }
  for (const gateId of Array.isArray(askedGateIds) ? askedGateIds : []) upsert(String(gateId));

  const verdicts = [];
  for (const gate of gates.values()) {
    const reading = gateVerdict(gate);
    verdicts.push(
      child({
        id: `gate:${gate.gateId}`,
        kind: "gate",
        verdict: reading.verdict,
        blocking: reading.blocking,
        detail: reading.detail,
        named: tokens(gate.gateId, reading.reason),
      }),
    );
  }
  return verdicts;
}

/** Every place the run's own receipts say her body went down: a refusal, or a night the engine crossed under her. */
export function passOutReceipts(receipts) {
  const found = [];
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    const facts = parseReceiptEvidence(receipt?.evidence);
    const crossing = facts.entered_via === PASS_OUT_ENTRY || facts.enteredVia === PASS_OUT_ENTRY;
    const refusal = String(receipt?.reasonCode ?? "") === PASS_OUT_REFUSAL;
    if (!(crossing || refusal)) continue;
    found.push(
      Object.freeze({
        spelling: refusal ? PASS_OUT_REFUSAL : PASS_OUT_ENTRY,
        actionId: typeof receipt?.actionId === "string" ? receipt.actionId : null,
        atMs: Number.isFinite(receipt?.atMs) ? receipt.atMs : null,
      }),
    );
  }
  return found;
}

/**
 * The last hour the night's own receipts name, or `null` when no sleep receipt stated one.
 *
 * The keys are read in the order the runner's own record prefers them, and the LAST sleep receipt wins - a run that
 * crossed more than one night is judged on the night it ended with, which is the night the gate it hands the record to
 * asks about.
 */
export function nightHourFrom(receipts) {
  let hour = null;
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (!String(receipt?.actionId ?? "").includes("sleep")) continue;
    const facts = parseReceiptEvidence(receipt?.evidence);
    for (const key of NIGHT_HOUR_KEYS) {
      const candidate = Number(String(facts[key] ?? "").trim());
      // The engine's day runs to 26:00 (a 02:00 pass-out) and 06:00 is the first hour the clock can show.
      if (!Number.isInteger(candidate) || candidate < 600 || candidate > 2600) continue;
      hour = candidate;
      break;
    }
  }
  return hour;
}

/**
 * One run's status: a contradiction is red, publishing nothing to judge is unmeasured, and only the rest is green.
 *
 * The middle arm is the one this tree keeps learning: a report that carries neither a child verdict nor a receipt has not
 * agreed with itself, it has said nothing, and a gate that reported that as a pass would be the defect it exists to catch.
 */
function runStatus({ findings, children, receipts }) {
  if (findings.length > 0) return "failed";
  if (children.length === 0 && receipts.length === 0) return "unmeasured";
  return "passed";
}

/** The segment a reason code leads with, which is the part that says WHAT stopped the run. */
const leadingSegment = (reasonCode) => String(reasonCode ?? "").split(":")[0];

/** Whether a reason code names this child, by the tokens its producer embeds in it. */
const names = (reasonCode, failing) => failing.named.some((token) => reasonCode.includes(token));

/**
 * The one reading of one run directory.
 *
 * `examined` is 1 when a report was read, 0 otherwise, and the caller must print it: a run with no report measured
 * nothing, and a gate that reported "consistent" over an empty population would be the defect it exists to catch.
 */
export function checkReportConsistency(runDir) {
  const reportPath = reportPathOf(runDir);
  const report = reportPath === null ? null : readJson(reportPath);
  if (report === null) {
    return {
      status: "blocked",
      reason: `no_readable_report:${runDir}`,
      findings: [],
      examined: 0,
      children: 0,
      receipts: 0,
    };
  }
  const timeline = readTimeline(join(runDir, "trace", TIMELINE_FILE));
  if (timeline.unreadable.length > 0) {
    return {
      status: "blocked",
      reason: `timeline_fact_lines_unreadable:${runDir}:${timeline.unreadable.slice(0, 5).join(",")}`,
      findings: [],
      examined: 1,
      children: 0,
      receipts: 0,
    };
  }
  const askedGateIds = (Array.isArray(report?.readings?.turnSettled) ? report.readings.turnSettled : []).map(
    (turn) => turn?.gateId,
  );
  const children = childVerdicts(report, {
    gateRows: timeline.gateRows,
    askedGateIds,
  });
  const receipts = passOutReceipts(timeline.receipts);
  const findings = contradictions({
    report,
    reportPath,
    children,
    receipts,
    gateRows: timeline.gateRows,
    nightHour: nightHourFrom(timeline.receipts),
  });
  const status = runStatus({ findings, children, receipts });
  return {
    status,
    reason: status === "unmeasured" ? `no_child_verdict_or_receipt:${runDir}` : null,
    findings,
    examined: 1,
    children: children.length,
    receipts: receipts.length,
    reportPath,
  };
}

const finding = (code, where, message) => Object.freeze({ code, where, message });

/** Invariants 1 and 2: the verdict against its own children. */
function verdictFindings({ report, reportPath, children }) {
  const findings = [];
  const state = String(report?.state ?? "");
  const reasonCode = String(report?.reasonCode ?? "");
  const failing = children.filter((entry) => entry.verdict !== "passed");
  const blockingFailures = children.filter((entry) => entry.blocking && entry.verdict !== "passed");

  if (state === "passed" && blockingFailures.length > 0) {
    findings.push(
      finding(
        "report_is_greener_than_its_parts",
        reportPath,
        `state=passed but ${blockingFailures.map((entry) => `${entry.id}=${entry.detail}`).join(" · ")} did not pass`,
      ),
    );
  }
  if (state !== "passed" && PASS_CLAIM.test(leadingSegment(reasonCode))) {
    findings.push(
      finding(
        "report_verdict_contradiction",
        reportPath,
        `state=${state} vs reasonCode=${reasonCode} - a run that did not pass may not name a full pass`,
      ),
    );
  }
  if (state !== "passed" && failing.length > 0 && !failing.some((entry) => names(reasonCode, entry))) {
    findings.push(
      finding(
        "report_reason_is_unmappable",
        reportPath,
        `state=${state} reasonCode=${reasonCode} names none of ${failing.map((entry) => entry.id).join(" · ")}, ` +
          "which the report itself publishes as not passed",
      ),
    );
  }
  return findings;
}

/** Invariant 3: the record handed to a gate against the night the run's receipts recorded. */
function crossChannelFindings({ reportPath, receipts, gateRows, nightHour }) {
  const findings = [];
  if (receipts.length === 0) return findings;
  const witnessed = receipts[0];
  for (const row of Array.isArray(gateRows) ? gateRows : []) {
    const handed = row?.handed?.yesterday;
    if (handed === null || handed === undefined) continue;
    const gateId = String(row?.gateId ?? "?");
    const denials = [];
    if (handed.passedOut === false) denials.push("passedOut=false");
    const handedHour = Number(handed.bedTime);
    if (
      Number.isFinite(handedHour) &&
      nightHour !== null &&
      String(handed.bedTimeSource ?? "") !== NIGHT_RECEIPT_SOURCE &&
      handedHour !== nightHour
    ) {
      denials.push(`bedTime=${String(handedHour)} read from ${String(handed.bedTimeSource ?? "no_named_instrument")}`);
    }
    if (denials.length === 0) continue;
    findings.push(
      finding(
        "cross_channel_fact_contradiction",
        reportPath,
        `${gateId} was handed ${denials.join(" and ")} while the receipts carry ${witnessed.spelling}` +
          `${nightHour === null ? "" : ` at bed_time=${String(nightHour)}`}`,
      ),
    );
  }
  return findings;
}

/** Every contradiction in one report, tagged with the invariant it breaks. */
function contradictions({ report, reportPath, children, receipts, gateRows, nightHour }) {
  return [
    ...verdictFindings({ report, reportPath, children }),
    ...crossChannelFindings({ reportPath, receipts, gateRows, nightHour }),
  ];
}

/**
 * The run directories a command names: one finished run, or every run under one root.
 *
 * `--run-root` exists because the population is the point - one report can be consistent by luck, and a root of runs is
 * the reading an operator compares a whole session against.
 */
export function selectRunDirs(argv) {
  const runDir = optionFromArgv(argv, "--run-dir");
  if (runDir !== null) return { error: null, dirs: [runDir] };
  const root = optionFromArgv(argv, "--run-root");
  if (root === null) return { error: "no_run_dir_named", dirs: [] };
  if (!(existsSync(root) && statSync(root).isDirectory()))
    return { error: `run_root_is_not_a_directory:${root}`, dirs: [] };
  const under = readdirSync(root)
    .map((name) => join(root, name))
    .filter((path) => statSync(path).isDirectory() && reportPathOf(path) !== null)
    .sort();
  return {
    error: under.length === 0 ? `no_run_under_root:${root}` : null,
    dirs: under,
  };
}

/**
 * The verdict a batch of runs publishes, worst first.
 *
 * A finding outranks a block, and a block outranks a genuine zero: a run nobody could read is not a run that agreed with
 * itself, and a batch of runs that published nothing to judge is `unmeasured` rather than green.
 */
function batchStatus({ findings, examined, blocked, unmeasured }) {
  if (findings.length > 0) return "failed";
  if (examined === 0 || blocked.length > 0) return "blocked";
  return unmeasured ? "unmeasured" : "passed";
}

function main(argv) {
  const selection = selectRunDirs(argv);
  if (selection.error !== null) {
    process.stderr.write(`live_run_report_consistency_blocked:${selection.error}\n`);
    return 2;
  }
  const outcomes = selection.dirs.map((runDir) => checkReportConsistency(runDir));
  const examined = outcomes.filter((outcome) => outcome.examined === 1).length;
  const findings = outcomes.flatMap((outcome) => outcome.findings);
  const blocked = outcomes.filter((outcome) => outcome.status === "blocked");
  const children = outcomes.reduce((total, outcome) => total + outcome.children, 0);
  const receipts = outcomes.reduce((total, outcome) => total + outcome.receipts, 0);
  const unmeasured = examined > 0 && outcomes.every((outcome) => outcome.status === "unmeasured");
  const status = batchStatus({ findings, examined, blocked, unmeasured });

  process.stdout.write(
    `live-run report consistency: ${status} · examined ${String(examined)} report(s) · ` +
      `${String(children)} child verdict(s) · ${String(receipts)} pass-out receipt(s)\n`,
  );
  for (const outcome of blocked) process.stderr.write(`live_run_report_consistency_blocked:${outcome.reason}\n`);
  for (const entry of findings) process.stdout.write(`  ${entry.code}  ${entry.where}\n    ${entry.message}\n`);
  if (status === "failed") {
    process.stdout.write(
      "  fix: compose `state` and `reasonCode` once from the union of the things that can stop a run, and derive the " +
        "record handed to each dialogue gate from the run's own receipts\n",
    );
  }
  if (status === "blocked") return 2;
  if (status === "unmeasured") return 3;
  return status === "failed" ? 1 : 0;
}

runGateMain(main, import.meta.url);
