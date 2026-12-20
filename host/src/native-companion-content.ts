import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import {
  budgetedSpeechHead,
  budgetedSpeechPieces,
  CHAT_DELIVERY_PACING,
  type CompanionDeliveryPacing,
  selectReactionSound,
  typingDurationMs,
} from "./companion-delivery-pacing.js";
import { createScaffoldingStreamProjection, removeModelScaffolding } from "./companion-scaffolding.js";
import { dehydrateCompanionSpeech, isEmptyAfterDehydration } from "./companion-speech-dehydration.js";
import { IncrementalSpeechAccumulator } from "./companion-speech-incremental.js";
import { classifyProviderFailure, type ProviderFailureClass } from "./provider-failure-classification.js";

const MAX_NATIVE_COMPANION_TEXT_UTF8_BYTES = 16_384;

/**
 * How long a completed sentence may stay unspoken before the player has had
 * time to notice the silence. It is the point where the companion says one
 * thing while it works instead of leaving the game silent; anything it says
 * about its own actions after that is what the shape rule below forbids.
 *
 * It is the fallback, not the rule: a surface with typing pacing on measures
 * the sentence instead (`typingDurationMs`), so a short remark lands sooner and
 * a long one later instead of everything arriving on one flat beat.
 */
const WORKING_REMARK_SILENCE_MS = 3_000;

type AssistantMessage = Readonly<{
  id?: string;
  responseId?: string;
  role: "assistant";
  content: readonly unknown[];
  stopReason?: string;
  usage?: Readonly<{
    output?: unknown;
    reasoning?: unknown;
  }>;
  /**
   * Pi's own display string for a provider refusal, `"<status>: <body>"`. It is read
   * by `classifyProviderFailure` and never leaves the Host; see that module for why.
   */
  errorMessage?: string;
}>;

/** Pi event subset consumed by the native-content projection seam. */
export type NativeCompanionContentEvent =
  | Readonly<{ type: "message_start"; message: unknown }>
  | Readonly<{ type: "message_end"; message: unknown }>
  | Readonly<{
      type: "message_update";
      message: unknown;
      assistantMessageEvent: Readonly<{ type: string; contentIndex?: unknown; delta?: unknown; partial?: unknown }>;
    }>;

/**
 * The explicit presentation choice, named once per surface.
 *
 * `"strip"` removes stage direction (`*...*` beats, reasoning frames) before the
 * sinks; the in-game bubble and the voice cannot render it. `"keep"` passes the
 * model's exact text to the sinks; the Chat transcript renderer draws the
 * asterisk beat (`.message-action`) and its durable row must hold what the model
 * wrote.
 *
 * Stage direction is `*...*`, never a bracket. An inline bracket group such as
 * `（轻声）` is a prosody direction the voice channel performs instead of
 * speaking, and `dehydrateCompanionSpeech` deliberately preserves it for that
 * lane - so `"strip"` passes it through to the sinks as well. That is not the
 * bubble's last word: the same text feeds `onPreviewDelta` into
 * `voiceSink.append`, so a projection HERE that removed the tag to tidy the
 * bubble would delete the emotion channel that consumer reads. The two channels
 * diverge instead at the one place the voice and the bubble are separately
 * addressed - `farmhand-companion-presentation.ts` gives the bridge
 * `stripInlineAudioTags(text)` and the companion-language hook `text`, so the
 * bubble loses the direction and the voice keeps it. The Chat renderer is the
 * one that dresses it (a leading run as a badge, `MOOD_TAG_CLASS`).
 */
export type StageDirectionPresentation = "strip" | "keep";

/** The in-game bubble and the voice: neither can draw a `*...*` beat. */
export const NATIVE_BUBBLE_STAGE_DIRECTION = "strip" as const;

/**
 * The Chat transcript: its renderer draws the beat, so its durable row is the
 * model's own output rather than a display projection. A Chat persistence lane
 * that strips here writes a quote-only row the renderer can no longer style, and
 * the deletion is irreversible for every message already generated.
 */
export const CHAT_TRANSCRIPT_STAGE_DIRECTION = "keep" as const;

/**
 * The model-scaffolding rule, named once per surface beside the stage-direction
 * pair above.
 *
 * Scaffolding (`<thinking>...</thinking>`, `（思考：...）`, `【内心：...】`,
 * `**emphasis**`, `---` rules) is leakage and goes; action beats are performance
 * and stay. `"drop"` removes scaffolding from the text the surface receives, on
 * every lane it receives it - the committed row and the preview fragments a live
 * bubble or a streaming voice job reads while the reply is still arriving - so a
 * surface cannot present one thing and commit another.
 * `"unchanged"` adds nothing of its own: the in-game bubble and the voice
 * already run `dehydrateCompanionSpeech`, whose frozen behaviour this axis must
 * not change.
 */
export type ScaffoldingPresentation = "drop" | "unchanged";

/** The Chat transcript: the row the player reads back is never the model's scratchpad. */
export const CHAT_TRANSCRIPT_SCAFFOLDING = "drop" as const;

/** The in-game bubble and the voice: their projection already removes scaffolding. */
export const NATIVE_BUBBLE_SCAFFOLDING = "unchanged" as const;

/**
 * The unit one surface delivers assistant text in - the third named presentation choice, beside the
 * stage-direction and scaffolding pair above.
 *
 * <p>
 * `"turn"` is the in-game bubble: ONE prompt turn is one bubble, whatever number of assistant
 * messages Pi produced to answer it. The floor already asks for one spoken line per reply
 * (`identity-profile.ts`), and a reply is one prompt turn; the surface had been treating each
 * assistant message as a reply of its own, so a turn that spoke and then acted delivered two bubbles
 * and the player heard a running commentary instead of an answer.
 * </p>
 * <p>
 * `"message"` is the Chat transcript: its durable row is one assistant message, read back later by
 * message, so rolling messages together would edit the record instead of the delivery.
 * </p>
 */
export type NativeCompanionDeliveryUnit = "turn" | "message";

export const NATIVE_BUBBLE_DELIVERY_UNIT = "turn" as const;

export const CHAT_TRANSCRIPT_DELIVERY_UNIT = "message" as const;

/**
 * What one prompt turn's single bubble cost when the surface presented it.
 *
 * <p>
 * `chars` is what the player can read. `truncatedChars` and `sentencesDropped` say the turn's speech
 * did not fit the presentation transport and where the cut landed: a non-zero `truncatedChars` with
 * `sentencesDropped` 0 is a single sentence cut at the character ceiling (there was no sentence
 * boundary to stop at). Nothing below that ceiling is cut, so a bubble that only shows two lines and a
 * `…` is the Mod's own clamp on text it received complete and reports nothing here.
 * </p>
 *
 * <p>
 * THE CUT DELETES TEXT, AND NOTHING HERE CAN DELIVER IT. The bubble's unit is the turn and its one channel is
 * `onFinalText`, so a turn past the transport's ceiling has no second commit to carry its tail (`deliverTurn`); the sound
 * that opens the bubble is spent from the same ceiling. This count IS the loss, named on the record every caller reads
 * (`companion-loop.ts` prints `speech_truncated:` for the turn it happened on and hands the same bubble to the run's
 * account), rather than a number a prompt asked her to budget by.
 * </p>
 */
export type NativeCompanionTurnBubble = Readonly<{
  chars: number;
  truncatedChars: number;
  sentencesDropped: number;
}>;

