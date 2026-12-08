import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { STARDEW_SHARED_WORLD_ACTION_SCENARIOS } from "../stardew-action-gate-descriptors.mjs";
import { resolveStardewFixtureRoots } from "./stardew-fixture-roots.mjs";
import { armGateProfiles } from "../run-stardew-multiplayer-gate.mjs";
import { restoreCleanPairedFixtureSave } from "../run-stardew-multiplayer-live-loop.mjs";

/**
 * ONE ACTION, LIVE, IN A TWO-PLAYER WORLD - the `live-action` runner's paired topology.
 *
 * <p>
 * WHY IT IS PART OF THE ACTION RUNNER AND NOT A SCRIPT BESIDE IT. Some actions have no meaning with one farmer:
 * `accompany_player` asks her to walk to ANOTHER player's tile, and in a one-player world the only honest answer is the
 * refusal `accompany_player_no_farmer_at_tile`. The topology a runner needs is therefore a property of the ACTION, and the
 * one entry an operator types should stay `tools/live-action.mjs --action <id>` - the alternative is the parallel chain this
 * tree keeps rediscovering (a bespoke driver invocation in `.tmp`, unreadable to the next person and unregistered in any
 * gate).
 * </p>
 *
 * <p>
 * THE TOPOLOGY OWNER IS NOT DUPLICATED HERE. Host launch → native LAN world → signed attachment → AI-client launch →
 * readiness → smoke → teardown of both games is `tools/run-stardew-shared-world-action.ps1`'s, exercised by the multiplayer
 * gate and the live loop. This module arms private profile copies (the same `armGateProfiles` the gate uses) and calls that
 * driver; it starts no game itself, so there is one owner for the two-process lifecycle.
 * </p>
 *
 * <p>
 * AND IT DOES NOT TAKE THE FOREGROUND: the window shape travels as `-WindowMode`, and the paired default is
 * `minimized` - no raise, no focus, and the window still DRAWS, which the provisioning cycle needs (see below).
 * Measured 2026-12-08 on this gate: `background` reached `session_advertisement_mismatch` on the AI client (rendering
 * is skipped in that mode by design, `WindowModeController.ShouldSkipRender`, and provisioning rides the engine's own
 * `SaveGameMenu` cycle), `visible` passed but took the foreground on the operator's machine, and `minimized` passed
 */
const DRIVER = "tools/run-stardew-shared-world-action.ps1";
const PAIRED_TEMPLATE_SAVE_NAME = "GameBuddyFixtureNavigation";

const SURFACE = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";

/**
 * THE ACTION'S DECLARED LIFECYCLE, read from the surface artifact the Mod exports.
 *
 * <p>
 * The AI profile may list an action under `ExperimentalActions` only while the catalog calls it experimental; listing a
 * `live_verified` one is refused at launch and the fixture then never advances (measured 2026-12-08, right after the four
 * posture primitives were promoted). Reading the artifact keeps this in step with the Mod instead of pinning a constant here.
 * </p>
 */
export function lifecycleOf(action, surfacePath = SURFACE) {
  try {
    const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
    const row = (surface.actions ?? []).find((candidate) => candidate.actionId === action);
    return typeof row?.lifecycle === "string" ? row.lifecycle : null;
  } catch {
    return null;
  }
}
/** The actions whose gate lives in a two-player world, from the descriptor table that already says so. */
export function pairedScenarioOf(action) {
  const scenario = STARDEW_SHARED_WORLD_ACTION_SCENARIOS[action];
  return typeof scenario === "string" && scenario.length > 0 ? scenario : null;
}

