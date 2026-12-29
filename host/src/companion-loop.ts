import { createProviderEventRelay, type ProviderEventObserver } from "./provider-event-relay.js";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { assertNever } from "./assert-never.js";
import { createCompanionActivityIndicator } from "./companion-activity.js";
import { GAME_DELIVERY_PACING } from "./companion-delivery-pacing.js";
import type { CompanionLiveSourceEvidenceSink } from "./companion-live-source-attestation.js";
import { type CompanionTurnSpeechResult, STARDEW_SAY_TOOL_NAME } from "./companion-speech-tool.js";
import { isRefusedTurnEvent } from "./companion-turn-refusal.js";
import { isHighSalienceTurnFacts } from "./event-pump-contracts.js";
import {
  CompanionEventPump,
  type CompanionTurnOutcome,
  type DeliveryDisposition,
  type PendingBatch,
  TURN_OPENING,
  type TurnOpening,
  turnAccountLine,
  turnProductionOf,
} from "./event-pump.js";
import type { TurnRecallContext } from "./fact-brief.js";
import { isSilentEndingToolName } from "./action-policy/action-policy.js";
import {
  EXPRESSION_ONLY_TOOL_NAMES,
  type ExpressionTurnGate,
  openExpressionTurnGateAfterAnswer,
  resetExpressionTurnGate,
} from "./expression-turn-gate.js";
import {
  attachNativeCompanionContent,
  NATIVE_BUBBLE_DELIVERY_UNIT,
  NATIVE_BUBBLE_SCAFFOLDING,
  NATIVE_BUBBLE_STAGE_DIRECTION,
  type NativeCompanionContentObserver,
  type NativeCompanionPartSuppression,
  type NativeCompanionTurnBubble,
  readAssistantMessageFacts,
  type TurnWithheldReason,
} from "./native-companion-content.js";
import { RUN_SPAN_NAMES, type RunTrace, type RunTraceSpanHandle } from "./run-trace.js";

export type NativeGameCompanionContent = Readonly<{
  /**
   * The turn this text belongs to: the pump's own per-batch identity (`PendingBatch.batchId`).
   *
   * <p>
   * THE FIELD IS NAMED FOR THE WIRE, NOT FOR ITS AUTHORITY. The Game presentation protocol carries it under this name
   * (`companion-presentation-protocol.ts`), and `GameTurnLineageTracker` binds the presentation lineage to exactly this
   * value - the turn's own id, minted once per batch, so two turns can never present under one identity and no turn can
   * present under another's. What it is NOT is a token minted out of a fact: a fact's identity said nothing about whether
   * the player's surface could show a reply, and the answer it gave was silence.
   * </p>
   */
  sourceEventId: string;
  text: string;
}>;

/**
 * The name a line swallowed by an expression-only call is accounted under, carrying the opener that allowed it.
 *
 * <p>
 * `silent_terminator:<opener>` is the count a reader watches for the one thing this rule must never do: a turn the PLAYER
 * opened is owed an answer, so a `player_input` turn whose text was swallowed would be named here - and the account's
 * delivery-loss braces (`noteDelivery`) print it beside every other reason a bubble never arrived.
 * </p>
 */
export const SILENT_TERMINATOR = "silent_terminator" as const;

export type SilentTerminatorSuppression = `${typeof SILENT_TERMINATOR}:${TurnOpening}`;

/** One spelling for the counter, the withheld reason and any reader that has to name the same swallow. */
export function silentTerminatorReason(opener: TurnOpening): SilentTerminatorSuppression {
  return `${SILENT_TERMINATOR}:${opener}`;
}

/**
 * The name a turn is accounted under when this composition installed no Game presenter at all.
 *
 * <p>
 * A PRODUCTION Game composition installs one before ingress opens (`attachNativeGameContentPresenter`), so this is the
 * reduced-adapter case: the loop saw the text and there was nowhere to hand it. It is declared here rather than in the
 * projection's own enum because the projection can never produce it - it is absent precisely when there is no projection.
 * </p>
 */
export const NO_NATIVE_PRESENTER = "no_native_presenter" as const;

export type NoNativePresenter = typeof NO_NATIVE_PRESENTER;

export type CompanionTurnPartSuppression =
  | NativeCompanionPartSuppression
  | NoNativePresenter
  | SilentTerminatorSuppression;

/**
 * Every name a turn's bubble can be withheld under, as this loop can see them: the projection's closed list plus the two
 * causes only this layer knows - no presenter installed at all, and a line the expression terminator swallowed.
 */
export type CompanionTurnWithheldReason = TurnWithheldReason | NoNativePresenter | SilentTerminatorSuppression;

/**
 * What one turn's bubble did, as this loop answers it: the bubble it handed over, or the named reason there was none.
 *
 * <p>
 * THE TURN ENDS EITHER WAY. `delivered: 0` is not "nothing happened, keep waiting" - it is the turn's answer, and the
 * reason is what a caller switches on to say why the player saw no bubble. The projection's `deliverTurn` answers the same
 * shape for the turns it covers; this type adds the cause it cannot see.
 * </p>
 */
export type CompanionTurnDelivery = Readonly<
  { delivered: 1; bubble: NativeCompanionTurnBubble } | { delivered: 0; reason: CompanionTurnWithheldReason }
>;

/**
 * The ending of a turn whose assistant message carried neither text nor a tool call.
 *
 * <p>
 * It is a terminal code, not an error class: `HostService` bounds how many of them one prompt may end with and then ends
 * the run by this name, so a stalled run cannot be reported as a companion that is still thinking.
 * </p>
 */
export const PROVIDER_EMPTY_COMPLETION = "provider_empty_completion" as const;

export const PROVIDER_THINKING_ONLY_NO_ANSWER = "provider_thinking_only_no_answer" as const;

export const THINKING_ONLY_NO_ANSWER = "THINKING_ONLY_NO_ANSWER" as const;

/** Whether one rejected turn ended because the provider answered with nothing. */
export function isProviderEmptyCompletion(error: unknown): boolean {
  return error instanceof Error && error.message === PROVIDER_EMPTY_COMPLETION;
}

/** Whether one rejected turn ended because hidden thinking consumed the turn without text or tool calls. */
export function isProviderThinkingOnlyNoAnswer(error: unknown): boolean {
  return error instanceof Error && (error as Error & { cause?: unknown }).cause === PROVIDER_THINKING_ONLY_NO_ANSWER;
}

type ThinkingObservation = {
  producedThinking: boolean;
  lastOutputTokens: number | undefined;
  lastReasoningTokens: number | undefined;
  lastStopReason: string | undefined;
};

function createThinkingObservation(): ThinkingObservation {
  return {
    producedThinking: false,
    lastOutputTokens: undefined,
    lastReasoningTokens: undefined,
    lastStopReason: undefined,
  };
}

function recordThinkingObservation(
  state: ThinkingObservation,
  facts: NonNullable<ReturnType<typeof readAssistantMessageFacts>>,
): void {
  if (facts.hasThinking) state.producedThinking = true;
  if (facts.outputTokens !== undefined) state.lastOutputTokens = facts.outputTokens;
  if (facts.reasoningTokens !== undefined) state.lastReasoningTokens = facts.reasoningTokens;
  state.lastStopReason = facts.stopReason;
}

function settleHighSalienceExpressionGate(
  highSalience: boolean,
  toolName: string,
  gate: ExpressionTurnGate | undefined,
): void {
  if (highSalience && !isSilentEndingToolName(toolName) && gate !== undefined) {
    openExpressionTurnGateAfterAnswer(gate);
  }
}

function throwUnansweredTurnError(
  batchId: string,
  opener: TurnOpening | undefined,
  thinking: ThinkingObservation,
): never {
  if (thinking.producedThinking && (thinking.lastOutputTokens === undefined || thinking.lastOutputTokens > 0)) {
    process.stderr.write(
      `${THINKING_ONLY_NO_ANSWER} ${JSON.stringify({
        batchId,
        opener: opener ?? null,
        stopReason: thinking.lastStopReason ?? null,
        outputTokens: thinking.lastOutputTokens ?? null,
        reasoningTokens: thinking.lastReasoningTokens ?? null,
      })}\n`,
    );
    throw new Error(PROVIDER_EMPTY_COMPLETION, { cause: PROVIDER_THINKING_ONLY_NO_ANSWER });
  }
  throw new Error(PROVIDER_EMPTY_COMPLETION);
}

export type NativeGameContentPresenter = (content: NativeGameCompanionContent) => Promise<void>;

export interface CompanionTurnObserver {
  /**
   * Runs only around an actual Pi-consumed batch, and opens that turn's presentation lineage.
   *
   * <p>
   * `batchId` is the pump's own per-turn identity, and it is the ONLY thing the lineage is bound to: every turn that Pi
   * consumed may present, and a turn that never was consumed cannot present under a neighbour's id. A turn's CAUSE
   * (`sourceEventId` in the live-evidence records) is a different fact and is not asked for here - it is attested where it
   * is read, not used to decide whether the player may see an answer.
   * </p>
   */
  beginPlayerBatch(batchId: string): void;
  endBatch(batchId: string | undefined): void;
  /**
   * Receives final ordinary assistant content only for the currently Pi-consumed
   * player batch. This callback owns surface admission; it is never invoked for
   * tool calls, world-only batches, aborted/error turns, or after STOP revoke.
   */
  presentNativeAssistantContent?(content: NativeGameCompanionContent): Promise<void>;
}

/** Completion is session-authoritative only after Pi itself reports idle. */
export type CompanionPiSession = Pick<AgentSession, "sendUserMessage"> &
  Partial<Pick<AgentSession, "abort" | "clearQueue" | "waitForIdle" | "subscribe" | "isStreaming">>;

/**
 * The Game surface's per-turn authored-context binding.
 *
 * The keyword-gated entries of the companion's own world book are selected from the
 * text the companion is handed for exactly ONE delivered turn, and released when that
 * turn settles, so no later turn can inherit an earlier turn's selection. The Game
 * runtime supplies this port only when a reviewed world book was actually published;
 * a surface without one never selects anything.
 */
export type CompanionTurnVolatileContext = Readonly<{
  bind(turnId: string, deliveredBatch: string): void;
  clear(turnId: string): void;
}>;

