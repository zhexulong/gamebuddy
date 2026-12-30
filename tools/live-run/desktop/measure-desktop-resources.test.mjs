import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_EXE,
  IDLE_CPU_WARN_PCT_DEFAULT,
  ROLE_BUCKETS,
  SCHEMA,
  buildProcessTree,
  classifyProcessRole,
  formatSummaryText,
  parseCliArgs,
  summarizeSamples,
} from "./measure-desktop-resources.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./measure-desktop-resources.mjs", import.meta.url));
const MIB = 1024 * 1024;

function proc({
  pid,
  ppid = 1,
  name = "",
  commandLine = "",
  role,
  workingSetBytes = 0,
  privateBytes = 0,
  cpuMs = 0,
  threadCount = 0,
  creationDate = "2026-01-01T00:00:00.0000000Z",
}) {
  const row = {
    pid,
    ppid,
    name,
    commandLine,
    workingSetBytes,
    privateBytes,
    cpuMs,
    threadCount,
    creationDate,
  };
  if (role !== undefined) row.role = role;
  return row;
}

function sample(atMs, processes, phase = "idle") {
  return { atMs, phase, processes };
}

function findNotMeasured(result, id) {
  return result.notMeasured.find((entry) => entry.id === id);
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
}

test("parseCliArgs returns the documented defaults", () => {
  const options = parseCliArgs([]);
  assert.equal(options.help, false);
  assert.equal(
    options.exe,
    DEFAULT_EXE,
    "default --exe must point at the release desktop executable under the repository root",
  );
  assert.match(
    options.exe,
    /desktop-tauri[\\/]target[\\/]x86_64-pc-windows-msvc[\\/]release[\\/]gamebuddy-desktop\.exe$/u,
  );
  assert.equal(options.launchUrl, null);
  assert.equal(options.readyUrl, null);
  assert.equal(options.idleSeconds, 10);
  assert.equal(options.sampleIntervalMs, 500);
  assert.equal(options.idleCpuWarnPct, IDLE_CPU_WARN_PCT_DEFAULT);
  assert.equal(options.pid, null);
  assert.equal(options.out, null);
});

test("parseCliArgs accepts all launch flags and normalizes values", () => {
  const options = parseCliArgs([
    "--exe",
    "C:\\tools\\gamebuddy-desktop.exe",
    "--launch-url",
    "http://127.0.0.1:41234/launch?token=abc",
    "--ready-url",
    "http://127.0.0.1:41234/health",
    "--idle-seconds",
    "2.5",
    "--sample-interval-ms",
    "250",
    "--idle-cpu-warn-pct",
    "22.5",
    "--out",
    "reports/desktop-profile.json",
  ]);
  assert.equal(options.exe, "C:\\tools\\gamebuddy-desktop.exe");
  assert.equal(options.launchUrl, "http://127.0.0.1:41234/launch?token=abc");
  assert.equal(options.readyUrl, "http://127.0.0.1:41234/health");
  assert.equal(options.idleSeconds, 2.5);
  assert.equal(options.sampleIntervalMs, 250);
  assert.equal(options.idleCpuWarnPct, 22.5);
  assert.equal(options.out, "reports/desktop-profile.json");
  assert.equal(options.pid, null);
});

test("parseCliArgs accepts attach mode and the 100ms sample interval boundary", () => {
  const options = parseCliArgs(["--pid", "4321", "--sample-interval-ms", "100"]);
  assert.equal(options.pid, 4321);
  assert.equal(options.sampleIntervalMs, 100);
  assert.equal(options.launchUrl, null);
});

test("parseCliArgs handles --help and -h", () => {
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.equal(parseCliArgs(["-h"]).help, true);
  assert.equal(parseCliArgs(["--help", "--not-a-real-flag"]).help, true);
});

