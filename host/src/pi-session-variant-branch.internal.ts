/**
 * The Pi-side half of the four Chat operations that reshape a conversation for the model.
 *
 * One is a same-position variant turn (`branchPiVariantAnchor`), one a rewind
 * (`rewindPiTranscriptTail`), one an in-place edit of a message the conversation already carries
 * (`editPiTranscriptEntry`), and one the player choosing among the variants such a turn produced
 * (`resolvePiVariantEntry` + `selectPiVariantEntry`). All four make the model's ACTIVE PATH equal the
 * transcript the player reads, and all four refuse a session shape they cannot prove.
 *
 * They differ in what the session file ends with, and that is what decides each one's mechanism. Pi
 * appends the prompt and the reply as children of the current leaf, and `SessionManager._buildIndex`
 * resets the leaf to the file's LAST entry whenever a session is re-opened
 * (`runtime-core.internal.ts` mounts one with `SessionManager.continueRecent`), so a leaf pointer is
 * not itself durable. The variant half is safe because a prompt always follows it - the new reply
 * becomes the file's last entry, and the path to it excludes the reply it replaced. A rewind appends
 * nothing, so a bare leaf move would be undone by the next mount: the dropped turns would come back
 * into the model's context while the transcript the player reads stayed shortened. The rewind half
 * therefore makes the cut durable with the vendor's own append-only edit - see
 * `rewindPiTranscriptTail`. The edit half appends that same kind of edit and nothing else: the
 * replacement is the file's last entry, so it survives a re-open, and the entries after the edited
 * one stay on the path - only the one entry's contribution changes.
 *
 * The variant half, in detail:
 *
 * The visible transcript and the model's context are two authorities: the
 * transcript is the store's own message row, while what a request carries is
 * Pi's own append-only session tree (`SessionManager`, `runtime-core.internal.ts`).
 * Pi appends the prompt and the reply as children of the current leaf, so
 * re-asking one player line on the same leaf would leave both the old and the
 * new reply on the path and the player's line twice. This module regenerates the
 * way the session tree itself is built: move the leaf to the entry before the
 * player's line, so the next prompt appends one fresh player line and one reply
 * there. The projection the next request carries is then exactly one player
 * line and one reply, and the reply the player replaced is off the active
 * branch instead of duplicated in it.
 *
 * Of the four, only the swipe half and the variant half need no `revert()`: the variant half is
 * followed by a prompt that makes its branch durable, and the swipe half is resolved completely
 * before either layer is touched (see `resolvePiVariantEntry`). The rewind, edit and delete halves each
 * hand back a `revert()` because the store and Pi cannot be atomic.
 *
 * A `revert()` is subject to the same rule as the operation it undoes: the leaf alone is not durable,
 * because `_buildIndex` re-derives it from the file's last entry. So each compensation either appends
 * nothing (the edit and delete halves put the original contribution back with another append of the
 * same kind, and `branchPiVariantAnchor` only ever moves a pointer before a prompt) or makes its
 * restoration the file's last entry (the rewind, which already appended its cut - see `restoreLeaf`).
 *
 * The alternative - proving the rewind first, committing the store, and applying the cut afterwards,
 * so that a refused write leaves nothing to compensate - is deliberately not taken. It would move the
 * cut across the store's `await`, and `rewindMountedChatTranscript` keeps the durable read, the cut and
 * the truncation in one synchronous section so that no turn can be admitted against a session shape
 * the store has already moved past. The ordering is the invariant; `restoreLeaf` exists because of it.
 *
 * TRANSITIONAL BINDING. The session-shape facts below stand in for a durable
 * Host-message-id to Pi-entry-id binding, which no authority records yet; the
 * durable owner is the prepared-response transaction and branch binding of
 * `design/archive/legacy-sources/24_TAVERN_COMPATIBILITY_IMPLEMENTATION_PLAN.md:341`.
 * Until that exists, this derivation is the only exact one available, so it
 * proves rather than guesses: the branch's newest reply must carry one of the
 * position's own committed variant texts, and the player line before it must
 * carry the exact text this turn is re-asking. A shape it cannot prove refuses,
 * and the caller must then leave the position unchanged.
 *
 * The walk consumes every consecutive `[player line, reply]` pair the position
 * owns. A session a previous same-leaf regeneration polluted
 * (`[…, P, A1, P, A2]`) is therefore cut back to before its first `P` in one
 * branch, exactly like a clean one, so the fix also repairs the shape the
 * context-edit mechanism left behind.
 */

import type {
  AgentSession,
  ContextEditableContent,
  SessionEntry,
  SessionManager,
  SessionProjection,
} from "@earendil-works/pi-coding-agent";

import { chatTranscriptAssistantText, chatTranscriptPlayerText } from "./native-companion-content.js";

/** Every variant text one durable reply position has committed, oldest first. */
export type PiVariantPosition = Readonly<{ variantTexts: readonly string[] }>;

/**
 * Why a refused branch left the model's context exactly as it was. Each reason
 * is a statement about the session shape a same-position turn expected and did
 * not find, so the caller refuses the visible variant instead of branching an
 * entry it cannot prove belongs to the position.
 */
type PiVariantBranchRefusal =
  | "variant_position_has_no_variant"
  | "variant_reply_tail_unavailable"
  | "variant_reply_tail_text_mismatch"
  | "variant_anchor_unavailable";

