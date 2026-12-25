#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  CHECKPOINT_SCHEMA,
  inspectCheckpoint,
  listCheckpoints,
  refusal,
  resolveCheckpointStore,
  restoreCheckpoint,
  saveCheckpoint,
} from "./lib/live-checkpoint.mjs";

export const USAGE = `usage: node tools/live-checkpoint.mjs <command> [options]

  save    --name <id> --from-run <runDir> [--save-dir <dir>] [--store <dir>]
          [--save-name <name>] [--expected-farmhand-id <id>] [--total-days <n>]
          [--weather <w>] [--notes <text>] [--overwrite] [--json]
  list    [--store <dir>] [--json]
  inspect --name <id> [--store <dir>] [--json]
  restore --name <id> --to-dir <dir> [--store <dir>] [--overwrite] [--json]
  --help  print this text

Store: --store <dir>, else GAMEBUDDY_LIVE_CHECKPOINT_STORE, else
       <LOCALAPPDATA|home>/GameBuddy/live-checkpoints.
Names are slugs: [a-z0-9][a-z0-9_-]{0,63}.`;

const COMMAND_SPECS = Object.freeze({
  save: {
    values: Object.freeze([
      "--name",
      "--from-run",
      "--save-dir",
      "--store",
      "--save-name",
      "--expected-farmhand-id",
      "--total-days",
      "--weather",
      "--notes",
    ]),
    booleans: Object.freeze(["--overwrite", "--json", "--help", "-h"]),
    required: Object.freeze(["--name", "--from-run"]),
  },
  list: {
    values: Object.freeze(["--store"]),
    booleans: Object.freeze(["--json", "--help", "-h"]),
    required: Object.freeze([]),
  },
  inspect: {
    values: Object.freeze(["--name", "--store"]),
    booleans: Object.freeze(["--json", "--help", "-h"]),
    required: Object.freeze(["--name"]),
  },
  restore: {
    values: Object.freeze(["--name", "--to-dir", "--store"]),
    booleans: Object.freeze(["--overwrite", "--json", "--help", "-h"]),
    required: Object.freeze(["--name", "--to-dir"]),
  },
});

export function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  if (command === undefined || command === "--help" || command === "-h") return Object.freeze({ command: "help" });
  if (command === "help") return Object.freeze({ command: "help" });
  const spec = COMMAND_SPECS[command];
  if (spec === undefined) throw refusal("checkpoint_invalid_command", { command });
  const valueFlags = new Set(spec.values);
  const booleanFlags = new Set(spec.booleans);
  const values = new Map();
  const booleans = new Set();
  for (let index = 0; index < rest.length; index++) {
    const token = rest[index];
    if (booleanFlags.has(token)) {
      booleans.add(token);
      continue;
    }
    if (!valueFlags.has(token)) {
      throw refusal("checkpoint_invalid_argument", { command, argument: token });
    }
    if (values.has(token)) {
      throw refusal("checkpoint_invalid_argument", { command, argument: token, reason: "duplicate" });
    }
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw refusal("checkpoint_missing_argument_value", { command, argument: token });
    }
    values.set(token, value);
    index += 1;
  }
  if (booleans.has("--help") || booleans.has("-h")) return Object.freeze({ command: "help" });
  for (const requiredFlag of spec.required) {
    if (!values.has(requiredFlag)) {
      throw refusal("checkpoint_missing_argument", { command, argument: requiredFlag });
    }
  }
  return Object.freeze({
    command,
    values,
    json: booleans.has("--json"),
    overwrite: booleans.has("--overwrite"),
  });
}

