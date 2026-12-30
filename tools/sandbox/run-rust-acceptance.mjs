#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = resolve(dirname(SCRIPT_PATH), "..", "..");
export const SCHEMA = "gamebuddy-rust-acceptance/v1";
export const PAYLOAD_TRAILER_MAGIC = Buffer.from("GBPAYLD1", "ascii");
export const PAYLOAD_TRAILER_LENGTH = 16;
export const MAX_PAYLOAD_BYTES = 1_073_741_824;

export function assemblePayloadTrailer(executablePrefix, payload) {
  const prefix = Buffer.isBuffer(executablePrefix) ? executablePrefix : Buffer.from(executablePrefix ?? "", "utf8");
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? "", "utf8");
  const footer = Buffer.alloc(PAYLOAD_TRAILER_LENGTH);
  PAYLOAD_TRAILER_MAGIC.copy(footer, 0);
  footer.writeBigUInt64LE(BigInt(body.length), 8);
  return Buffer.concat([prefix, body, footer]);
}

export function parsePayloadTrailer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < PAYLOAD_TRAILER_LENGTH) {
    return {
      ok: false,
      reason: "trailer_truncated",
      payload: null,
      payloadLength: null,
      prefixLength: null,
    };
  }
  const footerStart = buffer.length - PAYLOAD_TRAILER_LENGTH;
  const footer = buffer.subarray(footerStart);
  if (!footer.subarray(0, 8).equals(PAYLOAD_TRAILER_MAGIC)) {
    return {
      ok: false,
      reason: "trailer_magic_mismatch",
      payload: null,
      payloadLength: null,
      prefixLength: null,
    };
  }
  const lengthBigInt = footer.readBigUInt64LE(8);
  if (lengthBigInt === 0n) {
    return {
      ok: false,
      reason: "trailer_length_zero",
      payload: null,
      payloadLength: 0,
      prefixLength: null,
    };
  }
  if (lengthBigInt > BigInt(MAX_PAYLOAD_BYTES)) {
    return {
      ok: false,
      reason: "trailer_length_exceeds_limit",
      payload: null,
      payloadLength: null,
      prefixLength: null,
    };
  }
  if (lengthBigInt > BigInt(footerStart)) {
    return {
      ok: false,
      reason: "trailer_length_exceeds_file",
      payload: null,
      payloadLength: null,
      prefixLength: null,
    };
  }
  const payloadLength = Number(lengthBigInt);
  const payloadStart = footerStart - payloadLength;
  return {
    ok: true,
    reason: null,
    payload: buffer.subarray(payloadStart, footerStart),
    payloadLength,
    prefixLength: payloadStart,
  };
}

export function parseCargoTestSummary(text) {
  const summary = {
    binaries: 0,
    passed: 0,
    failed: 0,
    ignored: 0,
    measured: 0,
    filtered: 0,
    allOk: true,
    lifecycleMatrix: false,
  };
  for (const rawLine of String(text).split(/\r?\n/u)) {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/gu, "").trim();
    if (/tests[\\/]lifecycle_matrix\.rs\b/iu.test(line)) {
      summary.lifecycleMatrix = true;
    }
    const match =
      /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out;/u.exec(
        line,
      );
    if (match === null) continue;
    summary.binaries += 1;
    summary.passed += Number(match[2]);
    summary.failed += Number(match[3]);
    summary.ignored += Number(match[4]);
    summary.measured += Number(match[5]);
    summary.filtered += Number(match[6]);
    if (match[1] !== "ok") summary.allOk = false;
  }
  return summary;
}

export const DEFAULT_BINARIES = Object.freeze({
  setupRs: join(
    REPOSITORY_ROOT,
    "desktop",
    "setup-rs",
    "target",
    "x86_64-pc-windows-msvc",
    "release",
    "gamebuddy-setup.exe",
  ),
  tauri: join(REPOSITORY_ROOT, "desktop-tauri", "target", "x86_64-pc-windows-msvc", "release", "gamebuddy-desktop.exe"),
  helper: join(
    REPOSITORY_ROOT,
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    "target",
    "x86_64-pc-windows-msvc",
    "release",
    "gamebuddy-win-helper.exe",
  ),
});

const REQUIRED_HELPER_COMMANDS = Object.freeze([
  "version",
  "inspect-reparse",
  "verify-pid",
  "find-port-owner",
  "lock-probe",
  "ensure-owner",
  "run-in-job",
  "pick-folder",
  "mutex-broker",
  "control-pipe",
  "reclaim-stale-lock",
  "af-unix-fixture",
  "job-runner",
  "reparse-inspector",
  "voice-capture",
  "voice-playback",
]);

const INVALID_SETUP_ARGUMENT_CASES = Object.freeze([
  Object.freeze(["bogus"]),
  Object.freeze(["--purge"]),
  Object.freeze(["install", "--purge"]),
  Object.freeze(["install", "uninstall"]),
  Object.freeze(["--uninstall", "--uninstall"]),
  Object.freeze(["--local-application-data"]),
  Object.freeze(["--payload"]),
  Object.freeze(["--unknown"]),
]);

export const NOT_MEASURED = Object.freeze([
  Object.freeze({
    id: "setup.real_win32_hkcu_hive_writes",
    reason:
      "Not measured: the compiled gamebuddy-setup.exe constructs HkcuRegistrationStore::new() and writes real HKCU\\Software\\GameBuddy\\Registration\\v1 and HKCU uninstall keys during install/uninstall; this acceptance run never writes the real HKCU hive. Registration behavior is exercised only in isolation by desktop/setup-rs/tests/lifecycle_matrix.rs with an in-memory RegistrationStore, reported separately through cargo test --locked --offline.",
  }),
  Object.freeze({
    id: "setup.real_desktop_and_start_menu_shortcut_writes",
    reason:
      "Not measured: the compiled CLI resolves real Desktop/Start Menu known folders and writes real .lnk files outside the scratch root on a successful install. No real Desktop or Start Menu path is written here; isolated shortcut creation and removal against scratch directories is covered by desktop/setup-rs/tests/lifecycle_matrix.rs.",
  }),
  Object.freeze({
    id: "setup.legacy_dotnet_baseline_exe_upgrade",
    reason:
      "Not measured: no real legacy .NET baseline GameBuddy.Desktop.exe installation was executed. The .NET-to-Rust in-place upgrade over a seeded legacy layout is verified in isolation by desktop/setup-rs/tests/lifecycle_matrix.rs against scratch directories and an in-memory RegistrationStore; the legacy baseline executable itself was not run.",
  }),
  Object.freeze({
    id: "desktop_tauri.live_gui_launch",
    reason:
      "Not measured: an interactive GUI session backed by the bundled production Host was not run. Only PE dependents, extended DLL characteristics, and an isolated headless --launch-url loopback dwell check (desktop-tauri.launch_url_stays_alive) were measured.",
  }),
  Object.freeze({
    id: "sandbox.sac_1_windows_sandbox",
    reason:
      "Not measured: Windows Sandbox with Smart App Control enforced (SAC=1) was not executed and SAC was not bypassed; SAC=1 Sandbox behavior remains unmeasured.",
  }),
  Object.freeze({
    id: "host.live_runtime_and_helper_broker",
    reason:
      "Not measured: live Host/Game runtime integration and helper job, control-pipe, AF_UNIX, lock-broker, and reparse-inspector flows were not executed; they require the dedicated live harness and protected desktop/reparse fixtures. Only the helper version JSON and command surface smoke were measured.",
  }),
]);

