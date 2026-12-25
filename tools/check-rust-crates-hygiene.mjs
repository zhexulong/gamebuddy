#!/usr/bin/env node
/**
 * Rust crate hygiene gate: every Cargo.toml under the Wave 2a native roots pairs with a Cargo.lock and a pinned
 * concrete rust-toolchain.toml channel, and declares only permissive licences.
 *
 * POPULATION is the filesystem scan of `host/native-rs/` and `desktop-tauri/` (build-output directories skipped).
 * A missing lockfile, missing or floating toolchain channel, missing licence, disallowed copyleft licence, or
 * unparseable lockfile is a finding. Crate counts and duplicate `windows`/`windows-core`/`windows-sys` major
 * versions are reported as information only.
 *
 * `examined N` and a JSON summary are printed; exit 0 passes, 1 on findings, 2 when no manifest was examined.
 * `--self-test` proves the red fixture cases (GPL, missing license, missing Cargo.lock, floating channel) exit 1 and
 * the good fixture exits 0.
 */
// source-invariant: every Cargo manifest under the Wave 2a native roots must pair with a sibling Cargo.lock, a concrete pinned rust-toolchain.toml channel and only permissive license declarations, which no compiler relates across these files.
// source-expiry: when Cargo metadata for these crates is generated and enforced by a shared schema or toolchain policy that owns licence, lockfile and channel checks.
// red-proof: self-check the built-in --self-test fixtures drive a synthetic GPL declaration, missing Cargo.lock and floating stable toolchain to exit 1 while the good fixture exits 0 (tools/check-rust-crates-hygiene.mjs)
// red-proof-debt: its red fixtures run inside --self-test instead of a sibling suite file, so the audit's suite reader finds no suite to execute
// red-proof-expiry: when a sibling check-rust-crates-hygiene.test.mjs suite is wired into package.json and the tool-test corpus

export const gateDeclaration = {
  id: "check-rust-crates-hygiene",
  domain: "arch",
  tier: "l0",
  kind: "contract",
};

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_ROOTS = ["host/native-rs", "desktop/setup-rs", "desktop-tauri"];
const SKIPPED_DIRECTORIES = new Set(["target", ".git", "node_modules"]);
const PERMISSIVE_LICENSE_IDS = new Set(
  "mit apache-2.0 isc bsd-2-clause bsd-3-clause 0bsd zlib unicode-3.0 unicode-dfs-2016 mpl-2.0 mit-0".split(" "),
);
const FLOATING_CHANNELS = new Set(["stable", "beta", "nightly"]);
const CONCRETE_CHANNEL = /^(?:\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9.-]+)?|nightly-\d{4}-\d{2}-\d{2})$/u;
const WINDOWS_MAJOR_FAMILIES = new Set(["windows", "windows-core", "windows-sys"]);

const normalize = (value) => value.replaceAll("\\", "/");

function stripTomlComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote === '"' && character === "\\") {
      index += 1;
      continue;
    }
    if (quote === null && (character === '"' || character === "'")) {
      quote = character;
      continue;
    }
    if (character === quote) {
      quote = null;
      continue;
    }
    if (quote === null && character === "#") return line.slice(0, index);
  }
  return line;
}

function tomlString(raw) {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
    return value.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return null;
}

function parseSections(text) {
  const sections = new Map();
  let section = "";
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === "") continue;
    const header = /^\[([^\]]+)\]$/u.exec(line);
    if (header !== null) {
      section = header[1].trim();
      continue;
    }
    if (line.startsWith("[[")) continue;
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/u.exec(line);
    if (pair === null) continue;
    let bucket = sections.get(section);
    if (bucket === undefined) {
      bucket = new Map();
      sections.set(section, bucket);
    }
    bucket.set(pair[1], pair[2].trim());
  }
  return sections;
}

function manifestFacts(text) {
  const sections = parseSections(text);
  const pkg = sections.get("package") ?? new Map();
  const workspacePackage = sections.get("workspace.package") ?? new Map();
  const licenseRaw = pkg.get("license") ?? null;
  const license = licenseRaw === null ? null : tomlString(licenseRaw);
  const workspaceRef = pkg.get("license.workspace") ?? null;
  const workspaceInherited =
    workspaceRef === "true" || (licenseRaw !== null && /^\{[^}]*workspace\s*=\s*true/gu.test(licenseRaw));
  const workspaceLicenseRaw = workspacePackage.get("license") ?? null;
  const nameRaw = pkg.get("name") ?? null;
  return {
    name: nameRaw === null ? null : tomlString(nameRaw),
    license,
    workspaceInherited,
    workspaceLicense: workspaceLicenseRaw === null ? null : tomlString(workspaceLicenseRaw),
  };
}

