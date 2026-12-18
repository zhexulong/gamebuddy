#!/usr/bin/env node
/**
 * No-LLM real-save action matrix: one declarative scenario binds a row from the real snapshot, compiles a one-action
 * Host plan script against that snapshot, submits it to the Mod through the production program path, and judges each
 * succeeded receipt with the Host completion contract.
 *
 * This lane owns action success beyond the frozen headless matrix. It does not simulate a Stardew world: the fixture
 * supplies the real save and map, `live-program` owns launch/attach/settle/teardown, and the Host owns compilation and
 * postcondition judgement. Nothing here calls an LLM or grants capabilities.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  judgeProgramCompletion,
  planLiveProgram,
  runLiveProgram,
  runLiveProgramSequence,
} from "../../live-program.mjs";
import { loadCompletionContractJudge } from "../../lib/live-action-completion-contract.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_MATRIX_PATH = join(dirname(fileURLToPath(import.meta.url)), "real-save-action-matrix.v1.json");
const DEFAULT_SURFACE_PATH = resolve(
  REPOSITORY_ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);
export const MATRIX_SCHEMA = "gamebuddy-stardew-real-save-action-matrix/v1";
export const REPORT_SCHEMA = "gamebuddy-stardew-real-save-action-matrix-report/v1";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const LIVE_PROGRAM_FLAGS = new Set([
  "--matrix",
  "--surface",
  "--action",
  "--dry-run",
  "--fixture-root",
  "--mods-path",
  "--release-dir",
  "--game-path",
  "--save-name",
  "--settle-ms",
  "--window-mode",
  "--timeout-seconds",
  "--keep-log",
]);

function matrixError(code, detail) {
  const error = new Error(code);
  error.code = code;
  if (detail !== undefined) error.detail = detail;
  return error;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSurface(surfacePath = DEFAULT_SURFACE_PATH) {
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  if (!isRecord(surface) || !Array.isArray(surface.actions))
    throw matrixError("real_save_matrix_surface_invalid", { surfacePath });
  const byId = new Map();
  for (const action of surface.actions) {
    if (isRecord(action) && typeof action.actionId === "string" && action.kind === "execution")
      byId.set(action.actionId, action);
  }
  return byId;
}

function validateScriptEntry(entry, actionId) {
  if (typeof entry.script !== "string" || entry.script.trim().length === 0)
    throw matrixError(`real_save_matrix_script_invalid:${actionId}`);
  if (entry.bindRow !== undefined || entry.rowBindings !== undefined)
    throw matrixError(`real_save_matrix_script_with_bind_row:${actionId}`);
}

function validateBindings(entry, actionId, descriptor) {
  const args = entry.args ?? {};
  if (!isRecord(args)) throw matrixError(`real_save_matrix_args_invalid:${actionId}`);
  if (entry.bindRow !== undefined) {
    if (typeof entry.bindRow !== "string" || entry.bindRow.length === 0)
      throw matrixError(`real_save_matrix_bind_row_invalid:${actionId}`);
    if (descriptor.targetFamily !== entry.bindRow)
      throw matrixError(
        `real_save_matrix_row_family_mismatch:${actionId}:${entry.bindRow}:${String(descriptor.targetFamily ?? "none")}`,
      );
  }
  const rowBindings = entry.rowBindings ?? {};
  if (!isRecord(rowBindings)) throw matrixError(`real_save_matrix_row_bindings_invalid:${actionId}`);
  if (entry.bindRow === undefined && Object.keys(rowBindings).length > 0)
    throw matrixError(`real_save_matrix_row_bindings_without_row:${actionId}`);
  const schema = descriptor.argumentSchema ?? {};
  for (const [argument, field] of Object.entries(rowBindings)) {
    if (!Object.hasOwn(schema, argument))
      throw matrixError(`real_save_matrix_unknown_argument:${actionId}:${argument}`);
    if (typeof field !== "string" || !IDENTIFIER.test(field))
      throw matrixError(`real_save_matrix_row_field_invalid:${actionId}:${argument}`);
    if (Object.hasOwn(args, argument))
      throw matrixError(`real_save_matrix_argument_bound_twice:${actionId}:${argument}`);
  }
  for (const argument of Object.keys(args)) {
    if (!Object.hasOwn(schema, argument))
      throw matrixError(`real_save_matrix_unknown_argument:${actionId}:${argument}`);
  }
}

export function buildReachLocationScript(location) {
  return `for (const warp of (snapshot.warps ?? [])) { if (warp.targetLocation === ${JSON.stringify(location)}) { builder.move_to_tile({ "x": warp.sourceX, "y": warp.sourceY }); builder.enter_exit({ "x": warp.sourceX, "y": warp.sourceY }); } }`;
}

/** The programs one matrix entry runs in one live session: optional navigation prelude, then the action itself. */
export function buildRealSaveSteps(entry) {
  const steps = [];
  if (typeof entry.reachLocation === "string") {
    steps.push({ label: "reach", script: buildReachLocationScript(entry.reachLocation), optional: true });
  }
  steps.push({ label: "action", script: entry.scriptText });
  return steps;
}

