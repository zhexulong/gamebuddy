import type { DatabaseSync } from "node:sqlite";
import { CHAT_LIFECYCLE_STATUSES, type ChatLifecycleStatus } from "../chat-lifecycle-statuses.generated.js";
import { isWorldBookProvenance } from "../worldbook.js";
import {
  type ChatThreadMessage,
  type GreetingSource,
  MAX_CHAT_MESSAGE_TEXT_UTF8_BYTES,
  type TavernStableArtifactBinding,
  type TavernStableManagedWorldInfoBinding,
  type TavernStableWorldBookBinding,
  type TavernStableWorldInfoBinding,
  type TurnVariantTarget,
} from "./chat-thread-store.types.internal.js";

export function sameTurnVariant(left: TurnVariantTarget | undefined, right: TurnVariantTarget | undefined): boolean {
  if (left === undefined || right === undefined) return left === undefined && right === undefined;
  return left.targetMessageId === right.targetMessageId && left.anchorMessageId === right.anchorMessageId;
}

/**
 * A same-position variant turn owns no player message: its `messageId` is the
 * turn's own opaque identity, and the durable position facts must resolve to an
 * existing companion reply and the player message it answered, in that order.
 */
export function assertTurnVariantPosition(
  messages: readonly ChatThreadMessage[],
  messageId: string,
  variant: TurnVariantTarget,
  errorCode: string,
): void {
  if (messages.some((message) => message.messageId === messageId)) throw new Error(errorCode);
  const targetIndex = messages.findIndex((message) => message.messageId === variant.targetMessageId);
  const anchorIndex = messages.findIndex((message) => message.messageId === variant.anchorMessageId);
  if (
    targetIndex < 0 ||
    anchorIndex < 0 ||
    anchorIndex >= targetIndex ||
    messages[targetIndex]!.role !== "companion" ||
    messages[anchorIndex]!.role !== "player" ||
    messages[anchorIndex]!.kind !== "player"
  )
    throw new Error(errorCode);
}

/**
 * A reply-target turn owns no player message either: its `messageId` is the turn's own opaque
 * identity, and the durable position fact must resolve to a player row the transcript still carries.
 * Ordering is not asserted here - while the turn runs, the row it answers is still the tail - the
 * caller that reads a committed presentation checks that the reply follows its player line.
 */
export function assertTurnReplyTargetPosition(
  messages: readonly ChatThreadMessage[],
  messageId: string,
  playerMessageId: string,
  errorCode: string,
): void {
  if (messages.some((message) => message.messageId === messageId)) throw new Error(errorCode);
  if (
    !messages.some(
      (message) => message.messageId === playerMessageId && message.role === "player" && message.kind === "player",
    )
  )
    throw new Error(errorCode);
}

export function freezeStableArtifactBindings(values: unknown): readonly TavernStableArtifactBinding[] {
  if (!Array.isArray(values) || values.length > 3) throw new Error("invalid_tavern_stable_binding");
  const bindings = values.map((value) => {
    if (
      !isRecord(value) ||
      !onlyKeys(value, ["kind", "sourceId", "revision", "canonicalHash"]) ||
      (value.kind !== "persona" && value.kind !== "scenario" && value.kind !== "dialogue_examples") ||
      !isId(value.sourceId) ||
      !isRevision(value.revision) ||
      !isHash(value.canonicalHash)
    )
      throw new Error("invalid_tavern_stable_binding");
    return Object.freeze({
      kind: value.kind,
      sourceId: value.sourceId,
      revision: value.revision,
      canonicalHash: value.canonicalHash,
    });
  });
  if (new Set(bindings.map((value) => value.kind)).size !== bindings.length)
    throw new Error("invalid_tavern_stable_binding");
  return Object.freeze(bindings);
}

export function validateWorldInfoApplyInput(
  input: Readonly<{
    chatThreadId: string;
    chatSurfaceSessionId: string;
    companionId: string;
    continuityId: string;
    binding?: TavernStableWorldInfoBinding;
    expectedOldAppliedBinding?: TavernStableWorldInfoBinding;
  }>,
): void {
  assertId("chatThreadId", input.chatThreadId);
  assertId("chatSurfaceSessionId", input.chatSurfaceSessionId);
  assertId("companionId", input.companionId);
  assertId("continuityId", input.continuityId);
  if (input.binding !== undefined) freezeStableWorldInfoBinding(input.binding);
  if (input.expectedOldAppliedBinding !== undefined) freezeStableWorldInfoBinding(input.expectedOldAppliedBinding);
}

export function sameBinding(
  a: TavernStableWorldInfoBinding | undefined,
  b: TavernStableWorldInfoBinding | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if ("source" in a && "source" in b)
    return a.publicTitle === b.publicTitle && a.revision === b.revision && a.canonicalHash === b.canonicalHash;
  if (!("source" in a) && !("source" in b))
    return (
      a.worldBookId === b.worldBookId &&
      a.revision === b.revision &&
      a.canonicalHash === b.canonicalHash &&
      a.provenance === b.provenance
    );
  return false;
}