const FORBIDDEN_VC_RUNTIME_PATTERN = /^(?:vcruntime140|msvcp140)[a-z0-9_]*\.dll$/i;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = CRC32_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

export function buildStoredZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let localOffset = 0;
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, "utf8");
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "", "utf8");
    if (nameBuffer.length > 0xffff) throw new Error(`zip_entry_name_too_long:${entry.name}`);
    const checksum = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localChunks.push(localHeader, nameBuffer, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralChunks.push(centralHeader, nameBuffer);

    localOffset += 30 + nameBuffer.length + data.length;
  }
  if (entries.length > 0xffff) throw new Error("zip_entry_count_too_large");
  const centralSize = centralChunks.reduce((total, chunk) => total + chunk.length, 0);
  const endOfCentralDirectory = Buffer.alloc(22);
  endOfCentralDirectory.writeUInt32LE(0x06054b50, 0);
  endOfCentralDirectory.writeUInt16LE(0, 4);
  endOfCentralDirectory.writeUInt16LE(0, 6);
  endOfCentralDirectory.writeUInt16LE(entries.length, 8);
  endOfCentralDirectory.writeUInt16LE(entries.length, 10);
  endOfCentralDirectory.writeUInt32LE(centralSize, 12);
  endOfCentralDirectory.writeUInt32LE(localOffset, 16);
  endOfCentralDirectory.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, ...centralChunks, endOfCentralDirectory]);
}

export function listZipEntryNames(buffer) {
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("zip_eocd_missing");
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  const centralEnd = centralOffset + centralSize;
  if (centralEnd > buffer.length) throw new Error("zip_central_directory_out_of_bounds");
  const names = [];
  let position = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (position + 46 > centralEnd || buffer.readUInt32LE(position) !== 0x02014b50) {
      throw new Error("zip_central_entry_invalid");
    }
    const nameLength = buffer.readUInt16LE(position + 28);
    const extraLength = buffer.readUInt16LE(position + 30);
    const commentLength = buffer.readUInt16LE(position + 32);
    const nameEnd = position + 46 + nameLength;
    if (nameEnd > centralEnd) throw new Error("zip_central_name_out_of_bounds");
    names.push(buffer.subarray(position + 46, nameEnd).toString("utf8"));
    position = nameEnd + extraLength + commentLength;
    if (position > centralEnd) throw new Error("zip_central_extra_out_of_bounds");
  }
  return names;
}

export function parseDumpbinDependents(text) {
  const lines = String(text).split(/\r?\n/);
  const dlls = [];
  let inDependencies = false;
  for (const line of lines) {
    if (/^\s*Image has the following dependencies:\s*$/i.test(line)) {
      inDependencies = true;
      continue;
    }
    if (!inDependencies) continue;
    if (line.trim() === "") {
      if (dlls.length > 0) break;
      continue;
    }
    const match = line.match(/^\s+(\S+\.dll)\s*$/i);
    if (match) {
      dlls.push(match[1]);
    } else if (dlls.length > 0) {
      break;
    }
  }
  return dlls;
}

export function evaluateDumpbinDependents(text) {
  const dlls = parseDumpbinDependents(text);
  if (dlls.length === 0) {
    return { ok: false, reason: "dependents_not_parsed", dlls: [], forbidden: [] };
  }
  const forbidden = dlls.filter((dll) => FORBIDDEN_VC_RUNTIME_PATTERN.test(dll));
  if (forbidden.length > 0) {
    return { ok: false, reason: "forbidden_vc_runtime_dependency", dlls, forbidden };
  }
  return { ok: true, reason: null, dlls, forbidden };
}

export function parseDumpbinHeaders(text) {
  const lines = String(text).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^\s*([0-9a-fA-F]+)\s+extended DLL characteristics\s*$/i);
    if (!match) continue;
    const features = [];
    for (let featureIndex = index + 1; featureIndex < lines.length; featureIndex += 1) {
      const line = lines[featureIndex];
      if (line.trim() === "" || !/^[\t ]+\S/.test(line)) break;
      features.push(line.trim());
    }
    return {
      extendedFound: true,
      valueHex: match[1],
      value: Number.parseInt(match[1], 16),
      features,
      cetCompatible: features.some((feature) => /^CET compatible$/i.test(feature)),
    };
  }
  return {
    extendedFound: false,
    valueHex: null,
    value: null,
    features: [],
    cetCompatible: false,
  };
}

export function evaluateDumpbinHeaders(text) {
  const parsed = parseDumpbinHeaders(text);
  if (!parsed.extendedFound) {
    return { ok: false, reason: "extended_dll_characteristics_missing", ...parsed };
  }
  if (!parsed.cetCompatible) {
    return { ok: false, reason: "cet_compatible_missing", ...parsed };
  }
  return { ok: true, reason: null, ...parsed };
}

