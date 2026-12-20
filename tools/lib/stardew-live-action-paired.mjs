import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STARDEW_SHARED_WORLD_ACTION_SCENARIOS } from "../stardew-action-gate-descriptors.mjs";
import { parsePairedLiveSmokeResult, runPairedLivePlayerGate } from "./stardew-paired-live-player-launch.mjs";

/**
 * ONE ACTION, LIVE, IN A TWO-PLAYER WORLD - the `live-action` runner's paired topology.
 *
 * <p>
 * THE TOPOLOGY IS THE PLAYER-LAUNCHED ONE. The external player Stardew/SMAPI/Mod is launched
 * through the env-gated `PlayerLaunchProbe` service contract, the Host's own player-launched
 * session service publishes the discovery record and issues the real session material, and the
 * player's Mod arms `PlayerLaunchedHosting` itself. The paired AI client joins through the signed
 * farmhand manifest and the existing action smoke runner remains the single bridge consumer and
 * the authority for the action's own evidence. The old two-process Player Host/AI-client driver
 * is not a fallback.
 * </p>
 *
 * <p>
 * AND IT DOES NOT TAKE THE FOREGROUND: the window shape travels to both SMAPI launches, and the
 * paired default is `minimized` - no raise, no focus, and the window still DRAWS, which the
 * provisioning cycle needs. Measured 2026-12-08 on this gate: `background` reached
 * `session_advertisement_mismatch` on the AI client (rendering is skipped in that mode by design,
 * `WindowModeController.ShouldSkipRender`, and provisioning rides the engine's own `SaveGameMenu`
 * cycle), `visible` passed but took the foreground on the operator's machine, and `minimized` passed.
 * </p>
 */
const PAIRED_TEMPLATE_SAVE_NAME = "GameBuddyFixtureNavigation";

const SURFACE = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";

/**
 * THE ACTION'S DECLARED LIFECYCLE, read from the surface artifact the Mod exports.
 *
 * <p>
 * The AI profile may list an action under `ExperimentalActions` only while the catalog calls it
 * experimental; listing a `live_verified` one is refused at launch and the fixture then never
 * advances (measured 2026-12-08, right after the four posture primitives were promoted). Reading
 * the artifact keeps this in step with the Mod instead of pinning a constant here.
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

export async function runPairedLiveAction(plan, deps = {}) {
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();
  // THE PROVISIONING SAVE CYCLE NEEDS A WINDOW THAT DRAWS. Measured 2026-12-08 on the paired
  // `accompany_player` gate: with `-WindowMode background` the Host built the cabin and wrote the
  // binding, and the AI client then failed closed with `session_advertisement_mismatch` - the
  // manifest it validated did not match the advertisement it read - while the identical run with a
  // drawn window reached `action_passed`. `background` also skips GPU rendering by design
  // (`WindowModeController.ShouldSkipRender`), and provisioning rides the engine's own `SaveGameMenu`
  // cycle.
  //
  // SO THE PAIRED DEFAULT IS `minimized`: it draws without raising or focusing, which is the
  // operator requirement - a harness run must not steal the foreground.
  const windowMode = plan.windowModeExplicit === true ? plan.windowMode : "minimized";
  const scenario = pairedScenarioOf(plan.action);
  if (scenario !== null && windowMode === "background") {
    return block({
      state: "blocked",
      reasonCode: "paired_topology_needs_a_drawable_window:background",
      action: plan.action,
      note: "the Host provisions its Farmhand through the engine's own save cycle and publishes the join manifest only after that cycle; with rendering skipped the AI client failed closed with `session_advertisement_mismatch`. Use the default (`minimized`, which does not raise or focus the window) or `visible`.",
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
  const gate = await runPairedLivePlayerGate(
    {
      action: plan.action,
      scenario,
      experimental: lifecycleOf(plan.action) === "experimental",
      runnerFile: plan.runnerFile,
      gamePath: plan.gamePath,
      releaseDir: plan.releaseDir,
      fixtureRoot: plan.fixtureRoot,
      sourceModsRoot: plan.modsPath,
      saveName: plan.saveName ?? PAIRED_TEMPLATE_SAVE_NAME,
      expectedFarmhandId: plan.expectedFarmhandId,
      runRoot,
      windowMode,
      timeoutSeconds: plan.timeoutSeconds,
      requiresHostPlayerChannel: true,
      ...(plan.requireFixtureLiveLocale === undefined
        ? {}
        : { requireFixtureLiveLocale: plan.requireFixtureLiveLocale }),
    },
    deps,
  );
  const passed = gate.state === "passed";
  const reasonCode = passed ? (plan.smokeReasonCode ?? gate.reasonCode ?? "action_passed") : gate.reasonCode;
  return block({
    state: passed ? "passed" : gate.state === "failed" ? "failed" : "blocked",
    reasonCode,
    action: plan.action,
    note:
      gate.state === "blocked" && gate.reasonCode === "paired_live_smoke_result_missing"
        ? "the smoke runner printed no result record; its stderr tail is carried below"
        : undefined,
    startedAt,
    now,
    paired: {
      topology: gate.topology,
      scenario,
      runRoot,
      discoveryPath: gate.discoveryPath,
      hostServiceInstanceId: gate.hostServiceInstanceId,
      probeEvidencePath: gate.probeEvidencePath,
      smoke: gate.smoke,
      cleanup: gate.cleanup,
      driverExitCode: gate.smoke?.exitCode ?? null,
      driverState: gate.smoke?.state ?? null,
      actionExitCode: gate.smoke?.exitCode ?? null,
      actionResult: gate.smoke?.result ?? null,
      env: { GAMEBUDDY_WINDOW_MODE: windowMode },
      stderrTail: gate.smoke?.stderrTail ?? "",
    },
    restore: gate.restore,
  });
}

/** The smoke runner's LAST parseable JSON object carrying a `state`, or null. */
export function parseDriverResult(stdout) {
  return parsePairedLiveSmokeResult(stdout);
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
