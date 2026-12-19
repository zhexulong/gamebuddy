#!/usr/bin/env node
/**
 * Opt-in real-window heavy lane for Stage E: one background-mode Stardew+SMAPI cold session, a full save reload
 * launch, and the rollover save/menu path through the production fixture and bridge client. It is deliberately not
 * part of prelive; run it manually where the game is installed.
 *
 * The lane owns only timing, orchestration and exact-PID reclamation. Fixture preparation/restore, the game launch,
 * the bridge connection and the multi-day rollover are the existing production authorities.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareNativeLocalPlayerFixture,
  restoreNativeLocalPlayerFixture,
} from "../../../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { gameStardewSaveRoot } from "../../lib/stardew-lane-scope.mjs";
import { launchStardewLiveRun } from "../../lib/stardew-live-run.mjs";
import {
  connectNativeLocalClient,
  executeFresh,
  executeFreshAfterReobserve,
  observeFresh,
  waitForFreshSnapshot,
} from "../../lib/stardew-native-smoke-harness-v1.mjs";
import { listStardewProcessIds } from "../../lib/windows-process-tree.mjs";
import { reclaimGame, runFixtureSaveHarness } from "../../live-action.mjs";
import { TERMINAL_EXECUTION_STATES } from "../../terminal-execution-states.generated.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_GAME_PATH = "D:/Steam/steamapps/common/Stardew Valley";
const DEFAULT_SAVE_NAME = "GameBuddyFixtureStable2_453048112";
const DEFAULT_RESULT_PATH = join(REPOSITORY_ROOT, "tools", "eval", "stardew", "real-window-heavy-lane-baseline.json");

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function elapsed(started) {
  return Number((performance.now() - started).toFixed(1));
}

async function waitForExactPidGone(pid, timeoutMs = 20_000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (!listStardewProcessIds().includes(pid)) return true;
    await delay(250);
  }
  return !listStardewProcessIds().includes(pid);
}

function fixtureOptions({ fixtureRoot, saveName, binding, backupName, action, evidenceDir }) {
  const modsPath = join(fixtureRoot, "mods");
  const releaseDir = join(REPOSITORY_ROOT, "integrations", "stardew", "bin", "Release", "net6.0");
  return {
    root: fixtureRoot,
    modsPath,
    releaseDir,
    saveName,
    backupName,
    timeoutSeconds: 240,
    action,
    binding,
    stardewSaveRoot: gameStardewSaveRoot({ appData: process.env.APPDATA }),
    evidenceDir,
  };
}

async function launchAndObserve({
  gamePath,
  modsPath,
  config,
  logPath,
  timeoutMs = 240_000,
  observeTimeoutMs = 45_000,
}) {
  const started = performance.now();
  const handle = await launchStardewLiveRun({
    gamePath,
    modsPath,
    windowMode: "background",
    pipeName: config.PipeName,
    logPath,
    timeoutMs,
  });
  const launched = elapsed(started);
  let session = null;
  try {
    session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
    const connected = elapsed(started);
    const snapshot = await waitForFreshSnapshot(session.client, {
      timeoutMs: observeTimeoutMs,
      check: (fresh) =>
        fresh.actionable === true && fresh.activeExecution == null && fresh.actorDispositionKind !== "event",
    });
    return {
      handle,
      session,
      launchMs: launched,
      connectMs: connected,
      readyMs: elapsed(started),
      snapshot,
      logPath,
    };
  } catch (error) {
    await session?.close().catch(() => {});
    await reclaimGame({ handle }).catch(() => {});
    throw error;
  }
}

function findTerminal(receipts, accepted) {
  return [accepted, ...receipts].find(
    (receipt) =>
      receipt?.requestId === accepted.requestId &&
      receipt?.executionId === accepted.executionId &&
      TERMINAL_EXECUTION_STATES.includes(receipt.state),
  );
}

/**
 * Drives one real background-window night through the production actions. ShippingMenu is dismissed with the product's
 * own dismiss_modal (its close path writes nothing); LevelUpMenu is answered with respond_level_up confirm; SaveGameMenu
 * is waited for. Returns when the sleep terminal arrives or a named product refusal stops the run.
 */