function isRegularFile(path) {
  if (typeof path !== "string" || path.length === 0) return false;
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function runCommand(program, args, options = {}) {
  const result = spawnSync(program, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: options.timeout ?? 60_000,
    cwd: options.cwd,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

function normalizedStderr(result) {
  return result.stderr.replace(/\r\n|\r/g, "\n").trimEnd();
}

function boundedText(value) {
  return String(value)
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function commandFailureDetail(result, expectation) {
  const errorCode = result.error ? (result.error.code ?? result.error.message) : null;
  return `${expectation}; status=${result.status}${errorCode ? ` error=${boundedText(errorCode)}` : ""} stdout=${boundedText(result.stdout)} stderr=${boundedText(result.stderr)}`;
}

export function inspectBinaryStaticChecks({ label, binaryPath, dumpbinPath }) {
  const checks = [];
  const resolvedPath = resolve(binaryPath);
  const absentDetail = `binary_absent:${resolvedPath}`;
  if (!isRegularFile(resolvedPath)) {
    checks.push({ id: `binary.${label}.present`, status: "failed", detail: absentDetail });
    checks.push({
      id: `binary.${label}.dependents_zero_vc_runtime`,
      status: "failed",
      detail: absentDetail,
    });
    checks.push({
      id: `binary.${label}.headers_cet_compat`,
      status: "failed",
      detail: absentDetail,
    });
    return checks;
  }
  checks.push({ id: `binary.${label}.present`, status: "passed", detail: resolvedPath });
  if (!isRegularFile(dumpbinPath)) {
    checks.push({
      id: `binary.${label}.dependents_zero_vc_runtime`,
      status: "failed",
      detail: "dumpbin_unavailable",
    });
    checks.push({
      id: `binary.${label}.headers_cet_compat`,
      status: "failed",
      detail: "dumpbin_unavailable",
    });
    return checks;
  }
  const dependentsRun = runCommand(dumpbinPath, ["/dependents", resolvedPath]);
  if (dependentsRun.status !== 0) {
    checks.push({
      id: `binary.${label}.dependents_zero_vc_runtime`,
      status: "failed",
      detail: commandFailureDetail(dependentsRun, "dumpbin_dependents_failed"),
    });
  } else {
    const evaluation = evaluateDumpbinDependents(dependentsRun.stdout);
    if (evaluation.ok) {
      checks.push({
        id: `binary.${label}.dependents_zero_vc_runtime`,
        status: "passed",
        detail: `examined ${evaluation.dlls.length} dependencies; no VCRUNTIME140.dll or MSVCP140.dll`,
      });
    } else {
      checks.push({
        id: `binary.${label}.dependents_zero_vc_runtime`,
        status: "failed",
        detail: `${evaluation.reason}; forbidden=[${evaluation.forbidden.join(", ")}]; dlls=[${evaluation.dlls.join(", ")}]`,
      });
    }
  }
  const headersRun = runCommand(dumpbinPath, ["/headers", resolvedPath]);
  if (headersRun.status !== 0) {
    checks.push({
      id: `binary.${label}.headers_cet_compat`,
      status: "failed",
      detail: commandFailureDetail(headersRun, "dumpbin_headers_failed"),
    });
  } else {
    const evaluation = evaluateDumpbinHeaders(headersRun.stdout);
    if (evaluation.ok) {
      checks.push({
        id: `binary.${label}.headers_cet_compat`,
        status: "passed",
        detail: `extended DLL characteristics=${evaluation.valueHex} features=[${evaluation.features.join(", ")}]; CET compatible`,
      });
    } else {
      checks.push({
        id: `binary.${label}.headers_cet_compat`,
        status: "failed",
        detail: `${evaluation.reason}; extendedFound=${evaluation.extendedFound} value=${evaluation.valueHex ?? "null"} features=[${evaluation.features.join(", ")}]`,
      });
    }
  }
  return checks;
}

function dumpbinInMsvcRoot(msvcRoot) {
  let versions;
  try {
    versions = readdirSync(msvcRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return null;
  }
  for (const version of versions) {
    for (const hostParts of [
      ["Hostx64", "x64"],
      ["Hostx64", "x86"],
      ["Hostx86", "x64"],
    ]) {
      const candidate = join(msvcRoot, version, "bin", ...hostParts, "dumpbin.exe");
      if (isRegularFile(candidate)) return candidate;
    }
  }
  return null;
}

export function findDumpbin() {
  if (process.platform !== "win32") return null;
  if (typeof process.env.GAMEBUDDY_DUMPBIN === "string" && isRegularFile(process.env.GAMEBUDDY_DUMPBIN)) {
    return resolve(process.env.GAMEBUDDY_DUMPBIN);
  }
  if (typeof process.env.VCToolsInstallDir === "string" && process.env.VCToolsInstallDir.trim() !== "") {
    const vcTools = resolve(process.env.VCToolsInstallDir.trim());
    const direct = join(vcTools, "bin", "Hostx64", "x64", "dumpbin.exe");
    if (isRegularFile(direct)) return direct;
    const fromRoot = dumpbinInMsvcRoot(resolve(vcTools, ".."));
    if (fromRoot) return fromRoot;
  }
  const vsRoots = [];
  const vswhere = "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe";
  if (isRegularFile(vswhere)) {
    const located = runCommand(
      vswhere,
      ["-latest", "-products", "*", "-property", "installationPath", "-format", "value"],
      { timeout: 30_000 },
    );
    if (located.status === 0) {
      for (const line of located.stdout.split(/\r?\n/)) {
        const value = line.trim();
        if (value.length > 0) vsRoots.push(value);
      }
    }
  }
  for (const base of [
    "C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise",
    "C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional",
    "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community",
    "C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools",
    "C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools",
  ]) {
    vsRoots.push(base);
  }
  for (const root of vsRoots) {
    const found = dumpbinInMsvcRoot(join(root, "VC", "Tools", "MSVC"));
    if (found) return found;
  }
  return null;
}

async function buildMinimalPayloadEntries({ tauriPath, helperPath }) {
  const tauriBytes = await readFile(tauriPath);
  const helperBytes = await readFile(helperPath);
  const helperSha256 = createHash("sha256").update(helperBytes).digest("hex");
  const pointer = `${JSON.stringify({
    schema: "gamebuddy-host-production-current/v2",
    generation: "g1",
  })}\n`;
  const manifest = `${JSON.stringify(
    {
      schema: "gamebuddy-win-helper-manifest/v1",
      file: "gamebuddy-win-helper.exe",
      sha256: helperSha256,
      size: helperBytes.length,
    },
    null,
    2,
  )}\n`;
  return [
    { name: "current.json", data: Buffer.from(pointer, "utf8") },
    {
      name: "generations/g1/runtime/node.exe",
      data: Buffer.from("GameBuddy node runtime placeholder\n", "utf8"),
    },
    {
      name: "main.js",
      data: Buffer.from('console.log("GameBuddy acceptance payload");\n', "utf8"),
    },
    {
      name: "native/windows-native-helper/win-x64/gamebuddy-win-helper.exe",
      data: helperBytes,
    },
    { name: "windows-native-helper.manifest.json", data: Buffer.from(manifest, "utf8") },
    { name: "GameBuddy.Desktop.exe", data: tauriBytes },
  ];
}

function pushCheck(checks, id, ok, detail) {
  checks.push({ id, status: ok ? "passed" : "failed", detail });
}

async function snapshotDirectoryTree(root) {
  const records = [];
  async function walk(directory, relativeDirectory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolutePath = join(directory, entry.name);
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        records.push({ path: relativePath, kind: "dir" });
        await walk(absolutePath, relativePath);
      } else if (entry.isFile()) {
        const data = await readFile(absolutePath);
        records.push({
          path: relativePath,
          kind: "file",
          size: data.length,
          sha256: createHash("sha256").update(data).digest("hex"),
        });
      } else {
        records.push({ path: relativePath, kind: "other" });
      }
    }
  }
  await walk(root, "");
  return records;
}

function safeStat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function describePathSnapshot(path) {
  const stats = safeStat(path);
  if (!stats) return { exists: false };
  if (stats.isDirectory()) {
    let childRecords = [];
    try {
      const names = readdirSync(path).sort();
      childRecords = names.map((name) => {
        const childStats = safeStat(join(path, name));
        if (!childStats) return { name, kind: "unreadable" };
        return {
          name,
          kind: childStats.isDirectory() ? "dir" : childStats.isFile() ? "file" : "other",
          size: childStats.size,
          mtimeMs: Math.trunc(childStats.mtimeMs),
        };
      });
    } catch (error) {
      childRecords = [{ name: "<read_error>", kind: String(error?.code ?? "error") }];
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ mtimeMs: Math.trunc(stats.mtimeMs), children: childRecords }))
      .digest("hex");
    return {
      exists: true,
      kind: "dir",
      entryCount: childRecords.length,
      fingerprint,
    };
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ size: stats.size, mtimeMs: Math.trunc(stats.mtimeMs) }))
    .digest("hex");
  return {
    exists: true,
    kind: stats.isFile() ? "file" : "other",
    entryCount: null,
    fingerprint,
  };
}

