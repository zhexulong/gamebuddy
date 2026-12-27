import { Type } from "typebox";
import {
  ApiVersion,
  BoundedText,
  IdempotencyKey,
  OpaqueHandle,
  PositiveGeneration,
  Revision,
  TitleText,
  strictObject,
} from "./schema-primitives.js";

/**
 * Chat lifecycle retention body. The exact Chat is named by the route path
 * handle and the operation by the route suffix (mirroring the connection
 * routes); the body carries only the CAS facts a browser can legitimately hold.
 * There is no selection generation: the target is named by its own handle, which
 * may be any Chat of the mounted companion/continuity - not only the mounted one.
 */
export const ChatRetentionCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedManagementRevision: Revision,
});
export const ChatRetentionResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  handle: OpaqueHandle,
  status: Type.Union([Type.Literal("active"), Type.Literal("archived"), Type.Literal("trashed")]),
  managementRevision: Revision,
});
/** The whole exported chat file as text: 256 bubbles of at most 4 000 bytes, plus their JSON. */
export const CHAT_EXPORT_JSONL_MAX_LENGTH = 1_048_576;
/**
 * One fact the export dropped, in the interchange's own disposition vocabulary.
 *
 * An exported file is a subset of the conversation - only the selected variant of each turn, no
 * durable message identifiers - so the loss is reported beside the file rather than left for the
 * player to discover in SillyTavern.
 */
export const ChatExportDispositionV1Schema = strictObject({
  field: Type.String({ minLength: 1, maxLength: 128 }),
  classification: Type.Union([
    Type.Literal("accepted_typed"),
    Type.Literal("dropped_unsupported"),
    Type.Literal("rejected_invalid"),
  ]),
  reason: Type.String({ minLength: 1, maxLength: 128 }),
});
/**
 * `chat.export`: one Chat's transcript as a SillyTavern chat file.
 *
 * `jsonl` is the file itself - the header line plus one bubble per message - so the browser saves
 * exactly the bytes the Host's own exporter produced and never re-serializes the transcript.
 * `canonicalHash` is that exporter's hash over the unsigned content, and `dispositions` says what
 * the file does not carry. No durable thread/surface identifier, variant set or binding is
 * expressible here.
 */
export const ChatExportV1Schema = strictObject({
  apiVersion: ApiVersion,
  format: Type.Literal("tavern-interchange/v1"),
  chatHandle: OpaqueHandle,
  messageCount: Revision,
  dispositions: Type.Array(ChatExportDispositionV1Schema, { maxItems: 8 }),
  canonicalHash: Type.String({ minLength: 64, maxLength: 64, pattern: "^[0-9a-f]{64}$" }),
  jsonl: Type.String({ minLength: 1, maxLength: CHAT_EXPORT_JSONL_MAX_LENGTH }),
});
/** `chat.export`'s own query: the exact Chat the browser's list handed out. */
export const ChatExportQueryV1Schema = strictObject({ chatHandle: OpaqueHandle });

export const SaveDraftCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: Revision,
  text: BoundedText,
});
export const DiscardDraftCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: Revision,
});
export const ChatListQueryV1Schema = strictObject({
  apiVersion: ApiVersion,
  state: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("archived"), Type.Literal("trashed")])),
});
/**
 * The exact ceiling the contract puts on `ChatListEntryV1.preview`. Exported so a
 * producer cannot pick its own bound and so this module's own truncation is the
 * length the schema accepts.
 */
export const CHAT_LIST_PREVIEW_MAX_LENGTH = 160;

/**
 * Turns a durable message text into the list row's plain-text preview: an action
 * marker (`*...*`) loses its delimiter, a `{{macro}}` run is removed, runs of
 * whitespace collapse, and the result is truncated to the contract's own ceiling
 * with an ellipsis. `null` in, `null` out; a message that is nothing but markup
 * previews as `null` rather than as an empty string.
 */
