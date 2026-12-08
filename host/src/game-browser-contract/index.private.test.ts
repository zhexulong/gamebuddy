import assert from "node:assert/strict";
import test from "node:test";
import { Compile } from "typebox/compile";
import {
  composeGameProfile,
  GAME_BROWSER_OPERATION_IDS_V1,
  type GameOperationId,
  GAME_BROWSER_PROBLEM_CODES_V1,
  GAME_BROWSER_API_V1,
  GameBrowserContractV1,
  GameBrowserFixtureV1,
  GameBrowserValidatorsV1,
  GameLaunchCommandV1Schema,
  GameAttachCommandV1Schema,
  GameStopCommandV1Schema,
  GameResumeCommandV1Schema,
  GameResumeResultV1Schema,
  GameCreateCommandV1Schema,
  GameCreateResultV1Schema,
  GameResumeCancelCommandV1Schema,
  GameResumeCancelResultV1Schema,
  GameReopenActionAuthorityCommandV1Schema,
  GameReopenActionAuthorityResultV1Schema,
  GameDisconnectCommandV1Schema,
  GamePrerequisitesSetupCommandV1Schema,
  GameBrowserStateV1Schema,
  GameDiscoveryActionCommandV1Schema,
  GameDiscoveryConfirmCommandV1Schema,
  GameDiscoveryMutationResultV1Schema,
  GameDiscoveryReadResultV1Schema,
  isComposedGameProfile,
  StardewCabinChoicesV1Schema,
  StardewCabinConfirmCommandV1Schema,
  StardewCabinConfirmResultV1Schema,
} from "./index.js";
import * as contractModule from "./index.js";

const handle = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";
const idempotencyKey = "ABEiM0RVZneImaq7zN3u_w";

const baseState = {
  apiVersion: 1,
  build: { browserContract: GAME_BROWSER_API_V1, profileId: "gamebuddy.game.preview" },
  csrfToken: handle,
  browserSession: { expiresAtMs: 100_000 },
  game: {
    prerequisites: { status: "met", detectedGame: "Stardew Valley" },
    instance: { status: "none" as const, gameTitle: null, generation: 0 },
    compatibility: { status: "compatible" as const, message: null },
    attachment: { status: "none" as const, generation: 0 },
    connectionStatus: "none" as const,
    actionAuthority: "unavailable" as const,
    role: null,
    companionName: null,
    selectedWorld: null,
    selectedSave: null,
    capabilitySummary: { status: "not_measured", reason: "no_attached_runtime" },
    latestOutcome: "none" as const,
  },
};

test("Stardew cabin handoff contract exposes only opaque choices and exact confirmation", () => {
  const opaque32 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  assert.equal(
    Compile(StardewCabinChoicesV1Schema).Check({
      apiVersion: 1,
      choices: [{ displayLabel: "Cabin 1", availability: "available", choiceHandle: opaque32, expiresAtMs: 100_000 }],
    }),
    true,
  );
  assert.equal(
    Compile(StardewCabinChoicesV1Schema).Check({
      apiVersion: 1,
      choices: [
        {
          displayLabel: "Cabin 1",
          availability: "available",
          choiceHandle: opaque32,
          expiresAtMs: 100_000,
          cabinId: "raw",
        },
      ],
    }),
    false,
  );
  assert.equal(
    Compile(StardewCabinConfirmCommandV1Schema).Check({
      apiVersion: 1,
      idempotencyKey,
      choiceHandle: opaque32,
      confirmed: true,
    }),
    true,
  );
  assert.equal(
    Compile(StardewCabinConfirmCommandV1Schema).Check({
      apiVersion: 1,
      idempotencyKey,
      choiceHandle: opaque32,
      confirmed: false,
    }),
    false,
  );
  assert.equal(Compile(StardewCabinConfirmResultV1Schema).Check({ apiVersion: 1, status: "manifest_admitted" }), true);
  assert.ok(GAME_BROWSER_OPERATION_IDS_V1.includes("game.stardew.cabins.read"));
  assert.ok(GAME_BROWSER_OPERATION_IDS_V1.includes("game.stardew.cabins.confirm"));
});

