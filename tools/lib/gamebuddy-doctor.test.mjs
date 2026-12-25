import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  helperFileName as REPARSE_HELPER,
  manifestFileName as REPARSE_MANIFEST,
  canonicalManifest as reparseCanonicalManifest,
} from "../../host/scripts/build-windows-reparse-inspector.mjs";
import {
  helperFileName as RECLAIMER_HELPER,
  manifestFileName as RECLAIMER_MANIFEST,
  canonicalManifest as reclaimerCanonicalManifest,
} from "../../host/scripts/build-windows-stale-lock-reclaimer.mjs";
import {
  DOCTOR_CHECK_STATUSES,
  DOCTOR_SCHEMA,
  DOCTOR_VERSION,
  doctorExitCode,
  evaluateNodeEngine,
  overallStatusFor,
  runDoctor,
} from "./gamebuddy-doctor.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_PATH = join(REPOSITORY_ROOT, "tools", "gamebuddy.mjs");
const NODE_EXECUTABLE = process.versions.bun ? "node" : process.execPath;
const SECRET = "sk-doctor-test-secret-9f3a1b2c";
const ENV_SECRET = "sk-doctor-env-secret-4c7d8e9f";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function snapshotTree(root) {
  const entries = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) entries.push(`${relative(root, path)}:${sha256(readFileSync(path))}`);
    }
  };
  walk(root);
  return entries.sort();
}

function writeHelperPair(repositoryRoot, folder, helperName, manifestName, canonicalManifest, bytes) {
  const directory = join(repositoryRoot, "host", "native", folder, ".dist", "win-x64");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, helperName), bytes);
  writeFileSync(join(directory, manifestName), canonicalManifest(sha256(bytes)));
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "doctor-"));
  const repositoryRoot = join(root, "repo");
  const localAppData = join(root, "localappdata");
  const runtimeRoot = join(localAppData, "GameBuddy", "data");
  const modsPath = join(root, "mods");
  const agentDir = join(runtimeRoot, "contexts", "identity-1", "pi-agent");
  const operationalRoot = join(localAppData, "GameBuddy", "operational");

  mkdirSync(repositoryRoot, { recursive: true });
  writeFileSync(
    join(repositoryRoot, "package.json"),
    JSON.stringify({ name: "doctor-fixture", engines: { node: ">=24.13.0 <25" } }),
  );
  mkdirSync(join(localAppData, "Programs", "GameBuddy"), { recursive: true });
  mkdirSync(operationalRoot, { recursive: true });
  writeFileSync(
    join(operationalRoot, "deployment-manifest.json"),
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: { continuityId: "continuity_1", companionId: "companion_1", playerId: "player_1" },
      bootstrapOperationId: "bootstrap_1",
      authorityGeneration: 1,
    }),
  );

  mkdirSync(join(runtimeRoot, "settings"), { recursive: true });
  writeFileSync(
    join(runtimeRoot, "settings", "model-profiles.json"),
    JSON.stringify({
      schemaVersion: 1,
      chat: { revision: 1, modelId: "test-model", thinkingLevel: "high" },
      game: { revision: 1, modelId: "test-model", thinkingLevel: "high" },
    }),
  );
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "cpa-oai": { type: "api_key", key: SECRET } }));

  const builtDirectory = join(repositoryRoot, "integrations", "stardew", "bin", "Debug", "net6.0");
  mkdirSync(builtDirectory, { recursive: true });
  writeFileSync(join(builtDirectory, "GameBuddy.Stardew.dll"), "built-dll");
  writeFileSync(join(builtDirectory, "GameBuddy.Stardew.Core.dll"), "built-core");
  const modFolder = join(modsPath, "GameBuddy");
  mkdirSync(modFolder, { recursive: true });
  writeFileSync(join(modFolder, "GameBuddy.Stardew.dll"), "built-dll");
  writeFileSync(join(modFolder, "GameBuddy.Stardew.Core.dll"), "built-core");
  writeFileSync(
    join(modFolder, "manifest.json"),
    JSON.stringify({
      Name: "GameBuddy",
      Author: "GameBuddy contributors",
      Version: "0.1.0",
      Description: "fixture",
      UniqueID: "zhexulong.GameBuddy",
      EntryDll: "GameBuddy.Stardew.dll",
      MinimumApiVersion: "4.0.0",
      UpdateKeys: [],
    }),
  );
  writeFileSync(join(modFolder, "config.json"), JSON.stringify({ PipeName: "gamebuddy-doctor-pipe" }));

  writeHelperPair(
    repositoryRoot,
    "windows-reparse-inspector",
    REPARSE_HELPER,
    REPARSE_MANIFEST,
    reparseCanonicalManifest,
    "reparse-helper-bytes",
  );
  writeHelperPair(
    repositoryRoot,
    "windows-stale-lock-reclaimer",
    RECLAIMER_HELPER,
    RECLAIMER_MANIFEST,
    reclaimerCanonicalManifest,
    "reclaimer-helper-bytes",
  );

  return {
    root,
    repositoryRoot,
    localAppData,
    runtimeRoot,
    operationalRoot,
    modsPath,
    modFolder,
    builtDirectory,
    agentDir,
  };
}