export function buildRealSaveScript(entry, descriptor) {
  if (typeof entry.script === "string") return entry.script;
  const rowBindings = entry.rowBindings ?? {};
  const args = entry.args ?? {};
  const fields = [
    ...Object.entries(rowBindings).map(([argument, field]) => `${JSON.stringify(argument)}: row.${field}`),
    ...Object.entries(args).map(([argument, value]) => `${JSON.stringify(argument)}: ${JSON.stringify(value)}`),
  ];
  const argumentsLiteral = fields.length === 0 ? "" : `{ ${fields.join(", ")} }`;
  const call = `builder.${entry.actionId}(${argumentsLiteral})`;
  return entry.bindRow === undefined
    ? `${call};`
    : `for (const row of (snapshot.${entry.bindRow} ?? []).slice(0, 1)) ${call};`;
}

/** Load and validate one matrix file; each returned entry carries its script text and surface descriptor. */
export function loadRealSaveMatrix({ matrixPath = DEFAULT_MATRIX_PATH, surfacePath = DEFAULT_SURFACE_PATH } = {}) {
  const surfaceById = readSurface(surfacePath);
  let raw;
  try {
    raw = JSON.parse(readFileSync(matrixPath, "utf8"));
  } catch (error) {
    throw matrixError("real_save_matrix_unreadable", String(error?.message ?? error).slice(0, 200));
  }
  if (!isRecord(raw) || raw.schema !== MATRIX_SCHEMA || !Array.isArray(raw.entries))
    throw matrixError("real_save_matrix_schema_invalid");
  const seen = new Set();
  const entries = [];
  for (const entry of raw.entries) {
    if (!isRecord(entry) || typeof entry.actionId !== "string" || entry.actionId.length === 0)
      throw matrixError("real_save_matrix_entry_invalid");
    if (seen.has(entry.actionId)) throw matrixError(`real_save_matrix_duplicate_action:${entry.actionId}`);
    seen.add(entry.actionId);
    const descriptor = surfaceById.get(entry.actionId);
    if (descriptor === undefined) throw matrixError(`real_save_matrix_unknown_action:${entry.actionId}`);
    if (
      entry.fixtureScenario !== undefined &&
      (typeof entry.fixtureScenario !== "string" || entry.fixtureScenario.length === 0)
    )
      throw matrixError(`real_save_matrix_fixture_scenario_invalid:${entry.actionId}`);
    if (
      entry.reachLocation !== undefined &&
      (typeof entry.reachLocation !== "string" || !IDENTIFIER.test(entry.reachLocation))
    )
      throw matrixError(`real_save_matrix_reach_location_invalid:${entry.actionId}`);
    if (entry.script !== undefined) validateScriptEntry(entry, entry.actionId);
    else validateBindings(entry, entry.actionId, descriptor);
    if (entry.expectedReasonCodes !== undefined) {
      if (
        !Array.isArray(entry.expectedReasonCodes) ||
        entry.expectedReasonCodes.length === 0 ||
        entry.expectedReasonCodes.some((code) => typeof code !== "string" || code.length === 0)
      )
        throw matrixError(`real_save_matrix_expected_reason_codes_invalid:${entry.actionId}`);
    }
    entries.push(
      Object.freeze({
        ...entry,
        descriptor,
        scriptText: buildRealSaveScript(entry, descriptor),
      }),
    );
  }
  return Object.freeze({ schema: raw.schema, entries: Object.freeze(entries) });
}