test("Game installation discovery contract is redacted and exact", () => {
  const opaqueHandle = "A".repeat(43);
  assert.equal(
    Compile(GameDiscoveryReadResultV1Schema).Check({
      apiVersion: 1,
      candidates: [
        { candidateId: opaqueHandle, source: "steam", label: "Stardew Valley", hint: null, status: "candidate" },
      ],
      diagnostics: [],
    }),
    true,
  );
  assert.equal(
    Compile(GameDiscoveryReadResultV1Schema).Check({
      apiVersion: 1,
      candidates: [
        {
          candidateId: opaqueHandle,
          source: "steam",
          label: "Stardew Valley",
          hint: null,
          status: "candidate",
          path: "C:\\\\Games",
        },
      ],
      diagnostics: [],
    }),
    false,
  );
  assert.equal(Compile(GameDiscoveryConfirmCommandV1Schema).Check({ apiVersion: 1, candidateId: opaqueHandle }), true);
  assert.equal(
    Compile(GameDiscoveryConfirmCommandV1Schema).Check({
      apiVersion: 1,
      candidateId: opaqueHandle,
      path: "C:\\\\Games",
    }),
    false,
  );
  assert.equal(Compile(GameDiscoveryActionCommandV1Schema).Check({ apiVersion: 1 }), true);
  assert.equal(Compile(GameDiscoveryActionCommandV1Schema).Check({ apiVersion: 1, candidateId: opaqueHandle }), false);
  assert.equal(Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "registered" }), true);
  // A registration also says what became of the companion Mod, in the launcher's own tokens: without it, a Host that
  // wrote nothing into `Mods/GameBuddy` answers exactly what a Host that deployed it answers.
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({
      apiVersion: 1,
      status: "registered",
      companionMod: "companion-mod-mods-directory-not-writable",
    }),
    true,
  );
  // The outcome belongs to `registered` alone - a refusal names its own cause and no deployment ran - and a token
  // outside the launcher's vocabulary is refused here rather than by the browser at runtime.
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({
      apiVersion: 1,
      status: "mod_loader_missing",
      companionMod: "companion-mod-installed",
    }),
    false,
  );
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({
      apiVersion: 1,
      status: "registered",
      companionMod: "companion-mod-unknown-to-the-launcher",
    }),
    false,
  );
  // The mod-loader refusal is its own outcome, so the search that found the game is
  // never reported as an unavailable one.
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "mod_loader_missing" }),
    true,
  );
  // The wrong folder is its own outcome too: a player who picked a folder holding no
  // game must not be told the search failed.
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "not_stardew_installation" }),
    true,
  );
  // And a linked folder - a shortcut, a junction, an MO2 virtual folder - is its own
  // outcome: the game and the mod loader may both be there, and the player still has to
  // pick the real installation folder.
  assert.equal(Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "reparse_point" }), true);
  // A spent search offer is its own outcome, and it is the one that says nothing about the
  // folder: the candidate a press named is no longer one this Host will take, so the player's
  // step is a fresh search. Reported as `unavailable` it read as a folder that could not be used.
  assert.equal(Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "expired" }), true);
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({
      apiVersion: 1,
      status: "expired",
      companionMod: "companion-mod-installed",
    }),
    false,
  );
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({
      apiVersion: 1,
      status: "mod_loader_missing",
      path: "C:\\\\Games",
    }),
    false,
  );
  assert.equal(
    Compile(GameDiscoveryMutationResultV1Schema).Check({ apiVersion: 1, status: "accepted", path: "C:\\\\Games" }),
    false,
  );
  for (const operation of [
    "game.installation.discovery.read",
    "game.installation.discovery.confirm",
    "game.installation.discovery.retry",
    "game.installation.discovery.cancel",
    "game.installation.discovery.manual_picker",
  ] as const)
    assert.ok(GAME_BROWSER_OPERATION_IDS_V1.includes(operation));
});

test("Game Browser v1 provides a bounded, unmounted Game lifecycle contract", () => {
  assert.equal(GameBrowserContractV1.id, GAME_BROWSER_API_V1);
  assert.ok(GameBrowserContractV1.id.startsWith("game_browser_api/"));
  assert.equal("mount" in GameBrowserContractV1, false);
  assert.deepEqual(Object.keys(GameBrowserValidatorsV1).sort(), Object.keys(GameBrowserContractV1.schemas).sort());
});

// ─── GameBrowserStateV1 safe snapshot ───────────────────────────────────────

test("GameBrowserStateV1 accepts a fully redacted connected-idle snapshot", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  const state = GameBrowserFixtureV1.state();
  assert.equal(validator.Check(state), true);
});

test("GameBrowserStateV1 accepts every valid connectionStatus value", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  const validStatuses = [
    "none",
    "discovering",
    "launch_pending",
    "attach_pending",
    "compatibility_warning",
    "awaiting_confirmation",
    "connecting",
    "connected_idle",
    "active",
    "stopping",
    "reconnecting",
    "syncing",
    "stopped",
    "failed",
    "disconnected",
  ] as const;
  for (const connectionStatus of validStatuses) {
    assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, connectionStatus } }), true);
  }
});

test("GameBrowserStateV1 accepts the resume-phase syncing value distinct from reconnecting and connected_idle", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  const state = { ...baseState, game: { ...baseState.game, connectionStatus: "syncing" as const } };
  assert.equal(validator.Check(state), true);
  // Resume phase order: reconnecting → syncing → connected_idle. A syncing
  // snapshot is never already connected and is distinct from the pending
  // reconnect phase.
  assert.notEqual(state.game.connectionStatus, "reconnecting");
  assert.notEqual(state.game.connectionStatus, "connected_idle");
  assert.notEqual(state.game.connectionStatus, "active");
});

test("GameBrowserStateV1 pending states never claim connected", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  // "pending" is not a valid connectionStatus; the spec uses specific pending
  // states: launch_pending, attach_pending, connecting. None of these equal
  // "connected_idle" or "active".
  for (const pending of ["launch_pending", "attach_pending", "connecting"] as const) {
    const state = { ...baseState, game: { ...baseState.game, connectionStatus: pending } };
    assert.equal(validator.Check(state), true);
    assert.notEqual(state.game.connectionStatus, "connected_idle");
    assert.notEqual(state.game.connectionStatus, "active");
  }
});

test("GameBrowserStateV1 accepts every actionAuthority value", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const actionAuthority of ["unavailable", "active", "paused"] as const) {
    assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, actionAuthority } }), true);
  }
});

test("GameBrowserStateV1 rejects invented actionAuthority values", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const actionAuthority of ["pending", "awaiting", "resumed", "ready", "ACTIVE"]) {
    assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, actionAuthority } as unknown }), false);
  }
});

