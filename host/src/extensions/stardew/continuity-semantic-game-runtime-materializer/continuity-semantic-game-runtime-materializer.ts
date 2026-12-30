import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { pruneGameBuddyOngoingNotes } from "@cortexkit/pi-magic-context/memory";
import {
  publishGameBuddyAuthoredStableCatalog,
  setTurnRecallContext,
  type TurnRecallContext,
} from "@cortexkit/pi-magic-context/tavern";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  type HostNodeAdmissionResult,
  HostNodeAdmissionService,
  type HostNodeAdmissionValidator,
} from "../../../action-execution-coordinator.internal.js";
import { assertNever } from "../../../assert-never.js";
import type { CompanionInterruption } from "../../../companion-interruption.js";
import type { LiveSourceAttester } from "../../../companion-live-source-attestation.js";
import { CompanionLoop, type CompanionTurnVolatileContext } from "../../../companion-loop.js";
import { createCompanionTurnSpeechBridge, createStardewSayTool } from "../../../companion-speech-tool.js";
import {
  COMPANION_REFLECTION_PENDING_FILE,
  reflectCompanionSessionOnce,
} from "../../../composition/companion-session-reflection.js";
import type { ProductionGamePermit } from "../../../continuity-semantic-store/continuity-semantic-production-store.js";
import {
  createEnvironmentFactsRecord,
  type EnvironmentFactsRecordPort,
  environmentFactsRecordPath,
} from "../../../environment-facts-record.js";
import { FACT_PRODUCER, type FactProducer, type WorldFact } from "../../../event-pump.js";
import type { ExpressionTurnGate } from "../../../expression-turn-gate.js";
import { composeWorldState } from "../../../fact-brief.js";
import type { GameConnection, StardewBridgeConnection, StardewTileWorkspace } from "../../../game-connection.js";
import type {
  GameIntegrationAdapter,
  IntegrationActionPolicy,
  IntegrationActionRegistration,
  IntegrationStateView,
} from "../../../game-integration-adapter.js";
import { MY_WORK_NODE_BUCKETS } from "../../../game-lookup.js";
import { createGameOperationalGateEvidenceProjection } from "../../../game-operational-gate-evidence.js";
import { createMaterializedGameCompanionRuntime } from "../../../game-runtime-fixed-tools.internal.js";
import type { HostGameLifecycleSnapshot } from "../../../game-status/game-status.js";
import {
  ACTION_CLEARABLE_MODAL_TYPES,
  DISMISSIBLE_MODAL_TYPES,
  formatGameEnvironmentFacts,
} from "../../../game-world-vocabulary.js";
import {
  CompanionHostService,
  createGamePresentationAdmissionProvider,
  GameTurnLineageTracker,
} from "../../../host-service.js";
import { identityProfileMetadata } from "../../../identity-profile.js";
import { createProgramEventDeliveryLedger, type ProgramSnapshotStaleness } from "../../../program-event-delivery.js";
import {
  CAP_SETTLED_FAILURE_CODE_ROOM,
  createProgramSettlementReporter,
  MAX_SETTLED_FAILURE_CHARS,
  PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND,
  type SettledProgramAnswer,
  watchProgramSettlement,
} from "../../../program-settlement-digest.js";
import {
  type InFlightProgrammeReading,
  isTerminalProgramStatus,
  MAX_PROGRAM_STATUS_WAIT_MS,
  type PlanAnswerNode,
  type PlanBatchAnswer,
  type ProgramStatusProgress,
  type ProgramStatusWaitBound,
  type ProgramStatusWaitFacts,
  planBatchAnswer,
  programStatusProgress,
  readInFlightProgrammes,
  waitForTerminalProgramStatus,
  withProgramStatusWaitSignal,
} from "../../../program-status-wait.js";
import type { ProviderEventObserver } from "../../../provider-event-relay.js";
import {
  createRunTrace,
  describeTraceFailure,
  RUN_SPAN_NAMES,
  RUN_TRACE_FILE_NAME,
  type RunTrace,
  startRunTraceFile,
  tracedStep,
} from "../../../run-trace.js";
import type { RuntimeSession } from "../../../runtime.js";
import { resolveRuntimePaths } from "../../../runtime-identity.js";
import { SaveVisitStore, saveVisitStorePath } from "../../../save-visit-store.js";
import { type CompanionLocale, resolveCompanionLocale } from "../../../settings/player-preference-store.js";
import { buildGameSurfaceAuthoredCatalog } from "../../../tavern/catalog-service.js";
import type { ChatVoiceSpeechPublisher } from "../../../voice.js";
import {
  consumeGameVoicePresentationAttachment,
  type GameVoicePresentationAttachment,
} from "../../../voice-gateway-client.js";
import {
  type ActionRegistration,
  type BodyNodeAdmissionChallenge,
  type BodyNodeAdmissionResult,
  type BodyProgramCandidateRequest,
  type BodyProgramEventsRequest,
  type BodyProgramPriority,
  type BodyProgramStatusRequest,
  type BodyProgramStatusResult,
  type BodyProgramSubmitResult,
  bodyProgramNodeStateVerdict,
  type FarmhandPolicyIdentity,
  OBSERVATION_LOOK,
  type Snapshot,
  validateBodyProgramCandidateRequest,
  validateBodyProgramEventsResult,
  validateBodyProgramStatusResult,
  validateBodyProgramStopResult,
  validateBodyProgramSubmitResult,
} from "../bridge/protocol.js";
import { isValidClearPathKindsSpec } from "../bridge/protocol-body-program.js";
import type { GameRuntimeBindingExecution } from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.internal.js";
import {
  createStableGameRuntimeBindingIdentity,
  createStardewRecoveryBindingContext,
  readStardewRecoveryBindingContext,
} from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.js";
import {
  createFarmhandCompanionPresentationPort,
  createFarmhandCompanionStatusPresenter,
  createFarmhandPresentationEpochAdmission,
  createFarmhandSystemNoticePresenter,
  type FarmhandPresentationBridge,
} from "../farmhand-companion-presentation.js";
import { appendPhysicalFrictionObservations } from "../physical-friction-ledger.js";
import { installStardewActionPolicyCatalogue } from "../stardew-action-policy-install.js";
import {
  describeRefusalRemedy,
  type RefusalBlockerClass,
  refusalBlockerClass,
  STARDEW_REFUSAL_VOCABULARY,
} from "../stardew-action-remedy.js";
import { MAX_GAME_SNAPSHOT_PROJECTION_BYTES } from "../bridge/snapshot-projection.js";
import { createMaterializerExperienceBridge } from "../stardew-experience-summary.js";
import { boundObservedSnapshot } from "../stardew-observation-budget.js";
import { materializeAuthenticatedStardewLaunchPorts } from "../stardew-integration-launcher-body-program.internal.js";
import { StardewLogicalActionRecoveryJournal } from "../stardew-logical-action-recovery-journal.js";
import {
  type BodyProgramNodeCatalogue,
  type BodyProgramRefusal,
  bodyProgramNodeAdmissionRefusal,
  bodyProgramPreflightRefusal,
  bodyProgramRefusalText,
} from "../tools/body-program-preflight.js";
import {
  type CompiledPlan,
  compilePlanScript,
  describeEmptyPlanHint,
  legalPlanActionIds,
  lookaheadIneligibility,
  MAX_PLAN_NODES,
  PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES,
  PLAN_SELF_WAIT_BUDGET_MS,
  PLAN_SELF_WAIT_HOLD_MS,
  PLAN_SNAPSHOT_IS_REREAD_AND_OBSERVED_IS_NOT,
  PLAN_TOOL_SLOT_MEANING,
  type PlanObservationReads,
  type PlanScriptRequest,
  type PublishedPlanAction,
  planActionsFromRegistrations,
  planProgramId,
  planSettlementNote,
  planShape,
  planWorkDescription,
} from "../tools/body-program-script.js";
import {
  describeObservedTargetIdHint,
  describeRegionOutsideDiscoveryRadius,
  describeTileSownTwiceHint,
  joinPlanHints,
} from "../tools/body-program-script-reads.js";
import { planRefusalAnswer as shapePlanRefusalAnswer } from "../tools/plan-refusal-shape.js";
import {
  type GameRuntimeMaterializer,
  type MaterializedGameRuntime,
  materializeExactEnter,
  type OpaqueS4cMaterializationAdmission,
  type RuntimeDisposal,
} from "./continuity-semantic-game-runtime-materializer.internal.js";
import { createGameNoteSaveScope, totalDaysFromSnapshot, totalDaysFromWorldFact } from "./game-note-save-scope.js";
import { createGameRuntimeAttachment } from "./game-runtime-attachment.js";
import { assembleGameRuntimeContext } from "./game-runtime-context-assembly.js";
import { applyPlanBailout, type PlanBailout, planCauseFamily } from "./plan-bailout.js";
import { planAddressedTiles, planStateDiff } from "./plan-state-diff.js";

type BodyProgramPort = ReturnType<typeof materializeAuthenticatedStardewLaunchPorts>["bodyProgram"];
type BodyProgramConsumer = object;
type BodyProgramConsumerRecord = { port: BodyProgramPort; available: boolean; active: number; drained?: () => void };
const bodyProgramConsumers = new WeakMap<BodyProgramConsumer, BodyProgramConsumerRecord>();

/**
 * What a STOP needs to name and cancel the program the companion is running: the mounted port, and the identity the Mod
 * accepted most recently.
 *
 * Held here because the two facts live in different closures - the port is mounted inside the tool factory, and the STOP
 * hook is built where the Host service is constructed - and neither can see the other. Both are per-process facts (one
 * Game runtime per process), so this is not shared mutable state between runtimes.
 */
let mountedBodyProgramPort: BodyProgramPort | undefined;
let lastAcceptedProgramId: string | null = null;
const activeSubmittedProgramIds = new Set<string>();
/**
 * The plans the SETTLEMENT WATCH stopped, by program id.
 *
 * <p>
 * THE WATCH IS WHERE MOST PLANS LIVE. Measured `multiplayer-loop-e8cadd54`: 37 of 39 `stardew_plan_work` calls passed
 * `waitMs: 0`, and a plan that returns immediately never reaches `readStatus()` - the only caller of
 * `applyPlanBailout`. One plan answered `tile_target_absent` six times in a row and the journal recorded not one
 * `body_program_bailed_out`. The decision is the same seam, called from the read the watch already makes.
 * </p>
 */
const watchBailouts = new Map<string, PlanBailout>();
/**
 * THE MAP IS A MEMO FOR PLANS THE WATCH IS STILL POLLING, so it must not outlive them.
 *
 * <p>
 * A plan the watch stopped is re-read immediately (`stopped` below) and that read is terminal, so its entry is deleted on
 * the very next pass - that is the drain. The cap is the second half of the same sentence: a plan that never reports
 * terminal would otherwise sit here for the lifetime of the Host, and `concurrency-hygiene` named exactly that
 * (`module_registry_without_drain`, 2026-12-08). Evicting an entry costs one re-stop attempt at worst: a stop racing a
 * plan that is already stopped re-reads its journal rather than re-running a node, so nothing here is unsafe to forget.
 * </p>
 */
const MAX_TRACKED_BAILOUTS = 256;
let nextLocalProgramStopEpoch = Math.max(1, Date.now());

/** The wire's own maximum page size, so the settled-stamp read reaches a program's tail in the fewest pages. */
const SETTLED_DIGEST_EVENT_PAGE_SIZE = 32;

/**
 * How many event pages the settled-stamp read may walk.
 *
 * Four pages is 128 events: a 16-node plan writes one `accepted` plus a challenge, an admission, a dispatch and a
 * terminal per node - about 65 - so the tail of every plan `plan_work` can produce is reachable. The bound exists so a
 * journal that answers pages forever cannot hold the digest's composition open.
 */
const MAX_SETTLED_DIGEST_EVENT_PAGES = 4;

export function shouldTerminateAsyncPlanTurn(
  facts: Readonly<{
    accepted: boolean;
    planStatus: "compiled" | "partial";
    waited: boolean;
    isWorldOpenedTurn: boolean;
    settled?: boolean;
    detachedForInterruption?: boolean;
  }>,
): boolean {
  if (facts.detachedForInterruption === true) return facts.accepted;
  const stillInFlight = facts.settled === false;
  return (
    facts.accepted && facts.planStatus === "compiled" && (!facts.waited || stillInFlight) && facts.isWorldOpenedTurn
  );
}

function asyncPlanToolReturn<T extends Record<string, unknown>>(answer: T, terminate: boolean): T {
  return terminate ? Object.freeze({ ...answer, terminate: true }) : answer;
}

function optionalPriorityFields(priority: BodyProgramPriority): Readonly<{ priority?: BodyProgramPriority }> {
  return priority === "normal" ? {} : { priority };
}

function echoStatusReading(recorded: BodyProgramStatusResult["snapshot"]): BodyProgramStatusResult {
  return Object.freeze({
    code: recorded === null ? "not_found" : "found",
    snapshot: recorded,
    programs: null,
    programCount: 0,
  });
}

/**
 * The immediate return a background submission gets, or `undefined` when this call does not take that arm.
 *
 * `whyBackground` is which fact made the priority `background`: the caller asked for it, or this layer inferred it from
 * `waitMs: 0` on a multi-node plan. The answer's `waitReason` names that fact instead of always saying
 * `background_requested`, because a reader (and the model) cannot tell a request it made from one made for it, and the
 * two differ in exactly the thing the reason code is for.
 *
 * THE `terminate` HINT IS THE BATCH'S DECISION, NOT THIS TOOL'S. Pi ends a turn early only when EVERY finalized result
 * in the batch carries `terminate` (`@earendil-works/pi-agent-core` `types.d.ts`: "Early termination only happens when
 * every finalized tool result in the batch sets this to true"), so a plan submitted beside another call keeps the turn
 * running - which is the safe direction: a turn that does not end shows up in the next answer, while a turn this tool
 * cannot end must never be treated as ended. The world fact that opens the next turn is published by the settlement
 * path, so nothing is lost when the hint does not take effect here.
 */
function tryBackgroundImmediateReturn<TAnswer extends Record<string, unknown>>(
  params: unknown,
  effectivePriority: BodyProgramPriority,
  whyBackground: PlanSelfWaitReason,
  accepted: boolean,
  planStatus: "compiled" | "partial",
  recorded: BodyProgramStatusResult["snapshot"],
  nodes: readonly BodyProgramCandidateRequest["nodes"][number][],
  waitControl: Readonly<{ isWorldOpenedTurn?: () => boolean }>,
  answerOf: (answer: PlanBatchAnswer, beside?: Readonly<Record<string, unknown>>) => TAnswer,
): TAnswer | undefined {
  const waitMs = isRecord(params) ? (params as { waitMs?: number }).waitMs : undefined;
  if (effectivePriority !== "background" || typeof waitMs === "number") return undefined;
  return asyncPlanToolReturn(
    answerOf(planBatchAnswer(nodes, recorded, recordedNodesProgress(recorded)), {
      waited: false,
      waitReason: whyBackground,
      priority: effectivePriority,
    }),
    shouldTerminateAsyncPlanTurn({
      accepted,
      planStatus,
      waited: false,
      isWorldOpenedTurn: waitControl.isWorldOpenedTurn?.() ?? false,
    }),
  );
}

/**
 * Companion presentation locale used when no frontend-set language preference
 * has been injected yet. Existing callers predate the Tavern language
 * preference store; production wiring injects the stored preference.
 */

function notifyTerminalSettledNodes(
  onSettledProgramNodes:
    | ((nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[]) => void)
    | undefined,
  terminality: string,
  nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
): void {
  if (terminality === "terminal") onSettledProgramNodes?.(nodes);
}

/**
 * Creates the fixed production S4c materializer. This is construction-zone-only:
 * the eventual composer invokes it inside the live S4b one-shot callback after
 * durable prepare. No facade/model/Mod-wire configuration reaches this factory.
 */