/**
 * The Game surface's per-turn model reload.
 *
 * A player can change provider, model or thinking level while the game is running, and the Chat
 * surface answers that by re-reading the selection before every prompt. The Game has no prompt
 * loop of its own - its turns are delivered by this loop - so this is where the same read happens:
 * immediately before a batch is handed to Pi, and nowhere else. A session whose selection is
 * unchanged is left untouched, so an idle game reads two small files per turn instead of rewriting
 * Pi's provider entry.
 */
export type CompanionTurnModelReload = () => Promise<void>;

export const DEFAULT_PROVIDER_IDLE_TIMEOUT_MS = 90_000;
const DEFAULT_ABORT_SETTLE_GRACE_MS = 2_000;

export type CompanionLoopTimeoutOptions = Readonly<{
  providerIdleTimeoutMs?: number;
  abortSettleGraceMs?: number;
}>;

type ProviderIdleWatchdog = Readonly<{
  noteProviderActivity: () => void;
  noteSessionEvent: (eventType: string) => void;
  dispose: () => void;
}>;

function createProviderIdleWatchdog(
  idleTimeoutMs: number,
  abortGraceMs: number,
  onTimeout: () => void,
  onForceSettle: () => void,
): ProviderIdleWatchdog {
  let disposed = false;
  let activeTools = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const clearIdle = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const arm = (): void => {
    clearIdle();
    if (disposed || activeTools > 0 || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (disposed || activeTools > 0) return;
      onTimeout();
      if (!disposed) {
        graceTimer = setTimeout(
          () => {
            graceTimer = undefined;
            if (!disposed) onForceSettle();
          },
          Math.max(10, abortGraceMs),
        );
      }
    }, idleTimeoutMs);
  };

  return {
    noteProviderActivity: () => arm(),
    noteSessionEvent: (eventType: string) => {
      if (eventType === "tool_execution_start") {
        activeTools += 1;
        clearIdle();
      } else if (eventType === "tool_execution_end") {
        activeTools = Math.max(0, activeTools - 1);
        if (activeTools === 0) arm();
      } else if (eventType !== "agent_settled") {
        arm();
      }
    },
    dispose: () => {
      disposed = true;
      clearIdle();
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
    },
  };
}

/**
 * Thin Host orchestration: a labelled batch becomes one explicitly classified Pi turn.
 * It intentionally has no goals, planner state, or game-success inference.
 */
export class CompanionLoop {
  readonly #pump = new CompanionEventPump();
  /**
   * What the player could be shown she is doing, derived from what this loop already knows (`companion-activity.ts`).
   *
   * <p>
   * Presentation only: it carries no words, enters no prompt and never reaches Pi, so it cannot be spoken as dialogue
   * and cannot change what a turn decides. Every transition below reads a fact the loop already has - a batch became a
   * turn, Pi consumed it, her text arrived, a tool started or returned, the pump's own windows - so there is no second
   * copy of any of them to disagree.
   * </p>
   */
  readonly #activity = createCompanionActivityIndicator();
  #turnObserver: CompanionTurnObserver | undefined;
  #providerObserver: ProviderEventObserver | undefined;
  readonly #relayProviderEvent = createProviderEventRelay(() => this.#providerObserver);
  /**
   * The gate the mounted expression tools read, bound for exactly one turn at a time.
   *
   * <p>
   * It is attached by the composition that owns both sides (`createGameCompanionLoop`), and a loop without one can never
   * end a turn at a gesture - which is the closed default `expression-turn-gate.ts` declares.
   * </p>
   */
  #expressionTurnGate: ExpressionTurnGate | undefined;
  #turnRecallContextSink: ((context: TurnRecallContext) => void) | undefined;
  #onBatchDeliveredFacts: ((facts: readonly import("./event-pump-contracts.js").WorldFact[]) => void) | undefined;
  #onDayStartedBeforeTurn: ((args: Readonly<{ totalDays: number | null }>) => Promise<void>) | undefined;
  #activeOpener: TurnOpening | undefined;
  #activeTurnSpeech: ((rawText: string) => Promise<CompanionTurnSpeechResult>) | undefined;
  #steeredByPlayerThisTurn = false;
  #inFlight: Promise<CompanionTurnOutcome> | undefined;
  #cancelQueuedDelivery: (() => void) | undefined;
  #queuedPlayerDelivery = false;
  readonly #providerIdleTimeoutMs: number;
  readonly #abortSettleGraceMs: number;
  public constructor(
    private readonly session: CompanionPiSession,
    turnObserver?: CompanionTurnObserver,
    private readonly liveSourceEvidence?: CompanionLiveSourceEvidenceSink,
    private readonly voiceSink?: import("./voice.js").ChatVoiceSpeechPublisher,
    private readonly volatileContext?: CompanionTurnVolatileContext,
    private readonly reloadModelSelection?: CompanionTurnModelReload,
    /**
     * This run's span recorder, for the two steps of a turn that are not the model's own call.
     *
     * <p>
     * `delivery` is the batch reaching Pi - model reload, world-book bind, send, queue admission - and it is where a
     * message that landed 56 s after the previous answer sat unexplained (round62, 15:12:11 -> 15:13:07). `turn.tail`
     * is the turn's own ending after its last words. Neither is a model round trip, and before this the wall clock had
     * no record of either.
     * </p>
     */
    private readonly runTrace?: RunTrace,
    timeoutOptions?: CompanionLoopTimeoutOptions,
  ) {
    this.#providerIdleTimeoutMs = timeoutOptions?.providerIdleTimeoutMs ?? DEFAULT_PROVIDER_IDLE_TIMEOUT_MS;
    this.#abortSettleGraceMs = timeoutOptions?.abortSettleGraceMs ?? DEFAULT_ABORT_SETTLE_GRACE_MS;
    this.#turnObserver = turnObserver;
    const sessionWithAgent = this.session as {
      agent?: {
        finishTurn?: (turn: unknown, signal?: AbortSignal) => Promise<{ action?: string } | undefined>;
      };
    };
    if (sessionWithAgent.agent !== undefined) {
      const agent = sessionWithAgent.agent;
      const previousFinishTurn = agent.finishTurn?.bind(agent);
      agent.finishTurn = async (turn, signal) => {
        const decision = await previousFinishTurn?.(turn, signal);
        // Yield an autonomous/multi-tool turn cleanly at the turn boundary as soon as player input is queued
        // so the pump can immediately open a player turn of its own.
        if (this.#pump.hasPendingPlayerInput) return { action: "end" };
        return decision;
      };
    }
  }
  /** Private materializer wiring; the Host tracker is attached exactly once before ingress. */
  public attachTurnObserver(turnObserver: CompanionTurnObserver): void {
    if (this.#turnObserver !== undefined) throw new Error("companion_turn_observer_already_attached");
    this.#turnObserver = turnObserver;
  }

  public attachProviderObserver(observer: ProviderEventObserver | undefined): void {
    if (observer === undefined) return;
    if (this.#providerObserver !== undefined) throw new Error("companion_provider_observer_already_attached");
    this.#providerObserver = observer;
  }

  public attachTurnRecallContextSink(sink: (context: TurnRecallContext) => void): void {
    if (this.#turnRecallContextSink !== undefined) throw new Error("turn_recall_context_sink_already_attached");
    this.#turnRecallContextSink = sink;
  }

  /**
   * Adds the Host-owned native Game output hook without replacing turn lineage.
   * This is a composition-only seam: the presenter must be installed before
   * any ingress is accepted, so an actual Pi-consumed batch cannot race an
   * observerless Game turn.
   */
  public attachNativeGameContentPresenter(presenter: NativeGameContentPresenter): void {
    const observer = this.#turnObserver;
    if (observer === undefined || observer.presentNativeAssistantContent !== undefined)
      throw new Error("native_game_content_presenter_unavailable");
    this.#turnObserver = Object.freeze({
      ...observer,
      presentNativeAssistantContent: presenter,
    });
  }

  public get pump(): CompanionEventPump {
    return this.#pump;
  }

  /**
   * Adds the turn-scoped answer the mounted expression tools read, without giving them the turn.
   *
   * <p>
   * One direction only: this loop WRITES `worldOpened` for the turn it is delivering, and a tool only ever asks
   * `expressionResultEndsTurn`. The gate carries no batch, no text and no opener of its own - just whether the turn in
   * flight was opened by a fact - so a tool that reads it can decide one thing and learn nothing else about the turn.
   * </p>
   */
  public attachExpressionTurnGate(gate: ExpressionTurnGate): void {
    if (this.#expressionTurnGate !== undefined) throw new Error("expression_turn_gate_already_attached");
    this.#expressionTurnGate = gate;
  }

  /**
   * What the LAST turn that reached delivery answered: its bubble, or the name of what withheld it.
   *
   * <p>
   * `undefined` means the last turn never reached delivery at all - it was stopped, refused, unaccepted or never settled -
   * which is a different fact from "it reached delivery and produced no bubble". It is published because a caller (a run's
   * evidence, a preview harness, the acceptance gate) has to be able to read a turn's delivery as a value it can switch
   * on; a delivered turn whose bubble never arrived used to be visible only as `bubbles 0` in a stderr line.
   * </p>
   */
  #lastTurnDelivery: CompanionTurnDelivery | undefined;

  public get lastTurnDelivery(): CompanionTurnDelivery | undefined {
    return this.#lastTurnDelivery;
  }

  /** A player request is queued in the pump and waiting to open its own turn. */
  public get hasPendingPlayerInput(): boolean {
    return this.#pump.hasPendingPlayerInput;
  }

  /** A player request is accepted but has not yet emitted Pi's exact message_start. */
  public get hasQueuedPlayerDelivery(): boolean {
    return this.#queuedPlayerDelivery || this.#pump.hasPendingPlayerInput;
  }

  /**
   * STOP's synchronous caller seals ingress first. This then clears queued work,
   * requests exact Pi cancellation, and waits for the in-flight turn and Pi's
   * own idle barrier before it lets STOP become terminal.
   */
  public async abortAndClear(): Promise<void> {
    this.#pump.clear();
    // Production AgentSession always supplies the complete barrier. The
    // fallback is only for explicitly reduced deterministic test adapters;
    // neither branch can create live source evidence without `subscribe`.
    this.session.clearQueue?.();
    await this.session.abort?.();
    if (this.session.waitForIdle === undefined) {
      this.#cancelQueuedDelivery?.();
      return;
    }
    // After Pi acknowledges abort, a message that has not emitted its exact
    // user-message start was removed by clearQueue rather than consumed.
    this.#cancelQueuedDelivery?.();
    await this.#inFlight;
    await this.session.waitForIdle();
  }

  /**
   * Flush the pending batch. Resolves with how the delivered turn ended, or `undefined` when there was
   * nothing to deliver (or a delivery is already in flight) — callers must treat `undefined` as
   * `unobserved`, never as success.
   *
   * <p>
   * THIS IS THE ONE CALL SITE THAT OPENS A TURN, so it is also where the pump's own account is printed: "fewer turns"
   * and "lost turns" have to be distinguishable in a run's log, and only this layer sees both the decision and the run.
   * A flush suppressed for having nothing at all is not printed - it is not a decision the run paid for - but it stays
   * counted in `examined`, so the next line's arithmetic still closes.
   * </p>
   */
  public async flush(): Promise<CompanionTurnOutcome | undefined> {
    const flushed = await this.#pump.flush({
      deliver: async (batch) => {
        // THE ACCOUNT IS PRINTED HERE, AT THE DECISION, and both halves of that matter.
        //
        // `deliver` is invoked once per turn the pump opens and never for a call that owes none, so this statement IS
        // the opened turn; being the first statement, nothing that happens after it can take the line away - not a
        // delivery that rejects on its way to the model, not a second call answered `held` while this turn is in flight
        // (which clears the pump's mutable `lastDecision`). Read from `lastDecision` after the delivery instead, which is
        // what this replaced, a turn that opened, delivered and presented was missing from a live run's log (`roundw2`:
        // a 90 s attached window whose entry stderr held `NATIVE_COMPANION_TURN_DELIVERY {presented:1, bubbles:1,
        // carried:["snapshot","world_fact"]}` and no `GAME_TURN_ACCOUNT`).
        //
        // AND IT CANNOT WAIT FOR THE SETTLE, because a STOP does not: `abortAndClear` clears the pump while the turn it
        // counted is still running, so an account read on the far side of the delivery reports a pump that no longer holds
        // the turn it is describing. What this line therefore carries is the account AT THE OPENING - every completed
        // turn's production, and this turn's own opener - while this turn's text and bubble land on its
        // `NATIVE_COMPANION_TURN_DELIVERY` record and on the next turn's line.
        this.#reportOpenedTurn();
        this.#onBatchDeliveredFacts?.(batch.facts);
        const dayStarted = extractDayStartedFromBatch(batch.facts);
        if (dayStarted.present && this.#onDayStartedBeforeTurn !== undefined) {
          await this.#onDayStartedBeforeTurn({ totalDays: dayStarted.totalDays });
        }
        // THE TURN'S OWN IDENTITY, and the only thing a presentation lineage is bound to: the pump minted it for this
        // batch, so a lineage cannot be opened twice for one turn or shared between two.
        const batchId = batch.batchId;
        const turnText = batch.text;
        if (batch.recallContext !== undefined) {
          this.#turnRecallContextSink?.(batch.recallContext);
        }
        const completion = this.#deliverAndObserve(
          turnText,
          batch.disposition,
          batchId,
          canonicalCauseEventId(batch),
          carriedFactKinds(batch),
          batch.opener,
          isHighSalienceTurnFacts(batch.facts),
        );
        this.#inFlight = completion;
        try {
          return await completion;
        } finally {
          if (this.#inFlight === completion) this.#inFlight = undefined;
        }
      },
    });
    // THE THREE ANSWERS ARE SWITCHED ON, not collapsed into `undefined`. A call that owed no turn is not a delivery and is
    // not printed; the facts it declined to deliver are carried into the next batch, and `carriedInto` proves where they
    // went. A hold is neither, and a caller that read it as "nothing happened" would be reading the same value as "no turn
    // was owed" - the collapse this union exists to remove.
    switch (flushed.kind) {
      case "opened":
        return flushed.turn;
      case "not_owed":
        this.#carryDecisions += 1;
        return undefined;
      case "held":
        return undefined;
      default:
        return assertNever(flushed);
    }
  }

  public attachDayStartedHook(hook: (args: Readonly<{ totalDays: number | null }>) => Promise<void>): void {
    this.#onDayStartedBeforeTurn = hook;
  }

  public attachBatchFactsHook(hook: (facts: readonly import("./event-pump-contracts.js").WorldFact[]) => void): void {
    this.#onBatchDeliveredFacts = hook;
  }

  /** Delivers one in-turn speech-tool bubble when a presenter-backed turn is active and has not yet spoken. */
  public async speakInTurn(rawText: string): Promise<CompanionTurnSpeechResult> {
    if (this.#activeTurnSpeech === undefined) {
      return Object.freeze({ ok: false as const, reasonCode: "no_active_turn" });
    }
    return await this.#activeTurnSpeech(rawText);
  }

  /** How many flush calls this loop saw answered "not owed": one reading of the only-new-shape traffic in a run's log. */
  #carryDecisions = 0;

  public get carriedDecisions(): number {
    return this.#carryDecisions;
  }

  /**
   * One line per OPENED turn, in the shape the invariant is read back in.
   *
   * A call that owed no turn prints nothing: it is not a decision the run paid for, and a run's log no longer carries one
   * line per programme STEP saying "there was nothing to do" (the `GAME_TURN_SUPPRESSED` line, which `round64` printed
   * 126 times). What those calls did is counted in the account (`not owed N {reason: count}`), printed with the next turn
   * that opens, and the facts they declined are proved under `carried`.
   */
  #reportOpenedTurn(): void {
    process.stderr.write(`GAME_TURN_ACCOUNT ${turnAccountLine(this.#pump.turnAccount)}\n`);
  }