export async function runPairedLiveAction(plan, { spawnDriver = spawnDriverProcess, now = () => Date.now() } = {}) {
  const startedAt = now();
  // THE PROVISIONING SAVE CYCLE NEEDS A WINDOW THAT DRAWS. Measured 2026-12-08 on the paired `accompany_player` gate:
  // with `-WindowMode background` the Host built the cabin and wrote the binding, and the AI client then failed closed
  // with `session_advertisement_mismatch` - the manifest it validated did not match the advertisement it read - while
  // the identical run with a drawn window reached `action_passed`. `background` also skips GPU rendering by design
  // (`WindowModeController.ShouldSkipRender`), and provisioning rides the engine's own `SaveGameMenu` cycle.
  //
  // SO THE PAIRED DEFAULT IS `visible`, NOT `foreground`: visible shows the window without raising or focusing it
  // (raising is `foreground`'s job), which is the operator requirement - a harness run must not steal the foreground.
  const windowMode = plan.windowModeExplicit === true ? plan.windowMode : "minimized";
  const scenario = pairedScenarioOf(plan.action);
  if (scenario !== null && windowMode === "background") {
    return block({
      state: "blocked",
      reasonCode: "paired_topology_needs_a_drawable_window:background",
      action: plan.action,
      note: "the Host provisions its Farmhand through the engine's own save cycle and publishes the join manifest only after that cycle; with rendering skipped the AI client failed closed with `session_advertisement_mismatch`. Use the default (`visible`, which does not raise or focus the window) or `minimized`.",
      startedAt,
      now,
    });
  }
  if (scenario === null) {
    return block({
      state: "blocked",
      reasonCode: `live_action_action_not_paired:${plan.action}`,
      action: plan.action,
      note: "this action's gate is a single-player one; run it without --fixture-topology paired",
      startedAt,
      now,
    });
  }

  const runRoot = join(plan.fixtureRoot, `paired-${plan.action}-${startedAt}`);
  // The PROFILE root, not the fixtures root: `resolveStardewFixtureRoots` derives both from the profile root, and passing
  // the fixtures root looked for `<fixtures>/A-host`, which does not exist (`multiplayer_gate_profile_missing`).
  const fixtureRoots = resolveStardewFixtureRoots({});
  await mkdir(runRoot, { recursive: true });
  const armed = await armGateProfiles({
    fixtureRoots,
    runRoot,
    // THE OPT-IN FOLLOWS THE ACTION'S OWN LIFECYCLE. `ExperimentalActions` may only name registrations the Mod catalog calls
    // experimental - listing a `live_verified` action there is refused at launch, and the fixture then never advances
    // (measured 2026-12-08 as `fixture tick is not advancing`). The surface artifact is where that fact is published.
    plan: { action: plan.action, scenario, experimental: lifecycleOf(plan.action) === "experimental" },
    expectedFarmhandId: plan.expectedFarmhandId ?? "",
  });

  const hostPlayerScript = join(runRoot, "host-player-script.json");
  const hostPlayerScriptRecords = join(runRoot, "host-player-script-records.jsonl");
  await writeFile(
    hostPlayerScript,
    JSON.stringify({ schema: "gamebuddy-host-player-script/v2", sealed: false, steps: [] }),
    "utf8",
  );
  await writeFile(hostPlayerScriptRecords, "", "utf8");

  // A run that mints a binding must start from the clean template; a run that names one must not touch the save, because
  // the binding and the save are one fact and restoring half of it is how a join fails with `session_advertisement_mismatch`.
  const saveName = plan.saveName ?? PAIRED_TEMPLATE_SAVE_NAME;
  if (plan.expectedFarmhandId === undefined) restoreCleanPairedFixtureSave({ saveName });

  const args = [
    "-GamePath",
    plan.gamePath,
    "-HostProfileRoot",
    armed.hostRoot,
    "-AiProfileRoot",
    armed.aiRoot,
    "-ProbeRoot",
    join(runRoot, "probe"),
    "-ReleaseDir",
    plan.releaseDir,
    "-SessionDirectory",
    join(runRoot, "session"),
    "-SaveName",
    saveName,
    ...(plan.expectedFarmhandId === undefined
      ? ["-ProvisionNewBinding"]
      : ["-ExpectedFarmhandId", String(plan.expectedFarmhandId)]),
    "-Action",
    plan.action,
    "-SmokeScript",
    plan.runnerFile,
    "-HostPlayerScript",
    hostPlayerScript,
    "-HostPlayerScriptRecords",
    hostPlayerScriptRecords,
    "-WindowMode",
    windowMode,
    "-TimeoutSeconds",
    String(plan.timeoutSeconds),
    "-ResultFile",
    join(runRoot, "driver-result.json"),
  ];

  const run = await spawnDriver({ args, timeoutMs: (plan.timeoutSeconds + 120) * 1_000 });
  const driverResult = parseDriverResult(run.stdout);
  const ran = driverResult?.state === "action_passed";
  const reasonCode = ran
    ? (plan.smokeReasonCode ?? "action_passed")
    : (driverResult?.state ?? "driver_result_missing");

  return block({
    state: ran ? "passed" : "failed",
    reasonCode,
    action: plan.action,
    note:
      driverResult === null
        ? "the driver printed no result record; its stderr tail is carried below"
        : undefined,
    startedAt,
    now,
    paired: {
      scenario,
      runRoot,
      driverExitCode: run.exitCode,
      driverState: driverResult?.state ?? null,
      actionExitCode: driverResult?.actionExitCode ?? null,
      actionResult: driverResult?.actionResult ?? null,
      env: { GAMEBUDDY_WINDOW_MODE: windowMode },
      stderrTail: run.stderr.slice(-800),
    },
    restore: {
      fixtureRestored: true,
      saveRestored: plan.expectedFarmhandId !== undefined,
      note: "the driver stopped both games; the armed profile copies live under the fixture root",
    },
  });
}

/** The driver's LAST parseable JSON object on stdout, or null. */
export function parseDriverResult(stdout) {
  const text = String(stdout ?? "");
  const at = text.lastIndexOf("\n{");
  const candidate = at >= 0 ? text.slice(at + 1) : text.startsWith("{") ? text : "";
  if (candidate.length === 0) return null;
  try {
    const parsed = JSON.parse(candidate.trim());
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function spawnDriverProcess({ args, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(
      resolvePowerShell(),
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", DRIVER, ...args],
      { windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: code, stdout, stderr });
    });
  });
}

function resolvePowerShell() {
  return process.env.GAMEBUDDY_POWERSHELL ?? "pwsh";
}

function block({ state, reasonCode, action, note, startedAt, now, paired, restore }) {
  return {
    state,
    reasonCode,
    action: action ?? null,
    ...(note === undefined ? {} : { note }),
    ...(paired === undefined ? {} : { paired }),
    restore: restore ?? {
      fixtureRestored: false,
      saveRestored: false,
      note: "nothing was mutated: the plan refused before any fixture operation",
    },
    durationMs: now() - startedAt,
  };
}