function createBodyProgramTools(
  consumer: BodyProgramConsumer,
  connection: GameConnection,
  mountedPolicy: IntegrationActionPolicy,
  retainedPolicyIdentity: FarmhandPolicyIdentity,
  runTrace: RunTrace,
  announceSettledFact: (fact: WorldFact) => void,
  /**
   * The Host's own stable name for this Game session - the one component a compiled plan's identity cannot derive from
   * the snapshot, because `snapshotRevision` restarts at 0 in every session. See `planProgramId`.
   */
  sessionToken: string,
  waitControl: Readonly<{
    activePlanWaitDetachers: Set<() => void>;
    isPlayerInterruptionTurn: () => boolean;
    isWorldOpenedTurn?: () => boolean;
    hasPendingPlayerInput?: () => boolean;
  }> = {
    activePlanWaitDetachers: new Set(),
    isPlayerInterruptionTurn: () => false,
    isWorldOpenedTurn: () => false,
    hasPendingPlayerInput: () => false,
  },
  onSettledProgramNodes?: (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
  ) => void,
): readonly ToolDefinition[] {
  /**
   * The census the last submission of this session bought, so the next one reads the world instead of re-reading it.
   *
   * <p>
   * Held here rather than beside the connection because it is the PLAN TOOL'S reading: what it says is "this is the
   * frame my own last submission compiled against", and no other caller of `observe` may answer for it. Two submissions
   * of one turn therefore cost one census, and the account is still the tool's own (`PLAN_ENTRY_CENSUS_REUSE_MS`).
   * </p>
   */
  let planEntryCensus: PlanEntryCensus | undefined;
  const withPort = async <TResult>(
    request: Record<string, unknown>,
    validateRequest: (value: Record<string, unknown>) => string | null,
    validateResult: (value: Record<string, unknown>) => string | null,
    call: (port: BodyProgramPort) => Promise<TResult>,
  ): Promise<TResult> => {
    if (validateRequest(request) !== null) throw new Error("invalid_body_program_tool_arguments");
    const record = bodyProgramConsumers.get(consumer);
    if (record === undefined || !record.available) throw new Error("action_program_runtime_unavailable");
    record.active += 1;
    try {
      const result = await call(record.port);
      if (!isRecord(result) || validateResult(result) !== null) throw new Error("body_program_protocol_invalid");
      return Object.freeze(result) as TResult;
    } finally {
      record.active -= 1;
      if (!record.available && record.active === 0) record.drained?.();
    }
  };
  const invoke = async <TResult>(
    request: Record<string, unknown>,
    validateRequest: (value: Record<string, unknown>) => string | null,
    validateResult: (value: Record<string, unknown>) => string | null,
    call: (port: BodyProgramPort) => Promise<TResult>,
  ) => toolResult(await withPort(request, validateRequest, validateResult, call), null);
  /**
   * The settled-plan ledger. One per runtime, never global: the exactly-once claim is about what THIS session did
   * (`createProgramSettlementReporter`).
   */
  const settlement = createProgramSettlementReporter(announceSettledFact);
  /**
   * What this runtime's connection has already been delivered, per program (`program-event-delivery.ts`). One per
   * runtime, beside the settlement ledger: the cursors belong to THIS session's journal, and program ids repeat.
   */
  const eventDelivery = createProgramEventDeliveryLedger();

  /**
   * The Mod's own stamp of the moment it closed this program's journal, or `null` when it cannot be read.
   *
   * The Mod stamps every journal event with `atMs` (`BodyProgramJournalEvent.AtMs`: the moment it appended the event,
   * on its own monotonic clock), and the LAST event it appended for a program is the one that settled it - there is no
   * program-level settlement event, only `node_completed`/`node_skipped`/`node_settled`/`stopped`/`abandoned`. The
   * reader is a cursor page, so reaching the tail means walking it; the walk is bounded because a 16-node plan writes
   * about 65 events. Past the bound the stamp is `null` rather than the newest one seen: "the newest I could read" is
   * not when the program settled, and a Host clock would measure the bridge instead of the game.
   */
  const readProgramSettledAtMs = async (programId: string): Promise<number | null> => {
    let cursor = 0;
    for (let page = 0; page < MAX_SETTLED_DIGEST_EVENT_PAGES; page += 1) {
      const request = { programId, cursor, pageSize: SETTLED_DIGEST_EVENT_PAGE_SIZE };
      const read = await withPort(request, validateEventsRequest, validateBodyProgramEventsResult, (port) =>
        port.events(request),
      );
      if (read.code !== "found" || read.events.length === 0) return null;
      const last = read.events[read.events.length - 1];
      if (last === undefined) return null;
      if (read.events.length < SETTLED_DIGEST_EVENT_PAGE_SIZE) return last.atMs;
      cursor = read.nextCursor;
    }
    return null;
  };

  /**
   * Follow one submitted program to its terminal state, so the digest arrives without the companion asking.
   *
   * NOT awaited: `plan_work` must return as soon as the Mod accepts, because the control points that make a body
   * program interruptible (`program_stop`, steering) live in the turn such a wait would hold. This watch is the
   * background half - the Mod's later terminal states become ONE fact on the pump, and a session whose port drained
   * ends it (`stillWatching`), so nothing polls a runtime that is gone.
   */
  const startSettlementWatch = (programId: string, nodes: readonly PlanAnswerNode[]): void => {
    void watchProgramSettlement({
      read: async () => {
        const record = bodyProgramConsumers.get(consumer);
        if (record === undefined || !record.available) throw new Error("action_program_runtime_unavailable");
        const result = await record.port.status({ programId });
        programStatusProgress.observe(result);
        eventDelivery.observeStatus(result);
        if (isTerminalProgramStatus(result)) {
          // THE DRAIN: a terminal status is the thing this entry was memoising.
          watchBailouts.delete(programId);
          return result;
        }
        // A PROGRAM THIS HOST IS ANSWERING INSIDE A TOOL CALL IS NOT THE WATCH'S TO STOP: the held wait makes the same
        // decision a few lines above with the answer it is about to compose (`ProgramSettlementHold`).
        if (settlement.heldByToolCall(programId) || watchBailouts.has(programId)) {
          return result;
        }
        const decided = await applyPlanBailout({
          programId,
          nodes,
          read: async () => result.snapshot,
          stop: async (request) => {
            const live = bodyProgramConsumers.get(consumer);
            if (live === undefined || !live.available) return undefined;
            return await live.port.stop(request);
          },
          nextStopEpoch: () => (nextLocalProgramStopEpoch += 1),
        });
        if (decided === null) return result;
        if (watchBailouts.size >= MAX_TRACKED_BAILOUTS) {
          const oldest = watchBailouts.keys().next();
          if (!oldest.done) watchBailouts.delete(oldest.value);
        }
        watchBailouts.set(programId, decided);
        // ONE RE-READ, so the watch's terminal observation is the journal the stop left behind rather than the one that
        // prompted it: every step that never ran is `cancelled` there, which is what the settlement digest composes from.
        const stopped = await record.port.status({ programId });
        programStatusProgress.observe(stopped);
        return stopped;
      },
      onSettled: async (status) => {
        // Already delivered - by this pump, or by a tool call that held the turn and answered this program itself. The
        // page read below is a bridge round trip, so a program with nothing left to say spends none.
        if (settlement.delivered(programId)) return;
        const settledAtMs = await readProgramSettledAtMs(programId).catch(() => null);
        settlement.report({ programId, settledAtMs, compiled: nodes, status, nowMs: Date.now() });
      },
      stillWatching: () => bodyProgramConsumers.get(consumer)?.available === true,
      // A program this Host is answering inside a tool call is not the watch's to announce (`ProgramSettlementHold`).
      heldByToolCall: () => settlement.heldByToolCall(programId),
    }).catch(() => undefined);
  };

  // ONE submission path, and one tool that reaches it: `stardew_plan_work` compiles a script and hands the program here,
  // so a plan cannot reach the Mod by a route nothing else can see.
  //
  // THE PRECONDITION THAT LET THE HAND-WRITTEN PROGRAM TOOL GO, stated in the field that decided it. Retiring
  // `stardew_submit_action_program` is only defensible because a compiled plan never carries `bindings`:
  // `body-program-script.ts` writes `bindings: Object.freeze({})` on every node it mints (the authored step, the auto-walk
  // approach, the dialogue dismissal, the packed replace) and its one other assignment passes that same empty record
  // through unchanged. `bindings` is the wire's whole mechanism for consuming a producer's fact - a consumer argument name
  // mapped to `{nodeId, factName}` - so an empty record means no plan node consumes anything: facts are resolved at
  // COMPILE time from the snapshot the script read, never from a runtime output.
  //
  // WHAT A PLAN DOES CARRY is dependency and ordering edges: up to two `dependsOn` predecessors (the earlier step on the
  // same tile, and the provider of a place the plan reaches) plus one `orderedAfter` per node. So this delete rests on
  // `bindings` alone and NOT on "one edge per node" - a two-predecessor node is expressible today
  // (`BodyProgramOrderedAfterTests.A3` carries one), a fact-consuming node is not.
  const submitProgram = async (request: BodyProgramCandidateRequest) => {
    if (!isBodyProgramCandidateRequest(request)) throw new Error("invalid_body_program_tool_arguments");
    const preflight = bodyProgramSubmissionRefusal(connection, mountedPolicy, retainedPolicyIdentity, request.nodes);
    if (preflight !== null) throw new Error(preflight);
    // ONE ASK, AND ONE READ OF THE PUMP'S OWN SOURCE (`readInFlightProgrammes`, inside it): the plan this Host is about
    // to submit would be QUEUED behind the programme that still has nodes, so it runs at least one node later than the
    // snapshot it was written from. `lookaheadIneligibility` is the rule that says which actions cannot survive that gap;
    // until this call existed nothing asked it, and a `sleep` composed ahead could end a day the body had not finished.
    const ahead = planLookaheadRefusalForSubmission(connection.state, request.nodes);
    if (ahead !== null) return toolResult(ahead, null);
    const result = await invoke(request, validateBodyProgramCandidateRequest, validateBodyProgramSubmitResult, (port) =>
      port.submit(request),
    );
    // Only a recorded program gives the watch anything to follow; a rejected candidate leaves none.
    const details: unknown = result.details;
    const code = isRecord(details) ? details.code : undefined;
    if (code === "accepted" || code === "idempotent") {
      activeSubmittedProgramIds.add(request.programId);
      startSettlementWatch(request.programId, request.nodes);
    }
    return result;
  };
  return Object.freeze([
    Object.freeze(
      defineTool({
        name: STARDEW_PLAN_WORK_TOOL_NAME,
        label: STARDEW_PLAN_WORK_TOOL_NAME,
        // The unit the 2026-10-21 measurement asked for: one model round-trip per PIECE OF WORK, not per step, and the
        // only tool that reaches the Mod's program journal. A plan script is how the companion says "all of it, in this
        // order" without paying a decision between steps; it is compiled here and submitted as ONE program, so the Mod's
        // journal, admission and recovery see exactly what a hand-written program gave them. The script is not a macro
        // action: it names actions the Mod's Body Program catalog accepts and real snapshot targets, so "water the three by
        // the door, leave the far ones" stays expressible, and nothing executes against physics until the Mod runs the
        // admitted nodes.
        description: planWorkDescription(readPlanActions(connection)),
        parameters: planToolParameters(),
        execute: async (_toolCallId, params) => {
          const actions = readPlanActions(connection);
          // THE WORLD THE PLAN IS WRITTEN AGAINST, kept: it is the "before" half of the generic state diff the answer
          // owes, and it is the same reading the compiler used - not a second one taken later (plan-state-diff.ts).
          //
          // AND IT IS BOUGHT AT ENTRY (`readPlanEntrySnapshot`), because one submission is a question about the world as
          // it is now: the cache this line used to read was the event pump's aged look, so a plan written after her own
          // batch had cleared a strip was compiled against the trees it had already felled (`2a38ff31`). The census that
          // reading leaves is handed to the next submission, which is what makes a resubmitted script cost one map read
          // instead of two (`PLAN_ENTRY_CENSUS_REUSE_MS`).
          const entry = await readPlanEntrySnapshot(connection, planEntryCensus);
          planEntryCensus = entry.census;
          const before = entry.snapshot;
          const compiled = compilePlanScript(readPlanScriptRequest(params), {
            snapshot: before,
            actions,
            tileWorkspace: readLiveTileWorkspace(connection),
          });
          // The run artifact keeps the script, the snapshot it read and the program it produced, so a plan that
          // failed can be replayed and audited without guessing what the companion asked for.
          const span = runTrace.begin("plan.script", {
            scriptSource: compiled.scriptSource,
            snapshotRevision: compiled.snapshotRevision ?? -1,
            producedProgram: compiled.status === "refused" ? "" : JSON.stringify(compiled.program),
          });
          // A PARTIAL PLAN HAS A PROGRAM, so the run artifact records it like one (`producedProgram` above): the artifact's
          // job is to say what would run, and a plan half of which runs is not the same reading as a refusal with nothing
          // behind it.
          if (compiled.status === "refused") {
            span.end({ reasonCode: compiled.reasonCode });
            return planRefusalResponse(compiled, actions);
          }
          const nodes = compiled.program.nodes;
          const programId = planProgramId(sessionToken, compiled.snapshotRevision, nodes);
          const intent = readPlanIntent(params);
          const clearPathKinds = readPlanClearPathKinds(params);
          const preSubmitRefusal = checkPreSubmitPlanGates({
            params,
            nodes,
            parentSpan: span,
            programId,
            snapshotRevision: compiled.snapshotRevision,
          });
          if (preSubmitRefusal !== null) return preSubmitRefusal;
          const effectivePriority = resolveSubmittedPriority(params, waitControl, programId, nodes.length);
          try {
            if (shouldStopActivePlan(params, programId, nodes))
              await stopBodyPrograms(mountedBodyProgramPort, nextLocalProgramStopEpoch + 1);
            const submitted = await submitProgram(
              buildPlanSubmitRequest(programId, nodes, effectivePriority, clearPathKinds),
            );
            const code = submitted.details.code;
            if (typeof code !== "string") throw new Error("body_program_protocol_invalid");
            span.end({ programId, submitted: code, layoutFactsAbsent: compiled.layoutFactsAbsentCount });
            const accepted = code === "accepted" || code === "idempotent";
            if (accepted) {
              programStatusProgress.annotateProgram(
                programId,
                intent,
                nodes.map((node) => ({ nodeId: node.nodeId, actionId: node.actionId })),
                undefined,
                effectivePriority,
              );
            }
            // The Mod refused the candidate outright: nothing of this plan is in the world, so there is no program
            // identity to record and no settlement to read. Its own code is the reason, and the compiler's account of
            // every call she wrote travels beside it.
            if (!accepted)
              return planDetails({
                accepted,
                submitted: code,
                planStatus: compiled.status,
                programId,
                snapshotRevision: compiled.snapshotRevision,
                // WHY, in the Mod's own words. Without it the answer is one word - `rejected` - and the node, the rule
                // and the detail that would let her fix the plan are all on the other side of the bridge.
                ...planRefusalAnswer(submitted.details.verification, code),
                ...layoutFactsNote(compiled),
                ...autoWalkNote(compiled),
              });
            // AWAITED, because the original design says so and the shape drifted away from it.
            //
            // `design/architecture/game-runtime-hierarchical-proposal.md` writes the intended surface as
            // `await game.act("till_soil", tile, …)` and says a short dynamic wait belongs to the LOCAL controller,
            // "not worth waking the model for". What shipped instead returns `accepted` immediately, so the model's only
            // way to learn the outcome is `program_status` - and a blocking wait there costs a whole model round trip.
            //
            // Measured 2026-11-03 (`round29`): 25 plans, 48 `program_status` calls, `waitMs` median 30,000 (the cap),
            // 29 of 48 asking >= 25 s, 248 s blocked = 28% of wall time. The physical work really takes those seconds;
            // what is waste is re-entering the model between the submit and the outcome.
            //
            // The wait is NOT a new mechanism: it is the same reader, the same cap and the same progress ledger the
            // status tool uses, so a plan that outlives the bound returns exactly what a status call would have.
            //
            // And the cap is deliberately NOT lowered: `program-status-wait.ts` records that answering instantly put the
            // model in an 84-call loop (round4, 459 s) because "it did not finish" is not something a caller can act on.
            // Recorded the moment the Mod accepts it: this is the identity a STOP has to name, and nothing else in the
            // Host knows which program is currently in the world.
            lastAcceptedProgramId = programId;
            /**
             * THE BAIL-OUT THIS CALL DECIDED, if it decided one: at most one per submission, because a stopped program has
             * nothing left to decide about and a second stop would answer about a journal already settled.
             */
            let bailout: PlanBailout | null = null;
            /**
             * One answer shape for both branches: the batch's own settlement, its remaining count, and one row per node
             * the caller wrote, at the index it wrote it. A caller never has to match an `executionId` to know what
             * became of step 3.
             *
             * `world` is the two readings the diff is made of - the snapshot this plan was compiled against and one taken
             * NOW - so "what did my plan change" is answered from readings the Host already holds.
             */
            const answerOf = (answer: PlanBatchAnswer, beside: Readonly<Record<string, unknown>> = {}) =>
              planDetails(
                planWorkAnswer({
                  compiled,
                  programId,
                  submitted: code,
                  accepted,
                  answer,
                  beside,
                  bailout,
                  world: Object.freeze({ before, after: readLiveSnapshot(connection) }),
                }),
              );
            /**
             * The clock for the read that produced this answer. `observe` is the ledger `stardew_action_program_status`
             * reports from, so a node cannot have one elapsed time in this answer and another in that one; a second
             * observation of the same payload returns the same anchor.
             *
             * THIS IS ALSO WHERE A PLAN STOPS ITSELF (`plan-bailout.ts`): every poll of the held wait reads the journal,
             * and the same blocker answering twice with nothing proved in between is the plan telling the Host the rest of
             * it cannot run. The read comes FIRST because the stop destroys the evidence it needs - after it, a node that
             * never ran and one cancelled mid-run are both `cancelled`.
             */
            const readStatus = async () => {
              const result = await withPort(
                { programId },
                validateStatusRequest,
                validateBodyProgramStatusResult,
                (port) => port.status({ programId }),
              );
              programStatusProgress.observe(result);
              if (bailout !== null || isTerminalProgramStatus(result)) return result;
              const decided = await applyPlanBailout({
                programId,
                nodes,
                read: async () => result.snapshot,
                stop: async (request) => {
                  const port = bodyProgramConsumers.get(consumer);
                  if (port === undefined || !port.available) return undefined;
                  return await port.port.stop(request);
                },
                nextStopEpoch: () => (nextLocalProgramStopEpoch += 1),
              });
              if (decided === null) return result;
              bailout = decided;
              activeSubmittedProgramIds.delete(programId);
              // ONE RE-READ, so the answer describes the journal the stop left behind: every step that never ran is
              // `cancelled`, the program is terminal, and `bailout.notExecuted` names them from the reading above.
              const stopped = await withPort(
                { programId },
                validateStatusRequest,
                validateBodyProgramStatusResult,
                (port) => port.status({ programId }),
              );
              programStatusProgress.observe(stopped);
              return stopped;
            };
            // WHEN THIS CALL RETURNS, FOR WHICH PLAN.
            //
            // The first version blocked until the program settled, to save one model round trip. It did save that -
            // measured, polling fell from 48 calls to 4 - and it took away the control points that make a body program
            // usable: while the call is held the model cannot stop, append or redirect, so `program_stop` is
            // unreachable exactly when it is needed, and a player's steering message waits behind the call. A companion
            // you cannot interrupt mid-swing is not this product - so waiting became opt-in, and a caller that wanted the
            // settled answer had to name `waitMs`. It then paid 10.1 s of delivery (median, `round84`) to learn two
            // seconds later what the call it had already made would have answered.
            //
            // Neither extreme is right, because the population is not one shape: measured `round84`, 33 of 59
            // programmes were 1-3 nodes and a plan executes in 1-4 s, so for most of her work the turn boundary costs
            // more than the work. EVERY plan is therefore held, and what ends the hold is the PLAN'S OWN SILENCE
            // (`planSelfWaitDecision`: a window of `PLAN_SELF_WAIT_BUDGET_MS` renewed by every step that finishes, and a
            // total of `PLAN_SELF_WAIT_HOLD_MS` no renewal crosses) rather than a node count. The node count was the
            // first rule and `round94`/`round95` is what it cost: nine holds spent 6,000 ms on one-node plans whose own
            // action ran 6.9 s to 328 s, and every one of them came back with a word.
            //
            // This is the opposite of a lookahead: nothing is planned before the result exists. And the wait is NOT a new
            // mechanism: it is the same reader, the same cap and the same progress ledger the status tool uses, so a plan
            // still running when the hold ends returns exactly what a status call would have - `waited.settled: false`,
            // the node it is on, and the publication that ends it.
            const { waitMs } = params as { waitMs?: number };
            const backgroundReturn = tryBackgroundImmediateReturn(
              params,
              effectivePriority,
              // WHICH FACT MADE IT BACKGROUND: the caller's own `priority`, or the inference below it.
              planSelfWaitReasonForBackground(readPlanPriority(params)),
              accepted,
              compiled.status,
              submitted.details.snapshot,
              nodes,
              waitControl,
              answerOf,
            );
            if (backgroundReturn !== undefined) return backgroundReturn;
            const selfWait = planSelfWaitDecision(waitMs);
            if (!selfWait.wait) {
              const recorded = submitted.details.snapshot;
              return asyncPlanToolReturn(
                answerOf(
                  planBatchAnswer(
                    nodes,
                    recorded,
                    programStatusProgress.observe(echoStatusReading(recorded))?.nodes ?? [],
                  ),
                  {
                    waited: false,
                    waitReason: selfWait.reasonCode,
                    ...optionalPriorityFields(effectivePriority),
                  },
                ),
                shouldTerminateAsyncPlanTurn({
                  accepted,
                  planStatus: compiled.status,
                  waited: false,
                  isWorldOpenedTurn: waitControl.isWorldOpenedTurn?.() ?? false,
                }),
              );
            }
            const startedAtMs = Date.now();
            // THE PROGRAM THIS CALL HOLDS, taken before the first read and released on every path. The watch started by
            // `submitProgram` cannot help seeing the terminal state this call is waiting for, so while the hold is out it
            // keeps polling and announces nothing (`ProgramSettlementHold`): one settlement, one turn.
            const delivery = settlement.holdDelivery(programId);
            const waitDetachController = new AbortController();
            const detachWait = () => waitDetachController.abort("player_interruption");
            waitControl.activePlanWaitDetachers.add(detachWait);
            try {
              const first = await readStatus();
              const settled =
                !isTerminalProgramStatus(first) && waitControl.hasPendingPlayerInput?.() === true
                  ? Object.freeze({
                      result: first,
                      waited: Object.freeze({
                        terminality: "active" as const,
                        unreadable: null,
                        snapshotChanged: false,
                        unsettled: null,
                        detached: true,
                      } satisfies ProgramStatusWaitFacts),
                    })
                  : await withProgramStatusWaitSignal(waitDetachController.signal, async () =>
                      isTerminalProgramStatus(first)
                        ? Object.freeze({
                            result: first,
                            waited: Object.freeze({
                              terminality: "terminal" as const,
                              unreadable: null,
                              snapshotChanged: false,
                              // The first read already proved the plan stopped, so there is nothing left to wait on - the same
                              // `null` the wait's own derivation answers for every terminal read.
                              unsettled: null,
                            } satisfies ProgramStatusWaitFacts),
                          })
                        : await waitForTerminalProgramStatus(readStatus, first, planWorkWaitBound(selfWait.bound)),
                    );
              // The model is being handed this settlement in the result of this call, so the pump owes no fact for it.
              // A wait that gave up claims nothing and the watch delivers the plan when it does settle.
              if (settled.waited.terminality === "terminal") {
                delivery.answerInTool();
                await refreshPostSettlementSnapshot(connection, before);
              }
              const detachedForInterruption = "detached" in settled.waited && settled.waited.detached === true;
              const extras = await settleWaitExtras(consumer, programId, effectivePriority, settled.waited);
              const settledAnswer = planBatchAnswer(
                nodes,
                settled.result.snapshot,
                programStatusProgress.observe(settled.result)?.nodes ?? [],
              );
              notifyTerminalSettledNodes(onSettledProgramNodes, settled.waited.terminality, settledAnswer.nodes);
              return asyncPlanToolReturn(
                answerOf(settledAnswer, {
                  // What the wait itself PROVED, on every arm: `settled` is true only when the read it ended on said the
                  // plan stopped, `waitedMs` is how long this call held the turn, and `snapshotChanged` answers whether the
                  // journal published anything while it did. "Still running" and "I could not read your plan" therefore
                  // never arrive in the same shape.
                  waited: Object.freeze({
                    ...settled.waited,
                    settled: settled.waited.terminality === "terminal",
                    waitedMs: Math.max(0, Date.now() - startedAtMs),
                  }),
                  ...extras,
                }),
                shouldTerminateAsyncPlanTurn({
                  accepted,
                  planStatus: compiled.status,
                  waited: true,
                  settled: settled.waited.terminality === "terminal",
                  isWorldOpenedTurn: waitControl.isWorldOpenedTurn?.() ?? false,
                  detachedForInterruption,
                }),
              );
            } finally {
              waitControl.activePlanWaitDetachers.delete(detachWait);
              delivery.release();
            }
          } catch (error) {
            span.end({ reasonCode: "plan_submission_failed" });
            throw error;
          }
        },
      }),
    ),
    Object.freeze(
      defineTool({
        name: "stardew_plan_shape",
        label: "stardew_plan_shape",
        // The per-action tools that used to carry a generated schema are gone, so this is where their shapes live now:
        // one read-only answer per action (or per family) instead of ninety-five schemas in every context.
        description:
          "Read what a plan step must supply for one action, or for every plannable action of one family: the argument names with their types and, where the Mod declares a closed set, its values, plus the resource the action claims and the output facts a later step can bind. Read-only, so it changes nothing; ask it when you are unsure what builder.<actionId> takes instead of guessing and being refused. Pass all needed `actionIds` in one call (or issue multiple `family` / sibling read calls in parallel in the same turn) instead of one action per turn. It also answers equipment: `toolRequirement` is the tool the surface declares the action needs (`category`, the surface's own `upgradeRequirement` word and the upgrade-level range that satisfies it) or `tool_requirement_undeclared` when the surface says nothing about a tool for it, and `toolSlotMeaning` says what a `slot` argument holds. `builder.equipFor(<actionId>, <target>)` is that answer, not a step: pass the target you are about to act on and it returns the pack slot the action's own `slot` argument must name, writing nothing, or refuses by name when the action takes no `slot` (`water_crop` equips its own can), when only the Mod's handler knows the tool, or when no pack slot holds it.",
        parameters: planShapeParameters(),
        execute: async (_toolCallId, params) => {
          const request = readPlanShapeRequest(params);
          const shape = planShape(readPlanActions(connection), request);
          if (!shape.ok)
            return planDetails({
              reasonCode: shape.reasonCode,
              // What the caller actually sent, so a wrong parameter name is one turn to fix instead of nine guesses.
              received: request.received,
              ...(shape.legalActionIds === undefined ? {} : { legalActionIds: shape.legalActionIds }),
              ...(shape.legalFamilies === undefined ? {} : { legalFamilies: shape.legalFamilies }),
            });
          // `toolSlotMeaning` stays as the FALLBACK for an argument the surface describes nothing about. The
          // authoritative word for any particular action is that action's own `arguments[].description`, carried from
          // the Mod's declaration through the wire - so this field shrinking to a fallback is the point, not a loss.
          return planDetails(formatPlanShapeDetails(shape.actions));
        },
      }),
    ),
    Object.freeze(
      defineTool({
        name: "stardew_action_program_status",
        label: "stardew_action_program_status",
        // The siblings described themselves with their own names, which is zero information (measured: an agent
        // reading this list could not tell what any of the three was for).
        //
        // `progress` is what a caller reads when it wants to know whether the plan is still moving: it exists because
        // the result used to give it nothing to size a decision with - measured 2026-11-02, 65 status calls spent 281 s
        // of a 24-minute run.
        //
        // And it is a DIAGNOSTIC, which the text has to say or the tool gets used as a progress bar: `plan_work` returns
        // as soon as the plan is accepted, so the settlement arrives as an execution receipt on the pump
        // (`host-service.ts` `acceptIntegrationFact`) rather than by asking here. Measured 2026-11-03 (`round29`): 48
        // calls, `waitMs` median 30,000 (the cap), 248 s blocked - the description advertised waiting, so it waited.
        description:
          'One submitted plan\'s journal state and its `progress`: `total`, `settled`, `remaining`, `running` (dispatched, receipt owed), `queued`, and `current` with `observedInStateMs` - how long this Host has watched that node in its state, so `0` means it has just appeared. This is a DIAGNOSTIC, not a progress bar: a plan\'s progress reaches you as receipts, so read this when a settlement you expected never arrived, or when a step looks stuck - not after every submission. `waitMs` is a rare opt-in that holds your turn until the plan settles or the bound expires: `waited.terminality` is what the last read PROVED (`terminal`, `active`, or `unknown` when the answer could not be classified at all) and `waited.unreadable` names what could not be read, so "it is still running" and "I could not read your plan" are never the same answer; `waited.snapshotChanged: false` means nothing moved, and `waited.unsettled` names what is still holding the wait - the plan, the node it is on, and the publication that ends it (`node_receipt`, `node_dispatch` or `program_terminal`). While it holds the turn you cannot stop, append or steer, so leave it out unless this turn genuinely needs the settled answer. `staleSnapshotReplaced` means the journal answered once from a state it had already moved past (`stale_snapshot:eventHighWater=N;delivered=M`) and this answer is the current re-read, so you are reading the plan\'s real state; `staleSnapshot` means the answer in front of you IS that older snapshot because the re-read did not catch up, so `state` describes where the plan was at N and must not be read as its current state.',
        // Mounted from session start so `tools[]` stays byte-identical across the session (preserving KV prefix cache).
        parameters: bodyProgramToolParameters("stardew_action_program_status"),
        execute: async (_toolCallId, params) => {
          if (!isBodyProgramStatusRequest(params)) throw new Error("invalid_body_program_tool_arguments");
          const { waitMs } = params as { waitMs?: number };
          const request = { programId: params.programId };
          // Every read passes through the observation ledger, every poll the wait makes included, so a node's clock
          // runs from when this Host first watched it in that state - not from when this particular call started.
          const read = async () => {
            const result = await withPort(request, validateStatusRequest, validateBodyProgramStatusResult, (port) =>
              port.status(request),
            );
            programStatusProgress.observe(result);
            return result;
          };
          /**
           * One read, plus the question a single read cannot answer: is this snapshot older than what this
           * connection has ALREADY been delivered for the program?
           *
           * `program-event-delivery.ts` holds the watermark and says why the two can disagree. The read that is
           * behind is not shown: the Mod composes its answer from the journal state it publishes, and the next read
           * is usually current again, so one re-read is the difference between reporting a finished plan as running
           * and answering it.
           */
          const readTracked = async () => {
            const result = await read();
            return Object.freeze({ result, staleness: eventDelivery.observeStatus(result) });
          };
          const first = await readTracked();
          const tracked = first.staleness === null ? first : await readTracked();
          // A lagging answer is kept as a FACT even when the re-read replaced it: the whole point is that the Mod's
          // journal can answer from a state it has already moved past, and a repair nobody can see is how that went
          // unnoticed (`stale_snapshot:eventHighWater=626;delivered=633` on a plan that had already settled).
          const staleness = Object.freeze({
            current: tracked.staleness,
            replaced: tracked.staleness === null ? first.staleness : null,
          });
          // Omitted or zero keeps the old behaviour exactly: one read, return. Only a caller that asked to wait
          // pays for the loop, so no existing path gets slower or starts blocking.
          if (waitMs === undefined || waitMs === 0 || isTerminalProgramStatus(tracked.result))
            return toolResult(
              tracked.result,
              null,
              planAnswerReading(
                tracked.result,
                programStatusProgress.observe(tracked.result),
                settlement.settled(params.programId),
              ),
              staleness,
            );
          const delivery = settlement.holdDelivery(params.programId);
          try {
            const outcome = await waitForTerminalProgramStatus(read, tracked.result, waitMs);
            // The same contract the plan tool's held turn keeps: this call is handing the settlement to the model, so the
            // watch must not announce it as well. A wait that expires claims nothing and the watch still delivers.
            if (outcome.waited.terminality === "terminal") delivery.answerInTool();
            return toolResult(
              outcome.result,
              outcome.waited,
              planAnswerReading(
                outcome.result,
                programStatusProgress.observe(outcome.result),
                settlement.settled(params.programId),
              ),
              Object.freeze({ current: eventDelivery.observeStatus(outcome.result), replaced: null }),
            );
          } finally {
            delivery.release();
          }
        },
      }),
    ),
    Object.freeze(
      defineTool({
        name: "stardew_action_program_events",
        label: "stardew_action_program_events",
        // Same defect as `_status`, and this one is the plan's own event log: the old text sold it as the way "a
        // running plan can be followed", which is a progress bar by another name - the receipts already do that.
        description:
          "One page of a submitted plan's event log: a bounded record per node transition, in order - the detail behind an outcome, not the outcome itself. It is a log to read when something needs explaining (a step that failed, a skip, a settlement you expected and never got), not a progress bar: do NOT poll it - the plan's steps reach you as receipts on their own. Page with cursor + pageSize; the returned cursor continues the read.",
        // Mounted from session start so `tools[]` stays byte-identical across the session (preserving KV prefix cache).
        parameters: bodyProgramToolParameters("stardew_action_program_events"),
        execute: async (_toolCallId, params) => {
          if (!isBodyProgramEventsRequest(params)) throw new Error("invalid_body_program_tool_arguments");
          const page = await invoke(params, validateEventsRequest, validateBodyProgramEventsResult, (port) =>
            port.events(params),
          );
          // A page states how far into the journal the Mod had already gone when it answered, which is a delivery
          // this Host now holds. `program-event-delivery.ts` compares later status snapshots against it.
          eventDelivery.observeEvents(params.programId, page.details);
          return page;
        },
      }),
    ),
    Object.freeze(
      defineTool({
        name: "stardew_action_program_stop",
        label: "stardew_action_program_stop",
        description:
          "Explicitly stop an active submitted program (or 'all' active programs) cleanly at the Mod stop fence when replacing, cancelling, or decluttering background work.",
        parameters: Type.Object(
          {
            programId: Type.String({
              pattern: "^(?:all|[A-Za-z0-9_-]{1,128})$",
              description: "Specific programId to stop, or 'all' to stop every currently active program.",
            }),
          },
          { additionalProperties: false },
        ),
        execute: async (_toolCallId, params) => {
          if (!isRecord(params) || typeof params.programId !== "string")
            throw new Error("invalid_body_program_tool_arguments");
          const record = bodyProgramConsumers.get(consumer);
          if (record === undefined || !record.available) throw new Error("action_program_runtime_unavailable");
          const targetIds =
            params.programId === "all"
              ? [
                  ...new Set([
                    ...programStatusProgress.inFlight().programmes.map((entry) => entry.programId),
                    ...activeSubmittedProgramIds,
                  ]),
                ]
              : [params.programId];
          const stopped: unknown[] = [];
          for (const targetId of targetIds) {
            nextLocalProgramStopEpoch += 1;
            const res = await stopSingleBodyProgram(record.port, targetId, nextLocalProgramStopEpoch, true);
            stopped.push(res);
          }
          return toolResult(Object.freeze({ stoppedCount: stopped.length, results: stopped }), null);
        },
      }),
    ),
  ]);
}

/**
 * The action vocabulary the plan builder exposes: the registrations the Mod's Body Program catalog accepts as
 * executable, with the argument names each one declares. `planActionsFromRegistrations` applies the same gates the Mod's Body Program
 * catalog projection does - the lifecycles it admits, the execution kind, and the argument contract - so a generated
 * method cannot name an action a program may not carry, and a generated argument list cannot drift from the
 * surface. There is no hand-written per-action recipe here.
 */
function readPlanActions(connection: GameConnection): readonly PublishedPlanAction[] {
  return planActionsFromRegistrations(readCatalogRegistrations(connection));
}

function readCatalogRegistrations(connection: GameConnection): readonly ActionRegistration[] {
  const state = (connection as { state?: { catalogRegistrations?: readonly ActionRegistration[] } }).state;
  return state?.catalogRegistrations ?? [];
}

/** The current Mod snapshot: a plan script reads the world as the Mod last published it. */
function readLiveSnapshot(connection: GameConnection): Snapshot | null {
  const state = (connection as { state?: { snapshot?: Snapshot | null } }).state;
  return state?.snapshot ?? null;
}

/** Refreshes the cached snapshot after a plan settles when the Mod has not pushed a newer revision yet. */
async function refreshPostSettlementSnapshot(connection: GameConnection, before: Snapshot | null): Promise<void> {
  const refreshWorld = (connection as StardewBridgeConnection).observe;
  if (typeof refreshWorld !== "function") return;
  const currentAfter = readLiveSnapshot(connection);
  if (currentAfter !== null && before !== null && currentAfter.revision > before.revision) return;
  try {
    await refreshWorld.call(connection, OBSERVATION_LOOK.full, "model");
  } catch {
    // Best-effort post-settlement refresh; never drop the settled program receipt on transient refresh failure.
  }
}

/**
 * THE WORLD A PLAN IS WRITTEN AGAINST, bought at entry because a submission is a question about the world NOW.
 *
 * <p>
 * THE DEFECT THIS REPLACES. The compile read whatever snapshot the connection held - the event pump's aged look, or the
 * last manual `stardew_observe` - so a companion that had just cleared a batch of trees wrote its next plan against the
 * PRE-clear world and missed exactly the tiles it had emptied: measured `2a38ff31` (three tree tiles), and `7d0055b5`
 * and `dfee20d0` the same shape. The cache was never this tool's to trust, and `stardew_look_up` had the same hole
 * closed one commit before this (`3d7fea8d5`): a question about the world buys the observation it asks about.
 * </p>
 *
 * <p>
 * ONE OBSERVATION, THROUGH THE DOOR `stardew_observe` USES (`StardewBridgeConnection.observe`), billed to `model`
 * because she asked. The answer is admitted into the connection state by the receive path, so the reading returned here
 * is the one that observation left behind - never a second read of a cache that may have moved under it.
 * </p>
 *
 * <p>
 * ONE CENSUS PER TURN (`PLAN_ENTRY_CENSUS_REUSE_MS`), because the second submission of one turn's work asks a question
 * the first one's census already answered: what a plan needs is rows newer than the BODY'S OWN WORK (`2a38ff31`), and a
 * body that has recorded nothing since that census has not moved the world its rows describe. The census the last
 * submission bought therefore travels with the session and is reused while the connection still holds that frame, no
 * receipt is newer than it, and the reading is no older than one turn's tool-call gap. MEASURED
 * `multiplayer-loop-80299603`: 38 submissions bought 38 censuses, and the model's own count read 61 against 18
 * `stardew_observe` calls.
 * </p>
 *
 * <p>
 * A FAILED REFRESH IS NOT THE WORLD. Compiling against the cache is the defect itself (`g43cross`: three 60-second
 * timeouts and revision 383 served as today's world), so the failure refuses by name and no plan is compiled. A
 * connection that publishes no `observe` at all is a different fact - an adapter without the route - and degrades
 * exactly as every plan did before this function existed: the cache is all there is.
 * </p>
 */
export async function readPlanEntrySnapshot(
  connection: GameConnection,
  census?: PlanEntryCensus,
): Promise<Readonly<{ snapshot: Snapshot | null; census: PlanEntryCensus | undefined }>> {
  const held = (): Readonly<{ snapshot: Snapshot | null; census: PlanEntryCensus | undefined }> =>
    Object.freeze({ snapshot: readLiveSnapshot(connection), census });
  const observe = (connection as StardewBridgeConnection).observe;
  if (typeof observe !== "function") return held();
  if (census !== undefined && planEntryCensusIsTheWorld(connection, census)) return held();
  try {
    await observe.call(connection, OBSERVATION_LOOK.full, "model");
  } catch (error) {
    throw new Error(`plan_entry_observation_failed:${error instanceof Error ? error.message : String(error)}`);
  }
  const snapshot = readLiveSnapshot(connection);
  return Object.freeze({
    snapshot,
    census: snapshot === null ? undefined : Object.freeze({ revision: snapshot.revision, atMs: Date.now() }),
  });
}

/**
 * WHAT ONE SUBMISSION'S CENSUS LEFT, and how long it answers the next submission: the revision its rows were cut at,
 * and the moment that reading was admitted.
 */
export type PlanEntryCensus = Readonly<{ revision: number; atMs: number }>;

/**
 * ONE CENSUS PER TURN, NOT ONE PER SUBMISSION - how long the reading a submission bought stays the reading the next one
 * compiles against.
 *
 * <p>
 * MEASURED `multiplayer-loop-80299603`: 38 `stardew_plan_work` submissions bought a census each, and the model's own
 * censuses plus the plan tool's read 61 against 18 `stardew_observe` calls - a submission arriving a moment after
 * another, with nothing executing in between, paid a whole map read for an answer it already held.
 * </p>
 *
 * <p>
 * THE BOUND IS THE TURN, and it is the reading `g43cross` left behind: three 60-second provider timeouts served the same
 * rows as "today's world". A plan submission waits on a model round-trip, and during that wait the game clock turns, crops
 * change and another farmhand acts - none of which publishes a receipt to this body. Five seconds is one turn's
 * tool-call gap: long enough for the resubmission it exists for, short enough that a reading from an older turn asks
 * again.
 * </p>
 */