/**
 * Why the turn's one bubble did not leave.
 *
 * <p>
 * A CLOSED LIST, because the alternative is `null`. `deliverTurn` used to answer `null` for five different situations -
 * a turn that said nothing, a turn already delivered, a stopped turn, a surface whose unit is the message, and a surface
 * that is not opened yet - and a caller could not tell "this turn produced no bubble" from "hold on, one may still
 * come". That collapse is how a hang hides: whoever awaits the bubble has nothing to switch on, so it waits. Each
 * member here is a turn ENDING, and the caller reads it.
 * </p>
 */
export const TURN_WITHHELD = Object.freeze({
  /** Every text part of the turn projected away: there is no speech to put in a bubble, so the turn is silent. */
  nothingToSay: "nothing_to_say",
  /** The turn's one bubble was already handed to `onFinalText`; one turn is one bubble. */
  alreadyDelivered: "already_delivered",
  /** The surface was revoked or closed before the turn ended: a stopped turn does not speak after the fact. */
  stopped: "stopped",
  /** This observer's unit is the message, so it owes no turn bubble at all. */
  messageUnit: "message_unit",
});

export type TurnWithheldReason = (typeof TURN_WITHHELD)[keyof typeof TURN_WITHHELD];

/** Every member of the closed list, derived - the population of every reader and test over it. */
export const TURN_WITHHELD_REASONS = Object.freeze(Object.values(TURN_WITHHELD));

/**
 * What one `deliverTurn` call answers: the bubble it handed over, or the named reason there is none.
 *
 * <p>
 * The count is the field the caller switches on, so "a bubble reached the player" and "nothing did" cannot be read as the
 * same value. `delivered` is 0 or 1 because the unit is the turn and the channel is `onFinalText`.
 * </p>
 */
export type NativeCompanionTurnDelivery = Readonly<
  { delivered: 1; bubble: NativeCompanionTurnBubble } | { delivered: 0; reason: TurnWithheldReason }
>;

export type NativeCompanionContentOptions = Readonly<{
  stageDirection: StageDirectionPresentation;
  scaffolding: ScaffoldingPresentation;
  /**
   * The humanised delivery policy, chosen per surface (`GAME_DELIVERY_PACING` in
   * `companion-loop.ts`, `CHAT_DELIVERY_PACING` here as the default). Absent
   * means the Chat default: every mechanism off, so the delivery is exactly
   * what it was before pacing existed.
   */
  pacing?: CompanionDeliveryPacing | null;
  /**
   * The turn's own identity and language, which the reaction mechanism seeds its
   * choice from and picks its vocabulary by. Absent means no reaction: a sound in
   * a language the surface never named is worse than the silence it replaced.
   */
  turn?: Readonly<{ id: string; locale?: string }>;
  /** Whether this surface delivers one bubble per prompt turn or one per assistant message. */
  deliveryUnit: NativeCompanionDeliveryUnit;
}>;

/**
 * Pi's assistant-message `stopReason`, as its own `message-types.md` declares it.
 * The one member these sinks act on is `"length"`: the provider stopped at the
 * model's output ceiling, so what the player can read is a prefix of what was
 * being written. Every other member means "not that", and a message that reports
 * no reason at all is read as `"stop"` - saying nothing is the honest answer
 * there, because the text itself never tells a cut-off reply from a finished one.
 */
export type NativeAssistantStopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

/**
 * Why a provider refused the request, as the bounded class the sinks receive. It is
 * re-exported rather than declared twice so the observer and the surface that words a
 * sentence cannot disagree about the members.
 */
export type NativeProviderFailureClass = ProviderFailureClass;

/**
 * The characters a model types when it has no channel for silence: a pause, never a word.
 *
 * <p>
 * WHAT THE LIST IS FOR. A bubble is committed whole and cannot be retracted, so a turn with nothing to say has exactly
 * one way to end without speaking: deliver no bubble (`deliverTurn` answers `nothing_to_say`). A model does not know
 * that, and a turn that wanted to be quiet arrives as marks - `…………`, `。。。`, `· · ·` - so the surface presents a line
 * the player reads as something she said. MEASURED 2026-11-19 (`round79`): one turn carried one real line and three
 * deliveries of `chars 5 / 5 / 2`, every one of them ellipses - the owner's reading of that, "… is almost everything
 * she says", was correct.
 * </p>
 *
 * <p>
 * THIS IS A REGISTER, NOT A LIST OF SHORT REPLIES. A text is silence only when EVERY character is one of these or
 * whitespace; one character outside the set makes it speech, which is why `？` `?` `！` `!` are deliberately absent - a
 * lone question mark IS an utterance in Chinese chat ("what?"), and a rule that swallowed it would delete a real reply
 * to the player. Adding a marker says "a model writes this instead of being quiet"; it never says "this may be dropped".
 * </p>
 */
export const SILENCE_MARKERS: ReadonlySet<string> = Object.freeze(new Set(["…", ".", "。", "·"]));

/**
 * Whether a presented paragraph is nothing but silence markers: every character is a `SILENCE_MARKERS` member or space.
 *
 * A blank or all-whitespace text is not this answer - it never became a paragraph at all (`blank_text`).
 */
export function isSilenceOnly(text: string): boolean {
  let sawMarker = false;
  for (const character of text) {
    if (SILENCE_MARKERS.has(character)) {
      sawMarker = true;
      continue;
    }
    if (/\s/u.test(character)) continue;
    return false;
  }
  return sawMarker;
}

/**
 * The name a bubble's own text is withheld under when it carries no word: `punctuation_only:<chars>`.
 *
 * The character count is part of the name because it is the only thing that distinguishes the three deliveries `round79`
 * recorded (`5 / 5 / 2`): a run's account has to be able to say how much of that register was in the turn.
 */
export const PUNCTUATION_ONLY = "punctuation_only" as const;

export type PunctuationOnlySuppression = `${typeof PUNCTUATION_ONLY}:${number}`;

/** One spelling for the name, its count and any reader that has to recognise the family. */
export function punctuationOnlyReason(chars: number): PunctuationOnlySuppression {
  return `${PUNCTUATION_ONLY}:${chars}`;
}

/**
 * Every name one assistant message's text parts can be withheld under, as a VALUE list.
 *
 * One member per reason the projection deliberately withholds text, so an absent piece is a fact with a name rather
 * than a silence. The population each reason counts is the message's own text parts (`textParts` on
 * `onMessageText`), never a hand-kept list of messages - and it is a value list so the readers and gates over it derive
 * their population instead of retyping it.
 *
 * `blank_text` and `empty_after_projection` are the surface refusing to draw something a player cannot read;
 * `unstreamed_text` is the paragraph lane meeting a message whose deltas never came; `undrawable_text` is the turn lane
 * meeting text its own guard refuses (unprintable control characters, or more bytes than one message may carry);
 * `intermediate_message` is a surface whose single-shot contract has nowhere to put a message that is not the turn's
 * answer; `provider_error` and `aborted` are Pi's own ending of the message.
 *
 * `punctuation_only` is not in this list because it carries a count: `PunctuationOnlySuppression` joins it to the union.
 */
export const NATIVE_COMPANION_PART_SUPPRESSIONS = Object.freeze([
  "blank_text",
  "empty_after_projection",
  "unstreamed_text",
  "undrawable_text",
  "intermediate_message",
  "provider_error",
  "aborted",
] as const);