test("parseCliArgs rejects invalid, missing, and conflicting arguments", () => {
  const invalidCases = [
    [["--unknown"], /unknown_argument:--unknown/u],
    [["--exe"], /missing_value:--exe/u],
    [["--out"], /missing_value:--out/u],
    [["--idle-seconds", "0"], /invalid_number:--idle-seconds/u],
    [["--idle-seconds", "-1"], /invalid_number:--idle-seconds/u],
    [["--idle-seconds", "abc"], /invalid_number:--idle-seconds/u],
    [["--idle-seconds", "Infinity"], /invalid_number:--idle-seconds/u],
    [["--sample-interval-ms", "99"], /invalid_number:--sample-interval-ms/u],
    [["--sample-interval-ms", "100.5"], /invalid_number:--sample-interval-ms/u],
    [["--sample-interval-ms", "abc"], /invalid_number:--sample-interval-ms/u],
    [["--sample-interval-ms"], /missing_value:--sample-interval-ms/u],
    [["--idle-cpu-warn-pct", "-1"], /invalid_number:--idle-cpu-warn-pct/u],
    [["--idle-cpu-warn-pct", "abc"], /invalid_number:--idle-cpu-warn-pct/u],
    [["--pid", "0"], /invalid_number:--pid/u],
    [["--pid", "1.5"], /invalid_number:--pid/u],
    [["--pid", "abc"], /invalid_number:--pid/u],
    [["--launch-url", "not-a-url"], /invalid_url:--launch-url/u],
    [["--launch-url", "ftp://example.com/launch"], /invalid_url:--launch-url/u],
    [["--ready-url", "not-a-url"], /invalid_url:--ready-url/u],
    [["--ready-url", "file:///tmp/health"], /invalid_url:--ready-url/u],
    [["--pid", "42", "--launch-url", "http://127.0.0.1:1234/launch"], /conflicting_arguments:--pid\+--launch-url/u],
  ];
  for (const [argv, expected] of invalidCases) {
    assert.throws(() => parseCliArgs(argv), expected, `argv ${JSON.stringify(argv)} must be rejected`);
  }
  assert.equal(parseCliArgs(["--idle-cpu-warn-pct", "0"]).idleCpuWarnPct, 0);
});

test("classifyProcessRole maps every process family into the five buckets", () => {
  assert.deepEqual(ROLE_BUCKETS, ["tauri", "webview2", "host", "voice_gateway", "other"]);
  assert.equal(classifyProcessRole({ name: "gamebuddy-desktop.exe", commandLine: "" }), "tauri");
  assert.equal(
    classifyProcessRole({ name: "GameBuddy-Desktop.EXE", commandLine: "C:\\GameBuddy\\GameBuddy-Desktop.exe" }),
    "tauri",
  );
  assert.equal(
    classifyProcessRole({
      name: "msedgewebview2.exe",
      commandLine:
        '"C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\123\\msedgewebview2.exe" --type=renderer',
    }),
    "webview2",
  );
  assert.equal(
    classifyProcessRole({
      name: "gamebuddy-win-helper.exe",
      commandLine: '"C:\\GameBuddy\\native\\gamebuddy-win-helper.exe" voice-capture --mode resident',
    }),
    "voice_gateway",
  );
  assert.equal(
    classifyProcessRole({
      name: "gamebuddy-win-helper.exe",
      commandLine: '"C:\\GameBuddy\\native\\gamebuddy-win-helper.exe" mutex-broker',
    }),
    "other",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine:
        '"C:\\GameBuddy\\program\\generations\\g-1\\runtime\\node.exe" "C:\\GameBuddy\\program\\generations\\g-1\\bootstrap\\entry\\desktop-host-entry.internal.js"',
    }),
    "host",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine: "node.exe C:\\GameBuddy\\generations\\g-1\\gamebuddy-host\\main.js",
    }),
    "host",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine: "node.exe C:\\repo\\host\\src\\main.ts --port 1",
    }),
    "host",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine:
        '"C:\\GameBuddy\\runtime\\node.exe" --import "C:\\GameBuddy\\voice\\voice-owner-watch-preload.cjs" "C:\\GameBuddy\\generations\\g-1\\voice-gateway\\entry\\voice-gateway-entry.mjs"',
    }),
    "voice_gateway",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine: "node.exe C:\\repo\\tools\\voice\\gateway.mjs",
    }),
    "voice_gateway",
  );
  assert.equal(
    classifyProcessRole({
      name: "powershell.exe",
      commandLine: 'powershell.exe -NoProfile -File "C:\\voice\\windows-wavein.ps1" -Device wavein:1',
    }),
    "voice_gateway",
  );
  assert.equal(
    classifyProcessRole({
      name: "powershell.exe",
      commandLine: "powershell.exe -NoProfile -Command Get-Date",
    }),
    "other",
  );
  assert.equal(classifyProcessRole({ name: "explorer.exe", commandLine: "C:\\Windows\\explorer.exe" }), "other");
  assert.equal(classifyProcessRole({ name: "cmd.exe", commandLine: "cmd.exe /c voice-gateway-entry.mjs" }), "other");
});

