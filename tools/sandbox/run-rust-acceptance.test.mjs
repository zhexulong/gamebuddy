import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assemblePayloadTrailer,
  buildStoredZip,
  evaluateDumpbinDependents,
  evaluateDumpbinHeaders,
  inspectBinaryStaticChecks,
  listZipEntryNames,
  NOT_MEASURED,
  parseAcceptanceVerdict,
  parseCargoTestSummary,
  parseDumpbinDependents,
  parseDumpbinHeaders,
  parsePayloadTrailer,
  PAYLOAD_TRAILER_LENGTH,
  PAYLOAD_TRAILER_MAGIC,
  SCHEMA,
  summarizeChecks,
} from "./run-rust-acceptance.mjs";

const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), "run-rust-acceptance.mjs");

function sampleSummary(checks) {
  return summarizeChecks({
    checks,
    notMeasured: [{ id: "sample.not_measured", reason: "sample reason" }],
    isolation: { realStateUnchanged: true, scratchRootRemoved: true },
    tools: { dumpbin: "C:\\synthetic\\dumpbin.exe" },
  });
}

test("evaluateDumpbinDependents catches synthetic VCRUNTIME140.dll and MSVCP140.dll", () => {
  const text = [
    "Microsoft (R) COFF/PE Dumper Version 14.44.35230.0",
    "Dump of file C:\\synthetic\\app.exe",
    "",
    "File Type: EXECUTABLE IMAGE",
    "",
    "  Image has the following dependencies:",
    "",
    "    KERNEL32.dll",
    "    VCRUNTIME140.dll",
    "    MSVCP140.dll",
    "",
    "  Summary",
    "",
    "        2000 .data",
  ].join("\r\n");

  assert.deepEqual(parseDumpbinDependents(text), ["KERNEL32.dll", "VCRUNTIME140.dll", "MSVCP140.dll"]);
  const evaluation = evaluateDumpbinDependents(text);
  assert.equal(evaluation.ok, false);
  assert.equal(evaluation.reason, "forbidden_vc_runtime_dependency");
  assert.deepEqual(evaluation.forbidden, ["VCRUNTIME140.dll", "MSVCP140.dll"]);
});

test("evaluateDumpbinDependents accepts system-only dependencies and fails closed when unparsed", () => {
  const clean = [
    "  Image has the following dependencies:",
    "",
    "    USER32.dll",
    "    KERNEL32.dll",
    "    api-ms-win-core-synch-l1-2-0.dll",
    "",
    "  Summary",
  ].join("\n");
  const evaluation = evaluateDumpbinDependents(clean);
  assert.equal(evaluation.ok, true);
  assert.equal(evaluation.reason, null);
  assert.deepEqual(evaluation.dlls, ["USER32.dll", "KERNEL32.dll", "api-ms-win-core-synch-l1-2-0.dll"]);
  assert.deepEqual(evaluation.forbidden, []);

  const missing = evaluateDumpbinDependents("Dump of file app.exe\nFile Type: EXECUTABLE IMAGE\n");
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "dependents_not_parsed");
});

test("evaluateDumpbinHeaders accepts CET compatible extended DLL characteristics", () => {
  const headers = [
    "OPTIONAL HEADER VALUES",
    "            8160 DLL characteristics",
    "                   High Entropy Virtual Addresses",
    "                   Dynamic base",
    "",
    "        00000001 extended DLL characteristics",
    "                   CET compatible",
    "",
    "SECTION HEADER #3",
  ].join("\r\n");
  const parsed = parseDumpbinHeaders(headers);
  assert.equal(parsed.extendedFound, true);
  assert.equal(parsed.valueHex, "00000001");
  assert.equal(parsed.value, 1);
  assert.equal(parsed.cetCompatible, true);
  const evaluation = evaluateDumpbinHeaders(headers);
  assert.equal(evaluation.ok, true);
  assert.equal(evaluation.reason, null);
});