async function runBackgroundRolloverNight(session, initialSnapshot, { nightTimeoutMs = 150_000 } = {}) {
  const requestId = `heavy_lane_sleep_${Date.now()}`;
  const accepted = await executeFresh(session.client, {
    action: "sleep",
    args: {},
    snapshot: initialSnapshot,
    requestId,
    idempotencyKey: `${requestId}_idem`,
    timeoutMs: 30_000,
  });
  if (accepted.state !== "accepted")
    return {
      ok: false,
      reasonCode: `sleep_not_accepted:${accepted.state}/${accepted.reasonCode}`,
      accepted,
      menus: [],
    };
  const deadline = Date.now() + nightTimeoutMs;
  const menus = [];
  let after = null;
  while (Date.now() < deadline) {
    const terminal = findTerminal(session.receipts, accepted);
    if (terminal) {
      after = await observeFresh(session.client, { actionable: false }).catch(() => null);
      const advanced =
        terminal.state === "succeeded" &&
        terminal.reasonCode === "day_advanced" &&
        after?.dayOfMonth === initialSnapshot.dayOfMonth + 1;
      return {
        ok: advanced,
        reasonCode: advanced
          ? "day_advanced"
          : `rollover_terminal_${terminal.state}/${terminal.reasonCode};day=${after?.dayOfMonth}`,
        accepted,
        terminal,
        after,
        menus,
      };
    }
    const snapshot = await observeFresh(session.client, { actionable: false }).catch(() => null);
    if (snapshot?.actorDispositionKind === "modal") {
      const menuType = String(snapshot.actorDispositionDetail ?? "unknown");
      if (menus.at(-1) !== menuType) menus.push(menuType);
      if (menuType === "ShippingMenu") {
        await executeFreshAfterReobserve(session.client, {
          action: "dismiss_modal",
          args: {},
          requestId: `heavy_lane_dismiss_${Date.now()}`,
          idempotencyKey: `heavy_lane_dismiss_${Date.now()}_idem`,
          timeoutMs: 30_000,
        }).catch(() => null);
      } else if (menuType === "LevelUpMenu") {
        const pending = snapshot.pendingLevelUpChoices?.[0];
        await executeFreshAfterReobserve(session.client, {
          action: "respond_level_up",
          args: {
            choice: "confirm",
            ...(pending ? { expectedSkill: pending.skill, expectedLevel: pending.level } : {}),
          },
          requestId: `heavy_lane_level_${Date.now()}`,
          idempotencyKey: `heavy_lane_level_${Date.now()}_idem`,
          timeoutMs: 30_000,
        }).catch(() => null);
      } else if (menuType !== "SaveGameMenu" && menuType !== "DialogueBox" && menuType !== "ReadyCheckDialog") {
        return { ok: false, reasonCode: `unexpected_rollover_menu:${menuType}`, accepted, menus, after: snapshot };
      }
    }
    await delay(150);
  }
  return { ok: false, reasonCode: "rollover_night_timeout", accepted, menus, after };
}

async function stopExact(stage, result) {
  if (!stage) return result;
  await stage.session?.close().catch(() => {});
  const reclaimed = await reclaimGame({ handle: stage.handle });
  const gone = await waitForExactPidGone(stage.handle.pid);
  return {
    ...result,
    pid: stage.handle.pid,
    reclaimed: { stillRunning: reclaimed?.stillRunning ?? [], allExactPidsGone: gone },
  };
}

function preflightHeavyLane({ gamePath, fixtureRoot, saveName }) {
  if (!existsSync(join(gamePath, "Stardew Valley.dll")))
    return {
      blocked: {
        state: "blocked",
        reasonCode: "game_path_missing",
        gamePath,
        itemListMenu: { status: "blocked", reason: "game_path_missing" },
      },
    };
  const existingGames = listStardewProcessIds();
  if (existingGames.length > 0)
    return { blocked: { state: "blocked", reasonCode: "existing_stardew_process", pids: existingGames } };
  const bindingPath = join(fixtureRoot, `${saveName}.native-local-binding.json`);
  if (!existsSync(bindingPath))
    return { blocked: { state: "blocked", reasonCode: "fixture_binding_missing", bindingPath } };
  const binding = JSON.parse(readFileSync(bindingPath, "utf8"));
  const modsPath = join(fixtureRoot, "mods");
  const evidenceDir = join(fixtureRoot, "logs");
  const backupName = `heavy-lane-${Date.now()}-fixture-backup`;
  const options = fixtureOptions({ fixtureRoot, saveName, binding, backupName, action: "multi_day", evidenceDir });
  const plan = { fixtureRoot, saveName, stardewSaveRoot: options.stardewSaveRoot };
  const logPath = join(evidenceDir, `real-window-heavy-lane-${Date.now()}.log`);
  return { modsPath, options, plan, logPath };
}