  /**
   * Inject the expiring facts into the turn that is ALREADY running.
   *
   * <p>
   * Deliberately not routed through `flush`: that method means "start or continue a turn" and it establishes
   * `#inFlight`, which belongs to the turn the running `deliver` call owns. A steer joins that turn rather than
   * starting another, so it must not take ownership of `#inFlight` and must not open a presentation lineage - the line
   * the model speaks in response belongs to the same turn, and attributing it to a second one is the arithmetic
   * `round23`'s audit already caught (`pieceAtMs` off by 12.4 minutes).
   * </p>
   * <p>
   * `deliverAs: "steer"` is Pi's own queueing ("A steering message enters after the current assistant turn and its
   * tool calls"), so it does not preempt a token stream in flight.
   * </p>
   */
  /** Whether the currently running turn was opened or steered by direct player input. */
  public get isPlayerInterruptionTurn(): boolean {
    return this.#activeOpener === TURN_OPENING.playerInput || this.#steeredByPlayerThisTurn;
  }

  /** Whether the current turn was opened by a world/system fact and has not been steered by the player. */
  public get isWorldOpenedTurn(): boolean {
    return (
      this.#activeOpener !== undefined &&
      this.#activeOpener !== TURN_OPENING.playerInput &&
      !this.#steeredByPlayerThisTurn
    );
  }

  /** Record that a player-input steer arrived while the current turn was executing. */
  public notePlayerSteer(): void {
    if (this.#inFlight !== undefined || this.#activeOpener !== undefined) this.#steeredByPlayerThisTurn = true;
  }

  #bindTurnOpener(opener: TurnOpening | undefined, highSalience = false): boolean {
    if (opener !== undefined) {
      this.#activeOpener = opener;
      this.#steeredByPlayerThisTurn = false;
    }
    const gateBound = opener !== undefined && this.#expressionTurnGate !== undefined;
    if (gateBound)
      resetExpressionTurnGate(
        this.#expressionTurnGate!,
        opener !== TURN_OPENING.playerInput && !highSalience,
        highSalience,
      );
    return gateBound;
  }

