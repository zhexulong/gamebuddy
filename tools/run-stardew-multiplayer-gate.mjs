/**
 * Programmatic entry for a GameBuddy MULTIPLAYER (shared-world) game-action gate.
 *
 * WHY THIS EXISTS
 * ---------------
 * Two actions are blocked on a REAL live LAN lobby rather than a single-player
 * fixture:
 *   * `send_multiplayer_chat` — the game's own egress
 *     (`Multiplayer.sendChatMessage`) RETURNS WITHOUT SENDING when neither
 *     `Game1.IsClient` nor `Game1.IsServer` holds, so on a single-player fixture
 *     the Mod's honest `chat_multiplayer_only` refusal is all a fixture can ever
 *     produce; a green receipt there would be a false green.
 *   * `talk_to_npc` — the sensitivity register requires shared-world evidence
 *     before it may leave Experimental.
 * Starting that lobby used to be a hand-built, human-driven invocation. This
 * script is the one programmatic entry: it starts the player-launched topology,
 * runs the gate runner against the live AI-client bridge, and reports ONE named
 * outcome.
 *
 * WHY IT USES THE PLAYER-LAUNCHED TOPOLOGY
 * ----------------------------------------
 * The external player Stardew/SMAPI/Mod is launched through the env-gated
 * `PlayerLaunchProbe` service contract; the Host's own player-launched session
 * service publishes the same-user discovery record and issues the real session
 * material; the player's Mod arms `PlayerLaunchedHosting`; and the paired AI
 * client joins through the signed farmhand manifest. The Mod's named-pipe bridge
 * accepts exactly one connection at a time (`NamedPipeServerStream(...,
 * maxNumberOfServerInstances: 1)`, `integrations/stardew/LocalPipeBridge.cs:112`),
 * so the action smoke runner remains the single bridge consumer and the authority
 * for the action's own evidence. The old Player Host/AI-client driver is not a
 * fallback.
 *
 * WHAT THE LAUNCH LAYER WAITS FOR (the readiness signal this entry relies on)
 * --------------------------------------------------------------------------
 * Before it runs any gate, the launch layer waits for exactly two live facts:
 *   1. the Host service's fresh same-user discovery record (`player-launched-
 *      service.json`) naming a new `serviceInstanceId`; and
 *   2. the AI client's own line `FarmhandProvisioner reached readyToPlay with
 *      the expected native Farmhand identity and save/world scope.`
 *      (`integrations/stardew/FarmhandProvisioner.cs:177`) — the vanilla LAN
 *      handshake completed and the farmhand's `UniqueMultiplayerID` and
 *      save/world scope match the signed manifest.
 * No readiness state is re-derived here; those waits ARE the authority.
 *
 * HOW THE WORLD IS ARMED
 * ----------------------
 * The launch layer writes PRIVATE profile copies under the run root: the player
 * copy carries `HostAutomation.FixtureScenario`/`SaveName` (and the paired Host
 * player script when the scenario needs it) with no legacy Host role, and the AI
 * copy gets the Experimental opt-in the action needs plus its manifest-driven
 * `FarmhandProvisioner`. It never writes the shared A-host / A-ai-client
 * profiles, so this entry shares no lock and no mutable state with them.
 *
 * This entry grants no capability, changes no action contract, and publishes no
 * decision: it starts the topology, runs the gate runner, and reduces the
 * launcher's result to a named outcome.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";

import { resolveStardewFixtureRoots } from "../packages/stardew-tooling/src/stardew-fixture-roots.mjs";
import { MODULE_FILE_NAME } from "./lib/deployed-module-identity.mjs";
import { cleanOutputLines } from "./lib/subprocess-output.mjs";
import { lifecycleOf } from "./lib/stardew-live-action-paired.mjs";
import { runPairedLivePlayerGate } from "./lib/stardew-paired-live-player-launch.mjs";
import { STARDEW_SHARED_WORLD_ACTION_SCENARIOS } from "./stardew-action-gate-descriptors.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RELEASE_DIR = join(REPOSITORY_ROOT, "integrations", "stardew", "bin", "Release", "net6.0");

/**
 * The multiplayer gates this entry can start.
 *
 * `scenario` is the Host fixture precondition the live world must be built from
 * (a shared-world action cannot establish its own precondition, and the Fixture
 * Scenario list is allowlisted by `tools/lib/stardew-fixture-profile.mjs`).
 * `experimental` is the Mod catalog lifecycle that decides whether the AI client
 * profile must opt into the action under the version-1 default-consent policy.
 * `runner` is the gate runner the driver invokes with `--client-config`.
 *
 * `send_multiplayer_chat` and `talk_to_npc` are the two gates wired today.
 * `talk_to_npc` is the last action still registered `Experimental`: the multiplayer
 * sensitivity register derives its native seam as mp-semantic, so a native-local
 * pass cannot stand in for it, and the shared-world Given it is armed on now exists.
 *
 * The scenario for each gate is NOT spelled here: it comes from
 * `STARDEW_SHARED_WORLD_ACTION_SCENARIOS` in `stardew-action-gate-descriptors.mjs`,
 * so a scenario is authored once. `talk_to_npc`'s Given places the bound Farmhand in
 * the Saloon one step from Gus, because the native talk branch builds its dialogue
 * keys from `Game1.currentLocation.name.Value` and no shipped villager dialogue
 * table has a key reachable from the Farm or the Cabin (see
 * `ModEntry.Fixtures.TalkToNpcSharedWorld.cs`).
 */
