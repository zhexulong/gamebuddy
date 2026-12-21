import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const HOST_BOOTSTRAP = "host/scripts/compiled-test-bootstrap.mjs";
const HOST_TEST = "host/dist-test/action-surface-contract-mutation.test.js";
const HOST_RECEIPT_TEST = "host/dist-test/action-surface-matrix-receipts.test.js";
const INTEGRATION_TEST =
  "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/GameBuddy.Stardew.Integration.Tests.csproj";
const SURFACE = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const LIVE_REPLAYS = "integrations/stardew/tests/live-failure-replays.v1.json";
const MATRIX_TIMEOUT_MS = 180_000;
const HOST_TIMEOUT_MS = 60_000;
const MATRIX_REPORT = /examined (\d+) · surface (\d+) · catalog (\d+)/u;

export function actionSurfaceExpectedCount() {
  const parsed = JSON.parse(readFileSync(path.join(REPO, SURFACE), "utf8"));
  return parsed.actions.filter((action) => action.kind === "execution").length;
}

export function parseMatrixReport(output, expected) {
  const match = MATRIX_REPORT.exec(output);
  if (!match) return { status: "failed", examined: 0, reason: "action_matrix_report_missing" };
  const [examined, surface, catalog] = match.slice(1).map(Number);
  if (examined === 0) return { status: "failed", examined: 0, reason: "action_matrix_examined_zero" };
  if (examined !== expected || surface !== expected || catalog !== expected)
    return {
      status: "failed",
      examined,
      reason: `action_matrix_population_drift:examined=${examined};surface=${surface};catalog=${catalog};expected=${expected}`,
    };
  return { status: "passed", examined, surface, catalog };
}

export function parseHostTest(output) {
  const tests = Number(/^ℹ tests (\d+)$/mu.exec(output)?.[1] ?? "0");
  const pass = Number(/^ℹ pass (\d+)$/mu.exec(output)?.[1] ?? "0");
  const fail = Number(/^ℹ fail (\d+)$/mu.exec(output)?.[1] ?? "0");
  if (tests < 3 || fail > 0 || pass !== tests)
    return {
      status: "failed",
      examined: tests,
      reason: `host_contract_mutation_tests_failed:pass=${pass};fail=${fail};tests=${tests}`,
    };
  return { status: "passed", examined: tests };
}

export function parseHostReceiptTest(output) {
  const tests = Number(/^ℹ tests (\d+)$/mu.exec(output)?.[1] ?? "0");
  const pass = Number(/^ℹ pass (\d+)$/mu.exec(output)?.[1] ?? "0");
  const fail = Number(/^ℹ fail (\d+)$/mu.exec(output)?.[1] ?? "0");
  const skip = Number(/^ℹ skipped (\d+)$/mu.exec(output)?.[1] ?? "0");
  if (tests < 2 || fail > 0 || pass !== tests || skip > 0)
    return {
      status: "failed",
      examined: tests,
      reason: `host_receipt_contract_tests_failed:pass=${pass};fail=${fail};skip=${skip};tests=${tests}`,
    };
  return { status: "passed", examined: tests };
}

function firstFailureLine(output) {
  return (
    output
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /FINDING |AssertionError|error CS\d+|失败 |Failed |error: /u.test(line))
      ?.slice(0, 400) ?? "action_contract_gate_without_failure_line"
  );
}

export function parseLiveFailureReplayManifest(manifest, surfaceActionIds) {
  if (manifest?.schema !== "gamebuddy-stardew-live-failure-replays/v1" || !Array.isArray(manifest.entries))
    return { status: "failed", entries: [], reason: "live_replay_manifest_invalid_shape" };
  if (manifest.entries.length === 0) return { status: "failed", entries: [], reason: "live_replay_manifest_empty" };
  const findings = [];
  for (const entry of manifest.entries) {
    if (!entry?.id || !entry?.actionId) findings.push(`entry_missing_identity:${entry?.id ?? "unknown"}`);
    else if (!surfaceActionIds.has(entry.actionId))
      findings.push(`${entry.id}: action '${entry.actionId}' is not in the action surface`);
    if (entry?.notReplayable) {
      if (!String(entry.notReplayable).startsWith("not_replayable:"))
        findings.push(`${entry.id}: notReplayable must name 'not_replayable:<missing>'`);
    } else if (!entry?.test) findings.push(`${entry.id}: has neither a replay test nor not_replayable:<missing>`);
  }
  return findings.length === 0
    ? { status: "passed", entries: manifest.entries }
    : { status: "failed", entries: manifest.entries, reason: findings.join("; ") };
}

