import { createGameRuntimeBindingFromReceiptBackedLaunch } from "../../composition/stardew/continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.js";
import {
  createHostGameRuntimeMaterializer,
  type HostGameRuntimeMaterializerOptions,
} from "../../composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js";
import type { ConstructedUnmountedGameSemanticFacade } from "../../continuity-semantic-deployment-composition/continuity-semantic-game-facade.internal.js";
import { constructKnownUnmountedGameSemanticFacade } from "../../continuity-semantic-deployment-composition/continuity-semantic-game-facade.internal.js";
import type { SemanticGameProductionAuthority } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type {
  FarmhandActionPolicyRequest,
  FarmhandBehaviourHooksRequest,
  Scope,
} from "../../games/stardew/bridge/protocol.js";
import { LocalStardewBridgeClient } from "../../games/stardew/local-stardew-bridge.js";
import { bindIntegrationIdentity } from "../../integration-catalog.js";
import {
  createStardewIntegrationLaunchHandleFromAuthenticatedBridge,
  STARDEW_INTEGRATION_LAUNCHER,
} from "./stardew-integration-launcher.js";

/**
 * The constructed semantic facade plus the ONE Stardew-only seam the lifecycle coordinator needs beside it.
 *
 * `pushActionPolicy` belongs to the bridge, not to the semantic facade: the facade is the generic Game runtime and knows
 * nothing about a Mod's action policy. It rides here because the authenticated bridge client is created and owned by
 * this seam, and handing the coordinator the client itself would hand it the whole transport.
 */
export type StardewFarmhandGameSessionFacade = ConstructedUnmountedGameSemanticFacade &
  Readonly<{
    pushActionPolicy(policy: FarmhandActionPolicyRequest): boolean;
    /**
     * The card's behaviour hooks, one-way like the policy. They ride this seam for the same reason: the authenticated
     * bridge client is created and owned here, and handing the coordinator the client itself would hand it the whole
     * transport.
     */
    pushBehaviourHooks(hooks: FarmhandBehaviourHooksRequest): boolean;
  }>;

export type StardewPrivateFarmhandBridgeConnection = Readonly<{
  scope: Scope;
  pipeName: string;
  token: string;
  launchGeneration: string;
}>;

export type StardewOwnedFarmhandGameSessionMaterializer = Readonly<{
  materialize(
    connection: StardewPrivateFarmhandBridgeConnection,
    deadlineMs: number,
  ): Promise<StardewFarmhandGameSessionFacade>;
}>;

/**
 * Stardew production construction seam for the exact private Farmhand bridge.
 * It returns an unmounted semantic facade; the lifecycle coordinator remains the
 * only owner of entry, ingress activation, attachment projection, and teardown.
 *
 * The shared Game authority is injected by the reference-game composition. The
 * materializer never constructs its own authority; on construction failure it
 * closes only the runtime binding it created and preserves the injected
 * authority for its composition owner.
 *
 * Upstream connect/launch/binding factories close their own transport or
 * launch when they reject, so each post-connect failure preserves its primary
 * error without stacking a duplicate close in this slice. The injected Game
 * authority never appears in failure cleanup.
 */
export function createStardewOwnedFarmhandGameSessionMaterializer(
  manifest: HostDeploymentManifest,
  game: SemanticGameProductionAuthority,
  materializerOptions: HostGameRuntimeMaterializerOptions = {},
): StardewOwnedFarmhandGameSessionMaterializer {
  return Object.freeze({
    materialize: async (
      connection: StardewPrivateFarmhandBridgeConnection,
      deadlineMs: number,
    ): Promise<StardewFarmhandGameSessionFacade> => {
      const bridge = await LocalStardewBridgeClient.connectFarmhand(
        connection.scope,
        connection.pipeName,
        connection.token,
        connection.launchGeneration,
        deadlineMs,
        STARDEW_INTEGRATION_LAUNCHER.module,
      );
      // The launch identity is the Host's player/companion/continuity identity merged with the world the bridge
      // reported, composed by the one function that owns that merge (`integration-catalog.ts`,
      // `bindIntegrationIdentity`) rather than by a literal here.
      //
      // `continuityId` is what this seam used to drop, and the cost was the whole Game attach: the handle only mints
      // its receipt recovery port for an identity that names a continuity, and `materializeEnter` binds that port to
      // the recovery journal it opens. Without it the browser's Game session reached the runtime enter and was refused
      // there (`invalid_stardew_recovery_binding_context`), thirteen milliseconds after the journal mounted, with
      // nothing on the wire to say so - measured 2026-11-21, run r21 (`D:/gb-modcheck/frontend--r21`).
      const launch = await createStardewIntegrationLaunchHandleFromAuthenticatedBridge(
        bridge,
        bindIntegrationIdentity(manifest.principal, connection.scope),
        { module: STARDEW_INTEGRATION_LAUNCHER.module },
      );
      const binding = await createGameRuntimeBindingFromReceiptBackedLaunch(
        Object.freeze({
          manifest,
          launcher: STARDEW_INTEGRATION_LAUNCHER,
          launch,
          expectedWorld: Object.freeze({
            saveId: connection.scope.saveId,
            worldId: connection.scope.worldId,
          }),
        }),
      );
      try {
        return Object.freeze({
          ...constructKnownUnmountedGameSemanticFacade(
            binding,
            game,
            createHostGameRuntimeMaterializer(materializerOptions),
          ),
          pushActionPolicy: (policy: FarmhandActionPolicyRequest): boolean => bridge.pushActionPolicy(policy),
          pushBehaviourHooks: (hooks: FarmhandBehaviourHooksRequest): boolean => bridge.pushBehaviourHooks(hooks),
        });
      } catch (error) {
        // A failed construction owns only this binding; the injected shared
        // Game authority must remain live for the composition owner's close.
        try {
          await binding.close();
        } catch {
          /* preserve primary construction failure */
        }
        throw error;
      }
    },
  });
}