test("GameBrowserStateV1 rejects extra action-authority sibling field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({ ...baseState, game: { ...baseState.game, actionAuthorityDetail: "paused" } as unknown }),
    false,
  );
});

// ─── Rejection of raw/internal fields ───────────────────────────────────────

test("GameBrowserStateV1 rejects PID field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, pid: 1234 }), false);
});

test("GameBrowserStateV1 rejects process path field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, processPath: "C:\\games\\StardewValley.exe" }), false);
});

test("GameBrowserStateV1 rejects pipe or endpoint field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, pipeEndpoint: "\\\\.\\pipe\\gamebuddy" }), false);
  assert.equal(validator.Check({ ...baseState, endpoint: "127.0.0.1:8080" }), false);
});

test("GameBrowserStateV1 rejects token field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, controlToken: "secret" }), false);
});

test("GameBrowserStateV1 rejects native ID field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, nativeId: "stardew_01" }), false);
});

test("GameBrowserStateV1 rejects action ID or catalog revision field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, actionId: "farm.water_crops" }), false);
  assert.equal(validator.Check({ ...baseState, actionCatalogRevision: 7 }), false);
});

test("GameBrowserStateV1 rejects raw receipt field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, rawReceipt: { evidence: "..." } }), false);
});

test("GameBrowserStateV1 rejects prompt or model output field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, prompt: "you are a farmhand" }), false);
  assert.equal(validator.Check({ ...baseState, modelOutput: "I'll water the crops" }), false);
});

test("GameBrowserStateV1 rejects log field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, logs: ["error: something"] }), false);
});

test("GameBrowserStateV1 rejects runtime session ID", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, runtimeSessionId: "sess_abc123" }), false);
});

test("GameBrowserStateV1 rejects action ID in nested game fields", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  // Extend a nested game object with extra fields
  const game = { ...baseState.game, activeActionId: "farm.water_crops" };
  assert.equal(validator.Check({ ...baseState, game }), false);
});

// ─── Prerequisite state ─────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts all valid prerequisite statuses", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const status of ["unknown", "met", "failed"] as const) {
    assert.equal(
      validator.Check({
        ...baseState,
        game: { ...baseState.game, prerequisites: { status, detectedGame: null } },
      }),
      true,
    );
  }
});

test("GameBrowserStateV1 refuses the unmet status and the missing-items list the contract no longer declares", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const prerequisites of [
    { status: "unmet", detectedGame: null },
    { status: "unknown", detectedGame: null, missingItems: [] },
  ]) {
    assert.equal(
      validator.Check({ ...baseState, game: { ...baseState.game, prerequisites } }),
      false,
      JSON.stringify(prerequisites),
    );
  }
});

test("GameBrowserStateV1 refuses the checking status, which no Host read can be in", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, prerequisites: { status: "checking", detectedGame: null } },
    }),
    false,
  );
});

test("GameBrowserStateV1 rejects invalid prerequisite status", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, prerequisites: { status: "invented", detectedGame: null } },
    }),
    false,
  );
});

test("GameBrowserStateV1 rejects prerequisite with extra field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: {
        ...baseState.game,
        prerequisites: { status: "met", detectedGame: "Stardew Valley", installPath: "C:\\games" },
      },
    }),
    false,
  );
});

// ─── Instance state ─────────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts all valid instance statuses", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const status of ["none", "launching", "running", "stopped", "crashed"] as const) {
    assert.equal(
      validator.Check({
        ...baseState,
        game: { ...baseState.game, instance: { status, gameTitle: null, generation: 0 } },
      }),
      true,
    );
  }
});

test("GameBrowserStateV1 refuses the detected status, which names a game this product does not own", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, instance: { status: "detected", gameTitle: "Stardew Valley", generation: 0 } },
    }),
    false,
  );
});

test("GameBrowserStateV1 rejects instance with path field", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: {
        ...baseState.game,
        instance: { status: "running", gameTitle: "Stardew Valley", detectedPath: "E:\\games" },
      },
    }),
    false,
  );
});

// ─── Compatibility state ────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts all valid compatibility statuses", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const status of ["unchecked", "compatible", "incompatible", "warning"] as const) {
    assert.equal(
      validator.Check({
        ...baseState,
        game: { ...baseState.game, compatibility: { status, message: null } },
      }),
      true,
    );
  }
});

// ─── Attachment state ───────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts all valid attachment statuses", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const status of ["none", "pending", "attached", "failed"] as const) {
    assert.equal(
      validator.Check({
        ...baseState,
        game: { ...baseState.game, attachment: { status, generation: 1 } },
      }),
      true,
    );
  }
});

test("GameBrowserStateV1 refuses the detaching status, because a detach is a close and not a state", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, attachment: { status: "detaching", generation: 1 } },
    }),
    false,
  );
});

test("GameBrowserStateV1 rejects attachment with negative generation", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, attachment: { status: "none", generation: -1 } },
    }),
    false,
  );
});

// ─── Role ───────────────────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts valid role values", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, role: "player" } }), true);
  assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, role: "companion" } }), true);
  assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, role: null } }), true);
});

test("GameBrowserStateV1 rejects invalid role value", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, role: "farmhand" } }), false);
});

// ─── Capability summary ─────────────────────────────────────────────────────

test("GameBrowserStateV1 capability summary rejects negative count", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, capabilitySummary: { status: "published", count: -1 } },
    }),
    false,
  );
});