export const MULTIPLAYER_GATE_ACTIONS = Object.freeze({
  send_multiplayer_chat: Object.freeze({
    runner: "run-stardew-native-local-player-send-multiplayer-chat-smoke.mjs",
  }),
  talk_to_npc: Object.freeze({
    runner: "run-stardew-native-local-player-talk-to-npc-smoke.mjs",
  }),
  // `accompany_player` is the third action that is meaningless in a one-player world: the request names ANOTHER
  // player's tile, and a single-player fixture has no other farmer to resolve it to - the Mod answers the named refusal
  // `accompany_player_no_farmer_at_tile`, which is correct and proves nothing about following. So its gate runs on the
  // same shared world the two above use.
  accompany_player: Object.freeze({
    runner: "run-stardew-native-local-player-accompany-player-smoke.mjs",
  }),
});

/** The one place a gate name becomes the topology + runner this entry starts. */
export function resolveMultiplayerGatePlan({ action, runner } = {}) {
  const entry = MULTIPLAYER_GATE_ACTIONS[action];
  if (entry === undefined) throw new Error(`unknown_multiplayer_gate_action:${action}`);
  const scenario = STARDEW_SHARED_WORLD_ACTION_SCENARIOS[action];
  if (typeof scenario !== "string" || scenario.length === 0)
    throw new Error(`missing_multiplayer_gate_scenario:${action}`);
  return Object.freeze({
    action,
    scenario,
    experimental: lifecycleOf(action) === "experimental",
    runner: runner ?? entry.runner,
  });
}

/**
 * The driver's LAST parseable JSON object on stdout, or null.
 *
 * The driver writes exactly one JSON object (its result, or its `blocked`
 * record), but PowerShell can prefix it with a warning line, so the search runs
 * backwards for the first line that parses rather than assuming the first line.
 */
export function parseDriverResult(stdout) {
  const lines = cleanOutputLines(stdout);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (!line.startsWith("{")) continue;
    try {
      const value = JSON.parse(line);
      if (value !== null && typeof value === "object" && typeof value.state === "string") return value;
    } catch {
      // Not the driver's record; keep looking.
    }
  }
  return null;
}

/**
 * The driver's exit code + record, reduced to ONE named outcome.
 *
 * The names are this entry's contract, so a caller can branch without knowing
 * the driver's result shape. A `passed` outcome needs BOTH the driver's own
 * `action_passed` and a zero exit; either alone is not success.
 */