export type PiVariantBranchResult =
  | Readonly<{
      status: "branched";
      /**
       * Puts the leaf back where it was before this branch, so a variant that
       * never became visible leaves the model's context exactly as it found it.
       * The store and Pi cannot be atomic, so the caller owns this compensation
       * when its durable commit refuses.
       */
      revert(): void;
    }>
  | Readonly<{ status: "refused"; reason: PiVariantBranchRefusal }>;

/**
 * The one entry a chosen swipe variant is carried by, resolved before either authority is touched.
 *
 * A reply position is one durable row with N variant texts, and the model's session carries one entry per
 * variant a variant turn actually produced - the same 1:N the durable `tavern_message_entries` binding records
 * (`chat-thread-store.ts`, `readTranscriptEntryBinding`). The chosen variant is therefore a TEXT, and the entry
 * is the one bound to this row whose projected reply text is exactly that text. Zero or several candidates is
 * not proof, so both refuse: guessing here would point the model at a variant the player did not choose, and a
 * silent no-op would leave the store moved and the model behind, which is the defect this resolver prevents.
 *
 * WHICH WORDS the entry is asked for is the question the edit half already had to answer, and the answer is the
 * same authority: the projection (`projectedEntries`). The player edits the variant they are looking at all the
 * time, and an edit does not change any entry - it appends the vendor's own context edit and rewrites the store
 * row. So an entry the player rewrote contributes words its raw message does not hold, and comparing the raw
 * message would stop recognising the variant on screen: every control on that row would then refuse for a
 * disagreement that does not exist.
 *
 * An entry the projection does NOT carry is the other case, and it is not a disagreement either: a sibling
 * variant is off the active path until the player selects it, and selecting it is precisely what puts it back.
 * Such an entry contributes exactly the message it was appended with, because no context edit can be appended
 * against an entry that is off the branch (`SessionManager.appendContextEdit` refuses one).
 *
 * The resolved answer carries the entry's model content AS THE PROJECTION DERIVES IT, which is the last fact the
 * move needs. Handing it back here is what makes the move itself infallible: the caller can then write the store
 * and move the leaf with no step between them that could refuse, so "both layers or neither" is structural
 * rather than promised. And it has to be the projected content rather than the entry's own, because selecting a
 * variant appends another edit of that content - handing back the words the player replaced would undo the
 * correction the moment they swiped away and back.
 */
export function resolvePiVariantEntry(
  session: PiVariantBranchSession,
  boundEntryIds: readonly string[],
  variantText: string,
): PiVariantEntryResolution {
  const projected = projectedEntries(session);
  const candidates = [...new Set(boundEntryIds)].flatMap((entryId) => {
    const carried = projected.find((entry) => entry.sourceEntry.id === entryId);
    if (carried !== undefined) {
      for (const message of carried.messages) {
        if (chatTranscriptAssistantText(message) !== variantText) continue;
        const content = editableContentOfMessage(message);
        if (content !== null) return [{ entryId, content }];
      }
      return [];
    }
    if (piEntryReplyText(session, entryId) !== variantText) return [];
    const content = editableContentOf(session.sessionManager.getEntry(entryId));
    return content === null ? [] : [{ entryId, content }];
  });
  const only = candidates.length === 1 ? candidates[0]! : null;
  if (only === null) return Object.freeze({ status: "refused", reason: "variant_entry_unavailable" });
  return Object.freeze({ status: "resolved", entryId: only.entryId, content: only.content });
}

export type PiVariantEntryResolution =
  | Readonly<{ status: "resolved"; entryId: string; content: ContextEditableContent }>
  | Readonly<{ status: "refused"; reason: "variant_entry_unavailable" }>;

/**
 * Points the model's active path at the entry a chosen variant is carried by, durably.
 *
 * The mechanism is the rewind's, for the rewind's reason: Pi resets the leaf to the file's last entry on every
 * re-open (`SessionManager._buildIndex`), so a bare leaf move would be undone by the next mount and the model
 * would go back to reading the variant the player swiped away from. So the leaf is moved to the chosen entry
 * and the vendor's own append-only edit of that entry's own content is appended as its child: the edit
 * contributes nothing new, it is the file's last entry, and re-opening the session therefore lands on the
 * chosen branch.
 *
 * The content arrives from `resolvePiVariantEntry` rather than being re-read, which is what makes this call
 * unable to refuse. And it has no `revert()`: a true compensation is impossible for a leaf move, because
 * branching back leaves the appended edit as the file's last entry, so the undo would not itself survive the
 * next mount. The caller replaces the compensation with an ordering instead - every fact proved first, then the
 * durable write, then this move - so the second layer cannot be left behind by a refusal.
 */
export function selectPiVariantEntry(
  session: PiVariantBranchSession,
  entryId: string,
  content: ContextEditableContent,
): void {
  branchTo(session, entryId);
  session.sessionManager.appendContextEdit(entryId, { content });
  session.refreshContext();
}

/**
 * The last companion line the model's active path carries, or `null` when the path ends on no reply.
 *
 * The leaf itself is not the answer: a durable cut is pinned by an append-only CONTEXT EDIT, so the leaf is
 * usually the edit rather than the message it speaks for. What matters is what the next request carries, which
 * is the projection's own tail - read through the same pairing every other operation uses, so an edit that
 * replaced the text is read as the text it now contributes.
 */
/** @public */
export function piActivePathTailReplyText(session: Pick<PiVariantBranchSession, "sessionManager">): string | null {
  const entries = projectedEntries(session);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    for (let position = entry.messages.length - 1; position >= 0; position -= 1) {
      const reply = chatTranscriptAssistantText(entry.messages[position]);
      if (reply !== null) return reply;
    }
  }
  return null;
}