export function chatListPreviewText(text: string | null): string | null {
  if (text === null) return null;
  const plain = text
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/[{}*]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .trim();
  if (plain.length === 0) return null;
  if (plain.length <= CHAT_LIST_PREVIEW_MAX_LENGTH) return plain;
  return `${plain.slice(0, CHAT_LIST_PREVIEW_MAX_LENGTH - 1)}…`;
}
/** Metadata-only Chat list entry: no durable identifier ever appears. */
export const ChatListEntryV1Schema = strictObject({
  handle: OpaqueHandle,
  title: Type.Union([Type.String({ maxLength: 256 }), Type.Null()]),
  status: Type.Union([Type.Literal("active"), Type.Literal("archived"), Type.Literal("trashed")]),
  managementRevision: Revision,
  isSelected: Type.Boolean(),
  /**
   * The thread's own durable last-activity time. It is what makes two rows that
   * share a title (`null` for every Chat the player never renamed) distinguishable
   * without a rename: no new durable state, the store has carried it all along.
   */
  updatedAtMs: Revision,
  /**
   * Plain-text preview of the last message, already stripped of action markers and
   * macro residue and bounded by `CHAT_LIST_PREVIEW_MAX_LENGTH`; `null` for a Chat
   * with no message at all (a genuinely blank opening), never "absent".
   */
  preview: Type.Union([Type.String({ maxLength: CHAT_LIST_PREVIEW_MAX_LENGTH }), Type.Null()]),
});
export const ChatListV1Schema = strictObject({
  apiVersion: ApiVersion,
  /**
   * Every Chat of the partition. Unbounded on purpose: the list is the only way
   * the surface reaches a Chat at all (no paging, no query), so a ceiling here
   * would be a ceiling on how many Chats a player may own - the 101st would make
   * the whole read refuse and blank a list that is otherwise perfectly legal.
   */
  chats: Type.Array(ChatListEntryV1Schema),
});
export const RenameChatTitleCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  chatHandle: OpaqueHandle,
  expectedManagementRevision: Revision,
  title: TitleText,
});
export const ChatTitleV1Schema = strictObject({
  apiVersion: ApiVersion,
  title: Type.Union([Type.String({ maxLength: 256 }), Type.Null()]),
  managementRevision: Revision,
});
export const MessageSubmissionStatusQueryV1Schema = strictObject({
  apiVersion: ApiVersion,
  idempotencyKey: IdempotencyKey,
  selectionGeneration: PositiveGeneration,
});
export const CancelTurnCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
});
export const SwipeSelectCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
  direction: Type.Optional(Type.Union([Type.Literal("prev"), Type.Literal("next")])),
  targetIndex: Type.Optional(Revision),
});

/**
 * Discarding ONE variant of a reply position (`chat.swipe.remove`): the position the player is looking
 * at offers several attempts, and they throw one of them away without throwing the reply away. That is
 * the thing neither `chat.rewind` (which drops everything after a point) nor `chat.delete` (which drops
 * the whole reply, every variant with it) can do, and it is what a SillyTavern user does by deleting a
 * single swipe.
 *
 * `targetIndex` is the variant position the browser rendered, 0-based, exactly as `chat.swipe` names
 * one. The position is CASed by the same two facts that command uses - the session's own
 * `selectionGeneration` and the reply's opaque `messageHandle` - so this is the swipe family's shape, not
 * a second mutation vocabulary: it carries no idempotency key (neither does the swipe), because a
 * removal names a state the caller just read and is not a retryable request to a provider. A reply that
 * would be left with no words is refused by name (`chat_swipe_last_variant`): the reply itself is the
 * delete's job.
 */