function parseTrxResults(xml) {
  const results = new Map();
  for (const match of xml.matchAll(/<UnitTestResult\b[^>]*>/gu)) {
    const tag = match[0];
    const testName = /testName="([^"]+)"/u.exec(tag)?.[1];
    const outcome = /outcome="([^"]+)"/u.exec(tag)?.[1];
    if (testName && outcome) results.set(testName, outcome);
  }
  return results;
}

export function liveFailureReplayRung(manifest, surfaceActionIds, resultXml) {
  const parsed = parseLiveFailureReplayManifest(manifest, surfaceActionIds);
  if (parsed.status !== "passed") return { ...parsed, replay: 0, notReplayable: 0 };
  const replayEntries = parsed.entries.filter((entry) => entry.test);
  const notReplayable = parsed.entries.length - replayEntries.length;
  if (replayEntries.length === 0)
    return {
      status: "failed",
      entries: parsed.entries,
      replay: 0,
      notReplayable,
      reason: "live_replay_no_harness_cases",
    };
  const results = parseTrxResults(resultXml ?? "");
  const findings = [];
  for (const entry of replayEntries) {
    const outcome = [...results.entries()].find(
      ([name]) => name === entry.test || name.endsWith(`.${entry.test}`) || name.startsWith(`${entry.test}(`),
    )?.[1];
    if (!outcome) findings.push(`${entry.id}: replay test did not execute (${entry.test})`);
    else if (outcome !== "Passed") findings.push(`${entry.id}: replay test outcome was ${outcome}`);
  }
  return findings.length === 0
    ? { status: "passed", entries: parsed.entries, replay: replayEntries.length, notReplayable }
    : {
        status: "failed",
        entries: parsed.entries,
        replay: replayEntries.length,
        notReplayable,
        reason: findings.join("; "),
      };
}