function parseTotalDaysFlag(value) {
  if (value === undefined) return undefined;
  if (!/^\d+$/u.test(value)) throw refusal("checkpoint_invalid_total_days", { value });
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw refusal("checkpoint_invalid_total_days", { value });
  return parsed;
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function formatManifestLine(manifest) {
  const details = [
    manifest.saveName ? `save=${manifest.saveName}` : null,
    Number.isSafeInteger(manifest.totalDays) ? `days=${manifest.totalDays}` : null,
    manifest.db ? `db=${manifest.db.relPath} (${manifest.db.sha256.slice(0, 12)})` : "db=absent",
    manifest.saveDir ? `save_dir=${manifest.saveDir.fileCount} files` : "save_dir=absent",
  ].filter(Boolean);
  return `${manifest.name}  created=${manifest.createdAt}  ${details.join(" ")}`;
}

export function runCli(argv, env = process.env) {
  const request = parseCliArgs(argv);
  if (request.command === "help") {
    console.log(USAGE);
    return 0;
  }
  if (request.command === "save") {
    const manifest = saveCheckpoint({
      name: request.values.get("--name"),
      fromRun: request.values.get("--from-run"),
      saveDir: request.values.get("--save-dir") ?? null,
      store: request.values.get("--store"),
      saveName: request.values.get("--save-name"),
      expectedFarmhandId: request.values.get("--expected-farmhand-id"),
      totalDays: parseTotalDaysFlag(request.values.get("--total-days")),
      weather: request.values.get("--weather"),
      notes: request.values.get("--notes"),
      overwrite: request.overwrite,
      env,
    });
    if (request.json) {
      printJson({ schema: CHECKPOINT_SCHEMA, action: "save", ...manifest });
    } else {
      const store = resolveCheckpointStore(request.values.get("--store"), env);
      console.log(`saved checkpoint ${manifest.manifest.name} -> ${resolve(store, manifest.manifest.name)}`);
      console.log(formatManifestLine(manifest.manifest));
      console.log(`companionStateFiles=${manifest.manifest.companionStateFiles.length}`);
      console.log(`notes=${manifest.manifest.notes ?? "(none)"}`);
    }
    return 0;
  }
  if (request.command === "list") {
    const result = listCheckpoints({ store: request.values.get("--store"), env });
    if (request.json) {
      printJson({ schema: CHECKPOINT_SCHEMA, action: "list", ...result });
    } else {
      console.log(`store: ${result.store}`);
      if (result.examined === 0) {
        console.log(
          result.storeExists
            ? "examined 0 (empty store: no saved checkpoints)"
            : "examined 0 (empty store: store directory not created yet)",
        );
      } else {
        console.log(`examined ${result.examined}`);
        for (const manifest of result.checkpoints) console.log(formatManifestLine(manifest));
      }
    }
    return 0;
  }
  if (request.command === "inspect") {
    const result = inspectCheckpoint({
      name: request.values.get("--name"),
      store: request.values.get("--store"),
      env,
    });
    if (request.json) {
      printJson({ schema: CHECKPOINT_SCHEMA, action: "inspect", ...result });
    } else {
      console.log(JSON.stringify(result.manifest, null, 2));
      if (result.notes === null) {
        console.log("notes: not measured (no context.db in checkpoint)");
      } else if (!result.notes.tableAvailable) {
        console.log("notes: table missing (not measured)");
      } else {
        console.log(`notes: available=${result.notes.columns.join(",")}`);
        console.log(`notes: missing=${result.notes.missingColumns.join(",") || "(none)"}`);
        console.log(`notes: rowCount=${result.notes.rowCount}`);
        for (const row of result.notes.rows) console.log(JSON.stringify(row));
      }
    }
    return 0;
  }
  if (request.command === "restore") {
    const result = restoreCheckpoint({
      name: request.values.get("--name"),
      toDir: request.values.get("--to-dir"),
      store: request.values.get("--store"),
      overwrite: request.overwrite,
      env,
    });
    for (const warning of result.warnings) console.error(`WARN ${warning}`);
    if (request.json) {
      printJson({ schema: CHECKPOINT_SCHEMA, action: "restore", ...result });
    } else {
      console.log(`restored checkpoint ${result.manifest.name} -> ${result.toDir}`);
      console.log(`runtime-root: ${result.runtimeRoot}`);
      console.log(`save: ${result.saveDir ?? "(absent)"}`);
      console.log(`verified db sha256: ${result.verified.dbSha256 ?? "(absent)"}`);
      console.log(`verified save digest: ${result.verified.saveDigestSha256 ?? "(absent)"}`);
      console.log(result.launchCommand);
    }
    return 0;
  }
  throw refusal("checkpoint_invalid_command", { command: request.command });
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (error) {
    const code = error?.code ?? "live_checkpoint_failed";
    const detail = error?.detail;
    console.error(
      detail === undefined ? `${code}: ${error?.message ?? String(error)}` : `${code} ${JSON.stringify(detail)}`,
    );
    process.exitCode = 1;
  }
}