export const SwipeRemoveCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
  targetIndex: Revision,
});
export const RegenerateMessageCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
});
/**
 * Rewinding a conversation (`chat.rewind`): the named message is KEPT and every message after it
 * stops being part of the conversation - in the transcript the player reads AND in the model's own
 * session, which is the invariant the whole operation exists for. That is the shape both references
 * have: SillyTavern truncates after the point and Pi moves the session leaf to that entry, so the
 * player can regenerate what followed, or answer their own kept line again. A rewind that only hid
 * rows in the projection would leave the model reading text the player can no longer see - and for the
 * words the fold has already summarised, that is what this operation does: it reaches the transcript and
 * the session and stops there, so the surface says the limit out loud rather than leaving the sentence
 * above to imply the model forgets.
 *
 * What the operation reaches, exactly: it removes `tavern_messages` rows and appends Pi context edits,
 * and those two authorities are the whole of it. Words the fold has already summarised are not among
 * them - Magic Context renders the conversation's history from its own `compartments` and replays a
 * cached m[0]/m[1] prefix every turn, this cut touches neither, and no Host path may write that store
 * (`design/tasks/active/finding-tavern-cut-leaves-folded-history.md`). So the limit is STATED rather
 * than left as a silent exception: the surface says it after every rewind, in both catalogues
 * (`removedWordsMayStillBeInMemory`, held there by
 * `dialogue-web/tests/removal-keeps-folded-memory-gate.test.mjs`), and no wording here may claim the
 * model has forgotten summarised words.
 *
 * The limit is stated unconditionally because nothing the Host can read places the boundary: the
 * fold's own line survives only as the vendor's Pi compaction marker, whose `firstKeptEntryId` is
 * absent exactly when the vendor's drain could not put the boundary on this branch - and the renderer
 * then draws m[1] from every compartment there is. `no marker` therefore means `boundary unknown`,
 * never `nothing was folded`, so a conditional answer would say `no` where it cannot know; the smaller
 * lie is the sentence the player gets either way.
 *
 * `expectedOrder` is the transcript position the browser rendered that message at. The transcript
 * is what the position means, so a message that has moved - because a turn landed between the read
 * and the click - is refused rather than used as a rewind point the player never chose.
 */
export const RewindChatCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
  expectedOrder: Revision,
});

/**
 * Editing one message the player and the companion exchanged, in place (`chat.edit`): the message
 * carries different text from now on - in the durable transcript the player reads AND in the model's own
 * session, which is the invariant the whole operation exists for. An edit that only changed the bubble
 * would leave the model answering words the player no longer says.
 *
 * The two editable messages are the player's own and the companion's reply; a reply's words are also the
 * variant its row carries, and the Host rewrites both with the edit. The greeting the Chat opened on is
 * not an exchange and has its own editor.
 *
 * `expectedOrder` is the transcript position the browser rendered that message at. The transcript is
 * what the position means, so a row that has moved - because a rewind landed between the read and the
 * save - is refused rather than edited where the player never saw it.
 */
export const EditMessageCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
  expectedOrder: Revision,
  text: BoundedText,
});

/**
 * Deleting one message out of the middle of a conversation (`chat.delete`): the named row leaves the
 * transcript, the rows after it keep their order, and the model's own session stops carrying exactly
 * that row's entry - which is the invariant the whole operation exists for, the same one a rewind and
 * an edit keep. A delete that only removed the bubble would leave the model answering words the player
 * can no longer read, and one that removed MORE than the named row would be a rewind.
 *
 * The limit above is the rewind's, and this operation is the worse half of it: the row leaves
 * `tavern_messages` and its Pi entry is omitted from the model's session, while a summary the fold has
 * already made from it stays in `compartments` and in the cached m[0]/m[1] prefix, which no Host path
 * may write. A rewind at least takes the fold's own anchor off the branch, so the vendor pauses that
 * session's fold and says so; a hole in the MIDDLE leaves the anchor where it was and the alignment
 * aligned, so nothing signals it at all. The surface therefore says the same limit after every delete
 * (`removedWordsMayStillBeInMemory`), for the same reason and with the same force.
 *
 * `expectedOrder` is the transcript position the browser rendered that message at. The transcript is
 * what the position means, so a row that has moved - because a turn landed between the read and the
 * click - is refused rather than deleted where the player never saw it.
 *
 * The answer carries nothing but the protocol version: unlike a rewind, which has to tell the browser
 * where the conversation now ends, a delete leaves a gap whose whole point is that the surface must
 * reread the transcript rather than be told what occupies it.
 */