/**
 * The reply text one entry that is OFF the model's active path was appended with, or `null` when it carries none.
 *
 * The fallback half of `resolvePiVariantEntry` only: an entry the projection carries is asked what it contributes
 * now, and this asks an entry nothing carries what it would contribute when selected. Reading the raw message
 * here is exact for the same reason it is wrong there - no context edit can be appended against an entry that is
 * off the branch, so the raw message IS that entry's contribution.
 */
function piEntryReplyText(session: PiVariantBranchSession, entryId: string): string | null {
  const entry = session.sessionManager.getEntry(entryId);
  if (entry?.type !== "message") return null;
  return chatTranscriptAssistantText(entry.message);
}

/** The branched half of a variant branch, which its caller keeps to revert it. */
export type PiVariantBranch = Extract<PiVariantBranchResult, { status: "branched" }>;

/** The two Pi capabilities this operation needs: the session tree and its re-derivation. */
export type PiVariantBranchSession = Pick<AgentSession, "sessionManager" | "refreshContext">;

/**
 * Moves the active leaf to the entry before `anchorText`'s player line, so the
 * next prompt appends one player line and one reply there and the projection
 * carries each exactly once.
 */
export function branchPiVariantAnchor(
  session: PiVariantBranchSession,
  position: PiVariantPosition,
  anchorText: string,
): PiVariantBranchResult {
  if (position.variantTexts.length === 0) return { status: "refused", reason: "variant_position_has_no_variant" };
  const messages = branchMessageEntries(session);
  const tail = messages[messages.length - 1];
  if (tail === undefined || tail.reply === null) return { status: "refused", reason: "variant_reply_tail_unavailable" };
  if (!position.variantTexts.includes(tail.reply))
    return { status: "refused", reason: "variant_reply_tail_text_mismatch" };
  let anchor = tail;
  let cursor = messages.length - 1;
  while (cursor - 1 >= 0) {
    const player = messages[cursor - 1];
    const reply = messages[cursor];
    if (reply === undefined || reply.reply === null) break;
    if (!position.variantTexts.includes(reply.reply)) break;
    if (player === undefined || player.player !== anchorText) break;
    anchor = player;
    cursor -= 2;
  }
  if (anchor === tail) return { status: "refused", reason: "variant_anchor_unavailable" };
  return branchedTo(session, anchor.parentId);
}

/**
 * The rewind half: makes every dropped transcript row contribute nothing to the model, durably.
 *
 * TRANSITIONAL BINDING, the same one `branchPiVariantAnchor` documents: no authority records which
 * Pi entry a durable `tavern_messages` row corresponds to, so the proof is positional. The session
 * branch's own newest message entries must carry the dropped messages, in order, with the exact
 * role and text the transcript holds - Pi appends the prompt the Host passed and the reply the
 * provider returned, so a healthy transcript's tail matches entry for entry. A shape it cannot
 * prove refuses, and the caller must then leave the transcript unchanged.
 *
 * What it does with that proof is two shapes of ONE vendor mechanism, chosen by what survives:
 *
 *   - The transcript keeps a message the model still carries: move the leaf to that entry and
 *     append a no-op context edit OF ITS OWN CONTENT. That edit is a child of the kept entry, so
 *     the session file now ends on the kept side of the cut, and re-opening the session lands the
 *     leaf there - the dropped entries are not merely passed over, they are off the path.
 *   - The transcript keeps nothing the model carries (a rewind back to an empty conversation, or
 *     back to nothing but the greeting, which is never prompted): there is no kept entry to pin the
 *     cut to, so every dropped entry is omitted instead, with one `null` replacement each. The last
 *     such edit is then the file's last entry, which is what makes the omission survive a re-open.
 *
 * The dropped messages are every row AFTER the one the player named, which is why the proof is a
 * suffix and not a single lookup: the named row is the one the cut is pinned to - it is what the
 * transcript now ends at - and a session a rewind already shortened still carries the rows the player
 * kept, so a second rewind from an earlier point still matches. An empty suffix is not a refusal: the
 * transcript's own last row asks for nothing to be removed, and the cut then lands on the entry the
 * conversation already ends at.
 */
export function rewindPiTranscriptTail(
  session: PiVariantBranchSession,
  dropped: readonly PiTranscriptMessage[],
): PiTranscriptRewindResult {
  const messages = branchMessageEntries(session);
  if (messages.length < dropped.length) return { status: "refused", reason: "rewind_tail_unavailable" };
  const start = messages.length - dropped.length;
  for (const [offset, expected] of dropped.entries()) {
    const entry = messages[start + offset];
    const actual = expected.role === "player" ? entry?.player : entry?.reply;
    if (actual !== expected.text) return { status: "refused", reason: "rewind_tail_text_mismatch" };
  }
  const kept = start === 0 ? undefined : messages[start - 1];
  const keptContent = kept === undefined ? null : editableContentOf(session.sessionManager.getEntry(kept.id));
  // The kept entry has to be one an edit can put back byte for byte; an entry that carries no
  // editable model content (a bash or tool entry between two messages) cannot pin the cut, so the
  // rewind refuses rather than cutting with nothing durable behind it.
  if (kept !== undefined && keptContent === null) return { status: "refused", reason: "rewind_keep_unavailable" };
  const previousLeafId = session.sessionManager.getLeafId();
  if (kept === undefined || keptContent === null) {
    for (const entry of messages.slice(start)) session.sessionManager.appendContextEdit(entry.id, null);
  } else {
    branchTo(session, kept.id);
    session.sessionManager.appendContextEdit(kept.id, { content: keptContent });
  }
  session.refreshContext();
  return Object.freeze({
    status: "rewound",
    revert: (): void => {
      restoreLeaf(session, previousLeafId);
    },
  });
}

