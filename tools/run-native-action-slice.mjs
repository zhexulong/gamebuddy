#!/usr/bin/env node
/**
 * ONE action slice, driven by a contract instead of a file.
 *
 * WHY. `tools/run-stardew-native-local-player-*-smoke.mjs` is 126 files and 5 clone groups: the fixture-config
 * refusal, the `?? []` snapshot projection, the `key=value` evidence parse, the requestId mint and the
 * `import.meta.main` bootstrap are repeated in every one of them, and the part that differs is data - one
 * discovery field, one argument object, one terminal state with a few evidence words, one stale re-send. This CLI is
 * the engine for that data; the contract format and its rules live in
 * `tools/lib/stardew-action-smoke-contract.mjs`.
 *
 * WHAT IT OWNS. Exactly three things: one discovery, one execution frame, one judgement. Everything else is the
 * launcher's, imported rather than re-implemented, so a fixture or a launch cannot drift between the two entry
 * points:
 *   - `lib/stardew-native-local-player-fixture.mjs`   the fixture transaction (prepare, verify, restore);
 *   - `lib/stardew-live-run.mjs`                      the SMAPI launch, the pipe wait and the lane log;
 *   - `lib/stardew-native-smoke-harness-v1.mjs`       one connected session, the receipt buffer, the fresh re-read;
 *   - `tools/live-action.mjs`                         the working-save harness, the teardown and its ending;
 *   - `lib/stardew-action-smoke-contract.mjs`         what a contract may say, and the five facts it may not repeat.
 *
 * USAGE
 *   node tools/run-native-action-slice.mjs --contract contracts/smoke/accept_daily_quest.json [--evidence <path>]
 *   node tools/run-native-action-slice.mjs --action <id> --args '<json>' [--expect <reasonCode>]
 *   node tools/run-native-action-slice.mjs --contract <path> --dry-run     # derive and refuse; never spawns a game
 *   node tools/run-native-action-slice.mjs --client-config <path>          # one frame against a running world
 *
 * `--dry-run` and `--client-config` are the two halves of the live form: the first proves what the contract derives
 * and what it refuses, the second is the same engine driven by a launcher that already owns a world.
 *
 * THE VERDICT IS A CONTRACT'S, NOT A RECEIPT'S. A `succeeded` terminal is one check of several: the reason code must
 * be the one the action's declaration names, every evidence expectation must hold on the receipt's own `key=value`
 * detail, every world-after assertion must hold on a FRESH observation read after the terminal, and - where the
 * contract declares one - the same request re-sent with a target that has just been consumed must be refused by one
 * of the named codes. The contract may also say what the world looks like ONCE THAT REFUSAL ARRIVED (`afterStale`):
 * that reading is taken after the stale terminal and judged by its own named checks, because "the relay did nothing"
 * and "I did not look again" must never read the same. A check that could not be looked at is `not_checked`, and
 * `not_checked` fails the run.
 *
 * WHAT DATA CANNOT SAY, A HOOK DOES. The format asserts one receipt key against one value, one world field against a
 * size or a target's absence; a clause that ORDERS one number against another - `clear_fish_pond`'s "at least as many
 * ejected fish as the pond held" - is code by nature, and it lives in `tools/assertions/` where the contract names it
 * (`assertion`). The hook runs last, after the built-in checks, and each clause it declares becomes a named check of
 * its own, so a live reading cannot show a hooked contract as having asserted nothing.
 *
 * REFUSES before any mutation, each naming its own fact:
 *   slice_fixture_override_disagrees:<given>:<armed>       --fixture names a world the contract does not arm
 *   slice_contract_missing                                 no --contract and no --action
 *   slice_evidence_path_required                           a live run with no --evidence has nowhere to write its bundle
 *   smoke_contract_*                                       the contract format's own refusals
 */

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  announceStardewFixtureRoots,
  resolveStardewFixtureRoots,
} from "../packages/stardew-tooling/src/stardew-fixture-roots.mjs";
import { STARDEW_MOD_FOLDER } from "../packages/stardew-tooling/src/stardew-mod-folder.mjs";
import {
  prepareNativeLocalPlayerFixture,
  validateNativeLocalPlayerFixturePreparation,
} from "../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { evidenceDetail } from "./lib/level-up-evidence.mjs";
import { loadCompletionContractJudge } from "./lib/live-action-completion-contract.mjs";
import { installLiveRunInterrupt } from "./lib/live-run-teardown.mjs";
import {
  adHocContract,
  deriveActionFacts,
  loadAssertionHook,
  loadSmokeContractFile,
  parseTargetBindingPath,
  readActionSurface,
  readProtocolControls,
  SMOKE_CONTRACT_SCHEMA,
  SNAPSHOT_ARGUMENT_PATHS,
} from "./lib/stardew-action-smoke-contract.mjs";
import { PREREQUISITE_TIMEOUTS, runContractPrerequisites } from "./lib/stardew-contract-prerequisites.mjs";
import { gameStardewSaveRoot } from "./lib/stardew-lane-scope.mjs";
import { launchStardewLiveRun } from "./lib/stardew-live-run.mjs";
import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  summarizeReceipt,
  waitForActionable,
  waitForFreshSnapshot,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { parseReceiptFields } from "./lib/stardew-receipt-evidence.mjs";
import {
  readFixtureTransaction,
  releaseFixture,
  requireAbsolute,
  restoreEnding,
  runFixtureSaveHarness,
  singleBinding,
  teardown,
} from "./live-action.mjs";
import { emptyContext, loadProgramHostModules, runOneProgram } from "./live-program.mjs";

const TOOLS = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(TOOLS, "..");
const TOPOLOGY = "native_local_player_fixture";
const DEFAULT_GAME_INSTALL = "D:/Steam/steamapps/common/Stardew Valley";
const DEFAULT_RELEASE_DIR = "integrations/stardew/bin/Release/net6.0";
/** The evidence bundle a promoted action carries; this CLI writes the same shape around its own run object. */
const EVIDENCE_SCHEMA = "gamebuddy-stardew-native-local-live-run-evidence/v1";
const MAX_REASON_CHARS = 300;

export const USAGE = `usage: node tools/run-native-action-slice.mjs --contract <path> [options]
       node tools/run-native-action-slice.mjs --action <id> --args '<json>' [--expect <reasonCode>] [options]

  --contract <path>        one stardew-action-smoke-contract/v1 file (the table row for this action)
  --action <id>            ad-hoc slice: the declaration answers the terminal, --args carries the request
  --args <json>            the request arguments (required with --action; overrides a contract's template)
  --expect <reasonCode>    the success word, only where the declaration is generic (native_action_postcondition)
  --fixture <scenario>     assert the scenario the contract arms; a disagreement is refused
  --evidence <path>        where the live run's evidence bundle is written
  --client-config <path>   drive one frame against an already-running world instead of launching one
  --terminal-timeout <ms>  how long to wait for the terminal receipt (default 5000)
  --dry-run                derive, validate and print; never spawns the game`;

