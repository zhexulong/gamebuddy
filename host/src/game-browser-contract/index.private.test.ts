import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Compile } from "typebox/compile";
import { readSourceShape } from "../test-support/source-shape.test-support.js";
import {
  composeGameProfile,
  GAME_BROWSER_OPERATION_IDS_V1,
  type GameOperationId,
  GAME_BROWSER_PROBLEM_CODES_V1,
  GAME_BROWSER_API_V1,
  GameBrowserContractV1,
  GameBrowserFixtureV1,
  GameBrowserValidatorsV1,
  GameBrowserStateV1Schema,
  GameDiscoveryActionCommandV1Schema,
  GameDiscoveryConfirmCommandV1Schema,
  GameDiscoveryMutationResultV1Schema,
  GameDiscoveryReadResultV1Schema,
  isComposedGameProfile,
} from "./index.js";
import * as contractModule from "./index.js";

const handle = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";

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

test("game.state.read is a simple apiVersion-only command", () => {
  const validator = GameBrowserValidatorsV1.GameStateReadCommandV1Schema;
  assert.equal(validator.Check({ apiVersion: 1 }), true);
  assert.equal(validator.Check({ apiVersion: 1, extra: true }), false);
});

// ─── Mutation commands ──────────────────────────────────────────────────────

test("GameOperationId is the exported public type over GAME_BROWSER_OPERATION_IDS_V1", () => {
  const accepted: GameOperationId = "game.state.read";
  assert.equal(accepted, "game.state.read");
  assert.ok(GAME_BROWSER_OPERATION_IDS_V1.includes(accepted));
  // @ts-expect-error invented operation ids are not GameOperationId
  const rejected: GameOperationId = "game.invented";
  void rejected;
});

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
    operationIds: ["game.state.read", "game.installation.discovery.read", "game.stardew.settings.read"],
    navigationItemIds: ["game"],
  });
  assert.deepEqual(profile.operationIds, [
    "game.state.read",
    "game.installation.discovery.read",
    "game.stardew.settings.read",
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
  assert.equal(profile.operationIds.includes("game.state.read" as never), false);
  assert.equal(profile.operationIds.includes("game.installation.discovery.read" as never), false);
  assert.equal(profile.operationIds.includes("game.stardew.settings.read" as never), false);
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
  assert.equal(fixture.game.companionName, "Companion");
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

// source-invariant: the core game browser contract and composed broker must not statically import a game extension's
// settings schema, window-mode vocabulary or implementation; the injected gameSettings capability owns those.
// source-expiry: wave3-settings-extension-split - delete when the generic settings extension seam replaces the
// remaining Stardew operation-id and problem-code compatibility aliases as well.
function hostSourceRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development")))
      return join(directory, "host", "src");
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository_root_not_found:${start}`);
    directory = parent;
  }
}

const HOST_SOURCE = hostSourceRoot(dirname(fileURLToPath(import.meta.url)));

test("the game browser contract exports no Stardew settings schema, validator, or fixture literal", () => {
  for (const removed of [
    "StardewPlayerSettingsV1Schema",
    "StardewPlayerSettingsCommandV1Schema",
    "StardewPlayerSettingsReadCommandV1Schema",
  ] as const) {
    assert.equal(
      removed in contractModule,
      false,
      `${removed} must not be exported from game-browser-contract/index.ts`,
    );
    assert.equal(removed in GameBrowserContractV1.schemas, false, `${removed} must not be a core Game frame`);
    assert.equal(removed in GameBrowserValidatorsV1, false, `${removed} must not be a core Game validator`);
  }
  const fixtures = JSON.stringify([GameBrowserFixtureV1.state(), GameBrowserFixtureV1.connectedState()]);
  for (const literal of ["Stardew Valley", "Farmhand", "Pelican Town"])
    assert.equal(
      fixtures.includes(literal),
      false,
      `the generic GameBrowserFixtureV1 must not carry the Stardew literal ${JSON.stringify(literal)}`,
    );
});

test("the core contract and composed broker have zero static Stardew settings or extension imports", () => {
  const extensionImport =
    /from\s+["'][^"']*(?:games\/stardew|composition\/stardew|StardewPlayerSettings|stardew-player-window-modes\.generated)[^"']*["']/u;
  const contractSource = readSourceShape(join(HOST_SOURCE, "game-browser-contract", "index.ts")).shape;
  const brokerSource = readSourceShape(join(HOST_SOURCE, "composed-reference-game-browser.ts")).shape;
  assert.doesNotMatch(
    contractSource,
    extensionImport,
    "game-browser-contract/index.ts must not statically import games/stardew, composition/stardew, or StardewPlayerSettings*",
  );
  assert.doesNotMatch(
    brokerSource,
    extensionImport,
    "composed-reference-game-browser.ts must not statically import games/stardew, composition/stardew, or StardewPlayerSettings*",
  );
  assert.doesNotMatch(
    contractSource,
    /\b(?:StardewPlayerSettingsV1Schema|StardewPlayerSettingsCommandV1Schema|StardewPlayerSettingsReadCommandV1Schema|STARDEW_PLAYER_WINDOW_MODES)\b/u,
    "game-browser-contract/index.ts must not declare or re-export Stardew settings or window-mode vocabulary",
  );
  assert.doesNotMatch(
    brokerSource,
    /\bStardewPlayerSettings(?:V1|CommandV1|ReadCommandV1)?\b/u,
    "composed-reference-game-browser.ts must not name StardewPlayerSettings* types or schemas",
  );
});
