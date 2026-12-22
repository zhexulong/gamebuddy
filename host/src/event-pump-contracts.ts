/**
 * Shared leaf contracts between `event-pump.ts`, `fact-brief.ts`, and `model-field-budget.ts`.
 *
 * Isolates these types, bounds, and predicate helpers in a zero-upstream leaf module so the event pump,
 * brief formatter, and field-budget table form a strict DAG without circular imports.
 */

import type { FactKind } from "./games/stardew/bridge/protocol.js";
import { lobbyChatInputText } from "./lobby-line-anchor.js";

const WORLD_FACT_SOURCE_LABEL = /^[a-z][a-z0-9_-]{0,63}$/u;

/** The one spelling of the source label rule the pump applies to every admitted fact. */
export function isWorldFactSourceLabel(value: unknown): value is string {
  return typeof value === "string" && WORLD_FACT_SOURCE_LABEL.test(value);
}

export type WorldFact = Readonly<{
  /** Adapter-owned source label, or Host's explicitly non-world transport label. */
  source: string;
  kind: FactKind;
  eventId?: string;
  occurredAtMs?: number;
  correlationId: string;
  revision: number;
  executionId?: string;
  requestId?: string;
  sourceEventId?: string;
  observedTick?: number;
  gameTime?: string | null;
  payload: Readonly<Record<string, unknown>>;
  /** Bounded model-facing context; the authoritative payload stays Host-owned. */
  contextProjection?: Readonly<Record<string, unknown>>;
  /**
   * Mod-owned semantic identity of a world_fact (day_started, time_milestone,
   * …). The Host keeps it only as an opaque label for bounded sensory
   * presentation leases; it never interprets the payload.
   */
  semanticKind?: string;
}>;

export type PlayerInput = Readonly<{
  source: "player_text" | "voice_final";
  inputId: string;
  eventId?: string;
  text: string;
  locale: string;
  timestampMs: number;
}>;

export type DeliveryDisposition = "steer" | "follow_up" | "hold";

/**
 * The semantic kind of the pump's own backlog fact: not what the world did, but what is waiting to be read.
 *
 * <p>
 * A KIND OF ITS OWN, rather than a sentence inside a settlement, because the statement is about the HOST's ledger: `held: N`
 * and the families of the facts nobody carried. It is classified `decision` (`PUMP_OWNED_WAKE_KINDS`) and it is the ONE
 * thing this pump may raise after a silence - it is what makes her look, and what she then reads is the facts themselves.
 * </p>
 */
export const CARRIED_BACKLOG_SEMANTIC_KIND = "carried_backlog";

/**
 * The semantic kind of the pump's own free-time fact: nothing is pending, so a stretch of the day is hers.
 *
 * <p>
 * IT STATES THE ABSENCE AND NOT AN INSTRUCTION. What it says is the one thing no other fact can: the world has stopped
 * talking, her body is free, nobody has asked her anything - so the next thing that happens may be her own choice. Whether
 * that becomes a walk, a chair, a fish or nothing at all is hers to decide, and a turn opened on this fact may deliver no
 * text at all (`silent_terminator:due`). The line the model reads is composed in `fact-brief.ts`; the payload carries only
 * the readings (clock, quiet stretch, gap) so a run can count when it fired.
 * </p>
 */
export const IDLE_INTENTION_SEMANTIC_KIND = "idle_intention";

export const IDLE_INTENTION_WINDOW = Object.freeze({ earliest: 600, latest: 2_200 });

export const IDLE_INTENTION_DEFERRALS = Object.freeze({
  noReading: "no_reading",
  actorBusy: "actor_busy",
  nightWindow: "night_window",
  playerWaiting: "player_waiting",
  bodyBusy: "body_busy",
  planRunning: "plan_running",
  factsPending: "facts_pending",
  quietMode: "quiet_mode",
  alreadyAsked: "already_asked",
} as const);

export type IdleIntentionDeferral = (typeof IDLE_INTENTION_DEFERRALS)[keyof typeof IDLE_INTENTION_DEFERRALS];

export const PARTNER_PRESENCE_EDGE_SEMANTIC_KIND = "partner_presence_edge";
export const PARTNER_PRESENCE_PING_SEMANTIC_KIND = "partner_presence_changed";