export const PLAN_ENTRY_CENSUS_REUSE_MS = 5_000;

/**
 * Whether the census one submission bought is still this turn's reading of the world.
 *
 * <p>
 * Three facts, each from its own owner: the connection still holds the frame that census admitted (the receive path is
 * the one that replaces it), the Mod's own ledger has recorded no dispatch or receipt since (a receipt's `revision` is
 * the world's revision at that moment, and it is the statement that this body's work may have moved the rows), and the
 * reading is no older than `PLAN_ENTRY_CENSUS_REUSE_MS`. Anything else is a new question and asks the world.
 * </p>
 */
function planEntryCensusIsTheWorld(connection: GameConnection, census: PlanEntryCensus): boolean {
  if (Date.now() - census.atMs > PLAN_ENTRY_CENSUS_REUSE_MS) return false;
  const snapshot = readLiveSnapshot(connection);
  if (snapshot === null || snapshot.revision !== census.revision) return false;
  const state = (connection as { state?: { latestReceipt?: { revision?: number } | null } }).state;
  return (state?.latestReceipt?.revision ?? 0) <= census.revision;
}

/**
 * WHAT THIS SESSION HAS READ, per map, beside the snapshot it is merged against.
 *
 * <p>
 * A snapshot family only publishes targets inside the Mod's discovery radius, so a target outside it is in no family at
 * all - and the compiler read that silence as "measured, and empty". The rectangle query is the one read that reaches
 * such a tile, and the workspace is every rectangle she asked for (`StardewTileWorkspace`), not the last one: reading a
 * second area no longer erases the first. Same shape `readLiveSnapshot` has: the connection's own state, absent when the
 * session never asked.
 * </p>
 */
function readLiveTileWorkspace(connection: GameConnection): StardewTileWorkspace | null {
  const state = (connection as { state?: { tileWorkspace?: StardewTileWorkspace } }).state;
  return state?.tileWorkspace ?? null;
}

function readPlanScriptRequest(value: unknown): PlanScriptRequest {
  if (!isRecord(value) || typeof value.script !== "string" || value.script.trim().length === 0)
    throw new Error("invalid_body_program_tool_arguments");
  return Object.freeze({ script: value.script });
}

function readPlanIntent(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.intent !== "string") return undefined;
  const trimmed = value.intent.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, 80);
}

function readPlanClearPathKinds(value: unknown): string | undefined {
  if (!isRecord(value) || value.clearPathKinds === undefined) return undefined;
  if (typeof value.clearPathKinds !== "string" || !isValidClearPathKindsSpec(value.clearPathKinds)) {
    throw new Error("invalid_body_program_tool_arguments:clearPathKinds");
  }
  return value.clearPathKinds.trim();
}

function buildPlanSubmitRequest(
  programId: string,
  nodes: readonly BodyProgramCandidateRequest["nodes"][number][],
  priority: BodyProgramPriority,
  clearPathKinds: string | undefined,
): BodyProgramCandidateRequest {
  return {
    programId,
    nodes,
    ...(priority === "normal" ? {} : { priority }),
    ...(clearPathKinds === undefined ? {} : { clearPathKinds }),
  };
}

function readPlanPriority(value: unknown): BodyProgramPriority | undefined {
  if (!isRecord(value) || typeof value.priority !== "string") return undefined;
  if (value.priority === "background" || value.priority === "normal" || value.priority === "foreground") {
    return value.priority;
  }
  return undefined;
}

/**
 * The shape selector, bounded to the surface's own id grammar: a selector is echoed in the reason code and lands in the
 * run trace, so it may not carry arbitrary text.
 */
function readPlanShapeRequest(
  value: unknown,
): Readonly<{ actionIds?: readonly string[]; family?: string; received: readonly string[] }> {
  if (!isRecord(value)) throw new Error("invalid_body_program_tool_arguments");
  const received = Object.freeze(Object.keys(value));
  // A caller that names one action writes `actionId`; the tool's own schema says `actionIds`. Measured on a live run:
  // nine calls sent `{actionId: "sleep"}` and every one was refused with a bare `plan_shape_selector_invalid`, because
  // this reader and `PlanShapeRequest` disagreed by a plural and TypeScript could not see it (every field optional, so
  // `{actionId}` is assignable to `{actionIds?}`). Accept both spellings; the answer keeps one shape.
  const named = value.actionIds === undefined ? value.actionId : value.actionIds;
  const list = named === undefined ? undefined : Object.freeze(Array.isArray(named) ? [...named] : [named]);
  const family = value.family;
  if (list !== undefined && (list.length === 0 || !list.every(isPlanSelector)))
    throw new Error(`invalid_body_program_tool_arguments:received=${received.join("+") || "none"}`);
  if (family !== undefined && !isPlanSelector(family)) throw new Error("invalid_body_program_tool_arguments");
  return Object.freeze({
    ...(list === undefined ? {} : { actionIds: list }),
    ...(family === undefined ? {} : { family }),
    received,
  });
}

function isPlanSelector(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,127}$/u.test(value);
}

const SHARED_PLAN_DESCRIPTION_MIN_CHARS = 120;

function nextSharedDescriptionKey(usedKeys: Set<string>, argName: string): string {
  if (!usedKeys.has(argName)) return argName;
  let suffix = 2;
  while (usedKeys.has(`${argName}_${String(suffix)}`)) suffix += 1;
  return `${argName}_${String(suffix)}`;
}

function collectSharedPlanDescriptions(actions: readonly PublishedPlanAction[]): {
  textToKey: Map<string, string>;
  shared: Record<string, string>;
} {
  const counts = new Map<string, { count: number; argName: string }>();
  for (const action of actions) {
    for (const arg of action.arguments) {
      if (typeof arg.description !== "string" || arg.description.length < SHARED_PLAN_DESCRIPTION_MIN_CHARS) continue;
      const existing = counts.get(arg.description);
      counts.set(arg.description, { count: (existing?.count ?? 0) + 1, argName: existing?.argName ?? arg.name });
    }
  }
  const textToKey = new Map<string, string>();
  const shared: Record<string, string> = {};
  const usedKeys = new Set<string>();
  for (const [text, meta] of counts) {
    if (meta.count < 2) continue;
    const key = nextSharedDescriptionKey(usedKeys, meta.argName);
    const refText = `See sharedArgumentDescriptions.${key}.`;
    const netSaved = (meta.count - 1) * text.length - meta.count * refText.length - key.length - 8;
    if (netSaved <= 0) continue;
    usedKeys.add(key);
    textToKey.set(text, key);
    shared[key] = text;
  }
  return { textToKey, shared };
}

/**
 * Hoists repeated long argument descriptions (such as `expectedTargetId` across a whole family) once into
 * `sharedArgumentDescriptions` so family queries stop multiplying identical prose, while single-action queries and
 * unique arguments remain verbatim.
 */
export function formatPlanShapeDetails(actions: readonly PublishedPlanAction[]): Readonly<{
  actions: readonly PublishedPlanAction[];
  sharedArgumentDescriptions?: Readonly<Record<string, string>>;
  toolSlotMeaning: string;
}> {
  if (actions.length <= 1) return Object.freeze({ actions, toolSlotMeaning: PLAN_TOOL_SLOT_MEANING });
  const { textToKey, shared } = collectSharedPlanDescriptions(actions);
  if (textToKey.size === 0) return Object.freeze({ actions, toolSlotMeaning: PLAN_TOOL_SLOT_MEANING });
  const compactedActions = Object.freeze(
    actions.map((action) =>
      Object.freeze({
        ...action,
        arguments: Object.freeze(
          action.arguments.map((arg) => {
            const key = typeof arg.description === "string" ? textToKey.get(arg.description) : undefined;
            return key === undefined
              ? arg
              : Object.freeze({ ...arg, description: `See sharedArgumentDescriptions.${key}.` });
          }),
        ),
      }),
    ),
  );
  return Object.freeze({
    actions: compactedActions,
    sharedArgumentDescriptions: Object.freeze(shared),
    toolSlotMeaning: PLAN_TOOL_SLOT_MEANING,
  });
}

function planDetails(details: Readonly<Record<string, unknown>>) {
  return Object.freeze({
    content: [{ type: "text" as const, text: JSON.stringify(details) }],
    details: Object.freeze(details),
  });
}

/**
 * The most bytes one `stardew_plan_work` answer may spend: `MAX_GAME_SNAPSHOT_PROJECTION_BYTES`, the ceiling the Game
 * surface's own per-turn block has, because it is the same kind of text - a block the model re-reads inside one turn.
 *
 * <p>
 * MEASURED IN RUN 55: 49 submissions produced about 2 MB of tool-result text - 46% of a 4,314,999-byte session - in 43
 * results over 20 KB, the four largest 76, 64, 61 and 56 KB. Every one of them was the program echoed back, and the plan's
 * own shape (`3 wide by 20 long, 60 tiles`) was folded out of the session inside five minutes. There is no alias constant
 * here on purpose: the design names that ceiling, so a second name for it would be a second place to raise.
 * </p>
 */

/**
 * How many tiles one failure group names before `shown N of M` starts counting the rest.
 *
 * A receipt names where the work started, not every tile it did not reach: four coordinates plus the population are enough
 * to recognise the patch, and the rows are readable by id (`stardew_action_program_status`). The bound is inside the line,
 * so the population is never what gets cut.
 */
const MAX_PLAN_FAILURE_TILES = 4;

/** How many actions one failure line names before it counts the rest: the cause is the line, the actions are its subject. */
const MAX_PLAN_FAILURE_ACTIONS = 2;

/** One row of the batch answer: the step's own state, its code, its tile and the proof the Mod attached to it. */
type PlanAnswerNodeRow = PlanBatchAnswer["nodes"][number];

/** What one `stardew_plan_work` submission answers, from the batch's own rows and the compiler's own account. */
export type PlanWorkAnswerInput = Readonly<{
  compiled: Extract<CompiledPlan, { status: "compiled" | "partial" }>;
  programId: string;
  /** The Mod's own code for the submission (`accepted`, `idempotent`, ...). */
  submitted: string;
  accepted: boolean;
  answer: PlanBatchAnswer;
  /** The caller's own additions on the arm it took: `waited`, `waitReason`, `priority`, and the held read's facts. */
  beside?: Readonly<Record<string, unknown>> | undefined;
  /**
   * The same-cause bail-out this submission decided, when it decided one - the plan was stopped, and everything after the
   * root cause's first node was cancelled un-attempted (`plan-bailout.ts`).
   */
  bailout?: PlanBailout | null | undefined;
  /**
   * The two readings the generic state diff is made of: the snapshot the plan was compiled against, and one read when this
   * answer was composed. Both are the Host's own readings; neither is a world query made for the diff.
   */
  world?: Readonly<{ before: Snapshot | null; after: Snapshot | null }> | undefined;
}>;

/**
 * THE ANSWER TO ONE SUBMISSION, composed in one place so its size is a property of one function.
 *
 * <p>
 * IT ANSWERS FOUR QUESTIONS AND NOTHING ELSE: was this accepted, what settled, what failed and why, and what is the one
 * next step. It is not a copy of the program - `nodes[]`, the Mod's status snapshot and the world it changed are what
 * `stardew_action_program_status`, `stardew_action_program_events` and `stardew_observe` are for, and the id it carries is
 * what those readers are keyed by. MEASURED IN RUN 55: 49 of these answers were about 2 MB, 46% of the session, and the
 * plan's own shape was folded out of it within five minutes.
 * </p>
 */
export function planWorkAnswer(input: PlanWorkAnswerInput): Readonly<Record<string, unknown>> {
  const { compiled, programId, submitted, accepted, answer } = input;
  const nodeCount = answer.nodes.length;
  const counts = planNodeCounts(answer.nodes);
  const failures = planFailureGroups(answer.nodes);
  const nextStep = planNextStep(answer.nodes);
  const bailout = input.bailout ?? null;
  const diff =
    input.world === undefined
      ? null
      : planStateDiff(input.world.before, input.world.after, planAddressedTiles(answer.nodes.map((node) => node.tile)));
  const baseAnswer = Object.freeze({
    accepted,
    submitted,
    // THE STATE OF THE COMPILE, beside the Mod's code for the submission: `planStatus` says whether every call she wrote
    // became a step, `submitted` says what the Mod answered.
    planStatus: compiled.status,
    programId,
    // The world her plan was compiled against. A revision she cannot see is a stale coordinate she will act on, and it is
    // the ONE thing the observation block used to carry that cost 24,758 bytes to say.
    snapshotRevision: compiled.snapshotRevision,
    // A PARTIAL PLAN WAS REFUSED IN PART, so the same declared shape travels beside its steps: which clause refused, what
    // it measured and the remedy token. Without it a partial answer says how many steps were dropped and never why.
    ...(compiled.status === "partial" ? { refusal: compiled.refusal } : {}),
    executionPhase: planExecutionPhase(answer.settled, compiled.status),
    settled: answer.settled,
    remaining: answer.remaining,
    ...(!answer.settled || compiled.status === "partial" || bailout !== null
      ? { executionStateNote: planStateNote(answer, compiled, bailout) }
      : {}),
    // ONE LINE, IN THE HARNESS'S REGISTER: what was accepted, how much, and as which program. Measured `round43`: 29 of
    // 96 turns were `stardew_action_program_status` calls, and the paragraph that used to sit here answered them with a
    // description of a message that would arrive instead of the outcome of the call she made (`planSettlementNote`).
    settlementNote: planSettlementNote(nodeCount, programId),
    counts,
    failures: failures.lines,
    failuresCount: failures.total,
    failuresOmitted: failures.total - failures.lines.length,
    // AN EMPTY LIST IS ONE OF THREE ZEROS, and this answer names which: every step succeeded, nothing has stopped yet, or
    // the journal did not list the rows. A bare `[]` would make the three read the same.
    ...(failures.lines.length === 0 ? { noFailures: planNoFailures(counts, answer.remaining) } : {}),
    // ONE next step, from the one table that answers "what can she do about this code" - and `null` when the table knows
    // no countermeasure, which is the same silence `failureWords` keeps rather than an invented instruction.
    ...(failures.total === 0 ? {} : { nextStep }),
    // WHAT WAS STOPPED, AND WHY, when this plan stopped itself: the same cause answered twice with nothing proved in
    // between, so the steps behind it were cancelled before they ran (`plan-bailout.ts`). `notExecuted` is the list the
    // next plan is written from, and it is never folded into `failures`: none of those steps was attempted.
    ...(bailout === null ? {} : { bailout }),
    // WHAT THE WORLD LOOKS LIKE NOW, on the tiles this plan addressed - the generic diff, so a tile she just watered or
    // cleared can be read back instead of being inferred from a step that claims it worked (`plan-state-diff.ts`).
    ...(diff === null
      ? {}
      : {
          tileDiff: diff.tileDiff,
          tileDiffCount: diff.tileDiffCount,
          tileDiffOmitted: diff.tileDiffOmitted,
          ...(diff.tileDiffUnmeasured === null ? {} : { tileDiffUnmeasured: diff.tileDiffUnmeasured }),
          ...(diff.inventoryDiff === null ? {} : { inventoryDiff: diff.inventoryDiff }),
          ...(diff.inventoryDiffUnmeasured === null ? {} : { inventoryDiffUnmeasured: diff.inventoryDiffUnmeasured }),
        }),
    ...stepAccountNote(compiled),
    // What the plan assumed that the snapshot it was compiled against could not answer. Beside the plan rather
    // than in front of it: the warning is a fact the companion learns from, and a plan that blocked on it would
    // leave her no way to say "water them anyway".
    ...layoutFactsNote(compiled),
    ...autoWalkNote(compiled),
    ...snapshotReadsAfterClearNote(compiled),
    ...regionOutsideDiscoveryRadiusNote(compiled),
    ...partialHintNote(compiled),
    ...input.beside,
  });
  return withSettledPlanWorldState(baseAnswer, input.world, answer.settled);
}

function compactWorldStateSummary(fullWorldState: string): string | null {
  const lines = fullWorldState.split("\n");
  if (lines.length < 3 || lines[0] !== "<world-state>") return null;
  const headerAndSummary = lines.slice(0, 3).join("\n");
  return `${headerAndSummary}\n</world-state>`;
}

