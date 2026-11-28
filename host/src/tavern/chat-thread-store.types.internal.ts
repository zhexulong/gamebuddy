import type { ChatLifecycleStatus } from "../chat-lifecycle-statuses.generated.js";
import type { WorldBookProvenance } from "../worldbook.js";

export const CHAT_THREAD_SCHEMA_VERSION = 13 as const;
/** Individual message text remains bounded; normalized transcripts have no entry ceiling. */
export const MAX_CHAT_MESSAGE_TEXT_UTF8_BYTES = 16_384 as const;

export type GreetingSource = Readonly<{
  greetingSetId: string;
  sourceRevision: number;
  canonicalHash: string;
  variantId: string;
  profileRevision: number;
  scenarioRevision: number | null;
}>;

export type OpeningSelection =
  | Readonly<{ kind: "blank" }>
  | Readonly<{ kind: "greeting"; messageId: string; source: GreetingSource }>;

export type TavernStableArtifactBinding = Readonly<{
  kind: "persona" | "scenario" | "dialogue_examples";
  sourceId: string;
  revision: number;
  canonicalHash: string;
}>;
/** Metadata only: the external WorldBook body stays at the independently-audited binding. */
export type TavernStableWorldBookBinding = Readonly<{
  worldBookId: string;
  revision: number;
  canonicalHash: string;
  provenance: WorldBookProvenance;
}>;
/**
 * A managed World Info revision is an explicit source variant, rather than a
 * type-punned WorldBook. Its public title is the only public resolver key.
 */
export type TavernStableManagedWorldInfoBinding = Readonly<{
  source: "managed_world_info";
  publicTitle: string;
  revision: number;
  canonicalHash: string;
}>;
export type TavernStableWorldInfoBinding = TavernStableWorldBookBinding | TavernStableManagedWorldInfoBinding;

export type ChatThread = Readonly<{
  schemaVersion: typeof CHAT_THREAD_SCHEMA_VERSION;
  chatThreadId: string;
  companionId: string;
  continuityId: string;
  profileId: string;
  profileRevision: number;
  profileCanonicalHash: string;
  /**
   * The profile canonical hash this Chat was OPENED under, present only when the profile has moved since - i.e. when the
   * words already in this transcript were written under a profile it no longer runs with.
   *
   * Not a second copy of the pin: `profileCanonicalHash` follows the profile (a save carries it, and so does a mount),
   * while this one is written at creation and no writer moves it. So the two differ exactly while the profile beneath
   * the conversation has changed, and a reader can say which profile the history began under instead of silently
   * crediting the current one with words it never wrote. Absent means the thread still runs with the profile it opened
   * under, which is why it is stated by presence rather than beside a boolean.
   */
  authoredProfileCanonicalHash?: string;
  /** Tavern-only selected presentation sources; never runtime identity or Game state. */
  personaId?: string;
  scenarioId?: string;
  /** Exact immutable source records; no source may be resolved as latest. */
  stableArtifactBindings?: readonly TavernStableArtifactBinding[];
  /**
   * Layer 1, the companion's own reviewed Card book: part of who she is, so it is
   * always applied and is never displaced by anything the player attaches. The
   * World Info panel cannot attach or detach it.
   */
  companionWorldBookBinding?: TavernStableWorldBookBinding;
  /** The companion slot's applied revision; written together with it, never edited apart. */
  appliedCompanionWorldBookBinding?: TavernStableWorldBookBinding;
  /**
   * Layer 2, the managed library item this Chat attached. Desired exact revision;
   * edits never rewrite accepted plans. This slot alone is what the World Info
   * panel's Attach/Detach governs.
   */
  managedWorldInfoBinding?: TavernStableManagedWorldInfoBinding;
  /** Exact managed revision known to be published on the mounted Chat catalog. */
  appliedManagedWorldInfoBinding?: TavernStableManagedWorldInfoBinding;
  /** Exact continuity-ledger Chat session this thread is attached to. */
  chatSurfaceSessionId: string;
  createdAtMs: number;
  updatedAtMs: number;
  openingSelection: OpeningSelection;
  /** Player-authored display metadata only; it never derives from transcript content. */
  title?: string | null;
  /** Lifecycle metadata is independent from content revision/timestamps. */
  lifecycleStatus?: ChatLifecycleStatus;
  /** Monotonically increasing durable lifecycle-management revision. */
  managementRevision?: number;
  /** Exact durable pre-trash state; present only while lifecycleStatus is trashed. */
  trashRestoreStatus?: "active" | "archived";
  /** The first non-opening event makes either opening choice immutable. */
  openingLockedAtEventId: string | null;
  /**
   * Where this Chat was cut from, when it was: the exact origin thread and the row its copied prefix
   * ended at. A fork leaves the origin byte-identical, so this record is the only thing that says the
   * two threads are two views of one conversation - it is never derived by comparing transcripts.
   */
  forkedFrom?: Readonly<{ chatThreadId: string; messageId: string }>;
}>;