/** The union validator, for a boundary that does not yet know which slot a binding names. */
export function freezeStableWorldInfoBinding(value: unknown): TavernStableWorldInfoBinding {
  if (!isRecord(value) || !isRevision(value.revision) || !isHash(value.canonicalHash))
    throw new Error("invalid_tavern_worldbook_binding");
  if ("source" in value && value.source === "managed_world_info") {
    if (!isText(value.publicTitle) || !onlyKeys(value, ["source", "publicTitle", "revision", "canonicalHash"]))
      throw new Error("invalid_tavern_worldbook_binding");
    return Object.freeze({
      source: "managed_world_info",
      publicTitle: value.publicTitle,
      revision: value.revision,
      canonicalHash: value.canonicalHash,
    });
  }
  if (
    !onlyKeys(value, ["worldBookId", "revision", "canonicalHash", "provenance"]) ||
    !("worldBookId" in value) ||
    !isId(value.worldBookId) ||
    !isWorldBookProvenance(value.provenance)
  )
    throw new Error("invalid_tavern_worldbook_binding");
  return Object.freeze({
    worldBookId: value.worldBookId,
    revision: value.revision,
    canonicalHash: value.canonicalHash,
    provenance: value.provenance,
  });
}

/** Layer 1's family: the companion's own reviewed Card book metadata. */
export function freezeCompanionWorldBookBinding(value: unknown): TavernStableWorldBookBinding {
  const binding = freezeStableWorldInfoBinding(value);
  if ("source" in binding) throw new Error("invalid_tavern_worldbook_binding");
  return binding;
}

/** Layer 2's family: the managed library item addressed by its public title. */
export function freezeManagedWorldInfoBinding(value: unknown): TavernStableManagedWorldInfoBinding {
  const binding = freezeStableWorldInfoBinding(value);
  if (!("source" in binding)) throw new Error("invalid_tavern_worldbook_binding");
  return binding;
}

/** Reads one slot's desired (false) or applied (true) revision, or nothing when it holds none. */
export function worldBookBindingFromRow(row: any, applied: boolean): TavernStableWorldBookBinding | undefined {
  const revision = applied ? row.applied_revision : row.revision;
  if (revision == null) return undefined;
  return freezeCompanionWorldBookBinding({
    worldBookId: applied ? row.applied_world_book_id : row.world_book_id,
    revision,
    canonicalHash: applied ? row.applied_canonical_hash : row.canonical_hash,
    provenance: row.provenance,
  });
}

/** Reads one slot's desired (false) or applied (true) managed revision, or nothing when it holds none. */
export function managedWorldInfoBindingFromRow(
  row: any,
  applied: boolean,
): TavernStableManagedWorldInfoBinding | undefined {
  const revision = applied ? row.applied_revision : row.revision;
  if (revision == null) return undefined;
  return freezeManagedWorldInfoBinding({
    source: "managed_world_info",
    publicTitle: applied ? row.applied_public_title : row.public_title,
    revision,
    canonicalHash: applied ? row.applied_canonical_hash : row.canonical_hash,
  });
}

export function freezeMessage(message: ChatThreadMessage): ChatThreadMessage {
  return Object.freeze({
    ...message,
    ...(message.swipes === undefined ? {} : { swipes: Object.freeze([...message.swipes]) }),
    greetingSource: message.greetingSource === null ? null : freezeGreetingSource(message.greetingSource),
  });
}

export function freezeGreetingSource(source: GreetingSource): GreetingSource {
  return Object.freeze({ ...source });
}

export function assertId(label: string, value: unknown): asserts value is string {
  if (!isId(value)) throw new Error(`invalid_${label}`);
}

export function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

export function assertText(value: unknown): asserts value is string {
  if (!isText(value)) throw new Error("invalid_chat_thread_text");
}

export function normalizeThreadTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid_chat_thread_title");
  const title = value.trim();
  if (!isThreadTitle(title)) throw new Error("invalid_chat_thread_title");
  return title;
}

export function validateStoredThreadTitle(value: unknown): string | null {
  if (value === null) return null;
  if (!isThreadTitle(value)) throw new Error("invalid_chat_thread_title");
  return value;
}

export function isThreadTitle(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 120 &&
    !/\p{Cc}/u.test(value) &&
    value === value.trim()
  );
}

export function validateLifecycleStatus(value: unknown): ChatLifecycleStatus {
  if (typeof value === "string" && (CHAT_LIFECYCLE_STATUSES as readonly string[]).includes(value))
    return value as ChatLifecycleStatus;
  throw new Error("invalid_chat_thread_lifecycle_status");
}

/**
 * Whether the companion/continuity keeps at least one live Chat once `excludedThreadId` leaves the
 * active list. Read inside the removal's own transaction, from the row set that transaction is
 * about to change - never from a snapshot a caller took before it.
 */
export function hasActiveSurvivor(
  db: DatabaseSync,
  companionId: string,
  continuityId: string,
  excludedThreadId: string,
): boolean {
  const survivor = db
    .prepare(
      "SELECT 1 AS live FROM tavern_threads WHERE companion_id = ? AND continuity_id = ? AND thread_id <> ? AND lifecycle_status = 'active' LIMIT 1",
    )
    .get(companionId, continuityId, excludedThreadId);
  return survivor !== undefined;
}

export function validateTrashRestoreStatus(value: unknown): "active" | "archived" {
  if (value === "active" || value === "archived") return value;
  throw new Error("invalid_chat_thread_trash_restore_status");
}

export function validateManagementRevision(value: unknown): number {
  assertManagementRevision(value);
  return value;
}

export function assertManagementRevision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("invalid_chat_thread_management_revision");
}

export function assertTimestamp(value: unknown): asserts value is number {
  if (!isTimestamp(value)) throw new Error("invalid_chat_thread_timestamp");
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function isText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value === value.normalize("NFC") &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value) &&
    Buffer.byteLength(value, "utf8") <= MAX_CHAT_MESSAGE_TEXT_UTF8_BYTES
  );
}

export function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