function withSettledPlanWorldState(
  baseAnswer: Readonly<Record<string, unknown>>,
  world: PlanWorkAnswerInput["world"],
  settled: boolean,
): Readonly<Record<string, unknown>> {
  const after = world?.after ?? null;
  const before = world?.before ?? null;
  if (after === null || typeof after.revision !== "number") return baseAnswer;
  if (!settled && (before === null || after.revision === before.revision)) return baseAnswer;
  const bounded = boundObservedSnapshot(after, after.catalogRevision).snapshot;
  const fullWorldState = composeWorldState({
    snapshot: bounded as unknown as Snapshot,
    revision: after.revision,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
  const candidateFull = Object.freeze({ ...baseAnswer, worldState: fullWorldState });
  if (Buffer.byteLength(JSON.stringify(candidateFull), "utf8") <= MAX_GAME_SNAPSHOT_PROJECTION_BYTES) {
    return candidateFull;
  }
  const compactWorldState = compactWorldStateSummary(fullWorldState);
  if (compactWorldState !== null) {
    const candidateCompact = Object.freeze({ ...baseAnswer, worldState: compactWorldState });
    if (Buffer.byteLength(JSON.stringify(candidateCompact), "utf8") <= MAX_GAME_SNAPSHOT_PROJECTION_BYTES) {
      return candidateCompact;
    }
  }
  return baseAnswer;
}

function partialHintNote(
  compiled: Extract<CompiledPlan, { status: "compiled" | "partial" }>,
): Readonly<{ hint?: string }> {
  const hint = joinPlanHints(
    compiled.status === "partial" ? describeTileSownTwiceHint(compiled) : null,
    describeObservedTargetIdHint(compiled.observedTargetIdReads),
  );
  return hint === null ? {} : Object.freeze({ hint });
}

/**
 * The nodes of one submitted program, counted over ALL of them, in the buckets `MY_WORK_NODE_BUCKETS` declares.
 *
 * <p>
 * THE BUCKET TABLE IS `game-lookup.ts`'s (`MY_WORK_NODE_BUCKETS`), so a state cannot be counted one way here and another
 * way by a reader of the same table. `total` is the program's own size - the count every list in this answer may be
 * a slice of - and the buckets sum to it. `unreadable` is the Host's own `unknown` for a row the journal did not list
 * (`PLAN_NODE_STATE_UNREADABLE`): it is not a wire state, so no bucket may hold it, and a total that could not be reached
 * from its own parts is a count nobody can check.
 * </p>
 */
function planNodeCounts(nodes: readonly PlanAnswerNodeRow[]): Readonly<Record<string, number>> {
  const counts: Record<string, number> = { total: nodes.length };
  for (const [bucket] of MY_WORK_NODE_BUCKETS) counts[bucket] = 0;
  counts.unreadable = 0;
  for (const node of nodes) {
    const bucket = MY_WORK_NODE_BUCKETS.find(([, states]) => states.includes(node.state));
    if (bucket === undefined) counts.unreadable = (counts.unreadable ?? 0) + 1;
    else counts[bucket[0]] = (counts[bucket[0]] ?? 0) + 1;
  }
  return Object.freeze(counts);
}

/** Which of the three zeros an empty failure list is. */
function planNoFailures(
  counts: Readonly<Record<string, number>>,
  remaining: number,
): "all_succeeded" | "nothing_settled_yet" | "rows_unreadable" {
  if ((counts.unreadable ?? 0) > 0) return "rows_unreadable";
  if (remaining > 0) return "nothing_settled_yet";
  return "all_succeeded";
}

/**
 * The steps that stopped without doing what they were told, one bounded line per CAUSE rather than per action or per node.
 *
 * <p>
 * THE CAUSE IS THE MOD'S OWN CODE, TOGETHER WITH THE KIND OF BLOCKER IT NAMES (`refusalBlockerClass`): a plan of eight
 * `cut_weeds` and nine `break_rock` nodes that all answered `no_reachable_approach` has ONE thing wrong with it, and the
 * answer this replaces said it twice - once per action - without naming the reason at all. Grouping by action was the
 * measurable defect: `multiplayer-loop-dd3a784b` queued 17 nodes that all died of `no_reachable_approach` and the model
 * could not read which single fact had answered all of them.
 * </p>
 * <p>
 * THE ACTIONS ARE STILL NAMED, in the line, because they are what the next plan changes: a cause with no step beside it
 * leaves the reader to grep the rows by id. The population is every group the program has (`total`); what does not fit is
 * counted (`failures.length + omitted = total`), and each line states ITS OWN window over its tiles.
 * </p>
 * <p>
 * WHICH STEPS ARE LISTED is the wire's own declaration and not a state list written here
 * (`BODY_PROGRAM_NODE_STATE_VERDICTS`): a step that STOPPED without succeeding. A step still moving has not failed, and
 * the Host's `unknown` is not a failure either - it is `noFailures: rows_unreadable`. A step the bail-out CANCELLED before
 * it ran is not a failure either: it is `bailout.notExecuted`, and this grouping cannot see it.
 * </p>
 */
function planFailureGroups(nodes: readonly PlanAnswerNodeRow[]): Readonly<{ lines: readonly string[]; total: number }> {
  const groups = new Map<
    string,
    {
      reasonCode: string;
      blocker: RefusalBlockerClass | null;
      actions: string[];
      count: number;
      tiles: readonly (readonly [number, number])[];
    }
  >();
  for (const node of nodes) {
    if (bodyProgramNodeStateVerdict(node.state) !== "stopped_without_success") continue;
    // A CANCELLED STEP THAT NAMED NO REASON SAYS NOTHING ABOUT A FAILURE. It is a step the plan (or the player) stopped
    // before it could answer - and when the stop was a same-cause bail-out, the steps that never ran are named by
    // `bailout.notExecuted` instead. Counting them here would answer fifteen attempts that never happened.
    if (node.state === "cancelled" && node.reasonCode === undefined) continue;
    const reasonCode = node.reasonCode ?? "";
    const blocker = refusalBlockerClass(node.reasonCode ?? null);
    const key = `${planCauseFamily(reasonCode)}\u0000${blocker ?? ""}`;
    const group = groups.get(key) ?? {
      reasonCode: planCauseFamily(reasonCode),
      blocker,
      actions: [],
      count: 0,
      tiles: [],
    };
    groups.set(key, {
      reasonCode: group.reasonCode,
      blocker: group.blocker,
      actions: group.actions.includes(node.actionId) ? group.actions : [...group.actions, node.actionId],
      count: group.count + 1,
      tiles: node.tile === undefined ? group.tiles : [...group.tiles, [node.tile.x, node.tile.y] as const],
    });
  }
  // The biggest group first: a plan with one cause answering forty times and two one-offs owes the forty first.
  const all = [...groups.values()].sort(
    (left, right) => right.count - left.count || left.reasonCode.localeCompare(right.reasonCode),
  );
  return Object.freeze({
    lines: Object.freeze(all.slice(0, MAX_PLAN_VERIFICATION_DIAGNOSTICS).map(planFailureLine)),
    total: all.length,
  });
}

/**
 * One failure group as one bounded line: `<code>·<blocker> × <count> (60,18)(61,18)… shown 4 of 6 · <actions>`.
 *
 * THE TILE WINDOW IS CHOSEN SO THE POPULATION ALWAYS FITS and the cause is never what gets cut: the head, the suffix and
 * the actions are built first, then as many tiles as the line's own bound (`MAX_SETTLED_FAILURE_CHARS`) allows are printed.
 * A line that lost its `shown N of M` to the cut would be a list claiming to be the whole of it, and one that lost the code
 * would be the defect this line replaces.
 */
function planFailureLine(
  group: Readonly<{
    reasonCode: string;
    blocker: RefusalBlockerClass | null;
    actions: readonly string[];
    count: number;
    tiles: readonly (readonly [number, number])[];
  }>,
): string {
  const head = `${group.reasonCode === "" ? "step" : group.reasonCode}${group.blocker === null ? "" : `·${group.blocker}`} × ${String(group.count)}`;
  // The actions are named, bounded, and BEFORE the tiles: the window a line was cut to stays the last thing on it, so a
  // reader (and `a_plan_answer_is_a_bounded_slice`) can always tell a complete list from a window.
  const named = group.actions.slice(0, MAX_PLAN_FAILURE_ACTIONS);
  const rest = group.actions.length - named.length;
  const actions = named.length === 0 ? "" : ` · ${named.join(",")}${rest > 0 ? ` +${String(rest)}` : ""}`;
  if (group.tiles.length === 0) return boundedPlanLine(`${head}${actions} (no tile)`);
  const tilesText = (shown: number): string =>
    group.tiles
      .slice(0, shown)
      .map(([x, y]) => `(${String(x)},${String(y)})`)
      .join("");
  const suffix = (shown: number): string => ` shown ${String(shown)} of ${String(group.tiles.length)}`;
  // THE POPULATION IS PAID FOR FIRST. A fixed tile count made the line meet `MAX_SETTLED_FAILURE_CHARS` in
  // `boundedPlanLine`, which cuts the END of the line - and the end is where the population is stated, so a reader got a
  // list of tiles claiming to be the whole of it. The head, the actions and the suffix are built here, one character is
  // held back for the `…` that says more tiles exist, and only what is left is spent on tiles. `boundedPlanLine` still
  // meets the ceiling for a cause too long to leave any room, where it names the cut with `settled_failure_text_capped`.
  const lineHead = `${head}${actions}`;
  const reachable = Math.min(group.tiles.length, MAX_PLAN_FAILURE_TILES);
  let shown = 0;
  for (let candidate = 1; candidate <= reachable; candidate += 1) {
    // THE CEILING IS COMPARED DIRECTLY, IN THE BRANCH THAT STOPS. The budget used to be arithmetic in a `const` outside the
    // loop, which no refusal branch carried: `audit-totality` read it as a cap enforced with no bounded code (measured
    // 2026-12-08, `refusal:...materializer.ts:1331`). Here the window plus its `shown N of M` suffix and the `…` that marks
    // the cut is measured as a length against `MAX_SETTLED_FAILURE_CHARS`, and the loop stops while it still fits - so the
    // ceiling is met by a SHORTER window, never by cutting the sentence that says how many tiles exist.
    if (`${lineHead} ${tilesText(candidate)}${suffix(candidate)}…`.length > MAX_SETTLED_FAILURE_CHARS) break;
    shown = candidate;
  }
  // The marker that says the list is a WINDOW, named so a reader of the branch sees the loss: `omittedTilesMarker` beside a
  // trimmed list is the declaration this line owes, and the audit's capacity class reads the same word rather than guessing
  // from an ellipsis buried in a template.
  const omittedTilesMarker = shown < group.tiles.length ? "…" : "";
  return boundedPlanLine(`${head}${actions} ${tilesText(shown)}${omittedTilesMarker}${suffix(shown)}`);
}

/**
 * One line of this answer, cut at `MAX_SETTLED_FAILURE_CHARS` with the cut marked rather than silent - the digest's own
 * bound, because a plan answer is tool-result text the model re-reads every turn and a line past it is a paragraph.
 */
function boundedPlanLine(line: string): string {
  const capCode = "settled_failure_text_capped";
  if (line.length <= MAX_SETTLED_FAILURE_CHARS) return line;
  return `${line.slice(0, MAX_SETTLED_FAILURE_CHARS - CAP_SETTLED_FAILURE_CODE_ROOM)}\u2026 ${capCode}`;
}

/**
 * THE ONE THING TO DO NEXT, or `null` when the table has no countermeasure for the first failure's code.
 *
 * `describeRefusalRemedy` is the product's single authority for "what can she do about this code" - the tool layer and the
 * live probe both read it (`stardew-action-remedy.ts`) - so this answer may not write a second sentence beside it. The
 * FIRST failure is the one it names, because an answer with two next steps has none.
 */
function planNextStep(
  nodes: readonly PlanAnswerNodeRow[],
): Readonly<{ action: string | null; guidance: string }> | null {
  const first = nodes.find((node) => bodyProgramNodeStateVerdict(node.state) === "stopped_without_success");
  if (first === undefined) return null;
  const remedy = describeRefusalRemedy(first.reasonCode ?? null, first.reasonDetail ?? first.evidence ?? null);
  if (remedy === null) return null;
  return Object.freeze({
    action: remedy.action,
    guidance:
      remedy.guidance.length > MAX_PLAN_VERIFICATION_TEXT_CHARS
        ? `${remedy.guidance.slice(0, MAX_PLAN_VERIFICATION_TEXT_CHARS)}\u2026`
        : remedy.guidance,
  });
}

/** How many of the Mod's diagnostics a refusal repeats; its wire bound allows 64, a plan answer is re-read every turn. */
export const STARDEW_PLAN_WORK_TOOL_NAME = "stardew_plan_work";
export const MAX_PLAN_VERIFICATION_DIAGNOSTICS = 8;

/** How much of one diagnostic's own text a refusal repeats before the cut is marked. */
export const MAX_PLAN_VERIFICATION_TEXT_CHARS = 240;

/**
 * One of the Mod's own diagnostic messages, verbatim, cut at ITS bound (`MAX_PLAN_VERIFICATION_TEXT_CHARS` - wider than a
 * failure line, because the rule's own sentence is the whole of what a refusal can tell her) with the cut marked rather
 * than silent.
 */
function boundedPlanDiagnosticText(value: string): string {
  return value.length > MAX_PLAN_VERIFICATION_TEXT_CHARS
    ? `${value.slice(0, MAX_PLAN_VERIFICATION_TEXT_CHARS)}\u2026`
    : value;
}

/**
 * The Mod's own account of WHY it refused a plan: the node that broke a rule, the rule's code, and its own text.
 *
 * <p>
 * MEASURED at `516e2559`: the Mod answers `submitted: "rejected"` with `details.verification` - the rejected node ids and
 * one diagnostic per violation - and the plan answer carried only `submitted: rejected`. She was handed a refusal with no
 * node, no rule and no detail, so the only correction available to her was to guess.
 * </p>
 *
 * <p>
 * EVERY STRING HERE IS THE MOD'S OWN. This projects, it never rephrases: `code`, `path` and `message` are what the other
 * side wrote. The single change is LENGTH - one message is cut at `MAX_PLAN_VERIFICATION_TEXT_CHARS` with the cut marked,
 * and the list is cut at `MAX_PLAN_VERIFICATION_DIAGNOSTICS` with the population beside it - because a plan answer is
 * tool-result text the model re-reads every turn, and 64 full diagnostics would crowd out the plan itself.
 * </p>
 *
 * <p>
 * WHEN THE FIELD IS ABSENT the answer SAYS SO with the code the Mod answered: `verification_absent:<submitted>` is a
 * statement about THIS answer (a reason exists on the other side and did not arrive here), never a silence that reads as
 * "the Mod gave no reason".
 * </p>
 */
export function planRefusalAnswer(verification: unknown, submitted: string): Readonly<Record<string, unknown>> {
  const record = isRecord(verification) ? verification : undefined;
  const listed = Array.isArray(record?.diagnostics) ? record.diagnostics : [];
  const diagnostics = listed
    .filter(isRecord)
    .map((row) =>
      Object.freeze({
        severity: typeof row.severity === "string" ? row.severity : "",
        code: typeof row.code === "string" ? row.code : "",
        nodeId: typeof row.nodeId === "string" ? row.nodeId : null,
        path: typeof row.path === "string" ? row.path : "",
        message: boundedPlanDiagnosticText(typeof row.message === "string" ? row.message : ""),
      }),
    )
    // A row carrying no code carries no reason, so it is not a diagnostic this answer may present as one.
    .filter((row) => row.code !== "");
  if (diagnostics.length === 0) return Object.freeze({ verificationAbsent: `verification_absent:${submitted}` });
  const shown = Object.freeze(diagnostics.slice(0, MAX_PLAN_VERIFICATION_DIAGNOSTICS));
  // The ids she has to look at, in the Mod's order and without repeats. An empty list is the true answer for a refusal the
  // Mod did not scope to a node, and it sits beside diagnostics that still name the rule. Complete by construction (one
  // entry per distinct rejected node), so its `omitted` is `0` as a measurement rather than a cut.
  const rejectedNodeIds = Object.freeze([
    ...new Set(diagnostics.map((row) => row.nodeId).filter((nodeId): nodeId is string => nodeId !== null)),
  ]);
  return Object.freeze({
    verification: Object.freeze({
      catalogRevision: Number.isSafeInteger(record?.catalogRevision) ? (record?.catalogRevision as number) : null,
      rejectedNodeIds,
      rejectedNodeIdsCount: rejectedNodeIds.length,
      rejectedNodeIdsOmitted: 0,
      diagnostics: shown,
      diagnosticsCount: diagnostics.length,
      diagnosticsOmitted: diagnostics.length - shown.length,
    }),
  });
}

/**
 * WHAT THE HARNESS DID TO HER ARGUMENTS: the ones it read out of the snapshot, and the ones it could not.
 *
 * <p>
 * Both halves are the answer to one question - "which values in this program are not the ones I wrote?" - and each is
 * silent when it is empty, because an ordinary plan should not spend payload saying nothing. `boundFromSnapshot` is the
 * receipt the compiler has always promised in its own docblock and never delivered: a value she copied by hand was
 * REPLACED there, and a model that never learns it keeps paying context for a copy that will be overruled again.
 * `readingsUnmeasured` is the same fact from the other side - the family the snapshot never published, so her number
 * stands unchecked - and `resolvedAfter` is the third answer, the one that makes a chained batch possible: the value is
 * not in the program at all because the BODY answers for it once the node a plan wrote before it has made the target.
 * </p>
 * <p>
 * Both are windows: the list, the population it was cut from, and how many did not fit (`*Omitted`) - `0` there is a
 * measurement, never an absent key, so a reader does not have to compare two lengths to learn the list is whole.
 * </p>
 * <p>
 * `resolvedAtExecution` is the fourth answer and the one measured on `multiplayer-loop-f55e9d21`: a tile holding several
 * chunks of one item offered this side several candidate ids for an argument the BODY mints from the live tile, so the
 * value is omitted and the harness says so - which is also how she learns to stop copying it.
 * </p>
 */
type PlanReadingRecord =
  | Readonly<{
      type: "observation";
      nodeId: string;
      family: string;
      kind: string;
      reading: string;
      tile: string;
    }>
  | Readonly<{
      type: "bound";
      family: string;
      field: string;
      reading: string;
    }>
  | Readonly<{
      type: "atExecution";
      family: string;
      candidates: string;
      reading: string;
      tile: string;
    }>;

const OBSERVATION_READING_LINE =
  /^(?<nodeId>[^:]+):resolved_from_observation=(?<reading>[^;]+);family=(?<family>[^;]+);tile=(?<tile>-?\d+,-?\d+);kind=(?<kind>[^;]+)$/u;
const BOUND_READING_LINE = /^bound=(?<reading>[^;]+);from=snapshot\.(?<family>[^[]+)\[\]\.(?<field>[^;]+)$/u;
const AT_EXECUTION_READING_LINE =
  /^resolved_at_execution=(?<reading>[^;]+);family=(?<family>[^;]+);tile=(?<tile>-?\d+,-?\d+);candidates=(?<candidates>[0-9]+)$/u;

function parsePlanReadingLine(line: string): PlanReadingRecord | null {
  const observation = OBSERVATION_READING_LINE.exec(line);
  if (observation?.groups !== undefined) {
    const fields = observation.groups;
    return Object.freeze({
      type: "observation" as const,
      nodeId: fields["nodeId"] ?? "",
      reading: fields["reading"] ?? "",
      family: fields["family"] ?? "",
      tile: fields["tile"] ?? "",
      kind: fields["kind"] ?? "",
    });
  }
  const bound = BOUND_READING_LINE.exec(line);
  if (bound?.groups !== undefined) {
    const fields = bound.groups;
    return Object.freeze({
      type: "bound" as const,
      reading: fields["reading"] ?? "",
      family: fields["family"] ?? "",
      field: fields["field"] ?? "",
    });
  }
  const atExecution = AT_EXECUTION_READING_LINE.exec(line);
  if (atExecution?.groups !== undefined) {
    const fields = atExecution.groups;
    return Object.freeze({
      type: "atExecution" as const,
      reading: fields["reading"] ?? "",
      family: fields["family"] ?? "",
      candidates: fields["candidates"] ?? "",
      tile: fields["tile"] ?? "",
    });
  }
  return null;
}

function planReadingGroupKey(record: PlanReadingRecord): string {
  switch (record.type) {
    case "observation":
      return `observation|${record.family}|${record.kind}|${record.reading}`;
    case "bound":
      return `bound|${record.family}|${record.field}|${record.reading}`;
    case "atExecution":
      return `atExecution|${record.family}|${record.candidates}|${record.reading}`;
    default:
      return assertNever(record);
  }
}

function compactNodeIdList(nodeIds: readonly string[]): string {
  const runs: string[] = [];
  let startPrefix: string | null = null;
  let startId = "";
  let lastName = "";
  let lastNumber = 0;
  const flush = (): void => {
    if (startPrefix === null) return;
    runs.push(startId === lastName ? startId : `${startId}-${lastName}`);
    startPrefix = null;
  };
  for (const nodeId of nodeIds) {
    const match = /^(?<prefix>\D+)(?<digits>\d+)$/u.exec(nodeId);
    const prefix = match?.groups?.["prefix"] ?? "";
    const digits = match?.groups?.["digits"] ?? "";
    if (prefix === "" || digits === "") {
      flush();
      runs.push(nodeId);
      continue;
    }
    const number = Number(digits);
    if (startPrefix === prefix && nodeId.length === startId.length && number === lastNumber + 1) {
      lastName = nodeId;
      lastNumber = number;
      continue;
    }
    flush();
    startPrefix = prefix;
    startId = nodeId;
    lastName = nodeId;
    lastNumber = number;
  }
  flush();
  return runs.join(",");
}

type ParsedPlanReading = Readonly<{ record: PlanReadingRecord; raw: string }>;

function summarizeObservationReadings(entries: readonly ParsedPlanReading[]): readonly string[] | null {
  const first = entries[0]?.record;
  if (first?.type !== "observation") return null;
  const nodeTiles = new Map<string, Set<string>>();
  for (const { record } of entries) {
    if (record.type !== "observation") return null;
    if (record.family !== first.family || record.kind !== first.kind || record.reading !== first.reading) return null;
    const tiles = nodeTiles.get(record.nodeId) ?? new Set<string>();
    tiles.add(record.tile);
    nodeTiles.set(record.nodeId, tiles);
  }
  if (nodeTiles.size !== entries.length) return null;
  const nodes = [...nodeTiles.keys()];
  const tiles: string[] = [];
  for (const node of nodes) {
    const nodeTileSet = nodeTiles.get(node);
    if (nodeTileSet === undefined || nodeTileSet.size !== 1) return null;
    const tile = [...nodeTileSet][0];
    if (tile === undefined) return null;
    tiles.push(tile);
  }
  return Object.freeze([
    `${compactNodeIdList(nodes)}:resolved_from_observation=${first.reading};family=${first.family};` +
      `kind=${first.kind};tiles=${tiles.join(" ")}`,
  ]);
}

function summarizeBoundReadings(entries: readonly ParsedPlanReading[]): readonly string[] | null {
  const first = entries[0]?.record;
  if (first?.type !== "bound") return null;
  for (const { record } of entries) {
    if (record.type !== "bound") return null;
    if (record.family !== first.family || record.field !== first.field || record.reading !== first.reading) return null;
  }
  return Object.freeze([
    `bound=${first.reading}×${String(entries.length)};from=snapshot.${first.family}[].${first.field}`,
  ]);
}

function summarizeAtExecutionReadings(entries: readonly ParsedPlanReading[]): readonly string[] | null {
  const first = entries[0]?.record;
  if (first?.type !== "atExecution") return null;
  const tiles: string[] = [];
  for (const { record } of entries) {
    if (record.type !== "atExecution") return null;
    if (record.family !== first.family || record.candidates !== first.candidates || record.reading !== first.reading)
      return null;
    tiles.push(record.tile);
  }
  return Object.freeze([
    `resolved_at_execution=${first.reading}×${String(entries.length)};family=${first.family};` +
      `candidates=${first.candidates};tiles=${tiles.join(" ")}`,
  ]);
}

function summarizePlanReadingGroup(entries: readonly ParsedPlanReading[]): readonly string[] | null {
  if (entries.length <= 1) return null;
  const firstType = entries[0]?.record.type;
  if (firstType === undefined) return null;
  switch (firstType) {
    case "observation":
      return summarizeObservationReadings(entries);
    case "bound":
      return summarizeBoundReadings(entries);
    case "atExecution":
      return summarizeAtExecutionReadings(entries);
    default:
      return assertNever(firstType);
  }
}

/**
 * Compact repeated per-node reading lines into one summary per `(field, family, kind, reading)` group.
 *
 * <p>
 * MEASURED (`multiplayer-loop-main-paired-verify-01` L34): `resolvedFromObservation` carried sixteen nearly identical
 * strings for eight nodes - two arguments per node, the same `family=weedTargets;kind=weed` and one `tile=` each - while
 * `resolvedFromObservationCount` was `49`. A unique line is returned verbatim; repeated lines collapse to a concise
 * summary that keeps node ids/ranges, every tile, the exact reading spelling and the original field vocabulary. Anything
 * the parser cannot read or that does not form a safe one-tile-per-node group passes through unchanged.
 * </p>
 */
export function compactPlanReadings(lines: readonly string[]): readonly string[] {
  const parsedLines: Array<Readonly<{ key: string | null; raw: string }>> = [];
  const groups = new Map<string, ParsedPlanReading[]>();
  for (const raw of lines) {
    const record = parsePlanReadingLine(raw);
    if (record === null) {
      parsedLines.push(Object.freeze({ key: null, raw }));
      continue;
    }
    const key = planReadingGroupKey(record);
    parsedLines.push(Object.freeze({ key, raw }));
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [Object.freeze({ record, raw })]);
    else group.push(Object.freeze({ record, raw }));
  }
  const summaries = new Map<string, readonly string[] | null>();
  for (const [key, entries] of groups) summaries.set(key, summarizePlanReadingGroup(entries));
  const emitted = new Set<string>();
  const out: string[] = [];
  for (const line of parsedLines) {
    if (line.key === null) {
      out.push(line.raw);
      continue;
    }
    const summary = summaries.get(line.key);
    if (summary === null || summary === undefined) {
      out.push(line.raw);
      continue;
    }
    if (emitted.has(line.key)) continue;
    emitted.add(line.key);
    out.push(...summary);
  }
  return Object.freeze(out);
}

export function planReadingsNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused") return {};
  const bound =
    compiled.boundFromSnapshotCount === 0
      ? {}
      : {
          boundFromSnapshot: compactPlanReadings(compiled.boundFromSnapshot),
          boundFromSnapshotCount: compiled.boundFromSnapshotCount,
          boundFromSnapshotOmitted: compiled.boundFromSnapshotCount - compiled.boundFromSnapshot.length,
        };
  const unmeasured =
    compiled.readingsUnmeasuredCount === 0
      ? {}
      : {
          readingsUnmeasured: compiled.readingsUnmeasured,
          readingsUnmeasuredCount: compiled.readingsUnmeasuredCount,
          readingsUnmeasuredOmitted: compiled.readingsUnmeasuredCount - compiled.readingsUnmeasured.length,
        };
  const resolved =
    compiled.resolvedAfterCount === 0
      ? {}
      : {
          resolvedAfter: compiled.resolvedAfter,
          resolvedAfterCount: compiled.resolvedAfterCount,
          resolvedAfterOmitted: compiled.resolvedAfterCount - compiled.resolvedAfter.length,
        };
  const observed =
    compiled.resolvedFromObservationCount === 0
      ? {}
      : {
          resolvedFromObservation: compactPlanReadings(compiled.resolvedFromObservation),
          resolvedFromObservationCount: compiled.resolvedFromObservationCount,
          resolvedFromObservationOmitted:
            compiled.resolvedFromObservationCount - compiled.resolvedFromObservation.length,
        };
  const atExecution =
    compiled.resolvedAtExecutionCount === 0
      ? {}
      : {
          resolvedAtExecution: compactPlanReadings(compiled.resolvedAtExecution),
          resolvedAtExecutionCount: compiled.resolvedAtExecutionCount,
          resolvedAtExecutionOmitted: compiled.resolvedAtExecutionCount - compiled.resolvedAtExecution.length,
        };
  return Object.freeze({ ...bound, ...unmeasured, ...resolved, ...observed, ...atExecution });
}

/**
 * THE READING THIS PLAN WAS JUDGED AGAINST, WITH ITS AGE: the tiles, the rectangles, the revision spread, and how far
 * behind the world it plans in that reading is.
 *
 * <p>
 * The revision of a rectangle is RECORDED and never compared (`StardewTileRead.revision`) - a stale read is a permission,
 * not a promise, and the Mod keeps the promise by re-reading the tile when it acts. What that decision owes a reader is
 * this block: a plan whose tiles were read in two different worlds says so (`newestRevision` beside `oldestRevision`)
 * instead of reconciling the difference in silence, and the retention's bound is stated (`rectanglesKept` of
 * `rectanglesBound`) so a tile an old rectangle lost is a named limit rather than a mystery.
 * </p>
 * <p>
 * AND THE AGE IS THE COMPARISON, not two numbers to subtract: `revisionsBehind` is this plan's own `snapshotRevision`
 * minus the newest of those reads, and `readsNote` says both revisions in one sentence - because the decision not to
 * re-read a rectangle she did not ask for leaves the answer as the only place she can learn that the tiles she is
 * planning over are older than the world they are planned in.
 * </p>
 * <p>
 * `superseded` is the one loss and it is proven, not assumed: those tiles were re-measured by the very snapshot this plan
 * was compiled against, so the reading kept for them was withdrawn rather than served - a cleared tile cannot come back as
 * the tree it used to hold. Silent when nothing was read and nothing was withdrawn, because an ordinary plan should not
 * spend payload saying "no observation".
 * </p>
 */
function observationReadsNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused") return {};
  const observation = compiled.observation;
  if (observation.tiles === 0 && observation.supersededCount === 0) return {};
  // THE AGE, AGAINST THE WORLD THIS PLAN WAS COMPILED AGAINST: `newestRevision` alone says which world the tiles came
  // from and leaves the reader to subtract it from `snapshotRevision` by eye - the same two numbers, one subtraction,
  // and the answer is what owes it (a stale read is a permission, so the age is reported rather than acted on).
  const revisionsBehind =
    observation.newestRevision === null ? null : compiled.snapshotRevision - observation.newestRevision;
  return Object.freeze({
    observation: Object.freeze({
      location: observation.location,
      tiles: observation.tiles,
      reads: observation.reads,
      newestRevision: observation.newestRevision,
      oldestRevision: observation.oldestRevision,
      revisionsBehind,
      ...(revisionsBehind === null
        ? {}
        : { readsNote: observationReadsAgeNote(observation, compiled.snapshotRevision, revisionsBehind) }),
      rectanglesKept: observation.rectanglesKept,
      rectanglesBound: observation.rectanglesBound,
      rectanglesDropped: observation.rectanglesDropped,
      ...(observation.supersededCount === 0
        ? {}
        : {
            superseded: observation.superseded,
            supersededCount: observation.supersededCount,
            supersededOmitted: observation.supersededCount - observation.superseded.length,
            supersededNote:
              "these tiles were re-measured by the snapshot this plan compiled against, so the reading you kept for " +
              "them was withdrawn rather than served - observe that tile again if you mean to act on it",
          }),
    }),
  });
}

/**
 * THE AGE OF A READING, IN WORDS: which revision(s) the surviving tiles were read at, which revision the plan's own
 * snapshot is at, and the distance between them.
 *
 * <p>
 * The same two numbers the block carries, said as one sentence, because the subtraction is the answer's to do: a reader
 * who has to compare `oldestRevision`/`newestRevision` against `snapshotRevision` by eye is the defect this closes. A
 * reading at the plan's own revision says so in words rather than as `0`, so "level with the world" cannot read as "no
 * comparison was made".
 * </p>
 */
function observationReadsAgeNote(
  observation: PlanObservationReads,
  snapshotRevision: number,
  revisionsBehind: number,
): string {
  const read =
    observation.oldestRevision === observation.newestRevision
      ? `revision ${String(observation.newestRevision)}`
      : `revisions ${String(observation.oldestRevision)} to ${String(observation.newestRevision)}`;
  return (
    `the tiles you are planning over were read at ${read}, and this plan was compiled against the world at revision ` +
    `${String(snapshotRevision)}` +
    (revisionsBehind > 0
      ? `, so the newest of them is ${String(revisionsBehind)} revision(s) behind it`
      : ": none of them is older than the world it plans in")
  );
}

/**
 * THE TILES THIS SCRIPT CLEARED AND THEN READ AGAIN, named where the model reads the answer.
 *
 * <p>
 * ONE submission compiles against ONE frozen snapshot (`planWorkDescription` teaches it), so a `chop_tree` scheduled
 * earlier in a script does not change `snapshot.observed` later in that same script: the row still says `tree`, and a
 * later pass filtering `occupantKind === "none"` leaves out the tile its own plan just emptied. Measured `2a38ff31`: a
 * plan cleared three trees and then skipped exactly those three tiles (`7d0055b5`, `dfee20d0` the same shape).
 * </p>
 *
 * <p>
 * A CARRIED WARNING, NOT A REFUSAL. The same read is legitimate in plenty of scripts - a clear followed by a walk onto
 * the tile it emptied reads the row for a coordinate, which no clear changes - and a refusal here would refuse work the
 * world would have accepted. What the model cannot do is act on a fact nobody told it, so the answer names the tiles and
 * says in one sentence what the frozen snapshot means (`PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES`, one spelling shared
 * with the compiler that mints the lines, and `PLAN_SNAPSHOT_IS_REREAD_AND_OBSERVED_IS_NOT`, the one spelling of which
 * half of the snapshot the next batch refreshes).
 * </p>
 */
function snapshotReadsAfterClearNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.snapshotReadsAfterClearCount === 0) return {};
  return Object.freeze({
    snapshotReadsAfterClear: compiled.snapshotReadsAfterClear,
    snapshotReadsAfterClearCount: compiled.snapshotReadsAfterClearCount,
    snapshotReadsAfterClearOmitted: compiled.snapshotReadsAfterClearCount - compiled.snapshotReadsAfterClear.length,
    // THE SENTENCE IS THE POINT: the code names the tiles, and this says what they mean, in the register the answer
    // already uses. It states WHICH HALF OF THE SNAPSHOT THE NEXT BATCH WILL HAVE REFRESHED
    // (`PLAN_SNAPSHOT_IS_REREAD_AND_OBSERVED_IS_NOT`): a plan's families are read fresh, `snapshot.observed` is what her
    // own `stardew_observe` measured and moves only on another one - so "no re-observe" was true of the families and
    // false of the one it was printed beside.
    staleSnapshotNote:
      `${PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES}: this script cleared ` +
      `${String(compiled.snapshotReadsAfterClearCount)} tile(s) and then read them again with no step of its own on ` +
      "them, so what it saw there is what was there BEFORE the clear - anything it left out on those tiles may be ready " +
      `now. Plan them in the next batch: ${PLAN_SNAPSHOT_IS_REREAD_AND_OBSERVED_IS_NOT}.`,
  });
}

function regionOutsideDiscoveryRadiusNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.regionOutsideDiscoveryRadius === undefined) return {};
  return Object.freeze({
    partialRegionNote: describeRegionOutsideDiscoveryRadius(compiled.regionOutsideDiscoveryRadius),
  });
}

/**
 * THE WALK THE COMPILER COULD NOT WRITE, named beside the program instead of becoming a node.
 *
 * <p>
 * Measured `round89` (`.live-runs/game-ladder/2026-11-21T20-38-52-354Z-multiday_routine`), `plan_12`: an edge exit on the
 * Farm (`enter_exit(40,-1)`) whose source lies one tile outside the grid, the compiler's walk clamped onto the map's top
 * row of wall, and the receipt `inserted_node_failed:auto_walk_01:move_to_tile:target_not_addressable` - the one node
 * whose whole purpose was to hand the body back, refused by a number the compiler had invented.
 * </p>
 * <p>
 * The compiler now writes no walk it cannot place and answers with this list instead: `auto_walk_refused:<code>:<x>:<y>`,
 * the reason and HER transition's own source tile, so the step she must write herself is named by the place she named. A
 * plan whose walks were all written says nothing here, for the same reason `layoutFactsNote` is silent when nothing was
 * missing.
 * </p>
 */
function autoWalkNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.autoWalkRefusedCount === 0) return {};
  return Object.freeze({
    autoWalkRefused: compiled.autoWalkRefused,
    autoWalkRefusedCount: compiled.autoWalkRefusedCount,
    autoWalkRefusedOmitted: compiled.autoWalkRefusedCount - compiled.autoWalkRefused.length,
  });
}

/**
 * THE SEED COUNTS THIS PLAN COULD NOT READ, so a plan that plants more than the pack shows says so instead of passing
 * silently.
 *
 * <p>
 * The other half of the bound `planSeedCounts` applies: with the pack published, a plan that plants more seed than it
 * holds is refused by name (`plan_script_exceeds_the_seeds_held`); with the pack NOT published there is no count to compare
 * against, so nothing is refused - and this list is what keeps that from reading as a plan the harness checked. Silent when
 * it is empty, for the same reason `layoutFactsNote` is.
 * </p>
 */
function heldSeedsNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.heldSeedsUnmeasuredCount === 0) return {};
  return Object.freeze({
    heldSeedsUnmeasured: compiled.heldSeedsUnmeasured,
    heldSeedsUnmeasuredCount: compiled.heldSeedsUnmeasuredCount,
    heldSeedsUnmeasuredOmitted: compiled.heldSeedsUnmeasuredCount - compiled.heldSeedsUnmeasured.length,
  });
}

/**
 * THE CAN WATERS THIS PLAN COULD NOT COUNT, the same half of the same bound for the can's other resource.
 *
 * <p>
 * With the can published, a plan that waters more than it holds is refused by name (`plan_script_not_enough_water`); with
 * the can's `wateringCanFacts` absent - or no row for the slot the Mod would select - there is no number to compare
 * against, so nothing is refused and this list is what keeps that from reading as a plan the harness checked. Silent when
 * it is empty, for the same reason `heldSeedsNote` is.
 * </p>
 */
function heldWaterNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.heldWaterUnmeasuredCount === 0) return {};
  return Object.freeze({
    heldWaterUnmeasured: compiled.heldWaterUnmeasured,
    heldWaterUnmeasuredCount: compiled.heldWaterUnmeasuredCount,
    heldWaterUnmeasuredOmitted: compiled.heldWaterUnmeasuredCount - compiled.heldWaterUnmeasured.length,
  });
}

/**
 * The difference between the plan she wrote and the program that runs, on a plan that HAS a program.
 *
 * <p>
 * Always says WHICH STATE the plan is in - `compiled` or `partial` - because that is the one fact every reader of this
 * answer needs and the one the old `accepted: true` beside `droppedCount: 15` answer withheld. Empty otherwise, for the
 * same reason `layoutFactsNote` is: an ordinary plan should not spend payload saying nothing. Present with a count and a
 * `truncated` flag the moment the compiler wrote a step she did not (`inserted`), found a step already true
 * (`noStepNeeded`) or REFUSED a call she did write (`dropped`).
 * </p>
 * <p>
 * `dropped` on this answer is the whole point of `partial`: the steps that compiled run under `programId`, and the ones
 * that did not are named by the position she wrote them, so "what ran" and "what I wrote" can be compared without
 * guessing. Measured at `3d249ff1`: `builder.talk_to_npc(...); builder.shop_purchase(...)` came back `ok: true` with ONE
 * node and the answer said the plan was accepted - the shape this answer may never produce again, because a plan that
 * refused a call now says `planStatus: partial` beside the names.
 * </p>
 */
export type PlanExecutionPhase =
  | "settled_terminal"
  | "settled_partial_with_dropped_steps"
  | "in_flight_not_done"
  | "in_flight_partial_not_done";

export function planExecutionPhase(settled: boolean, planStatus: "compiled" | "partial"): PlanExecutionPhase {
  if (!settled) return planStatus === "partial" ? "in_flight_partial_not_done" : "in_flight_not_done";
  return planStatus === "partial" ? "settled_partial_with_dropped_steps" : "settled_terminal";
}

export function planStateNote(
  answer: Pick<PlanBatchAnswer, "settled" | "remaining" | "nodes">,
  compiled: Extract<CompiledPlan, { status: "compiled" | "partial" }>,
  bailout: PlanBailout | null = null,
): string {
  const total = answer.nodes.length;
  // A PLAN THAT STOPPED ITSELF SAYS SO FIRST. Without this sentence a bailed-out plan reads exactly like one the model
  // stopped or the world ended: `cancelled` rows, `settled: true`, and no word about the cause that decided it.
  if (bailout !== null) {
    return (
      `Bailed out: ${bailout.reason}; ${String(bailout.count)} step(s) answered ${bailout.reasonCode}, ` +
      `${String(bailout.notExecutedCount)} of ${String(total)} never ran.`
    );
  }
  if (!answer.settled && compiled.status === "partial") {
    return withDroppedSteps(
      `Partial: ${String(compiled.droppedCount)} dropped; ${String(answer.remaining)}/${String(total)} still running, not done.`,
      compiled,
    );
  }
  if (!answer.settled) return `In flight: ${String(answer.remaining)}/${String(total)} still running, not completed.`;
  if (compiled.status === "compiled") return "Partial: every call compiled.";
  return withDroppedSteps(`Partial: ${String(compiled.droppedCount)} dropped before execution.`, compiled);
}

