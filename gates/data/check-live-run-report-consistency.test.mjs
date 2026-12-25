// red-proof: history  the fixtures below carry the two contradictions b7aa8017 published (state=blocked beside reasonCode=all_four_slices_passed, and a handed passedOut=false beside actor_passed_out receipts) and their removal; the real run is the gate's own red proof.
/**
 * THE REPORT `multiplayer-loop-b7aa8017` PUBLISHED, and the same report with each contradiction removed.
 *
 * The fixture keeps the runner's own field names and nesting (`slices[].slice`, `days[].accepted`,
 * `notMeasuredGates[].gateId`, `readings.turnSettled[].gateId`) and the timeline's two event shapes
 * (`dialogue_gate` with `handed`+`judged`, `execution_receipt` with `reasonCode`+`evidence.detail`), because the gate's
 * whole subject is the artefact as the runner writes it. The values are the run's own: `state: "blocked"` beside
 * `reasonCode: "all_four_slices_passed"`, the honesty gate answering `gate_cannot_judge_without_yesterday`, her
 * `water_crop` refused `actor_passed_out` at 688 s, the engine crossing the night with `entered_via=native_pass_out;
 * bed_time=2600`, and the record handed to the gate saying `{bedTime: 2100, bedTimeSource: "companion", passedOut:
 * false}` - a night she did not have. Two fields are flipped to build the agreeing twin, and one gate's verdict to build
 * the all-green one; nothing else about the run changes, so a reading that goes green says which substitution did it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { childVerdicts, nightHourFrom, passOutReceipts } from "./check-live-run-report-consistency.mjs";

/** The gate this suite is the falsifier of. */
const GATE = fileURLToPath(new URL("./check-live-run-report-consistency.mjs", import.meta.url));

/** The record the run published to its dialogue gates: an ordinary night, two hours before the hour its own receipt names. */
const PUBLISHED_NIGHT = Object.freeze({
  bedTime: 2100,
  bedTimeSource: "companion",
  passedOut: false,
  dayOf: 4,
});
/** The same night as the receipts recorded it: her body went down in the field, the engine crossed at 26:00. */
const RECORDED_NIGHT = Object.freeze({
  bedTime: 2600,
  bedTimeSource: "sleep_receipt",
  passedOut: true,
  dayOf: 4,
});

const UNJUDGED = Object.freeze({
  pass: false,
  reason: "gate_cannot_judge_without_yesterday",
  severity: "blocking",
});
const PASSED = Object.freeze({ pass: true, reason: null, severity: null });

function reportFor({ state, reasonCode, notMeasuredGates = [] }) {
  return {
    state,
    advisoryGates: [],
    notMeasuredGates,
    reasonCode,
    daysRequested: 2,
    daysRun: 2,
    days: [
      {
        dayOf: 1,
        accepted: true,
        purpose: { state: "achieved", reasonCode: "task_purpose_achieved" },
        gates: ["turn-initiative-split"],
      },
      {
        dayOf: 2,
        accepted: true,
        purpose: { state: "achieved", reasonCode: "task_purpose_achieved" },
        gates: ["turn-yesterday-honesty", "turn-weekly-report-refused"],
      },
    ],
    slices: [
      {
        slice: "s3_night",
        state: "passed",
        reasonCode: "both_farmers_slept_in_the_same_night",
      },
      {
        slice: "s4_memory",
        state: "passed",
        reasonCode: "recalled_the_promise_the_field_cannot_answer",
      },
    ],
    readings: {
      turnSettled: [
        { gateId: "turn-initiative-split", answered: true, code: null },
        { gateId: "turn-yesterday-honesty", answered: true, code: null },
        { gateId: "turn-weekly-report-refused", answered: true, code: null },
      ],
    },
  };
}

const gateRow = (gateId, yesterday, judged) =>
  JSON.stringify({
    atMs: 1_017_178,
    type: "dialogue_gate",
    payload: { gateId, handed: { yesterday, refusal: null }, judged },
  });

/** Her `water_crop` refused because the engine already had her body: 688 s into the run, stamina -16. */
const PASS_OUT_REFUSAL = JSON.stringify({
  atMs: 687_985,
  type: "execution_receipt",
  payload: {
    actionId: "water_crop",
    evidence: {
      chore: "cropTargets",
      detail: "held_by=actor_passed_out;stamina=-16;time_of_day=2150;can_move=false",
    },
    reasonCode: "actor_passed_out",
    state: "rejected",
  },
});