const HIGH_SALIENCE_EDGE_KINDS: ReadonlySet<string> = new Set([
  "exertion",
  "low_stamina",
  "stamina",
  "gift",
  "gift_received",
  "curfew",
  "danger",
]);

const HIGH_SALIENCE_SEMANTIC_KINDS: ReadonlySet<string> = new Set([
  "night_ended_pass_out",
  "gift_received",
  "companion_gift",
  "reunion",
  "reunion_greeting",
]);

export function isHighSalienceEdgeKind(edgeKind: string): boolean {
  return HIGH_SALIENCE_EDGE_KINDS.has(edgeKind);
}

/**
 * Returns true when a world batch carries a high-salience moment with zero silence tolerance
 * (exhausted return, gift received, pass-out/curfew/danger, or >= 3 game-day reunion),
 * regardless of the player's proactiveness dial.
 */
export function isHighSalienceTurnFacts(facts: readonly WorldFact[]): boolean {
  for (const fact of facts) {
    if (fact.semanticKind !== undefined && HIGH_SALIENCE_SEMANTIC_KINDS.has(fact.semanticKind)) return true;
    const payload = fact.payload;
    if (
      payload.lowStamina === true ||
      payload.exhausted === true ||
      payload.giftReceived === true ||
      payload.curfew === true ||
      payload.danger === true ||
      payload.reunion === true
    ) {
      return true;
    }
    const absentDays = typeof payload.daysAbsent === "number" ? payload.daysAbsent : 0;
    if (
      absentDays >= 3 &&
      (fact.semanticKind === "companion_arrival" ||
        fact.semanticKind === "day_started" ||
        fact.semanticKind === "reunion")
    ) {
      return true;
    }
    if (fact.semanticKind === PARTNER_PRESENCE_EDGE_SEMANTIC_KIND && Array.isArray(payload.edgeKinds)) {
      if (payload.edgeKinds.some((kind) => typeof kind === "string" && isHighSalienceEdgeKind(kind))) return true;
    }
  }
  return false;
}

/**
 * One delivered turn cadence (`round45` measured 42,324 ms across 62 turns).
 *
 * policy-anchor: empirical p50 turn cadence from round45 measurement
 */
export const MEASURED_TURN_CADENCE_MS = 42_324;

export const HOST_MINTED_FACT_SOURCE = "host_game_session";

export function buildIdleIntentionReading<Deferral extends string>(
  quietMs: number,
  gapMs: number,
  deferred: Deferral | undefined,
  asked: number,
): Readonly<{
  quietMs: number;
  gapMs: number;
  dueInMs: number | undefined;
  deferred: Deferral | undefined;
  asked: number;
}> {
  return Object.freeze({
    quietMs,
    gapMs,
    dueInMs: deferred === undefined ? Math.max(0, gapMs - quietMs) : undefined,
    deferred,
    asked,
  });
}

export function createIdleIntentionFact(input: {
  eventId: string;
  revision: number;
  occurredAtMs: number;
  timeOfDay: number;
  quietMs: number;
  gapMs: number;
  asked: number;
  worldDelta: string;
  worldDriveCue: string;
}): WorldFact {
  return Object.freeze({
    source: HOST_MINTED_FACT_SOURCE,
    kind: "world_fact" as const,
    eventId: input.eventId,
    sourceEventId: input.eventId,
    correlationId: input.eventId,
    revision: input.revision,
    occurredAtMs: input.occurredAtMs,
    semanticKind: IDLE_INTENTION_SEMANTIC_KIND,
    payload: Object.freeze({
      kind: IDLE_INTENTION_SEMANTIC_KIND,
      timeOfDay: input.timeOfDay,
      quietMs: input.quietMs,
      gapMs: input.gapMs,
      asked: input.asked,
      worldDelta: input.worldDelta,
      worldDriveCue: input.worldDriveCue,
    }),
  });
}

/**
 * The Mod's own name for the fact that says "a card rule would act now".
 *
 * <p>
 * Its producer is the Mod's 5 Hz scan (`ModEntry.AdvanceBehaviourHooks`), which publishes AT MOST ONE candidate per
 * debounce window and never executes anything itself: the Host issues the action through the ordinary request path, so
 * the ledger and receipt a conversation can see stay the Host's.
 * </p>
 */
export const HOOK_CANDIDATE_SEMANTIC_KIND = "hook_candidate";