function queryRegistrySnapshot(key) {
  const result = runCommand("reg.exe", ["query", key], { timeout: 30_000 });
  if (result.status !== 0 || result.error !== undefined) {
    return { exists: false, fingerprint: null };
  }
  const normalized = result.stdout.replace(/\r\n/g, "\n");
  return {
    exists: true,
    fingerprint: createHash("sha256").update(normalized).digest("hex"),
  };
}

function snapshotRealState() {
  const localAppData = process.env.LOCALAPPDATA;
  const roamingAppData = process.env.APPDATA;
  const home = homedir();
  const filesystemTargets = [];
  filesystemTargets.push({
    label: "local.Programs.GameBuddy",
    path: localAppData ? join(localAppData, "Programs", "GameBuddy") : null,
  });
  filesystemTargets.push({
    label: "local.GameBuddy",
    path: localAppData ? join(localAppData, "GameBuddy") : null,
  });
  filesystemTargets.push({
    label: "local.GameBuddy.operational",
    path: localAppData ? join(localAppData, "GameBuddy", "operational") : null,
  });
  filesystemTargets.push({
    label: "local.GameBuddy.presentation",
    path: localAppData ? join(localAppData, "GameBuddy", "presentation") : null,
  });
  filesystemTargets.push({
    label: "desktop.GameBuddy.lnk",
    path: join(home, "Desktop", "GameBuddy.lnk"),
  });
  filesystemTargets.push({
    label: "desktop.legacy_shortcut.lnk",
    path: join(home, "Desktop", "星露谷AI伴侣.lnk"),
  });
  filesystemTargets.push({
    label: "startmenu.GameBuddy.lnk",
    path: roamingAppData
      ? join(roamingAppData, "Microsoft", "Windows", "Start Menu", "Programs", "GameBuddy.lnk")
      : null,
  });
  filesystemTargets.push({
    label: "startmenu.legacy_shortcut.lnk",
    path: roamingAppData
      ? join(roamingAppData, "Microsoft", "Windows", "Start Menu", "Programs", "星露谷AI伴侣.lnk")
      : null,
  });
  const registryTargets = [
    { label: "hkcu.Software.GameBuddy", key: "HKCU\\Software\\GameBuddy" },
    {
      label: "hkcu.uninstall.GameBuddy",
      key: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GameBuddy",
    },
    {
      label: "hkcu.uninstall.GameBuddy.Setup.legacy",
      key: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GameBuddy.Setup",
    },
  ];
  return {
    filesystem: filesystemTargets.map((target) => ({
      label: target.label,
      path: target.path,
      snapshot: target.path ? describePathSnapshot(target.path) : { exists: false },
    })),
    registry: registryTargets.map((target) => ({
      label: target.label,
      key: target.key,
      snapshot: queryRegistrySnapshot(target.key),
    })),
  };
}

function compareRealState(before, after) {
  const filesystem = before.filesystem.map((entry, index) => {
    const afterEntry = after.filesystem[index];
    const unchanged =
      entry.path === afterEntry.path && JSON.stringify(entry.snapshot) === JSON.stringify(afterEntry.snapshot);
    return {
      label: entry.label,
      path: entry.path,
      existsBefore: entry.snapshot.exists,
      existsAfter: afterEntry.snapshot.exists,
      entryCountBefore: entry.snapshot.entryCount ?? null,
      entryCountAfter: afterEntry.snapshot.entryCount ?? null,
      unchanged,
    };
  });
  const registry = before.registry.map((entry, index) => {
    const afterEntry = after.registry[index];
    const unchanged =
      entry.key === afterEntry.key && JSON.stringify(entry.snapshot) === JSON.stringify(afterEntry.snapshot);
    return {
      label: entry.label,
      key: entry.key,
      existsBefore: entry.snapshot.exists,
      existsAfter: afterEntry.snapshot.exists,
      unchanged,
    };
  });
  const changedLabels = [...filesystem, ...registry].filter((entry) => !entry.unchanged).map((entry) => entry.label);
  const preexistingLabels = [...filesystem, ...registry]
    .filter((entry) => entry.existsBefore)
    .map((entry) => entry.label);
  return {
    realStateUnchanged: changedLabels.length === 0,
    changedLabels,
    preexistingLabels,
    filesystem,
    registry,
    scratchRootRemoved: false,
    scratchCleanupError: null,
  };
}