/**
 * THE HEAD LINE PLUS ONE LINE PER STEP THAT WAS DROPPED BEFORE IT RAN.
 *
 * <p>
 * MEASURED (`multiplayer-loop-cf23f2ae`, round 27): ten steps were dropped across plans that otherwise settled clean, and
 * what she was told was `Partial: N dropped before execution.` - a count. A count is what she can already derive by
 * noticing that fewer things happened; what she cannot derive is WHICH. Every line here is the dropped step's own entry
 * from the compiler's account (`n05:cut_weeds@52,20:plan_script_...`), so the sentence, the `dropped` list beside it and
 * the receipts that name what DID run all address a step the same way.
 * </p>
 * <p>
 * THE WINDOW IS THE COMPILER'S, NOT A SECOND ONE: `dropped` is bounded where the account is built, and the remainder it
 * leaves out is counted here (`+N more`). A bound invented here would be a second spelling of `MAX_REPORTED_PLAN_CALLS`.
 * Each line is the answer's own length bound (`MAX_SETTLED_FAILURE_CHARS`, cut with the cut marked), because a reason code
 * is the Mod's token and an unbounded one must not push a paragraph into a field she re-reads every turn.
 * </p>
 */
function withDroppedSteps(head: string, compiled: Extract<CompiledPlan, { status: "compiled" | "partial" }>): string {
  if (compiled.status !== "partial" || compiled.dropped.length === 0) return head;
  const rest = compiled.droppedCount - compiled.dropped.length;
  return [
    head,
    ...compiled.dropped.map(boundedPlanLine),
    ...(rest > 0 ? [`+${String(rest)} more dropped steps`] : []),
  ].join("\n");
}

function stepAccountNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused") return {};
  return Object.freeze({
    ...(compiled.status === "compiled"
      ? {}
      : {
          // THE FIRST refusal's own code, unchanged, and every refused call with the action it named and the arguments it
          // omitted - the same records the whole-plan refusal has always carried, now beside a program that runs.
          reasonCode: compiled.reasonCode,
          dropped: compiled.dropped,
          droppedCount: compiled.droppedCount,
          droppedOmitted: compiled.droppedCount - compiled.dropped.length,
          rejected: compiled.rejected,
          ...(compiled.requirement === undefined
            ? {}
            : {
                actionId: compiled.requirement.actionId,
                requiredArguments: compiled.requirement.requiredArguments,
                resourceClaims: compiled.requirement.resourceClaims,
              }),
        }),
    ...(compiled.insertedCount === 0
      ? {}
      : {
          inserted: compiled.inserted,
          insertedCount: compiled.insertedCount,
          insertedOmitted: compiled.insertedCount - compiled.inserted.length,
          // WHICH NODES ARE THE COMPILER'S, exactly. The words beside it say what was written; this says where, so a
          // reading over the run's node outcomes can join on it without matching a node-id prefix. Complete by the
          // compiler's own statement, so its `omitted` is `0` as a measurement rather than a cut.
          insertedNodeIds: compiled.insertedNodeIds,
          insertedNodeIdsCount: compiled.insertedNodeIds.length,
          insertedNodeIdsOmitted: 0,
        }),
    ...(compiled.noStepNeededCount === 0
      ? {}
      : {
          noStepNeeded: compiled.noStepNeeded,
          noStepNeededCount: compiled.noStepNeededCount,
          noStepNeededOmitted: compiled.noStepNeededCount - compiled.noStepNeeded.length,
        }),
    ...planReadingsNote(compiled),
    ...observationReadsNote(compiled),
    ...heldSeedsNote(compiled),
    ...heldWaterNote(compiled),
  });
}

/**
 * The plan's own account of what it could not know: bounded warnings plus the population they were cut from.
 *
 * <p>
 * Absent when the plan asked nothing the snapshot could not answer - a block saying "nothing was missing" spends payload
 * on every ordinary plan to say nothing. `layoutFactsAbsentOmitted` is present for the same reason `droppedOmitted`
 * is: a reader must not have to compare two lengths to learn that the list is a window.
 * </p>
 */
function layoutFactsNote(compiled: CompiledPlan): Readonly<Record<string, unknown>> {
  if (compiled.status === "refused" || compiled.layoutFactsAbsentCount === 0) return {};
  return Object.freeze({
    layoutFactsAbsent: compiled.layoutFactsAbsent,
    layoutFactsAbsentCount: compiled.layoutFactsAbsentCount,
    layoutFactsAbsentOmitted: compiled.layoutFactsAbsentCount - compiled.layoutFactsAbsent.length,
  });
}

/**
 * Every target family the Mod's snapshot declares, in the order `Snapshot` declares them (host/src/extensions/stardew/bridge/protocol.ts:212):
 * a script that cannot see which arrays exist cannot write a loop over one. The plan test reads the type and fails
 * when the two drift, so this list cannot quietly become a half-truth.
 */
const PLAN_TARGET_FAMILIES: readonly string[] = Object.freeze(
  `doorTargets itemTargets refillWateringCanTargets fixedInteractionPoints cropTargets petBowlTargets slimeHutchTroughTargets bushTargets fruitTreeTargets pedestalTargets fenceGateTargets seedTargets fertilizerTargets woodFenceTargets woodFenceResultTargets crabPotPlacementTargets crabPotResultTargets crabPotTargets baitCrabPotResultTargets debrisTargets rockSourceTargets hoeDirtTargets artifactSpotTargets artifactSpotResultTargets treeChopSourceTargets treeChopResultTargets treeSaplingTargets weedTargets grassTargets caskTargets mannequinTargets signTargets siloTargets machineTargets npcRelationshipTargets petTargets animalProductTargets feedTroughTargets chests foodTargets shippingBinTargets craftingRecipeTargets cookingRecipeTargets cookingStationTargets shopTargets mineElevatorFloorTargets minecartTargets raftTargets horseTargets mineEntranceTargets animalDoorTargets fishPondTargets worldObjectTargets farmBuildingTargets dailyQuestTargets specialOrderTargets museumRewardTargets colorTargets tailoringTargets wearableTargets warpItemTargets mailboxTargets buildingChestTargets obeliskTargets otherFarmers`.split(
    " ",
  ),
);

/** One action id or one family id, never both: a selector that names nothing gets the vocabulary that does exist. */
function planShapeParameters() {
  const selector = (description: string) => Type.Optional(Type.String({ minLength: 1, maxLength: 128, description }));
  return Type.Object(
    {
      actionId: selector("One plannable action id, as it appears as a builder method (for example cut_weeds)."),
      family: selector("One plannable family id (for example movement_navigation), answered with every action in it."),
    },
    { additionalProperties: false },
  );
}

/**
 * The families whose rows carry no `x`/`y`, so a script reading `row.x` here gets `undefined`.
 *
 * The parameter text is the only place a script learns a family's row shape, and it used to say "every entry carries
 * `targetId`, `x` and `y`" with four named exceptions. Measured 2026-11-01 against `protocol/bridge-v1.schema.json`,
 * the wire's own authority: 13 of the 69 families carry no tile, the text named 4 of them, and one of the four it
 * named (`chests`) does carry `x`/`y`. A plan over `minecartTargets` or `shopTargets` that believed the text read a
 * coordinate the row never had. The gate in `continuity-semantic-game-runtime-materializer.test.ts` derives this set
 * from the schema, so a family that gains or loses a tile fails there by name instead of shipping a wrong shape.
 */
const PLAN_TILELESS_FAMILIES: readonly string[] = Object.freeze([
  "craftingRecipeTargets",
  "cookingRecipeTargets",
  "dailyQuestTargets",
  "doorTargets",
  "foodTargets",
  "mineElevatorFloorTargets",
  "minecartTargets",
  "museumRewardTargets",
  "shopTargets",
  "specialOrderTargets",
  "tailoringTargets",
  "warpItemTargets",
  "wearableTargets",
]);

/**
 * The families whose rows carry no `targetId`: an action addressed by a tile, a slot or a coordinate cannot be named
 * through one, so these are the four whose row shape the parameters state in their own fields instead.
 *
 * Derived from the same schema read as `PLAN_TILELESS_FAMILIES`, and gated the same way: `chests` names its container
 * by `chestId`, which is what `chest_store` copies, so it belongs to this set rather than to a hand-written list.
 */
const PLAN_UNIDENTIFIED_FAMILIES: readonly string[] = Object.freeze([
  "chests",
  "doorTargets",
  "fixedInteractionPoints",
  "foodTargets",
  // A player is NAMED, not identified: `otherFarmers` carries the player's own `name` and no `targetId`, so a step that
  // addresses one copies the name and never a minted id.
  "otherFarmers",
  "warpItemTargets",
]);

/** Why this call did or did not hold its turn, in the words the plan answer carries. */
export const PLAN_SELF_WAIT_REASON = Object.freeze({
  /** The caller said so (`waitMs: 0`): it is about to stop, append to or redirect the plan, and that is the point of the call. */
  callerAskedNever: "caller_asked_never",
  /** Caller marked the plan `background` without requesting a synchronous wait: returned immediately so background work does not block dialogue or reactive plans. */
  backgroundRequested: "background_requested",
  /**
   * THIS LAYER chose `background` for a submission that named none: a multi-node plan sent with `waitMs: 0` is
   * "start it and let me know", and holding the turn for it would spend the wait the caller declined. Named apart from
   * `backgroundRequested` because a reader cannot otherwise tell a request it made from one made for it.
   */
  backgroundInferred: "background_inferred",
  /** Player speech or an urgent interruption detached an active wait so the turn can respond immediately; the plan continues in background. */
  detachedForInterruption: "detached_for_interruption",
  /** The hold reached its total while the plan was still moving: the answer carries the progress, not a failure. */
  holdCeiling: "plan_still_running_at_the_hold_ceiling",
});

export type PlanSelfWaitReason = (typeof PLAN_SELF_WAIT_REASON)[keyof typeof PLAN_SELF_WAIT_REASON];

/**
 * Which fact made a background submission background, in the words its answer carries.
 *
 * The caller's own `priority` and this layer's inference from `waitMs: 0` on a multi-node plan are two different facts,
 * and the answer has to say which one it was: `background_requested` describes a request the model made, and telling it
 * that when nobody asked is the answer overstating its own instruction.
 */
export function planSelfWaitReasonForBackground(
  requestedPriority: BodyProgramPriority | undefined,
): PlanSelfWaitReason {
  return requestedPriority === undefined
    ? PLAN_SELF_WAIT_REASON.backgroundInferred
    : PLAN_SELF_WAIT_REASON.backgroundRequested;
}

export function resolvePlanSubmissionPriority(
  requested: BodyProgramPriority | undefined,
  context: Readonly<{
    isPlayerInterruptionTurn: boolean;
    activeProgramCount: number;
    requestedWaitMs?: number | undefined;
    nodeCount?: number | undefined;
  }>,
): BodyProgramPriority {
  if (requested !== undefined) return requested;
  if (context.isPlayerInterruptionTurn && context.activeProgramCount > 0) return "foreground";
  if (context.requestedWaitMs === 0 && (context.nodeCount ?? 0) > 1) return "background";
  return "normal";
}

export function shouldAutoDemotePlanToBackground(submittedPriority: BodyProgramPriority, terminality: string): boolean {
  return submittedPriority === "normal" && terminality !== "terminal";
}

/**
 * The programme this Host is still RUNNING, or `null` when nothing is: ONE active plan at a time, by name.
 *
 * <p>
 * THE READING IS THE LEDGER'S OWN (`programStatusProgress.inFlight`), not a second counter: a programme is unsettled
 * while the journal still has a node it has not seen settle, and the ledger forgets one that has stopped being read for
 * `IN_FLIGHT_READING_MAX_AGE_MS`. A finished plan therefore stops blocking on its own, which is the half a flag set at
 * submission cannot do.
 * </p>
 *
 * <p>
 * WHY A REFUSAL AND NOT A QUEUE. Measured 2026-12-05 (`cadc09cb`, L54): a second plan submitted beside an unsettled first
 * one went into the Mod's journal as a SECOND active programme, and the two then waited on each other's `held_by` marks
 * while their rows interleaved in `<world-facts>` - two plans, neither running, and a model reading both.
 * </p>
 */
function unsettledActivePlan(): Readonly<{ programId: string; remaining: number }> | null {
  const running = programStatusProgress.inFlight().programmes.filter((programme) => programme.remaining > 0);
  if (running.length === 0) return null;
  const preferred =
    lastAcceptedProgramId !== null
      ? running.find((programme) => programme.programId === lastAcceptedProgramId)
      : undefined;
  const target = preferred ?? running[0]!;
  return Object.freeze({ programId: target.programId, remaining: target.remaining });
}

/**
 * The answer to a submission that would run BESIDE a plan the body is still executing: the refusal, or `null` to submit.
 *
 * `stopActive: true` is the caller saying "replace it", and the tool's own path then stops the running programme before
 * it submits (measured `cadc09cb`: the alternative was two programmes holding each other).
 */
function passiveGiftProposalsOnly(candidateProgramId: string): boolean {
  const running = programStatusProgress.inFlight().programmes.filter((programme) => programme.remaining > 0);
  if (running.length === 0) return false;
  return running.every(
    (programme) =>
      programme.programId !== candidateProgramId &&
      programme.omitted === 0 &&
      programme.nodes.length > 0 &&
      programme.nodes.every(
        (node) =>
          node.state === "succeeded" ||
          node.state === "failed" ||
          node.state === "cancelled" ||
          node.state === "skipped" ||
          node.actionId === "offer_gift_to_player",
      ),
  );
}

function shouldStopActivePlan(
  params: unknown,
  candidateProgramId: string,
  candidateNodes: readonly Readonly<{ actionId?: string }>[],
): boolean {
  return (
    (isRecord(params) && params.stopActive === true) || shouldAutoReplaceActivePlan(candidateProgramId, candidateNodes)
  );
}

/** Whether the running plan(s) are purely awaiting a teammate's response to an offer_gift_to_player proposal and may be cleanly superseded by non-gift work. */
export function shouldAutoReplaceActivePlan(
  candidateProgramId: string,
  candidateNodes?: readonly Readonly<{ actionId?: string }>[],
): boolean {
  if (candidateNodes === undefined || candidateNodes.length === 0) return false;
  if (!candidateNodes.some((node) => node.actionId !== "offer_gift_to_player")) return false;
  return passiveGiftProposalsOnly(candidateProgramId);
}

export function activePlanInFlightRefusal(
  params: unknown,
  candidateProgramId: string,
  candidateNodes?: readonly Readonly<{ actionId?: string }>[],
): string | null {
  if (isRecord(params) && params.stopActive === true) return null;
  if (shouldAutoReplaceActivePlan(candidateProgramId, candidateNodes)) return null;
  const active = unsettledActivePlan();
  if (active === null) return null;
  // THE SAME PROGRAMME RE-SUBMITTED IS NOT A SECOND ONE. The id is derived from the session, the snapshot revision and the
  // nodes, so an identical script compiles to an identical id - and the Mod answers that submission `idempotent` with the
  // journal it already has. Refusing it here would hide that answer behind a different code, and a caller reading only
  // `accepted` would submit the same work again.
  if (active.programId === candidateProgramId) return null;
  // THE CODE NAMES THE PROGRAMME AND THE COUNT, and nothing about the repair: the remedy is declared once, in
  // `plan-refusal-shape.ts`, and a second spelling here would be the answer telling her two different things to do.
  return `active_plan_in_flight:${active.programId}:remaining=${String(active.remaining)}`;
}

/** Emit an `active_plan_in_flight` refusal envelope carrying the single `plan-refusal-shape` structure. */
export function activePlanInFlightResponse(
  reasonCode: string,
  programId: string,
  snapshotRevision: number,
  acceptedStepsCount: number,
) {
  return planDetails({
    planStatus: "refused",
    accepted: false,
    reasonCode,
    refusal: shapePlanRefusalAnswer(reasonCode),
    programId,
    snapshotRevision,
    acceptedSteps: [],
    acceptedStepsCount,
    acceptedStepsOmitted: acceptedStepsCount,
    dropped: [],
    droppedCount: 0,
    droppedOmitted: 0,
    rejected: [],
    rejectedCount: 0,
    rejectedOmitted: 0,
  });
}

function checkPreSubmitPlanGates(input: {
  params: unknown;
  nodes: readonly Readonly<{ actionId?: string; nodeId?: string }>[];
  parentSpan: ReturnType<RunTrace["begin"]>;
  programId: string;
  snapshotRevision: number;
}) {
  // ONE ACTIVE PLAN AT A TIME. A submission that would run BESIDE a programme the body is still executing is refused
  // by NAME here, before the port is asked: the Mod would otherwise hold two programmes against each other and
  // both rows would talk over each other in `<world-facts>` (measured `cadc09cb`). `stopActive: true` is the
  // caller's "replace it", and the branch below then stops the running plan first.
  const inFlight = activePlanInFlightRefusal(input.params, input.programId, input.nodes);
  if (inFlight !== null) {
    input.parentSpan.end({ reasonCode: "active_plan_in_flight" });
    return activePlanInFlightResponse(inFlight, input.programId, input.snapshotRevision, input.nodes.length);
  }
  return null;
}

function activePlanProgramCount(excludingProgramId: string): number {
  const activeIds = new Set<string>();
  for (const id of activeSubmittedProgramIds) if (id !== excludingProgramId) activeIds.add(id);
  for (const entry of programStatusProgress.inFlight().programmes)
    if (entry.programId !== excludingProgramId) activeIds.add(entry.programId);
  return activeIds.size;
}

function recordedNodesProgress(recorded: BodyProgramStatusResult["snapshot"]) {
  if (recorded === null) return [];
  const reading: BodyProgramStatusResult = Object.freeze({
    code: "found",
    snapshot: recorded,
    programs: null,
    programCount: 0,
  });
  return programStatusProgress.observe(reading)?.nodes ?? [];
}

async function maybeAutoDemotePlanToBackground(
  consumer: BodyProgramConsumer,
  programId: string,
  submittedPriority: BodyProgramPriority,
  terminality: string,
): Promise<Readonly<{ priority: "background"; autoBackgrounded: true }> | undefined> {
  if (!shouldAutoDemotePlanToBackground(submittedPriority, terminality)) return undefined;
  const record = bodyProgramConsumers.get(consumer);
  await record?.port.reprioritize?.({ programId, priority: "background" }).catch(() => undefined);
  programStatusProgress.annotateProgram(programId, undefined, undefined, undefined, "background");
  return Object.freeze({ priority: "background" as const, autoBackgrounded: true as const });
}

async function settleWaitExtras(
  consumer: BodyProgramConsumer,
  programId: string,
  submittedPriority: BodyProgramPriority,
  waited: ProgramStatusWaitFacts & { cutByHoldCeiling?: boolean },
): Promise<Readonly<Record<string, unknown>>> {
  const demotionFields = await maybeAutoDemotePlanToBackground(
    consumer,
    programId,
    submittedPriority,
    waited.terminality,
  );
  const priorityFields = demotionFields ?? (submittedPriority === "normal" ? {} : { priority: submittedPriority });
  if (waited.detached === true) {
    return { waitReason: PLAN_SELF_WAIT_REASON.detachedForInterruption, ...priorityFields };
  }
  if (waited.cutByHoldCeiling) {
    return { waitReason: PLAN_SELF_WAIT_REASON.holdCeiling, ...priorityFields };
  }
  return priorityFields;
}

function planRefusalHint(
  compiled: Extract<ReturnType<typeof compilePlanScript>, { status: "refused" }>,
): string | null {
  return joinPlanHints(
    describeEmptyPlanHint(compiled.snapshotReads),
    describeTileSownTwiceHint(compiled.reasonCode),
    describeObservedTargetIdHint(compiled.observedTargetIdReads),
  );
}

function planRefusalResponse(
  compiled: Extract<ReturnType<typeof compilePlanScript>, { status: "refused" }>,
  actions: readonly PublishedPlanAction[],
) {
  return planDetails({
    planStatus: "refused",
    accepted: false,
    reasonCode: compiled.reasonCode,
    // THE REPAIR, NOT JUST THE CODE. `plan-refusal-shape.ts` declares one shape per refusal code (subject, what she has,
    // what was wanted, and a remedy token from a closed set), exhaustively by type so a code cannot exist without an entry.
    // Measured round 30: `plan_script_not_enough_water:planned=58:held=40` reached her as planned/held and nothing about
    // the refill that raises the number, and `exceeds_the_seeds_held` the same. The code stays for readers that match on
    // it; these four facts are what a companion can act on.
    refusal: compiled.refusal,
    ...(compiled.requirement === undefined
      ? {}
      : {
          actionId: compiled.requirement.actionId,
          requiredArguments: compiled.requirement.requiredArguments,
          resourceClaims: compiled.requirement.resourceClaims,
        }),
    ...(compiled.threw === undefined ? {} : { threw: compiled.threw }),
    // WHAT THE SCRIPT READ. The compiler answers an empty plan with the collections it touched and one real entry from
    // them, and until this line existed the answer dropped the field: measured `multiplayer-loop-5b8e09e7`, five refusals
    // of `plan_script_empty_no_builder_call` reached the model as `{planStatus,accepted,reasonCode,dropped:[]…}` with
    // nothing about what the loop had looked at, so her note reads "maybe snapshot has none of those arrays?" - a guess
    // the compiler had already answered.
    ...(compiled.snapshotReads === undefined ? {} : { snapshotReads: compiled.snapshotReads }),
    ...(compiled.readCounts === undefined ? {} : { readCounts: compiled.readCounts }),
    // AND, WHEN THE READS HAD ENTRIES, SAY WHAT THAT MEANS. Measured `multiplayer-loop-73b4a9ec`: eight refusals for adding no
    // node, every one after reading collections that were NOT empty - so the guard was false, not the world.
    ...(planRefusalHint(compiled) === null ? {} : { hint: planRefusalHint(compiled) }),
    ...(compiled.reasonCode.startsWith("plan_script_unknown_action:")
      ? { legalActionIds: legalPlanActionIds(actions) }
      : {}),
    dropped: compiled.dropped,
    droppedCount: compiled.droppedCount,
    droppedOmitted: compiled.droppedCount - compiled.dropped.length,
    acceptedSteps: compiled.acceptedSteps,
    acceptedStepsCount: compiled.acceptedStepsCount,
    acceptedStepsOmitted: compiled.acceptedStepsCount - compiled.acceptedSteps.length,
    ...(compiled.noStepNeededCount === 0
      ? {}
      : {
          noStepNeeded: compiled.noStepNeeded,
          noStepNeededCount: compiled.noStepNeededCount,
          noStepNeededOmitted: compiled.noStepNeededCount - compiled.noStepNeeded.length,
        }),
    rejected: compiled.rejected,
    rejectedCount: compiled.rejectedCount,
    rejectedOmitted: compiled.rejectedCount - compiled.rejected.length,
  });
}

function resolveSubmittedPriority(
  params: unknown,
  waitControl: Readonly<{ isPlayerInterruptionTurn: () => boolean }>,
  programId: string,
  nodeCount: number,
): BodyProgramPriority {
  const requestedWaitMs = isRecord(params) && typeof params.waitMs === "number" ? params.waitMs : undefined;
  return resolvePlanSubmissionPriority(readPlanPriority(params), {
    isPlayerInterruptionTurn: waitControl.isPlayerInterruptionTurn(),
    activeProgramCount: activePlanProgramCount(programId),
    requestedWaitMs,
    nodeCount,
  });
}

function createPlanWaitController(activePlanWaitDetachers: Set<() => void>) {
  let boundLoop: CompanionLoop | undefined;
  return {
    waitControl: {
      activePlanWaitDetachers,
      isPlayerInterruptionTurn: () => boundLoop?.isPlayerInterruptionTurn ?? false,
      isWorldOpenedTurn: () => boundLoop?.isWorldOpenedTurn ?? false,
      hasPendingPlayerInput: () => boundLoop?.hasPendingPlayerInput ?? false,
    },
    bindLoop: (loop: CompanionLoop) => {
      boundLoop = loop;
    },
    detachAll: () => {
      for (const detach of activePlanWaitDetachers) detach();
    },
  };
}

/**
 * Whether `stardew_plan_work` holds its turn for the settlement of the plan it just submitted, and how it is bounded.
 *
 * <p>
 * THE RULE NO LONGER ASKS HOW BIG THE PLAN IS. It used to: `predictedMs = nodeCount x 629` against a 6,000 ms budget, so
 * a plan of nine nodes or fewer was held for the budget and a tenth node was not held at all - a node count standing in
 * for "is this plan moving", which is the one question a wait can ask about itself. Measured `round94`/`round95`: of 49
 * holds, nine spent the whole budget and came back `in_flight_not_done`, every one of them on a plan whose single
 * dispatched node was still `running` and did settle later. The default is therefore a `ProgramStatusSilenceBound`: the
 * window `PLAN_SELF_WAIT_BUDGET_MS` that every finished step renews, under the total `PLAN_SELF_WAIT_HOLD_MS` no
 * renewal crosses.
 * </p>
 *
 * <p>
 * A CALLER'S OWN BOUND STILL WINS, in both directions, because the wait is the one thing that takes the stop away: `0`
 * keeps the turn free for a caller about to stop or change the plan, and a positive bound is a DURATION the caller named
 * (capped by the same maximum the status tool obeys) - nothing extends it, and it carries no ceiling to report because
 * the caller's own number already is one.
 * </p>
 */
export type PlanSelfWaitDecision =
  | Readonly<{ wait: true; bound: ProgramStatusWaitBound }>
  | Readonly<{ wait: false; reasonCode: PlanSelfWaitReason }>;

export function planSelfWaitDecision(requestedWaitMs: number | undefined): PlanSelfWaitDecision {
  if (typeof requestedWaitMs === "number" && Number.isFinite(requestedWaitMs)) {
    if (requestedWaitMs <= 0) return Object.freeze({ wait: false, reasonCode: PLAN_SELF_WAIT_REASON.callerAskedNever });
    return Object.freeze({ wait: true, bound: Math.min(Math.trunc(requestedWaitMs), MAX_PROGRAM_STATUS_WAIT_MS) });
  }
  return Object.freeze({
    wait: true,
    bound: Object.freeze({ silenceMs: PLAN_SELF_WAIT_BUDGET_MS, holdMs: PLAN_SELF_WAIT_HOLD_MS }),
  });
}

/**
 * The bound the plan tool actually waits with: a silence bound keeps the default budget but lets an in-flight node hold
 * the turn up to `MAX_PROGRAM_STATUS_WAIT_MS` without returning a spurious `wait_bound`, while a caller-named duration
 * stays exactly the duration it named.
 */
export function planWorkWaitBound(bound: ProgramStatusWaitBound): ProgramStatusWaitBound {
  if (typeof bound === "number") return bound;
  return Object.freeze({ ...bound, activeNodeSilenceMs: MAX_PROGRAM_STATUS_WAIT_MS });
}