class SliceRefusal extends Error {
  constructor(code, detail) {
    super(detail === undefined ? code : `${code}:${detail}`);
    this.name = "SliceRefusal";
    this.code = code;
  }
}

const refuse = (code, detail) => {
  throw new SliceRefusal(code, detail);
};
const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** The CLI's arguments, or a refusal naming the flag. */
export function parseSliceArguments(argv) {
  const options = {
    contractPath: null,
    action: null,
    args: null,
    expectReasonCode: null,
    fixture: null,
    evidencePath: null,
    clientConfig: null,
    saveName: null,
    terminalTimeoutMs: 5_000,
    dryRun: false,
    keepLog: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) refuse(`slice_argument_value_missing:${flag}`);
      index += 1;
      return next;
    };
    if (flag === "--contract") options.contractPath = value();
    else if (flag === "--action") options.action = value();
    else if (flag === "--args") options.args = value();
    else if (flag === "--expect") options.expectReasonCode = value();
    else if (flag === "--fixture") options.fixture = value();
    else if (flag === "--evidence") options.evidencePath = value();
    else if (flag === "--client-config") options.clientConfig = value();
    else if (flag === "--save-name") options.saveName = value();
    else if (flag === "--terminal-timeout") options.terminalTimeoutMs = Number(value());
    else if (flag === "--dry-run") options.dryRun = true;
    else if (flag === "--keep-log") options.keepLog = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else refuse(`slice_argument_unknown:${flag}`);
  }
  if (
    !Number.isInteger(options.terminalTimeoutMs) ||
    options.terminalTimeoutMs < 100 ||
    options.terminalTimeoutMs > 600_000
  )
    refuse(`slice_terminal_timeout_invalid:${String(options.terminalTimeoutMs)}`);
  return Object.freeze(options);
}

/** The fixture world a contract arms: its validated `fixture.scenario` override when present, else the derived default. */
export function contractFixtureScenario(contract) {
  return contract.fixture?.scenario ?? contract.derived.fixtureScenario;
}

/**
 * The contract this invocation stands for, from a file or from `--action`, with the `--fixture` assertion applied.
 *
 * The fixture scenario is not a caller's choice: it is the contract's `fixture.scenario` override when it carries one,
 * else `fixtureScenario(fixtureActions(action), action)`, the same selector the launcher uses to arm the world.
 * `--fixture` therefore ASSERTS rather than overrides - a run told to arm one world and deriving another would fail at
 * the fixture's own verifier with a code that names nothing.
 */
export function resolveContract(options, { surface = null, protocolControls = null } = {}) {
  let contract;
  if (options.contractPath !== null) {
    if (options.args !== null) refuse("slice_args_with_contract", "--args belongs to --action mode");
    contract = loadSmokeContractFile(options.contractPath, { surface, protocolControls });
  } else if (options.action !== null) {
    if (options.args === null) refuse("slice_args_required", "--action needs --args");
    let parsed;
    try {
      parsed = JSON.parse(options.args);
    } catch (error) {
      refuse("slice_args_unreadable", String(error?.message ?? error).slice(0, 160));
    }
    if (!isPlainObject(parsed)) refuse("slice_args_not_object");
    if (options.fixture !== null)
      refuse("slice_fixture_override_disagrees:--fixture_is_contract_only", options.fixture);
    contract = adHocContract(
      { action: options.action, args: parsed, expectReasonCode: options.expectReasonCode },
      { surface, protocolControls },
    );
  } else {
    refuse("slice_contract_missing", "pass --contract <path> or --action <id> --args '<json>'");
  }
  if (options.fixture !== null && options.fixture !== contractFixtureScenario(contract))
    refuse("slice_fixture_override_disagrees", `${options.fixture}:${contractFixtureScenario(contract)}`);
  return contract;
}

/**
 * The one target this contract names, from the one projection the declaration publishes.
 *
 * Four outcomes are four facts and they are named: a surface that does not carry the field at all
 * (`slice_discovery_surface_absent`), a row count the contract did not ask for (`slice_declared_given_absent`), and
 * the chosen row. Selecting among several is only what a contract that says `at_least_one` asked for.
 */
export function chooseTarget(snapshot, contract) {
  if (contract.discovery === null) return { rows: null, chosen: null, source: null };
  const source = contract.discovery.source;
  const published = snapshot?.[source];
  if (!Array.isArray(published)) refuse(`slice_discovery_surface_absent:${source}`);
  const valid = published.filter((row) => {
    if (!isPlainObject(row)) return false;
    for (const field of contract.discovery.requiredFields) {
      if (row[field] === undefined || row[field] === null || row[field] === "") return false;
      if (typeof row[field] === "string" && row[field].length === 0) return false;
    }
    for (const [field, expected] of Object.entries(contract.discovery.require))
      if (row[field] !== expected) return false;
    return true;
  });
  if (contract.discovery.cardinality === "exactly_one" && valid.length !== 1)
    refuse(`slice_declared_given_absent:${source}:${valid.length}:${JSON.stringify(published).slice(0, 200)}`);
  if (valid.length === 0) refuse(`slice_declared_given_absent:${source}:0:${JSON.stringify(published).slice(0, 200)}`);
  return { rows: valid, chosen: valid[0], source };
}

/**
 * `$target.<field>`, `$target.<field>[<index>]`, `$secondary.<arg>` and `$snapshot.<path>` substitutions, or the
 * literal the contract wrote.
 *
 * A snapshot path is resolved from the snapshot the request is built against - after any prerequisite travel and
 * before Host compile - and is refused by name when the path is not in the contract schema's closed list or the
 * snapshot does not carry an integer there. An indexed row path resolves one element of the selected row's named array
 * and demands a non-empty string there: the contract input form names one advertised id, so a missing, out-of-range or
 * non-string element is refused by name rather than passed on as a malformed argument.
 */
export function buildRequestArgs(contract, target, secondary = {}, snapshot = null) {
  const built = {};
  for (const [name, declared] of Object.entries(contract.args)) {
    const snapshotMatch = typeof declared === "string" ? /^\$snapshot\.(.*)$/u.exec(declared) : null;
    if (snapshotMatch !== null) {
      const path = snapshotMatch[1];
      if (!Object.hasOwn(SNAPSHOT_ARGUMENT_PATHS, path)) refuse(`slice_snapshot_path_invalid:${path}`);
      let value = snapshot;
      for (const segment of SNAPSHOT_ARGUMENT_PATHS[path])
        value = value !== null && typeof value === "object" ? value[segment] : undefined;
      if (value === undefined || value === null) refuse(`slice_snapshot_value_missing:${path}`);
      if (!Number.isInteger(value)) refuse(`slice_snapshot_value_invalid:${path}:${typeof value}`);
      built[name] = value;
      continue;
    }
    const secondaryMatch =
      typeof declared === "string" ? /^\$secondary\.([A-Za-z][A-Za-z0-9_]{0,63})$/u.exec(declared) : null;
    if (secondaryMatch !== null) {
      const value = secondary[secondaryMatch[1]];
      if (value === undefined || value === null) refuse(`slice_secondary_binding_missing:${secondaryMatch[1]}`);
      built[name] = value;
      continue;
    }
    const targetMatch = typeof declared === "string" ? /^\$target\.(.*)$/u.exec(declared) : null;
    if (targetMatch === null) {
      built[name] = declared;
      continue;
    }
    built[name] = resolveTargetBinding(name, targetMatch[1], target);
  }
  return built;
}