/** One Chat transcript message a rewind drops, as the transcript itself holds it. */
export type PiTranscriptMessage = Readonly<{ role: "player" | "companion"; text: string }>;

/**
 * What one mount-time alignment did, or the fact it could not carry a row at all.
 *
 * `dropped` and `appended` are the two directions of ONE disagreement between the two authorities, and a mount
 * reports whichever it settled. `rebuilt` is the third: the rows the two sides shared disagreed, so the session's
 * conversation was taken back to that row and given the transcript's words from there. A refusal names the row it
 * stopped at, because "the session and the transcript disagree" is not something a reader can act on and the row is.
 */
export type PiTranscriptAlignment =
  | Readonly<{ status: "aligned"; dropped: number; appended: number }>
  | Readonly<{ status: "rebuilt"; dropped: number; appended: number }>
  | Readonly<{ status: "refused"; reason: string }>;

/**
 * The one mount-time alignment: after the Pi session is reopened, make its rows the transcript's rows.
 *
 * The store and the session are two authorities over one conversation, and they disagree in three ways.
 *
 * The session is LONGER. A delete or a rewind performed while nothing was mounted changes only the store - there
 * is no live session to reshape - and re-opening the session file lands the leaf where the file last ended, which
 * resurrects exactly the rows the player removed. The tail past the transcript's last row is cut, with the same
 * append-only edit a mounted rewind pins its cut with, so the cut survives the next re-open too.
 *
 * The session is SHORTER. This is the shape of every thread whose rows were written while no session of its own
 * existed: a fork's fresh surface session, a session file that was never created or was truncated. Nothing used to
 * happen here, and that silence was the defect - the player read a transcript the model had never been given, and
 * the companion answered the next line as if the conversation had just begun. The missing rows are handed to the
 * model instead, in order, as the conversation's own messages.
 *
 * The session DISAGREES. An edit made while nothing was mounted rewrites a store row and leaves the session's own
 * line standing, so the two histories say different words at the same position - and until this branch existed the
 * mount printed a line and left the model reading the words the player had already replaced, which is the one
 * outcome the two-authority split must never produce: the surface shows one conversation while the model answers
 * another. THE DURABLE TRANSCRIPT OWNS the conversation (the same ruling that gives it liveness), so the session is
 * rebuilt from it: every entry from the first disagreed row onwards stops contributing, and the transcript's rows
 * from that position are appended as the conversation's own messages.
 *
 * WHAT DECIDES IT. The rows are matched by ENTRY, not by position in a filtered list: each entry that contributes a
 * line is remembered with the entry it came from, so the cut lands on the exact entry the disagreed row belongs to
 * even when a tool call or a tool result sits between two lines. Nothing is matched by text and no tail is proved
 * positionally, because a positional proof is the thing that cannot see an entry which contributes no line - it was
 * the reason a delete in a session with tool calls could not be settled at all. Each row that is appended is still
 * proved to read back as the transcript's own text first, because the projection that reads a row back is not the
 * identity and a row that would come back as different words is a row this session cannot carry.
 *
 * Refusals are reported rather than thrown, and they are now only about the words: a mount must still open, and a row
 * the projection cannot reproduce is the one disagreement left that this function may not settle on a guess.
 */
export function alignSessionToTranscriptRows(
  session: PiVariantBranchSession,
  rows: readonly Readonly<{ role: string; text: string }>[],
): PiTranscriptAlignment {
  // What each side thinks the conversation is, in the same shape: a player line or a companion line, with its text
  // and the entry it came from. An entry that carries no line of the conversation - the Host's own system prompt, a
  // tool call whose own text is empty - holds no position in that list, so it is passed over rather than counted as
  // an empty row, and remembering its neighbours' entry ids is what keeps the cut on the right node.
  const entries = branchMessageEntries(session);
  const sessionRows = entries.flatMap((entry, index) => {
    const text = entry.player ?? entry.reply;
    if (text === null) return [];
    return [
      Object.freeze({
        index,
        role: entry.player !== null ? ("player" as const) : ("companion" as const),
        text: text.trim(),
      }),
    ];
  });
  const expected = rows.map((row) =>
    Object.freeze({
      role: row.role === "player" ? ("player" as const) : ("companion" as const),
      text: row.text.trim(),
    }),
  );
  const shared = Math.min(sessionRows.length, expected.length);
  let agrees = 0;
  while (
    agrees < shared &&
    sessionRows[agrees]!.role === expected[agrees]!.role &&
    sessionRows[agrees]!.text === expected[agrees]!.text
  )
    agrees += 1;
  const carrying = expected.slice(agrees).map((row) => messageCarryingTranscriptRow(row));
  for (const [offset, row] of expected.slice(agrees).entries()) {
    if (transcriptRowTextOf(carrying[offset]!) !== row.text)
      return Object.freeze({ status: "refused", reason: `transcript_row_unwritable:${agrees + offset}` });
  }
  if (agrees === sessionRows.length && agrees === expected.length)
    return Object.freeze({ status: "aligned", dropped: 0, appended: 0 });
  // Every entry from the first row the session does not agree with, or the first row it does not hold at all, stops
  // contributing the conversation: the rows that belonged to them are the transcript's to state, and are re-appended
  // below as the conversation's own messages.
  const cut = sessionRows[agrees] === undefined ? entries.length : sessionRows[agrees]!.index;
  const dropped = sessionRows.length - agrees;
  for (const entry of entries.slice(cut)) session.sessionManager.appendContextEdit(entry.id, null);
  for (const message of carrying) session.sessionManager.appendMessage(message);
  // The live context is derived from the session only by this call (`agent-session.js`
  // `_refreshFinalizedContext`); without it the next prompt would read the pre-mount state.
  session.refreshContext();
  if (dropped > 0 && carrying.length === 0) return Object.freeze({ status: "aligned", dropped, appended: 0 });
  if (dropped > 0) return Object.freeze({ status: "rebuilt", dropped, appended: carrying.length });
  return Object.freeze({ status: "aligned", dropped: 0, appended: carrying.length });
}