function resolveLicense({ root, crateDir, facts }) {
  if (facts.license !== null) return facts.license;
  if (!facts.workspaceInherited) return null;
  if (facts.workspaceLicense !== null) return facts.workspaceLicense;
  let directory = dirname(crateDir);
  while (true) {
    const candidate = join(directory, "Cargo.toml");
    if (existsSync(candidate)) {
      const ancestor = manifestFacts(readFileSync(candidate, "utf8"));
      if (ancestor.workspaceLicense !== null) return ancestor.workspaceLicense;
    }
    if (resolve(directory) === resolve(root)) return null;
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function analyzeLicense(raw) {
  if (raw === null || raw.trim() === "")
    return { code: "license_missing", detail: "Cargo.toml [package] declares no license" };
  const tokens = raw.replaceAll(/[()]/gu, " ").split(/\s+/u).filter(Boolean);
  const copyleft = [];
  const unknown = [];
  let sawIdentifier = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const upper = token.toUpperCase();
    if (upper === "WITH") {
      index += 1;
      continue;
    }
    if (upper === "OR" || upper === "AND") continue;
    sawIdentifier = true;
    if (/gpl|sspl/iu.test(token)) copyleft.push(token);
    else if (!PERMISSIVE_LICENSE_IDS.has(token.toLowerCase())) unknown.push(token);
  }
  if (!sawIdentifier) return { code: "license_missing", detail: "license expression names no licence identifier" };
  if (copyleft.length > 0)
    return {
      code: "license_copyleft_disallowed",
      detail: `copyleft licence declaration is forbidden: ${copyleft.join(", ")}`,
    };
  if (unknown.length > 0)
    return {
      code: "license_not_permissive",
      detail: `licence identifiers are outside the permissive allowlist: ${unknown.join(", ")}`,
    };
  return null;
}

function parseToolchain(text) {
  const toolchain = parseSections(text).get("toolchain");
  if (toolchain === undefined) return { channel: null, targets: [] };
  const channelRaw = toolchain.get("channel") ?? null;
  const targetsRaw = toolchain.get("targets") ?? "";
  return {
    channel: channelRaw === null ? null : tomlString(channelRaw),
    targets: [...targetsRaw.matchAll(/["']([^"']+)["']/gu)].map((match) => match[1]),
  };
}

function isPinnedChannel(channel) {
  if (typeof channel !== "string" || channel.trim() === "") return false;
  if (FLOATING_CHANNELS.has(channel.trim().toLowerCase())) return false;
  return CONCRETE_CHANNEL.test(channel.trim());
}

function findToolchain({ root, crateDir }) {
  let directory = crateDir;
  while (true) {
    const candidate = join(directory, "rust-toolchain.toml");
    if (existsSync(candidate)) return candidate;
    if (resolve(directory) === resolve(root)) return null;
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function parseLockfile(text) {
  const packages = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === "[[package]]") {
      current = { name: null, version: null };
      packages.push(current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("[[")) {
      current = null;
      continue;
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/u.exec(line);
    if (pair === null) continue;
    if (pair[1] === "name") current.name = tomlString(pair[2]);
    else if (pair[1] === "version") current.version = tomlString(pair[2]);
  }
  return packages;
}

function windowsInfo(packages) {
  const crates = packages
    .filter((entry) => typeof entry.name === "string" && /^windows(?:[-_.]|$)/iu.test(entry.name))
    .map((entry) => `${entry.name}@${entry.version}`);
  const majorsByFamily = new Map();
  for (const entry of packages) {
    if (!WINDOWS_MAJOR_FAMILIES.has(entry.name)) continue;
    const major = String(entry.version).split(".")[0];
    const majors = majorsByFamily.get(entry.name) ?? [];
    if (!majors.includes(major)) majors.push(major);
    majorsByFamily.set(entry.name, majors);
  }
  const duplicateMajors = [...majorsByFamily]
    .filter(([, majors]) => majors.length > 1)
    .map(([name, majors]) => `${name}:${majors.sort().join(",")}`);
  return { crates, duplicateMajors };
}

function listManifests({ root, rootRelative }) {
  const absoluteRoot = resolve(root, rootRelative);
  const manifests = [];
  const findings = [];
  if (!existsSync(absoluteRoot)) {
    findings.push({
      code: "scan_root_missing",
      path: rootRelative,
      detail: `scan root ${rootRelative} does not exist`,
    });
    return { manifests, findings };
  }
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      findings.push({
        code: "scan_root_unreadable",
        path: normalize(relative(root, directory)),
        detail: `could not read directory: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(path);
      } else if (entry.isFile() && entry.name === "Cargo.toml") {
        manifests.push(path);
      }
    }
  };
  walk(absoluteRoot);
  return { manifests, findings };
}

function inspectManifest({ root, manifestPath, findings }) {
  const manifest = normalize(relative(root, manifestPath));
  const crateDir = dirname(manifestPath);
  let manifestText;
  try {
    manifestText = readFileSync(manifestPath, "utf8");
  } catch (error) {
    findings.push({
      code: "manifest_unreadable",
      path: manifest,
      detail: `could not read Cargo.toml: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { manifest, license: null, toolchain: null, lockfile: null };
  }
  const facts = manifestFacts(manifestText);
  const license = resolveLicense({ root, crateDir, facts });
  const licenseProblem = analyzeLicense(license);
  if (licenseProblem !== null)
    findings.push({ code: licenseProblem.code, path: manifest, detail: licenseProblem.detail });

  const toolchainPath = findToolchain({ root, crateDir });
  let toolchain = null;
  if (toolchainPath === null) {
    findings.push({
      code: "toolchain_missing",
      path: manifest,
      detail: "rust-toolchain.toml must exist at or above the crate directory",
    });
  } else {
    const toolchainRelative = normalize(relative(root, toolchainPath));
    let toolchainText = null;
    try {
      toolchainText = readFileSync(toolchainPath, "utf8");
    } catch (error) {
      findings.push({
        code: "toolchain_unreadable",
        path: toolchainRelative,
        detail: `could not read rust-toolchain.toml: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    if (toolchainText !== null) {
      const parsed = parseToolchain(toolchainText);
      toolchain = { file: toolchainRelative, channel: parsed.channel, targets: parsed.targets };
      if (parsed.channel === null || parsed.channel.trim() === "")
        findings.push({
          code: "toolchain_channel_missing",
          path: toolchainRelative,
          detail: "rust-toolchain.toml [toolchain] declares no channel",
        });
      else if (!isPinnedChannel(parsed.channel))
        findings.push({
          code: "toolchain_channel_not_pinned",
          path: toolchainRelative,
          detail: `channel "${parsed.channel}" floats; pin a concrete Rust release`,
        });
    }
  }

  const lockPath = join(crateDir, "Cargo.lock");
  const lockRelative = normalize(relative(root, lockPath));
  let lockfile = null;
  if (!existsSync(lockPath)) {
    findings.push({
      code: "cargo_lock_missing",
      path: lockRelative,
      detail: "Cargo.lock must sit beside Cargo.toml",
    });
  } else {
    let lockText = null;
    try {
      lockText = readFileSync(lockPath, "utf8");
    } catch (error) {
      findings.push({
        code: "cargo_lock_unreadable",
        path: lockRelative,
        detail: `could not read Cargo.lock: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    if (lockText !== null) {
      const packages = parseLockfile(lockText);
      if (packages.length === 0 || packages.some((entry) => entry.name === null || entry.version === null))
        findings.push({
          code: "cargo_lock_unreadable",
          path: lockRelative,
          detail: "Cargo.lock does not contain readable [[package]] entries",
        });
      else
        lockfile = {
          file: lockRelative,
          crates: packages.length,
          windows: windowsInfo(packages),
        };
    }
  }

  return { manifest, name: facts.name, license, toolchain, lockfile };
}

function buildChecks(examined, findings) {
  const hasPrefix = (prefix) => findings.some((finding) => finding.code.startsWith(prefix));
  const statusFor = (prefix) => (hasPrefix(prefix) ? "failed" : examined === 0 ? "blocked" : "passed");
  return [
    {
      id: "manifest_license_permissive",
      status: statusFor("license_"),
      detail: `${findings.filter((finding) => finding.code.startsWith("license_")).length} failing manifest(s)`,
    },
    {
      id: "toolchain_channel_pinned",
      status: statusFor("toolchain_"),
      detail: `${findings.filter((finding) => finding.code.startsWith("toolchain_")).length} failing toolchain file(s)`,
    },
    {
      id: "cargo_lock_present",
      status: statusFor("cargo_lock_"),
      detail: `${findings.filter((finding) => finding.code.startsWith("cargo_lock_")).length} failing lockfile(s)`,
    },
    {
      id: "scan_population",
      status: examined === 0 || hasPrefix("scan_") || hasPrefix("manifest_unreadable") ? "failed" : "passed",
      detail: `${examined} Cargo.toml manifest(s) examined`,
    },
  ];
}

export function auditRustCratesHygiene({ root = REPOSITORY_ROOT, roots = SCAN_ROOTS } = {}) {
  const findings = [];
  const manifestPaths = [];
  for (const rootRelative of roots) {
    const listed = listManifests({ root, rootRelative });
    findings.push(...listed.findings);
    manifestPaths.push(...listed.manifests);
  }
  manifestPaths.sort();
  const crates = manifestPaths.map((manifestPath) => inspectManifest({ root, manifestPath, findings }));
  const examined = manifestPaths.length;
  const status = examined === 0 ? "blocked" : findings.length === 0 ? "passed" : "failed";
  return { examined, crates, findings, checks: buildChecks(examined, findings), status };
}

export function buildReport(result) {
  return {
    gate: gateDeclaration.id,
    status: result.status,
    population: result.examined,
    examined: result.examined,
    findings: result.findings,
    checks: result.checks,
    crates: result.crates,
  };
}

function buildFixture(baseDir, options) {
  const crateDir = join(baseDir, "host", "native-rs", "gamebuddy-win-helper");
  for (const scanRoot of SCAN_ROOTS) mkdirSync(join(baseDir, scanRoot), { recursive: true });
  mkdirSync(crateDir, { recursive: true });
  const manifestLines = [
    "[package]",
    'name = "gamebuddy-win-helper"',
    'version = "0.1.0"',
    'edition = "2021"',
    "publish = false",
  ];
  if (options.license !== null) manifestLines.push(`license = "${options.license}"`);
  writeFileSync(join(crateDir, "Cargo.toml"), `${manifestLines.join("\n")}\n`);
  writeFileSync(
    join(crateDir, "rust-toolchain.toml"),
    `[toolchain]\nchannel = "${options.channel}"\ntargets = ["x86_64-pc-windows-msvc"]\n`,
  );
  if (options.lockfile)
    writeFileSync(
      join(crateDir, "Cargo.lock"),
      `version = 4\n\n[[package]]\nname = "gamebuddy-win-helper"\nversion = "0.1.0"\n`,
    );
}

function parseReport(stdout) {
  for (const line of String(stdout).split(/\r?\n/u).reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.gate === "string") return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

function runSelfTest() {
  const tempRoot = mkdtempSync(join(tmpdir(), "gamebuddy-rust-hygiene-"));
  const scriptPath = fileURLToPath(import.meta.url);
  const fixtures = [
    {
      name: "good",
      options: { license: "MIT OR Apache-2.0", lockfile: true, channel: "1.99.0" },
      expected: { status: 0, code: null },
    },
    {
      name: "gpl-license",
      options: { license: "GPL-3.0-or-later", lockfile: true, channel: "1.99.0" },
      expected: { status: 1, code: "license_copyleft_disallowed" },
    },
    {
      name: "missing-license",
      options: { license: null, lockfile: true, channel: "1.99.0" },
      expected: { status: 1, code: "license_missing" },
    },
    {
      name: "missing-lockfile",
      options: { license: "MIT OR Apache-2.0", lockfile: false, channel: "1.99.0" },
      expected: { status: 1, code: "cargo_lock_missing" },
    },
    {
      name: "floating-toolchain",
      options: { license: "MIT OR Apache-2.0", lockfile: true, channel: "stable" },
      expected: { status: 1, code: "toolchain_channel_not_pinned" },
    },
  ];
  let failures = 0;
  try {
    for (const fixture of fixtures) {
      const caseRoot = join(tempRoot, fixture.name);
      buildFixture(caseRoot, fixture.options);
      const run = spawnSync(process.execPath, [scriptPath, "--root", caseRoot], {
        encoding: "utf8",
        windowsHide: true,
      });
      const report = parseReport(run.stdout ?? "");
      const codes = (report?.findings ?? []).map((finding) => finding.code);
      const reportOk = report !== null && report.population === 1;
      const statusOk = run.status === fixture.expected.status;
      const verdictOk =
        fixture.expected.code === null
          ? report?.status === "passed" && codes.length === 0
          : report?.status === "failed" && codes.includes(fixture.expected.code);
      if (reportOk && statusOk && verdictOk) {
        process.stdout.write(`rust_hygiene_self_test case=${fixture.name} exit=${run.status} ok\n`);
      } else {
        failures += 1;
        process.stderr.write(
          `rust_hygiene_self_test_failed case=${fixture.name} exit=${String(run.status)} ` +
            `expected_exit=${fixture.expected.status} codes=${codes.join(",") || "none"} ` +
            `report=${JSON.stringify(report)}\n`,
        );
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  process.stdout.write(`rust_hygiene_self_test passed=${fixtures.length - failures} failed=${failures}\n`);
  return failures === 0 ? 0 : 1;
}

function main(argv) {
  if (argv.includes("--self-test")) return runSelfTest();
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 ? resolve(argv[rootIndex + 1] ?? "") : REPOSITORY_ROOT;
  const result = auditRustCratesHygiene({ root });
  process.stdout.write(`examined ${result.examined} Cargo.toml manifest(s)\n`);
  for (const finding of result.findings)
    process.stderr.write(`rust_hygiene_${finding.code}:${finding.path}: ${finding.detail}\n`);
  process.stdout.write(`${JSON.stringify(buildReport(result))}\n`);
  return result.status === "blocked" ? 2 : result.status === "failed" ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