  public async steer(): Promise<boolean> {
    if (this.#pump.hasPendingPlayerInput) return false;
    // Pi treats `deliverAs: "steer"` as a brand-new untracked `session.prompt(...)` whenever `isStreaming` is false
    // (such as during pre-streaming setup before `sendUserMessage` starts), which traps the tracked flush in
    // Pi's `followUpQueue`.
    if (this.session.isStreaming === false) return false;
    return await this.#pump.steer({
      deliver: async (batch) => {
        if (batch.recallContext !== undefined) {
          this.#turnRecallContextSink?.(batch.recallContext);
        }
        await this.session.sendUserMessage(batch.text, {
          deliverAs: batch.disposition === "steer" ? "steer" : "followUp",
        });
      },
    });
  }

  async #deliverAndObserve(
    batch: string,
    disposition: Exclude<DeliveryDisposition, "hold">,
    batchId: string,
    causeEventId: string | undefined,
    carried: readonly string[],
    opener: TurnOpening | undefined,
    highSalience = false,
  ): Promise<CompanionTurnOutcome> {
    let accepted = false;
    let settled = false;
    // Pi's own final-message classification, which used to be thrown away here (`onRejected: () =>
    // undefined`). It is the only thing that can tell a caller the turn FAILED rather than answered.
    let turnOutcome: CompanionTurnOutcome | undefined;
    /**
     * Records how this turn ended. `refused` outranks every other ending: Magic Context never sent the
     * pass, so whatever Pi reports afterwards (the abort it caused, or a content rejection) is that
     * refusal's own consequence. Otherwise the first classification of the turn wins.
     */
    const recordOutcome = (outcome: CompanionTurnOutcome): void => {
      if (turnOutcome === "refused") return;
      if (outcome === "refused" || turnOutcome === undefined) turnOutcome = outcome;
    };
    let beganPresentation = false;
    let beganVoice = false;
    let voiceBegin: Promise<void> | undefined;
    let nativeContentObserver: NativeCompanionContentObserver | undefined;
    let nativeContentFinal: Promise<void> | undefined;
    let voiceFinalized = false;
    /**
     * The turn's silent terminator, once an expression-only call has answered it.
     *
     * <p>
     * THE MEASUREMENT THIS RESTS ON (`round78`, 32 consumed batches, 88 assistant rounds): `tool rounds 62 · with text 0`
     * and `no-tool rounds 26 · with text 25 · chars 322`, 21 of the 25 narration. Every line she wrote sat in a round of
     * its own AFTER the last tool result, because a tool result asks the model again - so the gesture that carried no words
     * is the one that can end the turn without them (`expression-turn-gate.ts`).
     * </p>
     * <p>
     * IT IS SET BY A FACT, NOT BY A WISH: the action is one `EXPRESSION_ONLY_ACTION_IDS` declares (read through the
     * registry's own tool names), and the turn was opened by something other than the person. The gate carries the same
     * answer to the tool so Pi does not send the extra round at all; this is the account for what still arrives - a tool
     * hint a Mod or a composition did not carry, a batch that never terminated - and it is why the swallow is a named
     * number rather than a silence nobody can read.
     * </p>
     */
    let silentTerminator: SilentTerminatorSuppression | undefined;
    /**
     * Did any text arrive BEFORE the terminator?
     *
     * <p>
     * It decides whether the turn's one bubble is still owed. A turn that spoke and then gestured has already said what it
     * had to say, and the bubble carries the whole turn - so that turn presents, and only the turn whose WHOLE answer is
     * the gesture is swallowed. The direction is deliberate: the cost of being wrong here is one narrated line, and the
     * cost of the other answer is an answer to the player that nobody ever saw.
     * </p>
     */
    let spokeBeforeTerminator = false;
    let unsubscribe: (() => void) | undefined;
    let resolveStarted!: () => void;
    let resolveCompleted!: () => void;
    let resolveCancelled!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    const completed = new Promise<void>((resolve) => {
      resolveCompleted = resolve;
    });
    const cancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve;
    });
    // Did this turn DO anything, or only speak?
    //
    // MEASURED 2026-10-30 (`round9`): the companion came home at in-game 18:20, said one line about putting a pot on, and
    // stopped with `stop=stop` and no tool call. The pump had nothing pending, so nothing woke another turn - and because a
    // Stardew clock only advances while an action is taken, the 22:00 milestone that WOULD have told it to sleep could never
    // arrive. The world cannot break that lock by itself: the companion is the only thing that moves it.
    //
    // `turnOutcome` cannot answer this: `completed` covers both "acted" and "only spoke". So the turn records the one fact
    // that separates them - whether Pi emitted a tool call for this batch - and `HostService` uses it to decide whether
    // another turn is owed.
    let producedWork = false;
    /**
     * Did this turn's assistant message carry any ordinary text?
     *
     * <p>
     * `producedWork` cannot answer it (a turn that only speaks produced none), and neither can `turnOutcome` - so the
     * two raw facts together are what tells a turn from a message that carried nothing at all. The tail of this method
     * carries the measurement that made that distinction necessary.
     * </p>
     */
    let producedText = false;
    /** Whether any epoch of this turn spoke; a steer re-arms the epoch's speech slot, never the turn's record. */
    let turnSpoke = false;
    /** Did any of this turn's assistant messages ask to run a tool? A tool call is a turn even when it says nothing. */
    let producedToolCall = false;
    /** Did Pi report at least one assistant message for this turn? */
    let sawAssistantMessage = false;
    /**
     * How many assistant text parts this turn produced, how many reached the player, and why the
     * rest did not.
     *
     * <p>
     * `assistantTextParts` is Pi's own message stream - the population. `presentedTextParts` and
     * `suppressedByReason` are the projection's own report of what it did with each message: how many parts it
     * delivered and how many it withheld, by reason. The three are counted independently and the identity between them
     * is `presented + suppressed === produced`; whatever does not fit it is a lost part, printed as `delivery_mismatch:`
     * and blocking the run's delivery verdict. That is exactly what the 2026-11-09 audit could not get from any
     * artifact: 47 of a 34-minute run's 60 parts never reached presentation, and nothing in the bundle said which layer
     * dropped them.
     * </p>
     */
    let assistantTextParts = 0;
    let presentedTextParts = 0;
    const suppressedByReason = new Map<CompanionTurnPartSuppression, number>();
    /**
     * What this turn's delivery took, in the unit the player experiences: the BUBBLE, and the name when there was none.
     *
     * <p>
     * MEASURED 2026-11-11 (round46b, 15 minutes): 27 prompt turns produced 55 assistant messages and 49 bubbles - one
     * every 13 seconds, 2.04 messages per turn - because every assistant message was presented as a reply of its own.
     * The surface's unit is now the turn (`native-companion-content.ts` `deliverTurn`), so `turnDelivery.delivered` counts
     * the bubbles this turn committed (0 or 1) and `textMessageIds` names the messages those bubbles rolled up. A part is
     * a block of model text, a bubble is one commit the player saw; publishing both is what lets a run's own
     * `presentation.pieceCount` reconcile against this record instead of reading the difference as missing turns.
     * </p>
     * <p>
     * MEASURED 2026-11-09 (round41 `multiday_routine`): `presentation.pieceCount` 59, `AGENT_PRESENTATION_PIECE` 59 lines,
     * `sessionTurns[].spokenLines` 59, and 13 delivery records accounting `textParts` 46 / `presented` 46 / `unaccounted`
     * 0 - and nothing said why the two populations differ. The 59 were 11 reaction sounds (one per paced turn), 46
     * paragraphs, and 2 extra pieces from a paragraph the length budget split: 13 pieces that are not text parts. Those
     * sounds are now inside the turn's bubble and a split is a second bubble, which is why the record carries one bubble
     * count rather than a text/ahead pair.
     * </p>
     * <p>
     * ONE ANSWER, SET ONCE: `deliverTurn` is called at exactly one point in this method, and `undefined` here means the
     * turn never reached it (a stopped, refused or unsettled turn), which is a different fact from "it reached delivery
     * and produced nothing". Every consumer below reads this field rather than reconstructing an answer of its own.
     * </p>
     */
    let turnDelivery: CompanionTurnDelivery | undefined;
    // The field answers the turn being delivered now, so a turn that never reaches delivery cannot leave the previous
    // turn's answer standing as if it belonged to this one.
    this.#lastTurnDelivery = undefined;
    /** The assistant messages whose text this turn's bubble rolled up, in arrival order. */
    let textMessages = 0;
    const textMessageIds: string[] = [];
    /** Did Pi classify the message it ended on as a provider failure or a cancellation? Read from the raw stream. */
    let assistantFailed = false;
    const thinkingObservation = createThinkingObservation();
    let toolSpeechBubble: NativeCompanionTurnBubble | undefined;
    let lastCommittedBubble: NativeCompanionTurnBubble | undefined;
    let toolSpeechDelivered = false;
    /**
     * Publishes `speaking` for the text now arriving.
     *
     * Guarded by the state machine's own current state rather than a flag of its own: text arrives as a delta, again as
     * the message's final commit, and a second time for every later message in the same turn, and all of those are the
     * same state. A tool call in between has already moved the state on, which is what makes the next utterance a
     * transition - so the guard and the transitions cannot disagree.
     */
    const noteTextArriving = (): void => {
      if (this.#activity.current === "speaking") return;
      this.#activity.transition("speaking");
    };
    /**
     * The batch reaching Pi, and the turn's own ending, as two spans on the run clock.
     *
     * <p>
     * The delivery span opens here - the model reload, the world-book bind, `sendUserMessage` and Pi's own queue
     * admission are all inside it - and closes at `message_start`, the event that proves Pi consumed THIS batch. A
     * batch handed over during a turn Pi is still finishing waits in that queue, and that wait is not inside any
     * model round trip: round62 sat 56 s in exactly this gap. The tail span opens after each assistant message and
     * closes when Pi settles the turn, so "the last words are out, the turn is not over" is a measured step.
     * </p>
     */
    const batchSpanAttributes = Object.freeze({
      disposition,
      ...(batchId === undefined ? {} : { batchId }),
    });
    const deliverySpan: RunTraceSpanHandle | undefined = this.runTrace?.begin(
      RUN_SPAN_NAMES.delivery,
      batchSpanAttributes,
    );
    let tailSpan: RunTraceSpanHandle | undefined;
    let watchdog: ProviderIdleWatchdog | undefined;
    // TURN CREATED. A batch became a turn, so she is thinking about it from this moment - published before anything
    // below can fail, because a turn that dies in the next statement is exactly the silence the player has to be able
    // to read as an ending rather than as a crash.
    this.#activity.transition("thinking");
    // THE OPENER REACHES THE TOOLS, for the length of this turn and no longer. A batch with no opener is a STEER into a
    // turn already running (`takeSteerableOnly`): it opens nothing, so it neither binds nor clears the gate. A turn the
    // person opened binds it CLOSED, which is the answer the guard depends on - `player_input` is never world-opened.
    const gateBound = this.#bindTurnOpener(opener, highSalience);
    try {
      // A BATCH HANDED TO PI IS A QUEUED TURN until Pi consumes it, whoever opened it: the word is about the delivery,
      // not about who spoke (`HostService.#interrupt` reads this to say `queued_turn_cancelled` rather than
      // `no_active_turn`).
      this.#queuedPlayerDelivery = true;
      this.#cancelQueuedDelivery = resolveCancelled;
      // The player's Settings may have moved since the previous turn: the model a companion turn runs
      // with is the selection the player holds NOW, exactly as a Chat turn re-reads it before its own
      // prompt. It is also the one place this turn stands still with a prompt still owed, so it is
      // where STOP has to be able to win - see `#reloadModelSelectionUnlessSealed`.
      if (!(await this.#reloadModelSelectionUnlessSealed(cancelled))) return "unobserved";
      // Bind this turn's keyword-gated world-book entries to the exact batch Pi is about
      // to consume, the way the Chat surface binds its own volatile sources immediately
      // before `session.prompt`. The batch id is this turn's own identity, so two turns
      // can never share a selection, and the binding is released in the `finally` below.
      // A failure here degrades the turn's background; it must never decide the turn - but it
      // must not be SILENT either: her book not reaching a turn is exactly the kind of quiet loss
      // this feature exists to remove, so the failure names itself on stderr and the turn goes on.
      if (batchId.length > 0) {
        try {
          this.volatileContext?.bind(batchId, batch);
        } catch (error) {
          process.stderr.write(
            `[game-volatile] bind failed for batch ${batchId}: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        }
      }
      if (this.session.subscribe === undefined) {
        // Tests and non-production adapters without Pi's event stream retain
        // legacy send completion semantics; they cannot mint live evidence, and
        // they cannot say how the turn ended either — `unobserved`, not success.
        this.#turnObserver?.beginPlayerBatch(batchId);
        beganPresentation = true;
        await this.session.sendUserMessage(batch, { deliverAs: disposition === "steer" ? "steer" : "followUp" });
        return "unobserved";
      }
      /**
       * One assistant message, read from Pi's raw stream and counted into this turn's delivery account.
       *
       * <p>
       * The turn's own ending facts: a surface that projects native content classifies them too, but that observer exists
       * only where a presenter is installed, and "was this a turn at all" is not a presentation question.
       * </p>
       */
      const noteAssistantMessage = (message: unknown): void => {
        const assistantFacts = readAssistantMessageFacts(message);
        if (assistantFacts === undefined) return;
        sawAssistantMessage = true;
        assistantTextParts += assistantFacts.textParts;
        // The roll-up's own input: a message that carried text is one of the messages this turn's
        // bubble had to fit. Naming them is what lets a reader see 28 messages arrive as 27 bubbles
        // instead of counting assistant messages and calling that the bubble count.
        if (assistantFacts.textParts > 0) {
          textMessages += 1;
          if (assistantFacts.id !== null) textMessageIds.push(assistantFacts.id);
        }
        // Nothing could have shown this message: this composition installed no presenter, so the observer that names its
        // own withholdings was never attached. Naming it here is the whole difference between a measured omission and the
        // remainder no artifact could explain (2026-11-09: 40 of a run's 79 parts, every one of them in a
        // settlement-driven turn that this loop counted and no projection ever saw).
        if (assistantFacts.textParts > 0 && nativeContentObserver === undefined)
          suppressedByReason.set(
            NO_NATIVE_PRESENTER,
            (suppressedByReason.get(NO_NATIVE_PRESENTER) ?? 0) + assistantFacts.textParts,
          );
        if (assistantFacts.hasText) {
          producedText = true;
          turnSpoke = true;
          // THE DEBT IS PAID HERE. A player-opened turn binds the silent-ending gate closed because it is owed a line; once
          // she has produced one, staying quiet is allowed. Without this the refusal was permanent for the rest of the
          // turn and the model asked again - `multiplayer-loop-cf5a22e4`, 210 calls in one run.
          if (this.#activeOpener !== undefined && this.#expressionTurnGate !== undefined)
            openExpressionTurnGateAfterAnswer(this.#expressionTurnGate);
          // The text paths with no projection attached (a reduced adapter) never see a delta, so the message's own
          // record is where `speaking` is published for them.
          noteTextArriving();
        }
        if (assistantFacts.hasToolCall) producedToolCall = true;
        recordThinkingObservation(thinkingObservation, assistantFacts);
        if (assistantFacts.failed) assistantFailed = true;
        // THE UNIT OF SILENCE IS THIS RECORD. The pump's counters are keyed by the DELIVERED BATCH, so a batch that said
        // a line and then worked without one is `worked` and its silence disappears - a batch carrying any text can never
        // be tool-only (`round60`: 169 assistant turns, 36 of them silent, every counter `0`). A message is a turn in
        // Pi's own record, so it is counted the moment it lands, in the same member vocabulary the batch uses.
        this.#pump.noteAssistantTurn(assistantFacts);
        if (this.runTrace !== undefined) {
          tailSpan?.end();
          tailSpan = this.runTrace.begin(RUN_SPAN_NAMES.turnTail, batchSpanAttributes);
        }
      };
      /**
       * Open this turn's presentation lineage and its listeners, at the moment Pi consumed the exact batch.
       *
       * <p>
       * Pi has now put this exact batch into its active context. The lineage opens *at this boundary*, not after
       * `sendUserMessage()` resolves (which is after the whole turn).
       * </p>
       */
      const openTurnPresentation = (): void => {
        this.#turnObserver?.beginPlayerBatch(batchId);
        beganPresentation = true;
        // Voice: the same Game turn may stream generated companion speech
        // (NFC-normalized deltas appended as they arrive, finalized when the
        // final text lands). Voice stays voice-local: a failure here never
        // poisons the presentation lineage or the durable Game state.
        if (this.voiceSink !== undefined) {
          // Fire-and-forget open ordered before every delta/finalize/cancel:
          // appends and the terminal settle await this same promise, so a
          // fast stream can never race the job open.
          voiceBegin = (async () => {
            await this.voiceSink!.begin(batchId);
            beganVoice = true;
          })().catch(() => {
            // Voice degradation is graceful.
          });
        }
        // A production Game composition installs the final-content
        // presenter before ingress opens. Smaller non-Game consumers of
        // CompanionLoop intentionally have no Game presentation surface,
        // so absence means "no projection", never a synthetic fallback.
        if (this.#turnObserver?.presentNativeAssistantContent !== undefined) {
          nativeContentObserver = attachNativeCompanionContent(
            this.session as AgentSession,
            {
              // Raw Game companion deltas still feed the same streaming TTS
              // lane when a voice sink is attached; without one they stay
              // unprojected at delta granularity.
              onPreviewDelta: async (delta) => {
                // Text that arrives after the gesture is the narration the gesture exists to replace, so it reaches
                // neither the activity state nor the voice lane. Voice is a streaming lane with no retraction, which is
                // why the swallow has to be decided HERE and not at the bubble.
                if (silentTerminator !== undefined || toolSpeechBubble !== undefined) return;
                // Her text has started arriving. Published outside the voice branch below, because voice is one
                // consumer of the preview lane and not the lane itself.
                noteTextArriving();
                if (this.voiceSink === undefined) return;
                try {
                  await voiceBegin;
                  await this.voiceSink.append(delta.normalize("NFC"));
                } catch {
                  // Voice degradation is graceful.
                }
              },
              onFinalText: async (text) => {
                // The turn's ONE bubble: every message's presented text in arrival order, its reaction
                // sound at the head, cut to the bubble ceiling by `deliverTurn()`. A turn that said
                // nothing never reaches this sink, so absence is silence rather than an empty bubble.
                // Voice finalizes after this one piece, so cleanup (finally) never cancels an
                // already-finalized job.
                //
                // THE SILENT TURN COMMITS NOTHING. A turn whose whole answer was the gesture has no bubble, and
                // handing this text over would be the narration the terminator exists to stop. A turn that had
                // already spoken before the gesture keeps its bubble: `spokeBeforeTerminator` is the guard, and it
                // leans towards the player hearing her answer.
                if (silentTerminator !== undefined && !spokeBeforeTerminator) return;
                if (this.voiceSink !== undefined) {
                  try {
                    await voiceBegin;
                    await this.#appendToolSpeechVoiceIfNeeded(text, toolSpeechDelivered, () => {
                      toolSpeechDelivered = false;
                    });
                    await this.voiceSink.finalize();
                    voiceFinalized = true;
                  } catch {
                    // Voice degradation is graceful.
                  }
                }
                const content = Object.freeze({ sourceEventId: batchId, text });
                const presentation = this.#turnObserver?.presentNativeAssistantContent?.(content);
                if (presentation !== undefined) {
                  presentation.catch(() => undefined);
                  nativeContentFinal = presentation;
                }
                await presentation;
              },
              onMessageText: (outcome) => {
                // The projection's own answer for one message: its text parts, and the reason
                // none of them reached the player. Counting here is the whole point - a piece
                // withheld without a count reads exactly like a companion who said nothing.
                //
                // THE SWALLOW IS COUNTED WHERE THE PRESENTATION IS REFUSED, under the name that says who allowed it
                // (`silent_terminator:<opener>`). It reaches the run's account through the same delivery-loss reading
                // every other withheld part uses, so "she spoke when the world opened the turn" is a number someone can
                // watch rather than a silence nobody can explain.
                if (silentTerminator !== undefined) {
                  suppressedByReason.set(
                    silentTerminator,
                    (suppressedByReason.get(silentTerminator) ?? 0) + outcome.textParts,
                  );
                  return;
                }
                if (outcome.suppression === null) {
                  presentedTextParts += outcome.textParts;
                  if (outcome.textParts > 0) spokeBeforeTerminator = true;
                } else
                  suppressedByReason.set(
                    outcome.suppression,
                    (suppressedByReason.get(outcome.suppression) ?? 0) + outcome.textParts,
                  );
              },
              onAssistantMessageAccounted: (message) => {
                if (!toolSpeechDelivered) return;
                const content = (message as { content?: unknown }).content;
                if (!Array.isArray(content)) return;
                const kept = content.filter(
                  (part) => typeof part !== "object" || part === null || (part as { type?: unknown }).type !== "text",
                );
                if (kept.length !== content.length) content.splice(0, content.length, ...kept);
              },
              onRejected: (reason) => {
                // `aborted`/`error` are the transport-level endings; the remaining reasons are
                // content rejections (empty, tool-only, identity mismatch) that all mean the turn
                // produced nothing presentable — recorded as a failure, never as a quiet success.
                recordOutcome(reason === "aborted" || reason === "error" ? reason : "error");
              },
            },
            {
              stageDirection: NATIVE_BUBBLE_STAGE_DIRECTION,
              scaffolding: NATIVE_BUBBLE_SCAFFOLDING,
              // The bubble's unit is the prompt turn, which is what makes one reply one bubble.
              deliveryUnit: NATIVE_BUBBLE_DELIVERY_UNIT,
              // The in-game surface delivers with pacing on; the Chat transcript's
              // observer is configured elsewhere and takes the off default.
              pacing: GAME_DELIVERY_PACING,
            },
          );
          nativeContentObserver.open();
          // Previews unlock the delta lane for the voice job, which reads the raw stream:
          // the bubble's own text is read from the message at `deliverTurn`, not from
          // this lane, so nothing here can be split into a second bubble.
          nativeContentObserver.openPreviews();
        }
        this.#activeTurnSpeech = async (rawText) =>
          deliverToolSpeechInTurn({
            rawText,
            settled,
            silentTerminator,
            alreadySpoken: producedText || toolSpeechBubble !== undefined,
            nativeContentObserver,
            onSpoken: (spoken) => {
              producedText = true;
              turnSpoke = true;
              spokeBeforeTerminator = true;
              toolSpeechBubble = spoken.bubble;
              lastCommittedBubble = spoken.bubble;
              toolSpeechDelivered = true;
              noteTextArriving();
              if (this.#activeOpener !== undefined && this.#expressionTurnGate !== undefined) {
                openExpressionTurnGateAfterAnswer(this.#expressionTurnGate);
              }
            },
          });
      };
      const rearmEpochOnSteeredUserMessage = (event: AgentSessionEvent): void => {
        if (!accepted || settled || event.type !== "message_start") return;
        if (!producedText && toolSpeechBubble === undefined && silentTerminator === undefined) return;
        if (!isUserLifecycleMessage(event.message)) return;
        toolSpeechBubble = undefined;
        toolSpeechDelivered = false;
        producedText = false;
        spokeBeforeTerminator = false;
        silentTerminator = undefined;
        const flushed = nativeContentObserver?.rearmTurnDeliveryForSteer();
        if (flushed?.delivered === 1) {
          lastCommittedBubble = flushed.bubble;
          turnSpoke = true;
        }
      };
      /**
       * Pi settled this turn: record how it ended, name it on the evidence sink, and release the turn's wait.
       */
      const settleTurn = (aborted: boolean): void => {
        watchdog?.dispose();
        settled = true;
        tailSpan?.end(aborted ? { aborted: true } : undefined);
        tailSpan = undefined;
        // Pi 1.1.0 tells the observer whether the settled run was aborted. Without it, an aborted run
        // that never produced a final message left no recorded outcome, and the tail of this method
        // returned `completed` for a run the player had cancelled. The content observer's own
        // classification stays authoritative when it exists; this only fills the case where nothing
        // classified the run.
        if (aborted) recordOutcome("aborted");
        if (causeEventId !== undefined)
          this.#emitLiveEvidence((sink) => sink.piTurnSettled({ batchId, sourceEventId: causeEventId, disposition }));
        resolveCompleted();
      };
      watchdog = createProviderIdleWatchdog(
        this.#providerIdleTimeoutMs,
        this.#abortSettleGraceMs,
        () => {
          recordOutcome("error");
          void Promise.resolve(this.session.abort?.()).catch(() => {});
        },
        () => {
          if (!settled) settleTurn(false);
        },
      );
      unsubscribe = this.session.subscribe((event: AgentSessionEvent) => {
        this.#relayProviderEvent(event);
        if (accepted && !settled) watchdog?.noteSessionEvent(event.type);
        // Any tool execution in this batch is work: the model chose an action rather than only speaking. Read from the raw
        // event stream because this is the only layer that sees it - the pump sees batches, and `turnOutcome` collapses
        // "acted" and "spoke" into `completed`. `tool_execution_start` is the one event type that fires for every tool a
        // turn runs, including a `stardew_plan_work` batch, and it is the SDK's own name for it.
        if (event.type === "tool_execution_start") {
          if (event.toolName !== STARDEW_SAY_TOOL_NAME) producedWork = true;
          this.#activity.transition("working");
        }
        // A tool call has returned, and what happens next is decided by what it left behind: an execution this pump
        // still holds an unsettled receipt for is her body working in the world (`busy`), and otherwise she is composing
        // the next step (`thinking`). Staying at `working` would report a tool that is no longer running.
        if (event.type === "tool_execution_end") {
          settleHighSalienceExpressionGate(highSalience, event.toolName, this.#expressionTurnGate);
          // THE TURN IS ANSWERED BY THE GESTURE. An expression-only action on a turn the WORLD opened ends the turn here:
          // the tool result carries the hint that stops Pi's next request (`expression-turn-gate.ts`), and this records the
          // same decision on the boundary that owns the delivery - so a hint that did not take effect is still a swallow
          // somebody can count, never a line nobody can explain. A turn the person opened is excluded by `opener` itself,
          // and a steer carries none.
          if (
            opener !== undefined &&
            opener !== TURN_OPENING.playerInput &&
            EXPRESSION_ONLY_TOOL_NAMES.has(event.toolName)
          )
            silentTerminator ??= silentTerminatorReason(opener);
          this.#activity.transition(this.pump.hasExecutionInFlight ? "busy" : "thinking");
        }
        if (event.type === "message_end") noteAssistantMessage(event.message);
        rearmEpochOnSteeredUserMessage(event);
        if (event.type === "message_start" && !accepted && isExactBatchMessage(event.message, batch)) {
          accepted = true;
          deliverySpan?.end({ accepted: true });
          this.#queuedPlayerDelivery = false;
          openTurnPresentation();
          if (causeEventId !== undefined)
            this.#emitLiveEvidence((sink) =>
              sink.piTurnAccepted({ batchId, sourceEventId: causeEventId, disposition }),
            );
          // PROVIDER WAITING. Pi has consumed this exact batch, so the request is out and nothing has come back yet.
          // Same state as the turn's own start, published separately because the two answer different questions: the
          // first says a turn exists, this one dates the request - and a run whose first answer took 902 s
          // (`round39`) is only explainable against the moment the provider was actually asked.
          this.#activity.transition("thinking");
          watchdog?.noteProviderActivity();
          resolveStarted();
          return;
        }
        // Magic Context refused this turn rather than sending a degraded pass. Upstream appends a
        // display-only refusal entry and then aborts the run (see companion-turn-refusal.ts), so the
        // abort is the refusal's own consequence and must not be reported as the player's STOP.
        if (isRefusedTurnEvent(event)) {
          recordOutcome("refused");
          return;
        }
        if (event.type === "agent_settled" && accepted && !settled) settleTurn(event.aborted);
      });
      // Attach an observed branch immediately: a synchronous/rejected Pi
      // delivery before `message_start` must reject the pump (so it preserves
      // the exact immutable batch for retry), not leave a rejected promise and
      // a permanently pending provenance wait behind.
      const delivery = this.session.sendUserMessage(batch, {
        deliverAs: disposition === "steer" ? "steer" : "followUp",
      });
      const deliveryObserved = delivery.then(
        () => ({ kind: "delivered" as const }),
        (error) => ({ kind: "failed" as const, error }),
      );
      // Successful send completion is not provenance: only `message_start`
      // proves Pi consumed this exact batch. Observe only a rejection here;
      // a successful delivery still waits for that event (or STOP cancellation).
      const deliveryFailure = deliveryObserved.then((outcome) =>
        outcome.kind === "failed" ? outcome : new Promise<never>(() => {}),
      );
      // `message_start` carries the exact user payload Pi added to the active
      // run. Queue admission and a generic agent_start are not provenance.
      const consumption = await Promise.race([
        started.then(() => ({ kind: "consumed" as const })),
        cancelled.then(() => ({ kind: "cancelled" as const })),
        deliveryFailure,
      ]);
      // A queued delivery rejected before consumption is a retryable Pi
      // failure. If STOP already sealed the batch, cancellation wins and the
      // old epoch must not be revived even if its queued delivery rejects later.
      if (consumption.kind === "failed") throw consumption.error;
      if (consumption.kind === "cancelled") {
        if (beganVoice && this.voiceSink !== undefined) {
          try {
            await this.voiceSink.cancel();
          } catch {
            // Voice degradation is graceful.
          }
        }
        await deliveryObserved;
        // STOP cancelled this batch before Pi consumed it: nothing ran, so there is no turn outcome to
        // report (and reporting `completed` here would be the same swallowed failure in a new shape).
        return "unobserved";
      }
      await deliveryObserved;
      // An abort that clears an unstarted queued message is terminal without a
      // Pi-consumption claim. An accepted turn instead must reach Pi settlement.
      if (!accepted) return "unobserved";
      await completed;
      if (!settled) throw new Error("pi_turn_settlement_missing");
      // THE TURN'S ONE BUBBLE, at the moment the turn is over: every message it spoke, in arrival
      // order, with its reaction sound at the head. It cannot be delivered earlier - a bubble cannot be
      // retracted, so text produced after the commit would be lost - and it is not delivered at all on
      // the paths that never reach this line (STOP before consumption, a delivery Pi refused, an
      // unaccepted or unsettled turn): a stopped or uncertain turn does not speak after the fact. The
      // final observer callback is serialized independently of Pi's settlement notification, so
      // `close()` below drains the bubble's own presentation before the lineage closes.
      //
      // EVERY TURN THAT GETS HERE ANSWERS, and the answer is a result: the bubble it committed, or the name of what
      // withheld it. A turn with no presenter attached at all is the loop's own case, and it names itself here instead of
      // leaving `undefined` to read as silence.
      this.#activeTurnSpeech = undefined;
      turnDelivery = resolveSettledTurnDelivery({
        toolSpeechBubble,
        lastCommittedBubble,
        silentTerminator,
        spokeBeforeTerminator,
        nativeContentObserver,
      });
      try {
        await nativeContentObserver?.close();
      } catch (error) {
        if (!isSettledTailPresentationFailure(error)) throw error;
      }
      nativeContentObserver = undefined;
      try {
        await nativeContentFinal;
      } catch (error) {
        // This drain runs ONLY after the turn settled (accepted + agent_settled
        // observed above). The final native-content presentation is a tail
        // delivery, not the turn's authority: a stale epoch / revoked lineage /
        // rejected native write here means the runtime admission was already
        // closed by STOP, transport loss, or teardown AFTER settlement. The
        // presenter recorded that uncertain delivery through
        // closeForUncertainCommit before propagating; failing the settled turn
        // for it would fabricate a failure for a completed gameplay/receipt
        // cycle. Only this settled-turn tail is downgraded - in-turn
        // presentation errors still surface through the observer chain.
        if (!isSettledTailPresentationFailure(error)) throw error;
      }
      // An assistant turn that carries neither text nor a tool call is not a turn.
      //
      // MEASURED 2026-11-07: a live Game run's own session record ended with
      //
      //   {"type":"message","message":{"role":"assistant","content":[],"usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0}}}
      //   {"type":"context_edit","targetId":"f48af6ae","replacement":null}
      //
      // and then made no further record for 148 minutes while the game process stayed alive and the bridge stayed
      // connected. The turn HAD settled and Pi had reported no failure, so every layer above read it as the end of a
      // turn: `turnOutcome` stayed undefined, the Host's no-work counter did not move (a `completed` turn that spoke no
      // line is not `nothing happened`), the pump had nothing pending, and nothing named the stall.
      //
      // Reporting it as a REJECTED turn is what makes the ending recoverable rather than final: the pump restores the
      // exact batch this attempt owned, so the Host's retry asks the same question again instead of composing a new one
      // (`HostService#flushTurn` bounds that retry and names the terminal code).
      //
      // The exclusions are the endings Pi already classified - a refusal or a cancellation is the provider's or the
      // player's own decision - and the turns whose assistant message Pi never reported at all: that is not a message
      // that carried nothing, it is a session shape this loop has no fact about, and calling it an empty completion
      // would invent an ending from a missing event. `producedToolCall` is read from the message's own content, not from
      // `tool_execution_start`: the rule is about what the assistant asked for, and a turn that asked for a tool is not
      // a turn that said nothing.
      if (turnOutcome === undefined && sawAssistantMessage && !turnSpoke && !producedToolCall && !assistantFailed)
        throwUnansweredTurnError(batchId, opener, thinkingObservation);
      // The turn settled. If Pi classified its final message as abort/error the outcome says so; otherwise
      // the turn completed. `unobserved` is impossible here — reaching this point means the turn ran.
      return turnOutcome ?? "completed";
    } finally {
      this.#activeTurnSpeech = undefined;
      watchdog?.dispose();
      this.#activeOpener = undefined;
      this.#steeredByPlayerThisTurn = false;
      // The gate answers for ONE turn, so it closes with it: a tool that runs while no turn is in flight (a steer, an
      // after-settle callback) must never read the previous turn's opener and end something that is not its own.
      if (gateBound) resetExpressionTurnGate(this.#expressionTurnGate!, false);
      // Both spans close on every ending, including the paths that never reached Pi's settlement, so a turn that was
      // cancelled or refused leaves a measured ending instead of an open span that reads like a frozen stage.
      deliverySpan?.end();
      tailSpan?.end();
      // What this turn DID, in the four states the pump acts on separately: a turn that worked clears the narration run,
      // a turn that only spoke extends it, and the two silent members end it - of which `workedSilently` is the one that
      // makes an acting-and-quiet turn landable, because `worked` alone collapsed "did the work and said what it did"
      // with "did the work and said nothing about it". `producedText` and not the bubble count is the second half: a
      // part the surface withheld is a delivery gap with its own accounting (`delivery_mismatch`, `suppressed{...}`), and
      // reading it as her silence would name a defect in the pipeline as a choice she made.
      this.pump.turnProduction = turnProductionOf(producedWork, turnSpoke);
      // One line per turn that had text to deliver: THREE populations, each counted where it was measured - the parts Pi's
      // stream produced, the parts the projection reported as presented, and the parts it named as withheld with a reason.
      // The record carries no residual: a stored difference reads like a fourth measurement and, summed across turns with
      // opposite signs, it cancelled itself to zero (a turn that lost two parts and a turn that counted two twice agreed).
      // The identity is `presented + suppressed === textParts`; when it does not hold, this turn says so in the same
      // channel every run reads, and no later reading can make it disappear.
      //
      // `bubbles` is the second population, in the unit the player experienced: how many bubbles this turn's
      // presentation committed, and what its one bubble cost when there was one. `textParts` and `bubbles` are
      // different counts of different things on purpose - a part is a block of model text, a bubble is one commit the
      // player saw - and publishing both is what lets a run reconcile its own `presentation.pieceCount` against this
      // account instead of reading the difference as missing turns. `messages` is the roll-up's own input: the messages
      // whose text the bubble had to fit, named so "28 messages arrived as 27 bubbles" is visible rather than inferred.
      // The bubble's own answer rides here: the bubble when one left, and the NAME of the withholding when none did, so a
      // turn that produced nothing presentable is a stated ending in the run's own log rather than `bubbles: 0`.
      if (writesTurnDeliveryRecord(turnDelivery, assistantTextParts)) {
        const suppressed = Object.fromEntries(suppressedByReason);
        const suppressedParts = Object.values(suppressed).reduce((total, count) => total + count, 0);
        const delivered = deliveredBubbles(turnDelivery);
        // THE BUBBLE'S OWN ACCOUNT, taken before the record is written because it is read from what the turn ended
        // with; `bubbleNotDeliveredAccount` says what counts as a bubble that never arrived, and why it may name ONE
        // reason even when several layers withheld the turn's parts.
        const suppressedBubbles = bubbleNotDeliveredAccount(suppressedByReason, delivered, assistantTextParts);
        process.stderr.write(
          `NATIVE_COMPANION_TURN_DELIVERY ${JSON.stringify({
            textParts: assistantTextParts,
            presented: presentedTextParts,
            suppressed,
            bubbles: delivered,
            suppressedBubbles,
            messages: Object.freeze({ count: textMessages, ids: Object.freeze([...textMessageIds]) }),
            ...turnDeliveryOutcome(turnDelivery),
            // WHAT THE TURN WAS MADE OF, in the pump's own kind names - the reading a caller joins against the pump's
            // `carried` ledger to say WHICH turn a lost bubble belonged to.
            carried: Object.freeze([...carried]),
          })}\n`,
        );
        const missingParts = assistantTextParts - presentedTextParts - suppressedParts;
        if (missingParts !== 0)
          process.stderr.write(
            `delivery_mismatch:produced=${String(assistantTextParts)};presented=${String(presentedTextParts)};suppressed=${String(suppressedParts)};missing=${String(missingParts)}\n`,
          );
        // The bubble's ceiling cut the turn's speech, and the tail had nowhere to go: one bubble per turn is the whole
        // contract, `onFinalText` is this surface's only channel, and nothing can be retracted. The ceiling is the
        // presentation transport's own (`MAX_COMPANION_PRESENTATION_TEXT_CHARS`), so this fires only on a turn the wire
        // would have refused outright, and the loss is named on the bubble record the run's account reads. A non-zero count
        // of characters with ZERO sentences dropped is the one shape where no complete sentence fitted at all, so the cut
        // landed inside a sentence.
        if (
          turnDelivery?.delivered === 1 &&
          (turnDelivery.bubble.truncatedChars > 0 || turnDelivery.bubble.sentencesDropped > 0)
        )
          process.stderr.write(
            `speech_truncated:${batchId}:${String(turnDelivery.bubble.truncatedChars)}:${String(turnDelivery.bubble.sentencesDropped)}\n`,
          );
      }
      // THE DELIVERY READING REACHES THE ACCOUNT. That line above is per turn and per process; a run's account is where
      // "a bubble was delivered and nobody was told" has to be visible, so the same two measurements are handed to the
      // pump that prints it (measured 2026-11-16, `round64`: batch 6's bubble was delivered and withheld, and nothing in
      // the account said so).
      this.pump.noteDelivery({ bubbles: turnDelivery?.delivered ?? 0, lost: Object.fromEntries(suppressedByReason) });
      this.#lastTurnDelivery = turnDelivery;
      try {
        this.volatileContext?.clear(batchId);
      } catch {
        /* settled turn: release is best-effort and a stale binding fails closed upstream */
      }
      if (this.#cancelQueuedDelivery === resolveCancelled) this.#cancelQueuedDelivery = undefined;
      this.#queuedPlayerDelivery = false;
      unsubscribe?.();
      nativeContentObserver?.revoke();
      await nativeContentObserver?.close();
      // The voice job opened with the batch but never finalized; cleanup
      // waits for the (already-ordered) open then cancels so the gateway slot
      // is released even when the presentation lineage already closed.
      if (beganVoice && !voiceFinalized && this.voiceSink !== undefined) {
        try {
          await voiceBegin;
          await this.voiceSink.cancel();
        } catch {
          // Voice degradation is graceful.
        }
      }
      if (beganPresentation) this.#turnObserver?.endBatch(batchId);
      // The turn is over, and what is left is the pump's own answer. An unsettled execution it still holds is `busy` -
      // her body is working even though the model has stopped. An empty pump is `idle`, the state `round39`'s audit
      // could not establish for any stretch of a run: it is published here, once per turn that ends, so a reader can
      // tell "nobody woke her" from "she was working on something". Pending delivery is neither - the next turn's
      // `thinking` follows immediately, and publishing `idle` between two back-to-back turns would report a stillness
      // that never happened.
      if (this.pump.hasExecutionInFlight) this.#activity.transition("busy");
      else if (!this.pump.hasPendingDelivery) this.#activity.transition("idle");
    }
  }

  async #appendToolSpeechVoiceIfNeeded(text: string, fromToolSpeech: boolean, markSent: () => void): Promise<void> {
    if (!fromToolSpeech || this.voiceSink === undefined) return;
    await this.voiceSink.append(text.normalize("NFC"));
    markSent();
  }

  /**
   * Re-reads this turn's model selection unless STOP seals the turn first.
   *
   * <p>
   * This is the turn's only suspension point between "this turn exists" and "Pi is prompted", and awaiting it plainly
   * left that window open: a STOP landing here resolved the turn's own cancellation while the turn stood still, and
   * the turn then resumed into `subscribe` and `sendUserMessage` - a prompt handed to a session STOP had already
   * sealed. Its listener was revoked moments later by the `finally` below, so nothing was left observing what Pi did
   * with that message. Racing the two makes the seal and the reload mutually exclusive.
   * </p>
   *
   * @returns `false` when STOP sealed this turn during the reload; the caller must then end the turn unobserved
   * without prompting Pi.
   */
  async #reloadModelSelectionUnlessSealed(cancelled: Promise<void>): Promise<boolean> {
    if (this.reloadModelSelection === undefined) return true;
    // A reload that fails keeps its own meaning: an unusable selection fails the turn and the pump restores this exact
    // batch for the retry. Only the seal outranks it, and only by landing first.
    return await Promise.race([this.reloadModelSelection().then(() => true), cancelled.then(() => false)]);
  }

  /** Evidence loss invalidates the live gate but must not stall Pi/STOP control. */
  #emitLiveEvidence(emit: (sink: CompanionLiveSourceEvidenceSink) => void): void {
    try {
      if (this.liveSourceEvidence !== undefined) emit(this.liveSourceEvidence);
    } catch {
      /* intentionally observational */
    }
  }
}

function isExactBatchMessage(message: unknown, expectedBatch: string): boolean {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const record = message as Readonly<{ role?: unknown; content?: unknown }>;
  if (record.role !== "user") return false;
  // Pi's `sendUserMessage(string)` canonicalizes its payload to exactly this
  // single text block. Reject any additional, non-text, or string-shaped
  // content: a matching part is not proof that this exact batch was consumed.
  return (
    Array.isArray(record.content) &&
    record.content.length === 1 &&
    !!record.content[0] &&
    typeof record.content[0] === "object" &&
    !Array.isArray(record.content[0]) &&
    (record.content[0] as Readonly<{ type?: unknown; text?: unknown }>).type === "text" &&
    (record.content[0] as Readonly<{ text?: unknown }>).text === expectedBatch
  );
}

/**
 * What this turn was made of, in the pump's own kind names, sorted.
 *
 * <p>
 * The delivery record's `carried` field: a reader reconciling a lost bubble against a turn has to be able to say WHICH
 * turn lost it. `carried: ["execution_receipt"]` is a turn that carried only an outcome; `carried:
 * ["execution_receipt", "world_fact"]` is the same outcome with the Mod's HUD line riding beside it.
 * </p>
 */
function carriedFactKinds(batch: PendingBatch): readonly string[] {
  return Object.freeze([...new Set(batch.facts.map((fact) => String(fact.kind)))].sort());
}

/**
 * The authenticated cause a turn answered, as a live-evidence identity: the last player input's own event id when the batch
 * carried the person's word, otherwise the last event's id.
 *
 * <p>
 * IT DECIDES NOTHING. It is the cause an evidence record attests (`companion-live-source-attestation.ts` digests it), so a
 * run can say WHICH authenticated fact a turn answered. Whether a turn may present is the batch's own identity
 * (`beginPlayerBatch`), which no fact can speak for - the model may answer a clock mark, and the player is owed that answer
 * exactly as much as the answer to their own question.
 * </p>
 */
function canonicalCauseEventId(batch: PendingBatch): string | undefined {
  const playerCauses = batch.events
    .filter((event) => event.kind === "player_input")
    .map((event) => event.input?.eventId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (playerCauses.length > 0) return playerCauses.at(-1);
  return batch.events.at(-1)?.eventId;
}

/**
 * What the turn's bubble answer contributes to its delivery record: the bubble when one left, and the NAME of the
 * withholding when none did.
 *
 * `deliverTurn` used to answer `null` for five different endings, so this record had nothing to print but `bubbles: 0`.
 * The spread is a function because the nested choice is a decision the record's writer should not have to make three
 * levels deep inside a template literal.
 */
function turnDeliveryOutcome(turnDelivery: CompanionTurnDelivery | undefined): Readonly<Record<string, unknown>> {
  if (turnDelivery === undefined) return Object.freeze({});
  return turnDelivery.delivered === 1
    ? Object.freeze({ bubble: turnDelivery.bubble })
    : Object.freeze({ withheld: turnDelivery.reason });
}

/** The bubble count the turn answered with, in the unit the player experienced: zero or one. */
function deliveredBubbles(turnDelivery: CompanionTurnDelivery | undefined): number {
  return turnDelivery?.delivered ?? 0;
}

/** Does this turn have a delivery record at all: text to account for, or a bubble that arrived without any? */
function writesTurnDeliveryRecord(
  turnDelivery: CompanionTurnDelivery | undefined,
  assistantTextParts: number,
): boolean {
  return assistantTextParts > 0 || deliveredBubbles(turnDelivery) > 0;
}

/**
 * The bubbles a turn OWED and did not get, keyed by why - the missing half of the `bubbles` count.
 *
 * `bubbles: 0` is TWO different endings and the account could not tell them apart: a turn whose every part the
 * projection withheld, and a turn that spoke no line at all. The first is a delivery gap with a reason and the second is
 * silence, and a reader reconciling `textParts` against `bubbles` had to guess which one it was looking at - measured
 * 2026-11-09 (`round41`): 59 presented pieces across 13 delivery records, and nothing said why the two populations
 * differed.
 *
 * ONE BUBBLE PER TURN, so this answer names AT MOST ONE REASON and its value is always 1. This surface has one channel
 * for a turn (`onFinalText`), so a turn that committed no bubble lost exactly one bubble; a map keyed by every withheld
 * reason would sum to more bubbles than the turn ever owed, and a bubble counted twice is worse than one counted zero
 * times. When several layers withheld the turn's parts, the one named is the layer that withheld the most of them (ties
 * broken by the reason's own spelling, so the record is stable), and the per-part detail stays where it belongs - in
 * `suppressed`, beside the parts it counts.
 */
function bubbleNotDeliveredAccount(
  suppressedByReason: ReadonlyMap<string, number>,
  delivered: number,
  assistantTextParts: number,
): Readonly<Record<string, number>> {
  if (delivered !== 0 || assistantTextParts === 0) return Object.freeze({});
  const [primary] = [...suppressedByReason.entries()].sort(
    ([leftReason, leftCount], [rightReason, rightCount]) =>
      rightCount - leftCount || leftReason.localeCompare(rightReason),
  );
  return primary === undefined ? Object.freeze({}) : Object.freeze({ [primary[0]]: 1 });
}

/**
 * Failure classes that mean "the turn already settled and this native-content
 * presentation is only a tail delivery": the runtime epoch was revoked (STOP /
 * transport loss / teardown -> stale_interruption_admission), the source lineage
 * was revoked or closed (stale_presentation_lineage / uncertain lineage), or the
 * bridge refused the presentation (bridge_rejected).
 * None of them can undo the settled gameplay/receipt cycle; downgrading them
 * keeps a completed turn from being reported as failed because its final text
 * did not land after settlement. Everything else (programming errors) still
 * propagates.
 */
function extractDayStartedFromBatch(
  facts: readonly import("./event-pump-contracts.js").WorldFact[],
): Readonly<{ present: boolean; totalDays: number | null }> {
  const dayStartedFact = facts.find((fact) => fact.kind === "world_fact" && fact.semanticKind === "day_started");
  if (dayStartedFact === undefined) return { present: false, totalDays: null };
  const payload = dayStartedFact.payload;
  const nestedWorld =
    typeof payload.world === "object" && payload.world !== null
      ? (payload.world as Record<string, unknown>)
      : undefined;
  const rawDay = payload.day ?? payload.totalDays ?? nestedWorld?.totalDays;
  const totalDays = typeof rawDay === "number" && Number.isFinite(rawDay) ? Math.trunc(rawDay) : null;
  return { present: true, totalDays };
}

function deliverToolSpeechInTurn(
  input: Readonly<{
    rawText: string;
    settled: boolean;
    silentTerminator: SilentTerminatorSuppression | undefined;
    alreadySpoken: boolean;
    nativeContentObserver: NativeCompanionContentObserver | undefined;
    onSpoken: (spoken: Readonly<{ text: string; bubble: NativeCompanionTurnBubble }>) => void;
  }>,
): CompanionTurnSpeechResult {
  if (input.settled) return Object.freeze({ ok: false as const, reasonCode: "no_active_turn" });
  if (input.silentTerminator !== undefined) {
    return Object.freeze({ ok: false as const, reasonCode: "silent_turn_closed" });
  }
  if (input.alreadySpoken) {
    return Object.freeze({ ok: false as const, reasonCode: "already_spoken_this_turn" });
  }
  if (input.nativeContentObserver === undefined) {
    return Object.freeze({ ok: false as const, reasonCode: NO_NATIVE_PRESENTER });
  }
  const spoken = input.nativeContentObserver.deliverToolSpeech(input.rawText);
  if (spoken.delivered === 0) {
    return Object.freeze({ ok: false as const, reasonCode: spoken.reason });
  }
  input.onSpoken({ text: spoken.text, bubble: spoken.bubble });
  return Object.freeze({ ok: true as const, text: spoken.text, bubble: spoken.bubble });
}

function isUserLifecycleMessage(message: unknown): boolean {
  return (
    typeof message === "object" &&
    message !== null &&
    !Array.isArray(message) &&
    (message as { role?: unknown }).role === "user"
  );
}

function resolveSettledTurnDelivery(
  input: Readonly<{
    toolSpeechBubble: NativeCompanionTurnBubble | undefined;
    lastCommittedBubble: NativeCompanionTurnBubble | undefined;
    silentTerminator: SilentTerminatorSuppression | undefined;
    spokeBeforeTerminator: boolean;
    nativeContentObserver: NativeCompanionContentObserver | undefined;
  }>,
): CompanionTurnDelivery {
  if (input.toolSpeechBubble !== undefined) {
    return Object.freeze({ delivered: 1 as const, bubble: input.toolSpeechBubble });
  }
  if (input.silentTerminator !== undefined && !input.spokeBeforeTerminator) {
    return input.lastCommittedBubble !== undefined
      ? Object.freeze({ delivered: 1 as const, bubble: input.lastCommittedBubble })
      : Object.freeze({ delivered: 0 as const, reason: input.silentTerminator });
  }
  if (input.nativeContentObserver === undefined) {
    return Object.freeze({ delivered: 0 as const, reason: NO_NATIVE_PRESENTER });
  }
  const delivery = input.nativeContentObserver.deliverTurn();
  if (delivery.delivered === 0 && input.lastCommittedBubble !== undefined) {
    return Object.freeze({ delivered: 1 as const, bubble: input.lastCommittedBubble });
  }
  return delivery;
}

function isSettledTailPresentationFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message === "stale_interruption_admission" ||
    message === "stale_presentation_lineage" ||
    message.startsWith("bridge_rejected:") ||
    message === "native_presentation_lineage_mismatch"
  );
}