test("classifyProcessRole keeps ambiguous node.exe command lines out of claimed buckets", () => {
  assert.equal(classifyProcessRole({ name: "node.exe", commandLine: "" }), "other");
  assert.equal(classifyProcessRole({ name: "node.exe", commandLine: "node.exe" }), "other");
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine: "node.exe C:\\repo\\tools\\live-run\\frontend\\phases\\launch.mjs",
    }),
    "other",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine: "node.exe C:\\repo\\scripts\\bootstrap-demo.mjs",
    }),
    "other",
  );
  assert.equal(
    classifyProcessRole({
      name: "node.exe",
      commandLine:
        'node.exe "C:\\GameBuddy\\generations\\g-1\\bootstrap\\entry\\desktop-host-entry.internal.js" --import "C:\\GameBuddy\\generations\\g-1\\voice-gateway\\entry\\voice-gateway-entry.mjs"',
    }),
    "other",
  );
  assert.equal(classifyProcessRole({ name: "", commandLine: "node.exe desktop-host-entry.internal.js" }), "other");
  assert.equal(classifyProcessRole({ name: "notepad.exe", commandLine: "notepad.exe" }), "other");
});

test("buildProcessTree walks descendants deterministically and ignores orphans and cycles", () => {
  const rows = [
    proc({ pid: 100, ppid: 1 }),
    proc({ pid: 103, ppid: 100 }),
    proc({ pid: 101, ppid: 100 }),
    proc({ pid: 102, ppid: 101 }),
    proc({ pid: 200, ppid: 999 }),
    proc({ pid: 300, ppid: 5 }),
    proc({ pid: 400, ppid: 400 }),
    proc({ pid: 501, ppid: 502 }),
    proc({ pid: 502, ppid: 501 }),
  ];
  assert.deepEqual(
    buildProcessTree(rows, 100).map((row) => row.pid),
    [100, 101, 103, 102],
  );
  assert.deepEqual(
    buildProcessTree(rows, 101).map((row) => row.pid),
    [101, 102],
  );
  assert.deepEqual(buildProcessTree(rows, 9999), []);
  assert.deepEqual(buildProcessTree([], 100), []);
  assert.deepEqual(buildProcessTree(null, 100), []);
});

test("buildProcessTree terminates on self-parent and root-cycle graphs", () => {
  const cyclicRoot = [proc({ pid: 10, ppid: 11 }), proc({ pid: 11, ppid: 10 }), proc({ pid: 12, ppid: 11 })];
  assert.deepEqual(
    buildProcessTree(cyclicRoot, 10).map((row) => row.pid),
    [10, 11, 12],
  );
  const selfParentRoot = [proc({ pid: 20, ppid: 20 }), proc({ pid: 21, ppid: 20 })];
  assert.deepEqual(
    buildProcessTree(selfParentRoot, 20).map((row) => row.pid),
    [20, 21],
  );
  const unreachableCycle = [proc({ pid: 30, ppid: 1 }), proc({ pid: 31, ppid: 32 }), proc({ pid: 32, ppid: 31 })];
  assert.deepEqual(
    buildProcessTree(unreachableCycle, 30).map((row) => row.pid),
    [30],
  );
});

