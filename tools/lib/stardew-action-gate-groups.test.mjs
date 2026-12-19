/**
 * Offline suite for the pure Stardew action-gate grouping and bootstrap
 * preflight. No game, SMAPI, PowerShell or real save is touched: the bootstrap
 * authority commands are an injected fake runner and the process check is a
 * fake list, while fixture roots/bindings/templates live in temp directories.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  BOOTSTRAP_FIXTURE_SCRIPT_PATH,
  groupRouteResolvedRows,
  inspectFixtureBootstrapState,
  logicalNameFromObservedSlot,
  MOVE_FIXTURE_LAUNCHER_PATH,
  PAIRED_LIVE_TIER,
  PREPARE_ACTION_FIXTURE_SCRIPT_PATH,
  preflightFixtureBootstrap,
  SINGLE_PLAYER_TIER,
} from "./stardew-action-gate-groups.mjs";

const LOGICAL = "GameBuddyFixtureBatch";
const OBSERVED = "GameBuddyFixtureBatch_445094166";

const roots = [];
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "stardew-action-gate-groups-"));
  roots.push(root);
  return root;
}
test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function routeRow({
  action,
  scenario = null,
  contract = null,
  problem = null,
  tier = undefined,
  isolationMode = undefined,
}) {
  const route = {
    source: "published",
    action,
    route: contract === null ? "runner" : "contract",
    gate:
      contract === null
        ? `tools/run-stardew-native-local-player-${action}-smoke.mjs`
        : `contracts/smoke/${action}.json`,
    executes:
      contract === null
        ? `tools/run-stardew-native-local-player-${action}-smoke.mjs`
        : "tools/run-native-action-slice.mjs",
    problem,
    contract,
    evidence: {
      schema: "stardew-action-gate-evidence/v1",
      action,
      route: contract === null ? "runner" : "contract",
      gate:
        contract === null
          ? `tools/run-stardew-native-local-player-${action}-smoke.mjs`
          : `contracts/smoke/${action}.json`,
      executes: contract === null ? `tools/run-${action}.mjs` : "tools/run-native-action-slice.mjs",
      scenario,
      terminalReasonCode: `${action}_done`,
    },
  };
  if (tier !== undefined) route.tier = tier;
  if (isolationMode !== undefined) route.isolationMode = isolationMode;
  return route;
}

test("groupRouteResolvedRows keeps default fresh_session rows alone, even on one fixture scenario", () => {
  const rows = [
    routeRow({ action: "till_soil", scenario: "native_till_soil_v1" }),
    routeRow({ action: "water_crop", scenario: "native_till_soil_v1" }),
    routeRow({
      action: "plant_seed",
      scenario: "native_till_soil_v1",
      contract: { isolationMode: "fresh_session", tier: SINGLE_PLAYER_TIER },
    }),
    routeRow({ action: "reset_a", scenario: "native_till_soil_v1", contract: { isolationMode: "reset" } }),
    routeRow({ action: "reset_b", scenario: "native_till_soil_v1", contract: { isolationMode: "reset" } }),
  ];
  const grouped = groupRouteResolvedRows(rows);
  assert.equal(grouped.pairedLive.length, 0);
  assert.equal(grouped.blocked.length, 0);
  assert.equal(grouped.groups.length, 5);
  const expectedActions = ["till_soil", "water_crop", "plant_seed", "reset_a", "reset_b"];
  assert.deepEqual(
    grouped.groups.map((group) => group.actions.map((action) => action.actionId)),
    expectedActions.map((actionId) => [actionId]),
  );
  assert.deepEqual(
    grouped.groups.map((group) => group.isolationMode),
    ["fresh_session", "fresh_session", "fresh_session", "reset", "reset"],
  );
  for (const group of grouped.groups) assert.equal(group.sharedSession, false);
  assert.notEqual(grouped.groups[3].key, grouped.groups[4].key);
});

test("explicit shared_session contracts group only inside one fixture scenario", () => {
  const rows = [
    routeRow({
      action: "alpha_action",
      scenario: "native_shared_v1",
      contract: { isolationMode: "shared_session", tier: SINGLE_PLAYER_TIER },
    }),
    routeRow({ action: "beta_action", scenario: "native_shared_v1", contract: { isolationMode: "shared_session" } }),
    routeRow({ action: "gamma_action", scenario: "native_other_v1", contract: { isolationMode: "shared_session" } }),
    routeRow({ action: "delta_action", scenario: "native_shared_v1" }),
  ];
  const grouped = groupRouteResolvedRows(rows);
  assert.equal(grouped.blocked.length, 0);
  assert.equal(grouped.pairedLive.length, 0);
  assert.equal(grouped.groups.length, 3);
  const shared = grouped.groups[0];
  assert.equal(shared.sharedSession, true);
  assert.equal(shared.fixtureScenario, "native_shared_v1");
  assert.equal(shared.isolationMode, "shared_session");
  assert.equal(shared.key, "native_shared_v1/shared_session");
  assert.deepEqual(
    shared.actions.map((entry) => entry.actionId),
    ["alpha_action", "beta_action"],
  );
  assert.deepEqual(
    grouped.groups[1].actions.map((entry) => entry.actionId),
    ["gamma_action"],
  );
  assert.deepEqual(
    grouped.groups[2].actions.map((entry) => entry.actionId),
    ["delta_action"],
  );
  assert.equal(grouped.groups[2].sharedSession, false);
  assert.equal(grouped.groups[2].isolationMode, "fresh_session");
});

test("paired_live tier is excluded from the single-player batch and reported as paired_live", () => {
  const rows = [
    routeRow({
      action: "send_multiplayer_chat",
      scenario: "native_farmhand_chat_v1",
      contract: { tier: PAIRED_LIVE_TIER, isolationMode: "shared_session" },
    }),
    routeRow({
      action: "till_soil",
      scenario: "native_farmhand_chat_v1",
      contract: { tier: SINGLE_PLAYER_TIER, isolationMode: "shared_session" },
    }),
    routeRow({ action: "accompany_player", scenario: "native_paired_companion_v1", tier: PAIRED_LIVE_TIER }),
  ];
  const grouped = groupRouteResolvedRows(rows);
  assert.equal(grouped.blocked.length, 0);
  assert.equal(grouped.groups.length, 1);
  assert.deepEqual(
    grouped.groups[0].actions.map((entry) => entry.actionId),
    ["till_soil"],
  );
  assert.deepEqual(
    grouped.pairedLive.map((entry) => entry.actionId),
    ["send_multiplayer_chat", "accompany_player"],
  );
  for (const entry of grouped.pairedLive) {
    assert.equal(entry.tier, PAIRED_LIVE_TIER);
    assert.equal(entry.reasonCode, "paired_live");
  }
});

test("unsafe or invalid grouping metadata is blocked instead of joining a group", () => {
  const rows = [
    routeRow({
      action: "missing_runner",
      scenario: "native_till_soil_v1",
      problem: { code: "stardew_action_gate_runner_absent", action: "missing_runner", detail: "tools/missing.mjs" },
    }),
    routeRow({ action: "shared_no_scenario", scenario: null, contract: { isolationMode: "shared_session" } }),
    routeRow({ action: "bad_mode", scenario: "native_till_soil_v1", contract: { isolationMode: "group_everything" } }),
    routeRow({ action: "heavy", scenario: "native_till_soil_v1", contract: { tier: "heavy_real_window" } }),
    routeRow({ action: "bad_scenario", scenario: 42, contract: {} }),
    routeRow({ action: "safe", scenario: "native_till_soil_v1" }),
  ];
  const grouped = groupRouteResolvedRows(rows);
  assert.deepEqual(
    grouped.groups.map((group) => group.actions[0].actionId),
    ["safe"],
  );
  assert.deepEqual(
    grouped.blocked.map((entry) => entry.reasonCode),
    [
      "gate_route_stardew_action_gate_runner_absent",
      "shared_session_scenario_missing",
      "invalid_isolation_mode:group_everything",
      "gate_tier_not_batchable:heavy_real_window",
      "invalid_fixture_scenario",
    ],
  );
  assert.deepEqual(
    grouped.blocked.map((entry) => entry.actionId),
    ["missing_runner", "shared_no_scenario", "bad_mode", "heavy", "bad_scenario"],
  );
});

test("inspectFixtureBootstrapState detects binding and template readiness without writing", () => {
  const { fixtureRoot } = fixtureContext();
  let state = inspectFixtureBootstrapState({ fixtureRoot, saveName: OBSERVED, logicalSaveName: LOGICAL });
  assert.equal(state.ready, false);
  assert.deepEqual(state.missing, ["binding", "template"]);
  assert.equal(state.binding, null);
  assert.equal(readdirSync(fixtureRoot).length, 0);

  writeBinding(fixtureRoot);
  state = inspectFixtureBootstrapState({ fixtureRoot, saveName: OBSERVED, logicalSaveName: LOGICAL });
  assert.equal(state.ready, false);
  assert.deepEqual(state.missing, ["template"]);
  assert.equal(state.binding.observedSaveSlot, OBSERVED);

  writeTemplate(fixtureRoot);
  state = inspectFixtureBootstrapState({ fixtureRoot, saveName: OBSERVED, logicalSaveName: LOGICAL });
  assert.equal(state.ready, true);
  assert.deepEqual(state.missing, []);
  assert.equal(state.templateReady, true);
});

function fixtureContext(overrides = {}) {
  const root = tempRoot();
  const fixtureRoot = join(root, "fixtures");
  mkdirSync(fixtureRoot, { recursive: true });
  for (const name of ["mods", "release", "game", "Saves"]) mkdirSync(join(root, name), { recursive: true });
  return {
    root,
    fixtureRoot,
    options: {
      fixtureRoot,
      modsPath: join(root, "mods"),
      releaseDir: join(root, "release"),
      gamePath: join(root, "game"),
      stardewSaveRoot: join(root, "Saves"),
      runDir: join(root, "bootstrap-run"),
      saveName: OBSERVED,
      logicalSaveName: LOGICAL,
      action: "move_to_tile",
      timeoutSeconds: 120,
      windowMode: "background",
      ...overrides,
    },
  };
}

function writeBinding(
  fixtureRoot,
  { logical = LOGICAL, observed = OBSERVED, fileName = `${logical}.native-local-binding.json` } = {},
) {
  writeFileSync(
    join(fixtureRoot, fileName),
    JSON.stringify({
      version: 1,
      logicalSaveName: logical,
      observedSaveSlot: observed,
      saveId: "save_probe",
      worldId: "world_probe",
      playerId: "player_probe",
      companionId: "companion_probe",
    }),
    "utf8",
  );
}

function writeTemplate(fixtureRoot, slot = OBSERVED) {
  const directory = join(fixtureRoot, "templates", slot);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, slot), "<SaveGame />", "utf8");
  writeFileSync(join(directory, "SaveGameInfo"), "<SaveGameInfo />", "utf8");
}

function flagValue(args, flag) {
  const index = args.indexOf(flag);
  assert.notEqual(index, -1, `missing flag ${flag}`);
  return args[index + 1];
}

test("preflight bootstraps a missing binding, then initializes its template in prerequisite order", async () => {
  const { fixtureRoot, options } = fixtureContext();
  const calls = [];
  let processChecks = 0;
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      processChecks += 1;
      return [];
    },
    runCommand: async (invocation) => {
      calls.push(invocation);
      if (invocation.step === "bootstrap_binding") {
        assert.equal(existsSync(join(fixtureRoot, `${LOGICAL}.native-local-binding.json`)), false);
        assert.equal(existsSync(join(fixtureRoot, "templates", OBSERVED)), false);
        writeBinding(fixtureRoot);
        return { exitCode: 0, timedOut: false, stdout: '{"state":"native_fixture_bootstrapped"}', stderr: "" };
      }
      if (invocation.step === "initialize_template") {
        assert.equal(existsSync(join(fixtureRoot, `${LOGICAL}.native-local-binding.json`)), true);
        assert.equal(existsSync(join(fixtureRoot, "templates", OBSERVED)), false);
        writeTemplate(fixtureRoot, OBSERVED);
        return { exitCode: 0, timedOut: false, stdout: '{"state":"template_initialized"}', stderr: "" };
      }
      throw new Error(`unexpected_step:${invocation.step}`);
    },
  });

  assert.equal(result.state, "ready");
  assert.equal(result.reasonCode, "fixture_bootstrap_ready");
  assert.equal(result.saveName, OBSERVED);
  assert.equal(result.templateName, OBSERVED);
  assert.equal(result.observedSaveSlot, OBSERVED);
  assert.deepEqual(result.steps, ["bootstrap_binding", "initialize_template"]);
  assert.equal(result.bootstrapped, true);
  assert.equal(result.templateInitialized, true);
  assert.equal(result.bindingPath, join(fixtureRoot, `${LOGICAL}.native-local-binding.json`));
  assert.equal(result.templatePath, join(fixtureRoot, "templates", OBSERVED));
  assert.equal(processChecks, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((call) => call.step),
    ["bootstrap_binding", "initialize_template"],
  );
  assert.equal(
    calls.every((call) => call.command === "pwsh"),
    true,
  );

  const bootstrapArgs = calls[0].args;
  assert.equal(bootstrapArgs.at(-1), "-BootstrapNativeSave");
  assert.equal(flagValue(bootstrapArgs, "-File"), MOVE_FIXTURE_LAUNCHER_PATH);
  assert.equal(flagValue(bootstrapArgs, "-FixtureRoot"), fixtureRoot);
  assert.equal(flagValue(bootstrapArgs, "-SaveName"), LOGICAL);
  assert.equal(flagValue(bootstrapArgs, "-TemplateName"), LOGICAL);
  assert.equal(flagValue(bootstrapArgs, "-Action"), "move_to_tile");
  assert.equal(flagValue(bootstrapArgs, "-WindowMode"), "background");
  assert.equal(flagValue(bootstrapArgs, "-TimeoutSeconds"), "120");

  const initArgs = calls[1].args;
  assert.equal(flagValue(initArgs, "-File"), PREPARE_ACTION_FIXTURE_SCRIPT_PATH);
  assert.equal(flagValue(initArgs, "-FixtureRoot"), fixtureRoot);
  assert.equal(flagValue(initArgs, "-TemplateName"), OBSERVED);
  assert.equal(flagValue(initArgs, "-SaveName"), OBSERVED);
  assert.equal(flagValue(initArgs, "-InitializeFromSaveName"), OBSERVED);
  assert.equal(flagValue(initArgs, "-StardewSaveRoot"), options.stardewSaveRoot);
  // The preflight never writes a launcher of its own.
  assert.equal(
    readdirSync(fixtureRoot).some((name) => name.endsWith(".ps1")),
    false,
  );
});

test("existing binding with a missing template skips bootstrap and initializes only the template", async () => {
  const { fixtureRoot, options } = fixtureContext();
  writeBinding(fixtureRoot);
  const calls = [];
  let processChecks = 0;
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      processChecks += 1;
      return [];
    },
    runCommand: async (invocation) => {
      calls.push(invocation);
      if (invocation.step !== "initialize_template") throw new Error(`unexpected_step:${invocation.step}`);
      writeTemplate(fixtureRoot, OBSERVED);
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.state, "ready");
  assert.deepEqual(result.steps, ["initialize_template"]);
  assert.equal(result.bootstrapped, false);
  assert.equal(result.templateInitialized, true);
  assert.equal(result.bindingPath, join(fixtureRoot, `${LOGICAL}.native-local-binding.json`));
  assert.equal(processChecks, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.includes("-BootstrapNativeSave"), false);
  assert.equal(flagValue(calls[0].args, "-InitializeFromSaveName"), OBSERVED);
});

test("a ready fixture root runs no command at all", async () => {
  const { fixtureRoot, options } = fixtureContext();
  writeBinding(fixtureRoot);
  writeTemplate(fixtureRoot, OBSERVED);
  let processChecks = 0;
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      processChecks += 1;
      return [];
    },
    runCommand: async () => {
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "ready");
  assert.equal(result.reasonCode, "fixture_bootstrap_ready");
  assert.deepEqual(result.steps, []);
  assert.equal(result.bootstrapped, false);
  assert.equal(result.templateInitialized, false);
  assert.equal(result.observedSaveSlot, OBSERVED);
  assert.equal(processChecks, 1);
});

test("a logical-only request discovers the observed slot from its binding", async () => {
  const { fixtureRoot, options } = fixtureContext({
    saveName: undefined,
    templateName: undefined,
    logicalSaveName: LOGICAL,
  });
  writeBinding(fixtureRoot);
  const calls = [];
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => [],
    runCommand: async (invocation) => {
      calls.push(invocation);
      writeTemplate(fixtureRoot, OBSERVED);
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.state, "ready");
  assert.equal(result.saveName, OBSERVED);
  assert.equal(result.templateName, OBSERVED);
  assert.deepEqual(result.steps, ["initialize_template"]);
  assert.equal(flagValue(calls[0].args, "-TemplateName"), OBSERVED);
  assert.equal(flagValue(calls[0].args, "-InitializeFromSaveName"), OBSERVED);
});

test("running Stardew/SMAPI processes fail closed before any command or mutation", async () => {
  const { fixtureRoot, options } = fixtureContext();
  let processChecks = 0;
  let commandCalls = 0;
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      processChecks += 1;
      return [{ name: "Stardew Valley", id: 4242 }];
    },
    runCommand: async () => {
      commandCalls += 1;
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "stardew_process_running");
  assert.deepEqual(result.runningProcesses, ["Stardew Valley#4242"]);
  assert.deepEqual(result.steps, []);
  assert.equal(processChecks, 1);
  assert.equal(commandCalls, 0);
  assert.equal(existsSync(options.runDir), false);
  assert.deepEqual(readdirSync(fixtureRoot), []);
});

test("a game process remaining after bootstrap blocks template initialization", async () => {
  const { fixtureRoot, options } = fixtureContext();
  let processChecks = 0;
  const calls = [];
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      processChecks += 1;
      return processChecks === 1 ? [] : [{ name: "StardewModdingAPI", id: 99 }];
    },
    runCommand: async (invocation) => {
      calls.push(invocation);
      if (invocation.step === "bootstrap_binding") {
        writeBinding(fixtureRoot);
        return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
      }
      throw new Error(`unexpected_step:${invocation.step}`);
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "stardew_process_running");
  assert.equal(result.stage, "after_bootstrap_binding");
  assert.deepEqual(result.steps, ["bootstrap_binding"]);
  assert.equal(processChecks, 2);
  assert.deepEqual(
    calls.map((call) => call.step),
    ["bootstrap_binding"],
  );
  assert.equal(existsSync(join(fixtureRoot, "templates", OBSERVED)), false);
});

test("a process-query failure fails closed before any command", async () => {
  const { options } = fixtureContext();
  let commandCalls = 0;
  const result = await preflightFixtureBootstrap(options, {
    listGameProcesses: async () => {
      throw new Error("tasklist_unavailable");
    },
    runCommand: async () => {
      commandCalls += 1;
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "stardew_process_check_failed");
  assert.equal(result.detail, "tasklist_unavailable");
  assert.equal(commandCalls, 0);
});

test("unsafe inputs fail closed before process query or command", async () => {
  const cases = [
    ["relative fixture root", () => ({ fixtureRoot: "relative/fixtures" }), "unsafe_fixture_root_path"],
    [
      "missing fixture root",
      (ctx) => ({ fixtureRoot: join(ctx.root, "absent-fixtures") }),
      "unsafe_fixture_root_missing",
    ],
    ["relative mods path", () => ({ modsPath: "relative/mods" }), "unsafe_mods_path"],
    ["relative release dir", () => ({ releaseDir: "relative/release" }), "unsafe_release_dir"],
    ["relative game path", () => ({ gamePath: "relative/game" }), "unsafe_game_path"],
    ["overlapping save root", (ctx) => ({ stardewSaveRoot: ctx.fixtureRoot }), "unsafe_fixture_save_roots_overlap"],
    ["save name traversal", () => ({ saveName: "../GameBuddyFixtureEscape_1" }), "unsafe_save_name"],
    ["template mismatch", () => ({ templateName: "GameBuddyFixtureOther_1" }), "unsafe_template_save_mismatch"],
    ["logical name invalid", () => ({ logicalSaveName: "GameBuddyFixtureBad-Name" }), "unsafe_logical_save_name"],
    [
      "logical name mismatch",
      () => ({ logicalSaveName: "GameBuddyFixtureOther" }),
      "unsafe_logical_save_name_mismatch",
    ],
    ["action traversal", () => ({ action: "../escape" }), "unsafe_action_id"],
    ["timeout too small", () => ({ timeoutSeconds: 5 }), "unsafe_timeout_seconds"],
    ["window mode unknown", () => ({ windowMode: "sideways" }), "unsafe_window_mode"],
    ["relative run dir", () => ({ runDir: "relative/run" }), "unsafe_run_dir"],
  ];
  for (const [label, patch, expectedReason] of cases) {
    const context = fixtureContext();
    const options = { ...context.options, ...patch(context) };
    let processChecks = 0;
    let commandCalls = 0;
    const result = await preflightFixtureBootstrap(options, {
      listGameProcesses: async () => {
        processChecks += 1;
        return [];
      },
      runCommand: async () => {
        commandCalls += 1;
        throw new Error("must_not_run_command");
      },
    });
    assert.equal(result.state, "blocked", label);
    assert.equal(result.reasonCode, expectedReason, label);
    assert.equal(processChecks, 0, `${label}: unsafe input must be refused before process query`);
    assert.equal(commandCalls, 0, `${label}: unsafe input must be refused before any command`);
  }
});

test("bootstrap launcher failures block template initialization", async () => {
  const cases = [
    [
      "nonzero exit",
      async () => ({ exitCode: 2, timedOut: false, stdout: "", stderr: "" }),
      "bootstrap_launcher_failed:2",
    ],
    [
      "timeout",
      async () => ({ exitCode: null, timedOut: true, stdout: "", stderr: "" }),
      "bootstrap_launcher_failed:timeout",
    ],
    [
      "runner throw",
      async () => {
        throw new Error("fake_spawn_failed");
      },
      "bootstrap_launcher_failed:fake_spawn_failed",
    ],
  ];
  for (const [label, handler, expectedReason] of cases) {
    const { fixtureRoot, options } = fixtureContext();
    const calls = [];
    const result = await preflightFixtureBootstrap(options, {
      listGameProcesses: async () => [],
      runCommand: async (invocation) => {
        calls.push(invocation);
        if (invocation.step !== "bootstrap_binding") throw new Error(`unexpected_step:${invocation.step}`);
        return handler();
      },
    });
    assert.equal(result.state, "blocked", label);
    assert.equal(result.reasonCode, expectedReason, label);
    assert.deepEqual(result.steps, ["bootstrap_binding"], label);
    assert.deepEqual(
      calls.map((call) => call.step),
      ["bootstrap_binding"],
      label,
    );
    assert.equal(existsSync(join(fixtureRoot, "templates", OBSERVED)), false, label);
  }
});

test("bootstrap without a produced or matching binding fails closed", async () => {
  const missing = fixtureContext();
  const missingCalls = [];
  const missingResult = await preflightFixtureBootstrap(missing.options, {
    listGameProcesses: async () => [],
    runCommand: async (invocation) => {
      missingCalls.push(invocation);
      if (invocation.step !== "bootstrap_binding") throw new Error(`unexpected_step:${invocation.step}`);
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    },
  });
  assert.equal(missingResult.state, "blocked");
  assert.equal(missingResult.reasonCode, "bootstrap_binding_missing");
  assert.deepEqual(missingResult.steps, ["bootstrap_binding"]);
  assert.deepEqual(
    missingCalls.map((call) => call.step),
    ["bootstrap_binding"],
  );
  assert.equal(existsSync(join(missing.fixtureRoot, "templates", OBSERVED)), false);

  const mismatch = fixtureContext();
  const mismatchCalls = [];
  const mismatchResult = await preflightFixtureBootstrap(mismatch.options, {
    listGameProcesses: async () => [],
    runCommand: async (invocation) => {
      mismatchCalls.push(invocation);
      if (invocation.step !== "bootstrap_binding") throw new Error(`unexpected_step:${invocation.step}`);
      writeBinding(mismatch.fixtureRoot, { logical: LOGICAL, observed: "GameBuddyFixtureBatch_999" });
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    },
  });
  assert.equal(mismatchResult.state, "blocked");
  assert.equal(mismatchResult.reasonCode, "bootstrap_observed_slot_mismatch:GameBuddyFixtureBatch_999");
  assert.deepEqual(mismatchResult.steps, ["bootstrap_binding"]);
  assert.deepEqual(
    mismatchCalls.map((call) => call.step),
    ["bootstrap_binding"],
  );
  assert.equal(existsSync(join(mismatch.fixtureRoot, "templates", OBSERVED)), false);
});

test("template initialization failures and a missing post-template fail closed", async () => {
  const cases = [
    [
      "nonzero exit",
      async () => ({ exitCode: 1, timedOut: false, stdout: "", stderr: "" }),
      "template_initialize_failed:1",
    ],
    [
      "timeout",
      async () => ({ exitCode: null, timedOut: true, stdout: "", stderr: "" }),
      "template_initialize_failed:timeout",
    ],
    [
      "runner throw",
      async () => {
        throw new Error("fake_prepare_failed");
      },
      "template_initialize_failed:fake_prepare_failed",
    ],
    [
      "no template produced",
      async () => ({ exitCode: 0, timedOut: false, stdout: "", stderr: "" }),
      "template_missing_after_initialize",
    ],
  ];
  for (const [label, handler, expectedReason] of cases) {
    const { fixtureRoot, options } = fixtureContext();
    writeBinding(fixtureRoot);
    const calls = [];
    const result = await preflightFixtureBootstrap(options, {
      listGameProcesses: async () => [],
      runCommand: async (invocation) => {
        calls.push(invocation);
        if (invocation.step !== "initialize_template") throw new Error(`unexpected_step:${invocation.step}`);
        return handler();
      },
    });
    assert.equal(result.state, "blocked", label);
    assert.equal(result.reasonCode, expectedReason, label);
    assert.deepEqual(result.steps, ["initialize_template"], label);
    assert.deepEqual(
      calls.map((call) => call.step),
      ["initialize_template"],
      label,
    );
    assert.equal(existsSync(join(fixtureRoot, "templates", OBSERVED)), false, label);
  }
});

test("existing binding/template problems fail closed without commands", async () => {
  let context = fixtureContext();
  writeBinding(context.fixtureRoot, { logical: LOGICAL, observed: "GameBuddyFixtureBatch_999" });
  let calls = 0;
  let result = await preflightFixtureBootstrap(context.options, {
    listGameProcesses: async () => [],
    runCommand: async () => {
      calls += 1;
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "bootstrap_observed_slot_mismatch:GameBuddyFixtureBatch_999");
  assert.equal(calls, 0);

  context = fixtureContext();
  writeFileSync(join(context.fixtureRoot, `${LOGICAL}.native-local-binding.json`), "{not-json", "utf8");
  calls = 0;
  result = await preflightFixtureBootstrap(context.options, {
    listGameProcesses: async () => [],
    runCommand: async () => {
      calls += 1;
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, `fixture_binding_unreadable:${LOGICAL}.native-local-binding.json`);
  assert.equal(calls, 0);

  context = fixtureContext();
  writeBinding(context.fixtureRoot);
  writeFileSync(join(context.fixtureRoot, `${LOGICAL}.other.json`), "{}", "utf8");
  const incompleteTemplate = join(context.fixtureRoot, "templates", OBSERVED);
  mkdirSync(incompleteTemplate, { recursive: true });
  writeFileSync(join(incompleteTemplate, "SaveGameInfo"), "<SaveGameInfo />", "utf8");
  calls = 0;
  result = await preflightFixtureBootstrap(context.options, {
    listGameProcesses: async () => [],
    runCommand: async () => {
      calls += 1;
      throw new Error("must_not_run_command");
    },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "fixture_template_incomplete");
  assert.equal(calls, 0);
});

test("the bootstrap chain names existing authority files and never adds a launcher", () => {
  for (const path of [BOOTSTRAP_FIXTURE_SCRIPT_PATH, MOVE_FIXTURE_LAUNCHER_PATH, PREPARE_ACTION_FIXTURE_SCRIPT_PATH]) {
    assert.equal(existsSync(path), true, `${path} must be an existing authority artifact`);
  }
  assert.match(
    MOVE_FIXTURE_LAUNCHER_PATH,
    /packages[\\/]+stardew-tooling[\\/]+scripts[\\/]+run-stardew-native-local-player-move-fixture\.ps1$/u,
  );
  assert.equal(logicalNameFromObservedSlot(OBSERVED), LOGICAL);
  assert.equal(logicalNameFromObservedSlot("not-an-observed-slot"), null);
});