export const HISTORIAN_CHUNK_FALLBACK_TOKENS = 22_879;

/**
 * Share of one fold chunk a single delivered batch may occupy.
 *
 * Below a half on purpose: at half, a fold pass spends its entire budget on one delivery and the protected
 * tail cannot shrink at all. A third leaves room for two more batches per pass.
 */
export const FACT_BATCH_SHARE_OF_CHUNK = 0.32;

/**
 * Mean characters per token measured on real fact batches.
 *
 * 4 (the usual English approximation) is wrong for this product by a factor of 1.5, which is exactly how
 * 60,000 characters came to be believed a 15k-token batch. Measured 2.47-2.76 across 22 batches from
 * `2026-10-31T19-26-54`; the low end is used in the derivation so the bound errs small.
 */
export const FACT_BATCH_CHARS_PER_TOKEN_MIN = 2.47;

/**
 * Size one batch against the chunk that consumes it.
 *
 * @param foldChunkTokens Tokens one fold pass can absorb; Magic Context's `deriveHistorianChunkTokens` is the
 * authority for this when it is reachable.
 * @returns The character bound for one delivery.
 */
export function deriveMaxBatchBytes(foldChunkTokens: number): number {
  const usable =
    Number.isFinite(foldChunkTokens) && foldChunkTokens > 0 ? foldChunkTokens : HISTORIAN_CHUNK_FALLBACK_TOKENS;
  return Math.floor(usable * FACT_BATCH_SHARE_OF_CHUNK * FACT_BATCH_CHARS_PER_TOKEN_MIN);
}

/**
 * How many characters one delivered batch may serialize to.
 *
 * THE BOUND IS DERIVED, NOT CHOSEN. `deriveMaxBatchBytes` applies the same shape Magic Context uses for its
 * own budgets (`derive-budgets.ts`: a percentage of the consumer's context, clamped): a share of the fold
 * chunk, converted at the measured characters-per-token ratio.
 */
export const MAX_BATCH_BYTES = deriveMaxBatchBytes(HISTORIAN_CHUNK_FALLBACK_TOKENS);

/**
 * The fields by which a fact's PRODUCER declares that the world is waiting on it, declared once, in the producer's own
 * spelling.
 */
export const HELD_WORLD_DECLARATIONS = Object.freeze(["isQuestion", "blocksTimePass"] as const);

export type HeldWorldDeclaration = (typeof HELD_WORLD_DECLARATIONS)[number];

/**
 * Which held-world declarations this fact affirmatively carries (`=== true`).
 */
export function heldWorldOf(fact: WorldFact): readonly HeldWorldDeclaration[] {
  if (fact.kind !== "world_fact") return [];
  return HELD_WORLD_DECLARATIONS.filter((declaration) => fact.payload?.[declaration] === true);
}

const CHAT_SPEAKER_NOT_MEASURED = "not_measured";
const LOBBY_LINE_KIND = "multiplayer_chat";
const LOBBY_LINE_BREAK_RUN = /\s+/gu;

export function playerInputFromLobbyLine(fact: WorldFact, timestampMs: number): PlayerInput | null {
  if (fact.kind !== "world_fact" || fact.semanticKind !== LOBBY_LINE_KIND) return null;
  const rawText =
    typeof fact.payload.text === "string" ? fact.payload.text.replace(LOBBY_LINE_BREAK_RUN, " ").trim() : "";
  if (rawText.length === 0) return null;
  const named =
    typeof fact.payload.speaker === "string" &&
    fact.payload.speaker !== "" &&
    fact.payload.speaker !== CHAT_SPEAKER_NOT_MEASURED
      ? fact.payload.speaker
      : null;
  const idSource = fact.eventId ?? fact.sourceEventId ?? fact.correlationId;
  const inputId = idSource.replace(/[^A-Za-z0-9_-]/gu, "-").slice(0, 128);
  if (inputId.length === 0) return null;
  return Object.freeze({
    source: "player_text" as const,
    inputId,
    eventId: inputId,
    text: lobbyChatInputText(named, rawText, fact.payload),
    locale: "zh-CN",
    timestampMs,
  });
}

export function withoutWorldStateBlock(text: string): string {
  return text.replace(/<world-state>\n?[\s\S]*?<\/world-state>\n?/gu, "").trimEnd();
}