const baseOptions = (fixture, overrides = {}) => ({
  repositoryRoot: fixture.repositoryRoot,
  env: {
    LOCALAPPDATA: fixture.localAppData,
    GAMEBUDDY_STARDEW_MODS_DIR: fixture.modsPath,
  },
  platform: "win32",
  nodeVersion: "v24.21.0",
  runtimeRoot: fixture.runtimeRoot,
  modsPath: fixture.modsPath,
  agentDir: fixture.agentDir,
  runningGameProcesses: 0,
  ...overrides,
});

const checkById = (report, id) => report.checks.find((entry) => entry.id === id);

async function withFixture(run) {
  const fixture = createFixture();
  try {
    await run(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

test("a fully ready fixture reports ok with every check passing", async () => {
  await withFixture(async (fixture) => {
    const first = await runDoctor(baseOptions(fixture));
    const second = await runDoctor(baseOptions(fixture));
    assert.deepEqual(first, second);
    assert.equal(first.schema, DOCTOR_SCHEMA);
    assert.equal(first.version, DOCTOR_VERSION);
    assert.equal(first.overall, "ok");
    assert.deepEqual(
      first.checks.map((entry) => entry.status),
      first.checks.map(() => "pass"),
      JSON.stringify(first.checks, null, 1),
    );
    for (const entry of first.checks) {
      assert.ok(DOCTOR_CHECK_STATUSES.includes(entry.status), entry.id);
      assert.equal(typeof entry.detail, "string");
      assert.ok(entry.detail.length > 0);
      assert.ok(entry.remedy === null || typeof entry.remedy === "string");
    }
    const serialized = JSON.stringify(first);
    assert.equal(serialized.includes(SECRET), false, "the credential value must never appear in the report");
    assert.equal(serialized.includes(fixture.root), false, "fixture absolute paths must not leak into the report");
  });
});

test("doctor checks write nothing into the inspected tree or runtime root", async () => {
  await withFixture(async (fixture) => {
    const before = snapshotTree(fixture.root);
    await runDoctor(baseOptions(fixture));
    assert.deepEqual(snapshotTree(fixture.root), before);
  });
});

test("node engine evaluation handles bounds and reports unsupported ranges as not measured", async () => {
  assert.equal(evaluateNodeEngine("v24.13.0", ">=24.13.0 <25").satisfied, true);
  assert.equal(evaluateNodeEngine("v24.12.9", ">=24.13.0 <25").satisfied, false);
  assert.equal(evaluateNodeEngine("v25.0.0", ">=24.13.0 <25").satisfied, false);
  assert.equal(evaluateNodeEngine("v24.21.0", "^24.0.0").measured, false);
  await withFixture(async (fixture) => {
    const below = await runDoctor(baseOptions(fixture, { nodeVersion: "v22.0.0" }));
    assert.equal(checkById(below, "runtime_node").status, "blocked");
    assert.equal(below.overall, "blocked");
    assert.equal(doctorExitCode(below), 2);
    const boundary = await runDoctor(baseOptions(fixture, { nodeVersion: "v24.13.0" }));
    assert.equal(checkById(boundary, "runtime_node").status, "pass");
  });
});

test("a missing configured deployment manifest blocks while an absent default manifest is attention", async () => {
  await withFixture(async (fixture) => {
    const configuredMissing = await runDoctor(
      baseOptions(fixture, { deploymentManifestPath: join(fixture.root, "missing-manifest.json") }),
    );
    assert.equal(checkById(configuredMissing, "deployment_manifest").status, "blocked");
    assert.equal(configuredMissing.overall, "blocked");

    rmSync(join(fixture.operationalRoot, "deployment-manifest.json"));
    const absentDefault = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(absentDefault, "deployment_manifest").status, "attention");
    assert.equal(absentDefault.overall, "attention");
  });
});

test("an invalid deployment manifest blocks and names the schema problem", async () => {
  await withFixture(async (fixture) => {
    const manifestPath = join(fixture.operationalRoot, "deployment-manifest.json");
    writeFileSync(manifestPath, "{ not json");
    const invalidJson = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(invalidJson, "deployment_manifest").status, "blocked");
    assert.match(checkById(invalidJson, "deployment_manifest").detail, /not valid JSON/u);

    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 2,
        topology: "legacy_single_surface",
        runtimeRoot: fixture.runtimeRoot,
        principal: { continuityId: "continuity_1", companionId: "companion_1", playerId: "player_1" },
        bootstrapOperationId: "bootstrap_1",
        authorityGeneration: 1,
      }),
    );
    const invalidTopology = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(invalidTopology, "deployment_manifest").status, "blocked");
    assert.match(checkById(invalidTopology, "deployment_manifest").detail, /topology/u);
  });
});