export function planToolParameters() {
  return Type.Object(
    {
      script: Type.String({
        minLength: 1,
        maxLength: 8192,
        description: `One synchronous script body, called once with \`snapshot\` (the frozen live observation) and \`builder\`; call builder.<actionId>({...}) with exactly the argument names that action declares; builder.equipFor(<actionId>, <target>) writes NO step and only answers the pack slot an action's own \`slot\` argument names. THREE GROUPS OF ARGUMENTS, and nothing else to guess: (1) YOUR OWN READERS - \`stardew_plan_shape\` for one action's declared arguments, its tool category, any minimum upgrade level and what its \`slot\` holds; \`stardew_look_up\` for a thing you half recognise; \`stardew_observe\` ONLY when inspecting custom tile rectangles (standard families like \`cropTargets\`, \`soilTiles\`, \`weedTargets\`, \`rockSourceTargets\`, \`waterTargets\`, \`machineTargets\`, \`chests\`, \`doorTargets\`, and \`pendingLevelUps\` are ALREADY populated on \`snapshot\` directly — do NOT waste extra read calls before using them, and note \`snapshot.observed\` resets once a plan updates \`snapshot.revision\`). (2) A CONSUMABLE SLOT - \`slot\` is a \`snapshot.toolSlots\` number (\`{ slot, label, upgradeLevel }\`), never a guess from tool order; \`builder.equipFor(<actionId>, <target>)\` answers it from the target's own \`toolKind\`/\`slot\` and the pack, and answers it ONLY for an action that declares \`slot\`: an action that declares none (\`water_crop\` takes x,y,expectedTargetId,charge; \`harvest_crop\` needs only x,y and should omit expectedQualifiedItemId) equips its own declared tool when it runs and refuses the call by name, since its call has nowhere to put a number. (3) \`navigate_to_destination\`'S DESTINATION - pass the selector under the \`destination\` key: \`builder.navigate_to_destination({ destination: {"kind":"label","label":"Mine"} })\` or \`builder.navigate_to_destination({ destination: {"kind":"ref","ref":"dr1_AAAAAAAAAAAAAAAAAAAAAA"} })\` (wrap \`candidates[].destination\` returned by \`stardew_find_destination\` inside \`{ destination: ... }\`). \`snapshot.tile\` is your own \`{ x, y }\` and one array exists per target family: ${PLAN_TARGET_FAMILIES.join(", ")}; every entry carries \`targetId\` except these, which carry only their own fields: ${PLAN_UNIDENTIFIED_FAMILIES.join(", ")}; and every entry carries \`x\` and \`y\` except ${PLAN_TILELESS_FAMILIES.join(", ")}. doorTargets names its source tile as \`sourceX\`/\`sourceY\` and its arrival map as \`targetLocation\` (compare case-insensitively with \`.toLowerCase()\`, since the Mod spells \`"FarmHouse"\`); chests carries \`chestId\`, \`displayName\`, \`isFridge\` and its own \`items\` array of \`{ slot, qualifiedItemId, displayName, stack }\` - every item the container holds, which is never truncated. \`snapshot.currentTool\` is the qualified id of the tool the farmer holds, \`snapshot.currentToolSlot\` is the slot it is in, and \`snapshot.toolSlots\` lists \`{ slot, label, upgradeLevel }\` for every tool in the pack. builder.nodeCount and builder.isFull() are live: a plan holds at most ${String(MAX_PLAN_NODES)} nodes; await, require, import, fetch and timers do not exist here and are refused by name. \`Math\` does exist, as its ten pure members only - abs, ceil, floor, max, min, pow, round, sign, sqrt, trunc - so arithmetic on a row's coordinates is one expression; \`Math.random\` is refused by name like every other member it does not carry.`,
      }),
      intent: Type.Optional(
        Type.String({
          maxLength: 80,
          description:
            "Optional brief goal label for this plan (e.g. 'water east crops' or 'clear weeds and plant parsnips'). Never required; status projection also summarizes remaining program nodes deterministically.",
        }),
      ),
      priority: Type.Optional(
        Type.Union([Type.Literal("background"), Type.Literal("normal"), Type.Literal("foreground")], {
          description:
            "Optional scheduling priority: default 'normal' holds cleanly until short steps settle (and yields immediately if interrupted by the player); 'foreground' safely preempts lower-priority plans at the next completed node boundary (resuming them afterward) — use for urgent responses or rescues; use 'background' only when deliberately fire-and-forgetting a long chore alongside immediate dialogue.",
        }),
      ),
      clearPathKinds: Type.Optional(
        Type.String({
          maxLength: 128,
          description:
            "Optional session allowlist override for obstacle auto-clearing on walks/approaches: comma-separated weed,stone,twig,grass, or none/empty to disable auto-clearing. Defaults to bounded loose debris (weed,stone,twig).",
        }),
      ),
      stopActive: Type.Optional(
        Type.Boolean({
          description:
            "ONE plan at a time: a submission written while a plan is still running is REFUSED `active_plan_in_flight` and nothing of it runs - no plan is discarded, and nothing is queued beside the running one. Pass `true` to cancel the running plan cleanly and submit this one in its place.",
        }),
      ),
      waitMs: Type.Optional(
        Type.Integer({
          minimum: 0,
          maximum: MAX_PROGRAM_STATUS_WAIT_MS,
          description:
            "Omit this field (default wait). When omitted, every plan is held cleanly until it settles: each step that finishes buys another " +
            String(PLAN_SELF_WAIT_BUDGET_MS) +
            " ms of quiet up to " +
            String(PLAN_SELF_WAIT_HOLD_MS) +
            " ms total, and any player message interrupts immediately — so you get the outcome in this same call with zero follow-up status polling. Pass a positive duration up to " +
            String(MAX_PROGRAM_STATUS_WAIT_MS) +
            " ms only to tighten the wait cap on a single submission; avoid 0 unless dispatching fire-and-forget work alongside another tool call on the same turn (and never pass 0 just to poll `stardew_action_program_status` afterwards). When the hold ends mid-run, `waited.unsettled` names the plan, the node it is on and the publication that ends it (`node_receipt`, `node_dispatch` or `program_terminal`), `waited.settledWhileHeld` counts the steps that finished, and `waitReason: plan_still_running_at_the_hold_ceiling` says the hold reached its ceiling rather than the plan failing.",
        }),
      ),
    },
    { additionalProperties: false },
  );
}

function isBodyProgramCandidateRequest(value: unknown): value is BodyProgramCandidateRequest {
  return isRecord(value) && validateBodyProgramCandidateRequest(value) === null;
}

function isBodyProgramStatusRequest(value: unknown): value is BodyProgramStatusRequest & { waitMs?: number } {
  return isRecord(value) && validateStatusRequest(value) === null;
}

function isBodyProgramEventsRequest(value: unknown): value is BodyProgramEventsRequest {
  return isRecord(value) && validateEventsRequest(value) === null;
}

/**
 * Cancel every programme this Host is running: the `stopActive: true` replacement's prelude, and the player's STOP.
 *
 * The port is passed rather than looked up, because the two callers live in different closures - the tools mount theirs
 * inside `createBodyProgramTools` and the STOP hook is built where the Host service is constructed - and at most one is
 * mounted per runtime, so a caller that has none has nothing to cancel.
 */
export async function stopSingleBodyProgram(
  port: Pick<BodyProgramPort, "stop">,
  programId: string,
  stopEpoch: number,
  validateResult = false,
): Promise<unknown> {
  const res = await port.stop({ programId, stopEpoch });
  if (validateResult && (!isRecord(res) || validateBodyProgramStopResult(res) !== null))
    throw new Error("body_program_protocol_invalid");
  activeSubmittedProgramIds.delete(programId);
  // THE LEDGER FOLLOWS THE JOURNAL'S ANSWER, so a following plan is not refused by a programme the caller already stopped.
  // A `succeeded` stop settles the programme and cancels every unfinished node (`OpenBodyProgramJournalAuthority.TryStop`),
  // and `not_found` says there is no such programme - either way nothing of it is left to compose ahead of.
  if (isRecord(res) && (res.code === "succeeded" || res.code === "not_found")) programStatusProgress.retire(programId);
  return res;
}

export async function stopBodyPrograms(
  port: Pick<BodyProgramPort, "stop"> | undefined,
  stopEpoch: number,
): Promise<void> {
  if (port === undefined) return;
  const targetIds = [
    ...new Set([
      ...programStatusProgress.inFlight().programmes.map((entry) => entry.programId),
      ...activeSubmittedProgramIds,
      ...(lastAcceptedProgramId === null ? [] : [lastAcceptedProgramId]),
    ]),
  ];
  const effectiveEpoch = Math.max(stopEpoch, nextLocalProgramStopEpoch + 1);
  nextLocalProgramStopEpoch = effectiveEpoch;
  for (const programId of targetIds) {
    await stopSingleBodyProgram(port, programId, effectiveEpoch, false);
  }
}

export function bodyProgramToolParameters(name: string) {
  const opaque = Type.String({ pattern: "^[A-Za-z0-9_-]{1,128}$" });
  if (name === "stardew_action_program_status")
    return Type.Object(
      {
        programId: opaque,
        waitMs: Type.Optional(
          Type.Integer({
            minimum: 0,
            maximum: 30_000,
            description:
              "Optional diagnostic wait in milliseconds (0-30000). Leave omitted or pass 0 for a single instant diagnostic read; pass a positive duration only when diagnosing an active stalled program for a bounded wait. waited.terminality is what the last read proved: terminal, active, or unknown when unreadable (`waited.unreadable` then names why); `waited.snapshotChanged` says whether the plan moved meanwhile; `waited.unsettled` names the plan, current node, and pending publication when the bound expires.",
          }),
        ),
      },
      { additionalProperties: false },
    );
  return Type.Object(
    {
      programId: opaque,
      cursor: Type.Integer({ minimum: 0, description: "Position to continue from; the start of the log is 0." }),
      pageSize: Type.Integer({
        minimum: 1,
        maximum: 32,
        description: "How many event records to return in this page (1-32).",
      }),
    },
    { additionalProperties: false },
  );
}

function createBodyProgramToolCloser(consumer: BodyProgramConsumer): () => Promise<void> {
  return async () => {
    const record = bodyProgramConsumers.get(consumer);
    if (record === undefined) return;
    record.available = false;
    if (record.active > 0)
      await new Promise<void>((resolve) => {
        record.drained = resolve;
      });
    bodyProgramConsumers.delete(consumer);
  };
}

/**
 * The refusal this submission must be answered with, or `null` when it may be sent: the identity this runtime mounted
 * against the one the connection publishes now, then every node against this connection's own catalogue.
 *
 * <p>
 * Exported so the whole ask can be driven against a real connection state, the way `planLookaheadRefusalForSubmission`
 * is: a refusal that names its clause, its node and the values it compared is only worth anything if the production path
 * is what answers it.
 * </p>
 * <p>
 * AN UNREADABLE CONNECTION IS THROWN, NOT ANSWERED. `integration_not_ready` is not a refusal the caller can act on - it
 * says the runtime has no attachment to judge against - and folding it into the refusal envelope would make "waited too
 * long for a world" look like "your plan is wrong".
 * </p>
 */
export function bodyProgramSubmissionRefusal(
  connection: GameConnection,
  mountedPolicy: IntegrationActionPolicy,
  retainedPolicyIdentity: FarmhandPolicyIdentity,
  nodes: unknown,
): string | null {
  if (connection.executionGate?.executable !== true) throw new Error("integration_not_ready");
  let state: IntegrationStateView;
  try {
    state = connection.module.readState(connection);
  } catch {
    throw new Error("integration_not_ready");
  }
  if (!(isStateView(state) && state.connected) || state.registrations === undefined)
    throw new Error("integration_not_ready");
  const identityRefusal = bodyProgramPolicyIdentityRefusal(state, retainedPolicyIdentity);
  if (identityRefusal !== null) return bodyProgramRefusalText(identityRefusal);
  // Asked in ONE place (`body-program-preflight.ts`), because what may appear in a node is answered by four layers - the
  // preflight, the plan compiler's builder vocabulary, node admission and the Mod's own verifier - and a decision that
  // lives inline in the layer that also reads the connection cannot be tested, so it drifts. Admission asks the same
  // decision on the same catalogue and is measured to do so (`body-node-admission.test.ts`).
  return bodyProgramPreflightRefusal(
    nodes,
    readBodyProgramCatalogue(connection, mountedPolicy, state.registrations, state.enabledActionIds ?? []),
  );
}

/**
 * The action declarations a connection is holding, as the wire published them: the descriptors a lookahead reads and the
 * revision they were published at.
 *
 * <p>
 * THE SAME `state.catalogRegistrations` `readPlanActions` reads, and not `module.readState`'s projection:
 * `IntegrationActionRegistration` carries an id, a lifecycle and a kind, and NO descriptor - so a rule that reads
 * `descriptor.sceneTarget` cannot be asked of it. The two are populated by the same `hello_ack` in production
 * (`local-stardew-bridge.ts`), so the revision beside the registrations is the one they arrived with.
 * </p>
 * <p>
 * A CONNECTION THAT PUBLISHES NO REVISION ANSWERS `0`, which is the only reading this Host can defend: the refusal says
 * what THIS Host judged against, and no reader compares its revision with the Mod's journal. In practice the preflight
 * has already refused every node such a connection could carry - an empty registration list makes every action id
 * `unknown_action` - so this field is filled from a catalogue that really arrived.
 * </p>
 */
function readDeclaredPlanCatalogue(state: unknown): Readonly<{
  registrations: readonly ActionRegistration[];
  catalogRevision: number;
}> {
  const declared = state as
    | { catalogRegistrations?: readonly ActionRegistration[]; catalogRevision?: number }
    | undefined;
  return Object.freeze({
    registrations: declared?.catalogRegistrations ?? [],
    catalogRevision: declared?.catalogRevision ?? 0,
  });
}

/** The three groups `lookaheadIneligibility` can name, DERIVED from its own answer so the two cannot drift. */
type LookaheadRefusalGroup = Exclude<ReturnType<typeof lookaheadIneligibility>, undefined>;

/**
 * One node a plan may not compose ahead of a programme in flight: which node, which action, and which group refused it.
 *
 * `actionId` and `group` are kept apart rather than pre-joined into the code, so the code has ONE spelling
 * (`lookaheadRefusalCode`) and the message can say what the group means.
 */
export type PlanLookaheadRefusal = Readonly<{
  nodeId: string;
  actionId: string;
  group: LookaheadRefusalGroup;
}>;

/** What each group means, in the words the refusal carries beside its code. */
const LOOKAHEAD_REFUSAL_MESSAGES: Readonly<Record<LookaheadRefusalGroup, string>> = Object.freeze({
  world_lifecycle:
    "another programme still has nodes to run, so an action whose subject is a day would run a node later than the world it was chosen from",
  modal:
    "another programme still has nodes to run, so an action that acts on an open menu would run a node later than the menu that was read",
  scene_target:
    "another programme still has nodes to run, so an action bound to a scene would run a node later than the scene it read",
});

/** The refusal's exact code: what refused the node, which action, and which group - `<prefix>:<actionId>:<group>`. */
function lookaheadRefusalCode(refusal: Readonly<{ actionId: string; group: LookaheadRefusalGroup }>): string {
  return `plan_action_not_composable_ahead:${refusal.actionId}:${refusal.group}`;
}

/**
 * Why a plan may not be submitted while another programme still has nodes to run, node by node; empty when it may.
 *
 * <p>
 * THE GAP THIS ANSWERS. The pump opens a turn when the plan in flight is down to `PLAN_LOW_WATER_NODES`, so the next
 * plan is composed from a snapshot read while that programme was still working - and the Mod QUEUES it
 * (`FarmhandBodyProgramController.ProgramWithNodeInFlight`) rather than starting it, so its nodes run at least one node
 * later than the picture they were written from. `lookaheadIneligibility` states which actions cannot survive that gap
 * (a day, a menu, a scene somebody read). This asks it of every node, so the one submission path can refuse the whole
 * program by name.
 * </p>
 * <p>
 * NOTHING IN FLIGHT MEANS NOTHING TO LOOK PAST. The first plan of a day has no programme ahead of it and must compose
 * freely - a plan's LAST action may be the `sleep` that ends the day, and a rule that fired there would refuse every
 * day at its opening turn. The condition is the journal's own `remaining`, not "a programme was read": a programme whose
 * nodes have all happened is a settlement the watch still owes, not work a next plan queues behind.
 * </p>
 * <p>
 * THE RESIDUAL IS NAMED, NOT HIDDEN. `movement` legs declare no scene binding, so a cross-map leg (`travel`,
 * `enter_exit`) stays composable here - the failure direction that was chosen deliberately, because an action wrongly
 * excluded is planned one turn later and an action wrongly included is planned THROUGH a day. The queued-tile
 * subtraction is what catches the movement case (`lookahead-re-ask.test.ts`), and `plan-lookahead-refusal.test.ts`
 * prints the residual beside its verdict.
 * </p>
 */
export function planLookaheadRefusals(
  nodes: readonly Readonly<{ nodeId: string; actionId: string }>[],
  registrations: readonly ActionRegistration[],
  inFlight: InFlightProgrammeReading,
  modalHeldWithoutActiveExecution = false,
): readonly PlanLookaheadRefusal[] {
  if (!inFlight.programmes.some((programme) => programme.remaining > 0)) return Object.freeze([]);
  const descriptors = new Map(registrations.map((registration) => [registration.actionId, registration.descriptor]));
  const refusals: PlanLookaheadRefusal[] = [];
  for (const node of nodes) {
    const descriptor = descriptors.get(node.actionId);
    const group = lookaheadIneligibility(
      descriptor === undefined ? { actionId: node.actionId } : { actionId: node.actionId, descriptor },
    );
    if (group === undefined) continue;
    // A pending programme held behind a mounted modal yields the body (`ProgramHoldingTheBody`) so a modal-clearing
    // action can unblock it; blocking modal actions here would create a mutual deadlock with the Mod hold gate.
    if (group === "modal" && modalHeldWithoutActiveExecution) continue;
    refusals.push(Object.freeze({ nodeId: node.nodeId, actionId: node.actionId, group }));
  }
  return Object.freeze(refusals);
}

/**
 * A refused submission in the Mod's OWN answer shape, so `stardew_plan_work` reads it as a refusal rather than as a
 * failed call.
 *
 * <p>
 * THE SHAPE IS THE WIRE'S ON PURPOSE (`BodyProgramSubmitResult`): `code: rejected`, `snapshot: null`, and one
 * `verification` diagnostic per refused node. That is the frame every reader already handles - `stardew_plan_work`
 * names the node and the code through `planRefusalAnswer` and needs no second vocabulary for a refusal that came from this
 * side of the bridge. A thrown
 * error would instead read as a BROKEN CALL: the reason is reachable in the text and outside the plan answer, and the
 * next step for the companion ("drop the sleep, resubmit") is not expressible.
 * </p>
 */
export function planLookaheadRefusalResult(
  refusals: readonly PlanLookaheadRefusal[],
  catalogRevision: number,
  blockingProgramIds: readonly string[] = [],
): BodyProgramSubmitResult {
  const hint =
    blockingProgramIds.length > 0
      ? `; in-flight programId=[${blockingProgramIds.join(", ")}] (use stardew_action_program_cancel({ programId }) if stalled)`
      : "";
  return Object.freeze({
    code: "rejected",
    verification: Object.freeze({
      accepted: false,
      catalogRevision,
      diagnostics: Object.freeze(
        refusals.map((refusal) =>
          Object.freeze({
            severity: "error",
            code: lookaheadRefusalCode(refusal),
            nodeId: refusal.nodeId,
            path: "",
            message: `${LOOKAHEAD_REFUSAL_MESSAGES[refusal.group]}${hint}`,
          }),
        ),
      ),
    }),
    snapshot: null,
  });
}

/**
 * The lookahead refusal for one submission, or `null` when the program may be submitted as it stands.
 *
 * <p>
 * THIS IS THE PRODUCTION ASK. `submitProgram` - the one path `stardew_plan_work` takes - reads this connection's own
 * declarations and the journal's in-flight ledger
 * (`readInFlightProgrammes`, the same reading the pump composes its batch from), asks `planLookaheadRefusals` of every
 * node, and answers either a refusal in the Mod's frame or nothing. It is exported so the whole ask can be driven
 * against a real connection state and the real ledger, rather than re-implemented beside it in a test.
 * </p>
 * <p>
 * ONE READ, AND THE RIGHT ONE: the ledger is asked rather than the connection's `activeExecution`, because
 * `activeExecution` is one native action in flight while the fact this rule needs is a whole PROGRAMME with nodes still
 * to run - the programme the Mod would queue this one behind.
 * </p>
 */
function allowedActionsForOpenModal(detail: string): readonly string[] | null {
  if (!ACTION_CLEARABLE_MODAL_TYPES.has(detail)) return null;
  if (detail === "LevelUpMenu") return Object.freeze(["respond_level_up"]);
  if (detail === "ShopMenu") return Object.freeze(["shop_purchase", "dismiss_modal"]);
  if (detail === "DialogueBox") return Object.freeze(["dismiss_modal", "answer_dialogue"]);
  if (DISMISSIBLE_MODAL_TYPES.has(detail)) return Object.freeze(["dismiss_modal"]);
  return null;
}

function openModalSubmissionRefusal(
  snapshot: unknown,
  nodes: readonly Readonly<{ nodeId: string; actionId: string }>[],
  catalogRevision: number,
): BodyProgramSubmitResult | null {
  const firstNode = nodes[0];
  if (firstNode === undefined) return null;
  const reading = snapshot as
    | { actorDispositionKind?: unknown; actorDispositionDetail?: unknown; actorDispositionActionOwned?: unknown }
    | null
    | undefined;
  if (reading?.actorDispositionKind !== "modal" || reading.actorDispositionActionOwned === true) return null;
  const detail = typeof reading.actorDispositionDetail === "string" ? reading.actorDispositionDetail : "";
  const allowedActions = allowedActionsForOpenModal(detail);
  if (allowedActions === null || allowedActions.includes(firstNode.actionId)) return null;
  return Object.freeze({
    code: "rejected",
    verification: Object.freeze({
      accepted: false,
      catalogRevision,
      diagnostics: Object.freeze([
        Object.freeze({
          severity: "error",
          code: `plan_action_blocked_by_open_modal:${firstNode.actionId}:${detail}:clear_first=${allowedActions[0]}`,
          nodeId: firstNode.nodeId,
          path: "",
          message: `An open ${detail} holds the body, so ${firstNode.actionId} cannot run yet; submit ${allowedActions.join(" or ")} first.`,
        }),
      ]),
    }),
    snapshot: null,
  });
}

export function planLookaheadRefusalForSubmission(
  connectionState: unknown,
  nodes: readonly Readonly<{ nodeId: string; actionId: string }>[],
): BodyProgramSubmitResult | null {
  const catalogue = readDeclaredPlanCatalogue(connectionState);
  const inFlight = readInFlightProgrammes();
  const snapshot = (
    connectionState as { snapshot?: { actorDispositionKind?: unknown; activeExecution?: unknown } } | undefined
  )?.snapshot;
  const modalHeldWithoutActiveExecution =
    snapshot?.actorDispositionKind === "modal" &&
    (snapshot.activeExecution === null || snapshot.activeExecution === undefined) &&
    inFlight.programmes.every(
      (programme) =>
        !programme.nodes.some(
          (node) =>
            node.state === "running" || node.state === "host_admitted" || node.state === "awaiting_host_admission",
        ),
    );
  const refusals = planLookaheadRefusals(nodes, catalogue.registrations, inFlight, modalHeldWithoutActiveExecution);
  if (refusals.length > 0) {
    const blockingProgramIds = inFlight.programmes
      .filter(
        (programme) =>
          programme.remaining > 0 && typeof programme.programId === "string" && programme.programId.length > 0,
      )
      .map((programme) => programme.programId);
    return planLookaheadRefusalResult(refusals, catalogue.catalogRevision, blockingProgramIds);
  }
  return openModalSubmissionRefusal(snapshot, nodes, catalogue.catalogRevision);
}

/**
 * What the one node decision is asked of, projected ONCE: the ids this connection offers now, and every id the attached
 * Mod publishes at all.
 *
 * The projection is the adapter's own (`actionCatalog.visibleActions`, never a clause-by-clause recomputation - an earlier
 * message that recomputed it reported every clause passing for `cut_weeds` while `visible` refused it), and both gates
 * that ask the decision read it from here, so neither can hand the decision a catalogue the other would not.
 */
function readBodyProgramCatalogue(
  connection: GameConnection,
  mountedPolicy: IntegrationActionPolicy,
  registrations: readonly IntegrationActionRegistration[],
  enabledActionIds: readonly string[],
): BodyProgramNodeCatalogue {
  const visible = connection.module.actionCatalog.visibleActions(registrations, enabledActionIds, mountedPolicy);
  return Object.freeze({
    visibleActionIds: Object.freeze(visible.map((registration) => registration.actionId)),
    registeredActionIds: Object.freeze(registrations.map((registration) => registration.actionId)),
  });
}

/**
 * The Host's answer to one node's admission challenge, against the connection as it is NOW.
 *
 * THREE DIFFERENT FAILURES SHARED ONE CODE, so the Mod could only answer "unavailable" and the model could only retry:
 * measured 2026-10-26, every program that reached admission came back unavailable in the same second it was sent, and the
 * cause was unreadable from either end. Each cause is named apart.
 *
 * WHAT THE NODE MAY BE IS NOT DECIDED HERE. Whether the challenge's action id is a legal member of a program - a form
 * admitted as a form, its rows answering to the live policy - is `bodyProgramNodeAdmissionRefusal`, the same decision the
 * submission preflight asks, on the same projection of this connection. Measured 2026-11-10: admission tested the action id
 * against the action catalogue itself, so the run's only `for_each` was answered `policy_denied` after the preflight had
 * admitted it. What IS decided here is whether this node may START now: the gate, a readable attachment, and the identity
 * the preflight also saw.
 */
export function createStardewBodyNodeAdmissionValidator(
  connection: GameConnection,
  mountedPolicy: IntegrationActionPolicy,
  retainedPolicyIdentity: FarmhandPolicyIdentity,
): HostNodeAdmissionValidator {
  return (challenge) => {
    if (connection.executionGate?.executable !== true)
      return { result: "unavailable", code: "admission_unavailable:gate_not_executable" };
    let state: IntegrationStateView;
    try {
      state = connection.module.readState(connection);
    } catch {
      return { result: "unavailable", code: "admission_unavailable:read_state_threw" };
    }
    if (!isStateView(state)) return { result: "unavailable", code: "admission_unavailable:state_malformed" };
    if (!state.connected) return { result: "unavailable", code: "admission_unavailable:not_connected" };
    if (state.registrations === undefined)
      return { result: "unavailable", code: "admission_unavailable:no_registrations" };
    // A MOVED IDENTITY IS THE ATTACHMENT'S FACT, NOT THE NODE'S, so it is answered `unavailable` - the answer that keeps
    // the node attempt alive for a new attachment (ADR-006 `:33`) - and it carries the clause's own name instead of
    // degrading into the bare `admission_unavailable` a throw used to become here.
    const identityRefusal = bodyProgramPolicyIdentityRefusal(state, retainedPolicyIdentity);
    if (identityRefusal !== null)
      return { result: "unavailable", code: `admission_unavailable:${identityRefusal.rejectionCode}` };
    const refusal = bodyProgramNodeAdmissionRefusal(
      challenge,
      readBodyProgramCatalogue(connection, mountedPolicy, state.registrations, state.enabledActionIds ?? []),
    );
    if (refusal !== null) return { result: "rejected", code: refusal };
    if (challenge.catalogRevision !== state.catalogRevision) return { result: "rejected", code: "catalog_stale" };
    if (
      challenge.policyIdentity.value !== retainedPolicyIdentity.value ||
      challenge.policyIdentity.capabilityRevision !== retainedPolicyIdentity.capabilityRevision
    )
      return { result: "rejected", code: "policy_identity_mismatch" };
    return {
      result: "granted",
      attachmentGeneration: state.sessionId ?? "",
      policyRevision: retainedPolicyIdentity.value,
    };
  };
}

function readBodyProgramPolicyIdentity(connection: GameConnection): FarmhandPolicyIdentity {
  let state: IntegrationStateView;
  try {
    state = connection.module.readState(connection);
  } catch {
    throw new Error("integration_not_ready");
  }
  if (
    !(isStateView(state) && state.connected && isFarmhandPolicyIdentity(state.policyIdentity)) ||
    state.capabilityRevision !== state.policyIdentity.capabilityRevision
  ) {
    throw new Error("integration_not_ready");
  }
  return Object.freeze({
    value: state.policyIdentity.value,
    capabilityRevision: state.policyIdentity.capabilityRevision,
  });
}

/**
 * The identity this connection publishes now against the one this runtime mounted: the refusal, or `null` when they agree.
 *
 * <p>
 * WHY IT IS NOT A BARE CODE. This clause refused every submission for the rest of a runtime's life and said only
 * `body_program_preflight_rejected`, so the model could not tell a stale catalogue from a policy that had moved and
 * reasonably concluded that batching does not work (2026-10-22: seven of those codes in one session file beside two
 * hundred single steps). The refusing layer holds BOTH halves here - the identity it mounted and the one the Mod
 * published - so it states them: `field=policy_identity`, `expected=<mounted>`, `actual=<published>`.
 * </p>
 * <p>
 * NO NODE IS NAMED, because no node is what this clause judged: it refuses the whole connection, and a node id invented
 * here would send the companion to edit a plan that was never the problem. `node=none` is the renderer's word for it.
 * </p>
 */
function bodyProgramPolicyIdentityRefusal(
  state: IntegrationStateView,
  retainedPolicyIdentity: FarmhandPolicyIdentity,
): BodyProgramRefusal | null {
  const published = state.policyIdentity;
  if (!isFarmhandPolicyIdentity(published) || state.capabilityRevision !== published.capabilityRevision)
    return identityRefusal("policy_identity_unreadable", retainedPolicyIdentity, "unreadable");
  if (
    published.value === retainedPolicyIdentity.value &&
    published.capabilityRevision === retainedPolicyIdentity.capabilityRevision
  )
    return null;
  return identityRefusal("policy_identity_mismatch", retainedPolicyIdentity, identityReading(published));
}

