import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createGameBrowserStateProvider } from "../../host/src/game-browser/game-browser-state-provider.js";
import { composeGameProfile } from "../../host/src/game-browser-contract/index.js";
import {
  deriveGameSessionControls,
  GAME_PHASE_SENTENCE,
  GAME_SESSION_INPUTS,
  GAME_SESSION_PHASES,
  STEP_LABELS,
} from "../src/game-lifecycle-controls.ts";

const DIALOGUE_WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT = join(DIALOGUE_WEB, "src", "composed-reference-game-browser-api.ts");
const LIFECYCLE = join(DIALOGUE_WEB, "src", "game-lifecycle-controls.ts");

const CONTEXT = Object.freeze({
  csrfToken: "QWxhZGRpbjpvcGVuIHNlc2FtZQ",
  browserSessionExpiresAtMs: 100_000,
});

const gameProfile = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read"],
  navigationItemIds: ["game"],
});

const AUTHENTICATED = Object.freeze({
  schemaVersion: 1,
  playerHost: Object.freeze({
    state: "authenticated",
    ownership: "player_external",
    compatibility: "verified",
    attachmentAllowed: true,
  }),
  aiClient: Object.freeze({ state: "not_started", ownership: "none" }),
});

function providerFor(attachmentView) {
  return createGameBrowserStateProvider(
    gameProfile,
    Object.freeze({ readRoleLifecycleView: async () => AUTHENTICATED }),
    Object.freeze({ readAttachmentView: () => Object.freeze(attachmentView) }),
    Object.freeze({
      readLaunchReadinessView: () => Object.freeze({ status: "none", generation: 0, playerHostExitCode: null }),
    }),
  );
}

const RETIRED_CLIENT_METHODS = [
  "activateLifecycle",
  "setupGame",
  "launchGame",
  "stopGame",
  "disconnectGame",
  "resumeGame",
  "reopenGame",
  "createGameSession",
  "cancelResume",
  "endgameGame",
  "readStardewCabins",
  "readStardewCabinOccupancy",
  "confirmStardewCabin",
];

function retiredClientMethodsIn(source) {
  return RETIRED_CLIENT_METHODS.filter((name) =>
    new RegExp(`(?:async\\s+)?${name}\\s*\\(`, "u").test(source),
  );
}

test("an attached connected player-launched game offers the authoritative read and nothing else", async () => {
  const state = await providerFor({
    status: "attached",
    generation: 1,
    connectionStatus: "connected_idle",
  }).readState(CONTEXT);
  const controls = deriveGameSessionControls({ ready: true, game: state });
  assert.equal(controls.phase, "attached_connected");
  assert.equal(controls.companionInFarm, true);
  assert.deepEqual([...controls.forwardActions], ["reread_game"]);
  assert.equal(controls.rereadAvailable, true);
});

test("an attached paused game states the pause and offers only the reread", async () => {
  const state = await providerFor({
    status: "attached",
    generation: 1,
    connectionStatus: "connected_idle",
  }).readState(CONTEXT);
  const paused = { ...state, game: { ...state.game, actionAuthority: "paused" } };
  const controls = deriveGameSessionControls({ ready: true, game: paused });
  assert.equal(controls.phase, "attached_actions_paused");
  assert.deepEqual([...controls.forwardActions], ["reread_game"]);
  assert.equal(GAME_PHASE_SENTENCE[controls.phase]?.key, "gameActionsPaused");
});

test("a game the Host has not read offers the read, not a lifecycle command", async () => {
  const state = await providerFor({
    status: "none",
    generation: 0,
    connectionStatus: "none",
  }).readState(CONTEXT);
  const controls = deriveGameSessionControls({ ready: true, game: state });
  assert.equal(controls.phase, "game_not_read");
  assert.deepEqual([...controls.forwardActions], ["reread_game"]);
  assert.equal(GAME_PHASE_SENTENCE[controls.phase]?.key, "gameNotRead");
});

test("every declared phase is reachable from its declared inputs, states its sentence, and names declared steps", () => {
  const declaredActions = new Set(Object.keys(STEP_LABELS));
  for (const phase of GAME_SESSION_PHASES) {
    const input = GAME_SESSION_INPUTS[phase];
    assert.ok(input !== undefined, `${phase} has declared inputs`);
    const controls = deriveGameSessionControls(input);
    assert.equal(controls.phase, phase, `${phase} derives itself`);
    assert.ok(controls.forwardActions.length > 0, `${phase} offers at least one forward action`);
    for (const action of controls.forwardActions)
      assert.ok(declaredActions.has(action), `${phase} offers undeclared action ${action}`);
    assert.ok(Object.hasOwn(GAME_PHASE_SENTENCE, phase), `${phase} has a sentence slot`);
  }
});

test("the read-only phase set never offers a retired browser lifecycle action", () => {
  const retired = new Set([
    "activate",
    "setup",
    "launch",
    "stop",
    "disconnect",
    "resume",
    "resume_cancel",
    "reopen",
    "create",
    "endgame",
    "wait_for_game",
  ]);
  for (const phase of GAME_SESSION_PHASES) {
    const controls = deriveGameSessionControls(GAME_SESSION_INPUTS[phase]);
    for (const action of controls.forwardActions) {
      assert.equal(retired.has(action), false, `${phase} offers retired action ${action}`);
    }
  }
});

test("the frontend client exposes no retired mutation method", (t) => {
  const source = readFileSync(CLIENT, "utf8");
  const found = retiredClientMethodsIn(source);
  assert.deepEqual(found, [], `retired client method(s) are still declared: ${found.join(", ")}`);
  // Falsifier: the same reader catches a planted retired method.
  assert.deepEqual(
    retiredClientMethodsIn("async launchGame(request) { return request; }"),
    ["launchGame"],
    "the retired-method detector must catch a planted method",
  );
  assert.equal(
    readFileSync(LIFECYCLE, "utf8").includes("deriveGameLifecycleControlAvailability"),
    false,
    "the retired lifecycle availability derivation must be gone",
  );
  t.diagnostic(`retired client methods checked: ${RETIRED_CLIENT_METHODS.length}`);
});
