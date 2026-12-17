/**
 * Construction-zone Chat runtime materializer. Its only production factory is
 * Host-owned here; no caller can inject a runtime constructor or presentation.
 */

import { createChatRuntimeConstructionInternal } from "../runtime-core.internal.js";
import { readSessionSharedPremises } from "../shared-premises-source.js";
import { resolveRuntimePaths } from "../runtime-identity.js";
import {
  type ChatRuntimeMaterializer,
  type MaterializedChatRuntime,
  materializeExactChatRuntime,
} from "./continuity-semantic-chat-runtime-materializer.internal.js";

/** The mounted materialization product remains an internal production-chain type. */
export type { ChatRuntimeMaterializer };

/**
 * The sole production Chat runtime path. Construction remains Host-owned and
 * the stable source is intentionally published only after Pi supplies its
 * actual session identity.
 */
export type HostChatRuntimeMaterializerOptions = Readonly<{
  tavernNarrativeGateNonceSha256?: string;
  /**
   * The session's frozen relationship tone, resolved by the caller that owns the memory read
   * (`relationship-tone-source.ts`). It is a value rather than a reader for the reason the cache invariant rests on:
   * the prompt is built once per mount, and a reader here would tempt the next caller to build it per turn.
   */
  relationshipTone?: string;
  relationshipToneProposal?: string;
}>;

export function createHostChatRuntimeMaterializer(
  options: HostChatRuntimeMaterializerOptions = {},
): ChatRuntimeMaterializer {
  return Object.freeze({
    async materialize(reservation, permit): Promise<MaterializedChatRuntime> {
      return materializeExactChatRuntime(reservation, permit, async (execution) => {
        // THE ONE READ of the session's relationship tone, here rather than per turn: the prompt is built once at mount
        // and the KV prefix must stay byte-identical for the session's whole life, which is exactly what a per-turn read
        // would break. `null` means the continuity has no tone - the state every card starts in, and not a failure.
        //
        // The memory root is the CONTINUITY's (`runtimeCwd` without a surface-session segment): memory is continuity
        // scoped at the shared runtime root, so the panel's rows and this read are the same rows whoever mounted.
        const runtimePaths = resolveRuntimePaths(execution.principal, execution.runtimeRoot);
        const relationshipTone = await readSessionSharedPremises({
          runtimeRoot: runtimePaths.runtimeCwd,
          continuityId: execution.principal.continuityId,
          identityProfilePath: runtimePaths.identityProfilePath,
        });
        const {
          runtime,
          appliedModelConfig,
          authoredContextCapability: capability,
          refreshAuthoredContext,
          reloadModelSelection,
          closeChatThreadStore,
        } = await createChatRuntimeConstructionInternal(execution, permit, {
          ...options,
          ...(relationshipTone === null || relationshipTone.tone === null
            ? {}
            : { relationshipTone: relationshipTone.tone }),
          ...(relationshipTone === null || relationshipTone.proposal === null
            ? {}
            : { relationshipToneProposal: relationshipTone.proposal }),
        });
        let currentCapability = capability;
        const clearAuthoredContext = async (): Promise<void> => {
          await currentCapability.clear();
        };
        const refresh = async (current: typeof capability): Promise<typeof capability> => {
          if (current !== currentCapability) throw new Error("gamebuddy_authored_context_replacement_rejected");
          const next = await refreshAuthoredContext(current);
          currentCapability = next;
          return next;
        };
        const disposal = Object.freeze({
          session: runtime.session,
          authoredContextCapability: capability,
          clearAuthoredContext,
          closeChatThreadStore,
          ...(runtime.clearTavernNarrativeGateMarker === undefined
            ? {}
            : { clearTavernNarrativeGateMarker: runtime.clearTavernNarrativeGateMarker }),
        });
        return Object.freeze({
          ...disposal,
          runtimeSession: runtime,
          authoredContextCapability: capability,
          refreshAuthoredContext: refresh,
          reloadModelSelection,
          appliedModelConfig,
        });
      });
    },
  });
}