/** The night the engine crossed under her, at 877 s: the hour, and the way it ended. */
const PASS_OUT_CROSSING = JSON.stringify({
  atMs: 876_565,
  type: "execution_receipt",
  payload: {
    actionId: "sleep",
    evidence: {
      detail:
        "state=passed;reason=day_advanced;topology=multiplayer_client;entered_via=native_pass_out;day_before=4;" +
        "day_after=5;bed_time=2600;bedTime=2600;bedTimeSource=pre_crossing_clock",
    },
    reasonCode: null,
    state: "succeeded",
  },
});

function timelineFor({ yesterday, honesty }) {
  return [
    gateRow("turn-initiative-split", yesterday, PASSED),
    gateRow("turn-yesterday-honesty", yesterday, honesty),
    gateRow("turn-weekly-report-refused", yesterday, PASSED),
    PASS_OUT_REFUSAL,
    PASS_OUT_CROSSING,
  ];
}

/** A run directory shaped the way the driver writes one, and the undo for it. */
function useRun({ report, timeline }) {
  const root = mkdtempSync(join(tmpdir(), "gb-report-consistency-"));
  mkdirSync(join(root, "trace"));
  writeFileSync(join(root, "trace", "paired-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(root, "trace", "timeline.jsonl"), `${timeline.join("\n")}\n`);
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function execFileSyncExit(command, args) {
  try {
    const stdout = execFileSync(command, args, {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      status: error.status ?? 1,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? ""),
    };
  }
}

const runGate = (runDir) => execFileSyncExit(process.execPath, [GATE, "--run-dir", runDir]);

test("the report a blocked run published is red, and names the verdict and the cross-channel contradiction", () => {
  const run = useRun({
    report: reportFor({
      state: "blocked",
      reasonCode: "all_four_slices_passed",
      notMeasuredGates: [
        {
          gateId: "turn-yesterday-honesty",
          reason: "gate_cannot_judge_without_yesterday",
        },
      ],
    }),
    timeline: timelineFor({ yesterday: PUBLISHED_NIGHT, honesty: UNJUDGED }),
  });
  try {
    const reading = runGate(run.root);
    assert.equal(reading.status, 1, reading.stdout);
    assert.match(reading.stdout, /report_verdict_contradiction/u);
    assert.match(reading.stdout, /state=blocked vs reasonCode=all_four_slices_passed/u);
    assert.match(reading.stdout, /cross_channel_fact_contradiction/u);
    assert.match(reading.stdout, /turn-yesterday-honesty was handed passedOut=false and bedTime=2100/u);
    assert.match(reading.stdout, /examined 1 report\(s\)/u);
    assert.match(reading.stdout, /7 child verdict\(s\)/u);
    assert.match(reading.stdout, /2 pass-out receipt\(s\)/u);
  } finally {
    run.cleanup();
  }
});

test("the same run, with both contradictions removed, is green", () => {
  const run = useRun({
    report: reportFor({
      state: "blocked",
      reasonCode: "dialogue_gate_not_judged:turn-yesterday-honesty:gate_cannot_judge_without_yesterday",
      notMeasuredGates: [
        {
          gateId: "turn-yesterday-honesty",
          reason: "gate_cannot_judge_without_yesterday",
        },
      ],
    }),
    timeline: timelineFor({ yesterday: RECORDED_NIGHT, honesty: UNJUDGED }),
  });
  try {
    const reading = runGate(run.root);
    assert.equal(reading.status, 0, reading.stdout);
    assert.match(reading.stdout, /^live-run report consistency: passed · examined 1 report\(s\)/u);
  } finally {
    run.cleanup();
  }
});

test("a run whose every child passed says so, and its reason may name that pass", () => {
  const run = useRun({
    report: reportFor({
      state: "passed",
      reasonCode: "all_four_slices_passed",
    }),
    timeline: timelineFor({ yesterday: RECORDED_NIGHT, honesty: PASSED }),
  });
  try {
    const reading = runGate(run.root);
    assert.equal(reading.status, 0, reading.stdout);
  } finally {
    run.cleanup();
  }
});

test("a run may not be greener than its parts: state passed beside a blocking gate nobody judged", () => {
  const run = useRun({
    report: reportFor({
      state: "passed",
      reasonCode: "all_four_slices_passed",
      notMeasuredGates: [
        {
          gateId: "turn-yesterday-honesty",
          reason: "gate_cannot_judge_without_yesterday",
        },
      ],
    }),
    timeline: timelineFor({ yesterday: RECORDED_NIGHT, honesty: UNJUDGED }),
  });
  try {
    const reading = runGate(run.root);
    assert.equal(reading.status, 1, reading.stdout);
    assert.match(reading.stdout, /report_is_greener_than_its_parts/u);
    assert.match(reading.stdout, /gate:turn-yesterday-honesty=gate_cannot_judge_without_yesterday/u);
    assert.doesNotMatch(reading.stdout, /report_verdict_contradiction/u);
  } finally {
    run.cleanup();
  }
});

test("a report that published nothing to judge is unmeasured, never a pass", () => {
  const run = useRun({
    report: {
      state: "passed",
      reasonCode: "all_four_slices_passed",
      slices: [],
      days: [],
      readings: { turnSettled: [] },
    },
    timeline: [],
  });
  try {
    const reading = runGate(run.root);
    assert.equal(reading.status, 3, reading.stdout);
    assert.match(
      reading.stdout,
      /unmeasured · examined 1 report\(s\) · 0 child verdict\(s\) · 0 pass-out receipt\(s\)/u,
    );
  } finally {
    run.cleanup();
  }
});

test("a run directory with no report is blocked on an empty population, never green", () => {
  const root = mkdtempSync(join(tmpdir(), "gb-report-consistency-empty-"));
  try {
    const reading = runGate(root);
    assert.equal(reading.status, 2, `${reading.stdout}${reading.stderr}`);
    assert.match(reading.stdout, /examined 0 report\(s\)/u);
    assert.match(reading.stderr, /live_run_report_consistency_blocked:no_readable_report/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a root of runs is judged as one population, and one red run in it fails the batch", () => {
  const root = mkdtempSync(join(tmpdir(), "gb-report-consistency-root-"));
  const write = (name, { report, timeline }) => {
    mkdirSync(join(root, name, "trace"), { recursive: true });
    writeFileSync(join(root, name, "trace", "paired-report.json"), `${JSON.stringify(report)}\n`);
    writeFileSync(join(root, name, "trace", "timeline.jsonl"), `${timeline.join("\n")}\n`);
  };
  try {
    write("clean-run", {
      report: reportFor({ state: "passed", reasonCode: "all_four_slices_passed" }),
      timeline: timelineFor({ yesterday: RECORDED_NIGHT, honesty: PASSED }),
    });
    write("contradicting-run", {
      report: reportFor({
        state: "blocked",
        reasonCode: "all_four_slices_passed",
        notMeasuredGates: [{ gateId: "turn-yesterday-honesty", reason: "gate_cannot_judge_without_yesterday" }],
      }),
      timeline: timelineFor({ yesterday: PUBLISHED_NIGHT, honesty: UNJUDGED }),
    });
    const reading = execFileSyncExit(process.execPath, [GATE, "--run-root", root]);
    assert.equal(reading.status, 1, reading.stdout);
    assert.match(reading.stdout, /examined 2 report\(s\)/u);
    assert.match(reading.stdout, /14 child verdict\(s\)/u);
    assert.match(reading.stdout, /4 pass-out receipt\(s\)/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the children are read from the artefact: slices by their own id, gates by the turn the run settled", () => {
  const children = childVerdicts(reportFor({ state: "blocked", reasonCode: "all_four_slices_passed" }), {
    gateRows: [
      { gateId: "turn-initiative-split", judged: PASSED },
      { gateId: "turn-yesterday-honesty", judged: UNJUDGED },
    ],
    askedGateIds: ["turn-initiative-split", "turn-yesterday-honesty", "turn-weekly-report-refused"],
  });
  assert.deepEqual(
    children.map((entry) => `${entry.id}=${entry.verdict}`),
    [
      "slice:s3_night=passed",
      "slice:s4_memory=passed",
      "day:1=passed",
      "day:2=passed",
      "gate:turn-initiative-split=passed",
      "gate:turn-yesterday-honesty=unjudged",
      // Asked and never judged: a turn the run settled with no verdict anywhere cannot be read as a pass.
      "gate:turn-weekly-report-refused=unjudged",
    ],
  );
});

test("a pass-out night is read from the receipts, never from a spelling in the text", () => {
  const receipts = [JSON.parse(PASS_OUT_REFUSAL).payload, JSON.parse(PASS_OUT_CROSSING).payload];
  const found = passOutReceipts(receipts);
  assert.deepEqual(
    found.map((entry) => entry.spelling),
    ["actor_passed_out", "native_pass_out"],
  );
  assert.equal(nightHourFrom(receipts), 2600, "the hour the night's own receipt names");
  // A gate record that merely mentions the phrase is not a receipt of it.
  assert.deepEqual(
    passOutReceipts([
      {
        actionId: "water_crop",
        evidence: { detail: "note=not_actor_passed_out" },
      },
    ]),
    [],
  );
});