test("a missing model profile is attention while corrupt profile JSON is blocked", async () => {
  await withFixture(async (fixture) => {
    const profilePath = join(fixture.runtimeRoot, "settings", "model-profiles.json");
    rmSync(profilePath);
    const missing = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(missing, "runtime_model_profile").status, "attention");

    writeFileSync(profilePath, "{ broken profile");
    const corrupt = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(corrupt, "runtime_model_profile").status, "blocked");
  });
});

test("provider credential status never echoes the credential value from auth.json or the environment", async () => {
  await withFixture(async (fixture) => {
    const withAuth = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(withAuth, "provider_credential").status, "pass");
    assert.equal(checkById(withAuth, "provider_credential").detail.includes(SECRET), false);

    const withEnv = await runDoctor(
      baseOptions(fixture, {
        env: { LOCALAPPDATA: fixture.localAppData, CPA_OAI_API_KEY: ENV_SECRET },
      }),
    );
    const envCheck = checkById(withEnv, "provider_credential");
    assert.equal(envCheck.status, "pass");
    assert.match(envCheck.detail, /environment:CPA_OAI_API_KEY/u);
    const serialized = JSON.stringify(withEnv);
    assert.equal(serialized.includes(ENV_SECRET), false);
    assert.equal(serialized.includes(SECRET), false);

    rmSync(join(fixture.agentDir, "auth.json"));
    const absent = await runDoctor(baseOptions(fixture, { env: { LOCALAPPDATA: fixture.localAppData } }));
    assert.equal(checkById(absent, "provider_credential").status, "attention");
  });
});