export function classifyMultiplayerGateOutcome({ exitCode, result } = {}) {
  if (result?.state === "action_passed" && exitCode === 0)
    return { state: "passed", reasonCode: "multiplayer_gate_passed" };
  if (result?.state === "action_passed")
    return { state: "blocked", reasonCode: `multiplayer_gate_driver_failed:${exitCode}` };
  if (result?.state === "action_failed") return { state: "failed", reasonCode: "multiplayer_gate_action_failed" };
  if (result?.state === "blocked")
    return { state: "blocked", reasonCode: `multiplayer_gate_topology_failed:${String(result.phase ?? "unknown")}` };
  if (result === null) return { state: "blocked", reasonCode: "multiplayer_gate_driver_output_missing" };
  if (result.state === "attached") return { state: "blocked", reasonCode: "multiplayer_gate_runner_not_invoked" };
  return { state: "blocked", reasonCode: `multiplayer_gate_driver_unexpected_state:${String(result.state)}` };
}

/** The bounded, typed argument set this entry accepts. */
const REQUIRED_ARGUMENTS = Object.freeze(["--game-path", "--save-name"]);
const OPTIONAL_ARGUMENTS = Object.freeze([
  "--expected-farmhand-id",
  "--action",
  "--runner",
  "--profile-root",
  "--release-dir",
  "--run-root",
  "--timeout-seconds",
  "--result-file",
]);
const FLAG_ARGUMENTS = Object.freeze(["--keep-run-root"]);

/**
 * Parse and validate the CLI into the exact request shape. Every refusal is a
 * stable code, so a caller never has to read an English message.
 */
