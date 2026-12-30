#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import process from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCHEMA = "gamebuddy-desktop-resource-profile/v1";
export const ROLE_BUCKETS = Object.freeze(["tauri", "webview2", "host", "voice_gateway", "other"]);
export const IDLE_CPU_WARN_PCT_DEFAULT = 15;
export const IDLE_SECONDS_DEFAULT = 10;
export const SAMPLE_INTERVAL_MS_DEFAULT = 500;
const SAMPLE_INTERVAL_MS_MIN = 100;
const COLD_START_TIMEOUT_MS = 60_000;
const PROCESS_TABLE_TIMEOUT_MS = 30_000;
const READY_PROBE_TIMEOUT_MS = 2_000;
const BYTES_PER_MIB = 1024 * 1024;

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = resolve(dirname(SCRIPT_PATH), "..", "..", "..");
export const DEFAULT_EXE = resolve(
  REPOSITORY_ROOT,
  "desktop-tauri",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-desktop.exe",
);

export const USAGE = [
  "usage: node tools/live-run/desktop/measure-desktop-resources.mjs [--exe <path>] [--launch-url <url>] [--ready-url <url>]",
  "       [--idle-seconds <n>] [--sample-interval-ms <n>] [--idle-cpu-warn-pct <n>] [--pid <n>] [--out <path>] [--help]",
  `  --exe <path>                desktop executable to launch (default: ${DEFAULT_EXE})`,
  "  --launch-url <url>          forwarded as --launch-url to the desktop executable (http/https)",
  "  --ready-url <url>           optional readiness URL; cold start also requires HTTP 200 from this URL",
  `  --idle-seconds <n>          idle sampling window in seconds, validated > 0 (default: ${IDLE_SECONDS_DEFAULT})`,
  `  --sample-interval-ms <n>    integer sampling interval in ms, validated >= ${SAMPLE_INTERVAL_MS_MIN} (default: ${SAMPLE_INTERVAL_MS_DEFAULT})`,
  `  --idle-cpu-warn-pct <n>     single-core idle CPU% threshold that sets idleCpuSpike (default: ${IDLE_CPU_WARN_PCT_DEFAULT})`,
  "  --pid <n>                   attach mode: measure the existing process tree without launching or killing it",
  "  --out <path>                optional path for the JSON report",
  "  --help                      print this usage and exit 0",
  "exit codes: 0 valid measurement report or help, 1 invalid args, missing executable, launch failure, or measurement failure",
].join("\n");

const PROCESS_TABLE_COMMAND = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$processes = @{}",
  "Get-Process | ForEach-Object { $processes[[int]$_.Id] = $_ }",
  "$rows = @(Get-CimInstance Win32_Process | ForEach-Object {",
  "  $p = $processes[[int]$_.ProcessId]",
  "  [pscustomobject]@{",
  "    pid = [int]$_.ProcessId",
  "    ppid = [int]$_.ParentProcessId",
  "    name = [string]$_.Name",
  "    commandLine = [string]$_.CommandLine",
  "    workingSetBytes = $(if ($p) { [int64]$p.WorkingSet64 } else { [int64]0 })",
  "    privateBytes = $(if ($p) { [int64]$p.PrivateMemorySize64 } else { [int64]0 })",
  "    cpuMs = $(if ($p -and $null -ne $p.CPU) { [double]$p.CPU * 1000.0 } else { $null })",
  "    threadCount = $(if ($p) { [int]$p.Threads.Count } else { $null })",
  "    creationDate = $(if ($_.CreationDate) { ([datetime]$_.CreationDate).ToUniversalTime().ToString('o') } else { $null })",
  "  }",
  "})",
  "ConvertTo-Json -InputObject @($rows) -Compress -Depth 3",
].join("\n");

function measurementError(code, detail) {
  const error = new Error(detail);
  error.code = code;
  return error;
}

function writeStructuredError(code, detail) {
  process.stderr.write(`${JSON.stringify({ schema: SCHEMA, ok: false, error: { code, detail: String(detail) } })}\n`);
}

function isRegularFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function validateHttpUrl(value, flag) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`invalid_url:${flag}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`invalid_url:${flag}`);
  }
  return value;
}

export function parseCliArgs(argv) {
  const options = {
    help: false,
    exe: DEFAULT_EXE,
    launchUrl: null,
    readyUrl: null,
    idleSeconds: IDLE_SECONDS_DEFAULT,
    sampleIntervalMs: SAMPLE_INTERVAL_MS_DEFAULT,
    pid: null,
    out: null,
    idleCpuWarnPct: IDLE_CPU_WARN_PCT_DEFAULT,
  };
  const input = Array.isArray(argv) ? argv : [];
  const readValue = (index, flag) => {
    const value = input[index + 1];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`missing_value:${flag}`);
    }
    return value;
  };
  for (let index = 0; index < input.length; index += 1) {
    const argument = input[index];
    if (argument === "--help" || argument === "-h") {
      return { ...options, help: true };
    }
    if (argument === "--exe") {
      options.exe = readValue(index, argument).trim();
      index += 1;
      continue;
    }
    if (argument === "--launch-url") {
      options.launchUrl = validateHttpUrl(readValue(index, argument), argument);
      index += 1;
      continue;
    }
    if (argument === "--ready-url") {
      options.readyUrl = validateHttpUrl(readValue(index, argument), argument);
      index += 1;
      continue;
    }
    if (argument === "--idle-seconds") {
      const raw = readValue(index, argument);
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`invalid_number:${argument}`);
      }
      options.idleSeconds = value;
      index += 1;
      continue;
    }
    if (argument === "--sample-interval-ms") {
      const raw = readValue(index, argument);
      const value = Number(raw);
      if (!Number.isFinite(value) || !Number.isInteger(value) || value < SAMPLE_INTERVAL_MS_MIN) {
        throw new Error(`invalid_number:${argument}`);
      }
      options.sampleIntervalMs = value;
      index += 1;
      continue;
    }
    if (argument === "--idle-cpu-warn-pct") {
      const raw = readValue(index, argument);
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`invalid_number:${argument}`);
      }
      options.idleCpuWarnPct = value;
      index += 1;
      continue;
    }
    if (argument === "--pid") {
      const raw = readValue(index, argument);
      const value = Number(raw);
      if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
        throw new Error(`invalid_number:${argument}`);
      }
      options.pid = value;
      index += 1;
      continue;
    }
    if (argument === "--out") {
      options.out = readValue(index, argument).trim();
      index += 1;
      continue;
    }
    throw new Error(`unknown_argument:${argument}`);
  }
  if (options.pid !== null && options.launchUrl !== null) {
    throw new Error("conflicting_arguments:--pid+--launch-url");
  }
  return options;
}

export function classifyProcessRole(processInfo) {
  const name = String(processInfo?.name ?? "")
    .trim()
    .toLowerCase();
  const baseName = name.split(/[\\/]/u).pop() ?? "";
  const stem = baseName.replace(/\.exe$/u, "");
  const commandLine = String(processInfo?.commandLine ?? "");
  if (stem === "gamebuddy-desktop") return "tauri";
  if (stem === "msedgewebview2") return "webview2";
  if (stem === "gamebuddy-win-helper") {
    return /\bvoice-capture\b/iu.test(commandLine) ? "voice_gateway" : "other";
  }
  if (stem === "powershell" || stem === "pwsh") {
    return /voice|gateway|windows-wavein/iu.test(commandLine) ? "voice_gateway" : "other";
  }
  if (stem === "node") {
    const hostSignal =
      /desktop-host-entry|gamebuddy-host|(?:^|[\\/\s"'])host(?:[\\/\s."']|$)|(?:^|[\\/\s"'])bootstrap(?:[\\/\s."']|$)/iu.test(
        commandLine,
      );
    const voiceSignal =
      /voice[-_ ]?gateway|windows-wavein|voice[-_ ]?owner[-_ ]?watch|(?:^|[\\/\s"'])voice(?:[\\/\s."']|$)/iu.test(
        commandLine,
      );
    if (voiceSignal && !hostSignal) return "voice_gateway";
    if (hostSignal && !voiceSignal) return "host";
    return "other";
  }
  return "other";
}

export function buildProcessTree(processes, rootPid) {
  const rows = Array.isArray(processes) ? processes : [];
  const targetPid = Number(rootPid);
  if (!Number.isFinite(targetPid)) return [];
  const root = rows.find((row) => row && Number(row.pid) === targetPid);
  if (!root) return [];
  const childrenByParent = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const pid = Number(row.pid);
    const ppid = Number(row.ppid);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    if (pid === targetPid) continue;
    const list = childrenByParent.get(ppid);
    if (list === undefined) childrenByParent.set(ppid, [row]);
    else list.push(row);
  }
  const seen = new Set([targetPid]);
  const result = [root];
  let frontier = [root];
  while (frontier.length > 0) {
    const next = [];
    for (const parent of frontier) {
      const children = (childrenByParent.get(Number(parent.pid)) ?? [])
        .slice()
        .sort((left, right) => Number(left.pid) - Number(right.pid));
      for (const child of children) {
        const pid = Number(child.pid);
        if (seen.has(pid)) continue;
        seen.add(pid);
        result.push(child);
        next.push(child);
      }
    }
    frontier = next;
  }
  return result;
}

function resolveRole(row) {
  if (typeof row.role === "string" && ROLE_BUCKETS.includes(row.role)) return row.role;
  return classifyProcessRole(row);
}

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function roundMetric(value) {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function emptyMetricTriple() {
  return { peak: null, mean: null, final: null };
}

function seriesTriple(series) {
  if (series.length === 0) return emptyMetricTriple();
  let peak = Number.NEGATIVE_INFINITY;
  let total = 0;
  for (const value of series) {
    if (value > peak) peak = value;
    total += value;
  }
  return {
    peak: roundMetric(peak),
    mean: roundMetric(total / series.length),
    final: roundMetric(series[series.length - 1]),
  };
}

function processMapForBucket(sample, bucket) {
  const map = new Map();
  for (const row of sample.processes) {
    if (bucket !== "total" && resolveRole(row) !== bucket) continue;
    const pid = Number(row.pid);
    if (!Number.isFinite(pid)) continue;
    const key = `${pid}:${row.creationDate ?? ""}`;
    if (!map.has(key)) map.set(key, row);
  }
  return map;
}

function inactiveIdleCpu(idleSampleCount) {
  return {
    measured: false,
    singleCorePct: null,
    logicalCorePct: null,
    deltaCpuMs: null,
    deltaWallMs: null,
    sampleCount: idleSampleCount,
    intervals: 0,
    counterResets: 0,
  };
}

function computeIdleCpu(bucket, idleSamples, logicalCoreCount, totalIdleWallMs, observedInIdle) {
  const base = inactiveIdleCpu(idleSamples.length);
  if (idleSamples.length < 2 || totalIdleWallMs <= 0 || !observedInIdle) return base;
  let deltaCpuMs = 0;
  let counterResets = 0;
  let intervals = 0;
  for (let index = 1; index < idleSamples.length; index += 1) {
    const previous = idleSamples[index - 1];
    const current = idleSamples[index];
    const wallMs = current.atMs - previous.atMs;
    if (!Number.isFinite(wallMs) || wallMs <= 0) continue;
    intervals += 1;
    const previousMap = processMapForBucket(previous, bucket);
    const currentMap = processMapForBucket(current, bucket);
    for (const [key, currentRow] of currentMap) {
      const currentCpu = finiteOrNull(currentRow.cpuMs);
      if (currentCpu === null) continue;
      const previousRow = previousMap.get(key);
      if (previousRow === undefined) {
        if (currentCpu > 0) deltaCpuMs += currentCpu;
        continue;
      }
      const previousCpu = finiteOrNull(previousRow.cpuMs);
      if (previousCpu === null) continue;
      if (currentCpu < previousCpu - 1e-9) {
        counterResets += 1;
        continue;
      }
      deltaCpuMs += Math.max(0, currentCpu - previousCpu);
    }
  }
  if (intervals === 0) {
    return { ...base, sampleCount: idleSamples.length, intervals: 0, counterResets };
  }
  const singleCorePct = (deltaCpuMs / totalIdleWallMs) * 100;
  return {
    measured: true,
    singleCorePct: roundMetric(singleCorePct),
    logicalCorePct: roundMetric(singleCorePct / logicalCoreCount),
    deltaCpuMs: roundMetric(deltaCpuMs),
    deltaWallMs: roundMetric(totalIdleWallMs),
    sampleCount: idleSamples.length,
    intervals,
    counterResets,
  };
}

export function summarizeSamples(samples, options = {}) {
  const rawSamples = Array.isArray(samples) ? samples : [];
  const normalizedSamples = rawSamples
    .filter((sample) => sample && typeof sample === "object" && Array.isArray(sample.processes))
    .map((sample) => ({
      atMs: Number(sample.atMs),
      phase: typeof sample.phase === "string" ? sample.phase : "idle",
      processes: sample.processes.filter((row) => row && typeof row === "object"),
    }));
  const idleSamples = normalizedSamples.filter((sample) => sample.phase !== "cold_start");
  const logicalCoreCount =
    Number.isInteger(options.logicalCoreCount) && options.logicalCoreCount > 0
      ? options.logicalCoreCount
      : Math.max(1, os.cpus().length || 1);
  const idleCpuWarnPct =
    Number.isFinite(options.idleCpuWarnPct) && options.idleCpuWarnPct >= 0
      ? options.idleCpuWarnPct
      : IDLE_CPU_WARN_PCT_DEFAULT;
  const bucketNames = [...ROLE_BUCKETS, "total"];
  const seriesByBucket = new Map(bucketNames.map((bucket) => [bucket, []]));
  for (const sample of normalizedSamples) {
    const accumulators = Object.fromEntries(
      bucketNames.map((bucket) => [bucket, { processCount: 0, threadCount: 0, workingSetBytes: 0, privateBytes: 0 }]),
    );
    for (const row of sample.processes) {
      const role = resolveRole(row);
      const contribution = {
        threadCount: finiteNonNegative(row.threadCount),
        workingSetBytes: finiteNonNegative(row.workingSetBytes),
        privateBytes: finiteNonNegative(row.privateBytes),
      };
      for (const bucket of [role, "total"]) {
        const accumulator = accumulators[bucket];
        if (accumulator === undefined) continue;
        accumulator.processCount += 1;
        accumulator.threadCount += contribution.threadCount;
        accumulator.workingSetBytes += contribution.workingSetBytes;
        accumulator.privateBytes += contribution.privateBytes;
      }
    }
    for (const bucket of bucketNames) seriesByBucket.get(bucket).push(accumulators[bucket]);
  }
  let totalIdleWallMs = 0;
  for (let index = 1; index < idleSamples.length; index += 1) {
    const wallMs = idleSamples[index].atMs - idleSamples[index - 1].atMs;
    if (Number.isFinite(wallMs) && wallMs > 0) totalIdleWallMs += wallMs;
  }
  const notMeasured = [];
  if (normalizedSamples.length === 0) {
    notMeasured.push({
      id: "samples.empty",
      reason: "no process-tree samples were examined; desktop resource usage is not measured",
    });
  }
  const buckets = {};
  for (const bucket of bucketNames) {
    const series = seriesByBucket.get(bucket);
    const observed = series.some((entry) => entry.processCount > 0);
    const observedInIdle = idleSamples.some((sample) =>
      sample.processes.some((row) => bucket === "total" || resolveRole(row) === bucket),
    );
    if (!observed) {
      if (normalizedSamples.length > 0) {
        notMeasured.push({
          id: `bucket.${bucket}.absent`,
          reason: `bucket ${bucket} had 0 processes in all ${normalizedSamples.length} examined samples; memory, thread and CPU metrics for this bucket are not measured`,
        });
      }
      buckets[bucket] = {
        observed: false,
        processCount: emptyMetricTriple(),
        threadCount: emptyMetricTriple(),
        workingSetMiB: emptyMetricTriple(),
        privateMiB: emptyMetricTriple(),
        idleCpu: inactiveIdleCpu(idleSamples.length),
      };
      continue;
    }
    buckets[bucket] = {
      observed: true,
      processCount: seriesTriple(series.map((entry) => entry.processCount)),
      threadCount: seriesTriple(series.map((entry) => entry.threadCount)),
      workingSetMiB: seriesTriple(series.map((entry) => entry.workingSetBytes / BYTES_PER_MIB)),
      privateMiB: seriesTriple(series.map((entry) => entry.privateBytes / BYTES_PER_MIB)),
      idleCpu: computeIdleCpu(bucket, idleSamples, logicalCoreCount, totalIdleWallMs, observedInIdle),
    };
    if (idleSamples.length >= 2 && totalIdleWallMs > 0 && !observedInIdle && normalizedSamples.length > 0) {
      notMeasured.push({
        id: `idleCpu.bucket.${bucket}.not_observed_in_idle`,
        reason: `bucket ${bucket} was not present in the ${idleSamples.length} idle-window samples; its idle CPU is not measured`,
      });
    }
  }
  if (normalizedSamples.length > 0) {
    if (idleSamples.length < 2) {
      notMeasured.push({
        id: "idleCpu.insufficient_samples",
        reason: `idle CPU requires at least 2 idle-window samples; examined ${idleSamples.length}`,
      });
    } else if (totalIdleWallMs <= 0) {
      notMeasured.push({
        id: "idleCpu.nonpositive_wall_delta",
        reason: `idle CPU requires positive wall-clock deltas between samples; summed deltaWallMs=${totalIdleWallMs}`,
      });
    }
  }
  const totalCpu = buckets.total.idleCpu;
  const idleCpuSpike = totalCpu.measured === true && totalCpu.singleCorePct > idleCpuWarnPct;
  return {
    examined: normalizedSamples.length,
    idleSamplesExamined: idleSamples.length,
    logicalCoreCount,
    idleCpuWarnPct,
    idleCpuSpike,
    buckets,
    notMeasured,
  };
}

function describeMetricTuple(metric) {
  if (!metric || metric.peak === null || metric.peak === undefined) return "not measured";
  return `${metric.peak}/${metric.mean}/${metric.final}`;
}

function describeBucket(stats) {
  if (!stats || stats.observed !== true || stats.processCount.peak === null) return "not measured";
  const cpu = stats.idleCpu?.measured
    ? `${stats.idleCpu.singleCorePct}% single-core / ${stats.idleCpu.logicalCorePct}% logical-core (resets=${stats.idleCpu.counterResets})`
    : "not measured";
  return [
    `processes(peak/mean/final)=${describeMetricTuple(stats.processCount)}`,
    `threads=${describeMetricTuple(stats.threadCount)}`,
    `workingSetMiB=${describeMetricTuple(stats.workingSetMiB)}`,
    `privateMiB=${describeMetricTuple(stats.privateMiB)}`,
    `idleCpu=${cpu}`,
  ].join(" ");
}

export function formatSummaryText(report) {
  const buckets = report?.buckets ?? {};
  const totalCpu = buckets.total?.idleCpu;
  const threshold = report?.idleCpuWarnPct ?? report?.options?.idleCpuWarnPct ?? IDLE_CPU_WARN_PCT_DEFAULT;
  const lines = [];
  lines.push(`schema: ${report?.schema ?? SCHEMA}`);
  lines.push(`mode: ${report?.mode ?? "unknown"} rootPid: ${report?.rootPid ?? "unknown"}`);
  lines.push(`examined ${report?.examined ?? 0} samples`);
  const coldStart =
    report?.coldStartMs === null || report?.coldStartMs === undefined ? "not measured" : `${report.coldStartMs} ms`;
  lines.push(`coldStartMs: ${coldStart}`);
  const totalCpuText = totalCpu?.measured
    ? `${totalCpu.singleCorePct}% single-core / ${totalCpu.logicalCorePct}% logical-core`
    : "not measured";
  lines.push(
    `idleCpuSpike: ${report?.idleCpuSpike === true} (threshold ${threshold}% single-core; total ${totalCpuText})`,
  );
  lines.push("buckets:");
  for (const bucket of [...ROLE_BUCKETS, "total"]) {
    lines.push(`  ${bucket}: ${describeBucket(buckets[bucket])}`);
  }
  lines.push("notMeasured:");
  const notMeasured = Array.isArray(report?.notMeasured) ? report.notMeasured : [];
  if (notMeasured.length === 0) {
    lines.push("  (none)");
  } else {
    for (const entry of notMeasured) {
      lines.push(`  - ${entry?.id ?? "unknown"}: ${entry?.reason ?? ""}`);
    }
  }
  return lines.join("\n");
}

function normalizeProcessRow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pid = Number(raw.pid);
  const ppid = Number(raw.ppid);
  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null;
  const toNumberOrNull = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  return {
    pid: Math.trunc(pid),
    ppid: Math.trunc(ppid),
    name: String(raw.name ?? ""),
    commandLine: String(raw.commandLine ?? ""),
    workingSetBytes: toNumberOrNull(raw.workingSetBytes) ?? 0,
    privateBytes: toNumberOrNull(raw.privateBytes) ?? 0,
    cpuMs: toNumberOrNull(raw.cpuMs),
    threadCount: toNumberOrNull(raw.threadCount),
    creationDate:
      typeof raw.creationDate === "string"
        ? raw.creationDate
        : raw.creationDate === null || raw.creationDate === undefined
          ? null
          : String(raw.creationDate),
  };
}

function parseProcessTableOutput(stdout) {
  const text = String(stdout ?? "").trim();
  if (text.length === 0) return [];
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
  return list.map(normalizeProcessRow).filter((row) => row !== null);
}

function sampleProcessTable() {
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", PROCESS_TABLE_COMMAND], {
    encoding: "utf8",
    windowsHide: true,
    timeout: PROCESS_TABLE_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    return { ok: false, reason: `powershell_spawn_failed:${result.error.code ?? result.error.message}` };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `powershell_exit_${result.status}:${String(result.stderr ?? "")
        .trim()
        .slice(0, 300)}`,
    };
  }
  try {
    return { ok: true, rows: parseProcessTableOutput(result.stdout) };
  } catch (error) {
    return { ok: false, reason: `powershell_invalid_json:${error instanceof Error ? error.message : String(error)}` };
  }
}

function takeTreeSample(rootPid) {
  const table = sampleProcessTable();
  if (!table.ok) throw measurementError("process_table_unavailable", table.reason);
  const atMs = Date.now();
  const tree = buildProcessTree(table.rows, rootPid).map((row) => ({
    ...row,
    role: classifyProcessRole(row),
  }));
  return { atMs, processes: tree };
}

function probeReadyUrl(url) {
  return new Promise((resolvePromise) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolvePromise(false);
      return;
    }
    const client = parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
    if (client === null) {
      resolvePromise(false);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    };
    const request = client.get(parsed, { timeout: READY_PROBE_TIMEOUT_MS }, (response) => {
      response.resume();
      finish(response.statusCode === 200);
    });
    request.on("timeout", () => {
      request.destroy();
      finish(false);
    });
    request.on("error", () => finish(false));
  });
}

function terminateSpawnedTree(rootPid, expectedCreationDate) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    return { killed: false, reason: "invalid_pid" };
  }
  if (process.platform !== "win32") {
    try {
      process.kill(rootPid, "SIGKILL");
      return { killed: true, reason: "killed" };
    } catch (error) {
      return { killed: false, reason: error?.code === "ESRCH" ? "already_exited" : "kill_failed" };
    }
  }
  if (expectedCreationDate) {
    const current = sampleProcessTable();
    if (current.ok) {
      const row = current.rows.find((entry) => entry.pid === rootPid);
      if (!row) return { killed: false, reason: "already_exited" };
      if (row.creationDate && row.creationDate !== expectedCreationDate) {
        return { killed: false, reason: "pid_reused" };
      }
    }
  }
  const result = spawnSync("taskkill", ["/PID", String(rootPid), "/T", "/F"], {
    windowsHide: true,
    stdio: "ignore",
  });
  if (result.error) {
    return { killed: false, reason: `taskkill_spawn_failed:${result.error.code ?? result.error.message}` };
  }
  if (result.status === 0) return { killed: true, reason: "killed" };
  if (result.status === 128) return { killed: false, reason: "already_exited" };
  return { killed: false, reason: `taskkill_exit_${result.status}` };
}

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolvePromise(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolvePromise(true);
    };
    child.once("exit", onExit);
    if (child.exitCode !== null || child.signalCode !== null) {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolvePromise(true);
    }
  });
}

async function cleanupSpawnedLaunch(launch) {
  if (!launch) return { ok: true, reason: "none" };
  const result = terminateSpawnedTree(launch.rootPid, launch.creationDate);
  if (result.reason === "already_exited" || result.reason === "pid_reused") {
    return { ok: true, reason: result.reason };
  }
  if (result.killed) {
    const exited = await waitForChildExit(launch.child, 5_000);
    if (exited) return { ok: true, reason: result.reason };
    launch.child.kill("SIGKILL");
    const secondExit = await waitForChildExit(launch.child, 2_000);
    return secondExit
      ? { ok: true, reason: `${result.reason}_child_kill_fallback` }
      : { ok: false, reason: "spawned_root_did_not_exit" };
  }
  launch.child.kill("SIGKILL");
  const exited = await waitForChildExit(launch.child, 3_000);
  return exited ? { ok: true, reason: `child_kill_fallback:${result.reason}` } : { ok: false, reason: result.reason };
}

async function launchDesktopApp(exePath, launchUrl) {
  const args = launchUrl ? ["--launch-url", launchUrl] : [];
  const child = spawn(exePath, args, { stdio: "ignore", windowsHide: false, detached: false });
  await new Promise((resolvePromise, rejectPromise) => {
    const onSpawn = () => {
      child.removeListener("error", onError);
      resolvePromise();
    };
    const onError = (error) => {
      child.removeListener("spawn", onSpawn);
      rejectPromise(measurementError("launch_failed", `failed to launch ${exePath}: ${error.code ?? error.message}`));
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
  const launch = {
    child,
    rootPid: child.pid,
    creationDate: null,
    exited: false,
    exitCode: null,
    signal: null,
  };
  child.on("exit", (code, signal) => {
    launch.exited = true;
    launch.exitCode = code;
    launch.signal = signal;
  });
  if (!Number.isSafeInteger(launch.rootPid) || launch.rootPid <= 0) {
    throw measurementError("launch_failed", `spawned process reported invalid pid: ${String(launch.rootPid)}`);
  }
  return launch;
}

function directExecution() {
  const entry = process.argv[1];
  if (typeof entry !== "string" || entry.length === 0) return false;
  const normalize = (path) => {
    const resolvedPath = resolve(path);
    return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
  };
  return normalize(entry) === normalize(SCRIPT_PATH);
}

async function main(argv) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    writeStructuredError("invalid_arguments", error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const attachMode = options.pid !== null;
  let exePath = null;
  if (!attachMode) {
    exePath = resolve(options.exe);
    if (!isRegularFile(exePath)) {
      writeStructuredError("exe_missing", `--exe not found or not a regular file: ${exePath}`);
      return 1;
    }
  }
  if (process.platform !== "win32") {
    writeStructuredError("windows_required", "desktop resource measurement uses Windows PowerShell process sampling");
    return 1;
  }
  let activeLaunch = null;
  let aborted = false;
  const abort = (signal) => {
    if (aborted) return;
    aborted = true;
    if (activeLaunch) {
      terminateSpawnedTree(activeLaunch.rootPid, activeLaunch.creationDate);
      activeLaunch.child.kill("SIGKILL");
      activeLaunch = null;
    }
    writeStructuredError(`interrupted_${signal.toLowerCase()}`, `measurement aborted by ${signal}`);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  const onSigint = () => abort("SIGINT");
  const onSigterm = () => abort("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  try {
    let rootPid = options.pid;
    let launchStartedAtMs = Date.now();
    if (!attachMode) {
      launchStartedAtMs = Date.now();
      activeLaunch = await launchDesktopApp(exePath, options.launchUrl);
      rootPid = activeLaunch.rootPid;
    }
    const samples = [];
    let coldStartMs = null;
    let readyReached = options.readyUrl ? false : null;
    let readyAtMs = null;
    if (!attachMode) {
      const deadlineMs = launchStartedAtMs + COLD_START_TIMEOUT_MS;
      while (true) {
        if (activeLaunch.exited) {
          throw measurementError(
            "launched_process_exited",
            `desktop process exited before cold start completed (code=${String(activeLaunch.exitCode)}, signal=${String(activeLaunch.signal)})`,
          );
        }
        const cycleStartedAt = Date.now();
        const sample = takeTreeSample(rootPid);
        sample.phase = "cold_start";
        samples.push(sample);
        const rootRow = sample.processes.find((row) => row.pid === rootPid);
        if (rootRow?.creationDate && !activeLaunch.creationDate) {
          activeLaunch.creationDate = rootRow.creationDate;
        }
        if (activeLaunch.exited) {
          throw measurementError(
            "launched_process_exited",
            `desktop process exited during cold start (code=${String(activeLaunch.exitCode)}, signal=${String(activeLaunch.signal)})`,
          );
        }
        const roles = new Set(sample.processes.map((row) => row.role));
        const treeReady = roles.has("tauri") && roles.has("webview2");
        if (treeReady && options.readyUrl) {
          const ready = await probeReadyUrl(options.readyUrl);
          readyReached = ready;
          if (ready) readyAtMs = Date.now();
        }
        if (treeReady && (!options.readyUrl || readyReached)) {
          coldStartMs = sample.atMs - launchStartedAtMs;
          break;
        }
        if (Date.now() >= deadlineMs) {
          const missing = [!roles.has("tauri") ? "tauri" : null, !roles.has("webview2") ? "webview2" : null].filter(
            Boolean,
          );
          throw measurementError(
            "cold_start_timeout",
            `cold start not observed within ${COLD_START_TIMEOUT_MS} ms; missingRoles=[${missing.join(",")}] readyUrl=${String(options.readyUrl)} readyReached=${String(readyReached)}`,
          );
        }
        const queryDuration = Date.now() - cycleStartedAt;
        await sleep(Math.max(0, options.sampleIntervalMs - queryDuration));
      }
    }
    const idleWindowMs = options.idleSeconds * 1000;
    const idleStartMs = Date.now();
    let idleSampleCount = 0;
    while (true) {
      const cycleStartedAt = Date.now();
      if (!attachMode && activeLaunch.exited) {
        throw measurementError(
          "launched_process_exited",
          `desktop process exited during idle sampling (code=${String(activeLaunch.exitCode)}, signal=${String(activeLaunch.signal)})`,
        );
      }
      const sample = takeTreeSample(rootPid);
      sample.phase = "idle";
      samples.push(sample);
      idleSampleCount += 1;
      const rootPresent = sample.processes.some((row) => row.pid === rootPid);
      if (!rootPresent) {
        if (attachMode) {
          throw measurementError(
            "attach_pid_not_found",
            `attach pid ${rootPid} was not present in the process tree at ${sample.atMs}`,
          );
        }
        if (activeLaunch.exited) {
          throw measurementError(
            "launched_process_exited",
            `desktop process exited during idle sampling (code=${String(activeLaunch.exitCode)}, signal=${String(activeLaunch.signal)})`,
          );
        }
        throw measurementError(
          "launched_root_pid_not_observed",
          `launched root pid ${rootPid} was not present in the process tree at ${sample.atMs}`,
        );
      }
      const now = Date.now();
      const elapsed = now - idleStartMs;
      if (elapsed >= idleWindowMs) break;
      const queryDuration = now - cycleStartedAt;
      const remainingWindow = idleWindowMs - elapsed;
      await sleep(Math.max(0, Math.min(options.sampleIntervalMs - queryDuration, remainingWindow)));
    }
    if (idleSampleCount < 2) {
      if (!attachMode && activeLaunch.exited) {
        throw measurementError("launched_process_exited", "desktop process exited before second idle sample");
      }
      const extra = takeTreeSample(rootPid);
      extra.phase = "idle";
      samples.push(extra);
      if (!extra.processes.some((row) => row.pid === rootPid)) {
        throw measurementError(
          attachMode ? "attach_pid_not_found" : "launched_root_pid_not_observed",
          `root pid ${rootPid} was not present in the second idle sample at ${extra.atMs}`,
        );
      }
    }
    if (!attachMode && activeLaunch) {
      const cleanup = await cleanupSpawnedLaunch(activeLaunch);
      activeLaunch = null;
      if (!cleanup.ok) {
        throw measurementError("spawned_cleanup_failed", `failed to clean up spawned desktop tree: ${cleanup.reason}`);
      }
    }
    const summary = summarizeSamples(samples, {
      idleCpuWarnPct: options.idleCpuWarnPct,
      logicalCoreCount: Math.max(1, os.cpus().length || 1),
    });
    const notMeasured = [...summary.notMeasured];
    if (attachMode) {
      notMeasured.unshift({
        id: "coldStartMs",
        reason: `attach mode (--pid ${options.pid}) measured an existing process tree without launching it; cold start from launch is not measured`,
      });
    }
    const report = {
      schema: SCHEMA,
      generatedAt: new Date().toISOString(),
      mode: attachMode ? "attach" : "launch",
      rootPid,
      options: {
        exe: attachMode ? null : exePath,
        launchUrl: options.launchUrl,
        readyUrl: options.readyUrl,
        idleSeconds: options.idleSeconds,
        sampleIntervalMs: options.sampleIntervalMs,
        idleCpuWarnPct: options.idleCpuWarnPct,
        attachPid: options.pid,
      },
      examined: summary.examined,
      idleSamplesExamined: summary.idleSamplesExamined,
      coldStartMs,
      readyUrl:
        options.readyUrl === null ? null : { url: options.readyUrl, reached: readyReached, reachedAtMs: readyAtMs },
      logicalCoreCount: summary.logicalCoreCount,
      idleCpuWarnPct: summary.idleCpuWarnPct,
      idleCpuSpike: summary.idleCpuSpike,
      buckets: summary.buckets,
      notMeasured,
    };
    if (options.out !== null) {
      const outPath = resolve(options.out);
      try {
        await mkdir(dirname(outPath), { recursive: true });
        await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      } catch (error) {
        writeStructuredError(
          "report_write_failed",
          `failed to write report to ${outPath}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
      }
    }
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (options.out !== null || process.stderr.isTTY) {
      process.stderr.write(`${formatSummaryText(report)}\n`);
    }
    return 0;
  } catch (error) {
    writeStructuredError(error?.code ?? "measurement_failed", error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    if (activeLaunch) {
      await cleanupSpawnedLaunch(activeLaunch);
      activeLaunch = null;
    }
  }
}

if (directExecution()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      writeStructuredError("unexpected_error", error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
