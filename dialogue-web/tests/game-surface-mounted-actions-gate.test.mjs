/**
 * The player-launched Game surface is the product's only Game surface, and its Host mounts
 * only the operations its profile declares. A forwarded action the derivation offers is a
 * promise of a route; when the profile does not mount that route, the player's press lands
 * on 404 and the refusal view tells them to restart GameBuddy.
 *
 * The population is derived from the real player-launched presentation (`createPlayerLaunchedGamePresentation` ->
 * `readGame` -> `deriveGameSessionControls`) across every state shape the target can publish, and the mounted
 * operation set is read from the same profile. The check maps each offered forward action to the operation or
 * lifecycle seam it requires, so a future profile that drops an operation fails here by naming the action and
 * the missing operation instead of shipping a button whose only answer is `not_found`.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createPlayerLaunchedGamePresentation } from "../../host/src/composition/stardew/player-launched-game-presentation.js";
import { deriveGameSessionControls } from "../src/game-lifecycle-controls.ts";

const CONTEXT = Object.freeze({
  csrfToken: "QWxhZGRpbjpvcGVuIHNlc2FtZQ",
  browserSessionExpiresAtMs: 100_000,
});

const GAME_SESSION_ACTION_REQUIREMENTS = Object.freeze({
  terminal: null,
  wait_for_game: null,
  restart_gamebuddy: null,
  reread_game: "game.state.read",
  activate: "lifecycle.activate",
  setup: "game.prerequisites.setup",
  launch: "game.launch",
  stop: "game.stop",
  disconnect: "game.disconnect",
  endgame: "game.endgame",
  resume: "game.resume",
  retry_resume: "game.resume",
  cancel_resume: "game.resume.cancel",
  create: "game.create",
  reopen: "game.reopen",
});

const GAME_SESSION_ACTION_NAMES = Object.freeze({
  activate: "Activate",
  setup: "Setup",
  launch: "Launch",
  stop: "Stop",
  disconnect: "Disconnect",
  endgame: "Endgame",
  resume: "Resume",
  retry_resume: "Retry resume",
  cancel_resume: "Cancel resume",
  create: "Create",
  reopen: "Reopen",
  reread_game: "Read again",
});

/** Every way a real running action could be missing its Host operation, named by phase/action/operation. */
export function playerLaunchedMountedActionFindings(controls, mountedOperations) {
  const findings = [];
  for (const action of controls.forwardActions) {
    if (!Object.hasOwn(GAME_SESSION_ACTION_REQUIREMENTS, action)) {
      findings.push(`${controls.phase}: offers undeclared forward action ${JSON.stringify(action)}`);
      continue;
    }
    const required = GAME_SESSION_ACTION_REQUIREMENTS[action];
    if (required === null) continue;
    if (!mountedOperations.has(required))
      findings.push(
        `${controls.phase}: offers ${GAME_SESSION_ACTION_NAMES[action] ?? action} ("${action}"), ` +
          `but the mounted profile has no ${required} operation`,
      );
  }
  return findings;
}

test("the player-launched Game surface offers only forward actions its mounted profile can answer", async (t) => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "gb-player-launched-controls-"));
  let presentation;
  try {
    const manifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
      bootstrapOperationId: "bootstrap",
      authorityGeneration: 1,
    });
    const presentationStates = Object.freeze({
      idle: Object.freeze({
        phase: "idle",
        attached: false,
        generation: 0,
        connectionStatus: "none",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: null,
        gameSessionId: null,
        lastReason: "idle",
      }),
      attaching: Object.freeze({
        phase: "attaching",
        attached: false,
        generation: 1,
        connectionStatus: "reconnecting",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: null,
        gameSessionId: "session",
        lastReason: "attach_pending",
      }),
      staging: Object.freeze({
        phase: "staging",
        attached: false,
        generation: 1,
        connectionStatus: "reconnecting",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: null,
        gameSessionId: "session",
        lastReason: "staging",
      }),
      bridging: Object.freeze({
        phase: "bridging",
        attached: false,
        generation: 1,
        connectionStatus: "reconnecting",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: "pl1_example",
        gameSessionId: "session",
        lastReason: "bridging",
      }),
      live: Object.freeze({
        phase: "live",
        attached: true,
        generation: 1,
        connectionStatus: "connected_idle",
        actionAuthority: "active",
        capability: Object.freeze({ status: "published", count: 12 }),
        worldRef: "pl1_example",
        gameSessionId: "session",
        lastReason: "live",
      }),
      failed: Object.freeze({
        phase: "failed",
        attached: false,
        generation: 1,
        connectionStatus: "failed",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: "pl1_example",
        gameSessionId: "session",
        lastReason: "failed",
      }),
    });
    let currentState = presentationStates.idle;
    presentation = createPlayerLaunchedGamePresentation({
      manifest,
      readState: () => currentState,
    });
    const mountedOperations = new Set(presentation.gameProfile.operationIds);
    if (typeof presentation.lifecycleActivationBindingSink.activate === "function")
      mountedOperations.add("lifecycle.activate");

    for (const preserved of ["game.state.read", "game.stardew.settings.read", "game.stardew.settings.update"])
      assert.ok(mountedOperations.has(preserved), `the player-launched profile still mounts ${preserved}`);

    const findings = [];
    const phases = [];
    for (const [stateName, state] of Object.entries(presentationStates)) {
      currentState = state;
      const game = await presentation.readGame(CONTEXT);
      const controls = deriveGameSessionControls({
        ready: true,
        game,
        resumeFailureSurface: false,
        resumeAttemptFailed: false,
      });
      phases.push(`${stateName}->${controls.phase}:${controls.forwardActions.join("+")}`);
      for (const finding of playerLaunchedMountedActionFindings(controls, mountedOperations))
        findings.push(`${stateName}/${finding}`);
    }

    assert.ok(phases.some((entry) => entry.startsWith("live->attached_connected:")), "the live state reaches attached_connected");
    assert.deepEqual(
      findings,
      [],
      "a Game surface control offered over an unmounted route reaches 404 and tells the player to restart GameBuddy; " +
        "every offered forward action must name an operation the profile really mounts",
    );

    const noProjection = deriveGameSessionControls({
      ready: true,
      game: null,
      resumeFailureSurface: false,
      resumeAttemptFailed: false,
    });
    assert.equal(noProjection.phase, "no_projection");
    assert.deepEqual([...noProjection.forwardActions], ["terminal"]);
    t.diagnostic(`player-launched-mounted-actions: ${phases.join(", ")}`);
  } finally {
    presentation?.close();
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("player-launched mounted-action gate is falsifiable on an offered unmounted mutation", () => {
  const planted = playerLaunchedMountedActionFindings(
    { phase: "attached_connected", forwardActions: ["stop", "disconnect", "endgame"] },
    new Set(["game.state.read"]),
  );
  assert.equal(planted.length, 3, `exactly the three planted unmounted controls must fail, saw ${JSON.stringify(planted)}`);
  assert.match(planted[0], /Stop.*game\.stop/u);
  assert.match(planted[1], /Disconnect.*game\.disconnect/u);
  assert.match(planted[2], /Endgame.*game\.endgame/u);
  assert.deepEqual(
    playerLaunchedMountedActionFindings(
      { phase: "attached_connected", forwardActions: ["stop", "disconnect", "endgame"] },
      new Set(["game.state.read", "game.stop", "game.disconnect", "game.endgame"]),
    ),
    [],
    "the same check goes green once the profile really mounts the operations",
  );
});