async function cleanupHeavyLane({ coldStage, reloadStage, saveRestored, prepared, plan, options }) {
  let cleanup = {};
  if (coldStage) {
    await coldStage.session?.close().catch(() => {});
    const reclaimed = await reclaimGame({ handle: coldStage.handle }).catch(() => null);
    cleanup = { ...cleanup, coldReclaimed: reclaimed, coldGone: await waitForExactPidGone(coldStage.handle.pid) };
  }
  if (reloadStage) {
    await reloadStage.session?.close().catch(() => {});
    const reclaimed = await reclaimGame({ handle: reloadStage.handle }).catch(() => null);
    cleanup = { ...cleanup, reloadReclaimed: reclaimed, reloadGone: await waitForExactPidGone(reloadStage.handle.pid) };
  }
  if (saveRestored) {
    try {
      runFixtureSaveHarness({ plan, cleanup: true });
      cleanup = { ...cleanup, saveRestored: true };
    } catch (error) {
      cleanup = { ...cleanup, saveRestoreError: String(error?.message ?? error).slice(0, 200) };
    }
  }
  if (prepared) {
    try {
      await restoreNativeLocalPlayerFixture(options);
      cleanup = { ...cleanup, fixtureRestored: true };
    } catch (error) {
      cleanup = { ...cleanup, fixtureRestoreError: String(error?.message ?? error).slice(0, 200) };
    }
  }
  return cleanup;
}

function snapshotSummary(stage) {
  return {
    launchMs: stage.launchMs,
    connectMs: stage.connectMs,
    readyMs: stage.readyMs,
    location: stage.snapshot.location,
    dayOfMonth: stage.snapshot.dayOfMonth,
    actorDispositionKind: stage.snapshot.actorDispositionKind,
    actorDispositionDetail: String(stage.snapshot.actorDispositionDetail ?? "").slice(0, 300),
    pid: stage.handle.pid,
  };
}

/**
 * Runs one cold launch (fixture prepare -> launch -> actionable snapshot), one real background-window rollover through
 * the product's own actions, a full reload launch against the same prepared save, and exact-PID cleanup. No game is
 * killed by image name; an already running Stardew process refuses the lane before it starts.
 */