function normalizeOptions(rawOptions) {
  const raw = rawOptions ?? {};
  const resolvePath = (value, fallback) => {
    if (typeof value === "string" && value.trim() !== "") return resolve(value);
    return fallback;
  };
  return {
    setupRs: resolvePath(raw.setupRs, DEFAULT_BINARIES.setupRs),
    tauri: resolvePath(raw.tauri, DEFAULT_BINARIES.tauri),
    helper: resolvePath(raw.helper, DEFAULT_BINARIES.helper),
    payload: typeof raw.payload === "string" && raw.payload.trim() !== "" ? resolve(raw.payload) : undefined,
    report: typeof raw.report === "string" && raw.report.trim() !== "" ? resolve(raw.report) : undefined,
  };
}

export function parseArguments(argv) {
  const options = {
    setupRs: DEFAULT_BINARIES.setupRs,
    tauri: DEFAULT_BINARIES.tauri,
    helper: DEFAULT_BINARIES.helper,
    payload: undefined,
    report: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    let key;
    if (argument === "--setup-rs") key = "setupRs";
    else if (argument === "--tauri") key = "tauri";
    else if (argument === "--helper") key = "helper";
    else if (argument === "--payload") key = "payload";
    else if (argument === "--report") key = "report";
    else throw new Error(`unknown_argument:${argument}`);
    const value = argv[index + 1];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`missing_value:${argument}`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

function setupFailureMatches(result, expectedStatus, expectedStderr) {
  return (
    result.error === undefined &&
    result.status === expectedStatus &&
    result.stdout.length === 0 &&
    normalizedStderr(result) === expectedStderr
  );
}

async function appendPayloadTrailerCheck(checks, payloadBytes, scratchRoot, source) {
  try {
    const prefix = Buffer.from("MZ-GAMEBUDDY-ACCEPTANCE-SETUP-IMAGE\n", "utf8");
    const image = assemblePayloadTrailer(prefix, payloadBytes);
    const trailerPath = join(scratchRoot, "payload-trailer-roundtrip.exe");
    await writeFile(trailerPath, image);
    const diskImage = await readFile(trailerPath);
    const parsed = parsePayloadTrailer(diskImage);
    const footer = diskImage.subarray(diskImage.length - PAYLOAD_TRAILER_LENGTH);
    const magicMatches = footer.subarray(0, 8).equals(PAYLOAD_TRAILER_MAGIC);
    const lengthMatches = footer.readBigUInt64LE(8) === BigInt(payloadBytes.length);
    if (
      !magicMatches ||
      !lengthMatches ||
      !parsed.ok ||
      parsed.payloadLength !== payloadBytes.length ||
      parsed.prefixLength !== prefix.length ||
      !parsed.payload.equals(payloadBytes)
    ) {
      pushCheck(
        checks,
        "payload.gbpayld1_trailer_assembly_footer",
        false,
        `source=${source}; magicMatches=${magicMatches}; lengthMatches=${lengthMatches}; parsed=${JSON.stringify({ ok: parsed.ok, reason: parsed.reason, payloadLength: parsed.payloadLength, prefixLength: parsed.prefixLength })}`,
      );
      return;
    }
    pushCheck(
      checks,
      "payload.gbpayld1_trailer_assembly_footer",
      true,
      `assembled ${source} with GBPAYLD1 + u64le length=${payloadBytes.length}; disk footer parsed magic=GBPAYLD1 length=${parsed.payloadLength}; prefix=${parsed.prefixLength}; payload bytes matched`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    pushCheck(
      checks,
      "payload.gbpayld1_trailer_assembly_footer",
      false,
      `source=${source}; trailer_roundtrip_failed:${boundedText(message)}`,
    );
  }
}

async function appendPayloadCheck(checks, options, scratchRoot) {
  if (options.payload !== undefined) {
    if (!isRegularFile(options.payload)) {
      pushCheck(checks, "payload.fixture_zip", false, `payload_absent:${options.payload}`);
      pushCheck(checks, "payload.gbpayld1_trailer_assembly_footer", false, `payload_absent:${options.payload}`);
      return null;
    }
    pushCheck(checks, "payload.fixture_zip", true, `provided payload:${options.payload}`);
    try {
      const bytes = await readFile(options.payload);
      await appendPayloadTrailerCheck(checks, bytes, scratchRoot, `provided payload:${options.payload}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pushCheck(
        checks,
        "payload.gbpayld1_trailer_assembly_footer",
        false,
        `provided_payload_unreadable:${boundedText(message)}`,
      );
    }
    return options.payload;
  }
  try {
    const entries = await buildMinimalPayloadEntries({
      tauriPath: options.tauri,
      helperPath: options.helper,
    });
    const archive = buildStoredZip(entries);
    const archivePath = join(scratchRoot, "payload.zip");
    await writeFile(archivePath, archive);
    const entryNames = listZipEntryNames(archive);
    const required = entries.map((entry) => entry.name);
    const missing = required.filter((name) => !entryNames.includes(name));
    if (missing.length > 0) {
      pushCheck(checks, "payload.fixture_zip", false, `payload_entries_missing:${missing.join(",")}`);
      return null;
    }
    pushCheck(
      checks,
      "payload.fixture_zip",
      true,
      `built minimal stored ZIP with ${entryNames.length} entries: ${required.join(", ")}`,
    );
    await appendPayloadTrailerCheck(checks, archive, scratchRoot, "minimal stored ZIP payload");
    return archivePath;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    pushCheck(checks, "payload.fixture_zip", false, `payload_build_failed:${boundedText(message)}`);
    pushCheck(
      checks,
      "payload.gbpayld1_trailer_assembly_footer",
      false,
      `payload_build_failed:${boundedText(message)}`,
    );
    return null;
  }
}

function appendHelperVersionCheck(checks, helperPath) {
  if (!isRegularFile(helperPath)) {
    pushCheck(checks, "helper.version_smoke", false, `binary_absent:${helperPath}`);
    return;
  }
  const result = runCommand(helperPath, ["version"], { timeout: 30_000 });
  if (result.error !== undefined || result.status !== 0) {
    pushCheck(checks, "helper.version_smoke", false, commandFailureDetail(result, "helper_version_failed"));
    return;
  }
  let document;
  try {
    document = JSON.parse(result.stdout);
  } catch {
    pushCheck(checks, "helper.version_smoke", false, `helper_version_stdout_not_json:${boundedText(result.stdout)}`);
    return;
  }
  const issues = [];
  if (document.ok !== true) issues.push("ok_not_true");
  if (document.crtStatic !== true) issues.push("crtStatic_not_true");
  if (document.schema !== "gamebuddy-win-helper/v1") issues.push(`schema_${String(document.schema)}`);
  if (document.target !== "x86_64-pc-windows-msvc") issues.push(`target_${String(document.target)}`);
  if (typeof document.version !== "string" || document.version.length === 0) {
    issues.push("version_absent");
  }
  if (!Array.isArray(document.commands)) {
    issues.push("commands_not_array");
  } else {
    const missingCommands = REQUIRED_HELPER_COMMANDS.filter((command) => !document.commands.includes(command));
    if (missingCommands.length > 0) {
      issues.push(`missing_commands:${missingCommands.join(",")}`);
    }
  }
  if (result.stderr.trim().length > 0) issues.push("stderr_not_empty");
  if (issues.length > 0) {
    pushCheck(checks, "helper.version_smoke", false, issues.join("; "));
    return;
  }
  pushCheck(
    checks,
    "helper.version_smoke",
    true,
    `ok=true schema=${document.schema} version=${document.version} crtStatic=true commands=${document.commands.length} including reclaim-stale-lock, reparse-inspector, pick-folder, voice-capture, voice-playback`,
  );
}

function appendSetupChecks(checks, setupPath, scratchRoot, payloadPath) {
  if (!isRegularFile(setupPath)) {
    const absent = `binary_absent:${setupPath}`;
    pushCheck(checks, "setup.version_flag_usage_invalid", false, absent);
    pushCheck(checks, "setup.invalid_args_usage_invalid", false, absent);
    pushCheck(checks, "setup.relative_local_application_data_refusal", false, absent);
    pushCheck(checks, "setup.update_active_marker_refusal", false, absent);
    return;
  }
  const versionResult = runCommand(setupPath, ["--version"], { cwd: scratchRoot, timeout: 30_000 });
  if (setupFailureMatches(versionResult, 1, "installer_usage_invalid")) {
    pushCheck(
      checks,
      "setup.version_flag_usage_invalid",
      true,
      "exit=1 stdout empty stderr=installer_usage_invalid (bare --version requires a display-version value)",
    );
  } else {
    pushCheck(
      checks,
      "setup.version_flag_usage_invalid",
      false,
      commandFailureDetail(versionResult, "expected exit=1 stderr=installer_usage_invalid"),
    );
  }

  const invalidFailures = [];
  for (const args of INVALID_SETUP_ARGUMENT_CASES) {
    const result = runCommand(setupPath, [...args], { cwd: scratchRoot, timeout: 30_000 });
    if (!setupFailureMatches(result, 1, "installer_usage_invalid")) {
      invalidFailures.push(`${JSON.stringify(args)} -> ${commandFailureDetail(result, "expected_usage_invalid")}`);
    }
  }
  if (invalidFailures.length === 0) {
    pushCheck(
      checks,
      "setup.invalid_args_usage_invalid",
      true,
      `examined ${INVALID_SETUP_ARGUMENT_CASES.length} invalid argument shapes; all exit=1 stdout empty stderr=installer_usage_invalid`,
    );
  } else {
    pushCheck(checks, "setup.invalid_args_usage_invalid", false, invalidFailures.join(" | "));
  }
  return async () => {
    const relativeCwd = join(scratchRoot, "relative-cwd");
    await mkdir(relativeCwd, { recursive: true });
    const relativeResult = runCommand(setupPath, ["install", "--local-application-data", "relative\\local-app-data"], {
      cwd: relativeCwd,
      timeout: 30_000,
    });
    let createdEntries = [];
    try {
      createdEntries = await readdir(relativeCwd);
    } catch (error) {
      createdEntries = [`<read_error:${error?.code ?? error}>`];
    }
    if (setupFailureMatches(relativeResult, 1, "installer_program_root_unavailable") && createdEntries.length === 0) {
      pushCheck(
        checks,
        "setup.relative_local_application_data_refusal",
        true,
        "exit=1 stdout empty stderr=installer_program_root_unavailable; created entries in scratch cwd=0",
      );
    } else {
      pushCheck(
        checks,
        "setup.relative_local_application_data_refusal",
        false,
        `${commandFailureDetail(relativeResult, "expected exit=1 stderr=installer_program_root_unavailable")}; createdEntries=[${createdEntries.join(", ")}]`,
      );
    }

    const localRoot = scratchRoot;
    const programRoot = join(localRoot, "Programs", "GameBuddy");
    await mkdir(programRoot, { recursive: true });
    await writeFile(join(programRoot, ".update-active"), "active", "utf8");
    const beforeTree = await snapshotDirectoryTree(localRoot);
    const markerArgs = ["install", "--local-application-data", localRoot];
    if (payloadPath && isRegularFile(payloadPath)) {
      markerArgs.push("--payload", payloadPath);
    }
    const markerResult = runCommand(setupPath, markerArgs, {
      cwd: scratchRoot,
      timeout: 30_000,
    });
    const afterTree = await snapshotDirectoryTree(localRoot);
    const expectedMarkerStderr =
      "installer_product_running\nClose GameBuddy (an update is in progress) and run Setup again. Nothing was changed.";
    const treeUnchanged = JSON.stringify(beforeTree) === JSON.stringify(afterTree);
    const noExtraction =
      !existsSync(join(programRoot, "current.json")) &&
      !existsSync(join(programRoot, "release.json")) &&
      !existsSync(join(programRoot, "uninstall")) &&
      !existsSync(join(localRoot, "GameBuddy"));
    if (setupFailureMatches(markerResult, 1, expectedMarkerStderr) && treeUnchanged && noExtraction) {
      pushCheck(
        checks,
        "setup.update_active_marker_refusal",
        true,
        "exit=1 stdout empty stderr=installer_product_running with update-in-progress detail; payload not extracted; pre-existing marker tree unchanged",
      );
    } else {
      pushCheck(
        checks,
        "setup.update_active_marker_refusal",
        false,
        `${commandFailureDetail(markerResult, `expected exit=1 stderr=${JSON.stringify(expectedMarkerStderr)}`)}; treeUnchanged=${treeUnchanged}; noExtraction=${noExtraction}`,
      );
    }
  };
}

function appendCargoTestChecks(checks) {
  const crateDir = join(REPOSITORY_ROOT, "desktop", "setup-rs");
  const manifestPath = join(crateDir, "Cargo.toml");
  if (!isRegularFile(manifestPath)) {
    pushCheck(checks, "setup-rs.cargo_test_locked_offline", false, `cargo_manifest_absent:${manifestPath}`);
    return;
  }
  const result = runCommand("cargo", ["test", "--locked", "--offline"], {
    cwd: crateDir,
    timeout: 300_000,
  });
  const summary = parseCargoTestSummary(`${result.stdout}\n${result.stderr}`);
  if (
    result.error !== undefined ||
    result.status !== 0 ||
    summary.binaries === 0 ||
    !summary.allOk ||
    summary.failed !== 0 ||
    summary.passed === 0 ||
    !summary.lifecycleMatrix
  ) {
    pushCheck(
      checks,
      "setup-rs.cargo_test_locked_offline",
      false,
      `${commandFailureDetail(result, "cargo_test_failed")}; summary=${JSON.stringify(summary)}`,
    );
    return;
  }
  pushCheck(
    checks,
    "setup-rs.cargo_test_locked_offline",
    true,
    `cargo test --locked --offline: ${summary.passed} passed, ${summary.failed} failed, ${summary.ignored} ignored across ${summary.binaries} test binaries; tests/lifecycle_matrix.rs executed with isolated scratch dirs and in-memory RegistrationStore`,
  );
}

async function appendDesktopTauriLaunchUrlCheck(checks, tauriPath, scratchRoot) {
  if (!isRegularFile(tauriPath)) {
    pushCheck(checks, "desktop-tauri.launch_url_stays_alive", false, `tauri_binary_missing:${tauriPath}`);
    return;
  }
  const webviewRoot = join(scratchRoot, "tauri-webview2");
  const localRoot = join(scratchRoot, "tauri-localappdata");
  const appDataRoot = join(scratchRoot, "tauri-appdata");
  const profileRoot = join(scratchRoot, "tauri-profile");
  await Promise.all([
    mkdir(webviewRoot, { recursive: true }),
    mkdir(localRoot, { recursive: true }),
    mkdir(appDataRoot, { recursive: true }),
    mkdir(profileRoot, { recursive: true }),
  ]);

  let bootstrapRequests = 0;
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/composed-reference-game/v1/bootstrap") {
      bootstrapRequests += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": "gb_composed_reference_game_session=acceptance-session-token; Path=/; HttpOnly; SameSite=Strict",
      });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body>acceptance</body></html>");
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const launchUrl = `http://127.0.0.1:${port}/#profile=composed-reference-game&boot=0123456789abcdef0123456789abcdef`;

  let child = null;
  let stderr = "";
  let exitedEarly = false;
  let exitCode = null;
  let exitSignal = null;
  try {
    child = spawn(tauriPath, ["--launch-url", launchUrl], {
      cwd: scratchRoot,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        LOCALAPPDATA: localRoot,
        APPDATA: appDataRoot,
        USERPROFILE: profileRoot,
        WEBVIEW2_USER_DATA_FOLDER: webviewRoot,
      },
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2048) stderr += chunk;
    });
    child.once("exit", (code, signal) => {
      exitedEarly = true;
      exitCode = code;
      exitSignal = signal;
    });

    const bootstrapDeadline = Date.now() + 5_000;
    while (!exitedEarly && bootstrapRequests === 0 && Date.now() < bootstrapDeadline) {
      await new Promise((done) => setTimeout(done, 50));
    }
    if (!exitedEarly && bootstrapRequests > 0) {
      await new Promise((done) => setTimeout(done, 500));
    }

    const alive = !exitedEarly && child.exitCode === null && child.signalCode === null && bootstrapRequests >= 1;
    pushCheck(
      checks,
      "desktop-tauri.launch_url_stays_alive",
      alive,
      alive
        ? `bootstrapRequests=${bootstrapRequests}; survived 500ms dwell without host-exit-watch termination`
        : `bootstrapRequests=${bootstrapRequests}; exitedEarly=${exitedEarly}; exitCode=${String(exitCode)}; signal=${String(exitSignal)}; stderr=${boundedText(stderr.trim())}`,
    );
  } finally {
    if (child !== null && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      runCommand("taskkill", ["/PID", String(child.pid), "/T", "/F"], { timeout: 10_000 });
      await Promise.race([once(child, "close"), new Promise((done) => setTimeout(done, 2_000))]);
    }
    await new Promise((done) => server.close(() => done()));
  }
}

export function summarizeChecks({ checks, notMeasured, isolation, tools }) {
  const passed = checks.filter((check) => check.status === "passed").length;
  const failed = checks.filter((check) => check.status === "failed").length;
  const examined = checks.length;
  return {
    schema: SCHEMA,
    ok: examined > 0 && failed === 0 && passed === examined,
    examined,
    passed,
    failed,
    notMeasured: Array.isArray(notMeasured) ? notMeasured : [],
    checks,
    isolation,
    tools: tools ?? {},
  };
}

function acceptanceVerdictError(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "verdict_not_object";
  }
  if (value.schema !== SCHEMA) return "verdict_schema_mismatch";
  if (!Number.isInteger(value.examined) || value.examined < 0) return "verdict_examined_invalid";
  if (!Number.isInteger(value.passed) || value.passed < 0) return "verdict_passed_invalid";
  if (!Number.isInteger(value.failed) || value.failed < 0) return "verdict_failed_invalid";
  if (value.examined !== value.passed + value.failed) return "verdict_counts_inconsistent";
  if (typeof value.ok !== "boolean") return "verdict_ok_invalid";
  if (value.ok !== (value.examined > 0 && value.failed === 0)) {
    return "verdict_ok_contradicts_failed";
  }
  if (!Array.isArray(value.notMeasured)) return "verdict_not_measured_invalid";
  for (const entry of value.notMeasured) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      entry.id.length === 0 ||
      typeof entry.reason !== "string" ||
      entry.reason.length === 0
    ) {
      return "verdict_not_measured_entry_invalid";
    }
  }
  if (!Array.isArray(value.checks)) return "verdict_checks_invalid";
  if (value.checks.length !== value.examined) return "verdict_checks_count_mismatch";
  for (const check of value.checks) {
    if (
      check === null ||
      typeof check !== "object" ||
      typeof check.id !== "string" ||
      check.id.length === 0 ||
      (check.status !== "passed" && check.status !== "failed") ||
      typeof check.detail !== "string"
    ) {
      return "verdict_check_invalid";
    }
  }
  const passedFromChecks = value.checks.filter((check) => check.status === "passed").length;
  const failedFromChecks = value.checks.filter((check) => check.status === "failed").length;
  if (passedFromChecks !== value.passed || failedFromChecks !== value.failed) {
    return "verdict_check_totals_mismatch";
  }
  if (value.isolation === null || typeof value.isolation !== "object" || Array.isArray(value.isolation)) {
    return "verdict_isolation_invalid";
  }
  if (value.tools === null || typeof value.tools !== "object" || Array.isArray(value.tools)) {
    return "verdict_tools_invalid";
  }
  return null;
}

export function parseAcceptanceVerdict(text) {
  if (typeof text !== "string") {
    return { valid: false, reason: "verdict_not_string", verdict: null };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { valid: false, reason: "verdict_json_invalid", verdict: null };
  }
  const reason = acceptanceVerdictError(value);
  if (reason !== null) {
    return { valid: false, reason, verdict: null };
  }
  return { valid: true, reason: null, verdict: value };
}

export async function runAcceptance(rawOptions = {}) {
  if (process.platform !== "win32") throw new Error("windows_required");
  const options = normalizeOptions(rawOptions);
  const checks = [];
  const before = snapshotRealState();
  const scratchRoot = await mkdtemp(join(tmpdir(), "gamebuddy-rust-acceptance-"));
  let dumpbinPath = null;
  let isolation = null;
  let cleanupError = null;
  try {
    dumpbinPath = findDumpbin();
    const payloadPath = await appendPayloadCheck(checks, options, scratchRoot);
    for (const [label, binaryPath] of [
      ["setup-rs", options.setupRs],
      ["desktop-tauri", options.tauri],
      ["helper", options.helper],
    ]) {
      checks.push(...inspectBinaryStaticChecks({ label, binaryPath, dumpbinPath }));
    }
    appendHelperVersionCheck(checks, options.helper);
    const setupTail = appendSetupChecks(checks, options.setupRs, scratchRoot, payloadPath);
    if (typeof setupTail === "function") await setupTail();
    await appendDesktopTauriLaunchUrlCheck(checks, options.tauri, scratchRoot);
    appendCargoTestChecks(checks);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    pushCheck(checks, "runner.unexpected_error", false, `unexpected_error:${boundedText(message)}`);
  } finally {
    let after = null;
    try {
      after = snapshotRealState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pushCheck(checks, "isolation.real_user_state_unchanged", false, `snapshot_failed:${boundedText(message)}`);
    }
    if (after !== null) {
      isolation = compareRealState(before, after);
      if (isolation.realStateUnchanged) {
        const preexisting =
          isolation.preexistingLabels.length > 0
            ? `; pre-existing untouched=[${isolation.preexistingLabels.join(", ")}]`
            : "";
        pushCheck(
          checks,
          "isolation.real_user_state_unchanged",
          true,
          `all ${isolation.filesystem.length} real filesystem paths and ${isolation.registry.length} HKCU keys unchanged; zero new files in LOCALAPPDATA/Desktop/StartMenu/HKCU${preexisting}`,
        );
      } else {
        pushCheck(
          checks,
          "isolation.real_user_state_unchanged",
          false,
          `changed real user state: [${isolation.changedLabels.join(", ")}]`,
        );
      }
    }
    try {
      await rm(scratchRoot, { recursive: true, force: true });
    } catch (error) {
      cleanupError = error;
    }
    const scratchRemoved = cleanupError === null && !existsSync(scratchRoot);
    if (isolation === null) {
      isolation = {
        realStateUnchanged: false,
        changedLabels: ["real_state_snapshot_unavailable"],
        preexistingLabels: [],
        filesystem: [],
        registry: [],
      };
    }
    isolation.scratchRootRemoved = scratchRemoved;
    isolation.scratchCleanupError =
      cleanupError === null
        ? null
        : boundedText(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
    pushCheck(
      checks,
      "isolation.scratch_root_removed",
      scratchRemoved,
      scratchRemoved
        ? "mkdtemp scratch root removed from OS temp; no scratch artifacts left behind"
        : `scratch root cleanup failed:${isolation.scratchCleanupError ?? "unknown"}${existsSync(scratchRoot) ? ` path=${scratchRoot}` : ""}`,
    );
  }
  return summarizeChecks({
    checks,
    notMeasured: NOT_MEASURED.map((entry) => ({ ...entry })),
    isolation,
    tools: { dumpbin: dumpbinPath },
  });
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const summary = await runAcceptance(options);
  const serialized = JSON.stringify(summary, null, 2);
  const verdict = parseAcceptanceVerdict(serialized);
  if (!verdict.valid) throw new Error(`acceptance_verdict_invalid:${verdict.reason}`);
  if (options.report !== undefined) {
    const reportPath = resolve(options.report);
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${serialized}\n`, "utf8");
  }
  process.stdout.write(`${serialized}\n`);
  process.exitCode = summary.ok ? 0 : 1;
}

const INVOKED_DIRECTLY =
  process.argv[1] !== undefined && resolve(process.argv[1]).toLowerCase() === SCRIPT_PATH.toLowerCase();

if (INVOKED_DIRECTLY) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`run-rust-acceptance_error:${boundedText(message)}\n`);
    process.exitCode = 1;
  }
}