export function actionSurfaceContractRung({
  run = (executable, args, options) => spawnSync(executable, args, options),
  exists = (relative) => existsSync(path.join(REPO, relative)),
} = {}) {
  const startedAt = Date.now();
  if (!exists(HOST_TEST) || !exists(HOST_RECEIPT_TEST) || !exists(HOST_BOOTSTRAP))
    return {
      status: "failed",
      ms: 0,
      examined: 0,
      mutation: { status: "failed", reason: "host_contract_test_artifact_missing" },
    };
  if (!exists(INTEGRATION_TEST) || !exists(SURFACE))
    return {
      status: "failed",
      ms: 0,
      examined: 0,
      matrix: { status: "failed", reason: "action_matrix_sources_missing" },
    };

  const host = run(process.execPath, ["--import", `./${HOST_BOOTSTRAP}`, "--test", HOST_TEST], {
    cwd: REPO,
    encoding: "utf8",
    timeout: HOST_TIMEOUT_MS,
  });
  const hostOutput = `${host.stdout ?? ""}${host.stderr ?? ""}`;
  const hostParsed = parseHostTest(hostOutput);
  const mutation =
    host.status === 0
      ? hostParsed
      : { status: "failed", examined: hostParsed.examined, reason: firstFailureLine(hostOutput) };

  const expected = actionSurfaceExpectedCount();
  const receiptsPath = path.join(REPO, ".tmp", `action-matrix-receipts-${process.pid}.jsonl`);
  const matrixRun = run(
    "dotnet",
    [
      "test",
      INTEGRATION_TEST,
      "-c",
      "Debug",
      "--nologo",
      "--filter",
      "FullyQualifiedName~ActionSurfaceDeterministicMatrixTests",
      "--logger",
      "console;verbosity=detailed",
    ],
    {
      cwd: REPO,
      encoding: "utf8",
      timeout: MATRIX_TIMEOUT_MS,
      env: { ...process.env, GAMEBUDDY_ACTION_SURFACE_MATRIX_OUT: receiptsPath },
    },
  );
  const matrixOutput = `${matrixRun.stdout ?? ""}${matrixRun.stderr ?? ""}`;
  const matrixParsed =
    matrixRun.error?.code === "ETIMEDOUT"
      ? { status: "failed", examined: 0, reason: `action_matrix_timeout:${MATRIX_TIMEOUT_MS}ms` }
      : parseMatrixReport(matrixOutput, expected);
  const matrix =
    matrixRun.status === 0 && matrixParsed.status === "passed"
      ? matrixParsed
      : { ...matrixParsed, status: "failed", reason: matrixParsed.reason ?? firstFailureLine(matrixOutput) };

  let receipts;
  if (matrix.status !== "passed" || !existsSync(receiptsPath)) {
    receipts = { status: "failed", examined: 0, reason: "action_matrix_receipts_missing" };
  } else {
    const receiptRun = run(process.execPath, ["--import", `./${HOST_BOOTSTRAP}`, "--test", HOST_RECEIPT_TEST], {
      cwd: REPO,
      encoding: "utf8",
      timeout: HOST_TIMEOUT_MS,
      env: { ...process.env, GAMEBUDDY_ACTION_SURFACE_MATRIX_RECEIPTS: receiptsPath },
    });
    const receiptOutput = `${receiptRun.stdout ?? ""}${receiptRun.stderr ?? ""}`;
    const parsed = parseHostReceiptTest(receiptOutput);
    receipts =
      receiptRun.status === 0 && parsed.status === "passed"
        ? parsed
        : { ...parsed, status: "failed", reason: parsed.reason ?? firstFailureLine(receiptOutput) };
  }
  if (existsSync(receiptsPath)) unlinkSync(receiptsPath);

  const surfaceActionIds = new Set(
    JSON.parse(readFileSync(path.join(REPO, SURFACE), "utf8")).actions.map((action) => action.actionId),
  );
  const manifest = JSON.parse(readFileSync(path.join(REPO, LIVE_REPLAYS), "utf8"));
  const manifestParsed = parseLiveFailureReplayManifest(manifest, surfaceActionIds);
  let replay;
  if (matrix.status !== "passed") {
    replay = {
      status: "skipped",
      replay: 0,
      notReplayable: manifestParsed.entries.length,
      reason: "action_matrix_red",
    };
  } else if (manifestParsed.status !== "passed") {
    replay = { ...manifestParsed, replay: 0, notReplayable: manifestParsed.entries.length };
  } else {
    const replayEntries = manifestParsed.entries.filter((entry) => entry.test);
    const resultsDir = mkdtempSync(path.join(REPO, ".tmp", "live-replay-"));
    const trxName = "live-replay.trx";
    const replayRun = run(
      "dotnet",
      [
        "test",
        INTEGRATION_TEST,
        "-c",
        "Debug",
        "--nologo",
        "--no-build",
        "--filter",
        replayEntries.map((entry) => `FullyQualifiedName=${entry.test}`).join("|"),
        "--logger",
        `trx;LogFileName=${trxName}`,
        "--results-directory",
        resultsDir,
      ],
      { cwd: REPO, encoding: "utf8", timeout: HOST_TIMEOUT_MS },
    );
    const trxPath = path.join(resultsDir, trxName);
    const resultXml = existsSync(trxPath) ? readFileSync(trxPath, "utf8") : "";
    const parsedReplay = liveFailureReplayRung(manifest, surfaceActionIds, resultXml);
    replay =
      replayRun.status === 0 && parsedReplay.status === "passed"
        ? parsedReplay
        : {
            ...parsedReplay,
            status: "failed",
            reason: parsedReplay.reason ?? firstFailureLine(`${replayRun.stdout ?? ""}${replayRun.stderr ?? ""}`),
          };
    rmSync(resultsDir, { recursive: true, force: true });
  }

  const examined = matrix.examined ?? 0;
  const status =
    mutation.status === "passed" &&
    matrix.status === "passed" &&
    receipts.status === "passed" &&
    replay.status === "passed"
      ? "passed"
      : "failed";
  return {
    status,
    ms: Date.now() - startedAt,
    examined,
    mutation,
    matrix,
    receipts,
    replay,
    ...(status === "passed" ? {} : { reason: mutation.reason ?? matrix.reason ?? receipts.reason ?? replay.reason }),
  };
}

export function actionSurfaceContractLine(result) {
  const detail =
    result.status === "passed"
      ? `examined ${result.examined} · mutation ${result.mutation?.status} (${result.mutation?.examined}) · matrix ${result.matrix?.status} (${result.examined}) · receipts ${result.receipts?.status} (${result.receipts?.examined}) · replay ${result.replay?.status} (replay=${result.replay?.replay};not_replayable=${result.replay?.notReplayable})`
      : `${result.reason ?? "action_contract_failed"} · mutation=${result.mutation?.status ?? "skipped"} · matrix=${result.matrix?.status ?? "skipped"} · receipts=${result.receipts?.status ?? "skipped"} · replay=${result.replay?.status ?? "skipped"}`;
  return `  l2: action surface contract ${result.status} (${detail}) in ${result.ms}ms`;
}
