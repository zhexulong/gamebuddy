#!/usr/bin/env node
/**
 * `gamebuddy doctor --json` prints a stable, read-only preflight report.
 *
 * Usage and exit codes are documented in `formatUsage`; nothing under the
 * inspected tree or runtime root is written.
 */
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { doctorExitCode, runDoctor } from "./lib/gamebuddy-doctor.mjs";

const DEFAULT_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function formatUsage() {
  return [
    "gamebuddy doctor --json",
    "",
    "Read-only preflight aggregator for this GameBuddy checkout and local installation.",
    "It inspects installation and Mod deployment, deployment manifest, model profile,",
    "provider credential presence (never its value), helper availability, bridge pipe",
    "config, runtime Node compatibility, and running Stardew process count. Nothing is written.",
    "",
    "Usage:",
    "  node tools/gamebuddy.mjs doctor [--json] [options]",
    "  node tools/gamebuddy.mjs --help",
    "",
    "Options:",
    "  --json                 print stable JSON (schema gamebuddy-doctor/v1)",
    "  --repository-root <p>  checkout root to inspect (default: this repository)",
    "  --runtime-root <p>     runtime root holding settings/model-profiles.json",
    "  --mods-path <p>        Stardew Mods directory (default: GAMEBUDDY_STARDEW_MODS_DIR or fixture root)",
    "  --agent-dir <p>        identity pi-agent directory holding auth.json",
    "  --help                 show this help",
    "",
    "Exit codes:",
    "  0  overall status ok or attention",
    "  2  overall status blocked",
    "  1  invalid invocation or unexpected failure",
    "",
  ].join("\n");
}

function parseOptionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${flag}`);
  return value;
}

function parseDoctorArguments(argv) {
  const options = {
    json: false,
    help: false,
    repositoryRoot: DEFAULT_REPOSITORY_ROOT,
    runtimeRoot: null,
    modsPath: null,
    agentDir: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--repository-root") {
      options.repositoryRoot = resolve(parseOptionValue(argv, index, arg));
      index += 1;
    } else if (arg === "--runtime-root") {
      options.runtimeRoot = resolve(parseOptionValue(argv, index, arg));
      index += 1;
    } else if (arg === "--mods-path") {
      options.modsPath = resolve(parseOptionValue(argv, index, arg));
      index += 1;
    } else if (arg === "--agent-dir") {
      options.agentDir = resolve(parseOptionValue(argv, index, arg));
      index += 1;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function formatHuman(report) {
  const lines = [`overall ${report.overall}`];
  for (const entry of report.checks) {
    lines.push(`${entry.status.padEnd(12)} ${entry.id} - ${entry.detail}`);
    if (entry.remedy !== null) lines.push(`             remedy: ${entry.remedy}`);
  }
  return `${lines.join("\n")}\n`;
}

async function main(argv) {
  if (argv.length === 0) {
    process.stderr.write(formatUsage());
    return 1;
  }
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    process.stdout.write(formatUsage());
    return 0;
  }
  if (argv[0] !== "doctor") {
    process.stderr.write(`unknown command: ${argv[0]}\n${formatUsage()}`);
    return 1;
  }
  let options;
  try {
    options = parseDoctorArguments(argv.slice(1));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${formatUsage()}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(formatUsage());
    return 0;
  }
  const report = await runDoctor({
    repositoryRoot: options.repositoryRoot,
    runtimeRoot: options.runtimeRoot,
    modsPath: options.modsPath,
    agentDir: options.agentDir,
    env: process.env,
  });
  const output = options.json ? `${JSON.stringify(report, null, 2)}\n` : formatHuman(report);
  process.stdout.write(output);
  return doctorExitCode(report);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`gamebuddy doctor failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
