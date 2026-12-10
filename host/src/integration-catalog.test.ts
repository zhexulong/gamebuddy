import assert from "node:assert/strict";
import test from "node:test";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  bindIntegrationIdentity,
  type ConfigurableIntegrationLauncher,
  createIntegrationCatalog,
  type GameLifecycleProviderCapability,
  type GamePresentationProjection,
} from "./integration-catalog.js";
import { GameBrowserFixtureV1, composeGameProfile } from "./game-browser-contract/index.js";
import { createIntegrationActionCatalog, type GameIntegrationAdapter } from "./game-integration-adapter.js";
import { parseStardewOperatorConfig, STARDEW_INTEGRATION_LAUNCHER } from "./composition/stardew/stardew-integration-launcher.js";

function launcher(id = "arcade"): ConfigurableIntegrationLauncher {
  const action = defineTool({
    name: "arcade_execute",
    label: "Execute",
    description: "Fixture receipt-backed action.",
    parameters: Type.Object({}),
    execute: async () => ({ content: [], details: {} }),
  });
  const module: GameIntegrationAdapter = {
    actorId: () => `actor-${id}`,
    descriptor: { integrationId: id, version: "fixture-v1", toolNamePrefix: "arcade_" },
    actionCatalog: createIntegrationActionCatalog([
      {
        actionId: "execute",
        familyId: "fixture",
        actionClass: "primitive",
        lifecycle: "published",
        label: "Execute",
        description: "Fixture action.",
        targetKinds: ["fixture"],
        requiredCapability: "execute",
      },
    ]),
    defaultPolicy: { policyVersion: 1, deniedActions: [], deniedFamilies: [] },
    parsePolicy: (value) => value as never,
    assertIdentityBinding: () => undefined,
    worldScope: () => ({ integrationId: id, saveId: "fixture-save", worldId: "fixture-world" }),
    createToolSet: () => ({ observation: [], actions: [action], knowledge: [] }),
    knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
    readState: () => ({
      connected: true,
      sessionId: "fixture",
      capabilities: ["execute"],
      capabilityRevision: 1,
      snapshotRevision: 1,
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    status: () => ({
      connected: true,
      capabilities: ["execute"],
      capabilityRevision: 1,
      snapshotRevision: 1,
      latestReceiptState: null,
      latestReasonCode: null,
    }),
    cancelExecution: () => undefined,
    parseReceipt: () => null,
    actionIdForToolName: (name) => (name === "arcade_execute" ? "execute" : null),
    isCancellationTool: () => false,
  };
  return Object.freeze({
    integrationId: id,
    module,
    launch: async () => {
      throw new Error("fixture_launcher_not_started");
    },
    prepare: async (config: unknown) => {
      if (config === null || typeof config !== "object" || Array.isArray(config))
        throw new Error("invalid_fixture_config");
      return Object.freeze({
        launchConfig: Object.freeze({ fixture: true }),
        identityScope: Object.freeze({ saveId: "fixture-save", worldId: "fixture-world" }),
      });
    },
  });
}

test("catalog selects only registered configurable launchers and preserves opaque config", async () => {
  const arcade = launcher();
  const catalog = createIntegrationCatalog([arcade]);
  assert.deepEqual(catalog.ids, ["arcade"]);
  const selected = await catalog.select("arcade", { adapterOnly: true }, { configDirectory: "C:/profile" });
  assert.equal(selected.launcher, arcade);
  assert.equal(selected.prepared.identityScope.saveId, "fixture-save");
  await assert.rejects(
    () => catalog.select("stardew", {}, { configDirectory: "C:/profile" }),
    /integration_not_registered/,
  );
  await assert.rejects(() => catalog.select("arcade", {}, { configDirectory: "" }), /invalid_integration_selection/);
});

test("catalog rejects duplicate, malformed, and fixture-free composition errors", () => {
  const arcade = launcher();
  assert.throws(() => createIntegrationCatalog([]), /invalid_integration_catalog/);
  assert.throws(() => createIntegrationCatalog([arcade, arcade]), /invalid_integration_catalog/);
  assert.throws(
    () => createIntegrationCatalog([{ integrationId: "broken" } as ConfigurableIntegrationLauncher]),
    /invalid_integration_catalog/,
  );
});

test("Host identity binds only validated adapter scope", () => {
  assert.deepEqual(
    bindIntegrationIdentity({ playerId: "player", companionId: "companion" }, { saveId: "save", worldId: "world" }),
    { playerId: "player", companionId: "companion", saveId: "save", worldId: "world" },
  );
  assert.throws(
    () => bindIntegrationIdentity({ playerId: "player", companionId: "companion" }, {} as never),
    /invalid_integration_identity_scope/,
  );
  assert.deepEqual(
    bindIntegrationIdentity(
      { playerId: "player", companionId: "companion", continuityId: "continuity" },
      { saveId: "save", worldId: "world" },
    ),
    { playerId: "player", companionId: "companion", continuityId: "continuity", saveId: "save", worldId: "world" },
  );
});

test("Stardew adapter alone parses Stardew operator config", () => {
  const parsed = parseStardewOperatorConfig({
    saveId: "save",
    worldId: "world",
    pipeName: "pipe",
    bridgeToken: "1234567890abcdef",
  });
  assert.equal(parsed.saveId, "save");
  assert.throws(
    () =>
      parseStardewOperatorConfig({
        saveId: "save",
        worldId: "world",
        pipeName: "pipe",
        bridgeToken: "1234567890abcdef",
        unknown: true,
      }),
    /invalid_stardew_operator_config/,
  );
  assert.equal(STARDEW_INTEGRATION_LAUNCHER.integrationId, "stardew");
});

type Assert<T extends true> = T;
type HasExactKeys<T, TKeys extends PropertyKey> = Exclude<keyof T, TKeys> extends never
  ? Exclude<TKeys, keyof T> extends never
    ? true
    : false
  : false;
/** The generic provider capability stays exactly close + the optional presentation projection. */
type GameLifecycleProviderCapabilityHasOnlyCloseAndPresentation = Assert<
  HasExactKeys<GameLifecycleProviderCapability, "close" | "presentation">
>;
/** The projection stays exactly the game profile, the game read, the push channel, its end, and the sink. */
type GamePresentationProjectionHasOnlyTheGameSeams = Assert<
  HasExactKeys<
    GamePresentationProjection,
    "gameProfile" | "readGame" | "gameEventStream" | "close" | "lifecycleActivationBindingSink"
  >
>;

// The two compile-time seam assertions above are only meaningful if they are
// evaluated; these bindings keep them in the emitted type check.
const capabilityHasOnlyCloseAndPresentation: GameLifecycleProviderCapabilityHasOnlyCloseAndPresentation = true;
const projectionHasOnlyTheGameSeams: GamePresentationProjectionHasOnlyTheGameSeams = true;

test("game presentation projection is the generic seam a provider exposes without any game module crossing it", async () => {
  const projection: GamePresentationProjection = {
    gameProfile: composeGameProfile({
      profileId: "gamebuddy.game.preview",
      releaseTier: "game_preview",
      operationIds: ["game.state.read"],
      navigationItemIds: ["game"],
    }),
    readGame: async () => GameBrowserFixtureV1.state(),
    // A presentation that holds no push channel still owes its producer's end: the composition closes it before
    // the lifecycle it reads.
    close: () => undefined,
    // The narrowest sink is the admission issuer binding alone; a provider adds
    // only the lifecycle command seams its own activation owner implements.
    lifecycleActivationBindingSink: { bindBrowserAdmissionIssuer: () => undefined },
  };
  const capability: GameLifecycleProviderCapability = {
    close: async () => undefined,
    presentation: projection,
  };

  assert.deepEqual(Object.keys(capability).sort(), ["close", "presentation"]);
  // THE FIVE KEYS THE TYPE ABOVE DECLARES, not three of them: the projection grew `close` (a presentation that holds no
  // push channel still owes its producer's end) and this literal kept the old list, so the runtime reading disagreed with
  // the compile-time `HasExactKeys` assertion three lines up - one fact, two spellings, one of them stale.
  assert.deepEqual(Object.keys(projection).sort(), [
    "close",
    "gameProfile",
    "lifecycleActivationBindingSink",
    "readGame",
  ]);
  assert.equal(capability.presentation, projection);
  assert.equal(capabilityHasOnlyCloseAndPresentation && projectionHasOnlyTheGameSeams, true);
  const state = await projection.readGame({ csrfToken: "A".repeat(43), browserSessionExpiresAtMs: 1 });
  assert.equal(state.build.profileId, "gamebuddy.game.preview");
});