test("GameBrowserStateV1 capability summary rejects count exceeding max", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(
    validator.Check({
      ...baseState,
      game: { ...baseState.game, capabilitySummary: { status: "published", count: 513 } },
    }),
    false,
  );
});

// ─── Latest outcome ─────────────────────────────────────────────────────────

test("GameBrowserStateV1 accepts all valid outcome values", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  for (const outcome of ["none", "succeeded", "failed", "cancelled"] as const) {
    assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, latestOutcome: outcome } }), true);
  }
});

test("GameBrowserStateV1 rejects invalid outcome value", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  assert.equal(validator.Check({ ...baseState, game: { ...baseState.game, latestOutcome: "in_progress" } }), false);
});

// ─── Read commands ──────────────────────────────────────────────────────────

test("game.prerequisites.read is a simple apiVersion-only command", () => {
  const validator = GameBrowserValidatorsV1.GamePrerequisitesReadCommandV1Schema;
  assert.equal(validator.Check({ apiVersion: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, extra: true }), false);
  assert.equal(validator.Check({ apiVersion: 2 }), false);
  assert.equal(validator.Check({}), false);
});

test("game.state.read is a simple apiVersion-only command", () => {
  const validator = GameBrowserValidatorsV1.GameStateReadCommandV1Schema;
  assert.equal(validator.Check({ apiVersion: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, extra: true }), false);
});

// ─── Mutation commands ──────────────────────────────────────────────────────

test("game.prerequisites.setup carries idempotency key but no generation", () => {
  const validator = Compile(GamePrerequisitesSetupCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey: handle }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey: "short" }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey: `${idempotencyKey}=` }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey: `${idempotencyKey.slice(0, -1)}B` }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey: idempotencyKey.slice(0, -1) }), false);
  assert.equal(validator.Check({ apiVersion: 1 }), false);
  // Rejects expectedInstanceGeneration (not applicable to prerequisites)
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedInstanceGeneration: 1 }), false);
});

test("game.launch carries idempotency key and expected instance generation", () => {
  const validator = Compile(GameLaunchCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedInstanceGeneration: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedInstanceGeneration: 0 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedInstanceGeneration: -1 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(validator.Check({ apiVersion: 1, expectedInstanceGeneration: 1 }), false);
});

test("game.attach carries idempotency key and expected attachment generation", () => {
  const validator = Compile(GameAttachCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(validator.Check({ apiVersion: 1, expectedAttachmentGeneration: 1 }), false);
});

test("game.stop carries idempotency key and expected attachment generation", () => {
  const validator = Compile(GameStopCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(validator.Check({ apiVersion: 1, expectedAttachmentGeneration: 1 }), false);
  // Rejects extra fields
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1, extra: true }), false);
});

test("game.resume carries idempotency key and expected attachment generation", () => {
  const validator = Compile(GameResumeCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(validator.Check({ apiVersion: 1, expectedAttachmentGeneration: 1 }), false);
});

test("game.resume names the durable session it reconnects, and no other shape of handle is a session", () => {
  const validator = Compile(GameResumeCommandV1Schema);
  const sessionHandle = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";
  assert.equal(
    validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1, gameSessionId: sessionHandle }),
    true,
  );
  // The handle is an opaque store identity. A path, a pid, a pipe or a token is not
  // one, and the schema is where that is decided - not each caller.
  for (const forbidden of ["C:\\saves\\world", "../../etc", "", "has space", "a".repeat(129)]) {
    assert.equal(
      validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1, gameSessionId: forbidden }),
      false,
      forbidden,
    );
  }
});

test("game.resume carries no launch fact, in its command or in its result", () => {
  // Recursive read of what the two schemas DECLARE: every property name and every
  // declared string value, at any depth. A launch fact is a path, a process, a
  // pipe, a token or a native frame, and none of them may appear as a key here.
  const declared = (node: unknown, out: string[] = []): string[] => {
    if (node === null || typeof node !== "object") return out;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "properties" && value !== null && typeof value === "object")
        out.push(...Object.keys(value as Record<string, unknown>));
      if (typeof value === "string") out.push(value);
      declared(value, out);
    }
    return out;
  };
  const forbidden = /(dataroot|process|pid|pipe|token|native|frame|path|endpoint|launch)/iu;
  for (const [name, schema] of [
    ["command", GameResumeCommandV1Schema],
    ["result", GameResumeResultV1Schema],
  ]) {
    const names = declared(schema);
    assert.ok(names.includes("gameSessionId") || name === "result", `${name}: the declared keys were read`);
    const leaked = names.filter((entry) => forbidden.test(entry));
    assert.deepEqual(leaked, [], `${name}: a launch fact ${leaked.join(", ")} has no business on the resume wire`);
  }
  // And a payload carrying one is refused, on both halves.
  const command = Compile(GameResumeCommandV1Schema);
  for (const extra of ["dataRoot", "pid", "pipeEndpoint", "controlToken", "nativeFrame"]) {
    assert.equal(
      command.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1, [extra]: "x" }),
      false,
      extra,
    );
  }
});

