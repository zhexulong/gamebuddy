import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ComposedReferenceGameProblemError,
  ComposedReferenceGameProtocolError,
  createComposedReferenceGameBrowserApi,
  validateComposedReferenceGameRoot,
} from "../src/composed-reference-game-browser-api.ts";
import { composedProblemView, observedProblemCause, observedProblemCode } from "../src/composed-problem-view.ts";
import { createManagementPipelineApi } from "../src/management-pipeline-api.ts";
import { messages } from "../src/i18n.ts";
import { composeReferenceGameBrowserProfile } from "../../host/src/composed-browser-contract/index.js";
import { createComposedReferenceGameBrowserRequestHandler } from "../../host/src/composed-reference-game-browser.js";
import { composeGameProfile, GameBrowserFixtureV1 } from "../../host/src/game-browser-contract/index.js";
import { composeTavernProfile, TavernBrowserFixtureV1 } from "../../host/src/tavern/browser-contract/index.js";

const HANDLE = "A".repeat(43);

function chatSnapshot() {
  return {
    apiVersion: 1,
    build: {
      browserContract: "tavern_browser_api/v1",
      profileId: "gamebuddy.chat-core.reference-pipeline",
    },
    csrfToken: HANDLE,
    browserSession: { expiresAtMs: 1000 },
    operations: [
      {
        operationId: "chat.submit",
        labelKey: "tavern.operation.submit",
        availability: "available",
        routeId: "chat.submit",
      },
    ],
    navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
    selection: { chatHandle: HANDLE, generation: 1, stateRevision: HANDLE },
    chat: {
      companion: { name: "Mira", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
      title: "Exact Chat",
      transcript: [],
      draft: { revision: 0, present: false },
      turn: null,
      worldInfo: null,
    },
    memory: { readAvailable: false, mutationAvailable: false, projectionRevision: null },
    eventStream: null,
  };
}

function gameSnapshot(overrides = {}) {
  return {
    apiVersion: 1,
    build: { browserContract: "game_browser_api/v1", profileId: "gamebuddy.game.preview" },
    csrfToken: HANDLE,
    browserSession: { expiresAtMs: 1000 },
    game: {
      prerequisites: { status: "unknown", detectedGame: null },
      instance: { status: "none", gameTitle: null, generation: 0 },
      compatibility: { status: "unchecked", message: null },
      attachment: { status: "none", generation: 0 },
      connectionStatus: "none",
      actionAuthority: "unavailable",
      role: null,
      companionName: null,
      selectedWorld: null,
      selectedSave: null,
      capabilitySummary: { status: "not_measured", reason: "no_attached_runtime" },
      latestOutcome: "none",
      ...overrides,
    },
  };
}

function root(game = gameSnapshot()) {
  return {
    apiVersion: 1,
    build: {
      browserContract: "composed_reference_game_browser_api/v1",
      profileId: "gamebuddy.composed.reference-game",
    },
    chat: chatSnapshot(),
    game,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function transport(...responses) {
  const calls = [];
  return {
    calls,
    fetch: async (input, init) => {
      calls.push({ input: String(input), init });
      const response = responses.shift();
      if (response === undefined) throw new Error("missing_response");
      return response;
    },
  };
}

test("composed client redeems one exact bootstrap then reads the authoritative composed state", async () => {
  const recorder = transport(jsonResponse(root()), jsonResponse(root(null)));
  const api = createComposedReferenceGameBrowserApi(recorder.fetch);

  const opened = await api.bootstrap(HANDLE);
  const reread = await api.readState();

  assert.equal(opened.game.game.connectionStatus, "none");
  assert.equal(reread.game, null);
  assert.deepEqual(
    recorder.calls.map(({ input, init }) => ({
      input,
      method: init.method,
      credentials: init.credentials,
      body: init.body,
    })),
    [
      {
        input: "/api/composed-reference-game/v1/bootstrap",
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ apiVersion: 1, bootstrapToken: HANDLE }),
      },
      {
        input: "/api/composed-reference-game/v1/state",
        method: "GET",
        credentials: "same-origin",
        body: undefined,
      },
    ],
  );
});

test("composed validator is closed and binds nested Chat and Game to one browser session", () => {
  assert.equal(validateComposedReferenceGameRoot(root()).game.game.attachment.status, "none");
  assert.throws(
    () => validateComposedReferenceGameRoot({ ...root(), forged: true }),
    ComposedReferenceGameProtocolError,
  );
  assert.throws(
    () => validateComposedReferenceGameRoot(root({ ...gameSnapshot(), csrfToken: "C".repeat(43) })),
    ComposedReferenceGameProtocolError,
  );
  assert.throws(
    () => validateComposedReferenceGameRoot(root(gameSnapshot({ launchPath: "C:/forged" }))),
    ComposedReferenceGameProtocolError,
  );
});

/**
 * The two answers that are not a projection, and the member's own presence as the distinction.
 *
 * `game: null` is a Host whose profile mounts no Game at all; an ABSENT member is a Host that mounts one
 * and could not read it (`readGameHalf` in `host/src/composed-reference-game-browser.ts`). A validator
 * that accepted only one of them would take the whole page down for the other - the mirror is the one
 * layer a degraded root has to survive.
 */
test("composed validator tells a Game half that could not be read from a profile that mounts none", () => {
  const withoutGame = root();
  delete withoutGame.game;
  const unread = validateComposedReferenceGameRoot(withoutGame);
  assert.equal(Object.hasOwn(unread, "game"), false, "the absence survives validation; it is not flattened into null");
  assert.equal(unread.chat.chat.title, "Exact Chat");

  const none = validateComposedReferenceGameRoot(root(null));
  assert.equal(Object.hasOwn(none, "game"), true);
  assert.equal(none.game, null);

  // A root with neither answer is still a page this build cannot read: the member must be absent, not
  // replaced by anything else, so an extra key is a refusal rather than a degraded mount.
  assert.throws(() => validateComposedReferenceGameRoot({ ...withoutGame, gameProblem: "unread" }), ComposedReferenceGameProtocolError);
});

test("composed Game projection refuses the unmet prerequisite status and a missing-items list", () => {
  for (const prerequisites of [
    { status: "unmet", detectedGame: null },
    { status: "unknown", detectedGame: null, missingItems: [] },
  ]) {
    assert.throws(
      () => validateComposedReferenceGameRoot(root(gameSnapshot({ prerequisites }))),
      (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_composed_game",
      JSON.stringify(prerequisites),
    );
  }
});

test("composed Game projection refuses the checking prerequisite status", () => {
  assert.throws(
    () => validateComposedReferenceGameRoot(root(gameSnapshot({ prerequisites: { status: "checking", detectedGame: null } }))),
    (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_composed_game",
  );
});

test("composed Game projection refuses the detected instance status", () => {
  assert.throws(
    () =>
      validateComposedReferenceGameRoot(
        root(gameSnapshot({ instance: { status: "detected", gameTitle: "Stardew Valley", generation: 0 } })),
      ),
    (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_composed_game",
  );
});

test("composed Game projection refuses the detaching attachment status", () => {
  assert.throws(
    () =>
      validateComposedReferenceGameRoot(
        root(gameSnapshot({ attachment: { status: "detaching", generation: 1 } })),
      ),
    (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_composed_game",
  );
});

test("composed Game projection admits the resume-phase syncing status while staying closed to unknown statuses", () => {
  // reconnecting → syncing → connected_idle are the coordinator resume-phase
  // projections; the browser gate must admit syncing instead of failing closed.
  assert.equal(
    validateComposedReferenceGameRoot(root(gameSnapshot({ connectionStatus: "syncing" }))).game.game.connectionStatus,
    "syncing",
  );
  assert.equal(
    validateComposedReferenceGameRoot(root(gameSnapshot({ connectionStatus: "reconnecting" }))).game.game.connectionStatus,
    "reconnecting",
  );
  for (const connectionStatus of ["connected", "resuming", "syncing_idle", "SYNCING"]) {
    assert.throws(
      () => validateComposedReferenceGameRoot(root(gameSnapshot({ connectionStatus }))),
      ComposedReferenceGameProtocolError,
    );
  }
});

test("composed Game projection admits the action-authority statuses while staying closed to invented values", () => {
  for (const actionAuthority of ["unavailable", "active", "paused"]) {
    assert.equal(
      validateComposedReferenceGameRoot(root(gameSnapshot({ actionAuthority }))).game.game.actionAuthority,
      actionAuthority,
    );
  }
  for (const actionAuthority of ["pending", "awaiting", "resumed", "ready"]) {
    assert.throws(
      () => validateComposedReferenceGameRoot(root(gameSnapshot({ actionAuthority }))),
      ComposedReferenceGameProtocolError,
    );
  }
  assert.throws(
    () => validateComposedReferenceGameRoot(root(gameSnapshot({ actionAuthorityDetail: "paused" }))),
    ComposedReferenceGameProtocolError,
  );
});

test("composed client reads the Game slice on its own route, with the aggregate's closed validator", async () => {
  // The Game panel's reads are the game's own: the same projection the aggregate root nests, fetched from
  // `…/game` so a poll once a second does not carry the conversation. The route, the method and the
  // credentials are the whole of what makes that true, so they are asserted exactly.
  const recorder = transport(jsonResponse(root()), jsonResponse(gameSnapshot()));
  const api = createComposedReferenceGameBrowserApi(recorder.fetch);
  const opened = await api.bootstrap(HANDLE);
  const slice = await api.readGameState();

  assert.equal(opened.chat.csrfToken, HANDLE);
  assert.equal(slice.game.attachment.status, "none");
  assert.deepEqual(
    recorder.calls.map(({ input, init }) => ({ input, method: init.method, credentials: init.credentials })),
    [
      { input: "/api/composed-reference-game/v1/bootstrap", method: "POST", credentials: "same-origin" },
      { input: "/api/composed-reference-game/v1/game", method: "GET", credentials: "same-origin" },
    ],
  );

  // Closed at every object boundary, exactly like the aggregate's game half.
  for (const forged of [
    { ...gameSnapshot(), chat: root().chat },
    { ...gameSnapshot(), additive: true },
    gameSnapshot({ launchPath: "C:/forged" }),
    gameSnapshot({ connectionStatus: "connected" }),
  ]) {
    const forgedApi = createComposedReferenceGameBrowserApi(
      transport(jsonResponse(root()), jsonResponse(forged)).fetch,
    );
    await forgedApi.bootstrap(HANDLE);
    await assert.rejects(forgedApi.readGameState(), ComposedReferenceGameProtocolError);
  }

  // A reply that belongs to another browser session is never rendered as Game state: the aggregate
  // compares its two halves, and this read compares against the one session the client already adopted.
  const otherSession = transport(
    jsonResponse(root()),
    jsonResponse({ ...gameSnapshot(), csrfToken: "B".repeat(42) + "A" }),
  );
  const sessionBound = createComposedReferenceGameBrowserApi(otherSession.fetch);
  await sessionBound.bootstrap(HANDLE);
  await assert.rejects(
    sessionBound.readGameState(),
    (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "mismatched_composed_session",
  );
});

test("composed client reports bounded server problems without accepting additive fields", async () => {
  const unavailable = transport(jsonResponse({ code: "state_unavailable" }, 409));
  await assert.rejects(
    createComposedReferenceGameBrowserApi(unavailable.fetch).readState(),
    (error) =>
      error instanceof ComposedReferenceGameProblemError &&
      error.code === "state_unavailable" &&
      error.retryable === true,
  );

  const forged = transport(jsonResponse({ code: "state_unavailable", detail: "raw producer text" }, 409));
  await assert.rejects(
    createComposedReferenceGameBrowserApi(forged.fetch).readState(),
    ComposedReferenceGameProtocolError,
  );

  const foreign = transport(jsonResponse({ code: "raw producer detail" }, 409));
  await assert.rejects(
    createComposedReferenceGameBrowserApi(foreign.fetch).readState(),
    (error) =>
      error instanceof ComposedReferenceGameProtocolError &&
      error.reason === "invalid_problem",
  );

  // A code this build does not know is still a *bounded* token: it is preserved
  // and shown instead of being turned into an opaque protocol failure, which is
  // what makes an unfamiliar refusal diagnosable rather than invisible.
  const unknown = transport(jsonResponse({ code: "game_endgame_settlement_unavailable" }, 409));
  await assert.rejects(
    createComposedReferenceGameBrowserApi(unknown.fetch).readState(),
    (error) =>
      error instanceof ComposedReferenceGameProblemError &&
      error.code === "game_endgame_settlement_unavailable" &&
      error.causeCode === null,
  );

  // The bounded cause the shell projects for a refusal: a coordinator code, the projection's own
  // code, a store admission code, and the fallback that says the producer named nothing this Host
  // could project. Every one is a bounded producer code, and a code this build has never seen is
  // preserved rather than collapsed - which is what lets the page word it instead of guessing.
  for (const cause of [
    "stardew_player_host_launch_runtime_unavailable",
    "composed_reference_game_chat_snapshot_invalid",
    "semantic_chat_liveness_unrecoverable",
    "chat_projection_failed",
  ]) {
    const responder = transport(jsonResponse({ code: "state_unavailable", cause }, 409));
    await assert.rejects(
      createComposedReferenceGameBrowserApi(responder.fetch).readState(),
      (error) =>
        error instanceof ComposedReferenceGameProblemError &&
        error.code === "state_unavailable" &&
        error.causeCode === cause,
    );
  }

  // The shape is the whole of the allowance: everything outside it still makes the answer
  // `invalid_problem`, so no producer prose, path, token or additive field reaches the UI through
  // the one field this relaxation opened.
  for (const body of [
    { code: "state_unavailable", cause: "C:\\Games\\Stardew Valley" },
    { code: "state_unavailable", cause: "chat.db is locked" },
    { code: "state_unavailable", cause: "Chat_Projection_Failed" },
    { code: "state_unavailable", cause: "a".repeat(97) },
    { code: "state_unavailable", cause: "1_starts_with_a_digit" },
    { code: "state_unavailable", cause: "" },
    { code: "state_unavailable", cause: 7 },
    { code: "state_unavailable", cause: "chat_projection_failed", detail: "raw producer text" },
    { code: "C:\\Games\\Stardew Valley" },
    { code: "" },
    { code: "a".repeat(200) },
  ]) {
    const recorder = transport(jsonResponse(body, 409));
    await assert.rejects(
      createComposedReferenceGameBrowserApi(recorder.fetch).readState(),
      (error) =>
        error instanceof ComposedReferenceGameProtocolError &&
        error.reason === "invalid_problem",
    );
  }
});


test("installation discovery is strict, uses opaque candidate IDs, and gates mutations on CSRF", async () => {
  const candidateId = "A".repeat(22);
  const discovery = { apiVersion: 1, candidates: [{ candidateId, source: "registry", label: "Game", hint: null, status: "candidate" }], diagnostics: [] };
  // `location` and `modLoader` are the contract's two optional candidate keys, so a reply that
  // predates either decodes to the same shape a candidate without them has.
  const decoded = { ...discovery, candidates: [{ ...discovery.candidates[0], location: null, modLoader: null }] };
  const recorder = transport(jsonResponse(discovery));
  const api = createComposedReferenceGameBrowserApi(recorder.fetch);
  assert.deepEqual(await api.readStardewInstallationDiscovery(), decoded);
  for (const valid of ["A".repeat(22), "A".repeat(43), "A".repeat(128)]) {
    const validRecorder = transport(jsonResponse({
      ...discovery,
      candidates: [{ ...discovery.candidates[0], candidateId: valid, location: "D: · SteamLibrary" }],
    }));
    assert.deepEqual(
      await createComposedReferenceGameBrowserApi(validRecorder.fetch).readStardewInstallationDiscovery(),
      {
        ...discovery,
        candidates: [{ ...discovery.candidates[0], candidateId: valid, location: "D: · SteamLibrary", modLoader: null }],
      },
    );
  }
  for (const bad of [
    "A".repeat(21),
    "A".repeat(129),
    "A".repeat(22) + "!",
    "A".repeat(22) + "/path",
    "A".repeat(21) + "B", // length % 4 === 2, non-zero trailing bits
    "A".repeat(42) + "B", // length % 4 === 3, non-zero trailing bits
  ]) {
    await assert.rejects(api.confirmStardewInstallation(bad), ComposedReferenceGameProtocolError);
  }
  assert.equal(recorder.calls.length, 1);
  for (const method of ["retryStardewInstallationDiscovery", "cancelStardewInstallationDiscovery", "openStardewInstallationPicker"]) {
    await assert.rejects(api[method](), (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "missing_composed_session");
  }
  assert.equal(recorder.calls.length, 1);
  for (const bad of [
    { ...discovery, extra: true },
    { ...discovery, diagnostics: Array.from({ length: 33 }, () => "x") },
    { ...discovery, candidates: [{ ...discovery.candidates[0], path: "C:/raw", executable: "game.exe" }] },
    // The label is bounded to the path-free fact it stands for; anything longer is not
    // a location this contract admits.
    { ...discovery, candidates: [{ ...discovery.candidates[0], location: "C:\\".padEnd(80, "x") }] },
  ]) {
    const badTransport = transport(jsonResponse(bad));
    await assert.rejects(createComposedReferenceGameBrowserApi(badTransport.fetch).readStardewInstallationDiscovery(), ComposedReferenceGameProtocolError);
  }
});

/**
 * Every selection refusal the Host can publish is decoded by the client mirror, including the
 * third one and the fourth.
 *
 * The mirror is hand-written and its closed list is what decides whether a legal reply is read
 * as an answer or as protocol corruption. A `reparse_point` reply - a shortcut, a junction or an
 * MO2 virtual folder - reaching a mirror that does not know it is not a missing sentence; it is
 * the whole mutation turning into `invalid_stardew_installation_mutation`, and the player is
 * told nothing about their folder at all. `expired` is the same shape from the other side: a
 * spent search offer that the mirror refuses is a confirmed registration read as corruption.
 */
test("the client mirror decodes every selection refusal the contract declares, by derivation", async () => {
  // The population is the Host contract's own union, read from its declaration rather than
  // restated here, so a member added there is checked the moment it is declared.
  const contractSource = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "host", "src", "game-browser-contract", "index.ts"),
    "utf8",
  );
  const union = contractSource.match(/export const GameDiscoveryMutationResultV1Schema = Type\.Union\(\[([\s\S]*?)\]\);/u);
  assert.notEqual(union, null, "GameDiscoveryMutationResultV1Schema must stay a union of strict objects");
  const members = [...union[1].matchAll(/Type\.Literal\("([a-z_]+)"\)/gu)].map((match) => match[1]);
  assert.deepEqual(
    [...members].sort(),
    [
      "accepted",
      "cancelled",
      "expired",
      "refused",
      "registered",
      "unavailable",
    ],
    "the contract's declared statuses are read from its own declaration",
  );
  for (const status of members) {
    const payload = status === "refused" ? { apiVersion: 1, status, reason: "mod_loader_missing" } : { apiVersion: 1, status };
    const recorder = transport(jsonResponse(root()), jsonResponse(payload));
    const api = createComposedReferenceGameBrowserApi(recorder.fetch);
    await api.bootstrap(HANDLE);
    assert.deepEqual(
      await api.openStardewInstallationPicker(),
      payload,
      `the mirror must decode the contract's declared ${status}`,
    );
  }
  // And the closed list still refuses what the contract does not declare.
  for (const status of ["shortcut", "reparse", "linked_folder"]) {
    const recorder = transport(jsonResponse(root()), jsonResponse({ apiVersion: 1, status }));
    const api = createComposedReferenceGameBrowserApi(recorder.fetch);
    await api.bootstrap(HANDLE);
    await assert.rejects(
      api.openStardewInstallationPicker(),
      (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_stardew_installation_mutation",
    );
  }
});

// ─── Problem presentation: one category per real failure class ───────────────

/** Reads `/state` through the real client and returns the refusal it raised. */
async function refusal(body, status) {
  const api = createComposedReferenceGameBrowserApi(transport(jsonResponse(body, status)).fetch);
  return api.readState().then(
    () => { throw new Error("expected the read to be refused"); },
    (error) => error,
  );
}

test("a gone session is presented as a gone session, never as a reconciliation conflict", async () => {
  // The regression this catches: every non-retryable refusal was rendered as
  // "the chat state could not be safely reconciled", so a plain 401 sent the
  // reader after a consistency fault that did not exist.
  for (const code of ["unauthorized", "csrf_failed"]) {
    for (const locale of ["en", "zh-CN"]) {
      const labels = messages(locale);
      const view = composedProblemView(await refusal({ code }, 401), labels);
      assert.equal(view.title, labels.problemSessionExpiredTitle);
      assert.equal(view.detail, labels.problemSessionExpiredDetail);
      assert.equal(view.detail.includes(labels.problemReconciliationFailedDetail), false);
    }
  }
});

test("a real reconciliation conflict is the only failure presented as reconciliation", async () => {
  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    const view = composedProblemView(await refusal({ code: "state_reconciliation_required" }, 409), labels);
    assert.equal(view.title, labels.problemReconciliationFailedTitle);
    assert.equal(view.detail, labels.problemReconciliationFailedDetail);
  }
});

test("a route this build does not serve is presented as an absent route", async () => {
  // Through the composed *game* client, so the absent route is the game's own: the same three codes
  // answer a page that asked for a game route, and a sentence about reaching the chat would name a
  // surface the player is not on.
  for (const code of ["not_found", "unsupported_api_version", "profile_operation_unavailable"]) {
    for (const locale of ["en", "zh-CN"]) {
      const labels = messages(locale);
      const view = composedProblemView(await refusal({ code }, 404), labels);
      assert.equal(view.title, labels.gameProblemRouteUnavailableTitle);
      assert.equal(view.detail, labels.gameProblemRouteUnavailableDetail);
    }
  }
});

test("a retryable unavailability keeps its own presentation", async () => {
  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    // The game's own state read refused: the code is declared, so it keeps the game's sentence
    // rather than the shell's generic "temporarily unavailable" line.
    const view = composedProblemView(await refusal({ code: "state_unavailable" }, 409), labels);
    assert.equal(view.title, labels.gameProblemStateUnavailableTitle);
    assert.equal(view.detail, labels.gameProblemStateUnavailableDetail);
    const upstream = composedProblemView(await refusal({ code: "game_unavailable" }, 503), labels);
    assert.equal(upstream.detail, labels.gameProblemUnavailableDetail);
  }
});

test("anything the client cannot classify says the fault is ours, and keeps the code in the record", async () => {
  const labels = messages("en");
  // This test used to be called "anything the client cannot classify shows the code it actually
  // received", and that was the ruling it held: an unknown code reached the text so tonight's
  // confusion became a one-minute diagnosis. The owner's second ruling split the two claims it was
  // carrying. The player must never be shown a code they cannot act on; the diagnosis must not be
  // lost. So the code lives on the error, where `observedProblemCause`/`observedProblemCode` read it
  // for the record and a report takes it from, and the card says the one thing that is true and
  // actionable - the fault is ours, and here is the step.
  const unknown = await refusal({ code: "invented_failure_code" }, 409);
  const view = composedProblemView(unknown, labels);
  assert.equal(view.title, labels.problemInternalErrorTitle);
  assert.equal(view.detail, labels.problemInternalErrorDetail);
  assert.equal(view.detail.includes("invented_failure_code"), false, "a code is not a sentence a player can read");
  assert.equal(observedProblemCode(unknown), "invented_failure_code", "and the code is not lost: the record has it");

  // A code with a bounded cause is the same card plus the cause clause; an unmapped cause uses the
  // honest fallback while the record keeps the raw cause and never prints it at the player.
  const caused = await refusal({ code: "game_unavailable", cause: "stardew_unknown_failure_cause" }, 409);
  const causedView = composedProblemView(caused, labels);
  assert.equal(causedView.title, labels.gameProblemUnavailableTitle);
  assert.equal(
    causedView.detail,
    labels.gameProblemUnavailableCauseDetail.replace("{{cause}}", labels.gameCauseUnknown),
  );
  assert.equal(causedView.detail.includes("stardew_unknown_failure_cause"), false, "the cause is not printed");
  assert.equal(causedView.detail.includes("game_unavailable"), false, "the code is not shown back at the player");
  assert.equal(observedProblemCause(caused), "stardew_unknown_failure_cause", "the record keeps which step failed");

  // A malformed composed root is the client's own protocol failure: it names its
  // own closed reason instead of being re-worded as something it is not. This is
  // the case the mounted composed spec asserts against.
  const malformedRoot = composedProblemView(
    new ComposedReferenceGameProtocolError("invalid_composed_root"),
    labels,
  );
  assert.equal(malformedRoot.title, labels.problemInternalErrorTitle);
  assert.equal(malformedRoot.detail, labels.problemInternalErrorDetail);
  assert.equal(
    observedProblemCode(new ComposedReferenceGameProtocolError("invalid_composed_root")),
    "invalid_composed_root",
    "the reason the client closed on is the record's",
  );

  // A transport-level failure has no server code at all; the same card says the same thing, and the
  // absence is a fact of the record rather than an invented word on the screen.
  const offline = composedProblemView(new Error("socket closed"), labels);
  assert.equal(offline.title, labels.problemInternalErrorTitle);
  assert.equal(offline.detail, labels.problemInternalErrorDetail);
  assert.equal(observedProblemCode(new Error("socket closed")), null);
});

// A management refusal is raised by the other client module and caught by the composed
// shell (`ComposedReferenceGameApp.handleOpeningVariant` -> `selectOpeningVariant`,
// `.handleCurrentChatRemoved` -> `listChats`/`selectChat`), which hands exactly what it
// caught to `composedProblemView`. The regression this catches: each client module
// declared its own `TavernProblemError`, so the view's `instanceof` was false for
// everything the management path threw and every one of those refusals arrived with no
// code at all - the player read "none reported" instead of the refusal the Host named.

/** The validated non-2xx the management client surfaces as its own problem error. */
function managementRefusal(code, retryable = false) {
  return new Response(
    JSON.stringify({ type: "about:blank", title: "Refused", status: 409, code, requestId: HANDLE, retryable }),
    { status: 409, headers: { "content-type": "application/json" } },
  );
}

async function refusedByManagement(code, retryable = false) {
  const api = createManagementPipelineApi(async () => managementRefusal(code, retryable));
  return api.readDraft().then(
    () => {
      throw new Error("expected the management read to be refused");
    },
    (error) => error,
  );
}

test("a management refusal keeps its own problem code instead of collapsing to none reported", async () => {
  const labels = messages("en");

  // The code arrives intact and the view answers with that code's own sentence. `dialogue_busy`
  // used to read as the internal-error line - the premise this assertion carried until every member
  // of the contract's union got words (see `problem-code.8`), which is exactly the defect that made
  // a normal "she is still answering" refusal look like a system fault.
  const busy = await refusedByManagement("dialogue_busy");
  assert.equal(busy.code, "dialogue_busy");
  assert.equal(composedProblemView(busy, labels).detail, labels.problemStillRunningDetail);

  // A code the view already classifies keeps its own words, not the internal-error sentence.
  const reconciliation = await refusedByManagement("state_reconciliation_required");
  assert.equal(composedProblemView(reconciliation, labels).detail, labels.problemReconciliationFailedDetail);

  // `retryable` is a field the class carries and the code does not, and the code decides: a refusal
  // the Host marks retryable still reads as its own fact, not as a generic outage line, and not as
  // "none reported" either.
  const outage = await refusedByManagement("runtime_unavailable", true);
  assert.equal(composedProblemView(outage, labels).detail, labels.problemServiceUnavailableDetail);
});

test("a management protocol failure is named as a protocol failure, not as none reported", async () => {
  const labels = messages("en");
  // The same defect, second class: `TavernProtocolError` is declared in both client
  // modules and the view names only one constructor's identity.
  const api = createManagementPipelineApi(async () => new Response("not-json", { status: 200 }));
  const protocol = await api.readDraft().then(
    () => {
      throw new Error("expected the management read to fail closed");
    },
    (error) => error,
  );
  assert.equal(
    composedProblemView(protocol, labels).detail,
    labels.problemInternalErrorDetail,
  );
  assert.equal(observedProblemCode(protocol), "tavern_protocol_error", "the protocol failure's own reason is what the record keeps");
});

// ─── Cross-boundary: a real Host body through the real client mapping ────────

function fakeEventSource() {
  const sources = [];
  class FakeEventSource {
    constructor(url) {
      this.url = String(url);
      this.handlers = new Map();
      this.closed = false;
      this.onerror = null;
      sources.push(this);
    }
    addEventListener(type, handler) {
      this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
    }
    removeEventListener(type, handler) {
      this.handlers.set(type, (this.handlers.get(type) ?? []).filter((candidate) => candidate !== handler));
    }
    close() {
      this.closed = true;
    }
    emit(type, data, id) {
      for (const handler of this.handlers.get(type) ?? []) handler({ data, lastEventId: id, type });
    }
  }
  const previous = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource;
  return {
    sources,
    restore() {
      globalThis.EventSource = previous;
    },
  };
}

const STREAM_EPOCH = "S".repeat(42) + "A";
/** The Host's own encoding: base64url of `[epoch, sequence]`. */
function streamCursor(epoch, sequence) {
  return Buffer.from(JSON.stringify([epoch, sequence]), "utf8").toString("base64url");
}

test("a Game read may carry the stream checkpoint, and a malformed one is not Game state", () => {
  const checkpoint = { epoch: STREAM_EPOCH, cursor: streamCursor(STREAM_EPOCH, 4) };
  assert.deepEqual(
    validateComposedReferenceGameRoot(root({ ...gameSnapshot(), eventStream: checkpoint })).game.eventStream,
    checkpoint,
  );
  // Absent is the honest "this Host holds no stream"; a present-but-wrong one is a projection this surface cannot
  // render, exactly like any other additive or malformed field.
  assert.equal(Object.hasOwn(validateComposedReferenceGameRoot(root()).game, "eventStream"), false);
  for (const forged of [
    { epoch: "short", cursor: streamCursor(STREAM_EPOCH, 0) },
    { epoch: STREAM_EPOCH, cursor: "not a handle" },
    { epoch: STREAM_EPOCH, cursor: streamCursor(STREAM_EPOCH, 0), extra: true },
    { epoch: STREAM_EPOCH },
  ]) {
    assert.throws(
      () => validateComposedReferenceGameRoot(root({ ...gameSnapshot(), eventStream: forged })),
      ComposedReferenceGameProtocolError,
    );
  }
});

test("the Game channel subscribes with the snapshot's cursor and delivers only frames it can read", () => {
  const source = fakeEventSource();
  try {
    const api = createComposedReferenceGameBrowserApi(transport().fetch);
    // A cursor that is not this boundary's shape never opens a connection at all.
    assert.throws(() => api.openGameEvents({ cursor: "nope", onEvent() {}, onError() {} }));
    assert.equal(source.sources.length, 0);

    const events = [];
    const errors = [];
    const connection = api.openGameEvents({
      cursor: streamCursor(STREAM_EPOCH, 4),
      onEvent: (event) => events.push(event),
      onError: (error) => errors.push(error),
    });
    assert.equal(source.sources.length, 1);
    assert.equal(
      source.sources[0].url,
      `/api/composed-reference-game/v1/events?cursor=${encodeURIComponent(streamCursor(STREAM_EPOCH, 4))}`,
    );

    const attachment = {
      apiVersion: 1,
      epoch: STREAM_EPOCH,
      sequence: 5,
      eventType: "game.fact_changed",
      payload: {
        fact: "attachment",
        game: {
          attachment: { status: "attached", generation: 2 },
          connectionStatus: "connected_idle",
          capabilitySummary: { status: "published", count: 7 },
        },
      },
    };
    source.sources[0].emit("game.fact_changed", JSON.stringify(attachment), streamCursor(STREAM_EPOCH, 5));
    assert.deepEqual(events, [attachment]);

    // A fact the Host cannot publish has no shape here: the frame is a protocol error, never a field to merge.
    for (const forged of [
      { ...attachment, payload: { fact: "actionAuthority", game: { actionAuthority: "active" } } },
      { ...attachment, payload: { fact: "attachment", game: { connectionStatus: "connected_idle" } } },
      { ...attachment, payload: { ...attachment.payload, game: { ...attachment.payload.game, prerequisites: {} } } },
      { ...attachment, sequence: 0 },
      { ...attachment, selectionGeneration: 1 },
    ]) {
      source.sources[0].emit("game.fact_changed", JSON.stringify(forged), streamCursor(STREAM_EPOCH, 6));
    }
    assert.equal(errors.length, 5, "every unreadable frame is reported, and none of them is merged");
    assert.equal(events.length, 1);

    // A resync frame carries no fact and names its reason: it is the one frame that tells the caller to read `/game`.
    const resync = {
      apiVersion: 1,
      epoch: STREAM_EPOCH,
      sequence: 6,
      eventType: "game.stream_resync_required",
      payload: { reason: "epoch_changed" },
    };
    source.sources[0].emit("game.stream_resync_required", JSON.stringify(resync), streamCursor(STREAM_EPOCH, 6));
    assert.deepEqual(events[1], resync);

    connection.close();
    assert.equal(source.sources[0].closed, true);
  } finally {
    source.restore();
  }
});

test("extensions discovery decodes configured and unconfigured replies and refuses malformed projections", async () => {
  const extension = {
    adapterId: "dialogue-only",
    displayName: "Dialogue Only",
    version: "1.2.3",
    capabilities: ["session", "observation", "speech"],
    permissionSummary: {
      install: false,
      session: true,
      action: false,
      observation: true,
      speech: true,
      settings: false,
      presentation: false,
    },
    enabled: false,
  };
  const rejected = [
    { directoryName: "broken", code: "extension_manifest_invalid" },
    { directoryName: "unsafe", code: "extension_path_unsafe", field: "entrypoint" },
  ];
  const configured = { apiVersion: 1, configured: true, extensions: [extension], rejected };
  const recorder = transport(jsonResponse(configured));
  const api = createComposedReferenceGameBrowserApi(recorder.fetch);
  const decoded = await api.readExtensions();
  assert.deepEqual(decoded, configured);
  assert.ok(Object.isFrozen(decoded));
  assert.ok(Object.isFrozen(decoded.extensions));
  assert.ok(Object.isFrozen(decoded.rejected));
  assert.ok(Object.isFrozen(decoded.extensions[0]));
  assert.ok(Object.isFrozen(decoded.extensions[0].capabilities));
  assert.ok(Object.isFrozen(decoded.extensions[0].permissionSummary));
  assert.deepEqual(
    recorder.calls.map(({ input, init }) => ({ input, method: init.method, credentials: init.credentials })),
    [{ input: "/api/composed-reference-game/v1/extensions", method: "GET", credentials: "same-origin" }],
  );

  const unconfigured = transport(jsonResponse({ apiVersion: 1, configured: false, extensions: [], rejected: [] }));
  assert.deepEqual(await createComposedReferenceGameBrowserApi(unconfigured.fetch).readExtensions(), {
    apiVersion: 1,
    configured: false,
    extensions: [],
    rejected: [],
  });

  const refused = transport(jsonResponse({ code: "unauthorized" }, 401));
  await assert.rejects(
    createComposedReferenceGameBrowserApi(refused.fetch).readExtensions(),
    (error) => error instanceof ComposedReferenceGameProblemError && error.code === "unauthorized",
  );

  for (const forged of [
    { ...configured, extra: true },
    { ...configured, apiVersion: 2 },
    { ...configured, configured: "yes" },
    { apiVersion: 1, configured: true, extensions: [] },
    { apiVersion: 1, configured: false, extensions: [extension], rejected: [] },
    { apiVersion: 1, configured: false, extensions: [], rejected: [rejected[0]] },
  ]) {
    const badTransport = transport(jsonResponse(forged));
    await assert.rejects(
      createComposedReferenceGameBrowserApi(badTransport.fetch).readExtensions(),
      (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_extensions_discovery",
    );
  }

  for (const forged of [
    { ...extension, enabled: true },
    { ...extension, entrypoint: "index.js" },
    { ...extension, adapterId: "Invalid_ID" },
    { ...extension, adapterId: "a".repeat(65) },
    { ...extension, displayName: 42 },
    { ...extension, displayName: "x".repeat(201) },
    { ...extension, version: "" },
    { ...extension, capabilities: ["session", "session"] },
    { ...extension, capabilities: ["teleport"] },
    { ...extension, capabilities: [] },
    { ...extension, permissionSummary: { ...extension.permissionSummary, action: true } },
    { ...extension, permissionSummary: { ...extension.permissionSummary, teleport: true } },
    { ...extension, permissionSummary: { ...extension.permissionSummary, presentation: undefined } },
  ]) {
    const badTransport = transport(jsonResponse({ apiVersion: 1, configured: true, extensions: [forged], rejected: [] }));
    await assert.rejects(
      createComposedReferenceGameBrowserApi(badTransport.fetch).readExtensions(),
      (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_extensions_discovery",
    );
  }

  for (const forged of [
    { directoryName: "unsafe", code: "not_a_rejection_code" },
    { code: "extension_manifest_invalid" },
    { directoryName: "broken", code: "extension_manifest_invalid", extra: true },
    { directoryName: "broken", code: "extension_manifest_invalid", field: "field with space" },
    { directoryName: 7, code: "extension_manifest_invalid" },
    { directoryName: "x".repeat(256), code: "extension_manifest_invalid" },
  ]) {
    const badTransport = transport(jsonResponse({ apiVersion: 1, configured: true, extensions: [], rejected: [forged] }));
    await assert.rejects(
      createComposedReferenceGameBrowserApi(badTransport.fetch).readExtensions(),
      (error) => error instanceof ComposedReferenceGameProtocolError && error.reason === "invalid_extensions_discovery",
    );
  }
});