test("evaluateDumpbinHeaders catches missing extended DLL characteristics and missing CET compatible", () => {
  const missingBlock = [
    "OPTIONAL HEADER VALUES",
    "            8160 DLL characteristics",
    "                   High Entropy Virtual Addresses",
    "                   Dynamic base",
    "SECTION HEADER #1",
  ].join("\r\n");
  const missingEvaluation = evaluateDumpbinHeaders(missingBlock);
  assert.equal(missingEvaluation.ok, false);
  assert.equal(missingEvaluation.reason, "extended_dll_characteristics_missing");
  assert.equal(missingEvaluation.extendedFound, false);
  assert.equal(missingEvaluation.cetCompatible, false);

  const withoutCet = [
    "        00000001 extended DLL characteristics",
    "                   Some other feature",
    "",
  ].join("\r\n");
  const withoutCetEvaluation = evaluateDumpbinHeaders(withoutCet);
  assert.equal(withoutCetEvaluation.ok, false);
  assert.equal(withoutCetEvaluation.reason, "cet_compatible_missing");
  assert.equal(withoutCetEvaluation.extendedFound, true);
  assert.equal(withoutCetEvaluation.cetCompatible, false);
});

test("missing binary fails closed in static checks and verdict", () => {
  const missingPath = join(
    tmpdir(),
    `gamebuddy-missing-binary-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.exe`,
  );
  const checks = inspectBinaryStaticChecks({
    label: "probe",
    binaryPath: missingPath,
    dumpbinPath: null,
  });
  assert.equal(checks.length, 3);
  for (const check of checks) {
    assert.equal(check.status, "failed");
    assert.ok(check.detail.startsWith("binary_absent:"), check.detail);
  }
  const summary = summarizeChecks({
    checks,
    notMeasured: [],
    isolation: { realStateUnchanged: true, scratchRootRemoved: true },
    tools: { dumpbin: null },
  });
  assert.equal(summary.schema, SCHEMA);
  assert.equal(summary.ok, false);
  assert.equal(summary.examined, 3);
  assert.equal(summary.failed, 3);
  const parsed = parseAcceptanceVerdict(JSON.stringify(summary));
  assert.equal(parsed.valid, true);
  assert.equal(parsed.verdict.ok, false);
});