test("summarizeSamples computes peak/mean/final memory, process, and thread stats honestly", () => {
  const samples = [
    sample(
      1000,
      [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 200 * MIB,
          privateBytes: 100 * MIB,
          threadCount: 4,
          cpuMs: 1000,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 500,
        }),
        proc({
          pid: 12,
          ppid: 1,
          role: "host",
          workingSetBytes: 80 * MIB,
          privateBytes: 40 * MIB,
          threadCount: 3,
          cpuMs: 100,
        }),
      ],
      "idle",
    ),
    sample(
      2000,
      [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 300 * MIB,
          privateBytes: 120 * MIB,
          threadCount: 5,
          cpuMs: 1020,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 510,
        }),
        proc({
          pid: 12,
          ppid: 1,
          role: "host",
          workingSetBytes: 80 * MIB,
          privateBytes: 40 * MIB,
          threadCount: 3,
          cpuMs: 110,
        }),
      ],
      "idle",
    ),
  ];
  const result = summarizeSamples(samples, { idleCpuWarnPct: 15, logicalCoreCount: 4 });
  assert.equal(result.examined, 2);
  assert.equal(result.idleSamplesExamined, 2);
  assert.equal(result.logicalCoreCount, 4);
  assert.equal(result.idleCpuSpike, false);
  assert.deepEqual(result.buckets.tauri.processCount, { peak: 1, mean: 1, final: 1 });
  assert.deepEqual(result.buckets.tauri.threadCount, { peak: 5, mean: 4.5, final: 5 });
  assert.deepEqual(result.buckets.tauri.workingSetMiB, { peak: 300, mean: 250, final: 300 });
  assert.deepEqual(result.buckets.tauri.privateMiB, { peak: 120, mean: 110, final: 120 });
  assert.equal(result.buckets.tauri.idleCpu.measured, true);
  assert.equal(result.buckets.tauri.idleCpu.singleCorePct, 2);
  assert.equal(result.buckets.tauri.idleCpu.logicalCorePct, 0.5);
  assert.deepEqual(result.buckets.webview2.workingSetMiB, { peak: 100, mean: 100, final: 100 });
  assert.deepEqual(result.buckets.host.privateMiB, { peak: 40, mean: 40, final: 40 });
  assert.equal(result.buckets.voice_gateway.observed, false);
  assert.deepEqual(result.buckets.voice_gateway.workingSetMiB, { peak: null, mean: null, final: null });
  assert.deepEqual(result.buckets.voice_gateway.processCount, { peak: null, mean: null, final: null });
  const absentVoice = findNotMeasured(result, "bucket.voice_gateway.absent");
  assert.ok(absentVoice, "voice_gateway absence must be recorded in notMeasured");
  assert.match(absentVoice.reason, /0 processes/u);
  assert.match(absentVoice.reason, /2 examined samples/u);
  assert.ok(findNotMeasured(result, "bucket.other.absent"));
  assert.equal(findNotMeasured(result, "bucket.total.absent"), undefined);
  assert.deepEqual(result.buckets.total.processCount, { peak: 3, mean: 3, final: 3 });
  assert.deepEqual(result.buckets.total.threadCount, { peak: 10, mean: 9.5, final: 10 });
  assert.deepEqual(result.buckets.total.workingSetMiB, { peak: 480, mean: 430, final: 480 });
  assert.deepEqual(result.buckets.total.privateMiB, { peak: 210, mean: 200, final: 210 });
  assert.equal(result.buckets.total.idleCpu.measured, true);
  assert.equal(result.buckets.total.idleCpu.singleCorePct, 4);
  assert.equal(result.buckets.total.idleCpu.logicalCorePct, 1);
  assert.equal(result.buckets.total.idleCpu.deltaCpuMs, 40);
  assert.equal(result.buckets.total.idleCpu.deltaWallMs, 1000);
});

test("summarizeSamples reports absent host and voice_gateway buckets instead of claiming zero MB", () => {
  const samples = [
    sample(
      0,
      [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 200 * MIB,
          privateBytes: 100 * MIB,
          threadCount: 4,
          cpuMs: 100,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 50,
        }),
      ],
      "idle",
    ),
    sample(
      1000,
      [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 200 * MIB,
          privateBytes: 100 * MIB,
          threadCount: 4,
          cpuMs: 110,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 50,
        }),
      ],
      "idle",
    ),
  ];
  const result = summarizeSamples(samples);
  assert.equal(result.buckets.host.observed, false);
  assert.deepEqual(result.buckets.host.workingSetMiB, { peak: null, mean: null, final: null });
  assert.deepEqual(result.buckets.host.privateMiB, { peak: null, mean: null, final: null });
  assert.deepEqual(result.buckets.host.processCount, { peak: null, mean: null, final: null });
  assert.equal(result.buckets.host.idleCpu.measured, false);
  assert.equal(result.buckets.host.idleCpu.singleCorePct, null);
  const absentHost = findNotMeasured(result, "bucket.host.absent");
  assert.ok(absentHost);
  assert.match(absentHost.reason, /0 processes in all 2 examined samples/u);
  const absentVoice = findNotMeasured(result, "bucket.voice_gateway.absent");
  assert.ok(absentVoice);
  assert.equal(result.buckets.total.observed, true);
  assert.deepEqual(result.buckets.total.workingSetMiB, { peak: 300, mean: 300, final: 300 });
});