/** One `$target.<field>` or `$target.<field>[<index>]` value from the selected row. */
function resolveTargetBinding(argument, path, target) {
  const parsed = parseTargetBindingPath(path);
  if (parsed.problem === "index") refuse(`slice_target_index_invalid:${argument}:${path}`);
  if (parsed.problem === "field") refuse(`slice_target_path_invalid:${argument}:${path}`);
  const fieldValue = target?.[parsed.field];
  if (fieldValue === undefined || fieldValue === null) refuse(`slice_target_field_missing:${parsed.field}`);
  if (parsed.index === null) return fieldValue;
  if (!Array.isArray(fieldValue)) refuse(`slice_target_field_not_array:${parsed.field}:${typeof fieldValue}`);
  if (parsed.index >= fieldValue.length)
    refuse(`slice_target_index_out_of_range:${parsed.field}[${parsed.index}]:${fieldValue.length}`);
  const value = fieldValue[parsed.index];
  if (value === undefined || value === null || value === "")
    refuse(`slice_target_array_value_missing:${parsed.field}[${parsed.index}]`);
  if (typeof value !== "string")
    refuse(`slice_target_array_value_not_string:${parsed.field}[${parsed.index}]:${typeof value}`);
  return value;
}

function resolveSecondaryBindings(snapshot, contract) {
  const values = {};
  for (const [argument, binding] of Object.entries(contract.secondaryBindings ?? {})) {
    const rows = snapshot?.[binding.source];
    if (!Array.isArray(rows)) refuse(`slice_secondary_surface_absent:${binding.source}`);
    const match = rows.find(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        Object.entries(binding.where).every(([field, expected]) => row[field] === expected) &&
        row[binding.field] !== undefined &&
        row[binding.field] !== null &&
        row[binding.field] !== "",
    );
    if (match === undefined) refuse(`slice_secondary_binding_absent:${argument}:${binding.source}`);
    values[argument] = match[binding.field];
  }
  return values;
}

/**
 * What the two drivers SENT, compared frame by frame - not what they concluded.
 *
 * WHY THIS EXISTS, AND WHAT IT DOES NOT PROVE. The equivalence reading this replaces compared the two drivers' verdicts,
 * their success words and their dispatch counts, and reported AGREE for a contract the Mod refused:
 * `deposit_silo_hay` sent `{x, y, expectedTargetId}` where the declaration requires `{x, y, slot, expectedTargetId}`,
 * and the fake world answered success to BOTH because it accepts any arguments at all. So the two readings agreed
 * about everything except the one fact that decided the run.
 *
 * It is still not a proof that the frame can be sent. Request equality plus verdict equality says the two drivers send
 * the same bytes-shaped object and reach the same conclusion over a world that invents its own envelope rules; it says
 * NOTHING about whether the real bridge's admission (exact property sets, deadline windows, scope, revision) accepts
 * them. Only a live run answers that, and only a live run ever will.
 *
 * `args` is compared by content, not by the order the two authors wrote their keys in: the runner writes
 * `{slot, x, y, expectedTargetId}` and the engine builds the contract's order, and that is the same request.
 *
 * The finding is one line, and it carries both sides: a reader must be able to see WHICH argument differs without
 * re-running anything.
 */
/** @public */
export function compareRequests(action, runnerRequests, contractRequests) {
  const runner = (runnerRequests ?? []).map(canonicalFrame);
  const contract = (contractRequests ?? []).map(canonicalFrame);
  const at = runner.findIndex((frame, index) => index >= contract.length || !sameFrame(frame, contract[index]));
  let differing = at;
  if (differing < 0 && runner.length < contract.length) differing = runner.length;
  if (differing < 0) return { identical: true, finding: null };
  const counts = runner.length === contract.length ? "" : `:frames=${runner.length}:${contract.length}`;
  return {
    identical: false,
    finding: `equivalence_requests_differ:${action}:${describeFrame(runner[differing], action)}:${describeFrame(contract[differing], action)}${counts}`,
  };
}

/** One side of the finding: the args, or `<action>:<args>` when the two drivers did not even name the same action. */
function describeFrame(frame, action) {
  if (frame === undefined) return "none";
  return frame.action === action ? frame.args : `${String(frame.action)}:${frame.args}`;
}

/** One sent frame, with `args` key-sorted so two authors' key order is not a difference. */
function canonicalFrame(request) {
  const args = isPlainObject(request?.args) ? request.args : {};
  const ordered = {};
  for (const key of Object.keys(args).sort()) ordered[key] = args[key];
  return { action: request?.action ?? null, args: JSON.stringify(ordered) };
}

function sameFrame(left, right) {
  return left.action === right.action && left.args === right.args;
}

export function judgeSlice({ contract, target, terminal, after, afterStale, evidence, staleTerminal }) {
  const checks = {};
  const wantedReasons = contract.expectedReasonCodes ?? [contract.expectedReasonCode];
  checks.terminalStateExpected = terminal?.state === contract.expectedState;
  checks.terminalReasonExpected =
    wantedReasons.length > 1 ? wantedReasons.includes(terminal?.reasonCode) : terminal?.reasonCode === wantedReasons[0];
  checks.evidenceParsed = evidence !== null;
  for (const [key, expectation] of Object.entries(contract.evidence)) {
    checks[`evidence.${key}`] = judgeEvidence(key, expectation, evidence, target);
  }
  for (const relation of contract.delta) {
    checks[`delta.${relation.to}`] = judgeDelta(relation, evidence);
  }
  for (const assertion of contract.worldAfter) {
    checks[`world.${assertion.field}.${assertion.form}`] = judgeWorldAfter(assertion, after, target);
  }
  if (contract.stale !== null) {
    checks.staleRefused =
      staleTerminal?.state === "rejected" && contract.stale.refusedWith.includes(staleTerminal?.reasonCode);
  }
  // The same assertion entries, read at the LATER moment: what the world looks like once the stale re-send was refused.
  for (const assertion of contract.afterStale) {
    checks[`afterStale.${assertion.field}.${assertion.form}`] = judgeWorldAfter(assertion, afterStale, target);
  }
  return checks;
}