test("duplicate GameBuddy Mod folders and a missing or invalid manifest block deployment", async () => {
  await withFixture(async (fixture) => {
    mkdirSync(join(fixture.modsPath, "GameBuddy.Stardew"), { recursive: true });
    const duplicate = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(duplicate, "stardew_mod_deployment").status, "blocked");
    assert.match(checkById(duplicate, "stardew_mod_deployment").detail, /multiple GameBuddy Mod folders/u);

    rmSync(join(fixture.modsPath, "GameBuddy.Stardew"), { recursive: true, force: true });
    const manifestPath = join(fixture.modFolder, "manifest.json");
    rmSync(manifestPath);
    const missingManifest = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(missingManifest, "stardew_mod_deployment").status, "blocked");

    writeFileSync(manifestPath, JSON.stringify({ Name: "GameBuddy", UniqueID: "zhexulong.GameBuddy" }));
    const incompleteManifest = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(incompleteManifest, "stardew_mod_deployment").status, "blocked");
    assert.match(checkById(incompleteManifest, "stardew_mod_deployment").detail, /Version/u);
  });
});

test("a stale deployed Mod build blocks freshness and a missing local build is not measured", async () => {
  await withFixture(async (fixture) => {
    writeFileSync(join(fixture.modFolder, "GameBuddy.Stardew.dll"), "different-dll-bytes");
    const stale = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(stale, "stardew_mod_freshness").status, "blocked");
    assert.equal(stale.overall, "blocked");

    rmSync(join(fixture.builtDirectory, "GameBuddy.Stardew.dll"));
    const noBuild = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(noBuild, "stardew_mod_freshness").status, "not_measured");
  });
});

test("bridge pipe config blocks an invalid PipeName and reports a missing config as attention", async () => {
  await withFixture(async (fixture) => {
    const configPath = join(fixture.modFolder, "config.json");
    writeFileSync(configPath, JSON.stringify({ PipeName: "not a valid pipe name!" }));
    const invalid = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(invalid, "bridge_pipe_config").status, "blocked");
    assert.match(checkById(invalid, "bridge_pipe_config").detail, /bridge_pipe_name_invalid/u);

    rmSync(configPath);
    const missing = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(missing, "bridge_pipe_config").status, "attention");
  });
});

test("helper pairs distinguish absent, incomplete, and mismatched states", async () => {
  await withFixture(async (fixture) => {
    const reparseDir = join(fixture.repositoryRoot, "host", "native", "windows-reparse-inspector", ".dist", "win-x64");
    rmSync(join(reparseDir, REPARSE_MANIFEST));
    const incomplete = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(incomplete, "helper_reparse_inspector").status, "blocked");

    rmSync(join(reparseDir, REPARSE_HELPER));
    const absent = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(absent, "helper_reparse_inspector").status, "attention");

    const reclaimerDir = join(
      fixture.repositoryRoot,
      "host",
      "native",
      "windows-stale-lock-reclaimer",
      ".dist",
      "win-x64",
    );
    writeFileSync(join(reclaimerDir, RECLAIMER_MANIFEST), reclaimerCanonicalManifest("0".repeat(64)));
    const mismatched = await runDoctor(baseOptions(fixture));
    assert.equal(checkById(mismatched, "helper_stale_lock_reclaimer").status, "blocked");
  });
});

test("non-Windows platforms mark Windows-only checks as not measured", async () => {
  await withFixture(async (fixture) => {
    const report = await runDoctor(baseOptions(fixture, { platform: "linux", runningGameProcesses: undefined }));
    assert.equal(checkById(report, "desktop_installation").status, "not_measured");
    assert.equal(checkById(report, "helper_reparse_inspector").status, "not_measured");
    assert.equal(checkById(report, "helper_stale_lock_reclaimer").status, "not_measured");
    assert.equal(checkById(report, "game_process").status, "not_measured");
    assert.notEqual(report.overall, "ok");
  });
});