function liveProgramOptions(entry, options = {}) {
  return {
    fixtureRoot: options.fixtureRoot ?? undefined,
    modsPath: options.modsPath ?? undefined,
    releaseDir: options.releaseDir ?? undefined,
    gamePath: options.gamePath ?? undefined,
    saveName: options.saveName ?? null,
    scenario: entry.fixtureScenario ?? entry.actionId,
    script: entry.scriptText,
    settleMs: options.settleMs ?? 120_000,
    windowMode: options.windowMode ?? "background",
    timeoutSeconds: options.timeoutSeconds ?? 180,
    keepLog: options.keepLog ?? false,
  };
}

export async function planRealSaveEntry(entry, options = {}) {
  return await planLiveProgram(liveProgramOptions(entry, options));
}

function terminalReceipts(block) {
  const rows = block?.rows?.receipts;
  if (!Array.isArray(rows)) return [];
  return rows.map((receipt) => ({
    actionId: receipt.actionId,
    state: receipt.state,
    reasonCode: receipt.reasonCode,
    ...(typeof receipt.evidence === "string" ? { evidence: receipt.evidence } : {}),
  }));
}

function evaluateNodeCompletion(block, entry, judgeCompletion) {
  const nodes = block?.answer?.nodes ?? [];
  const checked = [];
  const refused = [];
  for (const node of nodes) {
    if (node?.state !== "succeeded") continue;
    const reasons = entry.expectedReasonCodes ?? [];
    let accepted = false;
    let lastRefusal = null;
    for (const reasonCode of reasons) {
      const judged = judgeProgramCompletion(
        [
          {
            actionId: node.actionId,
            state: "succeeded",
            reasonCode,
            evidence: { detail: typeof node.evidence === "string" ? node.evidence : "" },
          },
        ],
        judgeCompletion,
      );
      if (judged.refused.length === 0) {
        accepted = true;
        break;
      }
      lastRefusal = judged.refused[0];
    }
    const blocker = accepted ? null : (lastRefusal?.blocker ?? "expected_reason_codes_missing");
    checked.push({ actionId: node.actionId, accepted, ...(accepted ? {} : { blocker }) });
    if (!accepted) refused.push(lastRefusal ?? { actionId: node.actionId, reasonCode: null, blocker });
  }
  return { checked, refused };
}

function resultFromBlock(entry, plan, block, nodeCompletion = null) {
  const completion = nodeCompletion ?? block?.completion ?? null;
  const completionAccepted =
    Array.isArray(completion?.checked) && completion.checked.length > 0 && (completion?.refused?.length ?? 0) === 0;
  const passed = block?.state === "passed" && completionAccepted;
  const state = passed ? "passed" : block?.state === "passed" ? "blocked" : (block?.state ?? "blocked");
  const reasonCode = passed
    ? block.reasonCode
    : block?.state === "passed"
      ? "real_save_matrix_completion_contract_not_proven"
      : (block?.reasonCode ?? "real_save_matrix_blocked");
  return {
    actionId: entry.actionId,
    state,
    reasonCode,
    scenario: plan.scenarioKey,
    terminalReceipts: terminalReceipts(block),
    completion,
    blockers: block?.blockers ?? [],
    restore: block?.restore ?? null,
  };
}

function summarize(entries) {
  const byState = {};
  for (const entry of entries) byState[entry.state] = (byState[entry.state] ?? 0) + 1;
  return { total: entries.length, byState };
}

