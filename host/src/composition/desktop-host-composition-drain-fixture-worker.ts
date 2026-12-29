import { dirname, join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { HostDeploymentManifest } from "../deployment-manifest.js";
import type { GameExtensionHostBinding } from "../extension-host.js";
import type { DesktopRootLayoutCapability } from "./desktop-host-composition.js";

/**
 * Hermetic construction-failure fixture for the real desktop product
 * composition. It is spawned by desktop-host-composition.test.ts with
 * `--experimental-test-module-mocks`: the shared-authority, Chat-facade, and
 * catalog modules are mocked by URL before the real composition module is
 * imported, so `createDesktopProductComposition` runs for real while the
 * failure point is injected. The worker prints one JSON result line carrying
 * the close counts and the propagation outcome; it never mints or consumes a
 * production capability.
 *
 * It releases no path lock, so it binds no Windows stale-lock reclaimer: the shared
 * authority, Chat facade, catalog and presentation are all mocked by URL, and nothing
 * under `host/src/composition` imports `path-lock` at all. Measured by running each
 * scenario alone - `node --experimental-test-module-mocks
 * dist-test/composition/desktop-host-composition-drain-fixture-worker.js <scenario>`
 * with no `--import` - which exits 0 for all five.
 */

const scenario = process.argv[2] ?? "";
const counts = {
  shared: 0,
  lease: 0,
  facade: 0,
  target: 0,
  targetCloses: 0,
  presentationStarts: 0,
  presentationCloses: 0,
  providerLookups: 0,
  readyPublished: 0,
  readyUrl: null as string | null,
  mountOptionsNonce: null as string | null,
};
const constructionFailure = new Error("game_owner_construction_failed");

const gateReadyNonce = "a".repeat(64);

const sharedAuthority = Object.freeze({
  chat: Object.freeze({}),
  game: Object.freeze({}),
  close: async () => {
    counts.shared += 1;
  },
});

const chatFacade = Object.freeze({
  authority: "SEMANTIC" as const,
  startChatRuntime: async () => {
    throw new Error("semantic_lane_unused");
  },
  startMountedChatRuntime: async () => {
    if (scenario === "mount-failure") throw constructionFailure;
    return Object.freeze({
      runtimeSession: Object.freeze({ profile: Object.freeze({}) }),
      chatThreadId: "desktop-composition-drain",
      chatSurfaceSessionId: "desktop-composition-drain",
      close: async () => {
        counts.lease += 1;
      },
    });
  },
  close: async () => {
    counts.facade += 1;
  },
});

const target = Object.freeze({
  readSetupStatus: async () => Object.freeze({ ready: false, missing: ["provider"], companion: null }),
  startAiClient: async () => Object.freeze({ ok: false, reasonCode: "fixture" }),
  stopAiClient: async () => undefined,
  readPresentationState: () =>
    Object.freeze({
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
});

const composedManifest = Object.freeze({
  runtimeRoot: "C:\\fixture-runtime",
  principal: Object.freeze({
    continuityId: "continuity_fixture",
    companionId: "companion_fixture",
    playerId: "player_fixture",
  }),
});

const extensionHostBinding = Object.freeze({
  installActionPolicyCatalogue: () => undefined,
  defaultCompanionPreset: Object.freeze({}),
  prepareLaunch: async () => Object.freeze({ stage: "companion-mod", outcome: "companion-mod-current" }),
  readPlayerLaunchedInstallationLocator: async () => null,
  createPlayerLaunchedCompanionTarget: () => {
    if (scenario === "coordinator-failure") throw constructionFailure;
    counts.target += 1;
    return target;
  },
  createPlayerLaunchedGamePresentation: () =>
    Object.freeze({
      close: () => undefined,
      lifecycleActivationBindingSink: Object.freeze({
        bindBrowserAdmissionIssuer: () => undefined,
        readPlayerSettings: async () => undefined,
        updatePlayerSettings: async () => undefined,
      }),
    }),
  createGameBrowserSettings: () => Object.freeze({}),
  createPlayerLaunchedOperationalGate: async () => {
    throw new Error("fixture_operational_gate_unused");
  },
}) as unknown as GameExtensionHostBinding;

const input = Object.freeze(
  scenario === "chat-only-surface" || scenario === "management-surface" || scenario === "gate-chat-only-surface"
    ? {
        manifest: Object.freeze({}) as unknown as HostDeploymentManifest,
        extensionHostBinding,
        surface: (scenario === "management-surface" ? "management" : "chat-only") as "chat-only" | "management",
        ...(scenario === "gate-chat-only-surface"
          ? {
              tavernNarrativeGateNonceSha256: gateReadyNonce,
              publishLaunchUrl: (launchUrl: string) => {
                counts.readyPublished += 1;
                counts.readyUrl = launchUrl;
              },
            }
          : {}),
      }
    : scenario === "neutral-core-no-extension"
      ? {
          manifest: Object.freeze({}) as unknown as HostDeploymentManifest,
          publishLaunchUrl: (launchUrl: string) => {
            counts.readyPublished += 1;
            counts.readyUrl = launchUrl;
          },
        }
      : {
          manifest: composedManifest as unknown as HostDeploymentManifest,
          extensionHostBinding,
        },
);
const rootLayoutCapability = Object.freeze({}) as DesktopRootLayoutCapability;

async function main(): Promise<void> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  await mock.module(
    pathToFileURL(
      join(
        moduleDirectory,
        "..",
        "continuity-semantic-production-coordinator",
        "continuity-semantic-production-coordinator.js",
      ),
    ).href,
    {
      namedExports: {
        // The composition ends an in-flight turn before it releases the mounted lane; this
        // fixture has no turn, so the seam only has to exist.
        abortMountedTurnThroughCancelSeam: async () => undefined,
        createSharedSemanticProductionAuthorityFromDeploymentManifest: async (
          _manifest: unknown,
          options?: Readonly<{ tavernNarrativeGateNonceSha256?: string }>,
        ) => {
          counts.mountOptionsNonce = options?.tavernNarrativeGateNonceSha256 ?? null;
          return sharedAuthority;
        },
      },
    },
  );
  await mock.module(
    pathToFileURL(
      join(
        moduleDirectory,
        "..",
        "continuity-semantic-deployment-composition",
        "continuity-semantic-chat-facade.internal.js",
      ),
    ).href,
    {
      namedExports: {
        createChatSemanticFacadeFromSharedAuthority: async () => chatFacade,
      },
    },
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "player-launched-companion-session.js")).href, {
    namedExports: {
      PlayerLaunchedCompanionSessionService: class {
        async close(): Promise<void> {
          counts.targetCloses += 1;
        }
      },
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "player-launched-companion-pipe-server.js")).href, {
    namedExports: {
      playerLaunchedDiscoveryPath: (root: string) => join(root, "player-launched-service.json"),
      startPlayerLaunchedCompanionPipeServer: async () => Object.freeze({ close: async () => undefined }),
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "desktop-presentation-admission-owner.js")).href, {
    namedExports: {
      startDesktopPresentationAdmission: async () => {
        if (scenario === "presentation-failure") throw constructionFailure;
        counts.presentationStarts += 1;
        return Object.freeze({
          launchUrl: "http://127.0.0.1:1/#profile=composed-reference-game&boot=fixture",
          close: async () => {
            counts.presentationCloses += 1;
          },
        });
      },
      startChatOnlyPresentationAdmission: async () => {
        if (scenario === "presentation-failure") throw constructionFailure;
        counts.presentationStarts += 1;
        return Object.freeze({
          launchUrl: "http://127.0.0.1:1/#profile=reference&boot=fixture",
          close: async () => {
            counts.presentationCloses += 1;
          },
        });
      },
      startTavernManagementPresentationAdmission: async () => {
        if (scenario === "presentation-failure") throw constructionFailure;
        counts.presentationStarts += 1;
        return Object.freeze({
          launchUrl: "http://127.0.0.1:1/#profile=management&boot=fixture",
          close: async () => {
            counts.presentationCloses += 1;
          },
        });
      },
    },
  });
  const { createDesktopProductComposition } = await import(
    pathToFileURL(join(moduleDirectory, "desktop-host-composition.js")).href
  );
  let outcome: "unexpected_success" | "original_failure_propagated" | "different_failure" | "constructed";
  let errorMessage: string | undefined;
  try {
    const composition = await createDesktopProductComposition(rootLayoutCapability, input);
    if (
      scenario === "chat-only-surface" ||
      scenario === "management-surface" ||
      scenario === "gate-chat-only-surface" ||
      scenario === "neutral-core-no-extension"
    ) {
      // Surface-selected construction succeeds: close through the one product
      // facade so the test can observe the exact children close order.
      outcome = "constructed";
      await composition.close();
    } else {
      outcome = "unexpected_success";
    }
  } catch (error) {
    outcome = error === constructionFailure ? "original_failure_propagated" : "different_failure";
    errorMessage = error instanceof Error ? error.message : String(error);
  }
  process.stdout.write(`${JSON.stringify({ scenario, outcome, errorMessage, ...counts })}\n`, () => process.exit(0));
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? String(error.stack ?? error) : String(error));
  process.exit(1);
});