export async function runRealWindowHeavyLane({
  gamePath = process.env.GAMEBUDDY_STARDEW_GAME_PATH || DEFAULT_GAME_PATH,
  fixtureRoot = join(process.env.LOCALAPPDATA ?? "", "GameBuddy", "stardew-fixtures"),
  saveName = DEFAULT_SAVE_NAME,
  resultPath = null,
} = {}) {
  const started = performance.now();
  const preflight = preflightHeavyLane({ gamePath, fixtureRoot, saveName });
  if (preflight.blocked) return preflight.blocked;
  const { modsPath, options, plan, logPath } = preflight;
  let prepared = false;
  let saveRestored = false;
  let cold = null;
  let reload = null;
  let smoke = null;
  let coldStage = null;
  let reloadStage = null;
  let finalResult = null;
  try {
    const prepareStarted = performance.now();
    await prepareNativeLocalPlayerFixture(options);
    prepared = true;
    runFixtureSaveHarness({ plan, cleanup: false });
    saveRestored = true;
    const prepareMs = elapsed(prepareStarted);
    const config = JSON.parse(readFileSync(join(modsPath, "GameBuddy", "config.json"), "utf8"));
    coldStage = await launchAndObserve({ gamePath, modsPath, config, logPath });
    cold = snapshotSummary(coldStage);
    const smokeStarted = performance.now();
    smoke = await runBackgroundRolloverNight(coldStage.session, coldStage.snapshot, { nightTimeoutMs: 150_000 });
    const smokeMs = elapsed(smokeStarted);
    const stoppedCold = await stopExact(coldStage, {});
    coldStage = null;
    if (!stoppedCold.reclaimed.allExactPidsGone) throw new Error(`cold_pid_still_running:${stoppedCold.pid}`);

    reloadStage = await launchAndObserve({ gamePath, modsPath, config, logPath });
    reload = snapshotSummary(reloadStage);
    const stoppedReload = await stopExact(reloadStage, {});
    reloadStage = null;
    if (!stoppedReload.reclaimed.allExactPidsGone) throw new Error(`reload_pid_still_running:${stoppedReload.pid}`);

    const passed = smoke.ok === true && cold.readyMs > 0 && reload.readyMs > 0;
    finalResult = {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "real_window_heavy_lane_passed" : `smoke_blocked:${smoke.reasonCode}`,
      capturedAt: new Date().toISOString(),
      gamePath,
      fixtureRoot,
      saveName,
      windowMode: "background",
      prepareMs,
      cold,
      reload,
      comparison: {
        coldReadyMs: cold.readyMs,
        reloadReadyMs: reload.readyMs,
        deltaMs: Number((reload.readyMs - cold.readyMs).toFixed(1)),
        note: "reload is a full new game process loading the same prepared save, not an in-process hot reload",
      },
      rollover: {
        advanced: smoke.ok === true,
        reasonCode: smoke.reasonCode,
        menus: smoke.menus,
        terminal: smoke.terminal ? { state: smoke.terminal.state, reasonCode: smoke.terminal.reasonCode } : null,
        beforeDay: cold.dayOfMonth,
        afterDay: smoke.after?.dayOfMonth ?? null,
        afterDisposition: smoke.after?.actorDispositionKind ?? null,
        smokeMs,
      },
      exactPidCleanup: {
        coldPid: cold.pid,
        reloadPid: reload.pid,
        coldGone: true,
        reloadGone: true,
      },
      itemListMenu: {
        status: "blocked",
        reason: "no_native_fixture_opens_item_list_menu",
        note: "ItemListMenu still has no real-window fixture; it remains the named Stage E exclusion in modal-real-window-baseline.json",
      },
      totalMs: elapsed(started),
      logPath,
    };
  } catch (error) {
    finalResult = {
      state: "blocked",
      reasonCode: `heavy_lane_error:${String(error?.message ?? error).slice(0, 300)}`,
      prepareMs: null,
      windowMode: "background",
      cold,
      reload,
      smoke: smoke ? { ok: smoke.ok, reasonCode: smoke.reasonCode, menus: smoke.menus } : null,
      logPath,
      itemListMenu: { status: "blocked", reason: "no_native_fixture_opens_item_list_menu" },
      totalMs: elapsed(started),
    };
  }
  const cleanup = await cleanupHeavyLane({ coldStage, reloadStage, saveRestored, prepared, plan, options });
  finalResult = { ...finalResult, cleanup };
  if (
    cleanup.saveRestoreError ||
    cleanup.fixtureRestoreError ||
    cleanup.coldGone === false ||
    cleanup.reloadGone === false
  ) {
    finalResult = {
      ...finalResult,
      state: "blocked",
      reasonCode: `heavy_lane_cleanup_failed:${cleanup.saveRestoreError ?? cleanup.fixtureRestoreError ?? "pid_still_running"}`,
    };
  }
  if (resultPath) writeFileSync(resultPath, `${JSON.stringify(finalResult, null, 2)}\n`);
  return finalResult;
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--real-window") continue;
    if (!["--game-path", "--fixture-root", "--save-name", "--result-file"].includes(key))
      throw new Error(`invalid_heavy_lane_argument:${key}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing_heavy_lane_argument_value:${key}`);
    values[key] = value;
    index += 1;
  }
  return values;
}

async function main(argv) {
  const args = parseArgs(argv);
  const result = await runRealWindowHeavyLane({
    gamePath: args["--game-path"],
    fixtureRoot: args["--fixture-root"],
    saveName: args["--save-name"],
    resultPath: args["--result-file"] ?? DEFAULT_RESULT_PATH,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.state !== "passed") process.exitCode = 2;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file:///${process.argv[1].replaceAll("\\", "/")}`).href
) {
  await main(process.argv.slice(2));
}
