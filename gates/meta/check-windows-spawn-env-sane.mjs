#!/usr/bin/env node
/**
 * GATE: WINDOWS SPAWN ENV & DOTNET_CLI_HOME PATH HYGIENE.
 *
 * WHY: Two real failures silently broke child `pi.cmd` / `cmd.exe` spawning on Windows:
 *   1. `host/scripts/windows-native-dotnet.mjs` and `build-windows-af-unix-reparse-fixture.mjs`
 *      pointed `DOTNET_CLI_HOME` at `.tmp/windows-<helper>/dotnet-home` without setting
 *      `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0"`, leaking 130+ entries (13.5 KB) into `HKCU\Environment\Path`.
 *   2. Once `PATH` exceeded `cmd.exe`'s 8,191-char env limit, `cmd.exe` dropped `%PATH%` and failed
 *      every `.cmd` spawn with `'node' is not recognized`, while Reflect silently reported `completed`.
 *
 * WHAT THIS CHECKS:
 *   - Static source invariant across `host/scripts/` `.mjs` files: every file setting `DOTNET_CLI_HOME`
 *     must also set `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0"`.
 *   - On win32 (or via `--self-check`), inspects `PATH` for leaked `\.tmp\.*\dotnet-home\.dotnet\tools`
 *     entries and checks total length against `cmd.exe`'s 8,191-char ceiling (warning margin at 7,500).
 *
 * red-proof: inject  `--self-check` verifies synthetic missing `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH`
 *   and synthetic leaked/oversized PATH entries are both flagged, while clean inputs pass.
 */
// source-invariant: every DOTNET_CLI_HOME setter in host/scripts must suppress global tool PATH mutation
// source-expiry: 2027-12-31
export const gateDeclaration = {
  id: "check-windows-spawn-env-sane",
  domain: "meta",
  tier: "l0",
  kind: "contract",
};

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const HOST_SCRIPTS_DIR = join(REPO_ROOT, "host", "scripts");
export const CMD_PATH_CEILING = 8191;
export const CMD_PATH_WARN_LIMIT = 7500;
const LEAKED_DOTNET_TOOLS_PATTERN = /\\\.tmp\\.*\\dotnet-home\\\.dotnet\\tools\\?$/iu;

export function inspectDotnetCliHomeSource(fileName, sourceText) {
  const code = withoutComments(sourceText);
  const findings = [];
  if (/\bDOTNET_CLI_HOME\s*:/u.test(code)) {
    if (!/\bDOTNET_ADD_GLOBAL_TOOLS_TO_PATH\s*:\s*["']0["']/u.test(code)) {
      findings.push({
        code: "dotnet_cli_home_missing_path_optout",
        target: fileName,
        detail: `${fileName} sets DOTNET_CLI_HOME without DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0"`,
      });
    }
  }
  return findings;
}

export function inspectWindowsPathValue(pathValue, label = "process.env.PATH") {
  const findings = [];
  const raw = typeof pathValue === "string" ? pathValue : "";
  const entries = raw.split(";").filter((entry) => entry.trim().length > 0);
  const leaked = entries.filter((entry) => LEAKED_DOTNET_TOOLS_PATTERN.test(entry.trim()));
  if (leaked.length > 0) {
    findings.push({
      code: "leaked_dotnet_home_path_entries",
      target: label,
      detail: `${label} contains ${leaked.length} leaked .tmp dotnet-home tools entries (first: ${leaked[0]})`,
    });
  }
  if (raw.length > CMD_PATH_WARN_LIMIT) {
    findings.push({
      code: raw.length > CMD_PATH_CEILING ? "path_exceeds_cmd_limit" : "path_near_cmd_limit",
      target: label,
      detail: `${label} length ${raw.length} exceeds ${raw.length > CMD_PATH_CEILING ? CMD_PATH_CEILING : CMD_PATH_WARN_LIMIT} chars`,
    });
  }
  return { examined: entries.length, length: raw.length, leakedCount: leaked.length, findings };
}

function runSelfCheck() {
  const badSource = inspectDotnetCliHomeSource("bad.mjs", 'const env = { DOTNET_CLI_HOME: "/tmp/h" };');
  const goodSource = inspectDotnetCliHomeSource(
    "good.mjs",
    'const env = { DOTNET_CLI_HOME: "/tmp/h", DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0" };',
  );
  const dirtyEntries = Array.from(
    { length: 150 },
    (_, i) => `E:\\projects\\foo\\.tmp\\run-${String(i).padStart(3, "0")}\\dotnet-home\\.dotnet\\tools`,
  );
  const badPath = inspectWindowsPathValue(dirtyEntries.join(";"), "synthetic.PATH");
  const goodPath = inspectWindowsPathValue("D:\\Program Files\\nodejs;C:\\Windows\\System32", "clean.PATH");
  const findings = [...badSource, ...goodSource, ...badPath.findings, ...goodPath.findings];
  const ok =
    badSource.some((f) => f.code === "dotnet_cli_home_missing_path_optout") &&
    goodSource.length === 0 &&
    badPath.findings.some((f) => f.code === "leaked_dotnet_home_path_entries") &&
    badPath.findings.some((f) => f.code === "path_near_cmd_limit" || f.code === "path_exceeds_cmd_limit") &&
    goodPath.findings.length === 0;
  console.log(
    `windows_spawn_env_self_check examined 4 · findings ${findings.length} · ok=${ok} (${findings.map((f) => f.code).join(",")})`,
  );
  return ok ? 0 : 1;
}

function main() {
  if (process.argv.includes("--self-check")) {
    process.exitCode = runSelfCheck();
    return;
  }
  const scriptFiles = readdirSync(HOST_SCRIPTS_DIR)
    .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    .sort();
  const findings = [];
  let dotnetSettersExamined = 0;
  for (const name of scriptFiles) {
    const text = readFileSync(join(HOST_SCRIPTS_DIR, name), "utf8");
    if (/\bDOTNET_CLI_HOME\s*:/u.test(text)) dotnetSettersExamined += 1;
    findings.push(...inspectDotnetCliHomeSource(`host/scripts/${name}`, text));
  }
  let pathSummary = "path=skipped(non-win32)";
  if (process.platform === "win32") {
    const pathCheck = inspectWindowsPathValue(process.env.PATH ?? process.env.Path ?? "", "process.env.PATH");
    findings.push(...pathCheck.findings);
    pathSummary = `path_len=${pathCheck.length} entries=${pathCheck.examined} leaked=${pathCheck.leakedCount}`;
  }
  console.log(
    `check-windows-spawn-env-sane: scripts_examined=${scriptFiles.length} dotnet_setters=${dotnetSettersExamined} ${pathSummary} findings=${findings.length}`,
  );
  for (const finding of findings) {
    console.error(`  [${finding.code}] ${finding.detail}`);
  }
  if (findings.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