test("game.resume result is strict, redacted, and covers the exact frozen status vocabulary", () => {
  const validator = Compile(GameResumeResultV1Schema);
  const statuses = ["accepted", "attached", "unavailable"] as const;
  for (const status of statuses) {
    assert.equal(validator.Check({ apiVersion: 1, status }), true);
    // The aggregate validators expose the exact same compiled schema.
    assert.equal(GameBrowserValidatorsV1.GameResumeResultV1Schema.Check({ apiVersion: 1, status }), true);
  }
  // Rejects invented statuses.
  assert.equal(validator.Check({ apiVersion: 1, status: "invented_status" }), false);
  assert.equal(validator.Check({ apiVersion: 1 }), false);
  assert.equal(validator.Check({ status: "accepted" }), false);
  assert.equal(validator.Check({ apiVersion: 2, status: "accepted" }), false);
  // Rejects extra fields: session/launch/process/token/generation/lease/digest/receipt/attestation.
  for (const extra of [
    "sessionId",
    "processPath",
    "pipeEndpoint",
    "controlToken",
    "launchGeneration",
    "lease",
    "digest",
    "receipt",
    "attestation",
    "extraneous",
  ]) {
    assert.equal(validator.Check({ apiVersion: 1, status: "accepted", [extra]: "forbidden" }), false, extra);
  }
});

test("game.create carries only apiVersion, idempotencyKey, integrationId, and continuityIdentityId", () => {
  const validator = Compile(GameCreateCommandV1Schema);
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "stardew",
      continuityIdentityId: null,
    }),
    true,
  );
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "stardew",
      continuityIdentityId: "continuity-1",
    }),
    true,
  );
  // Rejects missing fields.
  assert.equal(
    validator.Check({ apiVersion: 1, idempotencyKey, integrationId: "stardew", continuityIdentityId: undefined }),
    false,
  );
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, integrationId: "stardew" }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, continuityIdentityId: null }), false);
  assert.equal(validator.Check({ apiVersion: 1, integrationId: "stardew", continuityIdentityId: null }), false);
  // Rejects extra fields: no expectedAttachmentGeneration, gameSessionId, or
  // any bootstrap/native/launch fact on the create wire.
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "stardew",
      continuityIdentityId: null,
      expectedAttachmentGeneration: 1,
    }),
    false,
  );
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "stardew",
      continuityIdentityId: null,
      gameSessionId: "session-abc",
    }),
    false,
  );
  for (const extra of ["launchGeneration", "path", "pipeEndpoint", "token", "principal", "rootLayout"]) {
    assert.equal(
      validator.Check({
        apiVersion: 1,
        idempotencyKey,
        integrationId: "stardew",
        continuityIdentityId: null,
        [extra]: "forbidden",
      }),
      false,
      extra,
    );
  }
  // integrationId follows the loose safe-id pattern only (not a canonical handle).
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "Bad id!",
      continuityIdentityId: null,
    }),
    false,
  );
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "",
      continuityIdentityId: null,
    }),
    false,
  );
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "x".repeat(129),
      continuityIdentityId: null,
    }),
    false,
  );
  // continuityIdentityId must be a safe id or null.
  assert.equal(
    validator.Check({
      apiVersion: 1,
      idempotencyKey,
      integrationId: "stardew",
      continuityIdentityId: "not valid!",
    }),
    false,
  );
});

test("game.create result is strict and binds the opaque session handle to its status (null⇔unavailable)", () => {
  const validator = Compile(GameCreateResultV1Schema);
  const opaqueSessionId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  // Positive: accepted/attached always carry the store-minted opaque id.
  for (const status of ["accepted", "attached"] as const) {
    assert.equal(validator.Check({ apiVersion: 1, status, gameSessionId: opaqueSessionId }), true, status);
    assert.equal(
      GameBrowserValidatorsV1.GameCreateResultV1Schema.Check({ apiVersion: 1, status, gameSessionId: opaqueSessionId }),
      true,
      status,
    );
  }
  // Positive: unavailable always carries null.
  assert.equal(validator.Check({ apiVersion: 1, status: "unavailable", gameSessionId: null }), true);
  assert.equal(
    GameBrowserValidatorsV1.GameCreateResultV1Schema.Check({
      apiVersion: 1,
      status: "unavailable",
      gameSessionId: null,
    }),
    true,
  );
  // Negative: accepted/attached must never carry null; unavailable must never carry an id.
  assert.equal(validator.Check({ apiVersion: 1, status: "accepted", gameSessionId: null }), false);
  assert.equal(validator.Check({ apiVersion: 1, status: "attached", gameSessionId: null }), false);
  assert.equal(validator.Check({ apiVersion: 1, status: "unavailable", gameSessionId: opaqueSessionId }), false);
  assert.equal(
    GameBrowserValidatorsV1.GameCreateResultV1Schema.Check({ apiVersion: 1, status: "attached", gameSessionId: null }),
    false,
  );
  assert.equal(
    GameBrowserValidatorsV1.GameCreateResultV1Schema.Check({
      apiVersion: 1,
      status: "unavailable",
      gameSessionId: opaqueSessionId,
    }),
    false,
  );
  // Rejects invented statuses and missing apiVersion.
  assert.equal(validator.Check({ apiVersion: 1, status: "invented_status", gameSessionId: null }), false);
  assert.equal(validator.Check({ apiVersion: 1, status: "invented_status", gameSessionId: opaqueSessionId }), false);
  assert.equal(validator.Check({ apiVersion: 1, gameSessionId: null }), false);
  assert.equal(validator.Check({ status: "accepted", gameSessionId: opaqueSessionId }), false);
  assert.equal(validator.Check({ apiVersion: 2, status: "accepted", gameSessionId: opaqueSessionId }), false);
  // Rejects extra fields: session internals/launch/process/token/generation/proofs.
  for (const extra of [
    "sessionId",
    "launchGeneration",
    "processPath",
    "pipeEndpoint",
    "controlToken",
    "lease",
    "digest",
    "receipt",
    "attestation",
    "extraneous",
  ]) {
    assert.equal(
      validator.Check({ apiVersion: 1, status: "accepted", gameSessionId: opaqueSessionId, [extra]: "forbidden" }),
      false,
      extra,
    );
    assert.equal(
      validator.Check({ apiVersion: 1, status: "unavailable", gameSessionId: null, [extra]: "forbidden" }),
      false,
      extra,
    );
  }
  // The session handle is a loose safe id, not a canonical base64url handle.
  assert.equal(validator.Check({ apiVersion: 1, status: "accepted", gameSessionId: "!bad!" }), false);
  assert.equal(validator.Check({ apiVersion: 1, status: "accepted", gameSessionId: 42 }), false);
});