export type NativeCompanionPartSuppression =
  | (typeof NATIVE_COMPANION_PART_SUPPRESSIONS)[number]
  | PunctuationOnlySuppression
  | typeof TURN_WITHHELD.alreadyDelivered;

/**
 * What became of one assistant message's text parts.
 *
 * One report per assistant message that carried text, in arrival order, whether that text reached
 * the player or not. The caller's population is Pi's own message stream, so a message that never
 * reached this observer at all is the caller's difference to compute - and that difference is the
 * fact no artifact of a live run could state before this existed (measured 2026-11-09: 47 of a
 * 34-minute run's 60 text parts never reached presentation, and nothing recorded why).
 *
 * `delivered` is not a second spelling of `suppression`: a message's parts are presented as one
 * utterance, so a message either delivered all of its parts or withheld all of them.
 */
export type NativeCompanionMessageText =
  | Readonly<{ textParts: number; suppression: null }>
  | Readonly<{ textParts: number; suppression: NativeCompanionPartSuppression }>;

export type NativeCompanionContentSinks = Readonly<{
  /**
   * Ephemeral player-visible streaming hint; it is never durable authority.
   * The observer opens this only after its caller's explicit durable barrier.
   */
  onPreviewDelta(delta: string): void | Promise<void>;
  /**
   * Optional mid-message piece: when this sink is provided the observer may
   * release ONE working remark per assistant turn - the first completed sentence
   * of an open message, and only after the player has been silent for a real
   * pause. Everything else leaves through `onFinalText`. When it is absent the
   * observer keeps its preview/final semantics exactly. Only the MESSAGE unit
   * uses this lane (the Chat transcript when the player turned pacing on); the
   * bubble's unit is the turn, so its one piece is `onFinalText`.
   */
  onIncrementalText?(text: string): void | Promise<void>;
  /**
   * The one final safe native assistant text value, emitted at most once, with
   * the stop reason Pi recorded for the message it came from. The reason is the
   * only source of `"length"`, which is what makes a reply the player can read a
   * prefix rather than a whole; a surface with no durable place for the fact
   * ignores it, and one whose provider reported none receives `"stop"` and
   * therefore says nothing rather than guessing from the text.
   */
  onFinalText(text: string, stopReason: NativeAssistantStopReason): void | Promise<void>;
  /**
   * What became of one assistant message's text parts. A surface that installs no sink here still
   * presents and withholds exactly the same text - what it loses is the count, not the delivery.
   */
  onMessageText?(outcome: NativeCompanionMessageText): void | Promise<void>;
  /** Runs synchronously after a message's text accounting and before Pi persists it. */
  onAssistantMessageAccounted?(message: unknown): void;
  /** No content is supplied to this sink. */
  onRejected(
    reason: "aborted" | "error" | "empty" | "empty_text" | "tool_only" | "unsupported_content" | "identity_mismatch",
    /**
     * Present only when `reason` is `"error"` and the message carried a provider
     * refusal this observer could classify. Absent means the provider said nothing
     * this build can name - a turn an extension aborted, a transport that never
     * produced a message - and the surface must then say nothing about the cause
     * rather than guess one. It is a closed union of classes, never provider text.
     */
    providerFailureClass?: NativeProviderFailureClass,
  ): void | Promise<void>;
}>;

export type NativeCompanionToolSpeechDelivery = Readonly<
  | { delivered: 1; text: string; bubble: NativeCompanionTurnBubble }
  | {
      delivered: 0;
      reason:
        | TurnWithheldReason
        | "blank_text"
        | "empty_after_projection"
        | "undrawable_text"
        | PunctuationOnlySuppression;
    }
>;

export type NativeCompanionContentObserver = Readonly<{
  /** Enables ephemeral text deltas after the surface's durable running barrier. */
  openPreviews(): void;
  /**
   * Begins accepting final content. Previews remain closed until the owning
   * surface opens them after its own durable running barrier.
   */
  open(): void;
  /** Permanently suppresses all later callbacks, including the final commit. */
  revoke(): void;
  /** Detaches the subscription and waits for already-admitted callbacks. */
  close(): Promise<void>;
  /**
   * Presents one in-turn speech-tool line as this turn's single bubble while tool work continues.
   * Refuses if the turn already spoke, closed, uses message delivery, or carries no speakable words.
   */
  deliverToolSpeech(rawText: string): NativeCompanionToolSpeechDelivery;
  /**
   * Re-arms bubble delivery when a new steered user prompt arrives inside the same Pi run after
   * an earlier prompt epoch already delivered its single bubble via `deliverToolSpeech`.
   */
  rearmTurnDeliveryForSteer(): void;
  /**
   * Ends this prompt turn's delivery, for a surface whose unit is the turn.
   *
   * <p>
   * Presents everything the turn said as ONE bubble and reports what that cost. The turn's owning
   * surface calls this once, after the turn has settled and before `close()`: the bubble cannot be
   * presented earlier, because text produced later belongs in the same bubble, and a stopped or
   * uncertain turn must not speak after the fact - a revoked or closed observer therefore delivers
   * nothing.
   * </p>
   *
   * <p>
   * ONE COMMIT IS THE WHOLE CONTRACT, so a turn longer than the ceiling loses its tail. The split
   * `budgetedSpeechPieces` offers the message unit needs a second channel to carry the earlier pieces,
   * and this lane has none: the only sink it is given is `onFinalText`, and calling it twice is two
   * bubbles for one turn - the running commentary the turn unit replaced. So the speech is cut where
   * the ceiling falls and the report says what that cost; the conduct states the deletion
   * (`game-surface-prompt-floor.ts`) rather than leaving her to budget by a size that is not enforced
   * gently.
   * </p>
   *
   * @returns the bubble it committed, or the named reason there is none (`TURN_WITHHELD`). The answer is a
   * RESULT either way: a turn that ends without speech has ended, and the caller switches on `delivered` rather
   * than waiting on a value that means "nothing happened".
   */
  deliverTurn(): NativeCompanionTurnDelivery;
}>;

/**
 * Projects one exact Pi assistant message's ordinary native text without
 * exposing any presentation, game, store, or provider authority to Pi. It
 * filters reasoning and tool calls structurally and accepts only final text
 * from the matching assistant message. When the caller supplies
 * `onIncrementalText`, one working remark may leave mid-message after a real
 * silence; the message's own text then commits once, as a single paragraph, at
 * `message_end`. Without that sink the preview/final semantics are unchanged.
 * Callers own surface-specific durable commit and cancellation admission.
 *
 * `options.deliveryUnit` decides what ONE delivery is. `"message"` is the Chat
 * transcript: one assistant message, committed at its `message_end`. `"turn"` is
 * the in-game bubble: one prompt turn, delivered by `deliverTurn()` when the
 * surface that owns the turn calls it after settlement, with every message's
 * text in arrival order inside it.
 *
 * `options.stageDirection` is the explicit presentation choice. `"strip"` is
 * for a surface that cannot draw a `*...*` beat (the in-game bubble, the voice);
 * `"keep"` is for the Chat transcript, whose renderer draws the beat
 * (`.message-action`). It is a parameter, not a regex exception, so the two
 * pipes cannot silently share one behaviour again.
 *
 * `options.scaffolding` is the second, independent choice. `"drop"` removes
 * model-internal scaffolding (`<thinking>`, `（思考：...）`, `【内心：...】`,
 * `**emphasis**`, `---` rules) while leaving every `*...*` beat byte-identical;
 * `"unchanged"` adds nothing, which is what a surface whose projection already
 * removes scaffolding must say. The two axes are separate because they answer
 * separate questions: whether the surface can *draw* a beat, and whether the
 * text it receives is the player's or the model's.
 */