export type ChatThreadMessage = Readonly<{
  messageId: string;
  role: "player" | "companion";
  kind: "opening" | "player" | "response";
  text: string;
  occurredAtMs: number;
  /** Present only on message zero; unselected greetings are never persisted. */
  greetingSource: GreetingSource | null;
  parentId?: string | null;
  swipes?: readonly string[];
  activeSwipeIndex?: number;
  /**
   * True when this row was written while a row ABOVE it in the transcript still said what it said
   * before being rewritten in place.
   *
   * It is derived on every read from the durable `edit_tail_ordinal` stamps, never stored on the row:
   * the transcript's own order plus the one column that records where a rewrite swept is the whole
   * fact, and a stored flag would be a second copy of it. Absent is the ordinary row - either nothing
   * above it was rewritten, or it was written after the last rewrite above it. Only her replies carry
   * it: the stamp covers every row the rewrite swept, but a player line under a correction is the next
   * thing the player asked, so it is never told it answered the earlier wording.
   */
  answeredEarlierWording?: true;
}>;

/**
 * A same-position variant turn regenerates an existing companion reply instead of
 * appending one. It mints no player message: `targetMessageId` is the reply whose
 * position it re-generates and `anchorMessageId` is the player message that reply
 * answered, which is the only source of this variant turn's prompt text.
 */
export type TurnVariantTarget = Readonly<{
  targetMessageId: string;
  anchorMessageId: string;
}>;
/**
 * The last message appended to one thread, for the metadata list's own row. A
 * thread with no messages at all is absent from the read rather than present
 * with an empty text.
 */
export type ChatThreadLastMessage = Readonly<{ chatThreadId: string; text: string }>;
export type ChatDraft = Readonly<{ revision: number; text: string | null }>;
export type AcceptedQueuedTurn = Readonly<{
  turnId: string;
  status: "accepted_queued";
  idempotencyKey: string;
  messageId: string;
  acceptedAtMs: number;
  /**
   * Present only on a same-position variant turn. `messageId` is then the turn's
   * own opaque `variant_<turnId>` identity and names no message row; the durable
   * prompt/position facts live in `variant`.
   */
  variant?: TurnVariantTarget;
  /**
   * Present only on a turn that answers a player row the transcript ALREADY carries instead of
   * minting one. `messageId` is then the turn's own opaque `reply_<turnId>` identity and names no
   * message row; this is the player line its prompt re-asks.
   *
   * The case exists by construction, not by accident: acceptance inserts the player's message row
   * durably BEFORE the provider runs (`acceptMounted`), and the `failed` and `cancelled` transitions
   * keep that row, so a turn that never produced a reply leaves a player row nothing answered. The
   * alternatives are both worse: a fresh player row repeats the player's own words in their
   * transcript, and reopening the terminal turn would falsify the record that says the product will
   * not act on it again.
   */
  replyToPlayerMessageId?: string;
}>;

export type AuthoredContextSourceRef = Readonly<{
  sourceId: string;
  kind: "persona" | "scenario" | "dialogue_examples" | "lorebook_constant";
  revision: string;
  canonicalHash: string;
  totalOrderKey: string;
}>;

/** Strict reference-only per-turn World Info contributor. Never contains entry text. */
export type AuthoredContextVolatileSourceRef = Readonly<{
  sourceId: string;
  kind: "lorebook_entry";
  revision: string;
  canonicalHash: string;
  totalOrderKey: string;
  provenance: string;
}>;