/** The remedy both identity clauses state: the fix is an attachment, and no plan edit can make this clause pass. */
const RETAINED_IDENTITY_REMEDY =
  "the attached Mod published a policy identity this runtime did not mount: the runtime must be re-attached before anything can be submitted";

function identityRefusal(
  rejectionCode: string,
  retainedPolicyIdentity: FarmhandPolicyIdentity,
  actual: string,
): BodyProgramRefusal {
  return Object.freeze({
    rejectionCode,
    failedNodeId: null,
    failedAction: null,
    delta: Object.freeze({
      field: "policy_identity",
      expected: identityReading(retainedPolicyIdentity),
      actual,
      remedy: RETAINED_IDENTITY_REMEDY,
    }),
  });
}

/** One policy identity as one readable value: both halves, because either moving is a different policy. */
function identityReading(identity: FarmhandPolicyIdentity): string {
  return `${identity.value}@${String(identity.capabilityRevision)}`;
}

function isFarmhandPolicyIdentity(value: unknown): value is FarmhandPolicyIdentity {
  if (!(isRecord(value) && hasExactKeys(value, ["value", "capabilityRevision"]))) return false;
  const capabilityRevision = value.capabilityRevision;
  if (
    typeof value.value !== "string" ||
    !/^[0-9a-f]{32}$/iu.test(value.value) ||
    typeof capabilityRevision !== "number"
  )
    return false;
  return Number.isSafeInteger(capabilityRevision) && capabilityRevision > 0;
}

function validateStatusRequest(value: Record<string, unknown>): string | null {
  const allowed = Object.hasOwn(value, "waitMs") ? ["programId", "waitMs"] : ["programId"];
  if (!(hasExactKeys(value, allowed) && isOpaque(value.programId))) return "invalid_body_program_request";
  if (!Object.hasOwn(value, "waitMs")) return null;
  const waitMs = value.waitMs;
  return typeof waitMs === "number" && Number.isSafeInteger(waitMs) && waitMs >= 0 && waitMs <= 30_000
    ? null
    : "invalid_body_program_request";
}
function validateEventsRequest(value: Record<string, unknown>): string | null {
  return hasExactKeys(value, ["programId", "cursor", "pageSize"]) &&
    isOpaque(value.programId) &&
    Number.isSafeInteger(value.cursor) &&
    (value.cursor as number) >= 0 &&
    Number.isSafeInteger(value.pageSize) &&
    (value.pageSize as number) >= 1 &&
    (value.pageSize as number) <= 32
    ? null
    : "invalid_body_program_request";
}
function projectBodyNodeAdmissionResult(
  challenge: BodyNodeAdmissionChallenge,
  result: HostNodeAdmissionResult,
): BodyNodeAdmissionResult {
  switch (result.result) {
    case "granted":
      return Object.freeze({ ...result.grant, result: "granted" });
    case "rejected":
      return Object.freeze({ ...challenge, result: "rejected", code: result.code });
    case "unavailable":
      return Object.freeze({ ...challenge, result: "unavailable", code: result.code });
    default:
      return assertNever(result);
  }
}

/**
 * The composition's body-node admission, measured: from the Mod's challenge reaching this Host to the result this Host
 * sends back.
 *
 * This is the interval the cross-language gap lives in - the Mod's own journal append is measured on the Mod side, and
 * everything between that append and its effect on the Host is either this admission or the wire. It is deliberately
 * NOT a `bridgeDiagnostics` stage: that union is the fail-closed refusal channel, and a duration published there would
 * make "this was refused" and "this took 40 ms" the same field.
 */