export function attachNativeCompanionContent(
  session:
    | Pick<AgentSession, "subscribe">
    | Readonly<{ subscribe(listener: (event: NativeCompanionContentEvent) => void): () => void }>,
  sinks: NativeCompanionContentSinks,
  options: NativeCompanionContentOptions,
): NativeCompanionContentObserver {
  let opened = false;
  let revoked = false;
  let closed = false;
  // Pi's agent loop emits shallow snapshots for `message_start`/`message_update`
  // but retains the exact final AssistantMessage object until `message_end`.
  // Provider response IDs are optional API metadata, not a Host correlation
  // capability: OpenAI-compatible streams may omit them. The lifecycle start
  // binds this observer to the one Pi-owned assistant response; an optional
  // provider ID may only corroborate that binding, never be required for it.
  let tracked: AssistantMessage | undefined;
  let trackedIdentity: Readonly<{ kind: "id" | "responseId"; value: string }> | undefined;
  // There is deliberately no "this observer has finished" latch. One observer covers ONE PROMPT TURN, and a turn
  // contains one or more assistant messages; finalizing the first is not ending the turn. MEASURED 2026-11-09
  // (round44): a sticky `finalizing = true` set at the first `stopReason: "stop"` message left every later message
  // untracked, so its text reached neither a piece nor a named suppression - 5 of 102 turns reported `textParts 2 /
  // presented 1 / suppressed {}` and the sentences ("剧情还在走，等它放完，我再下矿。") were lost. The binding below
  // is the per-message state: a message is tracked from its own `message_start` and delivered at its own `message_end`.
  let previewsEnabled = false;
  let allowTextDeltas = false;
  let trackedTextContentIndexes = new Set<number>();
  // Sentence accumulator per tracked assistant message. The accumulator starts
  // empty; only the delta lane feeds it, and every completed sentence leaves it
  // permanently, so consecutive conjunctions cannot double-emit.
  let incrementalAccumulator = new IncrementalSpeechAccumulator();
  const incrementalActive = sinks.onIncrementalText !== undefined;
  // Explicit presentation choice, never inferred from the sink shape: the Game
  // bubble and the voice strip stage direction; the Chat transcript keeps it.
  const stripStageDirection = options.stageDirection === "strip";
  const dropScaffolding = options.scaffolding === "drop";
  const present = (text: string): string => {
    if (stripStageDirection) return dehydrateCompanionSpeech(text);
    const normalized = text.normalize("NFC");
    return dropScaffolding ? removeModelScaffolding(normalized) : normalized;
  };
  const presentIsEmpty = (text: string): boolean =>
    stripStageDirection ? isEmptyAfterDehydration(text) : text.trim().length === 0;
  // The delta lane and the final lane must agree about what the player may read:
  // a bubble that prints the model's reasoning while the committed row drops it
  // is the same rule honoured on one path and broken on the other, and the voice
  // job reads the delta lane too. So a `drop` surface projects its stream through
  // the streaming half of the same rule, which withholds any fragment that could
  // still become a marker. Stateful per assistant message, reset at its start.
  const previewProjection = dropScaffolding ? createScaffoldingStreamProjection() : undefined;
  // Completed sentences held until this message's fate is known. A Pi turn's
  // intermediate tool-use messages also carry text (the model's running
  // commentary between actions), and presenting that commentary as companion
  // speech is a hard product breach a real live run produced ("我在屋子里，先出门去农场。").
  // A real Pi session probe proved `toolcall_start` arrives AFTER the preamble's
  // `text_delta`, and a presented bubble cannot be retracted, so a message's
  // fate is only settled at `message_end`.
  //
  // That cannot mean "silent until message_end" either: a reply the model streams
  // over several seconds left the player in silence and then put the whole answer
  // on screen in one instant. The two rules that replace it are named below: one
  // working remark per turn after a real silence, and everything still held at
  // `message_end` as one paragraph. BOTH belong to the MESSAGE unit: the bubble's
  // unit is the turn, so its text cannot leave before the turn ends at all, and
  // `deliverTurn()` presents the turn's one bubble instead.
  let pendingSentences: string[] = [];
  // The pacing policy this surface chose. Absent means the Chat default, where
  // all three mechanisms are off and delivery is byte-identical to what it was
  // before pacing existed.
  const pacing = options.pacing ?? CHAT_DELIVERY_PACING;
  const typing = pacing.typing;
  const reaction = pacing.reaction;
  const lengthBudget = pacing.lengthBudget;
  const turnIdentity = options.turn;
  const turnUnit = options.deliveryUnit === "turn";
  // The bubble lane's turn: every message's presented text in arrival order, and the stop reason of the
  // last one. Holding it is the whole point - a bubble cannot be retracted, so a turn's later text
  // belongs in the same bubble as its earlier text, which means the bubble leaves when the turn ends.
  const turnParagraphs: string[] = [];
  let turnStopReason: NativeAssistantStopReason = "stop";
  let turnDelivered = false;
  let reactionReleased = false;
  // One working remark per Pi turn. A step report is emitted step by step, so it
  // appears in EVERY tool-use message; allowing exactly one piece per turn
  // therefore lets company through while making a running narration structurally
  // unable to reach the surface. This is a shape rule (how many pieces, from
  // where), not a semantic filter over the wording. The one piece is released
  // either while a message is still streaming (the silence timer below) or, when
  // a tool-use message ends sooner than that, from its first sentence.
  let workingRemarkReleased = false;
  // Did anything from the message currently tracked reach a piece? The working remark is a piece
  // from that message, so a message whose first sentence was spoken may legitimately leave an
  // empty paragraph at `message_end`. Only a message that emitted nothing at all withheld text.
  let trackedMessageSpoken = false;
  let callbackTail = Promise.resolve();
  let remarkTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;

  const dispatch = (callback: () => void | Promise<void>): void => {
    if (revoked || closed) return;
    callbackTail = callbackTail.then(callback);
  };

  /**
   * This turn's one reaction sound, or `null` when the surface asked for none and when the turn's
   * language has no vocabulary for it. Selection is seeded by the turn's own identity, so a replay
   * reproduces it and two turns differ. It is a closed-set interjection that asserts nothing about
   * the world, so a reply that never happened cannot be implied by it.
   *
   * <p>
   * On the message unit it runs at the head of the first dispatched piece, and `dispatch` serializes
   * that queue, so the sound is always heard before the words it introduces. On the turn unit it is
   * the HEAD OF THE BUBBLE'S OWN TEXT (`deliverTurn`): one bubble per turn leaves no second bubble
   * for a sound, and the floor asks for the reaction to arrive before the thing in her hands.
   * </p>
   */
  const reactionSound = (): string | null => {
    if (reactionReleased) return null;
    reactionReleased = true;
    if (reaction === null || turnIdentity === undefined) return null;
    return selectReactionSound(turnIdentity.id, turnIdentity.locale ?? "", reaction);
  };

  const emitReaction = async (): Promise<void> => {
    const sound = reactionSound();
    if (sound !== null) await sinks.onIncrementalText!(sound);
  };

  /**
   * The pieces one presented paragraph becomes. Without a budget, or without the
   * incremental lane to carry the earlier pieces, the paragraph stays whole: the
   * length mechanism only ever splits at sentence boundaries the accumulator
   * already recognizes, and the caller hands the LAST piece to `onFinalText` so a
   * budgeted reply still commits exactly once.
   */
  const splitForBudget = (text: string): readonly string[] => {
    if (lengthBudget === null || !incrementalActive) return [text];
    return budgetedSpeechPieces(text, lengthBudget);
  };

  /** How many text parts this message carried, blank ones included: the population a caller counts. */
  const textPartCount = (message: AssistantMessage): number => message.content.filter(isTextContent).length;

  /**
   * Why one assistant message's text parts produced no piece, read from the message's own content
   * through the same predicates the projection uses, so a message cannot be "empty" here and
   * "speakable" there. `unstreamed_text` is the honest answer for text that exists in the message
   * but never arrived as a delta: the paragraph lane is built from Pi's stream, not from the message.
   */
  const suppressionReasonFor = (message: AssistantMessage): NativeCompanionPartSuppression => {
    const raw = message.content
      .filter(isTextContent)
      .map((entry) => entry.text)
      .join("");
    if (raw.trim().length === 0) return "blank_text";
    return presentIsEmpty(raw) ? "empty_after_projection" : "unstreamed_text";
  };

  /**
   * Why the bubble lane drew nothing from a message.
   *
   * <p>
   * The same three predicates as `suppressionReasonFor`, minus the one answer that belongs to the
   * delta lane: the bubble's text is read from the message itself, so "its deltas never came" cannot
   * be the reason there. Text that exists and is still not drawable is the bubble's own guard -
   * unprintable control characters, or more bytes than one message may carry - and it is named.
   * </p>
   */
  const bubbleSuppressionFor = (message: AssistantMessage): NativeCompanionPartSuppression => {
    const reason = suppressionReasonFor(message);
    return reason === "unstreamed_text" ? "undrawable_text" : reason;
  };

  /** Names what became of one message's parts: the only per-message delivery fact a caller gets. */
  const reportMessageText = (message: AssistantMessage, suppression: NativeCompanionPartSuppression | null): void => {
    if (sinks.onMessageText === undefined) return;
    const textParts = textPartCount(message);
    if (textParts === 0) return;
    const outcome: NativeCompanionMessageText = Object.freeze({ textParts, suppression });
    dispatch(async () => await sinks.onMessageText?.(outcome));
  };

  /** One named withholding: the answer a turn that ends without a bubble gives, in the same shape as the bubble. */
  const withheld = (reason: TurnWithheldReason): NativeCompanionTurnDelivery =>
    Object.freeze({ delivered: 0 as const, reason });

  /**
   * The turn's one bubble: its reaction sound, then every message's presented text in arrival order, cut at the
   * presentation transport's own ceiling.
   *
   * <p>
   * MEASURED 2026-11-11 (round46b, 15 minutes): 27 prompt turns produced 55 assistant messages and 49
   * bubbles - one bubble every 13 seconds, 2.04 messages per turn - because every assistant message
   * was delivered as a reply of its own. The floor asks for one spoken line per reply, and a reply is
   * one prompt turn; the two spellings of "reply" were the defect. Coalescing cannot lose text: every
   * non-empty text part of the turn is in the result, and the only cut is the transport's ceiling, which
   * `deliverTurn` reports on the bubble's own record (`truncatedChars`, `sentencesDropped`).
   * </p>
   */
  const commitTurnBubble = (
    speech: string,
    stopReason: NativeAssistantStopReason,
  ): Readonly<{ text: string; bubble: NativeCompanionTurnBubble }> => {
    turnDelivered = true;
    // The sound is spent from the same ceiling: a bubble that is nothing but the interjection would spend the player's
    // whole glance on "欸。" and say none of what she actually said — and when `speech` carries only inline bracket tags,
    // prepending a sound would turn a direction-only reply into a bare interjection bubble after `stripInlineAudioTags`.
    const sound = isEmptyAfterDehydration(speech) ? null : reactionSound();
    const soundChars = sound === null ? 0 : sound.length + 1;
    const head =
      lengthBudget === null
        ? Object.freeze({ text: speech, truncatedChars: 0, sentencesDropped: 0 })
        : budgetedSpeechHead(speech, { maxChars: Math.max(1, lengthBudget.maxChars - soundChars) });
    const text = sound === null ? head.text : `${sound} ${head.text}`;
    const bubble = Object.freeze({
      chars: text.length,
      truncatedChars: head.truncatedChars,
      sentencesDropped: head.sentencesDropped,
    });
    dispatch(async () => await sinks.onFinalText(text, stopReason));
    return Object.freeze({ text, bubble });
  };

  const deliverToolSpeech = (rawText: string): NativeCompanionToolSpeechDelivery => {
    if (!turnUnit) return Object.freeze({ delivered: 0 as const, reason: TURN_WITHHELD.messageUnit });
    if (!opened || revoked || closed) return Object.freeze({ delivered: 0 as const, reason: TURN_WITHHELD.stopped });
    if (turnDelivered || turnParagraphs.length > 0) {
      return Object.freeze({ delivered: 0 as const, reason: TURN_WITHHELD.alreadyDelivered });
    }
    if (rawText.trim().length === 0) return Object.freeze({ delivered: 0 as const, reason: "blank_text" });
    const cleaned = readSafeTextValue(rawText, stripStageDirection, dropScaffolding);
    if (cleaned === null) {
      return Object.freeze({
        delivered: 0 as const,
        reason: presentIsEmpty(rawText) ? "empty_after_projection" : "undrawable_text",
      });
    }
    if (isSilenceOnly(cleaned)) {
      return Object.freeze({ delivered: 0 as const, reason: punctuationOnlyReason(cleaned.length) });
    }
    const committed = commitTurnBubble(cleaned, "toolUse");
    return Object.freeze({ delivered: 1 as const, text: committed.text, bubble: committed.bubble });
  };

  const rearmTurnDeliveryForSteer = (): void => {
    if (!turnUnit || !opened || revoked || closed) return;
    if (turnDelivered && turnParagraphs.length === 0) {
      turnDelivered = false;
      reactionReleased = false;
    }
  };

  const deliverTurn = (): NativeCompanionTurnDelivery => {
    // EACH WAY A TURN ENDS WITHOUT A BUBBLE HAS ITS OWN NAME, in the order the reasons outrank each other: a surface that
    // owes no turn bubble at all, then one that already spoke, then one that was stopped, then a turn with nothing to say.
    if (!turnUnit) return withheld(TURN_WITHHELD.messageUnit);
    if (turnDelivered) return withheld(TURN_WITHHELD.alreadyDelivered);
    if (revoked || closed) return withheld(TURN_WITHHELD.stopped);
    // A turn that said nothing has no bubble: the sound is a head on speech, never a line of its own. It has still ENDED,
    // and the answer says so.
    if (turnParagraphs.length === 0) return withheld(TURN_WITHHELD.nothingToSay);
    const committed = commitTurnBubble(turnParagraphs.join(" "), turnStopReason);
    return Object.freeze({ delivered: 1 as const, bubble: committed.bubble });
  };

  /**
   * How long the held first sentence may stay unspoken.
   *
   * A short remark lands sooner than the flat beat and a long one lands on it - it
   * never lands LATER. That asymmetry is the whole point of the mechanism: the
   * first piece exists to end the silence, so content-proportional typing time may
   * pull it forward but may not push it back. Measured on a six-second turn, an
   * unbounded version spoke at 5401 ms against the flat beat's 3011 ms, which made
   * pacing cost more silence than it removed.
   */
  const workingRemarkDelayMs = (sentence: string): number =>
    typing === null
      ? WORKING_REMARK_SILENCE_MS
      : Math.min(WORKING_REMARK_SILENCE_MS, typingDurationMs(present(sentence), typing));

  /**
   * Arms this turn's one working remark: holds the first completed sentence of
   * whatever message is streaming and releases it once its own typing time has
   * passed. A message that finishes sooner never arms anything, so an ordinary
   * reply is not cut in half by this.
   */
  const scheduleWorkingRemark = (): void => {
    if (!incrementalActive || workingRemarkReleased || remarkTimer !== undefined) return;
    if (pendingSentences.length === 0) return;
    remarkTimer = setTimeout(() => {
      remarkTimer = undefined;
      dispatch(async () => {
        if (revoked || closed || workingRemarkReleased || tracked === undefined) return;
        const first = pendingSentences.shift();
        if (first === undefined) return;
        if (presentIsEmpty(first)) {
          // Text the player cannot hear is not a remark, so it must not spend the
          // turn's one piece: wait for the next sentence instead.
          scheduleWorkingRemark();
          return;
        }
        workingRemarkReleased = true;
        trackedMessageSpoken = true;
        const piece = present(first);
        await emitReaction();
        for (const part of splitForBudget(piece)) await sinks.onIncrementalText!(part);
      });
    }, workingRemarkDelayMs(pendingSentences[0]!));
  };

  const emitPreviewTextDelta = (delta: string): void => {
    if (turnUnit && turnDelivered) return;
    // A `drop` surface releases only what no reasoning frame can still
    // claim, so the fragment may be shorter than the delta, or empty while a
    // marker is being spelled out. Under the message unit's incremental
    // activation every delta additionally feeds this message's accumulator;
    // each sentence completed in arrival order is dehydrated and emitted
    // immediately, so the surface can present finished dialogue before
    // message_end. The turn unit has no mid-turn piece at all: its text is
    // read from the message at `message_end`.
    const released = previewProjection === undefined ? delta : previewProjection.push(delta);
    if (released.length > 0) dispatch(async () => await sinks.onPreviewDelta(released));
    if (incrementalActive && !turnUnit) {
      // Each sentence that completes inside this delta joins the message's
      // held paragraph; the silence timer decides whether the first one has
      // been held long enough to be spoken as the turn's working remark.
      for (const sentence of incrementalAccumulator.push(delta)) pendingSentences.push(sentence);
      if (pendingSentences.length > 0) scheduleWorkingRemark();
    }
  };

  const recordTurnUnitMessageEnd = (finalMessage: AssistantMessage, stopReason: NativeAssistantStopReason): void => {
    if (turnDelivered) {
      reportMessageText(finalMessage, TURN_WITHHELD.alreadyDelivered);
      return;
    }
    const paragraph = readSafeAssistantText(finalMessage, stripStageDirection, dropScaffolding);
    if (paragraph === null) {
      reportMessageText(finalMessage, bubbleSuppressionFor(finalMessage));
      return;
    }
    if (isSilenceOnly(paragraph)) {
      reportMessageText(finalMessage, punctuationOnlyReason(paragraph.length));
      return;
    }
    reportMessageText(finalMessage, null);
    turnParagraphs.push(paragraph);
    turnStopReason = stopReason;
  };

  const clearRemarkTimer = (): void => {
    if (remarkTimer === undefined) return;
    clearTimeout(remarkTimer);
    remarkTimer = undefined;
  };

  const onEvent = (event: NativeCompanionContentEvent | AgentSessionEvent): void => {
    if (!opened || revoked || closed) return;
    if (event.type === "message_start") {
      // A Pi turn may contain one or more tool-use assistant messages before
      // its terminal natural-language response. Bind to exactly one active
      // assistant message at a time; a second start while one is unresolved is
      // foreign/malformed and cannot replace the tracked identity.
      if (tracked === undefined && isAssistantLifecycleMessage(event.message)) {
        tracked = event.message;
        trackedIdentity = identityOf(event.message);
        trackedTextContentIndexes = new Set<number>();
        // A new tracked message must not inherit a previous message's buffered
        // stream: each assistant message owns its own sentence accumulator.
        clearRemarkTimer();
        incrementalAccumulator = new IncrementalSpeechAccumulator();
        pendingSentences = [];
        trackedMessageSpoken = false;
        previewProjection?.reset();
      }
      return;
    }
    if (event.type === "message_update") {
      if (tracked === undefined) return;
      const assistantMessageEvent = event.assistantMessageEvent as Readonly<{
        type: string;
        contentIndex?: unknown;
        delta?: unknown;
        partial?: unknown;
      }>;
      // Pi emits shallow snapshots. A provider response ID, when available,
      // must remain consistent; its absence does not invalidate the exact
      // assistant lifecycle already started by Pi for this prompt.
      const partial = isAssistantMessage(assistantMessageEvent.partial) ? assistantMessageEvent.partial : undefined;
      if (partial === undefined) return;
      const partialIdentity = identityOf(partial);
      if (trackedIdentity === undefined) {
        trackedIdentity = partialIdentity;
      } else if (partialIdentity !== undefined && !matchesIdentity(partial, trackedIdentity)) {
        return;
      }
      if (
        assistantMessageEvent.type === "text_start" &&
        Number.isSafeInteger(assistantMessageEvent.contentIndex) &&
        (assistantMessageEvent.contentIndex as number) >= 0
      ) {
        trackedTextContentIndexes.add(assistantMessageEvent.contentIndex as number);
      }
      if (
        allowTextDeltas &&
        assistantMessageEvent.type === "text_delta" &&
        Number.isSafeInteger(assistantMessageEvent.contentIndex) &&
        trackedTextContentIndexes.has(assistantMessageEvent.contentIndex as number) &&
        typeof assistantMessageEvent.delta === "string" &&
        assistantMessageEvent.delta.length > 0
      ) {
        emitPreviewTextDelta(assistantMessageEvent.delta as string);
      }
      return;
    }
    if (event.type !== "message_end") return;
    const finalMessage = event.message;
    if (!isAssistantLifecycleMessage(finalMessage)) return;
    try {
      // Pi delivers `message_end` serially after the matching assistant
      // lifecycle. Provider metadata may be absent entirely, but when one was
      // observed it must still match; a contradictory ID is foreign output.
      if (tracked !== undefined && trackedIdentity !== undefined && !matchesIdentity(finalMessage, trackedIdentity)) {
        tracked = undefined;
        trackedIdentity = undefined;
        trackedTextContentIndexes = new Set<number>();
        clearRemarkTimer();
        incrementalAccumulator = new IncrementalSpeechAccumulator();
        pendingSentences = [];
        dispatch(async () => await sinks.onRejected("identity_mismatch"));
        return;
      }
      if (tracked !== undefined) {
        // Capture the exact accumulator before resetting the binding: message_end
        // must be able to flush the residual stream it never emitted as sentences.
        const messageAccumulator = incrementalAccumulator;
        const messageSentences = pendingSentences;
        const messageSpoken = trackedMessageSpoken;
        tracked = undefined;
        trackedIdentity = undefined;
        trackedTextContentIndexes = new Set<number>();
        clearRemarkTimer();
        incrementalAccumulator = new IncrementalSpeechAccumulator();
        pendingSentences = [];
        // Release the tail this message's last fragment boundary held back. A marker that never
        // completed turned out to be ordinary prose, so it is previewed with the rest; text inside a
        // frame that never closed stays dropped, because this stream saw it open. The turn's answer is
        // previewed only through its own commit, so its tail is not sent twice.
        const previewTail = previewProjection?.flush() ?? "";
        if (previewTail.length > 0 && finalMessage.stopReason !== "toolUse")
          dispatch(async () => await sinks.onPreviewDelta(previewTail));
        // A refusal or a cancellation ends the message wherever the surface's unit is: its text is not
        // the companion speaking, and the reason it is withheld is Pi's own classification.
        const stopReason = readStopReason(finalMessage.stopReason);
        if (stopReason === "aborted") {
          reportMessageText(finalMessage, "aborted");
          dispatch(async () => await sinks.onRejected("aborted"));
          return;
        }
        if (stopReason === "error") {
          // The refusal's cause is read here and nowhere else. Pi has already folded the
          // provider's status and body into `errorMessage`; only the class it supports
          // may cross, because that body is arbitrary bytes from an endpoint the player
          // chose.
          const providerFailureClass = classifyProviderFailure(finalMessage.errorMessage);
          reportMessageText(finalMessage, "provider_error");
          dispatch(async () => await sinks.onRejected("error", providerFailureClass));
          return;
        }
        if (turnUnit) {
          recordTurnUnitMessageEnd(finalMessage, stopReason);
          return;
        }
        // A tool-use assistant message is an intermediate agent-loop result, not the turn's answer:
        // it may be followed by a typed Game action and another assistant message, so it must never
        // terminalize this observer. Its text is the companion speaking while she works.
        //
        // MEASURED 2026-11-09 (round40 `multiday_routine`, 34 minutes): this branch released at most
        // ONE piece per turn, taken from the first sentence of the first such message. 41 of that
        // turn's 60 assistant text parts sat in tool-use messages and 2 of them reached presentation,
        // while 11 of the 19 that ended a turn did - a companion silent exactly while she works, and
        // silent about the day's outcome. Delivery is the rule: every message's text, in arrival
        // order, whether or not the message also asks for a tool. The surface still withholds
        // something here (a blank part, a beat it cannot draw, a lane with no mid-message channel),
        // and it names that through `onMessageText` instead of letting it read as silence.
        if (finalMessage.stopReason === "toolUse") {
          if (!incrementalActive) {
            // This lane's single-shot contract has nowhere to put a message that is not the answer.
            reportMessageText(finalMessage, "intermediate_message");
            return;
          }
          const paragraph = present([...messageSentences, messageAccumulator.flush()].join(""));
          if (presentIsEmpty(paragraph)) {
            // Nothing is left to present, and the message's parts are still accounted for exactly once: either the surface
            // withheld them (and names why) or they already left as this turn's working remark. Reporting nothing here put
            // a spoken part in no population at all, which the caller's delivery identity reads as a lost sentence.
            reportMessageText(finalMessage, messageSpoken ? null : suppressionReasonFor(finalMessage));
            return;
          }
          const pieces = splitForBudget(paragraph);
          reportMessageText(finalMessage, null);
          dispatch(async () => {
            await emitReaction();
            for (const piece of pieces) await sinks.onIncrementalText!(piece);
          });
          return;
        }
        if (incrementalActive) {
          // One finished reply is one paragraph. Emitting each held sentence
          // separately put four bubbles in front of the player inside the same
          // instant, which reads as a stutter rather than as speech; the only
          // piece allowed to leave early is the working remark above. Joining the
          // raw units before dehydrating keeps the space between two English
          // sentences, which per-unit dehydration would trim off.
          const paragraph = present([...messageSentences, messageAccumulator.flush()].join(""));
          if (presentIsEmpty(paragraph)) {
            reportMessageText(finalMessage, messageSpoken ? null : suppressionReasonFor(finalMessage));
            return;
          }
          const pieces = splitForBudget(paragraph);
          reportMessageText(finalMessage, null);
          dispatch(async () => {
            await emitReaction();
            for (const piece of pieces.slice(0, -1)) await sinks.onIncrementalText!(piece);
            await sinks.onFinalText(pieces[pieces.length - 1]!, stopReason);
          });
          return;
        }
        const text = readSafeAssistantText(finalMessage, stripStageDirection, dropScaffolding);
        if (text === null) {
          // The rejection below is this lane's name for an unreadable reply; a per-message reason here
          // would spell the same fact twice.
          const hasText = finalMessage.content.some(isTextContent);
          const hasTool = finalMessage.content.some(
            (entry) => typeof entry === "object" && entry !== null && (entry as { type?: unknown }).type === "toolCall",
          );
          const reason = hasTool ? "tool_only" : hasText ? "unsupported_content" : "empty_text";
          dispatch(async () => await sinks.onRejected(reason));
          return;
        }
        reportMessageText(finalMessage, null);
        dispatch(async () => await sinks.onFinalText(text, stopReason));
      }
    } finally {
      sinks.onAssistantMessageAccounted?.(finalMessage);
    }
  };

  return Object.freeze({
    deliverToolSpeech,
    rearmTurnDeliveryForSteer,
    deliverTurn,
    openPreviews(): void {
      if (!opened || revoked || closed) return;
      previewsEnabled = true;
      allowTextDeltas = true;
    },
    open(): void {
      if (opened || revoked || closed) throw new Error("native_companion_content_observer_unavailable");
      opened = true;
      // Previews may have been requested just before this observer was opened
      // by an already-durable surface barrier; preserve that bounded intent.
      allowTextDeltas = previewsEnabled;
      unsubscribe = session.subscribe(onEvent as never);
    },
    revoke(): void {
      revoked = true;
      clearRemarkTimer();
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async close(): Promise<void> {
      if (closed) return await callbackTail;
      clearRemarkTimer();
      unsubscribe?.();
      unsubscribe = undefined;
      await callbackTail;
      closed = true;
    },
  });
}

/**
 * The exact text the durable Chat transcript holds for one Pi user message, or
 * `null` when the message is not the player's own line. Pi persists the prompt
 * the Host passed (`agent-session.js` `_prepareRun`), which is the store's own
 * player row text, so the comparison is exact.
 *
 * The pair of projections lives here, beside the row each one writes: a Pi
 * entry is compared against the transcript row it produced (`pi-session-variant-branch.internal.ts`)
 * and against the line a mount anchors the session with (`pi-session-greeting-anchor.internal.ts`),
 * and each comparison is exact only while every reader runs the one projection the row was written
 * from.
 */
export function chatTranscriptPlayerText(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return null;
  const value = message as { role?: unknown; content?: unknown };
  if (value.role !== "user") return null;
  if (typeof value.content === "string") return value.content.length === 0 ? null : value.content;
  if (!Array.isArray(value.content)) return null;
  const parts: string[] = [];
  for (const part of value.content) {
    if (typeof part !== "object" || part === null) continue;
    const entry = part as { type?: unknown; text?: unknown };
    if (entry.type === "text" && typeof entry.text === "string") parts.push(entry.text);
  }
  return parts.length === 0 ? null : parts.join("");
}

/**
 * The exact text the durable Chat transcript holds for one Pi assistant message,
 * or `null` when that message carries none this surface can persist.
 *
 * Exported because a same-position variant compares a Pi entry against the row
 * that entry produced (`pi-session-variant-branch.internal.ts`), and that
 * comparison is exact only while both sides run this one projection: the row's
 * text is the value this function returned when the entry was committed.
 */
export function chatTranscriptAssistantText(message: unknown): string | null {
  if (!isAssistantLifecycleMessage(message)) return null;
  const flags = presentationFlags(CHAT_TRANSCRIPT_STAGE_DIRECTION, CHAT_TRANSCRIPT_SCAFFOLDING);
  return readSafeAssistantText(message, flags.stripStageDirection, flags.dropScaffolding);
}

/** The two named presentation choices as the booleans `readSafeAssistantText` takes. */
function presentationFlags(
  stageDirection: StageDirectionPresentation,
  scaffolding: ScaffoldingPresentation,
): Readonly<{ stripStageDirection: boolean; dropScaffolding: boolean }> {
  return { stripStageDirection: stageDirection === "strip", dropScaffolding: scaffolding === "drop" };
}

function readSafeTextValue(rawText: string, stripStageDirection: boolean, dropScaffolding: boolean): string | null {
  const joined = rawText.trim().normalize("NFC");
  // A `strip` surface cannot draw a `*...*` beat, so its scaffolding is
  // removed here and a pure-beat reply is rejected below. A `keep` surface (the
  // Chat transcript) receives the model's exact text: its renderer draws the
  // beat, and the only thing the row drops is model scaffolding, never a beat
  // and never ordinary prose.
  const value = stripStageDirection
    ? dehydrateCompanionSpeech(joined)
    : dropScaffolding
      ? removeModelScaffolding(joined)
      : joined;
  if (
    value.length === 0 ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value) ||
    Buffer.byteLength(value, "utf8") > MAX_NATIVE_COMPANION_TEXT_UTF8_BYTES
  )
    return null;
  return value;
}