/** A receipt number, or null when the receipt does not carry one. Never `NaN` compared to a number. */
function integer(value) {
  return typeof value === "string" && /^-?\d+$/u.test(value) ? Number(value) : null;
}

/**
 * One `delta` entry: `to` minus `from` equals - or is at least - the bound. `from` may be null, which makes the entry
 * a plain bound on `to`.
 *
 * An absent or non-numeric receipt key answers `false`, not `not_checked`: the contract named the keys, so a key the
 * receipt does not carry is the receipt failing to answer, not the surface failing to publish.
 */
function judgeDelta(relation, evidence) {
  if (evidence === null) return "not_checked";
  const to = integer(evidence.get(relation.to));
  if (to === null) return false;
  const from = relation.from === null ? 0 : integer(evidence.get(relation.from));
  if (from === null) return false;
  const difference = to - from;
  return relation.bound.form === "equals" ? difference === relation.bound.value : difference >= relation.bound.value;
}

function judgeEvidence(key, expectation, evidence, target) {
  if (evidence === null) return "not_checked";
  const actual = evidence.get(key);
  if (actual === undefined) return false;
  if (expectation.equalsTarget !== undefined) {
    const wanted = target?.[expectation.equalsTarget];
    if (wanted === undefined) return "not_checked";
    return actual === String(wanted);
  }
  return actual === expectation.equals;
}

function judgeWorldAfter(assertion, after, target) {
  const published = after?.[assertion.field];
  if (assertion.form === "equals") {
    if (published === undefined || published === null) return "not_checked";
    return published === assertion.value;
  }
  if (!Array.isArray(published)) return "not_checked";
  if (target === null) return "not_checked";
  if (assertion.form === "excludesTarget") return published.every((row) => row?.targetId !== target.targetId);
  if (assertion.form === "size") return published.length === assertion.value;
  if (assertion.form === "includesTargetField") {
    const wanted = target[assertion.value];
    if (wanted === undefined) return "not_checked";
    return published.includes(wanted);
  }
  // rowAtTargetTile: the row standing on the target's own tile, compared field by field.
  const row = published.find((candidate) => candidate?.x === target.x && candidate?.y === target.y);
  if (row === undefined) return "not_checked";
  return Object.entries(assertion.value).every(([field, expected]) => row[field] === expected);
}

/** `key=value` receipt evidence, parsed by the one parser this tree has. */
export function receiptEvidence(terminal) {
  const detail = typeof terminal?.evidence === "string" ? terminal.evidence : terminal?.evidence?.detail;
  return parseReceiptFields(detail);
}

/**
 * One slice over ONE connected session: discover, dispatch a single frame, wait for its receipt, re-read the world,
 * re-send the stale target, judge. No second action is ever dispatched except the contract's own stale re-send.
 */