export const DeleteMessageCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
  expectedOrder: Revision,
});
export const DeleteMessageResultV1Schema = strictObject({
  apiVersion: ApiVersion,
});

/**
 * Branching the conversation from one message (`chat.fork`): the conversation from its start up to the
 * named row becomes a SECOND Chat, and the Chat it was cut from is left exactly as it is - not one row
 * added, moved or removed. That is what makes this a branch rather than a rewind, and it is the whole
 * reason the player wants it: the beat that could have gone two ways can be read both ways.
 *
 * The request names the row and nothing durable: no thread id, no surface session, no companion. The Host
 * mints the new Chat's identity, copies the origin's own companion, continuity, persona, scenario, stable
 * artifact bindings, both World Info slots and profile pin (a branch reads the same sources), and answers
 * with the created Chat's metadata-only list entry. No turn rows are copied: a turn is the ledger of a
 * provider run that happened in the ORIGIN, so the branch's first submission starts a fresh one with its
 * own idempotency space.
 *
 * There is deliberately no `expectedOrder`. A fork takes a PREFIX of an append-only transcript, so the row
 * the player clicked still means the same thing after a turn lands behind it - unlike a rewind, an edit or
 * a delete, which rewrite or drop rows the player may not be looking at and therefore need the position
 * they were read at. Asking for a position here would refuse a fork that is still exactly what the player
 * asked for.
 *
 * `idempotency-key` is required, and it is not decoration: this operation MINTS a durable Chat. A lost
 * response would otherwise leave the player with two identical branches and no way to tell which one they
 * are on - the duplicate a blank `chat.create` does not suffer, because an empty Chat is trivially
 * identifiable and deletable. The Host derives the new Chat's identity from the key, so a replay lands on
 * the Chat the first attempt created rather than a second one.
 */
export const ForkChatCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  messageHandle: OpaqueHandle,
});
export const ForkChatResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  /** The created Chat, projected exactly as a `chat.list` row is. It is not selected: that is `chat.select`. */
  chat: ChatListEntryV1Schema,
});

/**
 * New-chat opening variant choice. The browser names no durable greeting id and no chat id: the
 * mounted companion's own greeting set is resolved by the Host, and the mounted Chat is the one
 * the admission already bound. `targetIndex` is 0-based; `direction` steps from the committed
 * variant. At least one of the two must be present.
 */
export const ChatOpeningCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  direction: Type.Optional(Type.Union([Type.Literal("prev"), Type.Literal("next")])),
  targetIndex: Type.Optional(Revision),
});

/**
 * New Chat (design/26 §4.4). The browser names nothing durable - no companion, continuity,
 * greeting or Chat id: the Host mints the thread identity, resolves the mounted companion's own
 * greeting as the opening, and answers with the created Chat's metadata-only list entry. `opening`
 * is the durable message-zero text when the created Chat opened on a greeting, and null when its
 * opening is genuinely blank, so the surface can render message 0 before it claims success
 * (design/26 §4.4) without inventing one. The new Chat is NOT the mounted one: `isSelected` is
 * false, and it becomes active only through the selection a later runtime start settles.
 */
export const CreateChatCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
});
export const ChatCreateResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  chat: ChatListEntryV1Schema,
  opening: Type.Union([Type.String({ minLength: 1, maxLength: 8192 }), Type.Null()]),
});

/**
 * Chat selection (ADR 0009 / ADR-0010). The browser names the exact Chat it read from `chat.list`
 * and the selection generation it read. Switching is turn-level: the runtime hot-swaps the mounted
 * conversation inside the same process and answers `switched`. Selecting another Chat is a focus
 * transfer, so a turn that is still generating is aborted first through the same cancel path an
 * explicit browser Stop uses; `turn_in_flight` is only the bounded residual answer for a durable
 * turn whose attempt has not started yet. Either way the recorded selection is durable, so a later
 * start still lands on the Chat the player chose.
 */
export const SelectChatCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  chatHandle: OpaqueHandle,
});
export const ChatSelectResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  status: Type.Union([Type.Literal("switched"), Type.Literal("turn_in_flight")]),
});