test("idle CPU delta math normalizes single-core and logical-core percentages and flags spikes", () => {
  const spike = summarizeSamples(
    [
      sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })]),
      sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 300 })]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 8 },
  );
  assert.deepEqual(spike.buckets.total.idleCpu, {
    measured: true,
    singleCorePct: 20,
    logicalCorePct: 2.5,
    deltaCpuMs: 200,
    deltaWallMs: 1000,
    sampleCount: 2,
    intervals: 1,
    counterResets: 0,
  });
  assert.equal(spike.idleCpuSpike, true);

  const atThreshold = summarizeSamples(
    [
      sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })]),
      sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 250 })]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  assert.equal(atThreshold.buckets.total.idleCpu.singleCorePct, 15);
  assert.equal(atThreshold.idleCpuSpike, false);

  const customThreshold = summarizeSamples(
    [
      sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 0 })]),
      sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 200 })]),
    ],
    { idleCpuWarnPct: 25, logicalCoreCount: 4 },
  );
  assert.equal(customThreshold.idleCpuSpike, false);
});

test("idle CPU delta math skips counter resets and never reports negative CPU", () => {
  const reset = summarizeSamples(
    [
      sample(0, [
        proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 500 }),
        proc({ pid: 2, ppid: 1, role: "webview2", cpuMs: 100 }),
      ]),
      sample(1000, [
        proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 }),
        proc({ pid: 2, ppid: 1, role: "webview2", cpuMs: 120 }),
      ]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  assert.equal(reset.buckets.total.idleCpu.measured, true);
  assert.equal(reset.buckets.total.idleCpu.deltaCpuMs, 20);
  assert.equal(reset.buckets.total.idleCpu.singleCorePct, 2);
  assert.equal(reset.buckets.total.idleCpu.counterResets, 1);
  assert.equal(reset.buckets.tauri.idleCpu.deltaCpuMs, 0);
  assert.equal(reset.buckets.tauri.idleCpu.singleCorePct, 0);
  assert.equal(reset.buckets.tauri.idleCpu.counterResets, 1);
  assert.equal(reset.idleCpuSpike, false);

  const onlyReset = summarizeSamples([
    sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 400 })]),
    sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 50 })]),
  ]);
  assert.equal(onlyReset.buckets.total.idleCpu.measured, true);
  assert.equal(onlyReset.buckets.total.idleCpu.deltaCpuMs, 0);
  assert.equal(onlyReset.buckets.total.idleCpu.singleCorePct, 0);
  assert.equal(onlyReset.buckets.total.idleCpu.counterResets, 1);
  assert.equal(onlyReset.idleCpuSpike, false);
});

test("idle CPU delta math counts new processes, skips exited processes, and handles zero CPU delta", () => {
  const newProcess = summarizeSamples(
    [
      sample(0, [
        proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 }),
        proc({ pid: 3, ppid: 0, role: "host", cpuMs: 200 }),
      ]),
      sample(1000, [
        proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 150 }),
        proc({ pid: 2, ppid: 1, role: "tauri", cpuMs: 50 }),
      ]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  assert.equal(newProcess.buckets.total.idleCpu.deltaCpuMs, 100);
  assert.equal(newProcess.buckets.total.idleCpu.singleCorePct, 10);
  assert.equal(newProcess.buckets.total.idleCpu.logicalCorePct, 2.5);
  assert.equal(newProcess.idleCpuSpike, false);
  assert.equal(newProcess.buckets.host.observed, true);

  const zeroDelta = summarizeSamples([
    sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })]),
    sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })]),
  ]);
  assert.equal(zeroDelta.buckets.total.idleCpu.measured, true);
  assert.equal(zeroDelta.buckets.total.idleCpu.deltaCpuMs, 0);
  assert.equal(zeroDelta.buckets.total.idleCpu.singleCorePct, 0);
  assert.equal(zeroDelta.buckets.total.idleCpu.logicalCorePct, 0);
  assert.equal(zeroDelta.idleCpuSpike, false);
});