test("running game processes are attention and an unreadable count is not measured", async () => {
  await withFixture(async (fixture) => {
    const running = await runDoctor(baseOptions(fixture, { runningGameProcesses: 2 }));
    assert.equal(checkById(running, "game_process").status, "attention");
    assert.match(checkById(running, "game_process").detail, /2 Stardew process/u);

    const unreadable = await runDoctor(baseOptions(fixture, { runningGameProcesses: null }));
    assert.equal(checkById(unreadable, "game_process").status, "not_measured");
  });
});

test("unresolved roots produce not_measured checks rather than passing", async () => {
  await withFixture(async (fixture) => {
    const report = await runDoctor(
      baseOptions(fixture, {
        env: {},
        runtimeRoot: null,
        modsPath: null,
        agentDir: null,
      }),
    );
    assert.equal(checkById(report, "deployment_manifest").status, "not_measured");
    assert.equal(checkById(report, "runtime_model_profile").status, "not_measured");
    assert.equal(checkById(report, "provider_credential").status, "not_measured");
    assert.equal(checkById(report, "stardew_mod_deployment").status, "not_measured");
    assert.equal(checkById(report, "stardew_mod_freshness").status, "not_measured");
    assert.equal(checkById(report, "bridge_pipe_config").status, "not_measured");
    assert.equal(report.overall, "attention");
    assert.equal(overallStatusFor(report.checks), "attention");
  });
});

function cliEnvironment(fixture, extra = {}) {
  return {
    ...process.env,
    LOCALAPPDATA: fixture.localAppData,
    GAMEBUDDY_STARDEW_MODS_DIR: fixture.modsPath,
    GAMEBUDDY_RUNTIME_ROOT: "",
    GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST: "",
    CPA_OAI_API_KEY: "",
    ...extra,
  };
}

function runCli(fixture, args) {
  return spawnSync(NODE_EXECUTABLE, [CLI_PATH, ...args], {
    encoding: "utf8",
    env: cliEnvironment(fixture),
    timeout: 30_000,
  });
}

test("--help documents the CLI and exits 0", () => {
  const result = spawnSync(NODE_EXECUTABLE, [CLI_PATH, "--help"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /gamebuddy doctor --json/u);
  assert.match(result.stdout, /Exit codes:/u);
});

test("doctor --json prints valid schema JSON and exits 0 for a ready fixture", async () => {
  await withFixture(async (fixture) => {
    const result = runCli(fixture, [
      "doctor",
      "--json",
      "--repository-root",
      fixture.repositoryRoot,
      "--runtime-root",
      fixture.runtimeRoot,
      "--mods-path",
      fixture.modsPath,
      "--agent-dir",
      fixture.agentDir,
    ]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.schema, DOCTOR_SCHEMA);
    assert.equal(parsed.version, DOCTOR_VERSION);
    assert.ok(["ok", "attention"].includes(parsed.overall));
    assert.ok(Array.isArray(parsed.checks));
    assert.ok(parsed.checks.some((entry) => entry.id === "runtime_node"));
    assert.equal(result.stdout.includes(SECRET), false);
  });
});

test("doctor --json exits 2 when a check is blocked and 1 for an invalid invocation", async () => {
  await withFixture(async (fixture) => {
    writeFileSync(join(fixture.runtimeRoot, "settings", "model-profiles.json"), "{ corrupt");
    const blockedResult = runCli(fixture, [
      "doctor",
      "--json",
      "--repository-root",
      fixture.repositoryRoot,
      "--runtime-root",
      fixture.runtimeRoot,
      "--mods-path",
      fixture.modsPath,
      "--agent-dir",
      fixture.agentDir,
    ]);
    assert.equal(blockedResult.status, 2);
    const parsed = JSON.parse(blockedResult.stdout);
    assert.equal(parsed.overall, "blocked");
    assert.equal(parsed.checks.find((entry) => entry.id === "runtime_model_profile").status, "blocked");

    const invalid = runCli(fixture, ["doctor", "--not-a-flag"]);
    assert.equal(invalid.status, 1);
    const unknown = runCli(fixture, ["not-a-command"]);
    assert.equal(unknown.status, 1);
  });
});