export async function runActionSlice({
  client,
  receipts,
  contract,
  terminalTimeoutMs = 5_000,
  actionableTimeoutMs = 15_000,
  argsOverride = null,
  prerequisiteTimeouts = PREREQUISITE_TIMEOUTS,
}) {
  if (contract.program === true) refuse("slice_program_requires_live_program_driver");
  const trace = [];
  const timings = { fixtureMs: 0, dispatchMs: 0, settleMs: 0, totalMs: 0 };
  const startedAt = Date.now();
  try {
    // THE FIRST OBSERVATION IS TAKEN WHEN THE WORLD CAN ACT. The bridge opens while the fixture's own
    // `warpFarmer` fade is still in flight, so the snapshot that arrives first reports `actionable: false` -
    // measured live 2026-11-14, `toggle_animal_door` refused `native_snapshot_not_actionable` with the fixture
    // freshly armed. A transition in flight is not a world that cannot act, and every native-local runner already
    // waits it out (`waitForActionable`), so this does too rather than spending a game launch on the race.
    const first = await observeFresh(client);
    let snapshot = await waitForActionable(client, first, actionableTimeoutMs);
    if (contract.derived.requiredCapabilities.length > 0)
      assertRequiredCapabilities(snapshot, contract.derived.requiredCapabilities);
    if (contract.prerequisites.length > 0) {
      snapshot = (
        await runContractPrerequisites({
          client,
          receipts,
          contract,
          snapshot,
          trace,
          requestIdPrefix: `native_action_slice_${contract.action}_prerequisite`,
          actionableTimeoutMs,
          prerequisiteTimeouts,
        })
      ).snapshot;
    }

    const dispatchStartedAt = Date.now();
    const discovery = chooseTarget(snapshot, contract);
    const secondary = resolveSecondaryBindings(snapshot, contract);
    const args = argsOverride ?? buildRequestArgs(contract, discovery.chosen, secondary, snapshot);
    trace.push({ step: "discovered", source: discovery.source, target: discovery.chosen, args });

    const requestId = `native_action_slice_${contract.action}_${Date.now()}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action: contract.action,
      args,
      snapshot,
    });
    trace.push({ step: "dispatched", requestId, action: contract.action, receipt: summarizeReceipt(accepted) });
    timings.dispatchMs = Date.now() - dispatchStartedAt;

    const settleStartedAt = Date.now();
    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (terminal.requestId !== requestId || terminal.executionId !== accepted.executionId)
      refuse(`slice_terminal_identity_mismatch:${terminal.requestId}:${requestId}`);
    const evidence = receiptEvidence(terminal);
    const after = await waitForFreshSnapshot(client, {
      minRevision: Number.isInteger(terminal.revision) ? terminal.revision : 0,
      timeoutMs: terminalTimeoutMs,
    });

    let staleTerminal = null;
    let afterStale = null;
    if (contract.stale !== null) {
      const staleArgs = { ...args, ...buildStaleArgs(contract, discovery.chosen, secondary, snapshot) };
      const staleRequestId = `native_action_slice_${contract.action}_stale_${Date.now()}`;
      const staleAccepted = await executeFresh(client, {
        requestId: staleRequestId,
        idempotencyKey: `${staleRequestId}_idem`,
        action: contract.action,
        args: staleArgs,
        snapshot: after,
      });
      staleTerminal = await waitForTerminal(receipts, staleAccepted, terminalTimeoutMs);
      trace.push({ step: "stale_target", args: staleArgs, receipt: summarizeReceipt(staleTerminal) });
      // The world AFTER the refusal: the moment `worldAfter` is read before, so a clause about it needs its own read
      // and its own checks. Taken only when the contract declares one, so an ordinary slice spends no frame on it.
      if (contract.afterStale.length > 0) {
        afterStale = await waitForFreshSnapshot(client, {
          minRevision: Number.isInteger(staleTerminal.revision) ? staleTerminal.revision : (after.revision ?? 0),
          timeoutMs: terminalTimeoutMs,
        });
        trace.push({ step: "observed_after_stale", revision: afterStale.revision });
      }
    }
    timings.settleMs = Date.now() - settleStartedAt;

    const builtIn = judgeSlice({
      contract,
      target: discovery.chosen,
      terminal,
      after,
      afterStale,
      evidence,
      staleTerminal,
    });
    // The hook runs LAST, over the observation the request was built from and the fresh one read after the terminal:
    // what it could not look at it reports, and a report is a failure.
    const assertion = await runContractAssertion({ contract, before: snapshot, after, evidence });
    const checks = { ...builtIn, ...assertion.checks };
    trace.push({ step: "observed", checks, evidence: evidence === null ? null : Object.fromEntries(evidence) });
    const failed = Object.keys(checks).filter((name) => checks[name] === false || checks[name] === "not_checked");
    // A key the contract states - through a literal, a target field, or either side of a `delta` entry - is asserted;
    // the rest are printed so a reader sees what the run measured and the contract did not claim.
    const asserted = new Set([
      ...Object.keys(contract.evidence),
      ...contract.delta.flatMap((relation) => (relation.from === null ? [relation.to] : [relation.to, relation.from])),
    ]);
    const unassertedEvidence = evidence === null ? [] : [...evidence.keys()].filter((key) => !asserted.has(key)).sort();
    timings.totalMs = Date.now() - startedAt;
    const base = {
      topology: TOPOLOGY,
      action: contract.action,
      target: discovery.chosen,
      discovery: { source: discovery.source, rows: discovery.rows === null ? null : discovery.rows.length },
      args,
      checks,
      evidence: evidence === null ? null : Object.fromEntries(evidence),
      receipt: summarizeReceipt(terminal),
      stale: staleTerminal === null ? null : { receipt: summarizeReceipt(staleTerminal) },
      unassertedEvidence,
      assertion:
        assertion.hook === null
          ? null
          : { hook: assertion.hook, clauses: assertion.clauses, failures: assertion.failures },
      timings,
      trace,
    };
    if (failed.length === 0) return { ...base, state: "passed", reasonCode: contract.expectedReasonCode };
    return {
      ...base,
      state: "blocked",
      reasonCode: failureReason(failed[0], terminal, checks, evidence, contract, assertion),
    };
  } catch (error) {
    timings.totalMs = Date.now() - startedAt;
    return {
      state: "blocked",
      topology: TOPOLOGY,
      action: contract.action,
      reasonCode: String(error?.message ?? error).slice(0, MAX_REASON_CHARS),
      timings,
      trace,
    };
  }
}

/** Bind one contract's row arguments and compile a one-action Host program script against the observed snapshot. */
export function buildProgramScript(contract, snapshot) {
  const discovery = chooseTarget(snapshot, contract);
  const secondary = resolveSecondaryBindings(snapshot, contract);
  const args = buildRequestArgs(contract, discovery.chosen, secondary, snapshot);
  return {
    script: `builder.${contract.action}(${JSON.stringify(args)});`,
    target: discovery.chosen,
    args,
    secondary,
    discovery,
  };
}

/**
 * Execute a program-mode contract through the production Host compile -> programSubmit -> settle -> fresh observe path.
 * The program is compiled against the snapshot observed by runOneProgram, not against a caller-supplied synthetic row.
 */
export async function runProgramActionSlice({
  plan,
  session,
  contract,
  modules,
  judgeCompletion,
  terminalTimeoutMs = 5_000,
  actionableTimeoutMs = 15_000,
  prerequisiteTimeouts = PREREQUISITE_TIMEOUTS,
}) {
  const startedAt = Date.now();
  let bound = null;
  const prerequisiteTrace = [];
  if (contract.prerequisites.length > 0) {
    try {
      await runContractPrerequisites({
        client: session.client,
        receipts: session.receipts,
        contract,
        trace: prerequisiteTrace,
        requestIdPrefix: `native_action_slice_${contract.action}_prerequisite`,
        actionableTimeoutMs,
        prerequisiteTimeouts,
      });
    } catch (error) {
      return {
        state: "blocked",
        topology: TOPOLOGY,
        action: contract.action,
        reasonCode: String(error?.message ?? error).slice(0, MAX_REASON_CHARS),
        prerequisiteTrace,
        timings: { fixtureMs: 0, dispatchMs: 0, settleMs: 0, totalMs: Date.now() - startedAt },
      };
    }
  }
  let boundSnapshot = null;
  const scriptForSnapshot = (snapshot) => {
    bound = buildProgramScript(contract, snapshot);
    boundSnapshot = snapshot;
    return bound.script;
  };
  const placeholder = `builder.${contract.action}({});`;
  const outcome = await runOneProgram({
    plan: {
      ...plan,
      script: placeholder,
      scriptPath: null,
      settleMs: Math.max(1, (plan.timeoutSeconds ?? 180) * 1_000),
      scriptForSnapshot,
    },
    session,
    modules,
    context: emptyContext(),
    bindAdmission: true,
  });
  const answer = modules.status.planBatchAnswer(outcome.nodes, outcome.settled.result.snapshot, []);
  const nodes = Array.isArray(answer?.nodes) ? answer.nodes : [];
  const node = nodes.find((candidate) => candidate?.actionId === contract.action) ?? nodes[0];
  const receipt = [...(outcome.receipts ?? [])].reverse().find((candidate) => candidate?.actionId === contract.action);
  const nodeState = node?.state ?? null;
  const nodeEvidence =
    receipt !== undefined
      ? (evidenceDetail(receipt.evidence) ?? "")
      : typeof node?.evidence === "string"
        ? node.evidence
        : "";
  const evidence = parseReceiptFields(nodeEvidence);
  const after = outcome.observation ?? outcome.snapshotBefore;
  const target = bound?.target ?? null;
  const args = bound?.args ?? null;
  const wantedReasons = contract.expectedReasonCodes ?? [contract.expectedReasonCode];
  const assertion = await runContractAssertion({
    contract,
    before: outcome.snapshotBefore,
    after,
    evidence,
  });
  const evaluateCandidate = (reasonCode, staleTerminal, afterStale) => {
    const terminal =
      receipt !== undefined
        ? { ...receipt, reasonCode }
        : { state: nodeState, reasonCode, evidence: { detail: nodeEvidence } };
    const checks = judgeSlice({
      contract,
      target,
      terminal,
      after,
      afterStale,
      evidence,
      staleTerminal,
    });
    checks.programSettled = outcome.settled?.reachedTerminal === true;
    checks.programNodeSucceeded = nodeState === "succeeded";
    if (typeof judgeCompletion === "function") {
      const judged = judgeCompletion(contract.action, {
        actionId: contract.action,
        state: "succeeded",
        reasonCode,
        evidence: { detail: nodeEvidence },
      });
      checks.completionContract = judged?.accepted === true;
      if (judged?.accepted !== true)
        checks.completionContractRefusal = `completion_contract_refused:${judged?.refusal ?? "unknown"}`;
    } else {
      checks.completionContract = false;
    }
    for (const [name, value] of Object.entries(assertion.checks)) checks[name] = value;
    const failed = Object.keys(checks).filter((name) => checks[name] === false || checks[name] === "not_checked");
    return { reasonCode, terminal, checks, failed };
  };

  let staleTerminal = null;
  let afterStale = null;
  let chosen = null;
  if (contract.stale !== null) {
    let primary = null;
    for (const reasonCode of wantedReasons) {
      const candidate = evaluateCandidate(reasonCode, null, null);
      const failed = candidate.failed.filter((name) => name !== "staleRefused" && !name.startsWith("afterStale."));
      if (primary === null || failed.length < primary.failed.length) primary = { candidate, failed };
      if (failed.length === 0) break;
    }
    const primaryChecks = primary.candidate.checks;
    const primaryAccepted =
      primaryChecks.terminalStateExpected === true &&
      primaryChecks.terminalReasonExpected === true &&
      primaryChecks.programSettled === true &&
      primaryChecks.programNodeSucceeded === true &&
      primaryChecks.completionContract === true;
    if (primaryAccepted) {
      const staleArgs = {
        ...(args ?? {}),
        ...buildStaleArgs(contract, target, bound?.secondary ?? {}, boundSnapshot),
      };
      const staleRequestId = `native_action_slice_${contract.action}_stale_${Date.now()}`;
      const staleAccepted = await executeFresh(session.client, {
        requestId: staleRequestId,
        idempotencyKey: `${staleRequestId}_idem`,
        action: contract.action,
        args: staleArgs,
        snapshot: after,
      });
      staleTerminal = await waitForTerminal(session.receipts, staleAccepted, terminalTimeoutMs);
      if (contract.afterStale.length > 0) {
        afterStale = await waitForFreshSnapshot(session.client, {
          minRevision: Number.isInteger(staleTerminal.revision) ? staleTerminal.revision : (after.revision ?? 0),
          timeoutMs: terminalTimeoutMs,
        });
      }
    }
  }
  for (const reasonCode of wantedReasons) {
    const candidate = evaluateCandidate(reasonCode, staleTerminal, afterStale);
    if (chosen === null || candidate.failed.length < chosen.failed.length) chosen = candidate;
    if (candidate.failed.length === 0) break;
  }
  const { reasonCode: chosenReason, terminal, checks, failed } = chosen;
  const base = {
    topology: TOPOLOGY,
    action: contract.action,
    target,
    discovery: {
      source: bound?.discovery?.source ?? null,
      rows: bound?.discovery?.rows === null ? null : (bound?.discovery?.rows?.length ?? null),
    },
    args,
    checks,
    evidence: evidence === null ? null : Object.fromEntries(evidence),
    receipt: summarizeReceipt(terminal),
    stale: staleTerminal === null ? null : { receipt: summarizeReceipt(staleTerminal) },
    program: {
      id: outcome.programId ?? null,
      nodes: nodes.length,
      nodeState,
      reasonCode: chosenReason,
      settled: outcome.settled?.reachedTerminal === true,
      compiledStatus: outcome.compiled?.status ?? null,
      receiptCount: outcome.receipts?.length ?? 0,
    },
    prerequisiteTrace,
    assertion:
      assertion.hook === null
        ? null
        : { hook: assertion.hook, clauses: assertion.clauses, failures: assertion.failures },
    timings: { fixtureMs: 0, dispatchMs: 0, settleMs: 0, totalMs: Date.now() - startedAt },
  };
  if (failed.length === 0) return { ...base, state: "passed", reasonCode: chosenReason };
  const primaryFailed = failed.filter((name) => name !== "staleRefused" && !name.startsWith("afterStale."));
  const first = primaryFailed[0] ?? failed[0];
  const blockedReason =
    first === "programSettled"
      ? "slice_program_not_settled"
      : first === "programNodeSucceeded"
        ? `slice_program_node_not_succeeded:${String(node?.reasonCode ?? nodeState)}`
        : first === "completionContract"
          ? String(checks.completionContractRefusal ?? "slice_completion_contract_refused")
          : failureReason(first, terminal, checks, evidence, contract, assertion);
  return { ...base, state: "blocked", reasonCode: blockedReason };
}

/**
 * The contract's own hook, run after the format's built-in checks.
 *
 * One check per clause the hook DECLARES, not one per message: a hook that found nothing and a hook that was never
 * called must not read the same, and a contract whose assertion produced no check at all would be a slice that passed
 * with nothing asserted. A message naming a clause the hook did not declare is added as a failing check of its own
 * instead of being dropped, because a hook may not report a clause the coverage gate was never told about.
 */
export async function runContractAssertion({ contract, before, after, evidence }) {
  const hook = await loadAssertionHook(contract);
  if (hook === null) return { hook: null, clauses: [], checks: {}, failures: [] };
  const failures = hook.run({ before, after, evidence });
  if (!Array.isArray(failures)) refuse(`slice_assertion_not_a_reading:${hook.name}`);
  const checks = {};
  for (const clause of hook.clauses)
    checks[`assertion.${clause}`] = !failures.some((message) => message.startsWith(`${clause}:`));
  for (const message of failures) {
    const at = message.indexOf(":");
    const name = `assertion.${at <= 0 ? message : message.slice(0, at)}`;
    if (checks[name] === undefined) checks[name] = false;
  }
  return { hook: hook.name, clauses: [...hook.clauses], checks, failures: [...failures] };
}

function buildStaleArgs(contract, target, secondary = {}, snapshot = null) {
  if (contract.stale === null || contract.stale.args === contract.args) return {};
  return buildRequestArgs({ args: contract.stale.args }, target, secondary, snapshot);
}

/**
 * The blocked run's reason, naming the first check that failed and what the world actually said.
 *
 * A terminal that was not the expected one carries the Mod's own words, because that is the diagnosis: a
 * `rejected/not_tillable` is the action answering, and a reason code that only said `terminalStateExpected` would
 * send the reader to the run's own code instead of the game's.
 */
function failureReason(name, terminal, checks, evidence, contract, assertion = { failures: [] }) {
  if (name === "terminalStateExpected" || name === "terminalReasonExpected")
    return `slice_terminal_not_expected:${String(terminal?.state)}:${String(terminal?.reasonCode)}`;
  if (name === "evidenceParsed")
    return `slice_evidence_unreadable:${String(terminal?.evidence?.detail ?? terminal?.evidence ?? "none").slice(0, 160)}`;
  if (name.startsWith("delta.")) {
    const relation = contract.delta.find((entry) => entry.to === name.slice("delta.".length));
    const detail = relation.from === null ? "" : `:from=${String(evidence?.get(relation.from))}`;
    return (
      `slice_delta_mismatch:${relation.to}=${String(evidence?.get(relation.to))}${detail}` +
      `:${relation.bound.form}=${relation.bound.value}`
    );
  }
  if (name.startsWith("evidence.")) {
    const key = name.slice("evidence.".length);
    const expectation = contract.evidence[key];
    const expected =
      expectation?.equalsTarget === undefined ? expectation?.equals : `$target.${expectation.equalsTarget}`;
    return `slice_evidence_mismatch:${key}:expected=${String(expected)}:actual=${String(evidence?.get(key))}`;
  }
  if (name.startsWith("assertion.")) {
    const clause = name.slice("assertion.".length);
    const message = assertion.failures.find((entry) => entry.startsWith(`${clause}:`));
    return `slice_assertion_unmet:${message ?? `${clause}:the hook reported it without a message`}`.slice(
      0,
      MAX_REASON_CHARS,
    );
  }
  if (name.startsWith("afterStale."))
    return `slice_after_stale_unmet:${name.slice("afterStale.".length)}:${checks[name] === "not_checked" ? "not_checked" : "false"}`;
  return `slice_world_unmet:${name}:${checks[name] === "not_checked" ? "not_checked" : "false"}`;
}

/** One frame against a world a launcher already prepared (`--client-config`). */
export async function runSliceOnClient(contract, { clientConfigPath, terminalTimeoutMs = 5_000 }) {
  const config = JSON.parse(await readFile(clientConfigPath, "utf8"));
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    return await runActionSlice({
      client: session.client,
      receipts: session.receipts,
      contract,
      terminalTimeoutMs,
    });
  } finally {
    await session.close();
  }
}

/**
 * The live transaction: the fixture, the launch, one slice, and the unwind - every step the launcher's own.
 *
 * The plan object is the shape `runFixtureSaveHarness`, `releaseFixture`, `teardown` and `restoreEnding` already
 * consume; it is built here rather than taken from `planLiveAction` because that function resolves the action's
 * gate runner, which is exactly the thing this CLI exists to stop needing.
 */
export function buildSlicePlan({
  fixtureRoot,
  modsPath,
  releaseDir,
  gamePath,
  saveName,
  binding,
  bindingPath,
  stardewSaveRoot,
  action,
  contract,
  keepLog,
  windowMode = "background",
  timeoutSeconds = 180,
}) {
  return Object.freeze({
    fixtureRoot,
    modsPath,
    releaseDir,
    gamePath,
    saveName,
    binding,
    bindingPath,
    stardewSaveRoot,
    clientConfigPath: join(modsPath, STARDEW_MOD_FOLDER, "config.json"),
    backupName: `native-action-slice-${action.replaceAll("_", "-")}-fixture-backup`,
    action,
    scenario: contractFixtureScenario(contract),
    heldItemQualifiedId: contract.fixture?.heldItemQualifiedId ?? "",
    keepLog,
    windowMode,
    timeoutSeconds,
  });
}

/** The fixture options the live transaction hands the fixture writer, from the contract and its launch plan. */
export function sliceFixtureOptions(plan, contract = null) {
  return {
    root: plan.fixtureRoot,
    modsPath: plan.modsPath,
    releaseDir: plan.releaseDir,
    saveName: plan.saveName,
    backupName: plan.backupName,
    timeoutSeconds: plan.timeoutSeconds,
    action: plan.action,
    binding: plan.binding,
    stardewSaveRoot: plan.stardewSaveRoot,
    scenario: contract?.fixture?.scenario ?? plan.scenario ?? "",
    heldItemQualifiedId: contract?.fixture?.heldItemQualifiedId ?? plan.heldItemQualifiedId ?? "",
  };
}

export async function planSlice({
  env = process.env,
  roots = null,
  contract,
  saveName: preferredSaveName = null,
  keepLog = false,
} = {}) {
  const resolvedRoots = roots ?? resolveStardewFixtureRoots({ env });
  const fixtureRoot = requireAbsolute(resolvedRoots.fixturesRoot, "slice_fixture_root_invalid");
  const modsPath = requireAbsolute(join(fixtureRoot, "mods"), "slice_mods_path_invalid");
  const releaseDir = requireAbsolute(join(REPO, DEFAULT_RELEASE_DIR), "slice_release_dir_invalid");
  const gamePath = requireAbsolute(env.GAMEBUDDY_STARDEW_GAME_DIR || DEFAULT_GAME_INSTALL, "slice_game_path_invalid");
  const transaction = readFixtureTransaction(fixtureRoot);
  if (transaction !== null)
    refuse(`slice_transaction_live:${transaction.backupName ?? "unknown"}:${transaction.ownerId ?? "unknown"}`);
  const { binding, bindingPath } = singleBinding(fixtureRoot, preferredSaveName);
  const saveName = binding.observedSaveSlot;
  if (!/^GameBuddyFixture[A-Za-z0-9]{0,64}_[0-9]{1,32}$/u.test(String(saveName)))
    refuse(`invalid_fixture_observed_save_slot:${String(saveName)}`);
  const templatePath = join(fixtureRoot, "templates", saveName);
  if (!existsSync(templatePath)) refuse(`slice_template_missing:${templatePath}`);
  return buildSlicePlan({
    fixtureRoot,
    modsPath,
    releaseDir,
    gamePath,
    saveName,
    binding,
    bindingPath,
    stardewSaveRoot: gameStardewSaveRoot({ appData: env.APPDATA }),
    action: contract.action,
    contract,
    keepLog,
  });
}

/** The whole live run: fixture, launch, one slice, measured unwind. Never throws for a slice that failed. */
export async function runSliceLive({ contract, plan, evidencePath = null }) {
  const startedAt = Date.now();
  const stage = {
    prepared: false,
    saveRestored: false,
    handle: null,
    session: null,
    logPath: null,
    keepLog: plan.keepLog,
  };
  const timings = { fixtureMs: 0, dispatchMs: 0, settleMs: 0, totalMs: 0 };
  let result = null;
  let failure = null;
  let trap = null;
  let restore = { fixtureRestored: false, saveRestored: false };
  const fixtureStartedAt = Date.now();
  try {
    const fixtureOptions = sliceFixtureOptions(plan, contract);
    await validateNativeLocalPlayerFixturePreparation(fixtureOptions);
    await prepareNativeLocalPlayerFixture(fixtureOptions);
    stage.prepared = true;
    runFixtureSaveHarness({ plan, cleanup: false });
    stage.saveRestored = true;

    const config = JSON.parse(readFileSync(plan.clientConfigPath, "utf8"));
    stage.logPath = join(plan.fixtureRoot, "logs", `native-action-slice-${plan.action}-${startedAt}.log`);
    stage.handle = await launchStardewLiveRun({
      gamePath: plan.gamePath,
      modsPath: plan.modsPath,
      windowMode: plan.windowMode,
      pipeName: config.PipeName,
      logPath: stage.logPath,
      timeoutMs: plan.timeoutSeconds * 1_000,
    });
    trap = installLiveRunInterrupt({
      onInterrupt: async () => {
        await stage.session?.close().catch(() => {});
        stage.session = null;
        if (stage.prepared) {
          try {
            releaseFixture(plan);
          } catch (_error) {
            /* a second signal exits without a second unwind */
          }
        }
      },
    });
    stage.session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
    timings.fixtureMs = Date.now() - fixtureStartedAt;

    if (contract.program === true) {
      const modules = await loadProgramHostModules();
      const judgeCompletion = await loadCompletionContractJudge();
      result = await runProgramActionSlice({
        plan,
        session: stage.session,
        contract,
        modules,
        judgeCompletion,
      });
    } else {
      result = await runActionSlice({ client: stage.session.client, receipts: stage.session.receipts, contract });
    }
    timings.dispatchMs = result.timings?.dispatchMs ?? 0;
    timings.settleMs = result.timings?.settleMs ?? 0;
  } catch (error) {
    failure = error;
  } finally {
    restore = await teardown({ plan, stage, trap });
  }
  timings.totalMs = Date.now() - startedAt;
  const ending =
    stage.prepared || stage.saveRestored
      ? restoreEnding(restore)
      : (restore.process?.stillRunning?.length ?? 0) > 0
        ? `live_action_process_still_running:${restore.process.stillRunning.join(",")}`
        : null;
  const run =
    result === null
      ? {
          state: "blocked",
          topology: TOPOLOGY,
          action: contract.action,
          reasonCode: ending ?? String(failure?.message ?? failure ?? "no_slice_result").slice(0, MAX_REASON_CHARS),
          timings: { ...timings },
        }
      : { ...result, timings: { ...timings } };
  // A teardown that could not finish OUTRANKS the slice's own verdict: a live process or a dirty save is what the
  // next slice meets, whatever the action achieved inside this one.
  if (ending !== null) Object.assign(run, { state: "blocked", reasonCode: ending });
  const bundle = Object.freeze({
    schema: EVIDENCE_SCHEMA,
    action: contract.action,
    fixtureScenario: contractFixtureScenario(contract),
    resolvedRunner: "tools/run-native-action-slice.mjs",
    contract: Object.freeze({
      path: contract.path,
      schema: SMOKE_CONTRACT_SCHEMA,
      derived: contract.derived,
      asserted: Object.freeze({
        prerequisites: contract.prerequisites,
        fixture: contract.fixture,
        discovery: contract.discovery,
        args: contract.args,
        evidence: contract.evidence,
        worldAfter: contract.worldAfter,
        stale: contract.stale,
        afterStale: contract.afterStale,
        assertion: contract.assertion,
      }),
    }),
    fixture: Object.freeze({
      saveName: plan.saveName,
      scenario: contractFixtureScenario(contract),
      heldItemQualifiedId: contract.fixture?.heldItemQualifiedId ?? plan.heldItemQualifiedId ?? "",
      windowMode: plan.windowMode,
    }),
    execution: Object.freeze({
      mode: contract.program ? "host_compiled_program" : "direct_bridge_request",
      isolationMode: contract.isolationMode,
      tier: contract.tier,
    }),
    restore,
    run,
  });
  if (evidencePath !== null) {
    const { writeFile, mkdir } = await import("node:fs/promises");
    const absolute = isAbsolute(evidencePath) ? evidencePath : resolve(process.cwd(), evidencePath);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  }
  return bundle;
}

/** What `--dry-run` prints: the derived facts, the contract's own opinion, and the scenario it will arm. */
export function describeSlice(contract) {
  return {
    state: "planned",
    action: contract.action,
    contractPath: contract.path,
    derived: contract.derived,
    asserted: {
      prerequisites: contract.prerequisites,
      fixture: contract.fixture,
      discovery: contract.discovery,
      args: contract.args,
      evidence: contract.evidence,
      worldAfter: contract.worldAfter,
      stale: contract.stale,
      afterStale: contract.afterStale,
      assertion: contract.assertion,
    },
    expected: {
      state: contract.expectedState,
      reasonCode: contract.expectedReasonCode,
      reasonCodes: contract.expectedReasonCodes,
    },
    program: contract.program,
    isolationMode: contract.isolationMode,
    tier: contract.tier,
  };
}

function printLine(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export async function main(argv) {
  let options;
  try {
    options = parseSliceArguments(argv);
    if (options.help) {
      process.stdout.write(`${USAGE}\n`);
      return;
    }
    const surface = readActionSurface();
    const protocolControls = readProtocolControls();
    const contract = resolveContract(options, { surface, protocolControls });
    if (options.dryRun) {
      printLine(describeSlice(contract));
      return;
    }
    if (options.clientConfig !== null) {
      const result = await runSliceOnClient(contract, {
        clientConfigPath: options.clientConfig,
        terminalTimeoutMs: options.terminalTimeoutMs,
      });
      printLine(result);
      if (result.state !== "passed") process.exitCode = 2;
      return;
    }
    if (options.evidencePath === null)
      refuse("slice_evidence_path_required", "a live run must write --evidence <path>");
    const roots = resolveStardewFixtureRoots({ env: process.env });
    announceStardewFixtureRoots(roots, process.stderr);
    const plan = await planSlice({ contract, roots, saveName: options.saveName, keepLog: options.keepLog });
    process.stderr.write(
      `[slice] ${contract.action} scenario=${contractFixtureScenario(contract)} save=${plan.saveName} window=${plan.windowMode}\n`,
    );
    const bundle = await runSliceLive({ contract, plan, evidencePath: options.evidencePath });
    printLine(bundle.run);
    const runTimings = bundle.run.timings ?? {};
    process.stderr.write(
      `[slice] fixture=${runTimings.fixtureMs ?? 0}ms dispatch=${runTimings.dispatchMs ?? 0}ms settle=${runTimings.settleMs ?? 0}ms total=${runTimings.totalMs ?? 0}ms evidence=${options.evidencePath}
`,
    );
    if (bundle.run.state !== "passed") process.exitCode = 2;
  } catch (error) {
    const code = String(error?.message ?? error).slice(0, MAX_REASON_CHARS);
    process.stderr.write(`${code}\n`);
    if (error instanceof SliceRefusal || error?.name === "SmokeContractError") {
      printLine({ state: "blocked", topology: TOPOLOGY, reasonCode: code });
      process.exitCode = 2;
      return;
    }
    throw error;
  }
}

/** `derived` facts for one action, used by `--dry-run` on an ad-hoc invocation and by the tests. */
/** @public */
export function derivedFactsFor(actionId) {
  return deriveActionFacts(actionId);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