test("GameOperationId is the exported public type over GAME_BROWSER_OPERATION_IDS_V1", () => {
  const accepted: GameOperationId = "game.create";
  assert.equal(accepted, "game.create");
  assert.ok(GAME_BROWSER_OPERATION_IDS_V1.includes(accepted));
  // @ts-expect-error invented operation ids are not GameOperationId
  const rejected: GameOperationId = "game.invented";
  void rejected;
});

test("game.resume.cancel pins the exact in-flight attempt generation and returns a single cancelled literal", () => {
  const commandValidator = Compile(GameResumeCancelCommandV1Schema);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 2 }), true);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(commandValidator.Check({ apiVersion: 1, expectedAttachmentGeneration: 2 }), false);
  assert.equal(
    commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 2, extra: true }),
    false,
  );
  assert.equal(
    commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 2, gameSessionId: "s" }),
    false,
  );
  const resultValidator = Compile(GameResumeCancelResultV1Schema);
  assert.equal(resultValidator.Check({ apiVersion: 1, status: "cancelled" }), true);
  assert.equal(
    GameBrowserValidatorsV1.GameResumeCancelResultV1Schema.Check({ apiVersion: 1, status: "cancelled" }),
    true,
  );
  assert.equal(resultValidator.Check({ apiVersion: 1, status: "invented" }), false);
  assert.equal(resultValidator.Check({ apiVersion: 1 }), false);
  assert.equal(resultValidator.Check({ status: "cancelled" }), false);
  assert.equal(resultValidator.Check({ apiVersion: 2, status: "cancelled" }), false);
  for (const extra of ["gameSessionId", "attachmentGeneration", "lease", "receipt", "attestation", "extraneous"]) {
    assert.equal(resultValidator.Check({ apiVersion: 1, status: "cancelled", [extra]: "forbidden" }), false, extra);
  }
});

test("game.create and game.resume.cancel are declared operation ids", () => {
  assert.equal(
    GAME_BROWSER_OPERATION_IDS_V1.includes("game.create"),
    true,
    "game.create must be a declared operation id",
  );
  assert.equal(
    GAME_BROWSER_OPERATION_IDS_V1.includes("game.resume.cancel"),
    true,
    "game.resume.cancel must be a declared operation id",
  );
});

test("game.reopen carries idempotency key, expected attachment generation, and a strict frozen result", () => {
  const commandValidator = Compile(GameReopenActionAuthorityCommandV1Schema);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 2 }), true);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(commandValidator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(commandValidator.Check({ apiVersion: 1, expectedAttachmentGeneration: 1 }), false);
  // Rejects extra fields
  assert.equal(
    commandValidator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1, extra: true }),
    false,
  );
  const resultValidator = Compile(GameReopenActionAuthorityResultV1Schema);
  assert.equal(resultValidator.Check({ apiVersion: 1, status: "reopened" }), true);
  // The aggregate validators expose the exact same compiled schema.
  assert.equal(
    GameBrowserValidatorsV1.GameReopenActionAuthorityResultV1Schema.Check({ apiVersion: 1, status: "reopened" }),
    true,
  );
  // Rejects invented statuses.
  assert.equal(resultValidator.Check({ apiVersion: 1, status: "invented" }), false);
  assert.equal(resultValidator.Check({ apiVersion: 1 }), false);
  assert.equal(resultValidator.Check({ status: "reopened" }), false);
  assert.equal(resultValidator.Check({ apiVersion: 2, status: "reopened" }), false);
  // Rejects extra fields: session/launch/process/token/generation/lease/digest/receipt/attestation.
  for (const extra of [
    "sessionId",
    "processPath",
    "pipeEndpoint",
    "controlToken",
    "launchGeneration",
    "lease",
    "digest",
    "receipt",
    "attestation",
    "extraneous",
  ]) {
    assert.equal(resultValidator.Check({ apiVersion: 1, status: "reopened", [extra]: "forbidden" }), false, extra);
  }
});

test("game.reopen is a declared operation id", () => {
  assert.equal(
    GAME_BROWSER_OPERATION_IDS_V1.includes("game.reopen"),
    true,
    "game.reopen must be a declared operation id",
  );
});

test("game.disconnect carries idempotency key and expected attachment generation", () => {
  const validator = Compile(GameDisconnectCommandV1Schema);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey, expectedAttachmentGeneration: 0 }), false);
  assert.equal(validator.Check({ apiVersion: 1, idempotencyKey }), false);
  assert.equal(validator.Check({ apiVersion: 1, expectedAttachmentGeneration: 1 }), false);
});

// ─── Problem codes ──────────────────────────────────────────────────────────