function readSafeAssistantText(
  message: AssistantMessage,
  stripStageDirection: boolean,
  dropScaffolding: boolean,
): string | null {
  return readSafeTextValue(
    message.content
      .filter(isTextContent)
      .map((entry) => entry.text)
      .join(""),
    stripStageDirection,
    dropScaffolding,
  );
}

/**
 * Three facts about one Pi assistant message, for the layer that owns the TURN rather than its presentation.
 *
 * <p>
 * The projection below decides what a surface may read; this only reports what Pi's own record says, so the turn loop
 * can tell a turn from a message that carried nothing at all. Every reading comes from the predicates the projection
 * itself uses - `isTextContent`, the `toolCall` content type, and Pi's declared `stopReason` - so a message cannot be
 * "empty" here and "spoken" there.
 * </p>
 *
 * @returns `undefined` for anything that is not an assistant lifecycle message (a user or tool-result message is not
 * this turn's answer).
 */
function isThinkingContent(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const part = entry as { type?: unknown; thinking?: unknown; redacted?: unknown };
  if (part.type !== "thinking") return false;
  if (part.redacted === true) return true;
  return typeof part.thinking === "string" && part.thinking.trim().length > 0;
}

export function readAssistantMessageFacts(message: unknown):
  | Readonly<{
      hasText: boolean;
      hasToolCall: boolean;
      hasThinking: boolean;
      outputTokens: number | undefined;
      reasoningTokens: number | undefined;
      stopReason: NativeAssistantStopReason;
      failed: boolean;
      textParts: number;
      id: string | null;
    }>
  | undefined {
  if (!isAssistantLifecycleMessage(message)) return undefined;
  // One spelling of "text part" for both readers: a content entry of type text, blank ones included. A
  // blank part is what `blank_text` names, and it is the population the delivery accounting counts.
  const textParts = message.content.filter(isTextContent).length;
  const hasText = message.content.some((entry) => isTextContent(entry) && entry.text.trim().length > 0);
  const hasToolCall = message.content.some(
    (entry) => typeof entry === "object" && entry !== null && (entry as { type?: unknown }).type === "toolCall",
  );
  const outputTokens =
    typeof message.usage?.output === "number" && Number.isFinite(message.usage.output)
      ? message.usage.output
      : undefined;
  const reasoningTokens =
    typeof message.usage?.reasoning === "number" && Number.isFinite(message.usage.reasoning)
      ? message.usage.reasoning
      : undefined;
  const hasThinking = message.content.some(isThinkingContent) || (reasoningTokens !== undefined && reasoningTokens > 0);
  const stopReason = readStopReason(message.stopReason);
  // Pi's own classification of the message it ended on. `error` is a provider refusal (which has its own retry policy
  // and its own recorded class); `aborted` is a cancellation, which is the player's or Magic Context's decision.
  const failed = message.stopReason === "error" || message.stopReason === "aborted";
  // The message's own identity, when Pi minted one, so a delivery record can name which messages a bubble rolled up.
  const id = typeof message.id === "string" && message.id.length > 0 ? message.id : null;
  return Object.freeze({
    hasText,
    hasToolCall,
    hasThinking,
    outputTokens,
    reasoningTokens,
    stopReason,
    failed,
    textParts,
    id,
  });
}

