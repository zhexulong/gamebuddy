import { existsSync, readFileSync } from "node:fs";
import { runHeadlessScenario } from "./headless-action-runner.mjs";

const base = (scenarioId, overrides, actionSteps, expectedInvariants) => ({
  version: 1,
  scenarioId,
  fixtureTemplate: "farm_content",
  seed: 1337,
  tickClock: { frameMs: 16 },
  arrangeOverrides: {
    actor: { x: 2, y: 2 },
    clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
    ...overrides,
  },
  actionSteps,
  expectedInvariants,
});

const dismissStep = (id, intent) => ({ id, actionId: "dismiss_modal", intent, script: "builder.dismiss_modal({});" });

export const MODAL_DUAL_RUN_CASES = Object.freeze([
  {
    caseId: "item_list_event",
    scenarioId: "dual_run_item_list_event",
    menu: { kind: "item_list_event" },
    steps: [dismissStep("step_1", "dismiss item list")],
    expected: [{ kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "modal_dismissed" }],
  },
  {
    caseId: "dialogue_plain",
    scenarioId: "dual_run_dialogue_plain",
    menu: { kind: "dialogue", text: "Hello headless." },
    steps: [dismissStep("step_1", "dismiss dialogue"), dismissStep("step_2", "follow-up")],
    expected: [
      { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "modal_dismissed" },
      { kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "nothing_to_dismiss" },
    ],
  },
  {
    caseId: "dialogue_question",
    scenarioId: "dual_run_dialogue_question",
    menu: { kind: "dialogue", text: "How are you?", question: ["Yes", "No"] },
    steps: [
      {
        id: "step_1",
        actionId: "answer_dialogue",
        intent: "answer question",
        script: "builder.answer_dialogue({ responseKey: 'Yes' });",
      },
      dismissStep("step_2", "follow-up"),
    ],
    expected: [
      { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "answer_dialogue_answered" },
      { kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "nothing_to_dismiss" },
    ],
  },
  {
    caseId: "level_up",
    scenarioId: "dual_run_level_up",
    menu: { kind: "level_up", skill: 3, level: 1 },
    steps: [
      {
        id: "step_1",
        actionId: "respond_level_up",
        intent: "confirm level up",
        script: "builder.respond_level_up({ choice: 'confirm', expectedSkill: 3, expectedLevel: 1 });",
      },
      dismissStep("step_2", "follow-up"),
    ],
    expected: [
      { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "level_up_resolved" },
      { kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "nothing_to_dismiss" },
    ],
  },
]);

const evidenceField = (detail, name) => {
  for (const part of String(detail ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index) === name) return part.slice(index + 1);
  }
  return null;
};

export async function headlessModalTerminal(caseId) {
  const entry = MODAL_DUAL_RUN_CASES.find((candidate) => candidate.caseId === caseId);
  if (!entry) throw new Error(`unknown_modal_dual_run_case:${caseId}`);
  const result = await runHeadlessScenario({
    scenario: base(entry.scenarioId, { menu: entry.menu }, entry.steps, entry.expected),
    maxFrames: 60,
  });
  const receipt = result.receipts[0].receipt;
  const snapshot = result.observations.at(-1);
  const menuClosed = snapshot.actorDispositionKind !== "modal";
  const evidenceNext = evidenceField(receipt.evidence?.detail, "next_modal_type");
  const nextModalType =
    evidenceNext ?? (snapshot.actorDispositionKind === "modal" ? (snapshot.actorDispositionDetail ?? "none") : "none");
  const followUpRecord = result.receipts[1]?.receipt;
  const followUp = followUpRecord
    ? { outcome: followUpRecord.state, reasonCode: followUpRecord.reasonCode }
    : { outcome: "named_hold", reasonCode: `disposition:${snapshot.actorDispositionKind}` };
  return {
    caseId,
    menuClosed,
    nextModalType,
    receipt: { state: receipt.state, reasonCode: receipt.reasonCode },
    followUp,
  };
}

export function compareModalTerminal(expected, actual) {
  const differences = [];
  if (expected.menuClosed !== actual.menuClosed)
    differences.push(`menuClosed:expected=${String(expected.menuClosed)};actual=${String(actual.menuClosed)}`);
  if (expected.nextModalType !== actual.nextModalType)
    differences.push(`nextModalType:expected=${String(expected.nextModalType)};actual=${String(actual.nextModalType)}`);
  for (const key of ["state", "reasonCode"]) {
    if (expected.receipt?.[key] !== actual.receipt?.[key])
      differences.push(
        `receipt.${key}:expected=${String(expected.receipt?.[key])};actual=${String(actual.receipt?.[key])}`,
      );
  }
  for (const key of ["outcome", "reasonCode"]) {
    if (expected.followUp?.[key] !== actual.followUp?.[key])
      differences.push(
        `followUp.${key}:expected=${String(expected.followUp?.[key])};actual=${String(actual.followUp?.[key])}`,
      );
  }
  return differences;
}

export async function readRealWindowBaseline(path) {
  if (!(path && existsSync(path))) return null;
  const baseline = JSON.parse(readFileSync(path, "utf8"));
  if (baseline?.version !== 1 || typeof baseline.cases !== "object" || baseline.cases === null) return null;
  return baseline;
}

export async function dualRunAgainstBaseline(baseline) {
  const results = [];
  for (const entry of MODAL_DUAL_RUN_CASES) {
    const headless = await headlessModalTerminal(entry.caseId);
    const real = baseline?.cases?.[entry.caseId];
    if (real === undefined) {
      const excluded = baseline?.excluded?.[entry.caseId];
      if (excluded !== undefined) {
        results.push({ caseId: entry.caseId, status: "excluded_to_stage_e", reason: excluded, headless });
        continue;
      }
      const blocked = baseline?.blocked?.[entry.caseId];
      results.push({
        caseId: entry.caseId,
        status: blocked === undefined ? "blocked_real_window_baseline_missing" : "blocked_real_window_observation",
        ...(blocked === undefined ? {} : { reason: blocked }),
        headless,
      });
      continue;
    }
    const differences = compareModalTerminal(real, headless);
    results.push({
      caseId: entry.caseId,
      status: differences.length === 0 ? "matched" : "diverged",
      differences,
      headless,
      realWindow: real,
    });
  }
  const blocked = results.some((entry) => entry.status !== "matched" && entry.status !== "excluded_to_stage_e");
  const exclusions = results
    .filter((entry) => entry.status === "excluded_to_stage_e")
    .map((entry) => ({ caseId: entry.caseId, reason: entry.reason }));
  return { status: blocked ? "blocked" : "passed", exclusions, results };
}

async function main(argv) {
  const realWindowIndex = argv.indexOf("--real-window");
  const baselinePath = realWindowIndex >= 0 ? argv[realWindowIndex + 1] : undefined;
  const baseline = await readRealWindowBaseline(baselinePath);
  const report = await dualRunAgainstBaseline(baseline);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.status !== "passed") process.exitCode = 2;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file:///${process.argv[1].replaceAll("\\", "/")}`).href
) {
  await main(process.argv.slice(2));
}