export async function runRealSaveActionMatrix({
  matrixPath = DEFAULT_MATRIX_PATH,
  surfacePath = DEFAULT_SURFACE_PATH,
  options = {},
  actionIds = [],
  dryRun = false,
  planner = planRealSaveEntry,
  runner = runLiveProgram,
  judgeCompletion = null,
} = {}) {
  const matrix = loadRealSaveMatrix({ matrixPath, surfacePath });
  const known = new Set(matrix.entries.map((entry) => entry.actionId));
  const unknown = actionIds.filter((actionId) => !known.has(actionId));
  if (unknown.length > 0) throw matrixError(`real_save_matrix_unknown_selection:${unknown.join(",")}`);
  const selected =
    actionIds.length === 0 ? matrix.entries : matrix.entries.filter((entry) => actionIds.includes(entry.actionId));
  if (selected.length === 0) throw matrixError("real_save_matrix_empty_selection");
  let judge = judgeCompletion;
  const getJudge = async () => {
    judge ??= await loadCompletionContractJudge();
    return judge;
  };
  const results = [];
  for (const entry of selected) {
    let plan;
    try {
      plan = await planner(entry, options);
    } catch (error) {
      results.push({
        actionId: entry.actionId,
        state: "blocked",
        reasonCode: String(error?.message ?? error).slice(0, 240),
        ...(error?.detail === undefined ? {} : { detail: error.detail }),
      });
      continue;
    }
    if (dryRun) {
      results.push({
        actionId: entry.actionId,
        state: "planned",
        scenario: plan.scenarioKey,
        fixtureScenario: plan.scenario,
        script: plan.script,
      });
      continue;
    }
    try {
      const steps = buildRealSaveSteps(entry);
      const outcome =
        steps.length > 1 && runner === runLiveProgram ? await runLiveProgramSequence(plan, steps) : await runner(plan);
      const block = outcome?.block ?? outcome;
      const hasAnswerNodes = Array.isArray(block?.answer?.nodes) && block.answer.nodes.length > 0;
      const nodeCompletion = hasAnswerNodes ? evaluateNodeCompletion(block, entry, await getJudge()) : null;
      results.push(resultFromBlock(entry, plan, block, nodeCompletion));
    } catch (error) {
      results.push({
        actionId: entry.actionId,
        state: "blocked",
        reasonCode: String(error?.message ?? error).slice(0, 240),
      });
    }
  }
  const summary = summarize(results);
  const state = dryRun ? "planned" : results.every((entry) => entry.state === "passed") ? "passed" : "incomplete";
  return Object.freeze({ schema: REPORT_SCHEMA, state, summary, entries: Object.freeze(results) });
}

export function parseRealSaveMatrixArguments(argv = []) {
  const options = {
    matrixPath: DEFAULT_MATRIX_PATH,
    surfacePath: DEFAULT_SURFACE_PATH,
    actionIds: [],
    dryRun: false,
    help: false,
    liveOptions: {},
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (!LIVE_PROGRAM_FLAGS.has(flag)) throw matrixError(`real_save_matrix_unknown_argument:${flag}`);
    if (flag === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (flag === "--keep-log") {
      options.liveOptions.keepLog = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw matrixError(`real_save_matrix_argument_value_missing:${flag}`);
    index += 1;
    switch (flag) {
      case "--matrix":
        options.matrixPath = value;
        break;
      case "--surface":
        options.surfacePath = value;
        break;
      case "--action":
        options.actionIds.push(value);
        break;
      case "--fixture-root":
      case "--mods-path":
      case "--release-dir":
      case "--game-path":
      case "--save-name":
      case "--settle-ms":
      case "--window-mode":
      case "--timeout-seconds": {
        const key = flag.slice(2).replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
        let parsed = value;
        if (flag === "--settle-ms" || flag === "--timeout-seconds") {
          parsed = Number(value);
          if (!Number.isSafeInteger(parsed) || parsed < 1)
            throw matrixError(`real_save_matrix_invalid_number:${flag}:${value}`);
        }
        options.liveOptions[key] = parsed;
        break;
      }
      default:
        throw matrixError(`real_save_matrix_unknown_argument:${flag}`);
    }
  }
  return options;
}

export const USAGE =
  "usage: node tools/eval/stardew/real-save-action-matrix.mjs [--matrix <file>] [--action <id>]... [--dry-run] " +
  "[--fixture-root <dir>] [--mods-path <dir>] [--release-dir <dir>] [--game-path <dir>] [--save-name <slot>] " +
  "[--settle-ms <n>] [--window-mode <mode>] [--timeout-seconds <n>] [--keep-log]\n" +
  "Runs the declarative real-save action matrix; no LLM and no simulated world.";

function parseRealSaveMatrixOrNull(argv) {
  try {
    return parseRealSaveMatrixArguments(argv);
  } catch (error) {
    process.stderr.write(`${String(error?.message ?? error)}

${USAGE}
`);
    process.exitCode = 2;
    return null;
  }
}

async function main(argv) {
  const parsed = parseRealSaveMatrixOrNull(argv);
  if (parsed === null) return;
  if (parsed.help) {
    process.stdout.write(`${USAGE}
`);
    return;
  }
  try {
    const report = await runRealSaveActionMatrix({
      matrixPath: parsed.matrixPath,
      surfacePath: parsed.surfacePath,
      options: parsed.liveOptions,
      actionIds: parsed.actionIds,
      dryRun: parsed.dryRun,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
    if (report.state !== "passed" && report.state !== "planned") process.exitCode = 2;
  } catch (error) {
    process.stderr.write(`${String(error?.message ?? error)}
`);
    process.exitCode = 2;
  }
}

if (import.meta.main) await main(process.argv.slice(2));