export function parseGateArgs(argv = process.argv.slice(2)) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (FLAG_ARGUMENTS.includes(key)) {
      flags.add(key);
      continue;
    }
    if (!(REQUIRED_ARGUMENTS.includes(key) || OPTIONAL_ARGUMENTS.includes(key)))
      throw new Error(`invalid_multiplayer_gate_argument:${key}`);
    if (values.has(key)) throw new Error(`invalid_multiplayer_gate_argument:${key}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`missing_multiplayer_gate_value:${key.slice(2)}`);
    values.set(key, value);
    index++;
  }
  for (const key of REQUIRED_ARGUMENTS)
    if (!values.has(key)) throw new Error(`missing_multiplayer_gate_argument:${key.slice(2)}`);

  const gamePath = values.get("--game-path");
  const expectedFarmhandId = values.get("--expected-farmhand-id");
  const saveName = values.get("--save-name");
  if (!isAbsolute(gamePath)) throw new Error("invalid_multiplayer_gate_game_path");
  if (expectedFarmhandId !== undefined && !/^[0-9]{6,20}$/u.test(expectedFarmhandId))
    throw new Error("invalid_multiplayer_gate_expected_farmhand_id");
  if (!/^GameBuddyFixture[A-Za-z0-9_-]{1,96}$/u.test(saveName)) throw new Error("invalid_multiplayer_gate_save_name");

  const timeoutSeconds = Number(values.get("--timeout-seconds") ?? 300);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 60 || timeoutSeconds > 900)
    throw new Error("invalid_multiplayer_gate_timeout_seconds");
  const releaseDir = values.get("--release-dir") ?? DEFAULT_RELEASE_DIR;
  if (!isAbsolute(releaseDir)) throw new Error("invalid_multiplayer_gate_release_dir");

  return Object.freeze({
    gamePath,
    expectedFarmhandId,
    saveName,
    action: values.get("--action") ?? "send_multiplayer_chat",
    runner: values.get("--runner") ?? null,
    profileRoot: values.get("--profile-root") ?? null,
    releaseDir,
    runRoot: values.get("--run-root") ?? null,
    timeoutSeconds,
    resultFile: values.get("--result-file") ?? null,
    keepRunRoot: flags.has("--keep-run-root"),
  });
}

/** Read one JSON config file. */
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
}

/** Write one JSON config file the driver's `ConvertFrom-Json` can read back. */
function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** The four config sources one profile transaction manages, for one profile copy. */
function profileConfigPaths(profileRoot) {
  return [join(profileRoot, "GameBuddy", "config.json"), join(profileRoot, "Mods", "GameBuddy", "config.json")];
}

const sha256Of = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * Stamp the built Mod into one private armed profile and prove the copy holds the exact built bytes.
 *
 * The manifest is stamped with the DLL because the shared-world driver refreshes only the DLL bundle and would
 * otherwise leave the profile's pre-copied manifest in place. A debug build's pdb is copied only when it exists.
 */
async function stampBuiltModIntoProfile({ releaseDir, profileRoot, role }) {
  const modRoot = join(profileRoot, "Mods", "GameBuddy");
  const builtModule = join(releaseDir, MODULE_FILE_NAME);
  const builtDigest = sha256Of(builtModule);
  await cp(builtModule, join(modRoot, MODULE_FILE_NAME));
  const copiedDigest = sha256Of(join(modRoot, MODULE_FILE_NAME));
  if (copiedDigest !== builtDigest)
    throw new Error(`armed_mod_is_not_the_built_one:${role}:${copiedDigest.slice(0, 12)}:${builtDigest.slice(0, 12)}`);
  await cp(join(releaseDir, "manifest.json"), join(modRoot, "manifest.json"));
  const builtPdb = join(releaseDir, "GameBuddy.Stardew.pdb");
  const armedPdb = join(modRoot, "GameBuddy.Stardew.pdb");
  if (existsSync(builtPdb)) await cp(builtPdb, armedPdb);
  else await rm(armedPdb, { force: true });
}

/**
 * Arm PRIVATE copies of the two profiles the driver will consume.
 *
 * The Host copy carries the gate's fixture scenario; the AI copy carries the
 * Experimental opt-in when the action is experimental. When `releaseDir` is
 * provided, both armed copies are stamped with that build's DLL and manifest so
 * no stale pre-copied profile can decide which Mod the run measures.
 */
export async function armGateProfiles({ fixtureRoots, runRoot, plan, expectedFarmhandId, releaseDir = null }) {
  const builtModule = releaseDir === null ? null : join(releaseDir, MODULE_FILE_NAME);
  if (builtModule !== null) {
    if (!existsSync(builtModule)) throw new Error(`built_mod_missing:${builtModule}`);
    const builtManifest = join(releaseDir, "manifest.json");
    if (!existsSync(builtManifest)) throw new Error(`built_manifest_missing:${builtManifest}`);
  }
  const profilesDir = fixtureRoots.profilesDir;
  const hostRoot = join(runRoot, "input", "host");
  const aiRoot = join(runRoot, "input", "ai");
  for (const [name, source, destination] of [
    ["A-host", join(profilesDir, "A-host"), hostRoot],
    ["A-ai-client", join(profilesDir, "A-ai-client"), aiRoot],
  ]) {
    if (!existsSync(source)) throw new Error(`multiplayer_gate_profile_missing:${name}`);
    await cp(source, destination, { recursive: true });
  }

  const hostConfigs = profileConfigPaths(hostRoot);
  const aiConfigs = profileConfigPaths(aiRoot);
  for (const path of [...hostConfigs, ...aiConfigs])
    if (!existsSync(path)) throw new Error(`multiplayer_gate_profile_config_missing:${path}`);

  const hostConfig = readJson(hostConfigs[0]);
  const aiConfig = readJson(aiConfigs[0]);
  if (hostConfig.HostFarmhandProvisioning?.Enable !== true)
    throw new Error("multiplayer_gate_profile_not_formal:A-host");
  if (aiConfig.FarmhandProvisioner?.Enable !== true) throw new Error("multiplayer_gate_profile_not_formal:A-ai-client");

  hostConfig.HostAutomation = { ...hostConfig.HostAutomation, FixtureScenario: plan.scenario };
  aiConfig.ExperimentalActions = plan.experimental ? [plan.action] : [];

  for (const path of hostConfigs) writeJson(path, hostConfig);
  for (const path of aiConfigs) writeJson(path, aiConfig);

  if (releaseDir !== null) {
    await stampBuiltModIntoProfile({ releaseDir, profileRoot: hostRoot, role: "A-host" });
    await stampBuiltModIntoProfile({ releaseDir, profileRoot: aiRoot, role: "A-ai-client" });
  }

  return {
    hostRoot,
    aiRoot,
    // The bridge scope the driver copies from the Host config into the AI config.
    // It is diagnostic only: the Mod advertises the SIGNED MANIFEST's scope for a
    // formal client, so a profile whose scope here does not match the live save
    // makes the gate runner's own handshake fail rather than silently lie.
    hostScope: {
      saveId: typeof hostConfig.SaveId === "string" && hostConfig.SaveId.length > 0,
      worldId: typeof hostConfig.WorldId === "string" && hostConfig.WorldId.length > 0,
      playerIdMatchesExpectedFarmhandId: String(hostConfig.PlayerId ?? "") === String(expectedFarmhandId),
      companionId: typeof hostConfig.CompanionId === "string" && hostConfig.CompanionId.length > 0,
    },
  };
}

export function classifyPlayerLaunchedGateOutcome(result) {
  if (result?.state === "passed") return { state: "passed", reasonCode: "multiplayer_gate_passed" };
  if (result?.state === "failed") return { state: "failed", reasonCode: "multiplayer_gate_action_failed" };
  if (result?.state === "blocked")
    return {
      state: "blocked",
      reasonCode: `multiplayer_gate_topology_failed:${String(result.reasonCode ?? "unknown")}`,
    };
  return { state: "blocked", reasonCode: "multiplayer_gate_driver_output_missing" };
}

async function main(argv) {
  const request = parseGateArgs(argv);
  const plan = resolveMultiplayerGatePlan({ action: request.action, runner: request.runner });

  if (process.platform !== "win32") throw new Error("multiplayer_gate_windows_only");
  if (!existsSync(join(request.gamePath, "StardewModdingAPI.exe"))) throw new Error("multiplayer_gate_smapi_missing");
  if (!existsSync(join(request.releaseDir, MODULE_FILE_NAME))) throw new Error("multiplayer_gate_release_missing");

  const fixtureRoots = resolveStardewFixtureRoots({ profileRoot: request.profileRoot ?? undefined });
  const runRoot = request.runRoot ?? join(fixtureRoots.profileRoot, `multiplayer-gate-${randomUUID()}`);
  let result;
  try {
    result = await runPairedLivePlayerGate({
      action: plan.action,
      scenario: plan.scenario,
      experimental: plan.experimental,
      runnerFile: plan.runner,
      gamePath: request.gamePath,
      releaseDir: request.releaseDir,
      fixtureRoot: fixtureRoots.fixturesRoot,
      sourceModsRoot: join(fixtureRoots.fixturesRoot, "mods"),
      saveName: request.saveName,
      expectedFarmhandId: request.expectedFarmhandId,
      runRoot,
      windowMode: "minimized",
      timeoutSeconds: request.timeoutSeconds,
      requiresHostPlayerChannel: plan.scenario.startsWith("native_paired_companion"),
    });
  } finally {
    if (!request.keepRunRoot) await rm(runRoot, { recursive: true, force: true }).catch(() => {});
  }
  const outcome = classifyPlayerLaunchedGateOutcome(result);
  const output = {
    state: outcome.state,
    reasonCode: outcome.reasonCode,
    action: plan.action,
    scenario: plan.scenario,
    runner: plan.runner,
    saveName: request.saveName,
    expectedFarmhandId: request.expectedFarmhandId,
    topology: "player_launched_external_game",
    hostScopePresent: null,
    discoveryPath: result.discoveryPath ?? null,
    hostServiceInstanceId: result.hostServiceInstanceId ?? null,
    probeEvidencePath: result.probeEvidencePath ?? null,
    smoke: result.smoke ?? null,
    cleanup: result.cleanup ?? null,
    restore: result.restore ?? null,
    driverExitCode: result.smoke?.exitCode ?? null,
    driverResult: result.smoke?.result ?? null,
    driverStderrPresent: typeof result.smoke?.stderrTail === "string" && result.smoke.stderrTail.length > 0,
    driverStderrTail: result.smoke?.stderrTail ?? null,
  };
  if (request.resultFile) writeFileSync(request.resultFile, `${JSON.stringify(output, null, 2)}\n`);
  return output;
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } catch (error) {
    console.log(JSON.stringify({ state: "blocked", reasonCode: String(error?.message ?? error) }));
    process.exitCode = 1;
  }
}