function readStopReason(value: unknown): NativeAssistantStopReason {
  switch (value) {
    case "pending":
    case "stop":
    case "length":
    case "toolUse":
    case "error":
    case "aborted":
    case "deferred":
      return value;
    default:
      return "stop";
  }
}

function isAssistantLifecycleMessage(value: unknown): value is AssistantMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { role?: unknown }).role === "assistant" &&
    Array.isArray((value as { content?: unknown }).content) &&
    ((value as { id?: unknown }).id === undefined || typeof (value as { id?: unknown }).id === "string") &&
    ((value as { responseId?: unknown }).responseId === undefined ||
      typeof (value as { responseId?: unknown }).responseId === "string")
  );
}

function isAssistantMessage(value: unknown): value is AssistantMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { role?: unknown }).role === "assistant" &&
    ((value as { id?: unknown }).id === undefined || typeof (value as { id?: unknown }).id === "string") &&
    ((value as { responseId?: unknown }).responseId === undefined ||
      typeof (value as { responseId?: unknown }).responseId === "string") &&
    Array.isArray((value as { content?: unknown }).content) &&
    ((value as { stopReason?: unknown }).stopReason === undefined ||
      typeof (value as { stopReason?: unknown }).stopReason === "string")
  );
}

function identityOf(message: AssistantMessage): Readonly<{ kind: "id" | "responseId"; value: string }> | undefined {
  if (typeof message.id === "string" && message.id.length > 0) return Object.freeze({ kind: "id", value: message.id });
  if (typeof message.responseId === "string" && message.responseId.length > 0)
    return Object.freeze({ kind: "responseId", value: message.responseId });
  return undefined;
}

function matchesIdentity(
  message: AssistantMessage,
  identity: Readonly<{ kind: "id" | "responseId"; value: string }>,
): boolean {
  return identity.kind === "id" ? message.id === identity.value : message.responseId === identity.value;
}

function isTextContent(value: unknown): value is Readonly<{ type: "text"; text: string }> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { type?: unknown }).type === "text" &&
    typeof (value as { text?: unknown }).text === "string"
  );
}