test("missing binary CLI fails closed with valid JSON verdict and report", () => {
  const directory = mkdtempSync(join(tmpdir(), "gamebuddy-rust-acceptance-test-"));
  try {
    const run = spawnSync(
      process.execPath,
      [
        scriptPath,
        "--setup-rs",
        join(directory, "missing-setup.exe"),
        "--tauri",
        join(directory, "missing-tauri.exe"),
        "--helper",
        join(directory, "missing-helper.exe"),
        "--report",
        join(directory, "report.json"),
      ],
      { encoding: "utf8", windowsHide: true, timeout: 60_000 },
    );
    assert.equal(run.status, 1, run.stderr);
    const parsed = parseAcceptanceVerdict(run.stdout);
    assert.equal(parsed.valid, true, parsed.reason);
    const verdict = parsed.verdict;
    assert.equal(verdict.schema, "gamebuddy-rust-acceptance/v1");
    assert.equal(verdict.ok, false);
    assert.ok(verdict.failed >= 3);
    for (const label of ["setup-rs", "desktop-tauri", "helper"]) {
      const check = verdict.checks.find((entry) => entry.id === `binary.${label}.present`);
      assert.ok(check, `missing presence check for ${label}`);
      assert.equal(check.status, "failed");
      assert.ok(check.detail.startsWith("binary_absent:"), check.detail);
    }
    const reportText = readFileSync(join(directory, "report.json"), "utf8");
    assert.equal(reportText.trimEnd(), run.stdout.trimEnd());
    assert.equal(parseAcceptanceVerdict(reportText).valid, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("verdict parser rejects malformed, inconsistent, and contradictory summaries", () => {
  assert.deepEqual(parseAcceptanceVerdict("{not-json"), {
    valid: false,
    reason: "verdict_json_invalid",
    verdict: null,
  });

  const green = sampleSummary([{ id: "check.a", status: "passed", detail: "ok" }]);
  const greenParsed = parseAcceptanceVerdict(JSON.stringify(green));
  assert.equal(greenParsed.valid, true);
  assert.equal(greenParsed.verdict.ok, true);
  assert.equal(green.examined, 1);

  const red = sampleSummary([{ id: "check.a", status: "failed", detail: "bad" }]);
  const redParsed = parseAcceptanceVerdict(JSON.stringify(red));
  assert.equal(redParsed.valid, true);
  assert.equal(redParsed.verdict.ok, false);

  const contradictions = [
    [{ ...green, schema: "other" }, "verdict_schema_mismatch"],
    [{ ...green, examined: 2 }, "verdict_counts_inconsistent"],
    [
      {
        ...green,
        ok: true,
        examined: 1,
        passed: 0,
        failed: 1,
        checks: [{ id: "check.a", status: "failed", detail: "bad" }],
      },
      "verdict_ok_contradicts_failed",
    ],
    [{ ...green, notMeasured: [{ id: "x", reason: "" }] }, "verdict_not_measured_entry_invalid"],
    [{ ...green, checks: [] }, "verdict_checks_count_mismatch"],
    [{ ...green, isolation: null }, "verdict_isolation_invalid"],
  ];
  for (const [candidate, expectedReason] of contradictions) {
    const parsed = parseAcceptanceVerdict(JSON.stringify(candidate));
    assert.equal(parsed.valid, false, expectedReason);
    assert.equal(parsed.reason, expectedReason);
  }

  const missingNotMeasured = { ...green };
  delete missingNotMeasured.notMeasured;
  assert.equal(parseAcceptanceVerdict(JSON.stringify(missingNotMeasured)).reason, "verdict_not_measured_invalid");
});

test("stored ZIP builder preserves required entry names", () => {
  const entries = [
    { name: "current.json", data: Buffer.from('{"schema":"x","generation":"g1"}\n') },
    {
      name: "generations/g1/runtime/node.exe",
      data: Buffer.from("placeholder\n"),
    },
    { name: "main.js", data: Buffer.from("console.log('x');\n") },
    {
      name: "native/windows-native-helper/win-x64/gamebuddy-win-helper.exe",
      data: Buffer.from("helper\n"),
    },
    { name: "windows-native-helper.manifest.json", data: Buffer.from("{}\n") },
    { name: "GameBuddy.Desktop.exe", data: Buffer.from("desktop\n") },
  ];
  const archive = buildStoredZip(entries);
  assert.deepEqual(
    listZipEntryNames(archive),
    entries.map((entry) => entry.name),
  );
});

test("GBPAYLD1 payload trailer assembly and footer parsing round-trips real stored ZIP bytes", () => {
  const archive = buildStoredZip([
    { name: "current.json", data: Buffer.from('{"schema":"x","generation":"g1"}\n') },
    { name: "generations/g1/app.bin", data: Buffer.from("app-body\n") },
    { name: "GameBuddy.Desktop.exe", data: Buffer.from("desktop\n") },
  ]);
  const prefix = Buffer.from("MZ-synthetic-setup-image\n", "utf8");
  const image = assemblePayloadTrailer(prefix, archive);
  assert.equal(image.length, prefix.length + archive.length + PAYLOAD_TRAILER_LENGTH);
  const footer = image.subarray(image.length - PAYLOAD_TRAILER_LENGTH);
  assert.ok(footer.subarray(0, 8).equals(PAYLOAD_TRAILER_MAGIC));
  assert.equal(PAYLOAD_TRAILER_MAGIC.toString("ascii"), "GBPAYLD1");
  assert.equal(footer.readBigUInt64LE(8), BigInt(archive.length));
  const parsed = parsePayloadTrailer(image);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.reason, null);
  assert.equal(parsed.payloadLength, archive.length);
  assert.equal(parsed.prefixLength, prefix.length);
  assert.ok(parsed.payload.equals(archive));
});

test("parsePayloadTrailer fails closed on malformed footer magic and lengths", () => {
  const payload = Buffer.from("payload-bytes", "utf8");
  const valid = assemblePayloadTrailer(Buffer.from("MZ", "utf8"), payload);
  assert.equal(parsePayloadTrailer(Buffer.from("MZ")).reason, "trailer_truncated");

  const wrongMagic = Buffer.from(valid);
  wrongMagic[wrongMagic.length - PAYLOAD_TRAILER_LENGTH] = 0x58;
  assert.equal(parsePayloadTrailer(wrongMagic).reason, "trailer_magic_mismatch");

  const zeroFooter = Buffer.alloc(PAYLOAD_TRAILER_LENGTH);
  PAYLOAD_TRAILER_MAGIC.copy(zeroFooter, 0);
  zeroFooter.writeBigUInt64LE(0n, 8);
  assert.equal(parsePayloadTrailer(Buffer.concat([Buffer.from("MZ"), zeroFooter])).reason, "trailer_length_zero");

  const limitFooter = Buffer.alloc(PAYLOAD_TRAILER_LENGTH);
  PAYLOAD_TRAILER_MAGIC.copy(limitFooter, 0);
  limitFooter.writeBigUInt64LE(1_073_741_825n, 8);
  assert.equal(
    parsePayloadTrailer(Buffer.concat([Buffer.from("MZ"), limitFooter])).reason,
    "trailer_length_exceeds_limit",
  );

  const exceedsFileFooter = Buffer.alloc(PAYLOAD_TRAILER_LENGTH);
  PAYLOAD_TRAILER_MAGIC.copy(exceedsFileFooter, 0);
  exceedsFileFooter.writeBigUInt64LE(14n, 8);
  assert.equal(
    parsePayloadTrailer(Buffer.concat([Buffer.from("MZ"), exceedsFileFooter])).reason,
    "trailer_length_exceeds_file",
  );
});

test("parseCargoTestSummary sums all test binaries and requires lifecycle_matrix execution", () => {
  const output = [
    "running 87 tests",
    "test result: ok. 87 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.31s",
    "Running tests\\cli.rs (target\\debug\\deps\\cli.exe)",
    "test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.39s",
    "Running tests\\lifecycle_matrix.rs (target\\debug\\deps\\lifecycle_matrix.exe)",
    "test result: ok. 9 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.47s",
  ].join("\r\n");
  const summary = parseCargoTestSummary(output);
  assert.equal(summary.binaries, 3);
  assert.equal(summary.passed, 101);
  assert.equal(summary.failed, 0);
  assert.equal(summary.ignored, 0);
  assert.equal(summary.allOk, true);
  assert.equal(summary.lifecycleMatrix, true);

  const missingLifecycle = parseCargoTestSummary(
    "Running tests\\cli.rs\r\ntest result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out;",
  );
  assert.equal(missingLifecycle.lifecycleMatrix, false);
  assert.equal(missingLifecycle.passed, 5);

  const failedRun = parseCargoTestSummary(
    "Running tests\\lifecycle_matrix.rs\r\ntest result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out;",
  );
  assert.equal(failedRun.allOk, false);
  assert.equal(failedRun.failed, 1);
  assert.equal(parseCargoTestSummary("no cargo output").binaries, 0);
});

test("notMeasured stays honest about real HKCU, Desktop, GUI, SAC=1, and legacy .NET baseline", () => {
  const ids = new Set(NOT_MEASURED.map((entry) => entry.id));
  for (const required of [
    "setup.real_win32_hkcu_hive_writes",
    "setup.real_desktop_and_start_menu_shortcut_writes",
    "setup.legacy_dotnet_baseline_exe_upgrade",
    "desktop_tauri.live_gui_launch",
    "sandbox.sac_1_windows_sandbox",
    "host.live_runtime_and_helper_broker",
  ]) {
    assert.ok(ids.has(required), `missing notMeasured entry ${required}`);
  }
  for (const stale of [
    "setup.install_hkcu_registration_and_shortcuts",
    "setup.install_payload_extraction_and_uninstaller_copy",
    "setup.version_display_value_persistence",
    "setup.uninstall_and_purge_lifecycle",
  ]) {
    assert.ok(!ids.has(stale), `stale unisolated notMeasured entry remains: ${stale}`);
  }
  for (const entry of NOT_MEASURED) {
    assert.ok(entry.reason.startsWith("Not measured:"), entry.id);
    assert.match(entry.reason, /not (?:executed|run|measured)|never writes|No real/iu, entry.id);
  }
});