test("idle CPU reports not_measured for single-sample and zero-wall-delta inputs", () => {
  const singleSample = summarizeSamples([sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })])]);
  assert.equal(singleSample.examined, 1);
  assert.equal(singleSample.idleSamplesExamined, 1);
  assert.equal(singleSample.buckets.total.idleCpu.measured, false);
  assert.equal(singleSample.buckets.total.idleCpu.singleCorePct, null);
  assert.equal(singleSample.buckets.total.idleCpu.logicalCorePct, null);
  assert.equal(singleSample.buckets.total.idleCpu.sampleCount, 1);
  assert.equal(singleSample.idleCpuSpike, false);
  assert.ok(findNotMeasured(singleSample, "idleCpu.insufficient_samples"));

  const zeroWall = summarizeSamples([
    sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 100 })]),
    sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", cpuMs: 200 })]),
  ]);
  assert.equal(zeroWall.buckets.total.idleCpu.measured, false);
  assert.equal(zeroWall.buckets.total.idleCpu.singleCorePct, null);
  assert.equal(zeroWall.buckets.total.idleCpu.deltaWallMs, null);
  assert.equal(zeroWall.idleCpuSpike, false);
  assert.ok(findNotMeasured(zeroWall, "idleCpu.nonpositive_wall_delta"));

  const empty = summarizeSamples([]);
  assert.equal(empty.examined, 0);
  assert.equal(empty.idleCpuSpike, false);
  assert.ok(findNotMeasured(empty, "samples.empty"));
});