export function createTracedBodyNodeAdmission(
  runTrace: RunTrace,
  admit: (challenge: BodyNodeAdmissionChallenge) => Promise<HostNodeAdmissionResult>,
): (challenge: BodyNodeAdmissionChallenge) => Promise<BodyNodeAdmissionResult> {
  return async (challenge) => {
    const span = runTrace.begin(RUN_SPAN_NAMES.admission, {
      programId: challenge.programId,
      nodeId: challenge.nodeId,
      nodeAttempt: challenge.nodeAttempt,
      admissionAttempt: challenge.admissionAttempt,
      actionId: challenge.actionId,
    });
    let decision: HostNodeAdmissionResult;
    try {
      decision = await admit(challenge);
    } catch (error) {
      span.end({ failed: describeTraceFailure(error) });
      throw error;
    }
    span.end(
      decision.result === "granted" ? { result: decision.result } : { result: decision.result, code: decision.code },
    );
    return projectBodyNodeAdmissionResult(challenge, decision);
  };
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/**
 * What a status read answers BESIDE the journal snapshot: the final ledger of a stopped plan, or the live progress of one
 * that still owes a publication.
 *
 * <p>
 * EXACTLY ONE, never both. They spell the same nodes: `progress.nodes` carries each node's state and the clock this Host
 * has watched it there, and the settled ledger carries each node's state with the Mod's own terminal code. On a stopped
 * plan the clocks are meaningless (`remaining` is `0` by definition) and the codes are the whole of what a reader needs,
 * so publishing both would state every node twice and leave a reader joining two lists. Measured `round43`: 29 of 96
 * turns were status polls - an answer that needs a second question produces exactly that.
 * </p>
 * <p>
 * WHEN THERE IS NO LEDGER: a program this runtime never settled - a rejected candidate, an id from another session, a
 * watch that expired - answers with the live progress, which is what this tool always did. The poll never RE-DERIVES a
 * settlement (an events walk, a second read) to fill the gap: the fact will arrive on the pump, and answering with a
 * rendering the settlement did not produce is what would make the two disagree.
 * </p>
 */
const planAnswerReading = (
  result: unknown,
  progress: ProgramStatusProgress | null,
  ledger: SettledProgramAnswer | null,
): Readonly<{ progress: ProgramStatusProgress | null } | { settled: SettledProgramAnswer }> =>
  ledger !== null && isTerminalProgramStatus(result) ? Object.freeze({ settled: ledger }) : Object.freeze({ progress });

/**
 * One tool result, with the wait's own outcome BESIDE the payload, not inside it.
 *
 * `waited` is `null` for a plain read, so a caller can tell "I did not wait" from "I waited and it was still
 * running" - the distinction the poll loop existed to express and a fixed `running` reply hides. `reading` rides
 * beside them both, because a read that did not wait still has to say how much work is left for the next decision to
 * be an informed one; it is absent only for the tools that have no plan to report on. It is `progress` OR `settled`,
 * never both (`planAnswerReading`).
 *
 * `staleSnapshot` and `staleSnapshotReplaced` are the same kind of fact, published for the same reason: a snapshot
 * older than what this connection already delivered is not a statement about the plan, and it must not be read as one
 * (`program-event-delivery.ts`). `staleSnapshot` means the answer being returned IS that snapshot - the journal did not
 * catch up when it was re-read - and `staleSnapshotReplaced` means one was received and the answer reports the current
 * read instead. Both are absent on every answer that never met a lagging snapshot.
 */
/**
 * Compact one status snapshot's `nodes` array for model-facing tool text: drop raw Mod trace
 * (`evidence`, `postconditionVerification`) on settled non-`for_each` `succeeded` nodes while keeping
 * failures, active/unsettled nodes, `for_each` pass tables, and structured `chore`/`evicted` intact.
 */
function compactPlanNodeForModelText(node: unknown): unknown {
  if (!isRecord(node) || node.state !== "succeeded" || node.actionId === "for_each") return node;
  if (!("evidence" in node || "postconditionVerification" in node)) return node;
  const { evidence: _evidence, postconditionVerification: _verdict, ...rest } = node;
  return rest;
}

function compactNodesForModelText(nodes: readonly unknown[]): readonly unknown[] {
  let changed = false;
  const compacted = nodes.map((node) => {
    const next = compactPlanNodeForModelText(node);
    if (next !== node) changed = true;
    return next;
  });
  return changed ? compacted : nodes;
}

function compactStatusSnapshotForModelText(snapshot: unknown): unknown {
  if (!(isRecord(snapshot) && Array.isArray(snapshot.nodes))) return snapshot;
  const nodes = compactNodesForModelText(snapshot.nodes);
  return nodes === snapshot.nodes ? snapshot : { ...snapshot, nodes };
}

function compactSettledAnswerForModelText(answer: unknown): unknown {
  if (!(isRecord(answer) && Array.isArray(answer.nodes))) return answer;
  const nodes = compactNodesForModelText(answer.nodes);
  return nodes === answer.nodes ? answer : { ...answer, nodes };
}

function compactProgramStatusEntryForModelText(entry: unknown): unknown {
  if (!isRecord(entry)) return entry;
  let next: Record<string, unknown> = entry;
  if (Array.isArray(next.nodes)) {
    const snapshot = compactStatusSnapshotForModelText(next);
    if (snapshot !== next) next = snapshot as Record<string, unknown>;
  }
  if ("snapshot" in next) {
    const snapshot = compactStatusSnapshotForModelText(next.snapshot);
    if (snapshot !== next.snapshot) next = { ...next, snapshot };
  }
  if ("settled" in next) {
    const settled = compactSettledAnswerForModelText(next.settled);
    if (settled !== next.settled) next = { ...next, settled };
  }
  return next;
}

/**
 * Strip raw per-node execution trace bloat from status `content[0].text` while leaving `details` untouched.
 */
export function compactProgramStatusForModelText<T>(published: T): T {
  if (!isRecord(published)) return published;
  let next: Record<string, unknown> = published;
  if ("snapshot" in next) {
    const snapshot = compactStatusSnapshotForModelText(next.snapshot);
    if (snapshot !== next.snapshot) next = { ...next, snapshot };
  }
  if ("settled" in next) {
    const settled = compactSettledAnswerForModelText(next.settled);
    if (settled !== next.settled) next = { ...next, settled };
  }
  if (Array.isArray(next.programs)) {
    const programs = next.programs.map((program) => compactProgramStatusEntryForModelText(program));
    if (programs.some((program, index) => program !== (next.programs as unknown[])[index]))
      next = { ...next, programs };
  }
  if (Array.isArray(next.results)) {
    const results = next.results.map((result) => compactProgramStatusEntryForModelText(result));
    if (results.some((result, index) => result !== (next.results as unknown[])[index])) next = { ...next, results };
  }
  return next as T;
}

export function toolResult<TDetails>(
  details: TDetails,
  waited: ProgramStatusWaitFacts | null,
  reading?: Readonly<{ progress?: ProgramStatusProgress | null; settled?: SettledProgramAnswer | null }> | null,
  staleness?: Readonly<{ current: ProgramSnapshotStaleness | null; replaced: ProgramSnapshotStaleness | null }>,
) {
  const published = {
    ...(details as Record<string, unknown>),
    ...(waited === null ? {} : { waited }),
    ...(reading?.progress === undefined ? {} : { progress: reading.progress }),
    ...(reading?.settled === undefined || reading.settled === null ? {} : { settled: reading.settled }),
    ...(staleness?.current === undefined || staleness.current === null
      ? {}
      : { staleSnapshot: staleness.current.code }),
    ...(staleness?.replaced === undefined || staleness.replaced === null
      ? {}
      : { staleSnapshotReplaced: staleness.replaced.code }),
  } as TDetails;
  const modelTextPayload = compactProgramStatusForModelText(published);
  return Object.freeze({
    content: [{ type: "text" as const, text: JSON.stringify(modelTextPayload) }],
    details: published,
  });
}
export type HostGameRuntimeMaterializerOptions = Readonly<{
  gameOperationalGateNonceSha256?: string;
  /**
   * Opaque capability minted only by the healthy local Voice Gateway client.
   * The materializer alone supplies the receipt-backed session id and Host
   * interruption admission; absent means no presentation tools.
   */
  gameVoicePresentation?: GameVoicePresentationAttachment;
  /** Optional Host-gated streaming speech sink for Game turns (Chat TTS stays independent). */
  gameSpeechSink?: ChatVoiceSpeechPublisher;
  /** Preview-only parent IPC attestation; absent for every ordinary production launch. */
  liveSourceAttester?: LiveSourceAttester;
  /**
   * Companion presentation locale from the single frontend-set language
   * preference (Tavern settings). Subsumes every presentation/Agent-session
   * locale so Host and Mod stay aligned; default zh-CN kept for existing
   * callers that predate the preference store.
   *
   * The value is the player's own BCP-47 tag (bounded by the preference store's
   * COMPANION_LOCALE_PATTERN), not a closed pair: an operator or fixture may hand in
   * any tag the runtime can speak, and the prompt layer names what it knows.
   */
  companionLocale?: CompanionLocale;
  /**
   * Optional fire-and-forget companion-language listener invoked after a
   * companion text successfully presented to the Game (e.g. to stream the
   * same line to TTS). A throwing listener never fails the presentation.
   */
  onCompanionTextPresented?: (text: string, locale: string) => void;
  onProviderEvent?: ProviderEventObserver;
  /**
   * Optional fire-and-forget observer for Host-minted world facts
   * (`companion_arrival`, `partner_presence_edge`, etc.). Never alters control flow.
   */
  onHostMintedFact?: (fact: WorldFact, producedBy: FactProducer) => void;
  /**
   * Cross-surface BaseIdentityProfile plus reviewed persona, assembled by the
   * Host from the same canonical identity-profile source the Chat surface
   * consumes. Absent keeps the default companion profile; the system never
   * fabricates a persona for a Game call.
   */
  identityProfile?: import("../../../identity-profile.js").IdentityProfile;
  /**
   * Host-owned reviewed WorldBook binding. Absent keeps Game without a world
   * book; the system never invents world lore for the Game surface.
   */
  worldBook?: import("../../../worldbook.js").WorldBookBinding;
}>;

/**
 * What the Game composition hands its loop besides the session: the integration route a stale reading is refreshed through,
 * and the route a fact this pump minted is published by.
 */
export type GameCompanionLoopInput = Readonly<{
  session: RuntimeSession["session"];
  /** Preview-only parent IPC attestation; absent for every ordinary production launch. */
  liveSourceAttester?: LiveSourceAttester | undefined;
  voiceSink?: ChatVoiceSpeechPublisher | undefined;
  volatileContext?: CompanionTurnVolatileContext | undefined;
  /** The integration the companion is attached to; its own observation route is what a refresh asks. */
  connection: GameConnection;
  /** Where a fact this pump minted goes: the Host's Host-minted-fact route. */
  publish: (fact: WorldFact) => void;
  /** This run's span recorder: the loop's delivery and turn-tail spans land in it. */
  runTrace?: RunTrace;
  /**
   * Where each delivered turn's rendered environment line is recorded, and it is REQUIRED of every Game mount.
   *
   * <p>
   * The record answers "what did the model actually read", which is exactly the question nobody can reconstruct after a
   * run: the session stores MESSAGES, so the paragraph's own bytes are gone the moment the request is assembled. It is
   * not optional here because a mount that skipped it left two verdict readings unanswerable (`round95`: rows 2 and 5,
   * `NOT EXERCISED` on a file the run was supposed to write), and a constructor that can be called without one makes that
   * silence a choice somebody has to remember not to make.
   * </p>
   */
  environmentFactsRecord: EnvironmentFactsRecordPort;
  /**
   * The gate the expression action tools already read (`RuntimeSession.expressionTurnGate`).
   *
   * It is handed here rather than minted here because the tools were mounted with it before this loop existed: the
   * boundary that binds the opener has to be the same object the tool result consults, or the hint and the account would
   * be two different decisions.
   */
  expressionTurnGate?: ExpressionTurnGate;
  onBatchDeliveredFacts?: (facts: readonly WorldFact[]) => void;
  onDayStartedBeforeTurn?: (args: Readonly<{ totalDays: number | null }>) => Promise<void>;
  onTurnRecallContext?: (context: TurnRecallContext) => void;
}>;

/**
 * The Game companion loop, with the pump's stale-reading refresh installed on the two routes that own it.
 *
 * <p>
 * ONE construction path, because "is the refresh attached?" is not a reading the composed Host can answer: the pump is
 * the loop's own and nothing the materializer returns carries it, so a wiring that only exists inside
 * `materializeEnter` can be seen in no artifact. Measured 2026-11-10 (`round45`): fifty turns on `revision 352` while
 * every layer that could have asked for a fresh observation stayed silent. The loop the composition drives therefore
 * cannot be built without the port, and `world-state-refresh-attach.test.ts` reads the attachment off the pump this
 * function returns.
 * </p>
 *
 * <p>
 * `observe` is the integration's own route (`StardewBridgeConnection.observe`, the one `stardew_observe` calls), so the
 * pump asks the Mod exactly what the model's own tool asks, and `publish` is `acceptHostMintedFact`, so a refusal cannot
 * become a second way to start a turn.
 * </p>
 */
export function createGameCompanionLoop(input: GameCompanionLoopInput): CompanionLoop {
  const loop = new CompanionLoop(
    input.session,
    undefined,
    input.liveSourceAttester,
    input.voiceSink,
    input.volatileContext,
    undefined,
    input.runTrace,
  );
  // The tools were mounted with this gate before this loop existed, so binding it here is what makes the hint and the
  // account one decision instead of two.
  if (input.expressionTurnGate !== undefined) loop.attachExpressionTurnGate(input.expressionTurnGate);
  if (input.onBatchDeliveredFacts !== undefined) loop.attachBatchFactsHook(input.onBatchDeliveredFacts);
  if (input.onDayStartedBeforeTurn !== undefined) loop.attachDayStartedHook(input.onDayStartedBeforeTurn);
  const sessionId = (
    input.session as { sessionManager?: { getSessionId?: () => string } }
  ).sessionManager?.getSessionId?.();
  const onTurnRecallContext = input.onTurnRecallContext;
  if (typeof sessionId === "string" && sessionId.length > 0) {
    loop.attachTurnRecallContextSink((context) => {
      setTurnRecallContext(sessionId, context);
      onTurnRecallContext?.(context);
    });
  } else if (onTurnRecallContext !== undefined) {
    loop.attachTurnRecallContextSink(onTurnRecallContext);
  }
  loop.pump.attachEnvironmentFactsRecord(input.environmentFactsRecord);
  // THE ONE REFUSAL VOCABULARY every delivery's prose is composed with. The pump renders a refusal's sentence but does
  // not own it: the codes and the sentences are this Mod's (`stardew-action-remedy.ts`), and attaching them here is what
  // keeps the block's instruction identical to the one a refused tool result carries - one table, two surfaces.
  loop.pump.attachRefusalVocabulary(STARDEW_REFUSAL_VOCABULARY);
  loop.pump.attachWorldStateRefresh(
    Object.freeze({
      observe: (look, asker) => {
        const observe = (input.connection as StardewBridgeConnection).observe;
        // The round trip of the refresh the pump asks for when the reading it holds has gone stale: this is exactly the
        // wait the product had no name for (a 34-minute run saw five snapshots and 64 stalled polls).
        //
        // AND THE LOOK IS THE PUMP'S OWN, forwarded unchanged (`OBSERVATION_LOOK`): a zero-argument adapter here type-checks
        // and silently turns every ambient look back into a full census, which is the cost this seam was asked to remove.
        //
        // The ASKER is forwarded for the same reason and by the same rule. This adapter used to pass the literal
        // `"launcher"`, so every `pump_aged` and `pump_opening` refresh was billed to the process that started the run and the
        // observe bill could not separate the ambient pump from the launcher - the one attribution `OBSERVE_ASKERS` exists
        // for (measured 2026-12-09: the pump's own asks were indistinguishable from the launcher's). The pump names its
        // caller; no adapter may rename it.
        return tracedStep(input.runTrace, RUN_SPAN_NAMES.snapshotObserve, { surface: "game" }, () =>
          observe === undefined
            ? Promise.reject(new Error("world_state_observation_route_unavailable"))
            : observe.call(input.connection, look, asker),
        );
      },
      publish: (fact) => input.publish(fact),
    }),
  );
  return loop;
}

async function runReflectWithSettlement(
  runReflect: (runtimeCwd: string) => Promise<unknown>,
  runtimeCwd: string,
  onFinally: () => void,
): Promise<void> {
  try {
    await runReflect(runtimeCwd);
  } catch {
    // Day-boundary reflection failure stays non-blocking.
  } finally {
    onFinally();
  }
}

async function awaitReflectSettlement(reflectPromise: Promise<void>, settleReflectBeforeTurnMs: number): Promise<void> {
  if (settleReflectBeforeTurnMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    reflectPromise,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, settleReflectBeforeTurnMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

export function createGameDayStartedHandler(
  continuityId: string,
  saveId: string,
  runtime: Readonly<{
    paths: Readonly<{ runtimeCwd: string }>;
    refreshSharedPremisesAtDayBoundary: (
      args: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
    ) => Promise<unknown>;
  }>,
  deps: Readonly<{
    pruneOngoingNotes?: typeof pruneGameBuddyOngoingNotes;
    runBackgroundReflect?: (
      runtimeCwd: string,
      context?: Readonly<{ saveId: string; totalDays: number | null }>,
    ) => Promise<unknown>;
    syncSharedPremisesForDayBoundary?: (totalDays: number | null) => Promise<void>;
    readWorldExperienceSummary?: () => string | null;
    settleReflectBeforeTurnMs?: number;
  }> = {},
): (args: Readonly<{ totalDays: number | null }>) => Promise<void> {
  const pruneNotes = deps.pruneOngoingNotes ?? pruneGameBuddyOngoingNotes;
  const runReflect =
    deps.runBackgroundReflect ??
    ((runtimeCwd: string, context?: Readonly<{ saveId: string; totalDays: number | null }>) =>
      reflectCompanionSessionOnce({
        runtimeCwd,
        saveId: context?.saveId ?? saveId,
        totalDays: context?.totalDays ?? null,
        worldExperienceSummary: deps.readWorldExperienceSummary?.() ?? null,
      }));
  const settleReflectBeforeTurnMs = Math.max(0, deps.settleReflectBeforeTurnMs ?? 0);
  let reflectionInFlight = false;
  let lastReflectedTotalDays: number | null = null;
  return async ({ totalDays }) => {
    if (totalDays !== null) {
      await pruneNotes({
        continuityId,
        runtimeCwd: runtime.paths.runtimeCwd,
        saveId,
        currentTotalDays: totalDays,
      }).catch(() => 0);
    }
    const pendingExists = existsSync(join(runtime.paths.runtimeCwd, COMPANION_REFLECTION_PENDING_FILE));
    if (totalDays !== null && !reflectionInFlight && !pendingExists) {
      await deps.syncSharedPremisesForDayBoundary?.(totalDays).catch(() => undefined);
    }
    await runtime.refreshSharedPremisesAtDayBoundary({
      ...(totalDays === null ? {} : { currentTotalDays: totalDays }),
      reflectSettled: !(reflectionInFlight || pendingExists),
    });
    if (totalDays !== null && totalDays !== lastReflectedTotalDays && !reflectionInFlight && !pendingExists) {
      lastReflectedTotalDays = totalDays;
      reflectionInFlight = true;
      const reflectPromise = runReflectWithSettlement(
        (cwd) => runReflect(cwd, { saveId, totalDays }),
        runtime.paths.runtimeCwd,
        () => {
          reflectionInFlight = false;
        },
      );
      await awaitReflectSettlement(reflectPromise, settleReflectBeforeTurnMs);
      if (settleReflectBeforeTurnMs > 0 && !reflectionInFlight) {
        await deps.syncSharedPremisesForDayBoundary?.(totalDays).catch(() => undefined);
        await runtime.refreshSharedPremisesAtDayBoundary({
          currentTotalDays: totalDays,
          reflectSettled: true,
        });
      }
    }
  };
}

function createSaveVisitRecorder(store: SaveVisitStore, saveId: string): (observedTotalDays: number) => void {
  return (observedTotalDays) => {
    void store.recordSaveVisitTotalDays(saveId, observedTotalDays).catch(() => undefined);
  };
}

function initialGameNoteTotalDays(
  execution: Readonly<{
    launch: Readonly<{ initialFacts: readonly WorldFact[] }>;
    connection: GameConnection;
  }>,
): number | null {
  for (const fact of execution.launch.initialFacts) {
    const totalDays = totalDaysFromWorldFact(fact);
    if (totalDays !== null) return totalDays;
  }
  const connectionState = (execution.connection as { state?: { snapshot?: Snapshot | null } } | undefined)?.state;
  return totalDaysFromSnapshot(connectionState?.snapshot);
}

type GameEnterMountState = {
  announceHostFact: (fact: WorldFact, producedBy: FactProducer) => void;
  observeSettledProgramNodes: (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
  ) => void;
};

type GameEnterMount = Readonly<{
  runTrace: RunTrace;
  ports: ReturnType<typeof materializeAuthenticatedStardewLaunchPorts>;
  recovery: ReturnType<typeof readStardewRecoveryBindingContext>;
  recoveryJournal: StardewLogicalActionRecoveryJournal;
  companionLocale: CompanionLocale;
  constructed: Awaited<ReturnType<typeof createMaterializedGameRuntime>>;
  closeFixedTools: () => Promise<void>;
  planWaitController: ReturnType<typeof createPlanWaitController>;
  speechBridge: ReturnType<typeof createCompanionTurnSpeechBridge>;
  state: GameEnterMountState;
}>;

async function prepareGameEnterMount(
  execution: GameRuntimeBindingExecution,
  admission: OpaqueS4cMaterializationAdmission,
  permit: ProductionGamePermit,
  options: HostGameRuntimeMaterializerOptions,
): Promise<GameEnterMount> {
  // One recorder per Game runtime: the run id is the game session this runtime is bound to.
  const runTrace = createRunTrace(permit.gameSessionId);
  const mountedPolicy = execution.connection.module.parsePolicy(execution.connection.module.defaultPolicy);
  const retainedPolicyIdentity = readBodyProgramPolicyIdentity(execution.connection);
  const recoveryIdentity = createStableGameRuntimeBindingIdentity(execution);
  const recoveryJournal = await tracedStep(
    runTrace,
    RUN_SPAN_NAMES.journalRead,
    { journal: "recovery", at: "mount" },
    () =>
      StardewLogicalActionRecoveryJournal.open(
        Object.freeze({
          directory: join(
            execution.runtimeRoot,
            "stardew-recovery",
            recoveryIdentity.continuityId,
            recoveryIdentity.saveId,
            recoveryIdentity.worldId,
          ),
          scope: recoveryIdentity,
        }),
      ),
  );
  const bodyProgramAdmission = new HostNodeAdmissionService(
    recoveryJournal,
    createStardewBodyNodeAdmissionValidator(execution.connection, mountedPolicy, retainedPolicyIdentity),
  );
  const ports = materializeAuthenticatedStardewLaunchPorts(
    execution,
    admission,
    createTracedBodyNodeAdmission(runTrace, (challenge: BodyNodeAdmissionChallenge) =>
      bodyProgramAdmission.admit(challenge),
    ),
  );
  const recoveryContext = createStardewRecoveryBindingContext(execution, recoveryJournal);
  const bodyProgramConsumer = Object.freeze(Object.create(null)) as BodyProgramConsumer;
  // The Mod owns the capability surface (architecture #635), so when it says it cannot honour a program the Host
  // must not mount one. Measured 2026-10-18: the companion submitted real programs and every submission came
  // back `body_program_journal_unavailable`, because the journal opened only as far as `RecoveryRequired` and
  // composed no controller - an advertised capability that could not be honoured, which reads to the model as a
  // broken tool rather than an absent one.
  const bodyProgramUnavailableReason =
    (execution.connection as { state?: { bodyProgramUnavailableReason?: string | null } }).state
      ?.bodyProgramUnavailableReason ?? null;
  const bodyProgramMounted = bodyProgramUnavailableReason === null;
  // The decision is REPORTED, not just applied: whether the companion can batch a day's work at all hinges on it,
  // and when the tools went missing between two runs the artifacts said nothing about why (measured 2026-10-18:
  // manifests from 10:41-11:15 carry the three program tools, every manifest from 13:06 on carries none, and the
  // Mod's own log for the later runs says the routes are live). The marker lands in the run log next to the
  // harness's own, so "the companion did not batch" can be told apart from "it was never offered the tool".
  // The two readers are deferred, so the marker also says how far the offer went.
  process.stderr.write(
    `BODY_PROGRAM_MOUNT ${JSON.stringify({
      unavailableReason: bodyProgramUnavailableReason,
      mounted: bodyProgramMounted,
      readers: bodyProgramMounted ? "at_mount" : null,
    })}\n`,
  );
  if (bodyProgramMounted)
    bodyProgramConsumers.set(bodyProgramConsumer, { port: ports.bodyProgram, available: true, active: 0 });
  mountedBodyProgramPort = ports.bodyProgram;
  const closeFixedTools = bodyProgramMounted ? createBodyProgramToolCloser(bodyProgramConsumer) : async () => {};
  // Resolve exactly once for this construction; closures and adapter tools
  // share this same object while live state remains freshly read per call.
  const state: GameEnterMountState = {
    announceHostFact: () => {},
    observeSettledProgramNodes: () => {},
  };
  // The settled digest's route onto the pump, and the one a refused stale-reading refresh takes. Assigned the
  // moment the Host service exists - the tools and the pump's port are built first and cannot see it - and a fact
  // that arrives before then (it cannot: nothing has been submitted and no turn has been opened) is dropped by the
  // no-op rather than queued somewhere else.
  const planWaitController = createPlanWaitController(new Set());
  const speechBridge = createCompanionTurnSpeechBridge();
  const stardewSayTool = createStardewSayTool(speechBridge.speak);
  const bodyProgramTools = bodyProgramMounted
    ? createBodyProgramTools(
        bodyProgramConsumer,
        execution.connection,
        mountedPolicy,
        retainedPolicyIdentity,
        runTrace,
        (fact) => state.announceHostFact(fact, FACT_PRODUCER.programSettlement),
        permit.gameSessionId,
        planWaitController.waitControl,
        (settledNodes) => state.observeSettledProgramNodes(settledNodes),
      )
    : Object.freeze([]);
  const fixedTools = Object.freeze([stardewSayTool, ...bodyProgramTools]);
  const recovery = tracedStep(runTrace, RUN_SPAN_NAMES.journalRead, { journal: "recovery", at: "binding" }, () =>
    readStardewRecoveryBindingContext(recoveryContext),
  );
  // Resolved once, because two things need the SAME answer: the runtime's presentation profile and the locale of
  // the Host's own status lines. Two reads could disagree after a Settings change between them.
  const companionLocale = options.companionLocale ?? (await resolveCompanionLocale(execution.runtimeRoot));
  let constructed: Awaited<ReturnType<typeof createMaterializedGameRuntime>>;
  try {
    constructed = await createMaterializedGameRuntime(
      execution.principal,
      execution.world,
      execution.runtimeRoot,
      execution.connection,
      ports.presentation,
      permit.gameSessionId,
      options.gameOperationalGateNonceSha256,
      options.gameVoicePresentation,
      companionLocale,
      options.onCompanionTextPresented,
      fixedTools,
      Object.freeze({
        resolvedPolicy: mountedPolicy,
        recoveryJournal,
        recoveryBinding: Object.freeze({ scope: recovery.identity, bindingIdentity: recovery.identity }),
        recoveryPort: Object.freeze({
          scope: recovery.identity,
          bindingIdentity: recovery.identity,
          queryExecutionReceipt: recovery.queryExecutionReceipt,
        }),
      }),
      options.identityProfile,
      options.worldBook,
      runTrace,
    );
  } catch (error) {
    await closeFixedTools();
    await recoveryJournal.close();
    throw error;
  }
  return {
    runTrace,
    ports,
    recovery,
    recoveryJournal,
    companionLocale,
    constructed,
    closeFixedTools,
    planWaitController,
    speechBridge,
    state,
  };
}

async function composeGameEnterRuntime(
  execution: GameRuntimeBindingExecution,
  permit: ProductionGamePermit,
  options: HostGameRuntimeMaterializerOptions,
  mount: GameEnterMount,
  runtime: RuntimeSession,
  activateIngress: (host: CompanionHostService) => void,
): Promise<RuntimeDisposal> {
  const {
    runTrace,
    ports,
    recovery,
    recoveryJournal,
    companionLocale,
    constructed,
    closeFixedTools,
    planWaitController,
    speechBridge,
    state,
  } = mount;
  const noteSaveScope = createGameNoteSaveScope({
    saveId: execution.world.saveId,
    totalDays: initialGameNoteTotalDays(execution),
  });
  const experienceBridge = createMaterializerExperienceBridge({
    continuityId: execution.principal.continuityId,
    runtimeCwd: runtime.paths.runtimeCwd,
    saveId: execution.world.saveId,
    sourceSessionId: permit.gameSessionId,
    locale: companionLocale,
    readSnapshot: () => (execution.connection.state as { snapshot?: Snapshot | null } | undefined)?.snapshot ?? null,
    settledDigestKind: PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND,
  });
  state.observeSettledProgramNodes = experienceBridge.onSettledProgramNodes;
  // The export lands beside this runtime's run manifest and is rewritten while the run is live (see
  // `startRunTraceFile`): the evidence package is written before teardown, and a killed run never reaches
  // teardown at all, so a trace written only by the flush below would not exist for either.
  const traceFile = startRunTraceFile(join(dirname(runtime.paths.runManifestPath), RUN_TRACE_FILE_NAME), runTrace);
  await runtime.recoverStardewExecutionReceipts?.(
    Object.freeze({
      scope: recovery.identity,
      bindingIdentity: recovery.identity,
      queryExecutionReceipt: recovery.queryExecutionReceipt,
    }),
  );
  const liveSourceAttester = options.liveSourceAttester;
  const gameVoicePayload =
    options.gameVoicePresentation === undefined
      ? undefined
      : consumeGameVoicePresentationAttachment(options.gameVoicePresentation);
  const loop = createGameCompanionLoop({
    session: runtime.session,
    liveSourceAttester,
    voiceSink: gameVoicePayload?.streamingSink ?? options.gameSpeechSink,
    volatileContext: constructed.volatileAuthoredContext,
    connection: execution.connection,
    runTrace,
    expressionTurnGate: runtime.expressionTurnGate,
    onBatchDeliveredFacts: (facts) => appendPhysicalFrictionObservations(runtime.paths.runtimeCwd, facts),
    onDayStartedBeforeTurn: createGameDayStartedHandler(
      recovery.identity.continuityId,
      execution.world.saveId,
      runtime,
      {
        syncSharedPremisesForDayBoundary: (totalDays) => experienceBridge.syncSharedPremisesForDayBoundary(totalDays),
        readWorldExperienceSummary: () => experienceBridge.formatLivedExperienceForReflection(),
        settleReflectBeforeTurnMs: 25_000,
      },
    ),
    // The run's own answer to "what did the model read": beside the run manifest, so the harness captures it with
    // the session it describes and no product path reads it.
    environmentFactsRecord: createEnvironmentFactsRecord(environmentFactsRecordPath(runtime.paths)),
    // The Host's Host-minted-fact route, which is the same one the settled digest rides: assigned the moment the
    // service exists, and unreachable before then because the Host is what drives a stale reading's measurement.
    publish: (fact) => state.announceHostFact(fact, FACT_PRODUCER.worldStateRefreshRefused),
  });
  planWaitController.bindLoop(loop);
  speechBridge.bindLoop(loop);
  const saveVisitStore = new SaveVisitStore(saveVisitStorePath(runtime.paths.runtimeCwd));
  const saveVisitRecord = await saveVisitStore.read(execution.world.saveId);
  const lifecycle = new IntegrationLifecycleSnapshot(execution.connection.module, execution.connection);
  const host = new CompanionHostService(
    loop,
    execution.launch.events,
    (reasonCode) => {
      lifecycle.markConnectionUnavailable();
      // Loss containment must retain cancellation rejection: seal adapter
      // authority first, then contain every remaining async teardown path.
      execution.launch.revoke(reasonCode);
      void (async () => {
        try {
          await runtime.interruptIntegrationExecutions?.(`integration_${reasonCode}`);
        } catch {
          // The revoked runtime cannot reopen. The rejected cancellation
          // has been observed and contained rather than discarded.
        }
        try {
          runtime.gameplaySubagent?.cancel(`integration_${reasonCode}`);
        } catch {
          // Cancellation is best-effort only after authority revocation.
        }
      })();
    },
    runtime.interruption,
    async (epoch, reasonCode) => {
      if (runtime.cancelIntegrationEpoch === undefined) throw new Error("stop_ledger_cancellation_unavailable");
      await runtime.cancelIntegrationEpoch(epoch, reasonCode);
    },
    async (reasonCode) => {
      if (runtime.gameplaySubagent === undefined) return;
      await runtime.gameplaySubagent.cancel(reasonCode);
    },
    constructed.turnTracker,
    experienceBridge.wrapReceiptBinder(runtime.bindIntegrationReceipt),
    liveSourceAttester,
    // The last mile of "the player speaks and the work stops". The Mod has been able to cancel a program since
    // the journal was written, but nothing on this side ever asked: a STOP sealed the model and left the body
    // walking, because a submitted program is immutable and the Mod only refuses NEW intents.
    //
    // `stopEpoch` is the STOP epoch this interruption just opened, which is exactly the monotonic fence the Mod
    // checks against its own journal. A bridge that is already gone cannot cancel anything, so a refusal there is
    // reported rather than thrown - the STOP itself has already succeeded by this point and must not be undone by
    // a transport that no longer exists.
    (stopEpoch: number) =>
      activeSubmittedProgramIds.size === 0 &&
      lastAcceptedProgramId === null &&
      programStatusProgress.inFlight().programmes.length === 0
        ? Promise.resolve()
        : stopBodyPrograms(mountedBodyProgramPort, stopEpoch).catch((error: unknown) => {
            throw new Error(`body_program_stop_refused:${String(error instanceof Error ? error.message : error)}`);
          }),
    runTrace,
    planWaitController.detachAll,
    options.onHostMintedFact,
  );
  // The settled digest rides the pump from here on. `host` is the only layer that owns it, which is why the
  // tools' sink was left unbound until this line.
  host.setSaveVisitTimeline(
    saveVisitRecord.lastVisitedTotalDays,
    createSaveVisitRecorder(saveVisitStore, execution.world.saveId),
  );
  state.announceHostFact = experienceBridge.wrapHostFactAcceptor(host.acceptHostMintedFact);
  // Attach telemetry AFTER CompanionHostService subscribes to `launch.events.onFact` so
  // buffered startup facts (opening `multiplayer_chat` lines) are never drained before Host attaches.
  experienceBridge.attachFactSource(execution.launch.events.onFact);
  const detachNoteSaveScopeFacts = execution.launch.events.onFact(noteSaveScope.observeFact);
  const operationalGateEvidence =
    options.gameOperationalGateNonceSha256 === undefined
      ? undefined
      : createGameOperationalGateEvidenceProjection(
          execution.connection.module,
          execution.connection,
          execution.launch.events,
          host,
        );
  // Pass an explicit narrow observer adapter. Do not rely on the Host
  // service object being structurally compatible across mixed emitted
  // generations; this is the exact Pi turn lifecycle surface.
  loop.attachProviderObserver(options.onProviderEvent);
  loop.attachTurnObserver(
    Object.freeze({
      beginPlayerBatch: (batchId: string) => host.beginPlayerBatch(batchId),
      endBatch: (batchId: string | undefined) => host.endBatch(batchId),
    }),
  );
  if (
    runtime.presentation?.surface === "game" &&
    runtime.presentation.textPort !== undefined &&
    runtime.presentation.admissionProvider !== undefined
  ) {
    loop.attachNativeGameContentPresenter(
      host.createNativeAssistantContentPresenter({
        sessionId: runtime.presentation.sessionId,
        locale: runtime.presentation.profile.locale,
        admissionProvider: runtime.presentation.admissionProvider,
        textPort: runtime.presentation.textPort,
      }),
    );
  }
  if (gameVoicePayload !== undefined) host.attachVoiceStopper(gameVoicePayload.stopVoice);
  // The player-facing STATUS lane. A Game run's only other outward line is her own voice
  // (`presentNativeAssistantContent`), which needs a turn that exists and says something she means - so a run
  // waiting on the provider had no way to say anything at all. This is the same narrow notice capability Preview
  // mounts, addressed to the same authenticated presentation bridge, and it is a different request on the wire
  // (`system_notice_request`), never a `companion_text` piece.
  host.attachSystemNoticePresenter(createFarmhandSystemNoticePresenter(ports.presentation), companionLocale);
  // The capsule's semantic half. Installed beside the notice presenter because both are the Host's only words to the
  // in-game surface, and a session whose bridge cannot push a status is a session whose capsule falls back to the Mod's
  // own lobby reading - which is a real state, not a failure.
  host.attachCompanionStatusPresenter(createFarmhandCompanionStatusPresenter(ports.presentation));
  const disposeNoteSaveScope = noteSaveScope.activate();
  return Object.freeze({
    session: runtime.session,
    piSessionId: runtime.piSessionId,
    clearGameNoteSaveScope: () => {
      detachNoteSaveScopeFacts();
      disposeNoteSaveScope();
    },
    ...(runtime.gameplaySubagent === undefined ? {} : { gameplaySubagent: runtime.gameplaySubagent }),
    ...(runtime.clearGameOperationalGateMarker === undefined
      ? {}
      : {
          clearGameOperationalGateMarker: runtime.clearGameOperationalGateMarker,
        }),
    ...(operationalGateEvidence === undefined ? {} : { operationalGateEvidence }),
    closeRecoveryJournal: () => recoveryJournal.close(),
    // Written last on purpose, and written again HERE after the interval writer has been running: the export is
    // the run's own evidence, so it must include every span that settled before teardown. Perfetto and
    // chrome://tracing open it directly.
    flushRunTrace: () => traceFile.stop(),
    flushExperienceEpisode: experienceBridge.flushAndDispose,
    closeFixedTools,
    ...(constructed.clearAuthoredContext === undefined
      ? {}
      : { clearAuthoredContext: constructed.clearAuthoredContext }),
    connected: Object.freeze({
      host,
      lifecycleSnapshot: () => lifecycle.snapshot(),
      ...(operationalGateEvidence === undefined ? {} : { nextOperationalGateEvidence: operationalGateEvidence.next }),
      markClosing: () => lifecycle.markClosing(),
      activateIngress: () => activateIngress(host),
    }),
  });
}

export function createHostGameRuntimeMaterializer(
  options: HostGameRuntimeMaterializerOptions = {},
): GameRuntimeMaterializer {
  // THE LIVE ENTRY IS A COMPOSITION ROOT TOO, and it was the one that was missed. `a289273e4` installed the catalogue at
  // `main.ts`, `desktop-host-composition.ts`, the preview root and the compiled-test bootstrap - so every unit test passed while
  // every live run failed: measured 2026-12-10, `action_policy_catalogue_not_installed` fired 11 times in `337333d7`, 15 in
  // `36a999cc`, 16 in `a5a59ddf` and 26 in `86d47ab2`, each time killing the assistant turn at `stopReason: "error"` and
  // burning minutes of the day with no tool executed. The paired and single-player live runners reach the kernel through THIS
  // factory and never through `main.ts`, so the install belongs here, at the entry the runner actually uses.
  installStardewActionPolicyCatalogue();
  return Object.freeze({
    async materializeEnter(reservation, permit): Promise<MaterializedGameRuntime> {
      return await materializeExactEnter(reservation, permit, async (execution, admission) => {
        const mount = await prepareGameEnterMount(execution, admission, permit, options);
        const constructed = mount.constructed;
        const runtime = constructed.runtime;
        let ingressActivated = false;
        const activateIngress = (host: CompanionHostService): void => {
          if (ingressActivated) return;
          ingressActivated = true;
          // These launch-owned facts are intentionally withheld until the
          // semantic enter receipt commits. Their first Pi turn therefore
          // cannot speak before both durable admission and STOP authority.
          host.acceptInitialFacts(execution.launch.initialFacts);
        };
        return await composeGameEnterRuntime(execution, permit, options, mount, runtime, activateIngress);
      });
    },
  });
}

/**
 * Private, read-only reduction of the live integration connection for the Host
 * game-status projection. It owns no lifecycle authority and reads no Chat or
 * origin data.
 */
class IntegrationLifecycleSnapshot {
  #connectionAvailable = true;
  #closing = false;

  public constructor(
    private readonly module: GameIntegrationAdapter,
    private readonly connection: GameConnection,
    private readonly policy?: IntegrationActionPolicy,
  ) {}

  public markConnectionUnavailable(): void {
    this.#connectionAvailable = false;
  }

  public markClosing(): void {
    this.#closing = true;
  }

  public snapshot(): HostGameLifecycleSnapshot {
    const surface = this.#closing ? "returning" : "active";
    if (!this.#connectionAvailable) return unavailable(surface, "absent");
    let state: IntegrationStateView;
    try {
      state = this.module.readState(this.connection);
    } catch {
      return unavailable(surface, "mismatch");
    }
    if (!isStateView(state)) return unavailable(surface, "mismatch");
    if (!state.connected || state.sessionId === null || state.snapshotRevision === null)
      return unavailable(surface, "absent");
    if (this.#closing) return unavailable(surface, "current");

    let count: number;
    try {
      count = this.module.actionCatalog.visibleActions(
        state.registrations ?? [],
        state.capabilities,
        this.policy,
      ).length;
    } catch {
      return unavailable("active", "mismatch");
    }
    if (!Number.isSafeInteger(count) || count < 0 || count > 512) return unavailable("active", "mismatch");
    return Object.freeze({
      availability: "available",
      surface: "active",
      freshness: "current",
      availableCapabilities: Object.freeze({
        category: count === 0 ? "none" : "available",
        count,
      }),
      activeExecution: state.activeExecution === null ? "none" : "active",
      latestAuthoritativeReceipt:
        state.latestReceipt === null
          ? "none"
          : state.latestReceipt.state === "succeeded"
            ? "succeeded"
            : "not_succeeded",
    });
  }
}

function unavailable(
  surface: HostGameLifecycleSnapshot["surface"],
  freshness: HostGameLifecycleSnapshot["freshness"],
): HostGameLifecycleSnapshot {
  return Object.freeze({
    availability: "unavailable",
    surface,
    freshness,
    availableCapabilities: Object.freeze({ category: "none", count: 0 }),
    activeExecution: "none",
    latestAuthoritativeReceipt: "none",
  });
}

function isStateView(value: unknown): value is IntegrationStateView {
  return (
    isRecord(value) &&
    typeof value.connected === "boolean" &&
    (value.sessionId === null || isOpaque(value.sessionId)) &&
    Array.isArray(value.capabilities) &&
    value.capabilities.length <= 512 &&
    value.capabilities.every(isOpaque) &&
    (value.snapshotRevision === null ||
      (typeof value.snapshotRevision === "number" &&
        Number.isSafeInteger(value.snapshotRevision) &&
        value.snapshotRevision >= 0)) &&
    (value.activeExecution === null || isRecord(value.activeExecution)) &&
    (value.latestReceipt === null || isRecord(value.latestReceipt))
  );
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isOpaque(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

type MaterializedGameRuntimeInput = Readonly<{
  principal: Readonly<{
    continuityId: string;
    companionId: string;
    playerId: string;
  }>;
  world: Readonly<{ saveId: string; worldId: string }>;
  runtimeRoot: string;
  connection: GameConnection;
  gameSessionId: string;
}>;

/**
 * The only named Game runtime constructor lives in the construction-zone
 * materializer. It has no public export: an actual runtime becomes durable
 * Game authority only after this module validates an S4b execution and S4c
 * permit, then the later composer terminalizes an exact receipt.
 */
async function createMaterializedGameRuntime(
  principal: MaterializedGameRuntimeInput["principal"],
  world: MaterializedGameRuntimeInput["world"],
  runtimeRoot: string,
  connection: GameConnection,
  presentation: FarmhandPresentationBridge,
  gameSessionId: string,
  gameOperationalGateNonceSha256: string | undefined,
  _gameVoicePresentation: GameVoicePresentationAttachment | undefined,
  companionLocale: CompanionLocale,
  onCompanionTextPresented: ((text: string, locale: string) => void) | undefined,
  fixedTools: readonly ToolDefinition[],
  recoveryAttachment?: Pick<
    import("../../../runtime.js").GameCompanionRuntimeAttachment,
    "recoveryJournal" | "recoveryBinding" | "recoveryPort"
  > &
    Readonly<{ resolvedPolicy: IntegrationActionPolicy }>,
  identityProfile?: import("../../../identity-profile.js").IdentityProfile,
  worldBook?: import("../../../worldbook.js").WorldBookBinding,
  runTrace?: RunTrace,
): Promise<
  Readonly<{
    runtime: RuntimeSession;
    turnTracker: GameTurnLineageTracker;
    clearAuthoredContext?: () => Promise<void>;
    volatileAuthoredContext?: CompanionTurnVolatileContext;
  }>
> {
  const identity = Object.freeze({
    continuityId: principal.continuityId,
    companionId: principal.companionId,
    playerId: principal.playerId,
    saveId: world.saveId,
    worldId: world.worldId,
  });
  // Game-surface persona/world-book assembly is Host-owned and reads the same
  // canonical identity-profile and world-book files the Chat surface consumes,
  // so an imported character card is present in Game without any caller (or
  // live-run script) supplying it. Missing files keep the default profile and
  // an empty Book; system assembly never fabricates content and never writes
  // (only the runtime core creates the default profile when absent).
  const context = await tracedStep(runTrace, RUN_SPAN_NAMES.promptContext, { surface: "game" }, () =>
    assembleGameRuntimeContext({
      identity,
      runtimeRoot,
      ...(identityProfile === undefined ? {} : { identityProfile }),
      ...(worldBook === undefined ? {} : { worldBook }),
      ...(companionLocale === undefined ? {} : { locale: companionLocale }),
    }),
  );
  const assembledProfile = context.profile;
  const assembledWorldBook = context.worldBook;
  const assembledScenario = context.scenario;
  const assembledWorldInfo = context.worldInfo;
  // The generation preset's tail entry, when this runtime cwd was provisioned with a preset that places one at the
  // tail. It is published as the catalog's `postHistoryInstructions`; the card's own closing direction is not, and
  // that pair is the R-2 decision `buildGameSurfaceAuthoredCatalog` records.
  const assembledPresetPostHistory = context.preset?.postHistory;
  const turnTracker = new GameTurnLineageTracker();
  const presentationLocale = companionLocale;
  const hostBindingFactory = (handle: Readonly<{ interruption: CompanionInterruption }>) => {
    if (!isFarmhandPresentationBridge(presentation)) throw new Error("game_presentation_bridge_unavailable");
    return Object.freeze({
      surface: "game" as const,
      profile: Object.freeze({ locale: presentationLocale, text: true, speech: null }),
      sessionId: gameSessionId,
      textPort: createFarmhandCompanionPresentationPort(
        presentation,
        createFarmhandPresentationEpochAdmission(handle.interruption),
        onCompanionTextPresented,
        runTrace,
      ),
      admissionProvider: createGamePresentationAdmissionProvider(turnTracker, handle.interruption),
    });
  };
  // The player's own model configuration is a precondition of the surface, and
  // the operational gate nonce decides only whether the gameplay worker is
  // armed. A model-less Game session is not a degraded session but a dead one,
  // so the attachment builder fails closed before any runtime exists.
  const gameplayWorkerEnabled = gameOperationalGateNonceSha256 !== undefined;
  // The player's connections live in the identity-scoped runtime directory, so the
  // attachment reads the same record `runtime-core` resolves this runtime's provider
  // entry and credential from - the one the Chat surface reads too.
  const runtimeAttachment = await createGameRuntimeAttachment({
    runtimeRoot,
    agentDir: resolveRuntimePaths(identity, runtimeRoot).agentDir,
    gameplayWorkerEnabled,
    hostBindingFactory,
    ...(recoveryAttachment === undefined ? {} : { recoveryAttachment }),
  });
  const runtime = await createMaterializedGameCompanionRuntime(
    identity,
    runtimeRoot,
    connection,
    gameSessionId,
    gameOperationalGateNonceSha256 === undefined
      ? undefined
      : Object.freeze({ nonceSha256: gameOperationalGateNonceSha256 }),
    undefined,
    runtimeAttachment,
    Object.freeze({
      fixedTools,
      // The live Game surface's action vocabulary is the plan builder's, so its runtime never mounts the adapter's
      // per-action tools: they are the same 92 executable actions (host/src/extensions/stardew/tools/body-program-script.ts), and a one-step
      // tool beside the plan tool only invites one-step runs. It is not a flat surface's fallback either - when the Mod
      // reports no Body Program surface this runtime has none, and the materializer's own `BODY_PROGRAM_MOUNT` marker
      // names that state instead of re-mounting ninety-five single-step tools.
      planActionSurface: true as const,
      resolvedPolicy:
        recoveryAttachment?.resolvedPolicy ?? connection.module.parsePolicy(connection.module.defaultPolicy),
      ...(assembledProfile === undefined ? {} : { initialProfile: assembledProfile }),
      ...(assembledWorldBook === undefined ? {} : { worldBook: assembledWorldBook }),
      ...(runTrace === undefined ? {} : { runTrace }),
    }),
  );
  // The Game surface carries the same reviewed companion the Chat surface
  // does. Its reviewed always-on WorldBook is a Tier 2 m[0] stable source
  // (typed `lorebook_constant`), and the companion's own scenario rides the
  // same tier (typed `scenario`): neither is a system-prompt blob or a lookup
  // the model must remember, and both share the prefix cache with the rest of
  // m[0]. Publication is process-local and keyed by the exact Pi session; the
  // returned clear is registered with the runtime disposal so a closed Game
  // session leaves no authored materialization behind.
  //
  // The capability itself is retained, not just its clear: the SAME catalog now
  // also carries the card's keyword-gated entries as per-turn volatile candidates,
  // and binding one turn's selection to its exact delivered batch is what makes
  // them reach this surface at all. Without the retained capability the published
  // volatile candidates would sit in the registry with no one to select them.
  const authoredContext =
    assembledWorldBook === undefined &&
    assembledScenario === undefined &&
    assembledWorldInfo === undefined &&
    assembledPresetPostHistory === undefined
      ? undefined
      : await (async (): Promise<
          import("@cortexkit/pi-magic-context/tavern").TavernAuthoredContextRuntimeCapability
        > => {
          const profileMetadata = identityProfileMetadata(runtime.profile);
          const scope = Object.freeze({
            continuityId: identity.continuityId,
            sessionId: runtime.piSessionId,
            surface: "game" as const,
            threadId: /^[A-Za-z0-9._-]{1,128}$/u.test(gameSessionId) ? gameSessionId : identity.companionId,
            profile: Object.freeze({
              profileId: profileMetadata.profileId,
              revision: profileMetadata.revision,
              canonicalHash: profileMetadata.canonicalHash,
            }),
          });
          const catalog = buildGameSurfaceAuthoredCatalog(
            scope,
            assembledWorldBook,
            {
              char: runtime.profile.identity.name,
            },
            assembledScenario,
            assembledWorldInfo,
            assembledPresetPostHistory,
          );
          try {
            return publishGameBuddyAuthoredStableCatalog(catalog.scope, catalog);
          } catch (error) {
            // A failed publication must not leave a live runtime behind: the
            // caller only receives a runtime from a successful mount.
            runtime.session.dispose();
            throw error;
          }
        })();
  return Object.freeze({
    runtime,
    turnTracker,
    ...(authoredContext === undefined
      ? {}
      : {
          clearAuthoredContext: async (): Promise<void> => {
            await authoredContext.clear();
          },
          volatileAuthoredContext: Object.freeze({
            bind: (turnId: string, deliveredBatch: string): void => {
              tracedStep(runTrace, RUN_SPAN_NAMES.promptBlocks, { turn: turnId }, () =>
                authoredContext.materializeVolatileForTurn(turnId, deliveredBatch, gameTurnWorldStateText(connection)),
              );
            },
            clear: (turnId: string): void => {
              authoredContext.clearVolatileForTurn(turnId);
            },
          }),
        }),
  });
}

/**
 * The live world-state line the companion is handed each turn.
 *
 * This is the exact text Magic Context injects for the same turn: the runtime registers
 * `formatGameEnvironmentFacts` over the authenticated Mod snapshot as its environment-facts
 * provider (`runtime-core.internal.ts:1010-1017`), and the vendored transform pass writes what
 * that provider returns as `<runtime-environment>`. Selecting the companion's own world-book
 * entries against it therefore keys them on what is happening now - the weather, the clock,
 * the season, her actor's stamina, where they are - AND on text the model demonstrably reads,
 * rather than on a state the browser or a caller supplied. An absent snapshot renders nothing
 * instead of inventing state, exactly as the provider does.
 *
 * Exported so the Game channel's corpus is verifiable by name rather than only through a
 * mounted runtime.
 */
export function gameTurnWorldStateText(connection: GameConnection): string {
  const snapshot = (connection as { state?: { snapshot?: Snapshot | null } }).state?.snapshot;
  if (snapshot === null || snapshot === undefined) return "";
  return formatGameEnvironmentFacts(snapshot, (snapshot.presentationLocale ?? "").toLowerCase().startsWith("zh"));
}

function isFarmhandPresentationBridge(value: unknown): value is FarmhandPresentationBridge {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as FarmhandPresentationBridge).presentCompanionText === "function" &&
    typeof (value as FarmhandPresentationBridge).presentSystemNotice === "function" &&
    typeof (value as FarmhandPresentationBridge).state?.snapshot === "object"
  );
}