test("Game problem codes are a closed union", () => {
  const validator = GameBrowserValidatorsV1.GameProblemV1Schema;
  assert.equal(
    validator.Check({
      type: "about:blank",
      title: "Game unavailable",
      status: 503,
      code: "game_unavailable",
      requestId: handle,
      retryable: true,
    }),
    true,
  );
  assert.equal(
    validator.Check({
      type: "about:blank",
      title: "Bad request",
      status: 400,
      code: "invented_code",
      requestId: handle,
      retryable: false,
    }),
    false,
  );
});

test("every published game problem code is one the compiled validator accepts", () => {
  // Derived, not restated: this list is the union's own arms, so this test holds the declaration, the
  // exported list and the compiled validator to each other. The hand-written sixteen codes it replaces
  // could not fail for the thirteen it omitted.
  assert.ok(GAME_BROWSER_PROBLEM_CODES_V1.length > 0, "a list of zero codes is not a vocabulary");
  const validator = GameBrowserValidatorsV1.GameProblemV1Schema;
  for (const code of GAME_BROWSER_PROBLEM_CODES_V1) {
    assert.equal(
      validator.Check({
        type: "about:blank",
        title: "Game unavailable",
        status: 503,
        code,
        requestId: handle,
        retryable: true,
      }),
      true,
      `the compiled validator must accept ${code}, a member of the union the schema is built from`,
    );
  }
});

// ─── Profile composition ────────────────────────────────────────────────────

test("composeGameProfile creates a valid frozen Game profile", () => {
  const profile = composeGameProfile({
    profileId: "gamebuddy.game.preview",
    releaseTier: "game_preview",
    operationIds: [
      "game.prerequisites.read",
      "game.state.read",
      "game.launch",
      "game.attach",
      "game.stop",
      "game.disconnect",
    ],
    navigationItemIds: ["game"],
  });
  assert.deepEqual(profile.operationIds, [
    "game.prerequisites.read",
    "game.state.read",
    "game.launch",
    "game.attach",
    "game.stop",
    "game.disconnect",
  ]);
  assert.deepEqual(profile.navigationItemIds, ["game"]);
  assert.equal(profile.profileId, "gamebuddy.game.preview");
  assert.equal(profile.releaseTier, "game_preview");
  assert.equal(Object.isFrozen(profile), true);
  assert.equal(Object.isFrozen(profile.operationIds), true);
  assert.equal(Object.isFrozen(profile.navigationItemIds), true);
});

test("composeGameProfile rejects unknown operation IDs", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: ["game.invented" as never],
        navigationItemIds: ["game"],
      }),
    /not declared by the contract/,
  );
});

test("composeGameProfile rejects unknown navigation item IDs", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: [],
        navigationItemIds: ["invented" as never],
      }),
    /not declared by the contract/,
  );
});

test("composeGameProfile rejects duplicate operation IDs", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: ["game.state.read", "game.state.read"],
        navigationItemIds: ["game"],
      }),
    /duplicated/,
  );
});

test("composeGameProfile rejects duplicate navigation item IDs", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: [],
        navigationItemIds: ["game", "game"],
      }),
    /duplicated/,
  );
});

test("composeGameProfile rejects missing required fields", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: [],
      } as never),
    /capability slice/,
  );
});

test("composeGameProfile rejects extra fields", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_preview",
        operationIds: [],
        navigationItemIds: [],
        extra: true,
      }),
    /capability slice/,
  );
});

test("composeGameProfile rejects invalid profileId pattern", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "Invalid Profile!",
        releaseTier: "game_preview",
        operationIds: [],
        navigationItemIds: [],
      }),
    /invalid/,
  );
});

test("composeGameProfile rejects invalid release tier", () => {
  assert.throws(
    () =>
      composeGameProfile({
        profileId: "gamebuddy.game.preview",
        releaseTier: "game_full" as never,
        operationIds: [],
        navigationItemIds: [],
      }),
    /invalid/,
  );
});

test("composeGameProfile brands only its own frozen objects; structural clones are not composed", () => {
  const profile = composeGameProfile({
    profileId: "gamebuddy.game.brand",
    releaseTier: "game_preview",
    operationIds: [],
    navigationItemIds: [],
  });
  assert.equal(isComposedGameProfile(profile), true);
  assert.equal(isComposedGameProfile(Object.freeze({ ...profile })), false);
  assert.equal(isComposedGameProfile({ ...profile }), false);
  assert.equal(isComposedGameProfile(null), false);
  assert.equal(isComposedGameProfile({}), false);
  assert.equal(isComposedGameProfile([]), false);
});

// ─── Profile drift ──────────────────────────────────────────────────────────

test("Game controls are absent from an empty profile that has no Game operations", () => {
  const profile = composeGameProfile({
    profileId: "gamebuddy.game.empty",
    releaseTier: "game_preview",
    operationIds: [],
    navigationItemIds: [],
  });
  assert.equal(profile.operationIds.length, 0);
  assert.equal(profile.operationIds.includes("game.prerequisites.read" as never), false);
  assert.equal(profile.operationIds.includes("game.state.read" as never), false);
  assert.equal(profile.operationIds.includes("game.launch" as never), false);
  assert.equal(profile.operationIds.includes("game.attach" as never), false);
  assert.equal(profile.operationIds.includes("game.stop" as never), false);
  assert.equal(profile.operationIds.includes("game.resume" as never), false);
  assert.equal(profile.operationIds.includes("game.disconnect" as never), false);
  assert.equal(profile.operationIds.includes("game.prerequisites.setup" as never), false);
});