test("summarizeSamples measures idle CPU only from idle-phase samples while memory covers cold start", () => {
  const result = summarizeSamples(
    [
      sample(0, [proc({ pid: 1, ppid: 0, role: "tauri", workingSetBytes: 100 * MIB, cpuMs: 1000 })], "cold_start"),
      sample(500, [proc({ pid: 1, ppid: 0, role: "tauri", workingSetBytes: 200 * MIB, cpuMs: 2000 })], "cold_start"),
      sample(1000, [proc({ pid: 1, ppid: 0, role: "tauri", workingSetBytes: 150 * MIB, cpuMs: 2000 })], "idle"),
      sample(2000, [proc({ pid: 1, ppid: 0, role: "tauri", workingSetBytes: 150 * MIB, cpuMs: 2010 })], "idle"),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  assert.equal(result.examined, 4);
  assert.equal(result.idleSamplesExamined, 2);
  assert.equal(result.buckets.total.idleCpu.deltaCpuMs, 10);
  assert.equal(result.buckets.total.idleCpu.deltaWallMs, 1000);
  assert.equal(result.buckets.total.idleCpu.singleCorePct, 1);
  assert.equal(result.buckets.total.idleCpu.logicalCorePct, 0.25);
  assert.deepEqual(result.buckets.tauri.workingSetMiB, { peak: 200, mean: 150, final: 150 });
});

test("formatSummaryText prints examined population, buckets, spike flag, and notMeasured entries", () => {
  const summary = summarizeSamples(
    [
      sample(1000, [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 200 * MIB,
          privateBytes: 100 * MIB,
          threadCount: 4,
          cpuMs: 100,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 50,
        }),
        proc({
          pid: 12,
          ppid: 1,
          role: "host",
          workingSetBytes: 80 * MIB,
          privateBytes: 40 * MIB,
          threadCount: 3,
          cpuMs: 10,
        }),
      ]),
      sample(2000, [
        proc({
          pid: 10,
          ppid: 1,
          role: "tauri",
          workingSetBytes: 200 * MIB,
          privateBytes: 100 * MIB,
          threadCount: 4,
          cpuMs: 300,
        }),
        proc({
          pid: 11,
          ppid: 10,
          role: "webview2",
          workingSetBytes: 100 * MIB,
          privateBytes: 50 * MIB,
          threadCount: 2,
          cpuMs: 60,
        }),
        proc({
          pid: 12,
          ppid: 1,
          role: "host",
          workingSetBytes: 80 * MIB,
          privateBytes: 40 * MIB,
          threadCount: 3,
          cpuMs: 15,
        }),
      ]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  const report = {
    schema: SCHEMA,
    mode: "launch",
    rootPid: 123,
    examined: summary.examined,
    coldStartMs: 420,
    idleCpuWarnPct: summary.idleCpuWarnPct,
    idleCpuSpike: summary.idleCpuSpike,
    buckets: summary.buckets,
    notMeasured: summary.notMeasured,
  };
  const text = formatSummaryText(report);
  assert.match(text, new RegExp(`schema: ${SCHEMA}`, "u"));
  assert.match(text, /examined 2 samples/u);
  assert.match(text, /coldStartMs: 420 ms/u);
  assert.match(text, /idleCpuSpike: true/u);
  assert.match(text, /tauri: processes\(peak\/mean\/final\)=1\/1\/1/u);
  assert.match(text, /workingSetMiB=200\/200\/200/u);
  assert.match(text, /voice_gateway: not measured/u);
  assert.match(text, /bucket\.voice_gateway\.absent:/u);
});

test("summarizeSamples assigns roles from process metadata when rows carry no explicit role", () => {
  const result = summarizeSamples(
    [
      sample(0, [
        proc({ pid: 1, ppid: 0, name: "gamebuddy-desktop.exe", workingSetBytes: 100 * MIB }),
        proc({ pid: 2, ppid: 1, name: "msedgewebview2.exe", workingSetBytes: 50 * MIB }),
        proc({
          pid: 3,
          ppid: 1,
          name: "node.exe",
          commandLine: "node.exe desktop-host-entry.internal.js",
          workingSetBytes: 20 * MIB,
        }),
      ]),
      sample(1000, [
        proc({ pid: 1, ppid: 0, name: "gamebuddy-desktop.exe", workingSetBytes: 100 * MIB }),
        proc({ pid: 2, ppid: 1, name: "msedgewebview2.exe", workingSetBytes: 50 * MIB }),
        proc({
          pid: 3,
          ppid: 1,
          name: "node.exe",
          commandLine: "node.exe desktop-host-entry.internal.js",
          workingSetBytes: 20 * MIB,
        }),
      ]),
    ],
    { idleCpuWarnPct: 15, logicalCoreCount: 4 },
  );
  assert.equal(result.buckets.tauri.observed, true);
  assert.equal(result.buckets.webview2.observed, true);
  assert.equal(result.buckets.host.observed, true);
  assert.equal(result.buckets.voice_gateway.observed, false);
  assert.deepEqual(result.buckets.total.workingSetMiB, { peak: 170, mean: 170, final: 170 });
});

test("CLI --help exits 0 and prints usage without touching the system", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /usage: node tools\/live-run\/desktop\/measure-desktop-resources\.mjs/u);
  assert.match(result.stdout, /--launch-url <url>/u);
  assert.match(result.stdout, /--pid <n>/u);
  assert.match(result.stdout, /--idle-cpu-warn-pct <n>/u);
});

test("CLI missing --exe fails closed with exit 1 and a structured JSON error", () => {
  const missingPath = join(
    tmpdir(),
    `gamebuddy-missing-desktop-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.exe`,
  );
  const result = runCli(["--exe", missingPath]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  const document = JSON.parse(result.stderr.trim());
  assert.equal(document.schema, SCHEMA);
  assert.equal(document.ok, false);
  assert.equal(document.error.code, "exe_missing");
  assert.match(document.error.detail, /--exe not found or not a regular file/u);
});

test("CLI invalid arguments fail closed with exit 1 and a structured JSON error", () => {
  const result = runCli(["--idle-seconds", "0"]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  const document = JSON.parse(result.stderr.trim());
  assert.equal(document.schema, SCHEMA);
  assert.equal(document.ok, false);
  assert.equal(document.error.code, "invalid_arguments");
  assert.match(document.error.detail, /invalid_number:--idle-seconds/u);

  const unknown = runCli(["--definitely-unknown"]);
  assert.equal(unknown.status, 1);
  const unknownDocument = JSON.parse(unknown.stderr.trim());
  assert.equal(unknownDocument.error.code, "invalid_arguments");
  assert.match(unknownDocument.error.detail, /unknown_argument:--definitely-unknown/u);
});
