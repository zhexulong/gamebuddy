import { Type } from "typebox";
import { buildMemoryMutationCommandSchema } from "./memory-curate-contract.js";
import { ApiVersion, MemoryText, OpaqueHandle, strictObject } from "./schema-primitives.js";

/**
 * One safe bounded Memory row the browser may see. The handle is an opaque
 * projected handle (never the vendor CAS `stateToken`, which exceeds the
 * frozen handle bound); the title is a fixed category label and never derives
 * from stored content. `sourceRefs` and the raw state token never leave the Host.
 */
export const MemoryItemV1Schema = strictObject({
  handle: OpaqueHandle,
  title: Type.String({ minLength: 1, maxLength: 256 }),
  content: MemoryText,
  category: Type.Union([Type.Literal("semantic"), Type.Literal("interaction")]),
  status: Type.Union([Type.Literal("active"), Type.Literal("permanent"), Type.Literal("archived")]),
  /**
   * Whose memory this is: the player's own writing, or the companion's. The management surface has
   * always let a player edit or archive either kind, but it could not TELL THEM APART - and a memory
   * list where "I told her this" and "she remembers this" look identical is one a player cannot
   * audit. The store's finer vocabulary (historian/agent/dreamer) is mapped in the Host; the browser
   * only needs the distinction that changes what a player does next.
   */
  origin: Type.Union([Type.Literal("player"), Type.Literal("companion")]),
  pinned: Type.Boolean(),
});
/**
 * One narrative chapter of the companion's long-term memory: the stretch of time it covers, the body,
 * and whether the player has touched it.
 *
 * A chapter is the same kind of thing as a Memory row - Magic Context produced it, the player reads it
 * here - so it follows the same rule: the player may correct it or remove it.
 *
 * The two facts about a chapter are carried SEPARATELY, because they answer different questions and a
 * chapter can carry both at once:
 *  - `status` is the chapter's LIFECYCLE: `sealed` while it stands in her long story (the fold wrote it,
 *    and a player's correction keeps the chapter and the span exactly where the fold put them), and
 *    `deleted` for a tombstone the panel still lists, so a removal stays visible instead of quietly
 *    vanishing from a history the player is auditing.
 *  - `editedByPlayer` is PROVENANCE: whether the player's own text stands where the fold's did.
 *
 * These briefly shared one field (`status: sealed | edited | deleted`), and that was a defect a client
 * could not see past: a correction became a lifecycle state, so an edited chapter could no longer report
 * that it had been sealed, and every reader of `status === "sealed"` got a wrong answer about a chapter
 * that plainly exists. A row can be sealed AND corrected, so the panel can show both.
 */
export const MemoryChapterV1Schema = strictObject({
  handle: OpaqueHandle,
  title: Type.String({ minLength: 1, maxLength: 256 }),
  /** The covered span, already rendered ("2026-10-01→2026-10-03") so no client formats dates. */
  span: Type.String({ minLength: 1, maxLength: 128 }),
  content: MemoryText,
  status: Type.Union([Type.Literal("sealed"), Type.Literal("deleted")]),
  /** True when the player's own text or removal is what stands, so the panel can say whose words these are. */
  editedByPlayer: Type.Boolean(),
});
/**
 * One ongoing note the companion's own reflection wrote, as the player's Memory panel shows it.
 *
 * `aftermath` is the residue of a day that just ended; `personal_thought` is a thought that outlives
 * one day. `saveId` names the Stardew save the note belongs to; null is the continuity-wide pool.
 * `locked` is the player's own lock, which exempts the note from the day-count drain.
 */
export const MemoryNoteV1Schema = strictObject({
  handle: OpaqueHandle,
  content: MemoryText,
  kind: Type.Union([Type.Literal("aftermath"), Type.Literal("personal_thought"), Type.Literal("unclassified")]),
  saveId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  locked: Type.Boolean(),
});
/**
 * Read-only Memory projection for the exact mounted continuity (design/40 P8
 * item 4 / design/78 Task 6). `projectionRevision` is an opaque content
 * fingerprint of the projected rows so a client can detect a changed set;
 * it is not a storage revision and never carries a durable identifier.
 */
export const MemorySharedPremiseV1Schema = strictObject({
  saveId: Type.String({ minLength: 1, maxLength: 256 }),
  premisesText: Type.Union([MemoryText, Type.Null()]),
  origin: Type.Union([Type.Literal("player"), Type.Literal("historian")]),
  playerLocked: Type.Boolean(),
  autoUpdatePaused: Type.Boolean(),
  revision: Type.Integer({ minimum: 0 }),
});
export const MemoryReadV1Schema = strictObject({
  apiVersion: ApiVersion,
  projectionRevision: OpaqueHandle,
  memories: Type.Array(MemoryItemV1Schema),
  /** The continuity's narrative chapters, oldest first. Continuity-scoped, like every other panel read. */
  chapters: Type.Array(MemoryChapterV1Schema),
  /** Per-save shared premises bound to this continuity; optional so older readers of the projection stay valid. */
  sharedPremises: Type.Optional(Type.Array(MemorySharedPremiseV1Schema)),
  /** The companion's ongoing notes (aftermath / personal_thought), across save partitions. */
  notes: Type.Array(MemoryNoteV1Schema),
});
/**
 * Player-authored ordinary Memory CRUD. The browser provides only opaque
 * projection facts; the Host resolves them to a current vendor row before a
 * vendor-owned state-token CAS. No provider, Pi session, receipt or evidence
 * fact is expressible by this command.
 */
export const MemoryMutationCommandV1Schema = buildMemoryMutationCommandSchema(ApiVersion, OpaqueHandle, MemoryText);

export const MemoryStateSnapshotV1Schema = Type.Union([
  strictObject({
    readAvailable: Type.Literal(true),
    mutationAvailable: Type.Boolean(),
    projectionRevision: OpaqueHandle,
  }),
  strictObject({
    readAvailable: Type.Literal(false),
    mutationAvailable: Type.Literal(false),
    projectionRevision: Type.Null(),
  }),
]);