test("Game controls are present exactly when the Game profile mounts matching operations", () => {
  const profile = composeGameProfile({
    profileId: "gamebuddy.game.full",
    releaseTier: "game_preview",
    operationIds: GAME_BROWSER_OPERATION_IDS_V1,
    navigationItemIds: ["game"],
  });
  assert.equal(profile.operationIds.length, GAME_BROWSER_OPERATION_IDS_V1.length);
  for (const opId of GAME_BROWSER_OPERATION_IDS_V1) {
    assert.ok(profile.operationIds.includes(opId), `operation ${opId} should be present`);
  }
  assert.deepEqual(profile.navigationItemIds, ["game"]);
});

// ─── Fixture state validation ───────────────────────────────────────────────

test("GameBrowserFixtureV1 produces a valid state snapshot", () => {
  const validator = Compile(GameBrowserStateV1Schema);
  const fixture = GameBrowserFixtureV1.state();
  assert.equal(validator.Check(fixture), true);
  assert.equal(fixture.build.browserContract, GAME_BROWSER_API_V1);
  // Verify no raw fields are present in the fixture
  assert.equal("pid" in fixture, false);
  assert.equal("processPath" in fixture, false);
  assert.equal("pipeEndpoint" in fixture, false);
  assert.equal("controlToken" in fixture, false);
  assert.equal("nativeId" in fixture, false);
  assert.equal("actionId" in fixture, false);
  assert.equal("actionCatalogRevision" in fixture, false);
  assert.equal("rawReceipt" in fixture, false);
  assert.equal("prompt" in fixture, false);
  assert.equal("modelOutput" in fixture, false);
  assert.equal("logs" in fixture, false);
  assert.equal("runtimeSessionId" in fixture, false);
});

test("GameBrowserFixtureV1 produces a connected state", () => {
  const fixture = GameBrowserFixtureV1.connectedState();
  assert.equal(fixture.game.connectionStatus, "connected_idle");
  assert.equal(fixture.game.role, "player");
  assert.equal(fixture.game.companionName, "Farmhand");
  assert.deepEqual(fixture.game.capabilitySummary, { status: "published", count: 3 });
  // And the unconnected fixture is the OTHER shape: an unmeasured reading carries a reason and no count at all.
  assert.equal(GameBrowserFixtureV1.state().game.capabilitySummary.status, "not_measured");
  assert.equal(
    "count" in GameBrowserFixtureV1.state().game.capabilitySummary,
    false,
    "an unmeasured reading must not carry a count",
  );
  assert.equal(fixture.game.latestOutcome, "succeeded");
});

// ─── Contract exports ───────────────────────────────────────────────────────

/**
 * One value the contract module exports, read as the schema it may or may not be.
 *
 * `~kind` is the brand TypeBox puts on every type node it builds (`'Object'`, `'Union'`, `'Literal'`, ...), and it is
 * the same fact the library's own `IsKind` guard reads. Nothing else this module exports carries it: not the contract
 * object, not the compiled validators, not the fixture, not the frozen vocabularies, not the constant, not the two
 * functions - so the export surface answers "which schemas does this module declare" without a name list and without
 * a naming convention.
 */
const isSchemaBinding = (value: unknown): value is { readonly "~kind": string } =>
  typeof value === "object" && value !== null && typeof (value as { readonly "~kind"?: unknown })["~kind"] === "string";

const contractExports = contractModule as unknown as Record<string, unknown>;

test("GameBrowserContractV1 serves exactly the versioned schemas this module exports", () => {
  // Membership is declared ONCE, in the aggregate, and the population it must cover is the module's own export
  // surface - so this test derives both sides instead of restating either. A frame added to the aggregate and not
  // exported, and a schema exported and not served, are the same failure reported by name.
  const served: readonly string[] = Object.keys(GameBrowserContractV1.schemas).sort();
  const exported = Object.keys(contractExports)
    .filter((name) => isSchemaBinding(contractExports[name]))
    .sort();
  // A boundary of nothing would satisfy every comparison below vacuously.
  assert.ok(served.length > 0, `examined ${served.length} served schema(s)`);
  const unserved = exported.filter((name) => !served.includes(name));
  const unexported = served.filter((name) => !exported.includes(name));
  if (unserved.length > 0 || unexported.length > 0)
    assert.fail(
      [
        `the aggregate and this module's export surface disagree over ${unserved.length + unexported.length} schema(s):`,
        ...unserved.map(
          (name) => `  + ${name} is exported here and no aggregate serves it: add it to GameBrowserContractV1.schemas`,
        ),
        ...unexported.map(
          (name) =>
            `  - ${name} is served by GameBrowserContractV1 and this module does not export it: export the const, or drop the entry (a field vocabulary stays private)`,
        ),
      ].join("\n"),
    );
  for (const name of served) {
    // The aggregate serves the binding this module exports, not a copy of it, and every entry compiles: an entry that
    // named a schema shape TypeBox refuses would otherwise reach the boundary as a frame no reply can satisfy.
    assert.equal(
      contractExports[name],
      GameBrowserContractV1.schemas[name as keyof typeof GameBrowserContractV1.schemas],
    );
    assert.equal(
      typeof GameBrowserValidatorsV1[name as keyof typeof GameBrowserContractV1.schemas]?.Check,
      "function",
      `${name} compiles`,
    );
  }
});
