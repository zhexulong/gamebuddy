import { randomBytes } from "node:crypto";

import type { SemanticGameProductionAuthority } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";

export type PlayerLaunchedWorldScope = Readonly<{
  saveId: string;
  worldId: string;
  playerId: string;
}>;

export type EnsuredPlayerLaunchedWorldBinding = Readonly<{
  gameSessionId: string;
  bindingRef: string;
  continuityIdentityId: string | null;
  resumed: boolean;
}>;

const FIELD = /^[A-Za-z0-9_-]{1,128}$/;
const BINDING_PREFIX = "pl1_";
const MAX_BINDING_REF = 256;

export function createPlayerLaunchedWorldBindingRef(scope: PlayerLaunchedWorldScope): string {
  if (!FIELD.test(scope.saveId) || !FIELD.test(scope.worldId) || !FIELD.test(scope.playerId))
    throw new Error("player_launched_world_scope_invalid");
  const encoded = Buffer.from(JSON.stringify([scope.saveId, scope.worldId, scope.playerId]), "utf8").toString(
    "base64url",
  );
  const ref = `${BINDING_PREFIX}${encoded}`;
  if (ref.length > MAX_BINDING_REF) throw new Error("player_launched_world_binding_ref_invalid");
  return ref;
}

export function decodePlayerLaunchedWorldBindingRef(ref: string): PlayerLaunchedWorldScope {
  if (typeof ref !== "string" || !ref.startsWith(BINDING_PREFIX))
    throw new Error("player_launched_world_binding_ref_invalid");
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(ref.slice(BINDING_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new Error("player_launched_world_binding_ref_invalid");
  }
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    typeof value[0] !== "string" ||
    typeof value[1] !== "string" ||
    typeof value[2] !== "string" ||
    !FIELD.test(value[0]) ||
    !FIELD.test(value[1]) ||
    !FIELD.test(value[2])
  )
    throw new Error("player_launched_world_binding_ref_invalid");
  const scope = Object.freeze({ saveId: value[0], worldId: value[1], playerId: value[2] });
  if (createPlayerLaunchedWorldBindingRef(scope) !== ref) throw new Error("player_launched_world_binding_ref_invalid");
  return scope;
}

/**
 * Looks up the durable GameSession/world binding by the exact player-launched
 * tuple; only a confirmed Mod declaration reaches this function. A missing row
 * is created as a new resumable GameSession with continuity unbound by default.
 */
export async function ensurePlayerLaunchedWorldBinding(
  game: SemanticGameProductionAuthority,
  scope: PlayerLaunchedWorldScope,
): Promise<EnsuredPlayerLaunchedWorldBinding> {
  const bindingRef = createPlayerLaunchedWorldBindingRef(scope);
  const holder = await game.readGameSessionWorldBindingSlotHolder({ integrationId: "stardew", bindingRef });
  if (holder !== null && holder.status === "registered") {
    const metadata = await game.readGameSessionMetadata({ gameSessionId: holder.gameSessionId });
    if (metadata === null || metadata.integrationId !== "stardew" || metadata.status !== "resumable")
      throw new Error("player_launched_world_binding_not_resumable");
    return Object.freeze({
      gameSessionId: holder.gameSessionId,
      bindingRef,
      continuityIdentityId: metadata.continuityIdentityId,
      resumed: true,
    });
  }

  const creationRequestId = randomBytes(32).toString("base64url");
  const operationId = randomBytes(32).toString("base64url");
  const holderHandle = randomBytes(32).toString("base64url");
  const metadata = await game.createGameSessionMetadata({
    creationRequestId,
    integrationId: "stardew",
    continuityIdentityId: null,
  });
  let bindingRegistered = false;
  try {
    await game.registerGameSessionWorldBinding({
      gameSessionId: metadata.gameSessionId,
      integrationId: "stardew",
      bindingRef,
      operationId,
      holderHandle,
    });
    bindingRegistered = true;
    const completed = await game.completeGameSessionBinding({
      creationRequestId,
      gameSessionId: metadata.gameSessionId,
      expectedRevision: 1,
    });
    return Object.freeze({
      gameSessionId: completed.gameSessionId,
      bindingRef,
      continuityIdentityId: completed.continuityIdentityId,
      resumed: false,
    });
  } catch (error) {
    try {
      if (bindingRegistered) {
        await game.markGameSessionWorldBindingTerminal({
          gameSessionId: metadata.gameSessionId,
          integrationId: "stardew",
          expectedRevision: 1,
          operationId,
        });
      } else {
        await game.failGameSessionCreation({
          creationRequestId,
          gameSessionId: metadata.gameSessionId,
          expectedRevision: 1,
        });
      }
    } catch {
      // Preserve the primary binding failure.
    }
    throw error;
  }
}