/**
 * The provenance of a row this mount gave back to the session rather than saw a provider write.
 *
 * The same choice the greeting anchor makes, for the same reason: no provider in THIS session produced these
 * words, and naming them as a foreign line keeps them out of the same-model replay paths (`pi-ai`
 * `transformMessages` treats a foreign api/provider/model as cross-model, which is exactly what this is). The
 * model name states which authored fact this is, so the two authored shapes cannot be confused for each other.
 */
const RESTORED_ROW_API = "gamebuddy-authored";
const RESTORED_ROW_PROVIDER = "gamebuddy";
const RESTORED_ROW_MODEL = "companion-transcript-row";

/** One transcript row as the Pi message that carries it, in the shape the row projections read back. */
function messageCarryingTranscriptRow(
  row: Readonly<{ role: "player" | "companion"; text: string }>,
): Parameters<SessionManager["appendMessage"]>[0] {
  if (row.role === "player")
    return { role: "user", content: [{ type: "text", text: row.text }], timestamp: Date.now() };
  return {
    role: "assistant",
    content: [{ type: "text", text: row.text }],
    api: RESTORED_ROW_API,
    provider: RESTORED_ROW_PROVIDER,
    model: RESTORED_ROW_MODEL,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/** The transcript text one appended message reads back as, through the projection that wrote the rows. */
function transcriptRowTextOf(message: ReturnType<typeof messageCarryingTranscriptRow>): string | null {
  const text = message.role === "user" ? chatTranscriptPlayerText(message) : chatTranscriptAssistantText(message);
  return text === null ? null : text.trim();
}

/** Why a refused rewind left the model's context exactly as it was. */
type PiTranscriptRewindRefusal = "rewind_tail_unavailable" | "rewind_tail_text_mismatch" | "rewind_keep_unavailable";

export type PiTranscriptRewindResult =
  | Readonly<{
      status: "rewound";
      /**
       * Puts the leaf back where it was, so a rewind whose durable truncation refused leaves the
       * model's context exactly as it found it - in this process AND in the file the next mount reads
       * (`restoreLeaf`: a pointer alone is erased by every re-open). The store and Pi cannot be atomic,
       * so the caller owns this compensation when its durable commit refuses.
       */
      revert(): void;
    }>
  | Readonly<{ status: "refused"; reason: PiTranscriptRewindRefusal }>;

/** Why a refused edit left the model's context exactly as it was. Each reason is a statement about
 * the entry the caller named and the session did not carry, so the caller refuses instead of
 * replacing text in an entry it cannot prove belongs to the message the player is looking at. */
type PiTranscriptEditRefusal = "edit_target_unavailable";

export type PiTranscriptEditResult =
  | Readonly<{
      status: "edited";
      /**
       * Puts the entry's own original contribution back, as another append-only edit of the same
       * entry, so a store write that refuses leaves the model reading the transcript it did before -
       * and leaves the session file agreeing with that, because the restoring edit is the file's last
       * entry. The store and Pi cannot be atomic, so the caller owns this compensation when its
       * durable commit refuses.
       */
      revert(): void;
    }>
  | Readonly<{ status: "refused"; reason: PiTranscriptEditRefusal }>;

/**
 * One entry the model carries, as the transcript row it contributes: the entry an edit names, the row's
 * role, the exact words that row holds, and the contribution an edit replaces and a revert puts back
 * (`null` for a message an edit could not replace).
 */
type PiModelCarriedRow = Readonly<{
  id: string;
  role: "player" | "companion";
  text: string;
  content: ContextEditableContent | null;
}>;

/**
 * The entries the model's own context carries, in order, as the transcript rows they contribute.
 *
 * Read off the session's projection rather than its branch, because a context edit changes what an
 * entry contributes without changing the entry: an entry the player already rewrote contributes its
 * new words - and they are also what a revert of a later edit has to put back, since a store write that
 * refuses leaves the row holding exactly those words. An entry that contributes no transcript line -
 * the Host's own system prompt, a tool result, a reply of pure scaffolding - contributes no row either.
 */
function modelCarriedRows(session: PiVariantBranchSession): readonly PiModelCarriedRow[] {
  const rows: PiModelCarriedRow[] = [];
  for (const { sourceEntry, messages } of projectedEntries(session)) {
    if (sourceEntry.type !== "message") continue;
    for (const message of messages) {
      const content = editableContentOfMessage(message);
      const player = chatTranscriptPlayerText(message);
      if (player !== null)
        rows.push(Object.freeze({ id: sourceEntry.id, role: "player" as const, text: player, content }));
      const reply = chatTranscriptAssistantText(message);
      if (reply !== null)
        rows.push(Object.freeze({ id: sourceEntry.id, role: "companion" as const, text: reply, content }));
    }
  }
  return rows;
}

/**
 * The model's own context as the session projects it: every entry the active path carries, with the messages
 * that entry contributes NOW.
 *
 * ONE AUTHORITY, because two readers ask this question and they must agree. `modelCarriedRows` asks it to pair
 * the transcript rows an edit names with the entries that carry them; `resolvePiVariantEntry` asks it which entry
 * carries the variant the player is looking at. An edit changes neither the entry nor the path - it appends a
 * context edit (`SessionManager.appendContextEdit`) - so the entry list answers neither question: an entry the
 * player rewrote still holds its original words, while the projection holds the ones the model now reads. Reading
 * the entry instead of the projection is what let an edited variant stop resolving.
 *
 * An entry this list does not carry is off the active path (a sibling variant waiting to be selected) or omitted
 * from the context; its own message is then its whole contribution.
 */
function projectedEntries(session: Pick<PiVariantBranchSession, "sessionManager">): SessionProjection["entries"] {
  return session.sessionManager.buildSessionProjection().entries;
}

/**
 * The exact content one projected message contributes, or `null` for a message a context edit could not
 * replace. Pairing names the entry by its words, so this answers the one question an edit still has:
 * what to replace, and what a refused store write puts back.
 */
function editableContentOfMessage(message: unknown): ContextEditableContent | null {
  if (typeof message !== "object" || message === null) return null;
  const value = message as { role?: unknown; content?: unknown };
  if (value.role !== "user" && value.role !== "assistant") return null;
  if (typeof value.content === "string") return value.content;
  if (!Array.isArray(value.content)) return null;
  return value.content as ContextEditableContent;
}

/**
 * Pairs every transcript row with the entry that carries it: the next entry contributing exactly that
 * row's words in that row's role, over the entries between them that no row names. One slot per row,
 * `null` where the session carries nothing for that row.
 *
 * A row the session carries nothing for consumes no entry, because one disagreement in the middle of a
 * conversation - a turn whose Pi prompt carried words its transcript row does not, which is refused as
 * its own row - must not accuse every row after it. The rows that do pair keep their order, which is
 * what tells two rows of the same words apart, and the row the player named is the one the caller reads.
 */
function pairTranscriptRows(
  entries: readonly PiModelCarriedRow[],
  rows: readonly PiTranscriptMessage[],
): readonly (PiModelCarriedRow | null)[] {
  const paired: (PiModelCarriedRow | null)[] = [];
  let cursor = 0;
  for (const row of rows) {
    const start = cursor;
    while (cursor < entries.length && (entries[cursor]!.role !== row.role || entries[cursor]!.text !== row.text)) {
      cursor += 1;
    }
    const entry = entries[cursor];
    if (entry === undefined) {
      cursor = start;
      paired.push(null);
      continue;
    }
    paired.push(entry);
    cursor += 1;
  }
  return paired;
}

/**
 * The edit half: one entry the model already carries contributes `text` from now on.
 *
 * TRANSITIONAL BINDING, the same one the other two halves document: no authority records which Pi
 * entry a durable `tavern_messages` row corresponds to, so the proof is the pairing of the two
 * sequences. `rows` are the transcript rows up to and including the one the player named, and each one
 * is paired with the next entry that contributes exactly that row's words in that row's role - so an
 * entry no row names (the Host's own system prompt, an intermediate tool-use commentary, a greeting
 * anchor whose words the row projection drops) is passed over instead of occupying a position, and the
 * LAST paired entry is the target. The row the player named must pair - one the model carries nothing
 * for refuses as `edit_target_unavailable` - and a paired entry whose contribution an edit cannot
 * replace refuses; a shape it cannot prove refuses and the caller must
 * then leave the transcript unchanged.
 *
 * What it does with that proof is the vendor's append-only edit of one entry: the target keeps its
 * place on the active path, the entries after it stay on it, and only its contribution changes. The
 * appended edit is the session file's last entry, so a mount that re-opens the file lands on it and
 * the replacement is what the next request carries - the same durability the rewind pins its cut
 * with, in the one shape that fits a conversation that is not being shortened.
 */
export function editPiTranscriptEntry(
  session: PiVariantBranchSession,
  rows: readonly PiTranscriptMessage[],
  text: string,
): PiTranscriptEditResult {
  const paired = pairTranscriptRows(modelCarriedRows(session), rows);
  const target = paired[paired.length - 1];
  if (target === undefined || target === null) return { status: "refused", reason: "edit_target_unavailable" };
  // The contribution the entry makes now is what a revert puts back, and it is the fact the pairing
  // above cannot answer: pairing names the entry by its words, while an edit replaces its content.
  // Unreachable in the shapes the product writes (see the union's note), but a session whose entry cannot be
  // replaced must still refuse rather than write: the refusal is the same one - this session cannot edit it.
  if (target.content === null) return { status: "refused", reason: "edit_target_unavailable" };
  const original = target.content;
  session.sessionManager.appendContextEdit(target.id, { content: editedContentOf(original, text) });
  session.refreshContext();
  return Object.freeze({
    status: "edited",
    revert: (): void => {
      session.sessionManager.appendContextEdit(target.id, { content: original });
      session.refreshContext();
    },
  });
}

/**
 * The one Pi capability the binding capture reads: the session's own append-only entry list. Taking
 * the manager rather than the session keeps the capture usable from a runner that holds the runtime
 * session, without reaching through the agent session for something the runtime already exposes.
 */
export type PiSessionEntrySource = Pick<SessionManager, "getEntries">;

/**
 * Every entry id a session currently carries, as the starting point for "what did this prompt
 * append". Pi's session is append-only, so a set difference across one prompt names the entries
 * that prompt produced and nothing else.
 */
export function sessionEntryIds(source: PiSessionEntrySource): ReadonlySet<string> {
  return new Set(source.getEntries().map((entry) => entry.id));
}

/**
 * What one settled prompt appended, resolved to the durable rows a turn writes.
 *
 * This is the durable binding the other three shapes all document a stand-in for
 * ("TRANSITIONAL BINDING"): which Pi entry a `tavern_messages` row is carried by. Pi persists the
 * prompt it was given and the provider's reply as its own `message` entries
 * (`SessionManager.appendMessage`, called from `agent-session.js` `_handleAgentEvent` on
 * `message_end`), but that id reaches no session listener - `entry_appended` is emitted only for
 * extension, boundary, recovery, cache-warmer and custom-entry appends - and `AgentSession` keeps
 * its own message -> entry map private. The exact fact Pi does expose is the session itself: the
 * entries are append-only and readable, so the entries that did not exist before this prompt are
 * exactly the ones it produced.
 *
 * Which of those carries WHICH row is then a content question, and it is answered with the same
 * projection the row was written from (`chatTranscriptPlayerText` for a player row,
 * `chatTranscriptAssistantText` for a reply row, both of which the transcript itself uses). A role
 * with zero or more than one candidate is not proof, so that row records no binding at all - never
 * "the nth entry of that role", which is the positional stand-in this exists to replace.
 */
export function bindSettledPromptEntries(
  source: PiSessionEntrySource,
  entriesBefore: ReadonlySet<string>,
  expected: Readonly<{ playerText: string; replyText: string | null }>,
): readonly Readonly<{ role: "player" | "companion"; entryId: string }>[] {
  const appended = source.getEntries().filter((entry) => !entriesBefore.has(entry.id));
  const bindings: Readonly<{ role: "player" | "companion"; entryId: string }>[] = [];
  const playerEntry = uniqueAppendedEntry(
    appended,
    (message) => chatTranscriptPlayerText(message) === expected.playerText,
  );
  if (playerEntry !== null) bindings.push(Object.freeze({ role: "player", entryId: playerEntry }));
  if (expected.replyText !== null) {
    const replyEntry = uniqueAppendedEntry(
      appended,
      (message) => chatTranscriptAssistantText(message) === expected.replyText,
    );
    if (replyEntry !== null) bindings.push(Object.freeze({ role: "companion", entryId: replyEntry }));
  }
  return Object.freeze(bindings);
}

/** The one appended message entry a projection names, or `null` when none or several do. */
function uniqueAppendedEntry(appended: readonly SessionEntry[], matches: (message: unknown) => boolean): string | null {
  const matched = appended.filter(
    (entry) => entry.type === "message" && matches((entry as { message?: unknown }).message),
  );
  return matched.length === 1 ? matched[0]!.id : null;
}

/**
 * The one entry a single-row delete may omit: exactly one of the row's recorded entries is on the
 * model's own active path. A row carried by two path entries at once is ambiguous, and a row whose
 * every recorded entry is off the path has no contribution left to remove, so both answer `null` -
 * the caller refuses rather than omitting an entry it cannot prove is the row the player named.
 */
/**
 * Whether the model's session holds a line with this role and text.
 *
 * A delete needs this because the absence of a binding record is two different facts: a row the session never received (a turn that
 * died at the provider) and a row the session holds with no record saying which entry carries it (a turn driven without one). The
 * first can be removed from the store alone; the second cannot, because the model would go on reading a line the player deleted.
 *
 * Text is compared, not identity, because there is no binding to identify it by - that is the situation being diagnosed.
 */
export function sessionHoldsTranscriptRow(
  session: PiVariantBranchSession,
  row: Readonly<{ role: string; text: string }>,
): boolean {
  const wanted = row.text.trim();
  if (wanted.length === 0) return false;
  const wantedRole = row.role === "player" ? "player" : "companion";
  return branchMessageEntries(session).some((entry) => {
    const role = entry.player !== null ? "player" : "companion";
    const text = (entry.player ?? entry.reply ?? "").trim();
    return role === wantedRole && text === wanted;
  });
}

export function boundEntryOnActivePath(
  session: PiVariantBranchSession,
  boundEntryIds: readonly string[],
): string | null {
  if (boundEntryIds.length === 0) return null;
  const onPath = new Set(session.sessionManager.getBranch().map((entry) => entry.id));
  const present = [...new Set(boundEntryIds)].filter((entryId) => onPath.has(entryId));
  return present.length === 1 ? present[0]! : null;
}

/** Why a refused single-row delete left the model's context exactly as it was. */
type PiTranscriptDeleteRefusal = "delete_target_unavailable" | "delete_target_off_path";

export type PiTranscriptDeleteResult =
  | Readonly<{
      status: "deleted";
      /**
       * Puts the entry's own contribution back, as another append-only edit, so a store write that
       * refuses leaves the model reading the transcript it did before. The tool and the session
       * cannot be atomic, so the caller owns this compensation when its durable commit refuses.
       */
      revert(): void;
    }>
  | Readonly<{ status: "refused"; reason: PiTranscriptDeleteRefusal }>;

/**
 * The delete half: ONE entry the model carries stops contributing anything, and everything after it
 * stays on the path.
 *
 * This is the mirror image of the edit's refusal of a cut, and it is why a delete needs the durable
 * binding: the rewind drops a suffix and proves that suffix positionally, but a hole in the middle
 * has to name the exact entry the player pointed at, because there is no tail to match against and
 * no way to tell two entries of the same role apart by position.
 *
 * What it does with that entry is the vendor's append-only edit of it with `null`: the entry keeps
 * its place, the entries after it keep theirs, and only its contribution disappears. The appended
 * edit is the session file's LAST entry, so a mount that re-opens the file lands on it and reads the
 * hole - the same durability the rewind pins its cut with, in the one shape that leaves a gap
 * instead of shortening the path.
 *
 * What the Transcript is NOT: the durable row this entry was carried by is removed too, so the
 * player's transcript shows a gap exactly where the model's path shows one. Memory is a separate
 * store with its own records; a fact promoted from this exchange is not a view of it and is not
 * retracted by removing it (`design/40` - the Chat transcript and the Memory partition are separate
 * durability scopes).
 */
export function deletePiTranscriptEntry(session: PiVariantBranchSession, entryId: string): PiTranscriptDeleteResult {
  const entry = session.sessionManager.getEntry(entryId);
  const original = entry === undefined ? null : editableContentOf(entry);
  if (original === null) return { status: "refused", reason: "delete_target_unavailable" };
  if (!session.sessionManager.getBranch().some((candidate) => candidate.id === entryId))
    return { status: "refused", reason: "delete_target_off_path" };
  session.sessionManager.appendContextEdit(entryId, null);
  session.refreshContext();
  return Object.freeze({
    status: "deleted",
    revert: (): void => {
      session.sessionManager.appendContextEdit(entryId, { content: original });
      session.refreshContext();
    },
  });
}

/**
 * One entry's content with its text replaced, in the shape the entry already has: an edit changes the
 * words the model reads, never the shape of the message it reads them from, so a part array stays a
 * part array and a plain string stays a plain string.
 */
function editedContentOf(original: ContextEditableContent, text: string): ContextEditableContent {
  return Array.isArray(original) ? [{ type: "text", text }] : text;
}

/**
 * The exact content one session entry contributes, when an edit could put it back: `null` for an
 * entry that contributes no editable model content, which is also the one shape a rewind cannot pin
 * a cut to.
 */
function editableContentOf(
  entry: ReturnType<PiVariantBranchSession["sessionManager"]["getEntry"]>,
): ContextEditableContent | null {
  if (entry?.type !== "message") return null;
  const message = entry.message;
  if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") return message.content;
  return null;
}

/** The session branch's message entries in order, each with the text it contributed. */
function branchMessageEntries(session: PiVariantBranchSession): readonly Readonly<{
  id: string;
  parentId: string | null;
  reply: string | null;
  player: string | null;
}>[] {
  const messages: Readonly<{
    id: string;
    parentId: string | null;
    reply: string | null;
    player: string | null;
  }>[] = [];
  for (const entry of session.sessionManager.getBranch()) {
    if (entry.type !== "message") continue;
    messages.push(
      Object.freeze({
        id: entry.id,
        parentId: entry.parentId,
        reply: chatTranscriptAssistantText(entry.message),
        player: chatTranscriptPlayerText(entry.message),
      }),
    );
  }
  return messages;
}

/** Moves the leaf, and hands back the one call that puts it where it was. */
function branchedTo(session: PiVariantBranchSession, entryId: string | null): PiVariantBranch {
  const previousLeafId = session.sessionManager.getLeafId();
  branchTo(session, entryId);
  return Object.freeze({
    status: "branched",
    revert: (): void => {
      branchTo(session, previousLeafId);
    },
  });
}

function branchTo(session: PiVariantBranchSession, entryId: string | null): void {
  if (entryId === null) session.sessionManager.resetLeaf();
  else session.sessionManager.branch(entryId);
  session.refreshContext();
}

/**
 * The extension entry a spent compensation appends so that the leaf it restores is the file's last position.
 *
 * A vendor `custom` entry is the one shape that can hang off ANY node and reaches no model: `custom_message`
 * participates in context, `custom` projects to no message at all (`sessionEntryToContextMessages`), and
 * `appendContextEdit` refuses it (`"does not contribute editable model content"`), so it can never be read as a
 * turn, as a compaction, or be edited into one later. It carries no payload: the node it occupies IS the fact, and
 * writing the restored id into it would be a second spelling of a leaf position the file already states by ending
 * on it.
 */
const LEAF_RESTORE_ENTRY_TYPE = "gamebuddy.leaf_restore";

/**
 * Puts the leaf back at `entryId` durably: move the pointer, then append a context-free entry as that node's child.
 *
 * A pointer alone is erased by every re-open (`SessionManager._buildIndex` re-derives the leaf from the file's last
 * entry), so an undo that stops there leaves the model reading the shortened shape while the store still holds every
 * row. Appending is the same mechanism the cut uses, at the one node whose child the file must end on; it costs one
 * entry per undo, and only the refused-write compensation ever pays it - a rewind that lands is still its single
 * pinning edit.
 *
 * A `null` restore appends nothing, and needs to append nothing: the only cut that leaves the leaf null is a cut
 * over a session with no entries, which appended no edit either, so the pointer is the whole of that undo.
 */
function restoreLeaf(session: PiVariantBranchSession, entryId: string | null): void {
  branchTo(session, entryId);
  if (entryId === null) return;
  session.sessionManager.appendCustomEntry(LEAF_RESTORE_ENTRY_TYPE, {});
  session.refreshContext();
}
