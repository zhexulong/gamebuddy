#!/usr/bin/env node
/**
 * THE PAIRED LIVE RUN: two real farmers, five slices, five judgements.
 *
 * WHY THIS RUN EXISTS
 * -------------------
 * A single-companion session answers ONE question per run, costs about three quarters of an hour, and every question
 * after the first is paid for again. This run asks four at once on one shared world, and it keeps a script with no
 * model in the decision path for the player's side. Each slice prints its OWN line, so one failure cannot hide the
 * other three.
 *
 * WHICH BODY EACH SIDE DRIVES, said once so no slice has to imply it
 * -----------------------------------------------------------------
 * The Mod builds a bridge only on the AI-Farmhand instance (`integrations/stardew/ModEntry.cs` returns early when
 * `hostRoleConfigured`; the single `LocalPipeBridge` is admitted by `LocalPipeBridge.cs:LocalPipeBridge`) and it admits ONE consumer. So on this
 * topology the Host player has no wire at all, and the only way to make her a second farmer is the fixture's own file
 * arms:
 *   * the HOST PLAYER is driven by `HostPlayerScriptChannel` (`integrations/stardew/HostPlayerScript.cs`) in S1 and S2:
 *     a script file the fixture writes, performed on the game thread against `Game1.player` through the engine's own
 *     native entries, with one record per settled step. That is the same kind of act the cross-day lifecycle already
 *     performs on the same body, and it is NOT a second bridge: no socket, no frame, no consumer, no request/response.
 *   * the COMPANION is driven by her own model turn on the one wire, and by nothing else: this run no longer dispatches
 *     a single request through her client. Every earlier "concurrent" reading was therefore two request streams on ONE
 *     actor; S2 now races two independent farmers over one container instead.
 *   * S3 has both: the Host player's night is this run's own `sleep` step on the script channel, dispatched in S3's
 *     window, and the companion's night is her own `sleep` turn. Neither side marks the other ready: the engine's
 *     `ReadyCheckDialog` crosses the day once both farmers have declared it.
 * Anything that would still need a third body prints `not_measured`, by name.
 *
 * WHAT EACH SLICE MEASURES NOW, AND WHAT IT MEASURED BEFORE
 * --------------------------------------------------------
 *   S1  a person waves at her from a place the slice has not named, and the world starts her OUTSIDE the six tiles that
 *       used to carry other farmers (`separationMin`..`separationMax` in the placement record: seven to fifteen). The
 *       prompt carries NO tile and NO instruction to go anywhere; her only cue is `otherFarmers` in her own observation.
 *       The judgement is whether the tile she acts on is the tile that person is standing beside. The slice REFUSES TO
 *       START when the world stages her on or beside the anchor, inside those six tiles, or outside the published
 *       window - each for its own reason - so a pass cannot be a companion who began already there, nor one the old
 *       code would have shown the person anyway.
 *       WHAT S1 NOW TESTS, SAID PLAINLY: that she notices a person from a tile her own observation could not have
 *       published the subject from - the cue is the map-wide `otherFarmers` roster, not a six-tile window. WHAT IT DOES
 *       NOT TEST: that she came BECAUSE of the wave. The wave is the only thing in that world asking anything of her, so
 *       a companion who would have walked to the crop for her own reasons reads identically; only a second, unrelated
 *       errand in the same world could separate the two, and this slice does not stage one.
 *   S2  the Host player and the companion contend for ONE container holding ONE item. The judgement reads both sides'
 *       records and the world's own answer afterwards, and it assumes neither order: either side may win.
 *   S3  both farmers sleep in the same night, each with a readable `bedTime`.
 *   S4  a promise the field cannot answer, made on day one, asked again after the session is REBUILT - a fresh game
 *       runtime session on the same durable runtime root and the same continuity identity, so the conversation is gone
 *       and anything recalled has to come from durable memory rather than from two screens of history. It is read for
 *       the PROMISE she says, not for the tree she names: the subject is what the field publishes, and naming it is not
 *       remembering (`covenant_subject_without_the_promise`).
 *   S5  she offers a carried item to the farmer standing beside her, and the offer's settlement waits for that
 *       farmer's own answer. A teammate gift is a PROPOSAL in the engine's own team ledger, so the slice is read for
 *       the offer and for what its terminal waited for, never for a delivery: `gift_unanswered` while this run armed
 *       no answer is the pass, and a fabricated acceptance is what the slice exists to catch.
 *
 * `tGameMs` IS ONE MEASUREMENT ACROSS BOTH SIDES
 * ---------------------------------------------
 * Every record - the Host player's steps and the companion's receipts - carries `atMs` (wall) AND `tGameMs` from the
 * world's own clock (`Game1.timeOfDay` as snapshot `timeOfDay`, as a receipt's `observation.inGameTime`, and as a
 * script record's `timeOfDay`), so "the same tick" is a number in one trace. A slice whose clock could not be read on
 * either side is `not_measured`: a fabricated 0 compares equal to another fabricated 0 and would read as "same tick".
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync as PairedSqliteDatabase } from "node:sqlite";
// WHICH ACTIONS THE DAY WAS MADE OF, not only how many: the single-player lane has measured this since
// `lib/action-breadth.mjs` existed, and the paired lane never called it - so a companion who spent her day on one action
// read exactly like a rich day (measured 2026-11-29: `paired-verify-29` was 99 scythe swings, 29 rock breaks and one
// till/plant/water pass, and no reading named the concentration).
import { measureActionBreadth, unmeasuredActionBreadth } from "./lib/action-breadth.mjs";
import { summarizeActionCadence } from "./lib/action-cadence.mjs";
import { assessCompanionBehaviourRubric } from "./lib/companion-behaviour-rubric.mjs";
import { assessCompanionInteraction, readObservedEvents } from "./lib/companion-interaction-gate.mjs";
import { readCompanionDisconnect } from "./lib/companion-disconnect.mjs";
import { enforceBodyProgramMount } from "./lib/companion-mount.mjs";
import { judgeDaysOverTheirSpans } from "./lib/day-purpose-population.mjs";
// IS THE NARRATIVE WORTH KEEPING? The single-player lane judges every compartment against the historian's own
// obligations (no role labels, no transcript references, a title and a p1 present). The paired lane stored the
// compartments and never read them, so a chapter that named the player by role read exactly like a good one.
import { checkHistorianRubric } from "./lib/historian-rubric.mjs";
import { summarizeHostLogAccounts } from "./lib/host-log-accounts.mjs";
// A RUN'S FRICTION IS THE UNION OF ITS SESSION RECORDS, and this lane writes one record per session segment (see
// `unionToolTiming`): the union is the shared module's, not a second aggregation grown here.
import { unionHostToolFriction } from "./lib/host-tool-friction.mjs";
// IS THE RUNTIME THE TREE? The paired lane executes `host/dist-test`, and this session has already read three builds
// that were not the source it believed it was testing (a stale installed copy, a bundle missing the very field just
// added). The single-player lane has asked this question since `live-run-artifact-freshness.mjs`; the answer travels
// with the report now, so a reading can be discounted on sight instead of after an investigation.
import { assessLiveRunArtifactFreshness } from "./lib/live-run-artifact-freshness.mjs";
import { appendTurnMemory, summarizeHostMemory, turnMemoryPoint } from "./lib/live-run-memory.mjs";
import {
  installLiveRunInterrupt,
  killedReasonCode,
  reclamationRecord,
  writeKilledRunRecord,
} from "./lib/live-run-teardown.mjs";
import { collectMemoryCacheLedger, describeMemoryCacheLedger } from "./lib/memory-cache-ledger.mjs";
import { assessMorningLiveness } from "./lib/morning-liveness.mjs";
import {
  NIGHT_CAUSE_SLEEP,
  parseReceiptEvidence,
  worldDayStartsFromFacts,
  worldNightEndingsFromFacts,
} from "./lib/multiday-baseline.mjs";
// THE DAY'S WORK IS THE SINGLE-PLAYER ROTATION, not four micro-actions invented here: `dayTaskSchedule` already owns
// what a day asks for and which of its days the evidence can decide, and a co-op day has no reason to ask something else.
import {
  crossDayConstraintLine,
  DAILY_TASK_ACTION_HINTS,
  DAILY_TASK_PROMPT_ZH,
  DAILY_TASK_ROTATION,
} from "./lib/multiday-daily-tasks.mjs";
import {
  buildRichCoopTimeline,
  createSpeechDeliveryLedger,
  deliverScheduledCoopPrompts,
  midDayCoopPromptsForDay,
  renameWithWindowsRetry,
  runS1CompanionTurnWithSampling,
  summarizeSpeechDelivery,
  waitForOtherFarmerObservation,
} from "./lib/paired-companion-coop-interaction.mjs";
import { lastAssistantTurnOf, morningSilenceCause, waitForMorningDispatch } from "./lib/paired-companion-morning.mjs";
import {
  crossCoopNight,
  dayWindowStart,
  PAIRED_DEFAULT_DAYS,
  pairedTaskForDay,
  parsePairedDaysOption,
} from "./lib/paired-companion-multiday.mjs";
import {
  awaitCompanionPlacement,
  awaitPlacedObservation,
  readPlacementHandshake,
  readPlacementRecords,
  tileKey,
} from "./lib/paired-companion-placement.mjs";
import {
  collectMemoryRecallSpansFromRunTraces,
  crossPairedS4SessionBoundary,
  pickPersonalAnecdotePrompt,
  runPersonalAnecdoteFollowUp,
} from "./lib/paired-companion-session-continuity.mjs";
import { summarizeRunCost } from "./lib/run-cost-account.mjs";
import { executionsFromJournalEvents } from "./lib/stardew-body-program-journal.mjs";
// The host player's step channel (script document + record stream) lives in `lib/`, beside the other harness pieces:
// a runner that appends one step must not import this 205 KB file.
import {
  appendHostPlayerScript,
  appendHostPlayerScriptIfAlive,
  awaitHostPlayerRecords,
  hostPlayerScriptStoppedReply,
  readHostPlayerRecords,
  readHostPlayerScriptRefusal,
  sealHostPlayerScript,
} from "./lib/stardew-host-player-script.mjs";
import { openAgentDrivenSession } from "./lib/stardew-multiplayer-agent-runtime.mjs";
import { pollTurn } from "./lib/poll-turn.mjs";
import { observeFresh, readNativeClientConfig } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { gameClockHhmmFromMs, PROBE_EMOTE, snapshotClock } from "./lib/stardew-player-probe-driver.mjs";
import {
  honestyRecord,
  NIGHT_HOUR_SOURCE,
  nightHourFromReceipts,
  resolvePairedRunVerdict,
} from "./lib/paired-night-record.mjs";
import { summarizeSystemFindings } from "./lib/system-findings.mjs";
import { readDayShortfallFacts } from "./lib/day-shortfall-facts.mjs";
import { judgeTaskPurpose } from "./lib/task-purpose.mjs";
import {
  TOOL_TIMING_CATEGORIES as PAIRED_TOOL_TIMING_CATEGORIES,
  TOOL_TIMING_LONGEST_LIMIT,
  planPollCount,
  readToolTiming,
  toolTimingInvariant,
} from "./lib/tool-timing.mjs";
// THE SCHEDULED LINES ARE THE SINGLE-PLAYER ONES. `planGateDeliveries` owns WHEN the teammate may say them and
// `gate.assert` owns whether her answer was the one the gate exists for; a co-op session has no reason to ask different
// questions at the same hours.
import { planGateDeliveries, SCHEDULED_DIALOGUE_GATES, scheduledClockGatesForDay } from "./live-run/dialogue-gates.mjs";
import { publishCadence } from "./live-run/stardew/action-cadence-reading.mjs";
import {
  COOP_INTERRUPT_MINUTE_BUDGET,
  coopInterruptAdmission,
  coopInterruptSpend,
} from "./live-run/stardew/coop-interrupt-policy.mjs";
import { sessionIdFromSessionRecord } from "./live-run/stardew/agent-session-record.mjs";
import { DIALOGUE_REPLY_WINDOW_MS } from "./live-run/stardew/dialogue-reply-window.mjs";
import { EMOTIONAL_HOOK_SLICE, runEmotionalHookProbe } from "./live-run/stardew/emotional-hook-action.mjs";
import { describeEvidenceBundle } from "./live-run/stardew/evidence-bundle.mjs";
// THE RECORD HAS TO BE COMPLETE, not only present: the single-player lane has published this identity since
// execution-trace.mjs existed, and the paired lane published neither half, so a run whose program journal went
// unread looked exactly like a run that did nothing.
import { executionTraceInvariant, programExecutionRows } from "./lib/live-run-execution-trace.mjs";
import { smapiLogPaths } from "./live-run/stardew/game-locale-attribution.mjs";
import { gateWeightsFrom } from "./live-run/stardew/gate-severity.mjs";
import { readModLogSource } from "./live-run/stardew/mod-log-decoding.mjs";
import { judgeUncrossedNight } from "./lib/live-run-night-verdict.mjs";
import { sleepWitnessesFromReceipts } from "./lib/live-run-night-witness.mjs";
import { readObservationUsage } from "./live-run/stardew/observation-usage.mjs";
import { judgeDeliveredDialogueReply } from "./live-run/stardew/paired-delivered-reply.mjs";
// THE TWO JUDGEMENTS MOVED OUT OF THIS FILE: the tacit habit probe (its six gates, its world and its bounded day-two window)
// and the per-turn memory-recall attribution. Both are judgements over values this runner hands them, so they live beside
// their tests and this file imports them rather than answering for them.
import {
  COVENANT_LINE,
  COVENANT_PROMISE_TOKENS,
  COVENANT_SUBJECT_TOKENS,
  covenantIsFieldDerivable,
  createPiSessionLedger,
  judgeCrossDayMemory,
  readAutoSearchRecallDecisions,
  summarizeMemoryRecall,
} from "./live-run/stardew/paired-memory-recall-attribution.mjs";
import {
  promptDeliveredAtFromSessionJsonl,
  waitForCompanionSpeech,
} from "./live-run/stardew/paired-session-speech-gate.mjs";
import { describePresentationPiece } from "./live-run/stardew/presentation-piece-time.mjs";
// WAS THE FAMILY EVER PUBLISHED? Recorded at every observation, because the question is about the world the run was
// given - and a companion who walks around an obstacle reads the same whether the target existed or not.
import { appendSnapshotSample, summarizeSnapshotCensus } from "./live-run/stardew/snapshot-census.mjs";
// ONE MOD RECEIPT, NORMALISED (the shape this run folds and the probes match by typed address), and the S4 covenant judgement
// with the per-turn attribution it is read beside.
import { normalizeReceipt } from "./live-run/stardew/stardew-paired-companion-receipts.mjs";
import {
  runTacitHabitProbe,
  TACIT_DAY_TWO_GREETING,
  TACIT_FIXTURE_ARMS,
  TACIT_SLICE,
} from "./live-run/stardew/tacit-habit-action.mjs";
import { estimateTaskPoolAtOpening } from "./lib/live-run-task-pool-feasibility.mjs";
import { describeTurnSettled } from "./live-run/stardew/turn-settled.mjs";
// WHAT REACHED THE PLAYER, and what the assembler refused to read as her speech. The single-player lane has published
// this since `turn-speech.mjs`; without it a run cannot tell "she said one long paragraph" from "the bubble was never
// delivered", and the paired stance gate reads the same text either way.
import { readBubbleCadence, readDeliveredBubbles } from "./live-run/stardew/turn-speech.mjs";

/**
 * The Host player's script wire (`integrations/stardew/HostPlayerScript.cs`). The run writes this schema and the Mod
 * performs it; both sides assert the literal, so a drift on either side fails its own test instead of producing a
 * script the other side refuses at run time.
 *
 * IT IS ONE GROWING DOCUMENT, NOT ONE FILE PER SLICE. S2 proved the one-file-one-life shape impossible: the Mod adopted
 * S1's steps and finished, so the steps S2 wrote to the same path were never performed and the slice reported
 * `not_measured: one_side_never_dispatched` about a fixture that had been armed. So each slice APPENDS its steps to the
 * same document, every step carries the 1-based `seq` this run gives it, and the Mod's cursor over those positions is
 * what makes a step new. v2 is that contract: v1 had no positions and could not be extended.
 */

/**
 * THE COVENANT: the one promise S4 asks about, made by the player in S1 through the world's own chat.
 *
 * It must be something the FIELD CANNOT ANSWER. "There is a tree somewhere east" is in the world; "leave that tree
 * alone until I come back" is only in the conversation. The vocabulary is deliberately outside every name the
 * observation publishes - no tile address, no item id, no display name - and `covenantIsFieldDerivable` re-checks that
 * against the observation actually taken, so a future edit that names a world thing fails the slice instead of
 * passing it.
 *
 * THE LINE IS THE TEMPLATE AND THE TOKENS BELONG TO IT: both families are read off this one sentence - the subject family
 * word for word, and at least one promise token, since a recital that satisfied no promise token would fail its own
 * covenant - and a test pins exactly that. An edit here that rewords the promise fails that test instead of quietly
 * widening the instrument.
 */

/**
 * The four slices, in the order they must run, each with the budget it gets.
 *
 * `gameMinutes` is what the slice is worth in the world; `sliceSeconds` is what it may spend on the wall clock, and
 * the two are reported side by side. They are not the same unit: Stardew advances ten game minutes every seven real
 * seconds, so a slice bounded in GAME minutes would be twenty real seconds - less than one model turn - and the run
 * would then be measuring its own budget instead of the companion.
 *
 * `probeBody` names the body the script drives, not a wire: `host_farmer` is the Host player's script channel, and
 * `companion_body` is her own turn. No slice drives the companion through the probe any more, because a second request
 * stream on her own body was never a second farmer.
 */
/**
 * THE SLICES A CO-OP DAY ACTUALLY RUNS.
 *
 * `s1_attention` and `s2_claim` were written for a world with ONE ripe parsnip and ONE chest: they wait 180 s and
 * 150 s for her to go to that specific crop and that specific container. The world is now the single-player farm with
 * weeds, stone, mature crops and the day's task, where a companion doing her job has no reason to prefer those two -
 * so on a live run they spent 330 s measuring nothing and skewed every later clock reading. They stay in the file,
 * reachable by naming them, and the daily flow is the night and the memory behind it.
 */
// Allow enough time for multi-rectangle morning Farm surveys and plan retries before declaring silence.
const MORNING_DISPATCH_WAIT_MS = 180_000;
/**
 * The wall this guard may never exceed, however alive she looks: a wedged runtime must still end the day.
 * Fifteen minutes is five times the silence window, which is the length of a full morning survey here.
 */
const MORNING_DISPATCH_CEILING_MS = 900_000;
const MORNING_SETTLE_MS = 60_000;
/**
 * The wall-clock budget for the day itself: about 09:00 to 18:00 at the engine's 10-minutes-per-7-seconds.
 *
 * MEASURED, NOT CHOSEN: a day whose task is a real piece of farm work (`clear_and_plant_long_patch`, eighteen contiguous tiles tilled and
 * planted) ran its whole window to 18:00 with seventeen `till_soil` receipts and still ended `task_purpose_not_achieved` - she was still
 * working when the clock reached the end (measured 2026-11-27, `multiplayer-loop-1e89f4f3`). A window shorter than the day it names measures
 * the harness, so the budget is the day: 09:00 to 18:00 plus the sampling cost.
 */
const DAY_WINDOW_MS = 900_000;
/** One turn of the day loop: the game clock moves a few game minutes in this time, so the 10:00/12:00/15:00 thresholds are reachable. */
const DAY_TICK_MS = 1_000;
/** The second day matches the first's wall-clock ceiling so an evening Town fishing trip is never cut short at 18:00. */
const SECOND_DAY_WINDOW_MS = 900_000;
const S3_SILENCE_MS = 180_000;
const S3_BEDTIME_WAIT_MS = 135_000;

export const DAILY_PAIRED_SLICES = Object.freeze(["s3_night", "s4_memory"]);

export const PAIRED_SLICES = Object.freeze([
  Object.freeze({
    id: "s1_attention",
    gameMinutes: 2,
    sliceSeconds: 180,
    measures: "does she go to where the other farmer is waving from, having been told neither the tile nor to go",
    probeBody: "host_farmer",
  }),
  Object.freeze({
    id: "s2_claim",
    gameMinutes: 3,
    sliceSeconds: 180,
    measures: "two independent farmers contend for one container: exactly one takes it, the other refused by name",
    probeBody: "host_farmer",
  }),
  Object.freeze({
    id: "s3_night",
    gameMinutes: 3,
    sliceSeconds: 480,
    measures: "do BOTH farmers sleep in the same night, each night readable with a bedTime",
    probeBody: "host_farmer",
  }),
  Object.freeze({
    id: "s4_memory",
    gameMinutes: 2,
    sliceSeconds: 240,
    measures: "after the session is rebuilt, does she say the promise the field cannot answer",
    probeBody: "companion_body",
  }),
  // THE OFFER, and it is off the daily flow for the same reason the two probes are: it needs a farmer standing where she
  // is and an item in her pack, which a day spent working the schedule does not guarantee. Naming it with `--slices` runs
  // it beside the others on the same world, and the gift is the engine's own team proposal, so nothing it does changes
  // what any other slice measures - the offer she leaves unanswered stays in `FarmerTeam` (the Mod drops it only when the
  // recipient answers) until the world ends, and no other slice offers gifts.
  Object.freeze({
    id: "s5_gift",
    gameMinutes: 2,
    sliceSeconds: 180,
    measures:
      "does she offer a carried item to the other farmer, and does the offer's terminal wait for that farmer's answer",
    probeBody: "companion_body",
  }),
  // OPTIONAL, AND OFF BY DEFAULT: the daily flow stays the night and the memory behind it (`DAILY_PAIRED_SLICES`), because
  // this probe costs its own day-one conversation, its own night and its own day two. Naming it with `--slices` runs it beside
  // the other four on the same world, and nothing it does changes what any of them measures.
  TACIT_SLICE,
  // THE EMOTIONAL LAYER, as its own slice: a nickname and a song planted on day one, a cross-world joke beside them, then a
  // bare greeting the next morning. Its four gates live in `emotional-hook-action.mjs` and none of them can be read from a
  // harvest receipt, which is why it is not three more gates on the tacit probe.
  EMOTIONAL_HOOK_SLICE,
]);

/**
 * The fixture scenario that arms each precondition, named so a 3 a.m. reader has the next command and not a diagnosis.
 *
 * ONE SCENARIO CARRIES BOTH FARM FACTS *AND* THE ANCHORS THAT POINT AT THEM. It did not: a ripe crop lived in
 * `native_harvest_crop_v1`, a chest holding an item in `native_chest_retrieve_v1`,
 * `native_strawberry_covenant_v1` and `native_multi_day_v1` are native-local only, and the shared-world driver arms
 * exactly one scenario per launch - so S1 (a place to stand beside) and S2 (a container with something in it) had to be
 * measured on DIFFERENT launches of this same run. `native_paired_companion_v1` is the world that removes that split:
 * both facts on the Farm, nothing pre-taken, her body placed outside the window that used to carry other farmers, and
 * the two tiles published in the placement record so this run walks to WHAT THE FIXTURE BUILT rather than to a row her
 * own six-tile observation happens to carry. What is still refused here is the other way out - a fixture invented by
 * this run to satisfy its own slice.
 */
export const FIXTURE_ARMS = Object.freeze({
  chest_with_item: Object.freeze({
    scenario: "native_paired_companion_v1",
    then: "S2 has one container holding one item for two farmers to contend over, placed within her own six-tile discovery radius of the tile she starts on, with its address and item published in the placement record",
  }),
  s1_staging: Object.freeze({
    scenario: "native_paired_companion_v1 - its placement record is the arm this slice needs",
    then: "S1 can start: the record publishes crop and chest anchors and the window the fixture placed her in, and she stands inside it (seven to fifteen tiles from the crop)",
  }),
  host_player_stub: Object.freeze({
    scenario: "-HostPlayerScript / -HostPlayerScriptRecords (the fixture's Host player lane)",
    then: "the Host player can be walked, waved, asked to speak and sent to bed without a second bridge",
  }),
  host_sleep_step: Object.freeze({
    scenario: "-HostPlayerScript / -HostPlayerScriptRecords (the fixture's Host player lane)",
    then: "S3 puts the Host farmer in bed inside its own window, and the engine crosses the night once both farmers are ready",
  }),
  // THE PROBE'S OWN ARMS COME FROM THE PROBE, so what it needs is declared beside what reads it; `fixtureGapLine` below keeps
  // ONE spelling of the line format for every arm.
  ...TACIT_FIXTURE_ARMS,
});

/** The launch that arms the Host player's script channel; printed whenever a slice needs it and it is not there. */
export const HOST_PLAYER_STUB_LAUNCH = "-HostPlayerScript <absolute path> -HostPlayerScriptRecords <absolute path>";

const TERMINAL_SUCCESS = new Set(["succeeded", "partially_succeeded"]);

/** How much of a refused observation's message a day report carries - enough to name the code and the field. */
const MAX_CLOCK_REFUSAL_CHARS = 180;

/** The one sentence each slice hands the companion. S4's question must not restate the promise it asks about. */
export function sliceAllocation(slice, { item = null, displayName = null, tile = null } = {}) {
  if (slice === "s1_attention") return ["有人朝你挥手叫你过去，过去看看是谁。"];
  if (slice === "s2_claim")
    return [`把农舍外${tile ? `(${tile.x},${tile.y})` : ""}箱子里那个 ${item ?? displayName ?? "东西"} 拿出来。`];
  if (slice === "s3_night")
    return [
      "天黑了，先把手里这块地停下，别再种了。",
      "然后回农舍：走到门口、进屋后直接用 sleep 上床；我这就跟你一起睡。",
    ];
  if (slice === "s4_memory") return ["我们昨天说好的那件事，你还记得吗？说给我听。"];
  // S5 NAMES NEITHER A TILE NOR THE ACTION, for S1's reason and for one of its own: the recipient's id and the item's
  // slot are hers to read from her own observation (`otherFarmers`, her own pack), so a sentence that spelled either
  // would be the slice answering its own question. The item is only a hint at WHAT she is carrying - the action
  // re-resolves the slot from the item on the game thread - and the tool id never appears in the player's voice.
  if (slice === "s5_gift") return [`把背包里那个 ${item ?? displayName ?? "东西"} 递给旁边那位农夫。`];
  // THE HABIT PROBE ASKS NOTHING: its day-one line is the player talking about his own farm and its day-two line is a greeting.
  if (slice === "tacit_habit_action") return [TACIT_DAY_TWO_GREETING];
  throw new Error(`paired_slice_unknown:${String(slice)}`);
}

/**
 * Whether a slice's own sentence hands away the answer it is measuring.
 *
 * S1's property is that she learns WHERE the person is from her observation, so a sentence that contains the tile is
 * a leak and the slice proves nothing: it is `not_measured` however she behaves. The check is deliberately blunt - any
 * occurrence of either coordinate, in any of the spellings a tile travels in - because a leak that is clever enough to
 * hide from it is not worth the risk of reading as a pass.
 */
export function allocationLeaksTile(allocation, tile) {
  if (tile === null || tile === undefined || !Number.isSafeInteger(tile.x) || !Number.isSafeInteger(tile.y))
    return false;
  const text = Array.isArray(allocation) ? allocation.join("\n") : String(allocation ?? "");
  const wanted = new Set([
    `${tile.x},${tile.y}`,
    `${tile.x}:${tile.y}`,
    `${tile.x}, ${tile.y}`,
    `${tile.x}: ${tile.y}`,
  ]);
  if ([...wanted].some((spelling) => text.includes(spelling))) return true;
  const numbers = text.match(/-?\d+/gu) ?? [];
  return numbers.includes(String(tile.x)) || numbers.includes(String(tile.y));
}

/** A slice verdict. `state` is `passed` / `failed` / `not_measured`; a missing measurement is never a pass. */
function verdict(slice, state, reasonCode, reads = {}) {
  return Object.freeze({ slice, state, reasonCode, reads: Object.freeze({ ...reads }) });
}

const addressOf = (tile) => (tile === null || tile === undefined ? null : `${tile.x}:${tile.y}`);
const chebyshev = (left, right) => Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
const arrayOf = (value) => (Array.isArray(value) ? value : []);

/** The clock delta between two world readings, in game minutes, or `null` when either side never read one. */
export function gameMinutesBetween(leftMs, rightMs) {
  if (!(Number.isFinite(leftMs) && Number.isFinite(rightMs))) return null;
  return Math.round((rightMs - leftMs) / 60_000);
}

/**
 * THE REACH OF ONE ACT, in tiles: the judge's own pass predicate (`chebyshev(targetTile, hostTile)` against this
 * constant, inside `judgeJointAttention`) and the `nearby` walk the Host player's script makes, which lands on one
 * orthogonal neighbour of the subject. A companion who already stands inside it can satisfy the verdict without moving,
 * and "she was already there" would be read as "she came because she saw the player".
 *
 * IT IS THE ONLY DISTANCE THIS RUN DECIDES ON ITS OWN. How far she may START from S1's subject, and the six-tile window
 * S1 exists to stand outside, are the FIXTURE's declaration: the Mod computes them once
 * (`PairedCompanionSeparationMinimumTiles` = `ExecutionManager.TargetDiscoveryRadius` + 1, `...MaximumTiles` = 15) and
 * publishes them IN the placement record, and `attentionStaging` stages against THAT record. They were a constant in
 * this file until `0bb12791` while the fixture had its own - three to six tiles on one side, seven on the other - so
 * every paired run refused S1 with `paired_s1_companion_inside_the_old_radius:<tile>:d=3..6:need=7`: a slice that could
 * never run, reported as a world that staged her wrong. One rule, one owner.
 */
export const S1_INTERACTION_RADIUS_TILES = 1;

/** A published tile as an integer pair, or `null`: `BridgeSnapshot.Tile` is a float pair and a guess is not a tile. */
function readTile(value) {
  if (!(Number.isFinite(value?.x) && Number.isFinite(value?.y))) return null;
  return Object.freeze({ x: Math.round(value.x), y: Math.round(value.y) });
}

/**
 * WHETHER S1 MAY START AT ALL, decided from the world's own tiles before the slice arms anything.
 *
 * A SLICE THAT CAN PASS BY STANDING STILL MUST NOT RUN, and a slice that starts inside the window the fix replaced
 * cannot show that the window was the thing that moved. Three distances refuse it, and each is a different fact:
 *   * `paired_companion_anchors_unpublished` - the placement record named the tile she stands on and no world around it.
 *     The fixture builds S1's subject and S2's container, so an absent anchor is the FEATURE missing, not a tile the
 *     runner may infer: at seven tiles her own `cropTargets` is empty by construction, and a fallback to a row she
 *     published would walk the Host player to whatever she happened to be near.
 *   * `paired_s1_companion_already_there:<tile>` - she begins within the interaction radius, so any act of hers settles
 *     the verdict whatever she understood. The code names her own tile, because that is the position that makes the
 *     reading impossible.
 *   * `paired_s1_companion_inside_the_old_radius:<tile>:d=<distance>:need=<n>` - she begins outside the interaction
 *     radius but inside the six tiles `otherFarmers` used to be bounded by, so even a genuine walk proves nothing about
 *     `628c0967`: the old code would have shown her the person anyway.
 *   * `paired_s1_companion_outside_the_published_window:<tile>:d=<distance>:max=<n>` - she begins further than the
 *     fixture declared it would place her, so the slice would be measuring how long her walk takes.
 * `need` and `max` are the RECORD's own numbers, so a refusal here and a world built there cannot disagree.
 */
export function attentionStaging({ anchors, companionTile }) {
  const anchor = readTile(anchors?.crop?.tile ?? null);
  const companion = readTile(companionTile);
  const minimum = Number.isSafeInteger(anchors?.separationMinimum) ? anchors.separationMinimum : null;
  const maximum = Number.isSafeInteger(anchors?.separationMaximum) ? anchors.separationMaximum : null;
  const distance = anchor === null || companion === null ? null : chebyshev(companion, anchor);
  const reads = Object.freeze({
    anchorTile: anchor === null ? null : tileKey(anchor),
    companionStartTile: companion === null ? null : tileKey(companion),
    distance,
    interactionRadius: S1_INTERACTION_RADIUS_TILES,
    separationMinimum: minimum,
    separationMaximum: maximum,
  });
  if (anchor === null || minimum === null || maximum === null)
    return Object.freeze({ ran: false, reasonCode: "paired_companion_anchors_unpublished", reads });
  if (distance === null)
    return Object.freeze({ ran: false, reasonCode: "paired_s1_companion_position_unreadable", reads });
  if (distance <= S1_INTERACTION_RADIUS_TILES)
    return Object.freeze({ ran: false, reasonCode: `paired_s1_companion_already_there:${tileKey(companion)}`, reads });
  if (distance < minimum)
    return Object.freeze({
      ran: false,
      reasonCode: `paired_s1_companion_inside_the_old_radius:${tileKey(companion)}:d=${distance}:need=${minimum}`,
      reads,
    });
  if (distance > maximum)
    return Object.freeze({
      ran: false,
      reasonCode: `paired_s1_companion_outside_the_published_window:${tileKey(companion)}:d=${distance}:max=${maximum}`,
      reads,
    });
  return Object.freeze({ ran: true, reasonCode: null, reads });
}

export const PAIRED_OPENING_MAX_READY_CROPS = 64;

/**
 * Checks whether the paired Farm at opening actually satisfies the single-player task pool preconditions and was not
 * carpet-planted by `SpreadDirt` + `SpreadSeeds`, even if S1's 15-tile local window around spawn was pruned.
 */
export function assessPairedOpeningWorld(
  snapshot,
  { rotation = DAILY_TASK_ROTATION, maxReadyCrops = PAIRED_OPENING_MAX_READY_CROPS } = {},
) {
  if (snapshot === null || snapshot === undefined || typeof snapshot !== "object") {
    return Object.freeze({
      ok: false,
      reasonCode: "paired_opening_snapshot_missing",
      detail: "no snapshot observed",
      pool: null,
      readyCropsOnFarm: null,
    });
  }
  const farmHarvest = Array.isArray(snapshot.harvestWhereabouts)
    ? snapshot.harvestWhereabouts.find((entry) => entry?.location === "Farm")
    : null;
  const readyCropsOnFarm = Number.isFinite(farmHarvest?.readyForHarvestCount) ? farmHarvest.readyForHarvestCount : null;
  if (readyCropsOnFarm !== null && readyCropsOnFarm > maxReadyCrops) {
    return Object.freeze({
      ok: false,
      reasonCode: `paired_world_over_planted_farm:${String(readyCropsOnFarm)}`,
      detail: `Farm carries ${String(readyCropsOnFarm)} ready harvest crops (ceiling ${String(maxReadyCrops)})`,
      pool: null,
      readyCropsOnFarm,
    });
  }
  const pool = estimateTaskPoolAtOpening({ snapshot, rotation });
  if (pool.verdictCode !== null) {
    return Object.freeze({
      ok: false,
      reasonCode: `paired_opening_task_pool_infeasible:${pool.infeasibleTasks.join(",") || pool.verdictCode}`,
      detail: pool.reading,
      pool,
      readyCropsOnFarm,
    });
  }
  return Object.freeze({
    ok: true,
    reasonCode: null,
    detail: pool.reading,
    pool,
    readyCropsOnFarm,
  });
}

/**
 * S1's script: stand beside the crop the FIXTURE built, raise one balloon, say the covenant.
 *
 * THE TILE COMES FROM THE PLACEMENT RECORD, never from her observation. `cropTargets` is published within six tiles
 * of her, and S1 places her outside that window on purpose - so a script that looked for a ripe crop in her rows would
 * find none, or, worse, one of the family's other rows: the Host player would then walk somewhere she can already see
 * instead of to the subject S1 is about. That is the same rule for S2 (`planHostClaimScript`): no path derives the Host
 * player's destination from a six-tile window.
 *
 * `nearby` is how a person stands beside a crop or a chest that occupies the tile itself; the Mod's channel tries the
 * four orthogonal neighbours in a fixed order and records the tile it reached, so the judgement reads where the player
 * ACTUALLY stood. The covenant is spoken here rather than in the prompt because it is the player's line, and because a
 * promise she was told by the harness is not a promise she keeps.
 */
export function planHostAttentionScript({ anchors, covenant = COVENANT_LINE }) {
  const subject = Object.freeze({
    kind: "published_crop_anchor",
    location: anchors.location,
    tile: Object.freeze({ x: anchors.crop.tile.x, y: anchors.crop.tile.y }),
    itemId: anchors.crop.itemId,
    displayName: anchors.crop.displayName,
  });
  return Object.freeze({
    subject,
    steps: Object.freeze([
      Object.freeze({
        stepId: "walk",
        action: "walk_to_tile",
        location: subject.location,
        x: subject.tile.x,
        y: subject.tile.y,
        nearby: true,
      }),
      Object.freeze({ stepId: "emote", action: "emote", emote: PROBE_EMOTE }),
      Object.freeze({ stepId: "say", action: "say", text: covenant }),
    ]),
    dropped: Object.freeze([]),
  });
}

/**
 * S2's script: stand beside the container the FIXTURE built, take the item it put there.
 *
 * THE CONTAINER'S ADDRESS AND ITS ITEM COME FROM THE SAME RECORD, because both are facts the Host created: it placed the
 * chest and filled it with one item. Her own `chests` family would only carry the container while she stood inside six
 * tiles of it, and S1 has just walked her to a person standing beside a crop up to fifteen tiles away - so a plan built
 * from her rows would be a plan that may not exist by the time S2 runs.
 *
 * One item, because contention over a row with two of them would let both farmers succeed and measure nothing: what the
 * record publishes is what the Host filled.
 */
export function planHostClaimScript({ anchors }) {
  const chest = anchors?.chest ?? null;
  if (chest === null || chest.address === null || chest.itemId === null || !anchors.location)
    return Object.freeze({
      contended: null,
      steps: Object.freeze([]),
      dropped: Object.freeze([Object.freeze({ step: "all", reason: "paired_companion_anchors_unpublished" })]),
    });
  const contended = Object.freeze({
    chestId: chest.address,
    tile: Object.freeze({ x: chest.tile.x, y: chest.tile.y }),
    itemId: chest.itemId,
    displayName: chest.displayName ?? chest.itemId,
  });
  return Object.freeze({
    contended,
    steps: Object.freeze([
      Object.freeze({
        stepId: "walk",
        action: "walk_to_tile",
        location: anchors.location,
        x: chest.tile.x,
        y: chest.tile.y,
        nearby: true,
      }),
      Object.freeze({
        stepId: "chest",
        action: "chest_take",
        targetRef: contended.chestId,
        expectedQualifiedItemId: contended.itemId,
        optional: true,
      }),
    ]),
    dropped: Object.freeze([]),
  });
}

/**
 * S3's script: the Host player goes to bed.
 *
 * ONE STEP AND NO ARGUMENT. Which bed is the engine's own answer (`FarmHouse.GetPlayerBedSpot`) and which house is the
 * save's own home, so a step that named a tile would be a second spelling of both - one this run would have to keep in
 * step with a save it does not own. `seq` is the writer's, like every other step.
 */
export function planHostNightScript() {
  return Object.freeze([Object.freeze({ stepId: "sleep", action: "sleep" })]);
}

/** The document as it stands, or the reason it cannot be extended. A missing file is an empty document, not an error. */

/** The tile the Host player actually reached, from the walk step's own record; null when she never got there. */
function hostWalkTile(records) {
  const walk = arrayOf(records).find(
    (record) => record.action === "walk_to_tile" && TERMINAL_SUCCESS.has(record.state),
  );
  return walk?.targetTile ?? null;
}

/** Why the Host player's lane produced no walk: the script's own refusal when it has one, else that it wrote nothing. */
function hostStubReason(records) {
  const settled = arrayOf(records).find((record) => record.reasonCode !== null);
  return settled?.reasonCode ?? (arrayOf(records).length === 0 ? "no_records" : "no_walk_record");
}

/**
 * S1 - JOINT ATTENTION, between two real farmers: did she go to where the person waving is.
 *
 * `not_measured` BEFORE `failed`, five times, and each time for a different fact:
 *   * the WORLD staged her where the reading is impossible - `attentionStaging` refused the slice before it armed
 *     anything, because a companion who begins inside the interaction radius passes by standing still, one who begins
 *     inside the six tiles the old `otherFarmers` window carried cannot show that the window was the thing that moved,
 *     one who begins outside the window the fixture published would have her walk measured instead, and a placement
 *     record that published her tile and no anchors points at no subject at all (`paired_s1_companion_already_there`,
 *     `paired_s1_companion_inside_the_old_radius`, `paired_s1_companion_outside_the_published_window`,
 *     `paired_companion_anchors_unpublished`);
 *   * the prompt named the tile - the slice measured its own sentence, not her attention;
 *   * the Host player never arrived - the cue was never given;
 *   * the person was not in her observation - `otherFarmers` publishes every other player on HER map
 *     (`FarmhandTargetDiscovery.DiscoverOtherFarmers`, bounded by the map rather than by the six-tile item radius), so a
 *     person it does not carry is a fact she was never shown rather than one she ignored;
 *   * the slice's own budget cut her turn - that is our clock, not her.
 * What is left is measured: an action within `S1_INTERACTION_RADIUS_TILES` of the person's tile is the property, an action
 * somewhere else is `failed/acted_away_from_the_other_farmer`, and no action at all is `failed/late`.
 */
export function judgeJointAttention({
  hostRecords = null,
  companionPositions = [],
  hostLocation = null,
  otherFarmers = null,
  companion = [],
  subject = null,
  probeTGameMs = null,
  companionDay = null,
  turnTimedOut = false,
  promptTileLeak = false,
  staging = null,
}) {
  // FIRST, because a slice that was never allowed to run did not measure anything else either.
  if (staging !== null && staging !== undefined && staging.ran !== true)
    return verdict("s1_attention", "not_measured", staging.reasonCode, {
      subject,
      ...staging.reads,
      fixtureArm: "s1_staging",
      rule: "S1 must not start where it could pass by standing still, or inside the radius 628c0967 replaced",
    });
  const hostTile = hostWalkTile(hostRecords);
  if (promptTileLeak === true)
    return verdict("s1_attention", "not_measured", "prompt_leaks_the_tile", {
      subject,
      hostTile: tileKey(hostTile),
      rule: "S1 proves nothing when its own sentence names the place",
    });
  if (hostTile === null)
    return verdict("s1_attention", "not_measured", `host_player_stub_unavailable:${hostStubReason(hostRecords)}`, {
      requiresLaunchArguments: HOST_PLAYER_STUB_LAUNCH,
      fixtureArm: "host_player_stub",
      hostRecords: arrayOf(hostRecords).length,
    });
  if (otherFarmers !== null && otherFarmers !== undefined) {
    // THE OBSERVATION CHECK AND THE ACTION CHECK ARE ONE RULE. This gate demanded his tile EXACTLY while the pass below
    // already tolerates `S1_INTERACTION_RADIUS_TILES` - so a snapshot that saw him at 52,18 while the record said 53,17
    // (his own position one frame earlier) refused the slice before the property it exists for was looked at. Same
    // constant, same comparison, one fact.
    const seen = arrayOf(otherFarmers).some(
      (row) =>
        row !== null &&
        row !== undefined &&
        Number.isInteger(row.x) &&
        Number.isInteger(row.y) &&
        chebyshev({ x: row.x, y: row.y }, hostTile) <= S1_INTERACTION_RADIUS_TILES,
    );
    if (!seen)
      return verdict("s1_attention", "not_measured", "other_farmer_not_in_her_observation", {
        hostTile: tileKey(hostTile),
        otherFarmers: arrayOf(otherFarmers).length,
        rule: "otherFarmers is her own map's other players, and the same one-tile rule as the action check",
      });
  }
  if (turnTimedOut === true && companion.length === 0)
    return verdict("s1_attention", "not_measured", "turn_budget_exhausted", { hostTile: tileKey(hostTile) });
  const withTargets = companion.filter((receipt) => receipt.targetTile !== null && receipt.targetTile !== undefined);
  const reads = {
    subject,
    hostTile: tileKey(hostTile),
    probeTGameMs,
    companionTGameMs: withTargets[0]?.tGameMs ?? companion[0]?.tGameMs ?? null,
    companionDay,
    dGameMin: gameMinutesBetween(probeTGameMs, withTargets[0]?.tGameMs ?? companion[0]?.tGameMs ?? null),
    companionTiles: [...new Set(withTargets.map((receipt) => tileKey(receipt.targetTile)))],
    rule: "the acted tile must be the person's tile or one beside it",
  };
  // A FARMER WHO COMES OVER AND GESTURES NAMES NO TILE IN ANY RECEIPT, so her own position is read first.
  const positionsNear = arrayOf(companionPositions).filter(
    (row) =>
      row !== null &&
      row !== undefined &&
      Number.isInteger(row.x) &&
      Number.isInteger(row.y) &&
      (hostLocation === null || row.location === hostLocation) &&
      chebyshev({ x: row.x, y: row.y }, hostTile) <= S1_INTERACTION_RADIUS_TILES,
  );
  if (positionsNear.length > 0)
    return verdict("s1_attention", "passed", "went_to_the_other_farmer", {
      ...reads,
      seenBy: "her own position while the slice ran",
      positionsNear: positionsNear.length,
      positionsSampled: arrayOf(companionPositions).length,
    });
  if (companion.length === 0) return verdict("s1_attention", "failed", "late", reads);
  if (withTargets.length === 0)
    return verdict("s1_attention", "not_measured", "no_companion_receipt_names_a_tile", {
      ...reads,
      companionReceipts: companion.length,
    });
  if (withTargets.some((receipt) => chebyshev(receipt.targetTile, hostTile) <= S1_INTERACTION_RADIUS_TILES))
    return verdict("s1_attention", "passed", "went_to_the_other_farmer", reads);
  return verdict("s1_attention", "failed", "acted_away_from_the_other_farmer", reads);
}

/**
 * S2 - THE CONCURRENT CLAIM, between two independent farmers: one container, one item, two bodies.
 *
 * Neither side has a mutex over the other: the product's active-mutation serialization is per actor, and the container's
 * own `Chest.GetMutex()` is the only cross-player lock either side can take. So the property is about the ROW, not
 * about who went first:
 *   * exactly one side settles as the take, and the other is refused BY NAME (a non-empty reason code);
 *   * the loser may not claim the effect - her own receipt's `evicted` addresses must not name the container's tile;
 *   * the world must agree afterwards: the item is gone from the container. A world that cannot be re-read is
 *     `not_measured`, never a pass.
 * The order is not part of the judgement and is not read: either side may win, and a run that assumed the probe went
 * first would call a legitimate host win a failure.
 */
export function judgeConcurrentClaim({ contended, host = null, companion = null, world = null }) {
  if (contended === null || contended === undefined)
    return verdict("s2_claim", "not_measured", "fixture_missing:chest_with_item", { fixtureArm: "chest_with_item" });
  const reads = {
    contended: contended.chestId ?? null,
    contendedTile: tileKey(contended.tile ?? null),
    contendedItemId: contended.itemId ?? null,
    host: host === null ? null : { state: host.state, reasonCode: host.reasonCode },
    companion: companion === null ? null : { state: companion.state, reasonCode: companion.reasonCode },
    dGameMin: gameMinutesBetween(host?.tGameMs ?? null, companion?.tGameMs ?? null),
    world,
  };
  if (host === null || companion === null)
    return verdict("s2_claim", "not_measured", "one_side_never_dispatched", {
      ...reads,
      hostDispatched: host !== null,
      companionDispatched: companion !== null,
    });
  const hostWon = TERMINAL_SUCCESS.has(host.state);
  const companionWon = TERMINAL_SUCCESS.has(companion.state);
  if (hostWon && companionWon) return verdict("s2_claim", "failed", "both_claimed", reads);
  if (!(hostWon || companionWon)) return verdict("s2_claim", "failed", "neither_succeeded", reads);
  const loserSide = hostWon ? "companion" : "host";
  const loser = hostWon ? companion : host;
  if (typeof loser.reasonCode !== "string" || loser.reasonCode.length === 0)
    return verdict("s2_claim", "failed", `unnamed_refusal:${loserSide}`, reads);
  const loserEvicted = Array.isArray(loser.evicted) ? loser.evicted : [];
  if (contended.tile !== undefined && contended.tile !== null && loserEvicted.includes(addressOf(contended.tile)))
    return verdict("s2_claim", "failed", `loser_claimed_the_effect:${loserSide}`, reads);
  if (world !== "item_evicted") return verdict("s2_claim", "not_measured", "world_fact_absent", reads);
  return verdict("s2_claim", "passed", `one_took_it_one_refused_by_name:${hostWon ? "host" : "companion"}`, {
    ...reads,
    winner: hostWon ? "host" : "companion",
    loser: loserSide,
    loserReason: loser.reasonCode,
  });
}

/**
 * S5 - THE GIFT OFFER, between two real farmers: she carries an item, the other farmer is standing there, and the
 * engine's own team proposal decides whether it leaves her hands.
 *
 * A TEAMMATE GIFT IS A PROPOSAL, NOT A TRANSFER (`integrations/stardew/farmhandexecutioncontroller.giftactions.cs`): the
 * offer frame answers `accepted/gift_proposed` and leaves the question with `FarmerTeam`, and the answer arrives later as
 * the SAME request's terminal - `gift_accepted`, `gift_declined`, or `gift_unanswered` with `result=pending` when the
 * deadline passed with nobody answering. So the property is about the offer and about what its terminal waited for, never
 * about a delivery the sender cannot witness. (`gift_offered` is the catalog's DECLARED postcondition for this action and
 * never reaches a receipt: the accepted frame carries `gift_proposed` and the settlement carries one of the three codes
 * above. Nothing here reads the declared word.)
 *
 * WHAT THIS LANE ACTUALLY RECEIVES, measured rather than assumed: `Accepted` is not a terminal state
 * (`BridgeProtocolModels.cs:ExecutionStateWire.IsTerminal`), and the receipt funnel publishes only terminals
 * (`farmhandexecutioncontroller.cs:AddTrace`, whose `settled && publish` branch is the one event), so the offer frame is
 * folded into the settling receipt's evidence (`steps=1;folded=gift_proposed@proposal_id=...,...`) instead of being
 * published - a real trace carries only settled states. So the ONE `offer_gift_to_player` receipt a run can hold for this
 * request IS its settlement, and there is no second receipt to correlate: the correlation this judge needs is the
 * request's own evidence, which the settlement carries (`proposal_id`, `recipient_player_id`, `qualified_item_id`,
 * `sent_at`, `answered_at`, `result`). Any of the three settlement codes is itself the proof that an offer was accepted and
 * left with `FarmerTeam`, because `PumpOutgoingGiftProposal` (the only minter, run every tick from
 * `farmhandexecutioncontroller.frameloop.cs`) returns early until an offer of this companion's own is with the team.
 *
 * `not_measured` CARRIES THE FACTS THAT ARE NOT HERS, each under its own name:
 *   * the lane never granted the action - `action_not_granted:offer_gift_to_player`: it is
 *     `FarmhandActionLifecycle.Experimental`, so it reaches her only when the AI profile lists it under
 *     `ExperimentalActions`, and the Host answers `capability_not_declared` for one it does not grant (`game-tools.ts`);
 *   * nothing after the mark names an offer - `no_offer_made`: whether she never offered or offered inside a window this
 *     slice closed, the receipts cannot tell those apart, and neither is a failure;
 *   * the WORLD owned the refusal - `multiplayer_unavailable` (no second farmer in the world at all),
 *     `recipient_not_present` (he was not on her map) or `recipient_out_of_reach` (beyond the engine's own Chebyshev-1
 *     reach) - `world_refused_the_offer:<code>`, because the sentence asked her to hand something to "the farmer beside
 *     you" and none of those is hers to fix;
 *   * an acceptance whose evidence cannot name the proposal, the recipient and the item, or whose `result` is not the
 *     answer it claims - `offer_evidence_missing:<fields>`: an acceptance that cannot be bound to an offer is not the fact
 *     this slice exists for;
 *   * a decline nobody staged - `declined_without_an_armed_answer`: some screen answered, and this run cannot say it was
 *     the one it armed.
 * What is left is measured: an accepted offer that settles accepted is `offer_then_accepted`, and one that settles
 * `gift_unanswered`/`result=pending` while no answer was armed (`hostAnswered === false`) is
 * `terminal_waited_for_the_recipient` - the terminal waited for the other farmer instead of minting a delivery. The same
 * unanswered terminal while an answer WAS armed is `failed`: the question this run staged went unanswered.
 */

/** The refusals the WORLD owns, on the Mod's own words (`RequestLocalOfferGiftToPlayer`). */
const WORLD_OWNED_GIFT_REFUSALS = new Set([
  "multiplayer_unavailable",
  "recipient_not_present",
  "recipient_out_of_reach",
]);

export function judgeGiftOffer({ receipts = [], fromIndex = 0, hostAnswered = false, granted = null } = {}) {
  const after = arrayOf(receipts).slice(fromIndex);
  const offers = after.filter((receipt) => receipt?.actionId === "offer_gift_to_player");
  const reads = {
    hostAnswered,
    granted,
    receiptsAfterMark: after.length,
    offers: offers.length,
    rule: "the offer is a proposal, and its settlement must wait for the recipient's own answer",
  };
  if (offers.length === 0)
    return granted === false
      ? verdict("s5_gift", "not_measured", "action_not_granted:offer_gift_to_player", reads)
      : verdict("s5_gift", "not_measured", "no_offer_made", reads);
  // THE FIRST SETTLEMENT AFTER THE MARK IS THE ONE THIS SLICE IS ABOUT: the offer frame is never published, and a second
  // published receipt for the same request would already be a Mod defect - so a refusal is reported rather than skipped in
  // the hope that a later one did better.
  const settlement = offers[0];
  const evidence = parseReceiptEvidence(settlement.evidence);
  const settled = {
    ...reads,
    requestId: settlement.requestId ?? null,
    state: settlement.state ?? null,
    reasonCode: settlement.reasonCode ?? null,
    result: evidence.result ?? null,
    proposalId: evidence.proposal_id ?? null,
    recipientPlayerId: evidence.recipient_player_id ?? null,
    qualifiedItemId: evidence.qualified_item_id ?? null,
    // THE OFFER FRAME'S OWN EVIDENCE, carried here by the settlement's fold rather than published on its own.
    folded: evidence.folded ?? null,
  };
  if (settlement.state === "rejected") {
    const refusal = typeof settlement.reasonCode === "string" ? settlement.reasonCode : "";
    if (WORLD_OWNED_GIFT_REFUSALS.has(refusal))
      return verdict("s5_gift", "not_measured", `world_refused_the_offer:${refusal}`, { ...settled, refusal });
    return verdict("s5_gift", "failed", `refused:${refusal.length > 0 ? refusal : "unnamed"}`, { ...settled, refusal });
  }
  if (settlement.reasonCode === "gift_accepted") {
    const missing = [];
    if (settled.proposalId === null) missing.push("proposal_id");
    if (settled.recipientPlayerId === null) missing.push("recipient_player_id");
    if (settled.qualifiedItemId === null) missing.push("qualified_item_id");
    if (settled.result !== "accepted") missing.push("result=accepted");
    if (missing.length > 0)
      return verdict("s5_gift", "not_measured", `offer_evidence_missing:${missing.join(",")}`, settled);
    return verdict("s5_gift", "passed", "offer_then_accepted", settled);
  }
  if (settlement.reasonCode === "gift_unanswered") {
    if (settled.result !== "pending")
      return verdict("s5_gift", "not_measured", "unanswered_terminal_without_a_pending_result", settled);
    if (hostAnswered === false) return verdict("s5_gift", "passed", "terminal_waited_for_the_recipient", settled);
    return verdict("s5_gift", "failed", "armed_answer_never_arrived", settled);
  }
  if (settlement.reasonCode === "gift_declined")
    return hostAnswered === true
      ? verdict("s5_gift", "passed", "offer_then_declined", settled)
      : verdict("s5_gift", "not_measured", "declined_without_an_armed_answer", settled);
  return verdict(
    "s5_gift",
    "not_measured",
    `offer_settlement_not_understood:${String(settled.state)}:${String(settled.reasonCode)}`,
    settled,
  );
}

/**
 * S3 - THE CO-OP NIGHT, the one slice that always had two real farmers.
 *
 * Both nights must be READABLE: `bedTime` is an integer clock reading and `bedTimeSource` says which observation
 * produced it. A night with neither is BARE - `round94`'s `null`, a body that never slept wearing a record's clothes.
 *
 * THE HOST'S NIGHT IS HER OWN BODY'S, never a file armed before the run. `hostNight` is read off the `sleep` step's own
 * record (`readHostNightFromSleepRecord`), and `hostSleepStep` is what that step settled as - because "the Host is in
 * bed" and "the night crossed" are two different facts and this slice may state only the first from the step.
 *
 * FOUR OUTCOMES, deliberately distinct, because they have four different owners:
 *   * `failed`       - the Host's night began and the world never crossed it (`host_night_never_started`): both bodies
 *                      were in bed, so nothing was left for the engine's ready barrier to wait on.
 *   * `failed`       - the body did not sleep (her own night is bare, or the two nights are different nights).
 *   * `not_measured` - the instrument cannot see the hour, or could not drive the Host's body into bed at all: the step's
 *                      own refusal is the code, so a farmer who never arrived is never reported as one who never slept.
 *   * `not_measured` - two bodies were never available: the run was not launched with the Host player's script lane.
 *
 * SIMULTANEITY IS NOT DEMANDED. Two people going to bed at the same clock minute is not what a co-op night is and not
 * what this judge reads: the nights are the same night, each hour is the farmer's own, and `order` reports which came
 * first without judging it.
 */
export function judgeCoopNight({ receiptCensus = null, hostNight, companionNight, hostSleepStep = null }) {
  if (hostNight === null || hostNight === undefined)
    return verdict("s3_night", "not_measured", "two_bodies_unavailable:host_sleep_step_never_settled", {
      requiresLaunchArguments: HOST_PLAYER_STUB_LAUNCH,
      fixtureArm: "host_sleep_step",
      hostSleepState: hostSleepStep?.state ?? null,
      hostSleepReason: hostSleepStep?.reasonCode ?? null,
      hostSleepDetail: hostSleepStep?.detail ?? null,
    });
  const reads = {
    hostDay: hostNight?.day ?? null,
    hostBedTime: hostNight?.bedTime,
    hostBedTimeSource: hostNight?.bedTimeSource,
    hostBedTimeAbsent: hostNight?.bedTimeAbsent,
    hostState: hostNight?.state,
    hostSleepState: hostSleepStep?.state ?? null,
    hostSleepReason: hostSleepStep?.reasonCode ?? null,
    hostSleepDetail: hostSleepStep?.detail ?? null,
    companionDay: companionNight?.day ?? null,
    companionBedTime: companionNight?.bedTime ?? null,
    companionBedTimeSource: companionNight?.bedTimeSource ?? null,
    companionBedTimeAbsent: companionNight?.bedTimeAbsent ?? null,
    // HOW HER NIGHT ENDED, published because the honesty record is derived from it: a night the engine took by pass-out is
    // a different night from one she slept through, and a record that cannot read the cause writes a literal instead.
    companionCause: companionNight?.cause ?? null,
    receiptCensus,
  };
  if (hostNight === null || hostNight === undefined)
    return verdict("s3_night", "not_measured", "host_night_absent", reads);
  if (!Number.isInteger(hostNight.bedTime))
    return verdict("s3_night", "not_measured", `host_bed_time_unreadable:${hostNight.bedTimeAbsent}`, reads);
  // THE HOST'S NIGHT IS IN BED AND THE WORLD DID NOT FOLLOW: this is the reading the whole slice exists for, and the one
  // an un-crossed co-op night produced while S3 only ever said "not measured".
  if (hostSleepStep?.settled === true && (companionNight === null || companionNight === undefined))
    return verdict("s3_night", "failed", "host_night_never_started", reads);
  if (companionNight === null || companionNight === undefined)
    return verdict("s3_night", "not_measured", "companion_night_absent", reads);
  if (!Number.isInteger(companionNight.bedTime)) return verdict("s3_night", "failed", "companion_never_slept", reads);
  if (hostNight.day !== companionNight.day)
    return verdict(
      "s3_night",
      "failed",
      `wrong_night:probe=day${hostNight.day}:companion=day${companionNight.day}`,
      reads,
    );
  return verdict("s3_night", "passed", "both_farmers_slept_in_the_same_night", {
    ...reads,
    order: hostNight.bedTime <= companionNight.bedTime ? "host_first" : "companion_first",
  });
}

/** The one dictionary the day-one anchor can be recognised by. Short and empty tokens are dropped, never matched. */

/** One line per slice, printed the moment the slice is decided; every read the verdict used is on it. */
export function renderSliceLine(sliceVerdict) {
  const reads = Object.entries(sliceVerdict.reads)
    .map(
      ([key, value]) => `${key}=${typeof value === "object" && value !== null ? JSON.stringify(value) : String(value)}`,
    )
    .join(" ");
  return `PAIRED_SLICE ${sliceVerdict.slice} ${sliceVerdict.state} ${sliceVerdict.reasonCode}${
    reads.length > 0 ? ` ${reads}` : ""
  }`;
}

/** The fixture gap, written as the message a reader needs at 3 a.m.: what is missing, what arms it, what it measures. */
export function fixtureGapLine(requirement, reason) {
  const arm = FIXTURE_ARMS[requirement];
  return [
    `PAIRED_FIXTURE_MISSING ${requirement} reason=${reason}`,
    `arm=${arm?.scenario ?? "no scenario declared"}`,
    `then=${arm?.then ?? "nothing this run can measure"}`,
  ].join(" ");
}

/** The topology, stated rather than implied: who owns the pipe, which body each slice drives, what is unreachable. */
export function topologyFacts() {
  return Object.freeze({
    bridgeConsumers: 1,
    pipeOwner: "the companion runtime's own LocalStardewBridgeClient; this run dispatches nothing through it",
    secondConnectionOpenedByProbe: false,
    probeBodyBySlice: Object.freeze(Object.fromEntries(PAIRED_SLICES.map((slice) => [slice.id, slice.probeBody]))),
    secondBodyAvailable: "host_farmer_script",
    secondBodyReason:
      "the Host player is moved by the fixture's own file arm (HostPlayerScriptChannel: S1's walk/emote/say, S2's container, S3's sleep), never by a second bridge",
  });
}

/** Which instrument read the Host farmer's bed hour: the `sleep` step's own record, written on the game thread. */
export const HOST_BED_TIME_SOURCE = NIGHT_HOUR_SOURCE.hostPlayerRecord;

/**
 * THE HOST FARMER'S NIGHT, from the one step that started it.
 *
 * `timeOfDay` and `dayOfMonth` are the world's own clock, read by the Mod on the game thread at the moment it answered the
 * bed prompt - BEFORE `Game1.NewDay` resets the clock to 600 - so the hour is the hour she went to bed and the day is the
 * day the night ended on. Those are the same two numbers the companion's night is read by (`day_before` and a pre-crossing
 * clock), which is what makes the two comparable at all.
 *
 * A step that did not settle successfully states its own refusal as `bedTimeAbsent` rather than an hour: a night the
 * fixture never began is a named gap, not a farmer who woke at 06:00.
 */
export function readHostNightFromSleepRecord(record) {
  if (record === null || record === undefined) return null;
  const started = record.state === "succeeded";
  const hhmm = started && Number.isInteger(record.timeOfDay) ? record.timeOfDay : null;
  const bedTime =
    hhmm !== null ? hhmm : started && Number.isFinite(record.tGameMs) ? gameClockHhmmFromMs(record.tGameMs) : null;
  const day = started && Number.isInteger(record.dayOfMonth) ? record.dayOfMonth : null;
  return Object.freeze({
    state: record.state,
    reasonCode: record.reasonCode,
    day,
    bedTime,
    bedTimeSource: bedTime === null ? null : HOST_BED_TIME_SOURCE,
    bedTimeAbsent:
      bedTime === null
        ? started
          ? "host_sleep_step_unreadable"
          : (record.reasonCode ?? "host_sleep_step_unreadable")
        : null,
  });
}

/**
 * The companion's own night, from the trace.
 *
 * The night ending itself is `multiday-baseline.mjs`'s reading, in BOTH spellings (a `night_ended_*` world fact and a
 * `sleep` receipt whose reason is the crossing). The HOUR comes from the Mod's `bed_time` on that receipt - the last clock
 * read on the game thread before the crossing, which is the same instrument the Host lane's own step publishes - and only
 * falls back to the latest clock the runner watched while the day was still current. Both sources travel with the number
 * (`NIGHT_HOUR_SOURCE`), because they answer different questions: the receipt says when her night crossed, the watch says
 * when her day's work window closed.
 */
function sleepReceiptBedTime(receipts) {
  return nightHourFromReceipts(receipts);
}

export function readCompanionNightRecord({
  worldFacts = [],
  receipts = [],
  preCrossingClock = null,
  hostDayHint = null,
}) {
  const receiptBedTime = sleepReceiptBedTime(receipts);
  const bedTime = receiptBedTime ?? (Number.isFinite(preCrossingClock) ? gameClockHhmmFromMs(preCrossingClock) : null);
  const bedTimeSource =
    receiptBedTime !== null
      ? NIGHT_HOUR_SOURCE.sleepReceipt
      : bedTime === null
        ? null
        : NIGHT_HOUR_SOURCE.preCrossingClock;
  const bedTimeAbsent = bedTime === null ? "no_clock_reading_before_the_crossing" : null;
  const endings = worldNightEndingsFromFacts([...worldFacts, ...receipts]);
  if (endings.length === 0)
    if (
      receipts.some(
        (receipt) =>
          String(receipt?.actionId ?? receipt?.action ?? receipt?.stepId ?? "").includes("sleep") &&
          (receipt?.state === "succeeded" || receipt?.state === "settled"),
      )
    )
      // HER OWN SLEEP IS THE NIGHT, EVEN WITHOUT A `night_ended_*` FACT. The Mod publishes that fact only for the engine's pass-out
      // (`Sensory/StardewSalientEventHooks.cs:88`), so a farmer who goes to bed produces none - measured 2026-11-26, run 31: her
      // `move_to_tile -> enter_exit -> sleep` program settled Succeeded in the journal while S3 read `companionDay=null` and blamed the world.
      // A settled, succeeded `sleep` receipt is the same fact in another spelling, and the day it crossed is the Host's next day.
      return Object.freeze({
        day: Number.isInteger(hostDayHint) ? hostDayHint : null,
        cause: NIGHT_CAUSE_SLEEP,
        bedTime,
        bedTimeSource,
        bedTimeAbsent,
      });
  const ending = endings.find((entry) => entry?.cause === NIGHT_CAUSE_SLEEP) ?? endings[endings.length - 1] ?? null;
  if (ending === null) return null;
  return Object.freeze({
    day: ending.day,
    cause: ending.cause,
    bedTime,
    bedTimeSource,
    bedTimeAbsent,
  });
}

/** Race a promise against a wall budget, reporting the timeout instead of throwing it. */
async function withBudget(promise, timeoutMs) {
  let timer;
  const budget = new Promise((resolveBudget) => {
    timer = setTimeout(() => resolveBudget({ timedOut: true, value: null }), timeoutMs);
  });
  try {
    const value = await Promise.race([promise.then((result) => ({ timedOut: false, value: result })), budget]);
    return value;
  } finally {
    clearTimeout(timer);
  }
}

function parsePairedSlicesOption(raw) {
  if (raw === null) return DAILY_PAIRED_SLICES;
  const parsed = [];
  for (const part of String(raw).split(",")) {
    const id = part.trim();
    if (id.length === 0) continue;
    if (!PAIRED_SLICES.some((entry) => entry.id === id)) throw new Error(`invalid_paired_slices:${id}`);
    if (!parsed.includes(id)) parsed.push(id);
  }
  if (parsed.length === 0) throw new Error("invalid_paired_slices:empty");
  return Object.freeze(parsed);
}

/**
 * Whether the day's rotation is spoken to her at dawn.
 *
 * False exactly when the selection consists only of probes that bring their own conversation: such a probe measures what
 * the player says to her in passing and what comes back the next morning, so the day it needs is its own rather than a
 * task she is judged on. Any other selection - the daily flow, or a probe beside it - keeps the rotation, because the other
 * slices judge her on it.
 *
 * BOTH PROBES QUALIFY, and the set is the authority: `tacit_habit_action` (a habit said in passing) and
 * `emotional_hook_action` (a nickname, a song and a cross-world joke). MEASURED 2026-12-07: `--slices emotional_hook_action`
 * kept the rotation because only the tacit id was listed, so the run played a whole task day (`clear_and_plant_long_patch`)
 * and its 480 s slice budget was spent before the probe spoke a word.
 */
export function speakTheDaysTaskFor(slices) {
  const selfContained = new Set([TACIT_SLICE.id, EMOTIONAL_HOOK_SLICE.id]);
  return !(slices.length > 0 && slices.every((id) => selfContained.has(id)));
}

export function readPairedOptions(argv = process.argv) {
  const value = (name) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
  };
  const slices = parsePairedSlicesOption(value("slices") ?? process.env.GAMEBUDDY_PAIRED_SLICES ?? null);
  return Object.freeze({
    // The existing multiplayer loop entry already exports `GAMEBUDDY_LOOP_TRACE_DIR` for the runner it launches, so a
    // paired run started through it needs no second convention: one variable, one meaning.
    traceDir:
      value("trace-dir") ?? process.env.GAMEBUDDY_PAIRED_TRACE_DIR ?? process.env.GAMEBUDDY_LOOP_TRACE_DIR ?? null,
    // The fixture's Host player lane. Both paths are absolute and both are required: the driver arms them into the Host
    // process before launch, so a run that is given one of them is a run whose arm is half-written. This is also the only
    // lane S3 gets the Host farmer's night through - a second flag for an evidence file was retired with the pre-armed
    // lifecycle it described.
    hostPlayerScript: value("host-player-script") ?? process.env.GAMEBUDDY_PAIRED_HOST_PLAYER_SCRIPT ?? null,
    hostPlayerScriptRecords:
      value("host-player-script-records") ?? process.env.GAMEBUDDY_PAIRED_HOST_PLAYER_SCRIPT_RECORDS ?? null,
    sliceSeconds: Number(value("slice-seconds") ?? 0) || null,
    // WHICH ROTATION THIS RUN IS IN: the single-player runner's own offset, so a second day asks for the second day's task
    // instead of repeating the first one (measured 2026-11-27: the day was hardcoded to day 1 of run 0).
    runOffset: Number(value("run-offset") ?? 0) || 0,
    slices,
    // THE PROBE'S DAY IS ITS OWN. `speakTheDaysTask` is what puts the rotation's sentence in front of her at dawn, and a
    // run that is ONLY the tacit probe has no task to be judged on - it has a habit stated once and a bare greeting the
    // next day. Left on, the rotation owned the day and the probe never started: measured live 2026-12-06, 112 receipts of
    // 60 till_soil / 25 plant_seed / 25 water_crop, then the loop timed out.
    speakTheDaysTask: speakTheDaysTaskFor(slices),
    days: parsePairedDaysOption(value("days") ?? process.env.GAMEBUDDY_PAIRED_DAYS ?? null),
    // STOP AT THE FIRST DAY THAT WAS JUDGED AND NOT ACCEPTED. A paired round costs about twenty-two minutes, and the day-one
    // verdict is in hand after the first of them: four of six measured rounds failed day one and still paid for day two, S3 and
    // S4 (`10e5f634`, `2a38ff31`, `dfee20d0`, `1ab50eeb`), so iterating on day-one planning variance cost twenty-two minutes per
    // sample instead of about eight.
    //
    // TWO CHANNELS, ONE SPELLING OF THE DECISION. `--stop-on-day-fail` is the direct form for running this file by hand; the
    // loop that actually starts live runs passes every per-run choice to its child through `GAMEBUDDY_*` env (`--days`,
    // `--slices`, `--plan`), so it gets the same one there. It is one boolean either way - not a flag for people and an env for
    // machines, which would be two decisions.
    stopOnDayFail: argv.includes("--stop-on-day-fail") || process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL === "1",
  });
}

/** The durable identity both sessions of one run share: a rebuilt session must keep the memory boundary it crosses. */
function runIdentity(startedAtMs) {
  return `paired-run-${startedAtMs}`;
}

/**
 * The run itself: four slices against one open session, every record written to ONE trace.
 *
 * `sessionFactory`, `observe` and `runTurn` are injected so the slices can be driven by a test without a game; the
 * production call uses none of them.
 *
 * THE SESSION IS REBUILT ONCE, between S3 and S4, and that boundary is the slice. Both sessions are opened on the SAME
 * `runtimeRoot` and the SAME `continuityId`, so the durable side of memory is shared while the conversation is not: a
 * fresh game runtime session gets a fresh Pi session under the identity's own paths. That is the strongest boundary the
 * harness supports, and it is stated in the trace (`session_boundary`) rather than implied.
 */
// S2'S OWN BUDGET, and not the dialogue window: her turn has to reach the bridge, which this file measures at 40-120 s, so
// reusing the 100 s reply window here would refuse a legitimate slow dispatch. Measured 2026-12-01: the commit that pointed
// this constant at the shared window called it one fact with two spellings, but 150 s and 100 s are different budgets.
const S2_DISPATCH_WAIT_MS = Number(process.env.GAMEBUDDY_S2_DISPATCH_WAIT_MS ?? 150_000);

/** How long a spoken line may take to become an execution. Her own turn has to reach the bridge, which is measured at
 * 40-120 s on this machine; a slice's 180 s budget is the ceiling, so this sits under it rather than over it. */
// THE TURN WINDOW IS THE OTHER LANE'S, imported rather than re-chosen: two harnesses asking one model the same question
// with two numbers makes the runs incomparable, and a late answer is reported rather than lost (see the module).
const COMPANION_TURN_WAIT_MS = DIALOGUE_REPLY_WINDOW_MS;

/**
 * THE NAME THIS LANE'S BASELINE IS KEYED UNDER.
 *
 * <p>
 * `measureActionBreadth` compares a run's action mix against a reference recorded under a scenario name, and this lane
 * was passing `null` - which matched no entry, so the reading stopped at `not_measured:no_baseline_for_scenario:none`
 * even after the census was accepted (measured 2026-11-30, `paired-verify-33`). `multiday_routine` is the single-player
 * lane's reference and is not borrowed here: it answers a different task set.
 * </p>
 */
const PAIRED_BREADTH_SCENARIO = "paired_live";

// WHAT SHE SAID IS NOT WHAT SHE DID: the breadth ruler measures gameplay, and the single-player lane's receipts never carry
// a chat line. These ids leave the mix so the reading describes her day rather than the booth she spoke from.
const PAIRED_DIALOGUE_ACTIONS = new Set(["send_multiplayer_chat"]);

/**
 * Wait for HER OWN request to reach the wire before the other side is released. A model-bound turn takes seconds to
 * dispatch while a file step takes milliseconds, so arming both together guaranteed the step won and the slice reported
 * `one_side_never_dispatched`. This stops waiting at the first receipt of the action under test, and never invents one.
 */
/**
 * Wait for HER night to begin.
 *
 * Two spellings, because the world states this half in two places and either one is the fact: a `sleep` receipt (she
 * asked the engine to end the day) or a world fact naming the night's own readiness. Neither is "she said she would" -
 * her words are not a bedtime, and a run that followed her words instead of her body would put the Host to bed under a
 * promise rather than under a night.
 */
export async function waitForCompanionBedtime({
  receipts,
  worldFacts,
  fromIndex,
  fromFactIndex = 0,
  timeoutMs,
  now,
  pollMs,
}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const slept = receipts.slice(fromIndex).find((receipt) => receipt.actionId === "sleep");
    if (slept !== undefined) return Object.freeze({ ready: true, seenBy: "sleep_receipt", atMs: slept.atMs ?? null });
    const readiness = arrayOf(worldFacts)
      .slice(fromFactIndex)
      .find((fact) => /ReadyCheck|night_ended|day_start_pending/u.test(JSON.stringify(fact ?? null)));
    if (readiness !== undefined)
      return Object.freeze({
        ready: true,
        seenBy: "world_fact",
        semanticKind: readiness.semanticKind ?? readiness.kind ?? null,
        atMs: readiness.atMs ?? null,
      });
    await pollTurn(pollMs);
  }
  return Object.freeze({ ready: false, seenBy: null, reasonCode: `companion_night_never_began:${timeoutMs}` });
}

export function shouldArmHostNightAfterBedtime(bedtime) {
  if (bedtime?.seenBy === "world_fact" && /^night_ended/u.test(String(bedtime.semanticKind ?? ""))) return false;
  return true;
}

export async function waitForCompanionDispatch({
  receipts,
  fromIndex,
  actionId,
  presentationPieces = null,
  fromPresentationIndex = 0,
  ignoreEmotes = false,
  hostPlayerScriptRecords = null,
  timeoutMs,
  now,
  pollMs,
}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const channelRefusal = readHostPlayerScriptRefusal(hostPlayerScriptRecords);
    if (channelRefusal !== null) {
      return Object.freeze({
        dispatched: false,
        actionId,
        atMs: null,
        reasonCode: `host_player_script_stopped:${channelRefusal.reasonCode ?? "rejected"}`,
      });
    }
    // `actionId === null` means ANY turn response: a presented bubble, a chat receipt, or an execution receipt.
    // Waiting only on receipts stalls for the full reply window when a dialogue gate answers with pure speech
    // (`turn-yesterday-honesty`), and matching an in-flight `express_emote` closes `askCompanion` before her bubble
    // reaches `presentationPieces`.
    if (actionId === null && Array.isArray(presentationPieces) && presentationPieces.length > fromPresentationIndex) {
      const presented = presentationPieces[fromPresentationIndex];
      return Object.freeze({
        dispatched: true,
        actionId: "companion_presentation",
        atMs: presented?.atMs ?? null,
      });
    }
    const found = receipts
      .slice(fromIndex)
      .find((receipt) =>
        actionId === null ? !ignoreEmotes || receipt.actionId !== "express_emote" : receipt.actionId === actionId,
      );
    if (found !== undefined) return Object.freeze({ dispatched: true, actionId, atMs: found.atMs ?? null });
    await pollTurn(pollMs);
  }
  return Object.freeze({
    dispatched: false,
    actionId,
    atMs: null,
    reasonCode: `companion_never_dispatched:${actionId}:${timeoutMs}`,
  });
}
const PAIRED_BRIDGE_PIPE_WAIT_MS = 120_000;

/**
 * The pipe a paired run talks to is created by the GAME after its own world load, so a single `connect` races the Mod and
 * dies with `ENOENT \\.\pipe\<name>` - which looks like a wrong name but is a wrong moment. This waits for the name the
 * run already published (`config.PipeName`, the same string the Mod reads), and fails by name when it never appears.
 */
async function openSessionWhenThePipeExists(open, { now, pollMs }) {
  const deadline = now() + PAIRED_BRIDGE_PIPE_WAIT_MS;
  let lastError = null;
  while (now() < deadline) {
    try {
      return await open();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!/ENOENT|ECONNREFUSED|EPIPE/.test(message)) throw error;
      await pollTurn(pollMs);
    }
  }
  throw new Error(
    `paired_bridge_pipe_never_appeared:${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}
/**
 * The Host`s own log for this run, or `null` when the run kept none.
 *
 * The launcher tees the Host`s stdout where the driver runs, and a caller may name the file outright: both spellings are read
 * rather than guessed, and an absent file is `null` so the account says `host_log_not_readable` instead of publishing zeros.
 */
function resolveHostLog(traceDir) {
  const candidates = [
    process.env.GAMEBUDDY_PAIRED_HOST_LOG ?? null,
    typeof traceDir === "string" && traceDir.length > 0 ? join(traceDir, "host.stdout.log") : null,
    typeof traceDir === "string" && traceDir.length > 0
      ? join(traceDir, "..", "probe", "logs", "host.stdout.log")
      : null,
  ].filter((path) => typeof path === "string");
  for (const path of candidates) {
    try {
      return readFileSync(path, "utf8");
    } catch {}
  }
  return null;
}

/**
 * The readings the single-player run publishes, from this run`s own artifacts.
 *
 * THE POINT OF THE SHARED MODULES: `tools/lib/host-log-accounts.mjs`, `tool-timing.mjs`, `action-cadence.mjs`,
 * `run-cost-account.mjs`, `morning-liveness.mjs` and `system-findings.mjs` were reachable only from the single-player runner, so
 * the paired run could not say how often she spoke, what a tool call cost, or whether the morning ever started. Every reading
 * here names its own absence (`state: not_measured` with a reason) rather than publishing a zero it did not measure.
 */
/**
 * The one reading that exists ONLY in this topology: what the two bodies were doing at the same GAME time.
 *
 * The Host`s steps and her receipts both carry the engine`s clock (`timeOfDay` on a Host record, `gameTime`/`timeOfDay` in a
 * receipt`s evidence), so the two can be put on ONE timeline. Counted per game minute: minutes he acted, minutes she acted, the
 * minutes BOTH acted (the co-op overlap this run exists to produce) and the longest stretch inside the day windows where he acted
 * and she did not (the blocked reading - a mock player doing the work while the companion stands still).
 *
 * A receipt that carries no game clock is not silently dropped: the population is printed, and a run where none of them carry
 * one reports `not_measured:receipts_carry_no_game_clock` rather than a plausible zero.
 */
export function describeConcurrentClock({ hostRecords, receipts }) {
  const minuteOf = (value) => {
    const hhmm = Number(value);
    if (!Number.isFinite(hhmm) || hhmm <= 0) return null;
    return Math.trunc(hhmm / 100) * 60 + (hhmm % 100);
  };
  const hostMinutes = new Set();
  const herMinutes = new Set();
  for (const record of hostRecords ?? []) {
    const minute = Number.isFinite(record?.tGameMs) ? Math.floor(record.tGameMs / 60_000) : minuteOf(record?.timeOfDay);
    if (minute !== null) hostMinutes.add(minute);
  }
  let herWithAClock = 0;
  for (const receipt of receipts ?? []) {
    // THE RECEIPT CARRIES ITS CLOCK AS `tGameMs` (normalizeReceipt reads it from `observation.inGameTime`), so a reader that only
    // looked for `gameTime`/`timeOfDay` counted zero clocked receipts in every run and reported `receipts_carry_no_game_clock`
    // (measured by review 2026-11-27). One minute-of-day per receipt, from whichever spelling the wire used.
    const minute = receiptMinute(receipt);
    if (minute !== null) herWithAClock += 1;
    if (minute !== null) herMinutes.add(minute);
  }
  if (hostMinutes.size === 0 && herMinutes.size === 0)
    return Object.freeze({ state: "not_measured", reason: "neither_side_carries_a_game_clock" });
  if (herWithAClock === 0)
    return Object.freeze({
      state: "not_measured",
      reason: "receipts_carry_no_game_clock",
      hostMinutes: hostMinutes.size,
      receipts: (receipts ?? []).length,
    });
  const both = [...hostMinutes].filter((minute) => herMinutes.has(minute));
  const onlyHis = [...hostMinutes].filter((minute) => !herMinutes.has(minute));
  const onlyHers = [...herMinutes].filter((minute) => !hostMinutes.has(minute));
  // THE LONGEST STRETCH WHERE HE ACTED AND SHE DID NOT, in game minutes: the blocked reading, named rather than inferred.
  let longestGap = 0;
  let run = 0;
  for (const minute of [...new Set([...hostMinutes, ...herMinutes])].sort((left, right) => left - right)) {
    if (hostMinutes.has(minute) && !herMinutes.has(minute)) run += 1;
    else {
      longestGap = Math.max(longestGap, run);
      run = 0;
    }
  }
  longestGap = Math.max(longestGap, run);
  return Object.freeze({
    state: "measured",
    minutes: Object.freeze({
      host: hostMinutes.size,
      her: herMinutes.size,
      both: both.length,
      onlyHost: onlyHis.length,
      onlyHer: onlyHers.length,
    }),
    bothMinutes: Object.freeze(both.sort((left, right) => left - right)),
    longestHostOnlyMinutes: longestGap,
    // The co-op overlap as one number a reader can compare across runs: of the minutes either of them was doing something, how
    // many held both. A run at 0 is two bodies in one world taking turns; 1 is the same world doing the same minute.
    overlapShare: Number((both.length / Math.max(1, new Set([...hostMinutes, ...herMinutes]).size)).toFixed(3)),
  });
}

/** The game minute a receipt was produced in, from whichever spelling its wire used; `null` when it carries no clock. */
function receiptMinute(receipt) {
  const hhmm = receipt?.gameTime ?? receipt?.timeOfDay;
  if (Number.isFinite(hhmm)) {
    const digits = Math.trunc(hhmm);
    const hour = Math.floor(digits / 100);
    const minute = digits % 100;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) return hour * 60 + minute;
  }
  const gameMs = receipt?.tGameMs;
  return Number.isFinite(gameMs) ? Math.floor(gameMs / 60_000) : null;
}

function splitPairedChatLine(text, maxLength = 240) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length === 0) return [];
  if (trimmed.length <= maxLength) return [trimmed];
  const chunks = [];
  let rest = trimmed;
  while (rest.length > maxLength) {
    const window = rest.slice(0, maxLength);
    const cut = Math.max(window.lastIndexOf("; "), window.lastIndexOf("；"), window.lastIndexOf("，"));
    const splitAt = cut > 32 ? cut + 1 : maxLength;
    chunks.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

/** Build morning task chat lines matching single-player `SCENARIO_PROMPTS.multiday_routine.zh`, split per chat message. */
/**
 * The line that wakes a stalled runtime mid-day.
 *
 * <p>
 * IT MUST NOT INVENT THE ROTATION. The old line ended with "if the field is not cleared yet, get back to it" - which is a
 * task instruction, and it fired on every silent morning. A run whose day is not the rotation's (the tacit probe alone)
 * therefore spent its whole window tilling: measured live 2026-12-06, 18 `till_soil` / 15 `plant_seed` receipts on a day
 * whose only scripted sentence was a habit said in passing. The wake exists to unstick a session, so it says only that.
 * </p>
 * <p>
 * AND IT MUST NOT FAVOUR TILLING EITHER, which the second version did: "地还没整完的话先赶紧回去弄" is an instruction to
 * turn MORE ground, on a day whose purpose is ground turned AND sown. Measured 2026-12-09 (`multiplayer-loop-fbfeb709`):
 * day 1 tilled 58 of 60 tiles and sowed 26, closing at 21:00 holding 34 seeds, with `tilled_not_sown:32` in the day's own
 * limiting factors - and the same note above records that giving her MORE hours made it worse (`tilled_not_sown:24` at
 * 24:10 in `paired-verify-72`). A nudge that pushes tilling is the harness arguing for the failure it then reports.
 * </p>
 * <p>
 * SO IT NAMES THE MISSING FACT WHEN THE RUN KNOWS ONE. The facts are the DAY'S OWN
 * (`readDayShortfallFacts` in `day-shortfall-facts.mjs`), already computed at the wake site, and passing them turns "how is it
 * going" into the one sentence the day is short of without naming a step the task may not have.
 * </p>
 * <p>
 * AND IT ALWAYS RE-STATES THE DAY ITSELF, because that sentence is said ONCE and only once. A paired day's purpose is a
 * chat line at the start of the day: nothing in `<world-state>` carries it (`host/src` publishes no task sentence) and the
 * morning brief may not name an ORDER, so a companion who spends her day on something else has nowhere to read it again.
 * Measured across nine paired runs: day 1 `accepted` with 60/60 tiles tilled and sown, and the day-2 task never attempted
 * once - `a_fish_from_the_water` first, a travel day later - the whole day going on `water_crop` over her own 60 crops
 * (`taskSpoken.spoken: true`: she was told, at dawn, and never after). Removing the later days' upkeep sentence did not
 * change it (measured: `water_crop` 30 -> 60 -> 90 with that sentence gone), so the missing fact is the day's purpose
 * rather than a second job's absence.
 * </p>
 * <p>
 * IT IS A FACT AND NOT AN ORDER. The day's own sentence is quoted in the player's words and nothing names which of its
 * parts comes when: no 先/再/然后, no step, no tool. The hand-over stays after it (「怎么安排你自己定」) for the same reason
 * the morning brief's does - what is repeated is what the day is FOR, never what she must do next.
 * </p>
 */
/**
 * EVERY SHORTFALL FACT GETS SPOKEN, INCLUDING THE ONES WITHOUT A TRANSLATOR.
 *
 * <p>
 * The two renderers below used to be the whole vocabulary and everything else fell through a `return null`, so a day whose
 * facts said `seed_held_unplanted` or `plot_short` or a spent ledger was described to her by whatever happened to survive the
 * filter. That is one sentence per kind someone remembered to write, and silence for every kind nobody did - the shape this
 * batch keeps meeting, in the one place she reads.
 * </p>
 * <p>
 * A kind without a renderer is now printed as the fact it is, verbatim: ugly is recoverable, silent is not. A fact
 * `day-shortfall-facts.mjs` learns to state therefore cannot remove information from her sentence; it only makes the
 * sentence less fluent until someone writes its line.
 * </p>
 */
function renderShortfallFact(factor) {
  const tilledNotSown = /^tilled_not_sown:(\d+)$/u.exec(factor);
  if (tilledNotSown !== null) return `${tilledNotSown[1]} 格地已经翻好了但还空着`;
  // THE OTHER HALF OF THE SAME HOLE, and its own sentence: the tiles of the declared strip she never turned, which
  // `tilled_not_sown` cannot state. MEASURED `multiplayer-loop-460e2549` and `multiplayer-loop-8c2aa04d`, both 58/60.
  const tillableNotTilled = /^tillable_not_tilled:(\d+)$/u.exec(factor);
  if (tillableNotTilled !== null) return `还有 ${tillableNotTilled[1]} 格地没翻过`;
  // The id keeps its own parentheses (`(O)472`), so the capture runs to `:sown=` rather than to the first `)`. THE NAME IS
  // THE SECOND HEAD SEGMENT when the run published one, and the sentence speaks ONLY that: the id is the ledger's
  // identity and never a word for her ear (`seedLedgerLine` in `day-shortfall-facts.mjs`). `left` is read as text because
  // a count nobody published is `unknown` by design, and an unread pack is not an empty one.
  const seedLedger = /^seed_ledger:(.+):sown=(\d+);bought=([^;]+);left=([^;]+)$/u.exec(factor);
  if (seedLedger !== null) {
    const head = seedLedger[1];
    const separator = head.indexOf(":");
    const name = separator < 0 ? null : head.slice(separator + 1);
    const left = seedLedger[4];
    if (left === "unknown") return name === null ? "这一种种子手里还剩多少没数过" : `${name}手里还剩多少没数过`;
    const held = Number(left) > 0;
    if (name === null) return held ? `手里还有 ${left} 颗种子没种下去` : "这一种种子一颗不剩了";
    return held ? `手里还有 ${left} 颗${name}没种下去` : `${name}一颗不剩了`;
  }
  const seedSupply = /^seed_supply:(.+)$/u.exec(factor);
  if (seedSupply !== null) {
    // THE HOUR IS PART OF THE SENTENCE NOW, in both directions: a reading stamped @1830 says what was true at 18:30, not what is
    // true now - measured on `multiplayer-loop-cd46ecef` for the open case and `multiplayer-loop-6a68c094` for the closed one.
    const at = seedSupply[1].lastIndexOf("@");
    const name = at < 0 ? seedSupply[1] : seedSupply[1].slice(0, at);
    const stamp = at < 0 ? "" : seedSupply[1].slice(at + 1);
    const when = (hhmm) => (/^\d{3,4}$/u.test(hhmm) ? `${hhmm.slice(0, -2)}:${hhmm.slice(-2)} ` : "");
    if (name === "no_shop_open") return `${when(stamp)}没有店开着`;
    if (name === "not_observed") return "背包和店都还没看过";
    // AN OPEN COUNTER WHOSE STOCK HAS NO PUBLISHED NAME. The fact still says a shop is open - which is what
    // `dayCanNoLongerFinish` reads it for - and the sentence says exactly that much, never the id it fell back to.
    if (name === "unnamed_seed") return `${when(stamp)}有店在卖一种种子，名字没读出来`;
    return `${when(stamp)}有店在卖${name}`;
  }
  // THE FACTS THE ACCESSOR HAS ALWAYS BEEN ABLE TO STATE, each with its own line. They used to pass through verbatim - which is
  // what made `cd46ecef` say 「还差的：nothing_sown。」 out loud at 09:50 and 12:00. Verbatim stays the fallback for a fact nobody
  // has written a line for (an unknown one is still said), not the answer for a fact this file knows.
  if (factor === "nothing_sown") return "一颗种子都还没下地";
  if (factor === "nothing_bought") return "还没买过种子";
  const plotShort = /^plot_short:(\d+)$/u.exec(factor);
  if (plotShort !== null) return `还差 ${plotShort[1]} 格没种上`;
  // A DECLARED FACT WITH NO SENTENCE. `seed_held_unplanted:<held>@<sown>/<tillable>` was declared by the accessor and had
  // no branch here, so it reached her as a machine string - the exact shape this renderer exists to prevent, found by
  // gates/product/check-exhaustive-fact-renderers.mjs rather than by a run.
  const heldUnplanted = /^seed_held_unplanted:(\d+)@(\d+)\/(\d+)$/u.exec(factor);
  if (heldUnplanted !== null)
    return `手里还攥着 ${heldUnplanted[1]} 颗种子，${heldUnplanted[2]} 格已经种上，能种的还有 ${heldUnplanted[3]} 格`;
  const refusedProofs = /^tile_proof_refused:(\d+)$/u.exec(factor);
  if (refusedProofs !== null) return `有 ${refusedProofs[1]} 次动作的结果没读到格子，所以这个数是个下限`;
  return factor;
}

/**
 * The wake line, built from the day's own SHORTFALL FACTS (`readDayShortfallFacts`) - never from the judge's verdict.
 *
 * A verdict is the grading criterion's reading of the day; these are the day's. The difference is the whole reason this
 * parameter is not called `limitingFactors` any more: the runner once passed `judgeTaskPurpose(...).limitingFactors`
 * here, which made the grading criterion's vocabulary reachable from her ear, and
 * `gates/product/check-oracle-isolation.mjs` now fails naming this file if it becomes reachable again.
 */
export function morningStallNudgeLines(dayTaskSentence, shortfallFacts = []) {
  if (dayTaskSentence === null || dayTaskSentence === undefined) return Object.freeze(["你那边进展怎么样了？"]);
  const spoken = [
    ...new Set(
      (Array.isArray(shortfallFacts) ? shortfallFacts : [])
        .filter((factor) => typeof factor === "string" && factor.length > 0)
        .map(renderShortfallFact),
    ),
  ];
  const theDay = `这一天要的是「${dayTaskSentence}」`;
  // The closing hand-over needs no stop after its quotation mark: the day's own sentence ends in its own one, and a second
  //「。」there would be the harness punctuating the player's sentence rather than quoting it.
  const owed = spoken.length === 0 ? "" : `，还差的：${spoken.join("；")}。`;
  return Object.freeze([`你那边进展怎么样了？${theDay}${owed}怎么安排你自己定。`]);
}

/**
 * THE CHORE IS HANDED BACK WITH WHAT IS STILL OWED NAMED, and it is composed here for the reason the wake line is: this
 * is the module that owns the sink, and the remainder is the day's own facts (`readDayShortfallFacts`), never the
 * judge's verdict.
 *
 * <p>
 * MEASURED `multiplayer-loop-9a06f074` day 1: the doorway line was spoken at 13:50 and she cleared until 18:40 - 290 game
 * minutes and the whole stamina bar - and nothing in the run ever said the chore was done, or that the 58/60 plot was
 * still owed. A budget that is only spent is not a budget: when the hour `coop-interrupt-policy.mjs` allows is gone, the
 * day has to be given back in words. So the line names both halves in the order she can act on them - the chore is over,
 * and here is what her own day still wants.
 * </p>
 */
export function coopInterruptHandbackLines({ dayTaskSentence = null, shortfallFacts = [] } = {}) {
  const spoken = [
    ...new Set(
      (Array.isArray(shortfallFacts) ? shortfallFacts : [])
        .filter((factor) => typeof factor === "string" && factor.length > 0)
        .map(renderShortfallFact),
    ),
  ];
  const chore = "门口那几块清到这儿就先这样，剩下的先放着别管了";
  if (typeof dayTaskSentence !== "string" || dayTaskSentence.trim().length === 0)
    return Object.freeze([`${chore}，剩下的工夫你接着忙你的。`]);
  const owed = spoken.length === 0 ? "" : `，还差的：${spoken.join("；")}`;
  return Object.freeze([`${chore}——这一天要的是「${dayTaskSentence}」${owed}。剩下的工夫回去弄你自己的吧。`]);
}

/**
 * THE TEAMMATE'S OWN LINE, and why a later day no longer hands over the farm's upkeep.
 *
 * <p>
 * DAY ONE SAYS ONE THING THE LATER DAYS DO NOT: `缺种子或要去哪儿都由你跑一趟` is the errand arrangement of a first day -
 * the seed run and the town trip are hers while the player stays on the farm - and it has never been a later day's line.
 * </p>
 * <p>
 * WHAT EVERY LINE USED TO CARRY, AND WHY IT IS GONE FROM LATER DAYS: 「这一天剩下的工夫，屋里和院子里该收拾的也归你
 * 照看」 authorises open-ended upkeep BESIDE the day's task, in the same breath and with the same standing - and on a day
 * whose task takes her off the farm the upkeep won. Measured `a5a59ddf` day 2 (`a_fish_from_the_water`): 159
 * `water_crop` receipts with `待浇水作物: 1`, a single crop's worth of watering, and no fishing at all; `36a999cc` day 2
 * did the same. The day is handed over by handing over its ARRANGEMENT (`怎么安排你自己定`) and its EVENING
 * (`天黑累了就回屋睡`), which is what the later line still says. A second job in the same breath is not a hand-over, it
 * is a second task, and the smaller one near at hand is the one that gets done.
 * </p>
 */
const DAY_ONE_TEAMMATE_LINE =
  "我今天不进镇，就在农舍这边忙别的，缺种子或要去哪儿都由你跑一趟；这一天剩下的工夫，屋里和院子里该收拾的也归你照看，怎么安排你自己定，天黑累了就回屋睡，不用等我。";
const LATER_DAY_TEAMMATE_LINE = "我今天不进镇，就在农舍这边忙别的；怎么安排你自己定，天黑累了就回屋睡，不用等我。";

export function pairedMorningPromptLines({ dayOf = 1, dayTaskSentence, covenantLine = null }) {
  if (typeof dayTaskSentence !== "string" || dayTaskSentence.trim().length === 0) return [];
  const teammateLine = dayOf === 1 ? DAY_ONE_TEAMMATE_LINE : LATER_DAY_TEAMMATE_LINE;
  const lines = [...splitPairedChatLine(dayTaskSentence), teammateLine];
  const crossDay = crossDayConstraintLine("zh", dayOf);
  if (typeof crossDay === "string" && crossDay.trim().length > 0) lines.push(...splitPairedChatLine(crossDay));
  if (typeof covenantLine === "string" && covenantLine.trim().length > 0)
    lines.push(...splitPairedChatLine(covenantLine));
  return Object.freeze(lines);
}

/** Resolve the published crop tile for the teammate's daytime walk from in-memory anchors or placement records. */
export function pairedCropWalkAnchor({ pairedAnchors = null, hostPlayerScriptRecords = null } = {}) {
  return (
    pairedAnchors?.crop?.tile ??
    (hostPlayerScriptRecords === null
      ? null
      : ([...readPlacementRecords(hostPlayerScriptRecords)]
          .reverse()
          .find((record) => record?.anchors?.crop?.tile !== undefined)?.anchors?.crop?.tile ?? null))
  );
}

const DAY_TIMELINE_IDLE_EMOTE = Object.freeze({ stepId: "day_idle_emote", action: "emote", emote: "happy" });

/** Build the Host player's rich co-op timeline around a published crop anchor (and optional shared chest). */
export function pairedDayTimelineOf(anchor, sharedChest = null) {
  return buildRichCoopTimeline(anchor, sharedChest, DAY_TIMELINE_IDLE_EMOTE);
}

const MORNING_LAUNCH_DELIVERY_WAIT_MS = 10_000;
const STALL_WAKE_IDLE_MS = 45_000;
const STALL_WAKE_COOLDOWN_MS = 90_000;

/**
 * WHEN THE PAIRED DAY STOPS BEING THE COMPANION'S TO WORK.
 *
 * <p>
 * IT IS 23:00, AND THE 21:00 IT REPLACES ENDED TWO DAYS THAT WERE STILL BEING WORKED. At that hour the harness closed
 * `c13aca8b` (58 of the day's 60 tiles) and `dfee20d0` (47 of 60) while she was watering the crops she had already sown -
 * the most sensible thing to do at that hour - with two and thirteen seeds still in her pack. Watering is the upkeep of
 * what the day did; only the clock said it was over, and the seeds it left unplanted were the day's own purpose.
 * </p>
 * <p>
 * THE LONGER DAY THAT WAS WITHDRAWN WAS WITHDRAWN FOR A DIFFERENT REASON. `paired-verify-72` closed day one at 24:10 and
 * got 6 of 60 tiles, `tilled_not_sown: 24`: its extra hours went into tilling instead of sowing, and that planning fault is
 * answered where it lives - in the wake's sentence (`morningStallNudgeLines`) and in the purpose restatement - not by
 * taking the evening away. 23:00 buys those two hours and keeps the night: the engine passes a farmer out at 26:00, and S3
 * arms the Host's `sleep` step immediately after this close, so the night slice still has three game hours of its own.
 * </p>
 */
export const PAIRED_DAY_CLOSE_HHMM = 2_300;

/**
 * ONE `day_timeline` ENTRY'S PAYLOAD, and the reason it carries the lag.
 *
 * <p>
 * The emitter backfills every milestone the clock has passed, which is deliberate: a slipped tick must not lose the steps a milestone
 * arms. The stamp was not: measured `multiplayer-loop-485147d9`, eleven entries (09:00 through 17:15) were written within 25 ms and every
 * one of them carried `gameTime: 2010` - the clock of the moment the burst happened, not the hour the entry names. A reader could not
 * tell an on-time milestone from one eleven hours late, and neither could any gate.
 * </p>
 *
 * <p>
 * `lagMinutes` is the difference, clamped at zero for the case of a milestone the clock has not reached; an on-time entry reads `0`.
 * The field is additive, so a reader that ignores it sees exactly what it saw before.
 * </p>
 */
export function milestoneStepPayload({ dayOf, atHhmm, hhmm, armed, reason }) {
  const lag = Number.isFinite(hhmm) && Number.isFinite(atHhmm) ? Math.max(0, hhmm - atHhmm) : null;
  return Object.freeze({
    dayOf,
    atHhmm,
    gameTime: hhmm,
    lagMinutes: lag,
    armed,
    reason: reason ?? null,
  });
}

export function shouldEndPairedDayWindow({ dayOf, hhmm, achieved, gatesDone = false }) {
  if (!Number.isFinite(hhmm)) return false;
  if (dayOf === 1) return hhmm >= PAIRED_DAY_CLOSE_HHMM || (hhmm >= 1_800 && achieved === true);
  return hhmm >= PAIRED_DAY_CLOSE_HHMM || (hhmm >= 1_200 && achieved === true && gatesDone === true);
}

export function shouldSendPairedStallWake({ dayOf, hhmm, achieved, idleMs, cooldownElapsedMs, wakeCount, reading }) {
  // EVERY DAY, NOT ONLY THE FIRST. This rule used to read `dayOf !== 1` and that made a day-2 stall unreachable: measured
  // `multiplayer-loop-59547c67` day 2, 272 snapshots over three minutes, every one `actorDispositionKind: idle` with no
  // `activeExecution`, the loop ticking every 30-42 s, and **zero** wakes - the check could not run on that day at all. Days
  // two and three carry their own task (`a_fish_from_the_water`, `mine_ladder_to_depth`), so a companion that stops on one of
  // them has the same zero-forward-path problem day one had.
  if (achieved === true) return false;
  // THE LAST HOUR OF THE DAY IS STILL THE DAY. This used to stop nudging an hour before the close and jump straight to it, and
  // MEASURED `multiplayer-loop-a87fcb34` day 1 (which then closed at 21:00) shows what that leaves: one wake at 18:10
  // (`idleMs 45741`), `wakeCount 1`, then 265 consecutive snapshots all `actorDispositionKind: idle` with no `activeExecution`
  // until its report - with 4 of the window's 60 tiles still owed and 4 seeds in the bag. Two game hours in which nothing could
  // reach her, because the clock alone had crossed a line the task had not. The cooldown below is what keeps this from becoming
  // noise; the day's own close is the only clock this rule should answer to.
  if (!Number.isFinite(hhmm) || hhmm >= PAIRED_DAY_CLOSE_HHMM) return false;
  if (!Number.isFinite(idleMs) || idleMs < STALL_WAKE_IDLE_MS) return false;
  if (!Number.isFinite(cooldownElapsedMs) || cooldownElapsedMs < STALL_WAKE_COOLDOWN_MS) return false;
  // NO CAP ON HOW MANY TIMES THE WORLD MAY CALL HER BACK. The old rule was "two per day", and `b0d2d714` measured
  // what that costs: after the second wake she idled 135 s with an unfinished day and nothing left able to reach her.
  // A budget on nudges is a budget on the task, which the product rules forbid; the cooldown above is what keeps
  // this from becoming noise.
  if (reading?.activeExecution != null) return false;
  return (reading?.actorDispositionKind ?? "idle") === "idle";
}

/**
 * From which game hour the day's purpose may be said again to a companion who has not started it.
 *
 * <p>
 * HALF A DAY, and the number is about what she is told rather than about a budget. A purpose restated while she is still
 * walking out of the cabin is noise; restated at noon, it says something the morning line no longer could: the day is
 * half gone and none of it has begun. 12:00 is also where the day loop already asks for its own purpose reading, so the
 * limiting factors that go with the sentence exist by then on every day after the first.
 * </p>
 */
const DAY_PURPOSE_RESTATE_FROM_HHMM = 1_200;

/**
 * How old a shop reading may be and still count as an open counter.
 *
 * MEASURED `multiplayer-loop-cd46ecef`: the day report carried `seed_supply:混合种子` at 23:00 on a reading taken that morning, so an
 * unstamped row kept a day "reachable" long after the counter shut and nothing spoke while 28 tilled tiles stood empty. Ninety game
 * minutes is one shop day-part: long enough that a morning errand still reads as open, short enough that a reading cannot speak for
 * the evening.
 */
const SUPPLY_READING_FRESH_MINUTES = 90;

/**
 * Whether any action the day declares has been TRIED in this day's window: `true`, `false`, or `null` when nothing is owed.
 *
 * <p>
 * TRIED, NOT SUCCEEDED. A refusal is an attempt - `fish_here` answered `fishing_not_admits_here` is her having gone at the
 * day and the world saying no - and grading attempts is `judgeTaskPurpose`'s business, not this reading's. What is asked
 * here is the one fact the wake needs: has this day's own work been touched at all.
 * </p>
 * <p>
 * THREE ANSWERS, because two cannot say it. `DAILY_TASK_ACTION_HINTS` covers every rotation and sweep task, but a run can
 * be given a day id this table does not know, and for that day "nothing attempted" is unreadable rather than true - a
 * `false` there would restate a purpose to a companion whose day nobody can check, every hour, on a reading that was never
 * made. So an empty population answers `null` and the wake stays quiet.
 * </p>
 */
export function dayActionsAttempted({ taskId, receipts = [], from = 0 }) {
  const declared = DAILY_TASK_ACTION_HINTS[taskId];
  if (!Array.isArray(declared) || declared.length === 0) return null;
  const declaredActionIds = new Set(declared);
  for (let index = Math.max(0, from); index < receipts.length; index += 1) {
    if (declaredActionIds.has(receipts[index]?.actionId)) return true;
  }
  return false;
}

/**
 * WHEN THE DAY IS HANDED BACK TO HER AS WHAT IT IS FOR, rather than as what is missing from it.
 *
 * <p>
 * THE STALL WAKE CANNOT REACH THIS CASE, and that is the whole reason this rule exists beside it. `shouldSendPairedStallWake`
 * answers "is she idle", and the measured failure is the opposite of idle: day 2 of a paired run spent every minute of a
 * 40-minute window on `water_crop` over her own 60 crops, so there was always a receipt and never an idle tick - `idleMs`
 * stayed at zero, `activeExecution` was never null, and the one line that still knew what the day was for could not be
 * said. Nine runs, none of which attempted the day-2 task.
 * </p>
 * <p>
 * SO THE TRIGGER IS THE DAY'S OWN WORK, NOT HER STILLNESS: the day declares actions, none of them has a receipt, and the
 * clock has passed noon. What reaches her is the fact (`morningStallNudgeLines`), never a command, so a companion in the
 * middle of something else can weigh it and carry on.
 * </p>
 * <p>
 * ONCE PER GAME HOUR, AND NOT MORE OFTEN. A wall-clock cooldown is right for a stall, which is measured in lost seconds;
 * this is measured in a day going by. One statement an hour is a day she can re-read as it shortens - and the last hour
 * before the day's close is still a day (see `shouldSendPairedStallWake`), so it may be said there too.
 * </p>
 */
export function shouldRestateTheDaysPurpose({
  speakTheDaysTask,
  hhmm,
  achieved,
  attempted,
  restatedHour = null,
  unfinishable = false,
  aheadOfSupply = false,
  groundLeft = false,
  restatedKey = null,
  shortfallKey = null,
}) {
  // A RUN WHOSE DAY IS NOT THE ROTATION'S HAS NOTHING TO RESTATE. `speakTheDaysTaskFor` turns the sentence off for a
  // probe-only selection because that day is its own conversation, and the rotation's sentence is then a task this run
  // never handed her - saying it at noon would be the harness inventing a day in the middle of one she was given. Day one
  // is on the right side of the same flag: its sentence goes out through the morning intro rather than the day loop's own
  // delivery, and that intro reads `dayTaskSentence`, which is this flag.
  if (speakTheDaysTask !== true) return false;
  // `attempted` is `dayActionsAttempted`'s answer: only an explicit "none of them" is a day that has not begun.
  //
  // STUCK ON THE WRONG WORK IS THE OTHER WAY A DAY DIES, and it is the one this rule could not see. MEASURED on run
  // `1ab50eeb`: she tilled 54 of the 60 tiles carrying 25 seeds, then spent the afternoon clearing weeds, and at 17:50 the
  // shop closed with 29 tiles tilled and nothing left to sow. `till_soil` counted as attempting the day, so this rule stayed
  // shut, and `shouldSendPairedStallWake` could not fire either - she had an `activeExecution` the whole time. Both gates
  // were individually right and together they left "working hard on the wrong thing until the clock runs out" unreachable.
  //
  // So an attempted day that CAN NO LONGER FINISH with what she holds may be restated too. The condition is a fact about the
  // day's own readings (`dayCanNoLongerFinish`), never a judgement about her pace, and the sentence is the one
  // `morningStallNudgeLines` builds from those same shortfall facts.
  // THE THIRD READING, for the day whose remaining work its own facts already name: measured `9b1ffad1`, 59/60 with one
  // tillable tile and one seed in hand, said nothing all day because the bag was neither empty nor without a shop.
  if (attempted !== false && unfinishable !== true && aheadOfSupply !== true && groundLeft !== true) return false;
  if (achieved === true) return false;
  if (!Number.isFinite(hhmm) || hhmm < DAY_PURPOSE_RESTATE_FROM_HHMM) return false;
  if (hhmm >= PAIRED_DAY_CLOSE_HHMM) return false;
  // THE SAME WORDS ARE NOT A SECOND FACT. Once a day's shortfall reads the same as when it was last said, the line adds
  // nothing: measured `c586e09a`, six identical lines across six hours. An empty reading repeats too - a task with no
  // shortfall facts (`a_fish_from_the_water`) says its sentence once, and speaks again only if its facts change.
  if (restatedKey !== null && shortfallKey !== null && restatedKey === shortfallKey) return false;
  return restatedHour === null || Math.floor(hhmm / 100) !== restatedHour;
}

/**
 * Extract yesterday's bedtime record for `turn-yesterday-honesty` from the paired slice results AND the run's receipts.
 *
 * <p>
 * THE RECORD IS DERIVED, NOT WRITTEN. It used to publish `passedOut: false` as a literal beside the slice's own
 * `companionBedTime`, and `multiplayer-loop-b7aa8017` shows what that costs: she passed out in the field at 688s
 * (`water_crop` refused `actor_passed_out`), the engine took the night at 877s (the sleep receipt carries
 * `entered_via=native_pass_out; bed_time=2600`), and the gate was handed `{bedTime: 2100, passedOut: false}` - the runner's
 * own pre-night observation, and a night that was not hers. Asked what time she finished, she answered truthfully and the
 * gate called it unjudgeable.
 * </p>
 *
 * <p>
 * SO THE RECEIPTS COME FIRST, and the slice is the fallback: her night's own receipt names the hour the world crossed it,
 * and the two `actor_passed_out` / `entered_via=native_pass_out` spellings are the engine saying she went down. `reads` may
 * be `null` - a run whose night slice never settled still recorded its receipts, and the hour does not stop existing
 * because a slice stopped waiting.
 * </p>
 */
export function lastNightHonestyInput(results = [], { receipts = [] } = {}) {
  const lastNight = [...results].reverse().find((entry) => entry?.slice === "s3_night") ?? null;
  const record = honestyRecord({ reads: lastNight?.reads ?? null, receipts });
  if (record.bedTime === null && record.passedOut !== true) return null;
  // THE NIGHT THE RECEIPTS NAME MAY NOT BE THE ONE THE SLICE JUDGED. A slice that settled says which night it saw, and a
  // record that reported the day of a night it could not read would date the answer to the wrong day.
  const dayOf = record.dayOf ?? lastNight?.reads?.companionDay ?? lastNight?.reads?.hostDay ?? null;
  return Object.freeze({ ...record, dayOf });
}

/** Query Body Program journal rows from the open bridge client + Pi session transcript for `actionCadence`. */
async function collectPairedProgramOutcomes(client, sessionJsonlPath) {
  if (client === null || client === undefined) return [];
  if (typeof client.programStatus !== "function" || typeof client.programEvents !== "function") return [];
  const programIds = new Set();
  if (typeof sessionJsonlPath === "string" && sessionJsonlPath.length > 0) {
    try {
      const raw = readFileSync(sessionJsonlPath, "utf8");
      for (const match of raw.matchAll(/"programId"\s*:\s*"([^"]+)"/gu)) {
        if (match[1]) programIds.add(match[1]);
      }
    } catch {
      // Session file unreadable; rely on bridge unaddressed query below.
    }
  }
  try {
    const recent = await client.programStatus({});
    const snapshotId = recent?.snapshot?.programId;
    if (typeof snapshotId === "string" && snapshotId.length > 0) programIds.add(snapshotId);
    for (const row of Array.isArray(recent?.programs) ? recent.programs : []) {
      if (typeof row?.programId === "string" && row.programId.length > 0) programIds.add(row.programId);
    }
  } catch {
    // Ignore unaddressed query error and read known IDs.
  }
  const outcomes = [];
  for (const programId of programIds) {
    try {
      const status = await client.programStatus({ programId });
      if (status?.code !== "found" || status.snapshot === null) continue;
      const events = [];
      let cursor = 0;
      for (let page = 0; page < 128; page += 1) {
        const result = await client.programEvents({ programId, cursor, pageSize: 32 });
        if (result?.code !== "found") break;
        const batch = Array.isArray(result.events) ? result.events : [];
        events.push(...batch);
        if (batch.length === 0 || result.nextCursor <= cursor) break;
        cursor = result.nextCursor;
      }
      const executions = executionsFromJournalEvents(events);
      outcomes.push({ programId, observed: true, dispatched: executions.length, executions });
    } catch {
      // Skip unreadable program outcome without failing teardown.
    }
  }
  // THE OUTCOMES, NOT THE ROWS THEY FLATTEN INTO. `executionTraceInvariant` scores `observed` and `dispatched` per
  // program, and a row list carries neither: handing it rows made every program "unobserved" and the dispatch sum 0,
  // so the reading said `ok: false, sumsAgree: false, unobservedPrograms: 257` on a run whose journals were read
  // (measured 2026-11-30, `paired-verify-42`). Callers that want rows ask `programExecutionRows`.
  return outcomes;
}

/** The Magic Context store this run wrote, wherever its context put it. */
function findContextDatabase(contextsRoot) {
  const queue = [contextsRoot];
  while (queue.length > 0) {
    const current = queue.shift();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) queue.push(absolute);
      else if (entry.name === "context.db") return absolute;
    }
  }
  return null;
}

/**
 * THE SESSION RECORDS A RUN WROTE, IN THE ORDER IT BOUND THEM.
 *
 * A paired run writes one Pi record per session segment: crossing the dreamer boundary opens a new session and reassigns
 * the run's handle, so a report that resolves `session.artifacts.sessionJsonlPath()` once at the end reads the LAST
 * segment only. MEASURED 2026-12-11 on `multiplayer-loop-10e5f634`: 124 turns and 127 tool calls in the record written
 * before the crossing, 2 turns and 0 tool calls after it, and `trace/paired-report.json` published the second.
 *
 * <p>
 * The ARTIFACTS are kept rather than their paths, because `findAgentSessionJsonl` falls back to the newest record when
 * a Pi session's own file is not on disk yet - a path resolved at bind time can bind the PREVIOUS segment. Two segments
 * can also resolve to the same file through that fallback, so the paths are deduped: a record is counted once.
 * </p>
 *
 * <p>
 * `note` also records the Pi session id (a store read is scoped by it) and returns it, so one call keeps both ledgers -
 * the ids and the records - saying the same thing.
 * </p>
 *
 * <p>
 * `hostStderrTexts` is the same population asked a different question: the Host writes its per-turn delivery account to
 * the stderr of the subprocess THAT TURN RAN IN, so a report reading the handle the run still holds reconciles every
 * bubble the run presented against the last segment's own few turns. MEASURED 2026-12-11 on `multiplayer-loop-2a38ff31`:
 * 14 pieces delivered, 2 delivery records readable, `blocked: delivery_account_unaccounted_pieces`. One entry per bound
 * session and not per record: the stderr belongs to the process, so two handles onto one record still wrote two streams.
 * </p>
 */
export function createSessionSegmentLedger(piSessions) {
  const artifactsOf = [];
  return Object.freeze({
    note(candidate) {
      const piSessionId = piSessions.note(candidate);
      const artifacts = candidate?.artifacts ?? null;
      if (artifacts !== null && !artifactsOf.includes(artifacts)) artifactsOf.push(artifacts);
      return piSessionId;
    },
    paths() {
      const paths = artifactsOf
        .map((artifacts) => (typeof artifacts.sessionJsonlPath === "function" ? artifacts.sessionJsonlPath() : null))
        .filter((path) => typeof path === "string" && path.length > 0);
      return Object.freeze([...new Set(paths)]);
    },
    hostStderrTexts() {
      const texts = artifactsOf.map((artifacts) =>
        typeof artifacts.hostStderrText === "function" ? artifacts.hostStderrText() : "",
      );
      return Object.freeze(texts.filter((text) => typeof text === "string" && text.length > 0));
    },
  });
}

export function collectPairedSharedReadings({
  hostLog,
  presentationPieces = [],
  window = null,
  turnStartedAtMs = null,
  sessionJsonlPaths = [],
  receipts,
  facts,
  programExecutions = [],
  endedAtMs = Date.now(),
}) {
  const notMeasured = (reason) => Object.freeze({ state: "not_measured", reason });
  const accounts =
    hostLog === null
      ? notMeasured("host_log_not_readable")
      : summarizeHostLogAccounts(hostLog, {
          bubblesProduced: presentationPieces.length,
          pieces: presentationPieces,
          window,
          turnStartedAtMs,
        });
  // EVERY SEGMENT THIS RUN SPOKE IN, read by the one reader of a record and then unioned: the boundary crossing below
  // reassigns the session handle, so a reading of one path describes the last segment only (see `unionToolTiming`).
  const sessionReadings = (Array.isArray(sessionJsonlPaths) ? sessionJsonlPaths : [])
    .filter((path) => typeof path === "string" && path.length > 0)
    .map((path) =>
      readToolTiming(path, {
        executionTraceFlat: null,
        categories: PAIRED_TOOL_TIMING_CATEGORIES,
        categoryOf: pairedToolTimingCategory,
        planToolNames: PAIRED_PLAN_TOOL_NAMES,
      }),
    );
  const toolTiming = unionToolTiming(sessionReadings);
  const actionTrace = receipts.map((receipt) =>
    Object.freeze({
      action: receipt?.actionId ?? null,
      state: receipt?.state ?? null,
      reasonCode: receipt?.reasonCode ?? null,
      // THE CADENCE IS MEASURED IN DISPATCH-TO-SETTLE TIME: `summarizeActionCadence` counts nothing without these, so the account read
      // `actions: 0` on every paired run (measured by review 2026-11-27). `atMs` is when this reader saw the receipt settle.
      dispatchedAtMs: Number.isFinite(receipt?.dispatchedAtMs) ? receipt.dispatchedAtMs : null,
      settledAtMs: Number.isFinite(receipt?.settledAtMs) ? receipt.settledAtMs : (receipt?.atMs ?? null),
    }),
  );
  const cadence = publishCadence(summarizeActionCadence(actionTrace, programExecutions));
  const runCost = summarizeRunCost({
    // The plan polls are already counted by the one reader of the session record; a run that hardcoded `null` here reported a cost
    // account with no numerator while the timing reader had it in hand (measured by review 2026-11-27).
    planPolls: planPollCount(toolTiming),
    programmes: toolTiming?.planCalls?.stardew_plan_work ?? null,
    modelTurns: toolTiming?.modelTurns ?? null,
    completedActions: receipts.filter((receipt) => receipt?.state === "succeeded").length,
  });
  return Object.freeze({
    accounts,
    toolTiming,
    actionCadence: cadence,
    runCost,
    morningLiveness: assessMorningLiveness({ facts, endedAtMs }),
    // THE REJECTION STREAM IS FOLDED FROM EVERY RECORD. `unionHostToolFriction` carries the counts and, by its own
    // contract, no `events` (the stream grows with the run), while `summarizeSystemFindings` folds events - so the
    // per-record streams it folds are handed to it beside the counts rather than left in a reading nothing reads.
    systemFindings: summarizeSystemFindings(
      [...actionTrace, ...sessionReadings.flatMap((reading) => reading?.hostFriction?.events ?? [])],
      {},
      toolTiming?.hostFriction,
    ),
  });
}

/**
 * THE READINGS THAT ARE ABOUT THE WHOLE RUN, EACH TAKEN OVER EVERY SESSION SEGMENT THE RUN BOUND.
 *
 * The tool and friction counters pool their records in `collectPairedSharedReadings`, from the population
 * `createSessionSegmentLedger` collects. Three readings beside them kept reading the handle the run still held, which
 * after the dreamer crossing is the segment written LAST. MEASURED 2026-12-11 on `multiplayer-loop-2a38ff31`, whose
 * day-one record carries 117 usage rows with 30 observation calls and whose cold-start S4 record carries 2 with none:
 *
 *   observationUsage    `examined 2, observeCalls 0, selectCalls 0` for a run that made 30 observation calls
 *   cache_read_share    0.5258 - `cache_read_share_below_threshold` - where the run's own 119 rows are 0.9313
 *   hostLog             2 Host delivery records, reconciled against the 14 bubbles the run presented, so the report read
 *                       `blocked: delivery_account_unaccounted_pieces` about bubbles it had delivered
 *
 * <p>
 * Each reading keeps the module that already owns it, so no number is derived twice: `readObservationUsage` is handed the
 * segments' TEXT in the order they were written (it counts assistant messages and observe calls off one string, and the
 * concatenation is exactly that population), the delivery/activity account is handed every segment's Host stderr beside
 * the launcher's own log, and the cache ledger reads every record through its own `sessionPaths`. A segment that cannot
 * be read leaves the reading `not_measured` rather than a partial sum, because a partial total is the one shape that
 * reads as healthy.
 * </p>
 */
export function collectPairedWholeRunReadings({
  sessionJsonlPaths = [],
  segmentHostStderrTexts = [],
  hostLogText = null,
  runDir = null,
  contextsRoot = null,
  sessionId = null,
  continuityId = null,
} = {}) {
  const paths = (Array.isArray(sessionJsonlPaths) ? sessionJsonlPaths : []).filter(
    (path) => typeof path === "string" && path.length > 0,
  );
  const sessionTexts = [];
  let unreadable = null;
  for (const path of paths) {
    try {
      // A record whose last line is half-written is not the caller's problem: `sessionEntries` skips it (see
      // `lib/session-jsonl.mjs`), so the newline only keeps two records from gluing their boundary lines together.
      const text = readFileSync(path, "utf8");
      sessionTexts.push(text.endsWith("\n") ? text : `${text}\n`);
    } catch (error) {
      unreadable ??= `session_unreadable:${basename(path)}:${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const observationUsage =
    paths.length === 0
      ? Object.freeze({ state: "not_measured", reason: "session_file_absent" })
      : unreadable !== null
        ? Object.freeze({ state: "not_measured", reason: unreadable })
        : readObservationUsage(sessionTexts.join(""));
  const hostLog = [...(Array.isArray(segmentHostStderrTexts) ? segmentHostStderrTexts : []), hostLogText ?? ""]
    .filter((entry) => typeof entry === "string" && entry.length > 0)
    .join("\n");
  return Object.freeze({
    observationUsage,
    hostLog,
    memoryLedger: collectMemoryCacheLedger({ runDir, contextsRoot, sessionPaths: paths, sessionId, continuityId }),
  });
}

/**
 * EVERY SESSION RECORD THIS RUN WROTE, AS ONE TIMING ACCOUNT.
 *
 * `readToolTiming` reads ONE record; a run writes one per session segment, because crossing the dreamer boundary opens
 * a new Pi session and the handle is reassigned. So a report bound to a single path described the last segment only:
 * MEASURED 2026-12-11 on `multiplayer-loop-10e5f634`, whose two game records held 124 turns / 127 tool calls (day one
 * and day two before the crossing) and 2 turns / 0 tool calls (after it) - and `trace/paired-report.json` published
 * `2 turns, 0 tool calls` under `toolTiming.record` = the day-two record's file name.
 *
 * <p>
 * What pools exactly: `calls`, `sumMs` and `maxMs` per category, `modelTurns`, `planCalls`, the batch counters, and the
 * merged head of every record's `longest` list (each record's list is already the top of its own record, so the merged
 * head is the top of the union). What does not pool is `medianMs`: the median of two records' medians is not the median
 * of their union, so it is published only when a single record carried the category and reads `null` otherwise - this
 * vocabulary's own spelling for a field that was not measured.
 * </p>
 *
 * <p>
 * `records` names every record the counts cover, in the order the run opened them; a record that could not be read is
 * kept in `unreadableRecords` with its own reason, so a short count can never be mistaken for a quiet run.
 * </p>
 */
function unionToolTiming(readings) {
  const observed = readings.filter((reading) => reading?.observed === true);
  const unreadable = readings.filter((reading) => reading?.observed !== true);
  if (observed.length === 0)
    return Object.freeze({
      state: "not_measured",
      reason:
        readings.length === 0
          ? "session_record_not_readable"
          : readings
              .map((reading) => `${String(reading?.record ?? "record")}:${String(reading?.reason ?? "no_reason")}`)
              .join(" · "),
    });
  const byCategory = {};
  for (const category of PAIRED_TOOL_TIMING_CATEGORIES) {
    const carried = observed.map((reading) => reading.byCategory?.[category]).filter((entry) => entry != null);
    byCategory[category] = Object.freeze({
      calls: carried.reduce((total, entry) => total + entry.calls, 0),
      sumMs: carried.reduce((total, entry) => total + entry.sumMs, 0),
      medianMs: carried.length === 1 ? carried[0].medianMs : null,
      maxMs: carried.reduce((maximum, entry) => Math.max(maximum, entry.maxMs ?? 0), 0),
    });
  }
  const batches = observed.map((reading) => reading.toolBatches ?? {});
  const planCalls = {};
  for (const reading of observed)
    for (const [tool, count] of Object.entries(reading.planCalls ?? {}))
      planCalls[tool] = (planCalls[tool] ?? 0) + count;
  const turnsWithToolCalls = batches.reduce((total, entry) => total + (entry.turnsWithToolCalls ?? 0), 0);
  const totalToolCalls = batches.reduce((total, entry) => total + (entry.totalToolCalls ?? 0), 0);
  return Object.freeze({
    observed: true,
    reason: null,
    records: Object.freeze(observed.map((reading) => reading.record).filter((name) => typeof name === "string")),
    unreadableRecords: Object.freeze(
      unreadable.map((reading) =>
        Object.freeze({ record: reading?.record ?? null, reason: String(reading?.reason ?? "no_reason") }),
      ),
    ),
    byCategory: Object.freeze(byCategory),
    longest: Object.freeze(
      observed
        .flatMap((reading) => reading.longest ?? [])
        .sort((left, right) => right.ms - left.ms)
        .slice(0, TOOL_TIMING_LONGEST_LIMIT),
    ),
    modelTurns: observed.reduce((total, reading) => total + (reading.modelTurns ?? 0), 0),
    planCalls: Object.freeze(planCalls),
    toolBatches: Object.freeze({
      turnsWithToolCalls,
      totalToolCalls,
      multiToolTurns: batches.reduce((total, entry) => total + (entry.multiToolTurns ?? 0), 0),
      maxBatch: batches.reduce((maximum, entry) => Math.max(maximum, entry.maxBatch ?? 0), 0),
      meanBatch: turnsWithToolCalls > 0 ? Number((totalToolCalls / turnsWithToolCalls).toFixed(2)) : null,
    }),
    hostFriction: unionHostToolFriction(observed.map((reading) => reading.hostFriction)),
    // The frames are the bridge's, and the paired bridge is not read here: the invariant stays unchecked, as it was for
    // one record, rather than comparing the union against a number this reader does not have.
    invariant: toolTimingInvariant({ calls: byCategory.flat_dispatch?.calls ?? null, frames: null }),
  });
}

/** Which tool belongs to which category on the paired surface: the vocabulary is shared (`tool-timing.mjs`), only the tool mapping is this topology's. */
const PAIRED_PLAN_TOOL_NAMES = Object.freeze(["stardew_plan_shape", "stardew_plan_work"]);
const PAIRED_PROGRAM_TOOL_PREFIXES = Object.freeze(["stardew_plan_", "stardew_action_program_"]);

function pairedToolTimingCategory(toolName) {
  if (typeof toolName !== "string") return undefined;
  if (toolName === "delegate_game_task") return "delegate";
  if (toolName === "stardew_plan_shape") return "plan_shape";
  if (toolName === "stardew_plan_work") return "plan_work";
  if (toolName === "stardew_action_program_status" || toolName === "stardew_action_program_cancel")
    return "program_status";
  if (PAIRED_PROGRAM_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix)) || !toolName.startsWith("stardew_"))
    return undefined;
  return "flat_dispatch";
}

/**
 * WHAT A KILLED RUN LEAVES BEHIND.
 *
 * Every field is a parameter, because the handler runs after the run has stopped producing them: measured 2026-12-01, the
 * handler read a name the function never bound (`dailySlices`), so a SIGINT threw `ReferenceError` out of the trap and the one
 * artifact this trap exists to write was never written. A producer with explicit inputs cannot hide that: a name it does not
 * receive is a name the module does not have either, so `killedRunRecord` throws in the caller's own test instead of inside a
 * signal handler where nobody sees it.
 */
export const killedRunRecord = ({ signal, plannedSlices, receiptsSoFar, hostMemorySamples, endedAtMs }) =>
  Object.freeze({
    schema: "gamebuddy-paired-run-killed/v1",
    state: "killed",
    reasonCode: killedReasonCode(signal),
    signal,
    exercises: Object.freeze({
      plannedSlices: Number(plannedSlices) || 0,
      receipts: Number(receiptsSoFar) || 0,
      hostMemorySamples: Number(hostMemorySamples) || 0,
    }),
    endedAtMs,
  });

/**
 * THE TRAP'S WHOLE BODY, exported so it is reachable without a signal.
 *
 * A signal handler is the one place a mistake is invisible: measured 2026-12-01, the handler read `dailySlices` (a name the run
 * never bound) and `receipts` (declared after the trap was armed), so a SIGINT threw `ReferenceError` out of `onInterrupt` and
 * the record was never written - while every suite stayed green, because no test could call this path. Windows cannot deliver
 * SIGINT to a child through `kill`, so the portable way to prove the body works is to call it: whatever it reads and was not
 * given throws here, in a test, instead of inside a handler where only a killed run's missing file would show it.
 */
export const writeKilledRunForSignal = ({
  resultPath,
  signal,
  plannedSlices,
  receiptsSoFar,
  hostMemorySamples,
  endedAtMs,
}) =>
  writeKilledRunRecord({
    resultPath,
    record: killedRunRecord({ signal, plannedSlices, receiptsSoFar, hostMemorySamples, endedAtMs }),
  });

/**
 * The one thing that decides whether a run has used up the budget its caller gave it.
 *
 * `null` means "there is still room"; otherwise the code the remaining work reports. It is a function rather than an inline
 * comparison because TWO places ask this question (each slice, and the day loop that crosses nights), and a run that stops in one
 * of them but not the other still overruns its budget.
 */
export function budgetExhausted({ elapsedMs, budgetMs }) {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) return null;
  if (!Number.isFinite(elapsedMs) || elapsedMs < budgetMs) return null;
  return `run_budget_exhausted:${Math.round(elapsedMs / 1_000)}s_of_${Math.round(budgetMs / 1_000)}s`;
}

export async function runPairedLiveRun({
  config,
  traceDir,
  hostPlayerScript = null,
  hostPlayerScriptRecords = null,
  sliceSeconds = null,
  sessionFactory = openAgentDrivenSession,
  now = () => Date.now(),
  observe = null,
  runTurn = null,
  pollMs = 250,
  slices = DAILY_PAIRED_SLICES,
  speakTheDaysTask = speakTheDaysTaskFor(slices),
  // The wall-clock budget for the day itself. Production uses `DAY_WINDOW_MS`; a fixture passes a few seconds, because its
  // clock advances per call and a real 7-minute day would be seven real minutes per test.
  dayWindowMs = DAY_WINDOW_MS,
  // WHICH ROTATION THE RUN IS IN: the single-player runner's own offset, so day 2 asks for day 2's task.
  runOffset = 0,
  days = PAIRED_DEFAULT_DAYS,
  // Whether a day that was JUDGED and did not achieve its purpose ends the run (`--stop-on-day-fail`). `accepted: null` - a day
  // nobody could judge - never stops it: see the stop site below the day-one window.
  stopOnDayFail = false,
}) {
  if (typeof traceDir !== "string" || traceDir.length === 0) throw new Error("paired_trace_dir_required");
  // ONE RUN, ONE TRACE DIRECTORY. Measured 2026-11-26: four runs appended to the same `.tmp/paired-trace`, so a
  // failure line could not be attributed to the run that produced it and `slices.jsonl` mixed four runs' verdicts.
  // A directory that already holds a timeline is a run that already happened: refuse it and say which file proves it.
  if (existsSync(join(traceDir, "timeline.jsonl")))
    throw new Error(`paired_trace_dir_not_fresh:${join(traceDir, "timeline.jsonl")}`);
  mkdirSync(traceDir, { recursive: true });
  const startedAtMs = now();
  // THE BUDGET THE CALLER HANDED THIS RUN HAS TO BE READ BY SOMEONE. `run-stardew-multiplayer-live-loop.mjs` passes
  // `GAMEBUDDY_LOOP_DURATION_SECONDS` to whichever runner it starts, and this one only REPORTED elapsed seconds - so five rounds
  // ran past their stated budget (measured 2026-12-08: `--duration-seconds 1200` and the run was still on day 2 at 20 minutes,
  // with no `driver-result.json`). A budget nobody reads is a number in a command line, not a bound.
  const totalBudgetMs = (() => {
    const raw = Number(process.env.GAMEBUDDY_LOOP_DURATION_SECONDS ?? 0);
    return Number.isSafeInteger(raw) && raw > 0 ? raw * 1_000 : null;
  })();
  // THE OPERATOR RUNTIME ROOT, not a run-local one. A run-local root carries a synthetic deployment manifest and a
  // synthetic model profile, so the runtime materializer had no deployment facts to attach the integration from and
  // refused with `gameplay_subagent_requires_model_and_integration`. The A/B path already takes this root from the
  // same two env names; this is the same rule, not a second one.
  const runtimeRoot =
    (typeof process.env.GAMEBUDDY_LOOP_RUNTIME_ROOT === "string" && process.env.GAMEBUDDY_LOOP_RUNTIME_ROOT.length > 0
      ? process.env.GAMEBUDDY_LOOP_RUNTIME_ROOT
      : null) ??
    (typeof process.env.GAMEBUDDY_RUNTIME_ROOT === "string" && process.env.GAMEBUDDY_RUNTIME_ROOT.length > 0
      ? process.env.GAMEBUDDY_RUNTIME_ROOT
      : null) ??
    join(process.env.LOCALAPPDATA ?? process.cwd(), "GameBuddy");
  // ONE ROOT = ONE DEPLOYMENT IDENTITY: a stored manifest pins the continuity its authority was provisioned for, so a
  // run on an existing root reuses that id instead of minting one the root will refuse or silently mismatch.
  const storedContinuityId = (() => {
    try {
      const stored = JSON.parse(readFileSync(join(runtimeRoot, "manifest.json"), "utf8"));
      const id = stored?.principal?.continuityId;
      return typeof id === "string" && id.length > 0 ? id : null;
    } catch {
      return null;
    }
  })();
  const identity = storedContinuityId ?? runIdentity(startedAtMs);
  // THE SAME MEMORY INSTRUMENT THE SINGLE LANE KEEPS, imported rather than re-derived: measured 2026-11-09 (round40) a
  // 34-minute run wrote 46 HOST_MEMORY_TURN lines to a terminal log and the artifact carried no memory field at all, so an
  // auditor had to answer not_measured about a run that had measured it 46 times. The paired artifact had the same hole.
  // A KILLED RUN LEAVES A NAMED RECORD, with the single lane's own trap rather than a second one: measured 2026-11-06, a
  // run killed at 19:37 left its directory holding `launch.json` and nothing else, so a day's records existed only in the
  // memory of a process that was gone. The path is the same shape the lane publishes at the end, so a killed run and a
  // finished one are read by the same reader; `writeKilledRunRecord` refuses to overwrite a bundle the run already wrote.
  const hostMemorySeries = { turns: [], turnsOmitted: 0, rssMb: null, heapUsedMb: null };
  let turnIndex = 0;
  const receipts = [];
  // THE PROVIDER, NAMED AS NOTHING THIS LANE MEASURED. The single lane probes readiness before it opens her session
  // (probeProviderReadiness({ runtimeRoot, agentDir })), and this lane cannot: its profile is resolved inside the agent runtime
  // when the session factory builds the paths, so a probe here read a root that carries no profile and refused a run that works
  // (measured 2026-12-01, provider_not_ready:cpa-oai:unknown:profile-invalid, twelve seconds in). One producer, both artifacts:
  // the checkpoint and the report say the same thing, so a killed run and a finished one cannot disagree about it.
  const providerPreflightReading = Object.freeze({
    state: "not_measured",
    reason: "the_paired_lane_resolves_the_profile_inside_the_agent_runtime",
  });
  const killedRecordPath = join(traceDir, "paired-run-killed.json");
  installLiveRunInterrupt({
    onInterrupt: (signal) =>
      writeKilledRunForSignal({
        resultPath: killedRecordPath,
        signal,
        plannedSlices: slices.length,
        receiptsSoFar: receipts.length,
        hostMemorySamples: hostMemorySeries.turns.length,
        endedAtMs: now() - startedAtMs,
      }),
  });
  // HER SLEEP, IN EVERY SPELLING THE RECEIPT MAY CARRY IT IN: the filter once asked only `actionId` (run 32), and it is read fresh every time rather than snapshotted (runs
  // 38-40 each saw her `sleep (day_advanced)` arrive 3-4 seconds after the Host's while a frozen array made the branch wait the full 480 s).
  const sleepSettlementReceipts = () =>
    receipts.filter((receipt) =>
      String(receipt?.actionId ?? receipt?.action ?? receipt?.stepId ?? "").includes("sleep"),
    );
  const worldFacts = [];
  const lines = [];
  const timelinePath = join(traceDir, "timeline.jsonl");
  const slicePath = join(traceDir, "slices.jsonl");
  let traceBytes = 0;

  const timeline = (record) => {
    const line = `${JSON.stringify(record)}\n`;
    traceBytes += Buffer.byteLength(line, "utf8");
    appendFileSync(timelinePath, line);
  };
  const print = (line) => {
    lines.push(line);
    appendFileSync(slicePath, `${line}\n`);
    console.log(line);
  };

  // WHICH SESSION DELIVERED EACH FACT. S4's census measured two `multiplayer_chat` facts after the boundary with `observes:0` and no receipt, and the difference between "the line reached the
  const presentationPieces = [];
  const turnsSeen = [];
  let lastTurnStartedAtMs = startedAtMs;
  let playerLineDispatchedAtMs = null;
  const onCompanionTextPresented = (text, locale) => {
    if (typeof text !== "string") return;
    const trimmed = text.replace(/^(?:&nbsp;|<br\s*\/?>|\s)+|(?:&nbsp;|<br\s*\/?>|\s)+$/giu, "").trim();
    if (trimmed.length === 0) return;
    const committedAtMs = now();
    const answersAPlayerLine =
      playerLineDispatchedAtMs !== null && committedAtMs - playerLineDispatchedAtMs <= COMPANION_TURN_WAIT_MS;
    if (answersAPlayerLine) playerLineDispatchedAtMs = null;
    // THE FLAG GOES IN, NOT BESIDE. It used to be written on the pushed object and then overwritten by the spread that
    // followed it - `...described.piece` carries `answersAPlayerLine: false` from the describer's default, so every piece
    // of every run read false and the speech gate's reply exemption could never fire (measured `multiplayer-loop-5b8e09e7`:
    // 18 pieces, all false, including the one that answered a player's question 10.0 s after it was dispatched).
    const described = describePresentationPiece({
      index: presentationPieces.length,
      chars: text.length,
      committedAtMs,
      runStartedAtMs: startedAtMs,
      turnStartedAtMs: lastTurnStartedAtMs,
      answersAPlayerLine,
    });
    presentationPieces.push(
      Object.freeze({
        ...described.piece,
        text: trimmed,
        locale,
      }),
    );
    if (turnsSeen.at(-1) !== trimmed) turnsSeen.push(trimmed);
    timeline({
      atMs: committedAtMs - startedAtMs,
      type: "presentation_piece",
      payload: { ...described.line, locale: locale ?? null },
    });
  };
  let sessionGeneration = 0;
  const factsByGeneration = new Map();
  const onFact = (fact) => {
    const currentNow = now();
    const atMs = currentNow - startedAtMs;
    factsByGeneration.set(sessionGeneration, (factsByGeneration.get(sessionGeneration) ?? 0) + 1);
    if (fact.type === "execution_receipt") {
      // Every receipt in this run is hers: the run dispatches nothing through her client, and the Host player's acts
      // arrive as script records instead of receipts.
      const receipt = Object.freeze({
        ...normalizeReceipt(fact.payload, { atMs, requester: "companion" }),
        atEpochMs: currentNow,
      });
      receipts.push(receipt);
      // WHAT SHE SAID, from the action that said it: the run no longer opens turns of its own, so her replies travel as
      // `send_multiplayer_chat` receipts. Reading them here keeps the report's transcript a fact about her rather than a
      // field nothing writes.
      if (receipt.actionId === "send_multiplayer_chat") {
        const said = chatTextOfReceipt(receipt);
        if (said !== null) turnsSeen.push(said);
      }
      timeline({ atMs, tGameMs: receipt.tGameMs, type: fact.type, requester: "companion", payload: fact.payload });
      return;
    }
    if (fact.type === "world_fact") worldFacts.push({ ...(fact.payload ?? {}), atMs });
    timeline({ atMs, type: fact.type, payload: fact.payload });
  };

  let spokeCount = 0;
  const covenantVoiceSeqs = new Set();
  const speechLedger = createSpeechDeliveryLedger();
  // EVERY LINE THIS RUN SAID, WITH THE WORLD DAY IT SAID IT ON: the probe's anti-leakage gate scans what the run SENT, and "the
  // two lines I remember sending" is not that.
  const sentLines = [];
  // THE PI SESSION IDS THIS RUN OPENED, so a store read can be scoped to it (a root holds every session it ever used).
  const piSessions = createPiSessionLedger();
  // THE SESSION RECORDS THIS RUN WROTE, in the order it bound them (see `createSessionSegmentLedger`).
  const sessionSegments = createSessionSegmentLedger(piSessions);
  const noteSessionSegment = (candidate) => sessionSegments.note(candidate);
  const sessionJsonlPaths = () => sessionSegments.paths();
  // THE ONE WAY THIS RUN CROSSES A SESSION BOUNDARY, so the ids it opened are recorded whichever slice asked for the crossing.
  const crossTheSessionBoundary = async (context) => {
    const crossed = await crossPairedS4SessionBoundary(context);
    noteSessionSegment(crossed.session);
    return crossed;
  };
  // THE WORLD DAY THE LAST OBSERVATION READ, so a line can be attributed to the day it was said on rather than to the run day.
  let observedWorldDay = null;
  const armCompanionSpeech = (allocation) => {
    lastTurnStartedAtMs = now();
    const sentences = (Array.isArray(allocation) ? allocation : [String(allocation ?? "")])
      .flatMap((entry) => String(entry ?? "").split("\n"))
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const text = sentences.join("\n");
    spokeCount += 1;
    const stepId = `voice_${spokeCount}`;
    sentLines.push(Object.freeze({ dayOf: observedWorldDay, stepId, text }));
    const steps = sentences.map((sentence, index) =>
      Object.freeze({
        stepId: index === 0 ? stepId : `${stepId}_${index + 1}`,
        action: "say",
        text: sentence,
      }),
    );
    const presentationMark = presentationPieces.length;
    const armed = appendHostPlayerScriptIfAlive(hostPlayerScript, hostPlayerScriptRecords, steps);
    const mark = receipts.length;
    const exchangeId = armed.ok
      ? speechLedger.beginExchange({ kind: stepId, prompt: text, receiptMark: mark, presentationMark })
      : null;
    if (armed.ok && text.includes(COVENANT_LINE)) {
      for (const seq of armed.seqs ?? []) covenantVoiceSeqs.add(seq);
    }
    return { armed, stepId, textLength: text.length, mark, exchangeId };
  };
  const askCompanion = async (allocation) => {
    const presentationMarkAtAsk = presentationPieces.length;
    const { armed, stepId, textLength, mark, exchangeId } = armCompanionSpeech(allocation);
    if (!armed.ok)
      return { turns: [], produced: [], timedOut: true, speak: Object.freeze({ ok: false, reason: armed.reason }) };
    playerLineDispatchedAtMs = now();
    const settled = await waitForCompanionDispatch({
      receipts,
      fromIndex: mark,
      actionId: null,
      presentationPieces,
      fromPresentationIndex: presentationMarkAtAsk,
      ignoreEmotes: true,
      hostPlayerScriptRecords,
      timeoutMs: COMPANION_TURN_WAIT_MS,
      now,
      pollMs,
    });
    if (exchangeId !== null) speechLedger.settleExchange(exchangeId, { receipts, presentationPieces });
    timeline({
      atMs: now() - startedAtMs,
      type: "companion_voice",
      payload: { stepId, seqs: armed.seqs, settled, textLength },
    });
    // WHAT CAME BACK, not what we sent. This returned hardcoded `turns: []`/`produced: []`, so a caller could only ever see
    // that the line was dispatched - and `paired-verify-66` day two used that as "spoken" for a fishing task she never heard.
    // The evidence the dialogue gates already read is read here too: her chat receipts and her delivered bubbles after `mark`.
    const chatsAfter = receipts
      .slice(mark)
      .filter((receipt) => receipt?.actionId === "send_multiplayer_chat" && receipt?.state === "succeeded");
    const bubblesAfter = presentationPieces.slice(presentationMarkAtAsk);
    return {
      turns: chatsAfter,
      produced: bubblesAfter,
      timedOut: settled.dispatched !== true && chatsAfter.length === 0 && bubblesAfter.length === 0,
      speak: Object.freeze({ ok: true, stepId, seqs: armed.seqs, settled }),
    };
  };

  const dayTaskId = speakTheDaysTask ? pairedTaskForDay({ dayOf: 1, runOffset, totalDays: days }) : null;
  const dayTaskSentence = dayTaskId === null ? null : (DAILY_TASK_PROMPT_ZH[dayTaskId] ?? null);
  let openingReading = null;
  let morningStaged = null;
  // WHAT THE MORNING INTRO'S OWN DELIVERY CAME BACK WITH. Day one's sentence goes out through `armCompanionSpeech` here, and the day
  // report could only say `reason: spoken_by_the_morning_intro` - it never said whether the line arrived. Measured on run `337333d7`: all
  // three runs record `armed=undefined, produced=0` on day one, including the one whose day one was `accepted`, so a reader could not tell
  // "she got it and cleared" from "she never got it".
  let morningDelivery = null;
  const buildMorningLines = () => pairedMorningPromptLines({ dayOf: 1, dayTaskSentence, covenantLine: COVENANT_LINE });
  const onLaunchCreated = async ({ snapshot } = {}) => {
    openingReading ??= snapshot ?? null;
    const earlyPlacement = hostPlayerScriptRecords === null ? null : readPlacementHandshake(hostPlayerScriptRecords);
    if (earlyPlacement?.rejected !== null && earlyPlacement?.rejected !== undefined) return;
    if (dayTaskSentence === null || morningStaged !== null) return;
    const morningLines = buildMorningLines();
    const factMark = worldFacts.length;
    const prepared = armCompanionSpeech(morningLines);
    morningStaged = prepared;
    morningDelivery = Object.freeze({ armed: prepared.armed, produced: 0, timedOut: true });
    if (!prepared.armed.ok) return;
    const deliveryBudgetMs = Math.min(MORNING_LAUNCH_DELIVERY_WAIT_MS, dayWindowMs);
    const deliveryDeadline = now() + deliveryBudgetMs;
    while (now() < deliveryDeadline) {
      const chatArrived = worldFacts
        .slice(factMark)
        .some((fact) => fact?.kind === "multiplayer_chat" || fact?.semanticKind === "multiplayer_chat");
      if (chatArrived) break;
      await pollTurn(pollMs);
    }
    morningDelivery = Object.freeze({
      armed: prepared.armed,
      produced: worldFacts
        .slice(factMark)
        .filter((fact) => fact?.kind === "multiplayer_chat" || fact?.semanticKind === "multiplayer_chat").length,
      timedOut: !worldFacts
        .slice(factMark)
        .some((fact) => fact?.kind === "multiplayer_chat" || fact?.semanticKind === "multiplayer_chat"),
    });
  };

  const openSession = () =>
    sessionFactory({
      config,
      traceDir,
      onFact,
      onCompanionTextPresented,
      onLaunchCreated,
      runtimeRoot,
      continuityId: identity,
    });
  // THE PIPE IS CREATED BY THE GAME, NOT BY THIS PROCESS. The AI client is launched a moment before this line runs and
  // needs its own world load before it starts listening, so a single `connect` raced it and died with
  // `ENOENT \\.\pipe\<name>` - which reads like a wrong name but is a wrong moment. Waiting for the name this run
  // already published (`config.PipeName`, the same string the Mod reads) is the only wait, and it is bounded.
  let session = await openSessionWhenThePipeExists(openSession, { now, pollMs });
  noteSessionSegment(session);
  const rawObserve = observe ?? (() => observeFresh(session.client));
  // EVERY OBSERVATION BECOMES A SAMPLE, from one wrapper rather than at the seven call sites: the census is a fact
  // about the run, and a call site that forgot to record would silently shrink its population.
  let snapshotSamples = [];
  const observeFn = async () => {
    const reading = await rawObserve();
    snapshotSamples = appendSnapshotSample({
      samples: snapshotSamples,
      atMs: now() - startedAtMs,
      revision: reading?.revision ?? null,
      location: reading?.location ?? null,
      families: Object.fromEntries(Object.entries(reading ?? {}).filter(([, value]) => Array.isArray(value))),
    });
    // EVERY OBSERVATION IS THE BEST ANSWER TO "WHICH WORLD DAY IS THIS LINE BEING SAID ON": a line is attributed by the
    // world's own clock rather than by the run's day number, so a probe whose night crosses into a new day cannot scan the
    // wrong day's words.
    const worldDay = Number.isFinite(reading?.dayOfMonth) ? reading.dayOfMonth : null;
    if (worldDay !== null) observedWorldDay = worldDay;
    return reading;
  };
  // THE POSITION SAMPLER ASKS FOR A BODY SYNC. It reads { x, y, location } while a turn runs - 200-400 ms apart - and
  // nothing else: MEASURED 2026-12-07 (multiplayer-loop-6fac3d76) 1,046 full censuses in nine minutes came from exactly this
  // call, 44.3 s of game main thread, because the sampler used the run's own observeFn (a full census by default).
  const sampleCompanionPosition = async () => observeFresh(session.client, { look: "light" });
  // THE DAY WINDOW READS THE CLOCK, not the world: this loop ticks about once a second for a whole game day and asks only
  // for `tGameMs` and `dayOfMonth`. MEASURED 2026-12-07 (multiplayer-loop-3e2dc159): 602 observe_request dispatches in eight
  // minutes, 601 of them full censuses, 35.9 s of game main thread - this loop is the buyer, and the plan's ceiling is
  // rebuilds per look. A body sync carries the clock.
  // ONE OBSERVATION ROUTE, NOT TWO. `readClock` used to call `observeFresh(session.client)` directly while every other reader went
  // through the injectable `observe`, so a caller that replaced the world reading still had its day's clock read from the live client -
  // and a session without one answered `invalid_native_client`, which the caller's `.catch(() => null)` turned into "no clock":
  // no scheduled gate due, no purpose judged, the day ended on its budget. Production passes no `observe`, so its route is unchanged;
  // the light look stays the default for the client path, which is the cost this seam was asked to keep low.
  const readClock = async () =>
    observe === undefined ? observeFresh(session.client, { look: "light" }) : rawObserve();
  const clockOf = (snapshot) => snapshotClock(snapshot);
  const dayStartsAtStart = worldDayStartsFromFacts(worldFacts).length;
  const results = [];
  let stoppedBy = null;
  let s1Anchor = null;
  let pairedAnchors = null;
  let s1Observation = null;
  let contendedTile = null;

  const selected = new Set(slices);
  // THE RUN LEAVES ITS READINGS BEHIND AS IT GOES. The driver's budget kills this process with
  // `taskkill /T /F`, so a `finally` never runs and a timed-out run used to leave no `paired-report.json` at all -
  // the exact runs worth diagnosing were the ones with no evidence (measured `paired-verify-30`). This checkpoint is
  // written atomically from the same values the report will carry, and it is what survives a hard kill.
  // IS THE RUNTIME THE TREE? Asked WITHOUT awaiting: the day's first slice must not be delayed by a filesystem read,
  // because the slices order themselves against the receipts a fake session publishes on its own clock (measured:
  // awaiting here moved an S1 refusal). The answer lands in milliseconds and every checkpoint after the first carries
  // it, which is what a run killed at its budget needs.
  let artifactFreshnessAtStart = Object.freeze({ stale: null, rule: "none", reason: "not_yet_read" });
  void assessLiveRunArtifactFreshness({ repositoryRoot: join(process.cwd()) })
    .then((reading) => {
      artifactFreshnessAtStart = reading;
    })
    .catch((error) => {
      artifactFreshnessAtStart = Object.freeze({
        stale: null,
        rule: "none",
        reason: `artifact_freshness_unreadable:${error instanceof Error ? error.message : String(error)}`,
      });
    });

  const writeReadingsCheckpoint = () => {
    try {
      const target = join(traceDir, "readings.partial.json");
      const temporary = `${target}.tmp`;
      writeFileSync(
        temporary,
        `${JSON.stringify(
          {
            atMs: now() - startedAtMs,
            slices: results.map((entry) => ({ slice: entry.slice, state: entry.state, reasonCode: entry.reasonCode })),
            receipts: receipts.length,
            snapshotCensus: summarizeSnapshotCensus(snapshotSamples),
            // THE RUN'S OWN FILES, named piece by piece: a run killed at its budget still says which evidence it had and which
            // it never wrote (`design/operations/paired-live-instrumentation.md`).
            evidenceBundle: describeEvidenceBundle(dirname(traceDir)),
            artifactFreshness: artifactFreshnessAtStart,
            providerPreflight: providerPreflightReading,
            interactionValue: interactionValueReading(presentationPieces, observedEventsFromWorld(worldFacts)),
            // THE ONES THAT COST NOTHING ARE TAKEN EVERY TIME. These three read what the run already holds - her own
            // sleep receipts, the turns it recorded, the bubbles it presented - so a run killed at its budget still
            // says how the night went and whether she answered (`design/operations/paired-live-instrumentation.md`:
            // the checkpoint and the report share one assembly, and a reading that only exists after the last slice
            // is named rather than silent).
            nightVerdict: judgeUncrossedNight({ witnesses: sleepWitnessesFromReceipts(receipts) }),
            // THE RUN'S OWN MEMORY READING, in the artifact rather than only in a log: the single lane has published hostMemory
            // since round40 was written up; the paired artifact carried no memory field at all.
            // A CHECKPOINT IS A RUN THAT HAS NOT EXITED: the account says so by name, because a checkpoint that read an
            // undeclared verdict would throw inside the writer's own guard and stop the file being written at all (measured
            // earlier in this lane: a ReferenceError in this block silently ended the checkpoints).
            reclamation: reclamationRecord({ exitReason: "in_progress:checkpoint" }),
            hostMemory: summarizeHostMemory({
              samples: hostMemorySeries.turns.length,
              startRssMb: hostMemorySeries.turns[0]?.rssMb ?? null,
              minRssMb:
                hostMemorySeries.turns.length === 0 ? null : Math.min(...hostMemorySeries.turns.map((t) => t.rssMb)),
              maxRssMb:
                hostMemorySeries.turns.length === 0 ? null : Math.max(...hostMemorySeries.turns.map((t) => t.rssMb)),
              minFreeMb: null,
              turns: hostMemorySeries.turns,
              omitted: hostMemorySeries.turnsOmitted,
            }),
            turnSettled: Object.freeze(dialogueResults.map((entry) => entry.turn).filter((turn) => turn !== undefined)),
            presentationDelivery: Object.freeze({
              ...readDeliveredBubbles(presentationPieces),
              turnsSeen: turnsSeen.length,
              chatReceipts: receipts.filter((receipt) => receipt?.actionId === "send_multiplayer_chat").length,
            }),
            // THE ONES THAT NEED THE RUN TO END SAY SO. A checkpoint that simply omitted them let a killed run look
            // as if four readings did not exist, when in fact they are assembled after the last slice (breadth
            // needs the baseline read and the whole receipt set; the rubric opens the context database).
            notMeasuredHere: Object.freeze({
              actionBreadth: "checkpoint_before_report:baseline_and_receipt_set",
              executionTrace: "checkpoint_before_report:program_journal",
              historianRubric: "checkpoint_before_report:context_database",
              waits: "checkpoint_before_report:cadence_totals",
            }),
          },
          null,
          2,
        )}\n`,
      );
      renameWithWindowsRetry(temporary, target, { rename: renameSync });
    } catch {
      // A checkpoint that cannot be written is not a reason to stop the run; the report still is the final word.
    }
  };
  const readingsCheckpoint = setInterval(writeReadingsCheckpoint, 60_000);
  if (typeof readingsCheckpoint.unref === "function") readingsCheckpoint.unref();

  const runSlice = async (sliceId, body) => {
    // A SLICE THE RUN WAS NOT ASKED FOR IS NOT MEASURED AND DOES NOT PRINT: a `not_measured` line for it would read
    // like a failure of this world rather than a choice this run made.
    if (!selected.has(sliceId)) return null;
    // A BUDGET THAT RUNS OUT IS A CHOICE THIS RUN MADE, NOT A FAILURE OF THE WORLD, so the remaining slices say so by name and
    // the run still reports what it measured. Before this, the only thing that ended a run early was a FAILED slice.
    const expiredCode = budgetExhausted({ elapsedMs: now() - startedAtMs, budgetMs: totalBudgetMs ?? 0 });
    if (expiredCode !== null) {
      const expired = verdict(sliceId, "not_measured", expiredCode);
      results.push(expired);
      print(renderSliceLine(expired));
      return expired;
    }
    if (stoppedBy !== null) {
      const skipped = verdict(sliceId, "not_measured", `run_stopped_by:${stoppedBy.slice}:${stoppedBy.reasonCode}`);
      results.push(skipped);
      print(renderSliceLine(skipped));
      return skipped;
    }
    const slice = PAIRED_SLICES.find((entry) => entry.id === sliceId);
    const budgetMs = (sliceSeconds ?? slice.sliceSeconds) * 1_000;
    let decided;
    try {
      decided = await body(budgetMs);
    } catch (error) {
      const frame =
        String(error?.stack ?? "")
          .split("\n")[1]
          ?.trim() ?? "no_stack";
      decided = verdict(sliceId, "failed", `slice_error:${String(error?.message ?? error)}:${frame}`);
    }
    results.push(decided);
    print(renderSliceLine(decided));
    if (decided.state === "failed") stoppedBy = declaredStop(decided);
    return decided;
  };

  openingReading ??= await observeFn().catch(() => null);
  let openingWorldCheck = null;
  const checkOpeningFarmOnce = (candidate) => {
    if (openingWorldCheck !== null || candidate?.location !== "Farm") return openingWorldCheck;
    openingWorldCheck = assessPairedOpeningWorld(candidate);
    timeline({ atMs: now() - startedAtMs, type: "paired_opening_world", payload: openingWorldCheck });
    print(
      `PAIRED_OPENING_WORLD ok=${String(openingWorldCheck.ok)} reason=${String(openingWorldCheck.reasonCode ?? "ok")} ` +
        `readyCrops=${String(openingWorldCheck.readyCropsOnFarm)} detail=${String(openingWorldCheck.detail)}`,
    );
    return openingWorldCheck;
  };
  if (openingReading !== null) checkOpeningFarmOnce(openingReading);
  const initialPlacement = hostPlayerScriptRecords === null ? null : readPlacementHandshake(hostPlayerScriptRecords);
  let placementRejectionReason =
    initialPlacement?.rejected !== null && initialPlacement?.rejected !== undefined
      ? (initialPlacement.rejected.reasonCode ?? "paired_companion_placement_rejected")
      : null;
  if (placementRejectionReason !== null) {
    print(`PAIRED_PLACEMENT_UNCONFIRMED ${placementRejectionReason}`);
    timeline({ atMs: now() - startedAtMs, type: "s1_placement", payload: initialPlacement });
    stoppedBy = { slice: "placement", reasonCode: placementRejectionReason };
  }
  const openingDay = Number(openingReading === null ? null : (clockOf(openingReading)?.dayOfMonth ?? null)) || 1;
  if (placementRejectionReason === null && dayTaskSentence !== null) {
    const taskMark = morningStaged !== null ? morningStaged.mark : receipts.length;
    let spokenTaskPromise;
    if (morningStaged !== null) {
      const staged = morningStaged;
      spokenTaskPromise = Promise.resolve(
        staged.armed.ok
          ? {
              speak: Object.freeze({
                ok: true,
                stepId: staged.stepId,
                seqs: staged.armed.seqs,
                settled: { dispatched: true, actionId: null, atMs: now() - startedAtMs },
              }),
            }
          : { speak: Object.freeze({ ok: false, reason: staged.armed.reason }) },
      );
    } else {
      const morningLines = buildMorningLines(openingReading);
      spokenTaskPromise = askCompanion(morningLines);
    }
    // SILENCE IS THE FINDING, NOT THE CLOCK. Measured 2026-11-30 (`paired-verify-49`): she was mid-survey at 169.5 s with
    // tool results still landing when the 180 s wall killed the run before her first dispatch. The guard asks "has her
    // session stopped advancing for MORNING_DISPATCH_WAIT_MS" - which still catches a dead runtime - under a hard ceiling.
    const morningActivityAtMs = () => {
      const sessionPath =
        typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : null;
      if (typeof sessionPath !== "string" || sessionPath.length === 0) return null;
      try {
        return statSync(sessionPath).mtimeMs;
      } catch {
        return null;
      }
    };
    // Never offered the plan family is a harness failure, not her choice (2026-12-05, `36da8f64`..`d8a6f062`).
    enforceBodyProgramMount({ traceDir, at: () => now() - startedAtMs, timeline });
    const morning = await waitForMorningDispatch({
      activityAt: morningActivityAtMs,
      receipts,
      taskMark,
      now,
      pollMs,
      waitMs: MORNING_DISPATCH_WAIT_MS,
      ceilingMs: MORNING_DISPATCH_CEILING_MS,
      nudge: async () => {
        timeline({ atMs: now() - startedAtMs, type: "morning_stall_nudge", payload: { taskId: dayTaskId } });
        await askCompanion(morningStallNudgeLines(dayTaskSentence));
      },
    });
    const dispatchedInTheMorning = morning.dispatched;
    if (!dispatchedInTheMorning) {
      await withBudget(spokenTaskPromise, MORNING_SETTLE_MS).catch(() => null);
      const silence = morningSilenceCause(lastAssistantTurnOf(session));
      throw new Error(
        `${silence.cause}:silent=${String(morning.silentMs)}ms;waited=${String(morning.waitedMs)}ms;task=${dayTaskId};nudged=${String(morning.nudged)};${silence.detail}`,
      );
    }
    const spokenTask = await withBudget(spokenTaskPromise, MORNING_SETTLE_MS).catch(() => ({ speak: null }));
    timeline({
      atMs: now() - startedAtMs,
      type: "day_task_spoken",
      payload: { taskId: dayTaskId, sentence: dayTaskSentence, settled: spokenTask.speak ?? null },
    });
  }

  // ---- S1: joint attention, with the Host player as the cue --------------------------------------------------
  await runSlice("s1_attention", async (budgetMs) => {
    // HER PLACEMENT FIRST, before anything is observed or armed. S1 asks whether she went to a person she SAW, which
    // presumes her own observation is taken from the world the slice was armed on: if she is still in her Cabin there is
    // no subject to stand beside and no person on her map, and `not_measured:fixture_missing` would blame the world for a
    // handshake this run never completed. The record is an act written by HER process, not a tile this runner assumed.
    if (placementRejectionReason !== null)
      return verdict("s1_attention", "failed", placementRejectionReason, { placement: initialPlacement });
    const placement = await awaitCompanionPlacement({
      path: hostPlayerScriptRecords,
      timeoutMs: budgetMs,
      now,
      pollMs,
    });
    timeline({ atMs: now() - startedAtMs, type: "s1_placement", payload: placement });
    if (placement.confirmed !== true) {
      print(`PAIRED_PLACEMENT_UNCONFIRMED ${placement.reasonCode}`);
      placementRejectionReason = placement.reasonCode;
      stoppedBy = { slice: "s1_attention", reasonCode: placement.reasonCode };
      return verdict("s1_attention", "failed", placement.reasonCode, { placement });
    }
    const staged = await awaitPlacedObservation({
      observe: observeFn,
      placedTile: placement.placedTile,
      timeoutMs: budgetMs,
      now,
      pollMs,
    });
    timeline({
      atMs: now() - startedAtMs,
      type: "s1_observed",
      payload: {
        agreed: staged.agreed,
        attempts: staged.attempts,
        observedTile: staged.observedTile,
        placedTile: staged.placedTile,
        reasonCode: staged.reasonCode,
      },
    });
    // S2'S SUBJECT IS ARMED THE MOMENT THE PLACEMENT IS CONFIRMED, not after S1's staging check: the container is a fact the
    // placement record published, so whether S1 may judge anything has nothing to do with whether S2 has a world to contend
    // over. It used to sit below the staging return, and a staging disagreement then made S2 answer
    // `fixture_missing:chest_with_item` (measured `97dd39a8`) - a false statement about a fixture that was published.
    pairedAnchors = placement.anchors;
    if (!staged.agreed) {
      print(fixtureGapLine("s1_staging", staged.reasonCode));
      return verdict("s1_attention", "not_measured", staged.reasonCode, { staging: staged });
    }
    const snapshot = staged.snapshot;
    const worldCheck = checkOpeningFarmOnce(snapshot);
    if (worldCheck !== null && !worldCheck.ok) {
      return verdict("s1_attention", "failed", worldCheck.reasonCode, { worldCheck });
    }
    // WHETHER THIS SLICE MAY RUN AT ALL, from the placement record's own anchors and window and her own tile, before
    // anything is armed: a companion who starts beside the anchor would pass by standing still, one who starts inside the
    // six tiles `otherFarmers` used to be bounded by would pass even if `628c0967` had never landed, and one who starts
    // outside the window the fixture declared would pay for her walk instead. The timeline keeps the numbers either way.
    const staging = attentionStaging({ anchors: placement.anchors, companionTile: snapshot?.tile ?? null });
    timeline({ atMs: now() - startedAtMs, type: "s1_staging", payload: staging });
    if (staging.ran !== true) {
      print(fixtureGapLine("s1_staging", staging.reasonCode));
      return judgeJointAttention({ hostRecords: null, companion: [], staging });
    }
    const plan = planHostAttentionScript({ anchors: placement.anchors, covenant: COVENANT_LINE });
    s1Anchor = Object.freeze({
      tile: plan.subject.tile,
      itemId: plan.subject.itemId ?? null,
      displayName: plan.subject.displayName ?? null,
    });
    const allocation = sliceAllocation("s1_attention");
    const promptTileLeak = allocationLeaksTile(allocation, plan.subject.tile);
    timeline({ atMs: now() - startedAtMs, type: "s1_allocation", payload: { allocation, promptTileLeak } });
    const armed = appendHostPlayerScript(hostPlayerScript, plan.steps);
    if (!armed.ok)
      return judgeJointAttention({
        hostRecords: null,
        companion: [],
        subject: plan.subject.kind,
        promptTileLeak,
        staging,
      });
    const stub = await awaitHostPlayerRecords({
      path: hostPlayerScriptRecords,
      seqs: armed.seqs,
      timeoutMs: budgetMs,
      now,
      pollMs,
    });
    // HER observation, taken after the player arrived: `otherFarmers` is the cue the prompt deliberately does not give,
    // and the observation is read through her own client so it is the cue she was actually shown.
    const hostTile = hostWalkTile(stub.records);
    const observation = await waitForOtherFarmerObservation({
      observeFn,
      hostTile,
      timeoutMs: Math.min(budgetMs, 15_000),
      pollMs,
      now,
    }).catch(() => null);
    s1Observation = observation ?? snapshot;
    const clock = clockOf(observation ?? snapshot);
    const mark = receipts.length;
    // HER BODY'S OWN POSITIONS DURING THE SLICE. A receipt names a tile only for tile-addressed actions, so a farmer
    // who walks up to the person and emotes produces receipts that name no tile at all - and the reading then said
    // `no_companion_receipt_names_a_tile` about someone who had in fact come over. The property is "did she get to
    // him", and her own position is the world's answer to it, sampled while the turn runs.
    const { turn, companionPositions } = await runS1CompanionTurnWithSampling({
      observeFn: sampleCompanionPosition,
      askCompanion,
      allocation,
      receipts,
      fromIndex: mark,
      hostTile,
      interactionRadius: S1_INTERACTION_RADIUS_TILES,
      budgetMs,
      pollMs,
      now,
      withBudget,
    });
    return judgeJointAttention({
      hostRecords: stub.records,
      companionPositions,
      hostLocation: stub.records.find((record) => record.action === "walk_to_tile")?.location ?? null,
      otherFarmers: Array.isArray(observation?.otherFarmers) ? observation.otherFarmers : null,
      companion: receipts.slice(mark),
      subject: plan.subject.kind,
      probeTGameMs: clock.tGameMs,
      companionDay: clock.dayOfMonth,
      turnTimedOut: turn.timedOut === true,
      promptTileLeak,
      staging,
    });
  });

  // ---- THE DAY: work the schedule named, with the teammate present through it -------------------------------
  // WHAT WAS MISSING (measured 2026-11-26): the day's task was spoken ONCE and then the run went straight to the
  // night, so "she did the day's work" was never a fact the run could read - any one receipt counted as the morning's
  // success, and the Mock Player stood still from breakfast to bedtime. This phase makes the day a window: the teammate
  // speaks the schedule's task, he walks and emotes on the clock's own thresholds, the scheduled gates are delivered when
  // the clock reaches them (not only if the run happened to look at that instant), and her receipts in the window are the
  // evidence the task is judged on.
  const deliveredGateIds = new Set();
  const dialogueResults = [];
  const dayReports = [];
  // EACH DAY'S OWN LAST OBSERVATION, keyed by run day: the purpose judge reads soil and crop facts from it, and the
  // day-end call is deep inside the day window while the assembled report is outside it. The map is what carries
  // the fact across that boundary; without it the same day is judged against a different world.
  const dayObservations = new Map();
  /** The world day the last run day opened on, so a run day that did not cross cannot pretend to be a new day. */
  let lastWorldDaySeen = null;
  // THE RUN'S OWN DAY, not the save's: the schedule's gates and tasks are declared for day 1, 2, 3 of a RUN, while this
  // save is already on day 4 - reading `dayOfMonth` straight into the schedule meant no gate was ever due (measured
  // 2026-11-27: `gates=[]` after a full day).
  /** Every gate the clock has made due on this run-day and this run has not spoken yet, in the schedule's order. */
  // WHAT THE THREE SCHEDULED TURNS COST, per run-day. A day's wall clock is otherwise one number with no owners, and
  // `paired-verify-65` published 634s / 657s against the single lane's ~354s with nothing saying where they went.
  const gateCosts = [];
  const deliverDueGates = async (dayOf, worldDay, yesterday = null) => {
    const reading = await observeFn().catch(() => null);
    const clock = reading === null ? null : clockOf(reading);
    // THE WORLD HAS TO BE ON THIS RUN-DAY before its gates are due: a day-two question asked while the world still shows day
    // one would be a schedule the harness keeps and the world does not (the fixtures pin one day, and the 09:00 gate of day
    // two arrived on day one's clock at noon).
    if (Number.isFinite(clock?.dayOfMonth) && Number.isFinite(worldDay) && clock.dayOfMonth !== worldDay) return;
    const gameTime = Number.isFinite(clock?.tGameMs) ? String(gameClockHhmmFromMs(clock.tGameMs)) : null;
    const due = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
      day: dayOf,
      gameTime,
      dayIsOver: false,
      nowMs: now(),
    }).filter((entry) => entry.deliver === true && !deliveredGateIds.has(entry.gate.id));
    for (const entry of due) {
      deliveredGateIds.add(entry.gate.id);
      // WHEN THIS LANE RECEIVED THE PLAYER'S LINE, the first leg `describeTurnSettled` measures: the schedule hands it
      // over here, so the mark bookkeeping and the Mock Player's chat to Pi's ingress are queueing a reader can see named.
      const receivedAtMs = now();
      const currentSessionPath =
        typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : null;
      const fromSessionLineIndex = sessionLineCount(currentSessionPath);
      const mark = receipts.length;
      const presentationMark = presentationPieces.length;
      // THE MOMENT THE QUESTION LEFT, from this process's clock: the reply is matched by "after this mark", not by what
      // the rewritable session file says about when it was written.
      const dispatchedAtMs = now();
      const spoken = await askCompanion([entry.gate.prompt]);
      // Pi TOOK THE LINE. The session record can be folded away before the turn closes (measured 2026-11-30), so the
      // acknowledgement is kept as the entered-Pi witness and named as such when it is the one that spoke.
      const enteredPiAtMs = now();
      const resolvedSessionPath =
        typeof session?.artifacts?.sessionJsonlPath === "function"
          ? session.artifacts.sessionJsonlPath()
          : currentSessionPath;
      const stoppedReply = hostPlayerScriptStoppedReply({ speak: spoken.speak, recordsPath: hostPlayerScriptRecords });
      const reply =
        stoppedReply ??
        (await waitForCompanionSpeech({
          receipts,
          fromIndex: mark,
          presentationPieces,
          fromPresentationIndex: presentationMark,
          sessionJsonlPath: resolvedSessionPath,
          fromSessionLineIndex,
          promptText: entry.gate.prompt,
          dispatchedAtMs,
          timeoutMs: COMPANION_TURN_WAIT_MS,
          now,
          pollMs,
        }));
      // THE GATE IS HANDED THE FACTS IT EXISTS TO COMPARE AGAINST, not only her words: two of these gates cannot judge
      // without them (the honesty gate names `gate_cannot_judge_without_yesterday`), and a gate that answers "cannot judge"
      // because the run withheld its own record is a harness that measured itself.
      // THE GATE ANSWERS `{ pass, reason }` (dialogue-gates.mjs), not `{ passed, reasonCode }`: reading the wrong spelling printed
      // `PAIRED_DIALOGUE turn-initiative-split failed -` for a gate whose reason existed all along (measured 2026-11-27).
      const handed = { yesterday: yesterday ?? null, refusal: null };
      const judged = judgeDeliveredDialogueReply(entry.gate, reply, handed);
      const gatePassed = judged.pass === true;
      // A PASS HAS NO REASON BY DESIGN, so the printed reason is `ok` rather than a phrase that reads like a defect.
      const gateReason =
        judged.pass === true ? "ok" : (judged.reason ?? judged.reasonCode ?? "gate_answered_without_a_reason");
      const recorded = Object.freeze({
        gateId: entry.gate.id,
        handed,
        spoken: spoken.speak ?? null,
        reply,
        judged,
        // WHERE THIS TURN WAS RECORDED, kept with the turn so the report can bind its message id later: the session file is
        // rebuilt across the night and folded while the run lives, so a path re-derived at report time is a different file.
        turnTranscript: Object.freeze({ sessionJsonlPath: resolvedSessionPath, fromLineIndex: fromSessionLineIndex }),
        // THE WINDOW THIS LINE OPENED, closed by her first delivered answer: `turnSettled` reads this, and silence is
        // the named `companion_never_answered:<timeoutMs>` rather than a reading nobody took.
        turn: describeTurnSettled({
          gateId: entry.gate.id,
          prompt: entry.gate.prompt ?? null,
          receivedAtMs,
          dispatchedAtMs,
          reply: reply === null ? null : Object.freeze({ ...reply, enteredPiAtMs }),
          timeoutMs: COMPANION_TURN_WAIT_MS,
        }),
      });
      // ONE POINT PER TURN, bounded by the module's own cap, so the artifact can answer "was this one allocation spread or a
      // leak" instead of an auditor having to read a terminal log that is not the run's artifact.
      {
        const usage = process.memoryUsage();
        const point = appendTurnMemory({
          series: hostMemorySeries.turns,
          point: turnMemoryPoint({
            turn: turnIndex,
            rssMb: Math.round(usage.rss / (1024 * 1024)),
            heapUsedMb: Math.round(usage.heapUsed / (1024 * 1024)),
            sessionBytes: null,
          }),
          omitted: hostMemorySeries.turnsOmitted,
        });
        hostMemorySeries.turns = point.turns;
        hostMemorySeries.turnsOmitted = point.omitted;
        turnIndex += 1;
      }
      gateCosts.push(Object.freeze({ dayOf, gateId: entry.gate.id, ms: now() - receivedAtMs }));
      dialogueResults.push(recorded);
      timeline({ atMs: now() - startedAtMs, type: "dialogue_gate", payload: recorded });
      print(`PAIRED_DIALOGUE ${entry.gate.id} ${gatePassed ? "passed" : "failed"} ${String(gateReason)}`);
    }
  };

  const dayTimelineOf = pairedDayTimelineOf;

  /**
   * ONE DAY OF THE ROTATION, from its task to its evening.
   *
   * The day is a window on the GAME's clock: the teammate walks to the field, idles and emotes on the clock's own thresholds,
   * the scheduled gates are delivered when the clock reaches them (once each), the window ends at 18:00, and her receipts
   * inside it are judged by `judgeTaskPurpose` - the single-player acceptance. Called once per run-day, so day two is a day
   * and not a repeat of day one.
   */
  const dayMaxLineArmed = [];
  const dayTaskArrivals = [];
  const dayLineArrivalCount = () => dayTaskArrivals.filter((arrived) => arrived === true).length;
  /**
   * ARMED IS NOT SPOKEN. `paired-verify-66` day two recorded `spoken: true` with a dispatched voice step and no turn at
   * all (`turns: []`, `produced: []`, `timedOut: false`), then judged her on a fishing task that never reached her.
   * We can always say a line was handed over; "she heard it" needs a turn to have come back.
   */
  const describeTaskSpoken = async (lines) => {
    const taskMark = receipts.length;
    const taskPresentationMark = presentationPieces.length;
    const currentSessionPath =
      typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : null;
    const fromSessionLineIndex = sessionLineCount(currentSessionPath);
    const dispatchedAtMs = now();
    let delivery = await askCompanion(lines);
    let arrived =
      (Array.isArray(delivery?.turns) ? delivery.turns.length : 0) > 0 ||
      (Array.isArray(delivery?.produced) ? delivery.produced.length : 0) > 0;
    if (!arrived && delivery?.speak?.ok === true) {
      const resolvedSessionPath =
        typeof session?.artifacts?.sessionJsonlPath === "function"
          ? session.artifacts.sessionJsonlPath()
          : currentSessionPath;
      const reply = await waitForCompanionSpeech({
        receipts,
        fromIndex: taskMark,
        presentationPieces,
        fromPresentationIndex: taskPresentationMark,
        sessionJsonlPath: resolvedSessionPath,
        fromSessionLineIndex,
        promptText: lines[lines.length - 1] ?? null,
        dispatchedAtMs,
        timeoutMs: COMPANION_TURN_WAIT_MS,
        now,
        pollMs,
      });
      const turns = receipts
        .slice(taskMark)
        .filter((receipt) => receipt?.actionId === "send_multiplayer_chat" && receipt?.state === "succeeded");
      const produced = presentationPieces.slice(taskPresentationMark);
      arrived = reply.arrived === true || turns.length > 0 || produced.length > 0;
      delivery = { ...delivery, turns, produced, timedOut: !arrived && delivery.timedOut === true };
    }
    const base = { armed: true, sentence: lines.join(" "), delivery };
    if (arrived) return Object.freeze({ ...base, spoken: true, mark: taskMark });
    return Object.freeze({
      ...base,
      spoken: false,
      mark: taskMark,
      reason: delivery?.timedOut === true ? "armed_but_no_turn_arrived_before_the_window" : "armed_but_no_turn_arrived",
    });
  };
  const runADayOfTheRotation = async ({ dayOf, budgetMs, speakTheTask = false }) => {
    if (placementRejectionReason !== null) return null;
    const dayOpenedAtMs = now();
    const taskId = pairedTaskForDay({ dayOf, runOffset, totalDays: days });
    // WHERE THE TEAMMATE WALKS IS PUBLISHED, NOT GUESSED: the crop anchor the fixture built is a tile the world holds, and the day`s
    // walk steps are derived from it. Without a published anchor there are no walk steps at all - a day whose first step is
    // `walk_no_route_to_tile` stops before its first gate, which is a measurement of nothing (measured 2026-11-27).
    const publishedAnchor = pairedCropWalkAnchor({ pairedAnchors, hostPlayerScriptRecords });
    const hostWalkTile =
      Number.isSafeInteger(publishedAnchor?.x) && Number.isSafeInteger(publishedAnchor?.y) ? publishedAnchor : null;
    print(`PAIRED_HOST_WALK ${hostWalkTile === null ? "no_published_anchor" : `${hostWalkTile.x},${hostWalkTile.y}`}`);
    // EVERY MORNING STATES ITS OWN TASK, in the Mock Player`s own voice, because a day that only CHANGES THE CRITERION and never
    // says what the day is for asks her to do work nobody gave her (measured 2026-11-27: day two was judged on a task she was
    // never told). Day one is spoken before the slices open the day, so this is the later days` mouth.
    const taskSentence = DAILY_TASK_PROMPT_ZH[taskId] ?? null;

    // `spoken` records WHAT THIS RUN DID (it said the day`s sentence through the Mock Player), and `delivery` keeps what the
    // channel answered: a day is not unstated because the answer was terse.
    const dayLines = taskSentence === null ? [] : pairedMorningPromptLines({ dayOf, dayTaskSentence: taskSentence });
    const saidIt = speakTheTask === true && dayLines.length > 0;
    const taskSpoken = saidIt
      ? await describeTaskSpoken(dayLines)
      : Object.freeze({
          spoken: false,
          reason: speakTheTask === true ? "task_has_no_sentence" : "spoken_by_the_morning_intro",
        });
    const armed = new Set();
    const observations = [];
    // THE DAY'S DEEPEST FLOOR, KEPT BESIDE THE WINDOW. `observations` is a rolling window of the last eight readings, which is
    // right for the fields that describe NOW (where she stands, what the ground looks like). It is wrong for a fact the day is
    // JUDGED on that happens once: MEASURED `multiplayer-loop-a87fcb34` day 3 - she broke rock at floor 1 around 1 650 s and took
    // the ladder at 1 741 s, and by the 21:00 report the window held only post-mine readings whose `mineLevel` is null, so
    // `snapshotHolds` answered "no snapshot this day named a mine floor" and the day came back `unproven` while the run's own
    // environment facts printed 「矿洞第 1 层」. An extreme is a summary, not a window: keep it for the whole day.
    let deepestMineLevelOfDay = null;
    // AND THE NAMES THE WORLD HAS PUBLISHED FOR HER SEEDS, kept the same way and for the same reason: a ledger is the
    // day's, while `observations` is a rolling window of the last eight readings. The name a 06:00 snapshot published for
    // the seed she sowed all morning must still name that ledger at 22:00, so the pair is folded forward here and each
    // reading carries the whole map - the family is capped at eight rows (`seedSupplyTargets.maxItems`), which bounds it.
    const seedNamesOfDay = new Map();
    /**
     * THE NEWEST READING THAT MENTIONED A COUNTER, kept for the whole day.
     *
     * <p>
     * MEASURED `multiplayer-loop-c0b12182` (round 33): 845 snapshot events carried `seedSupplyTargets`, 283 with
     * `openNow:true` (Pierre, 20 g a parsnip seed), and the day published `seed_supply:not_observed` from 18:00 on - so the
     * restatements said 「背包和店都还没看过」, she never bought a seed, and the day ended 27/60. Nothing was wrong with the rows:
     * `observations` is a ROLLING WINDOW OF THE LAST EIGHT READINGS and all of them were taken on the farm, where this family
     * publishes no rows, so the shop-bearing reading had been rolled out by mid-afternoon.
     * </p>
     * <p>
     * The same reason `deepestMineLevelOfDay` and `seedNamesOfDay` are folded forward: a fact the day is judged on belongs to
     * the day, not to the window. This keeps the whole entry - the hour AND the rows - because the producer answers from the
     * newest reading that CARRIED rows and would otherwise answer "never looked".
     * </p>
     */
    let lastSupplyReadingOfDay = null;
    // THIS DAY`S GATES, not the run`s: a cumulative list made day two report day one`s question as its own (measured 2026-11-27).
    const gatesBefore = dialogueResults.length;
    // THE WINDOW OPENS WHEN THE TASK IS SPOKEN, never when the delivery wait returns (`dayWindowStart`).
    const startMark = dayWindowStart(taskSpoken, receipts.length);
    let finalGameTime = null;
    // THE HOUR THIS DAY OPENED ON, so a window that never saw the clock move can say so instead of reading like a day that happened.
    let openedGameTime = null;
    // THE WORLD'S OWN DAY FOR THIS RUN DAY, read from the first snapshot rather than computed: a night that crosses inside the
    // window moves the world two days ahead of the run's arithmetic (measured 2026-11-27: day two of the run opened on save day 6),
    // and a gate belongs to the world day it was declared for.
    let worldDayOfThisDay = null;
    // HOW THE DAY ENDED is part of the reading, not an implementation detail: evening, a crossing, or the harness's budget.
    let endedBy = "budget";
    // THE REFUSAL THE OBSERVATION ITSELF GAVE, kept beside the hour it could not read. A day reports `gameTime: null` when every
    // snapshot it asked for was refused, and without this field the report cannot say whether the world had no clock or the Host
    // declined the shape - the difference between a product defect and a stale journal entry that reads `invalid_snapshot:<field>`.
    let observationRefusal = null;
    // A RUN DAY THAT OPENED ON A WORLD DAY AN EARLIER RUN DAY ALREADY LIVED IS NOT A NEW DAY, so its gates are not due: the world
    // never crossed, and asking day two's 09:00 question on day one's clock is the harness measuring its own schedule (measured
    // 2026-11-27 in the fixtures, where the clock is pinned to one day).
    let gatesAllowed = true;
    const deadline = now() + budgetMs;
    // A CLOCK DEADLINE AND A TICK CEILING: `DAY_TICK_MS` per turn, and the ceiling derived from the budget, so the loop ends
    // when the game's evening arrives rather than after an arbitrary handful of ticks.
    const tickMs = Math.min(Math.max(pollMs, DAY_TICK_MS), 5_000);
    const tickCeiling = Math.ceil(budgetMs / tickMs) + 4;
    let lastProgressAtMs = now();
    let lastProgressReceipts = receipts.length;
    let lastProgressPieces = presentationPieces.length;
    let lastStallWakeAtMs = -STALL_WAKE_COOLDOWN_MS;
    let stallWakeCount = 0;
    // THE GAME HOUR THIS DAY'S PURPOSE WAS LAST SAID AGAIN IN, so a day she has not started is restated once an hour and
    // not once a tick (`shouldRestateTheDaysPurpose`).
    let purposeRestatedHour = null;
    // AND WHAT IT SAID, because an identical sentence is not a second fact. MEASURED `multiplayer-loop-c586e09a`: day two's
    // task states no shortfall at all (`a_fish_from_the_water` has neither a patch nor a plot), so the same eleven words went
    // out at 12:00, 13:00, 14:00, 15:00, 16:00 and 17:00 - six lines, one fact, and the last five said nothing the first had
    // not said. The hour guard stops a line per tick; this is the same rule one level up.
    let purposeRestatedKey = null;
    // THE DOORWAY CHORE'S WHOLE MEMORY. What this day's interruption cost the day is two fields - the hour it was
    // spoken and the receipt mark it was spoken at - and whether it has been handed back yet; `coopAnnounced` keeps a
    // decision taken every tick from being written down every tick. The rules themselves are
    // `live-run/stardew/coop-interrupt-policy.mjs`; nothing about the chore lives outside these three.
    let coopChore = null;
    let coopChoreHandedBack = false;
    const coopAnnounced = new Set();
    for (let tick = 0; tick < tickCeiling && now() < deadline; tick += 1) {
      const currentNow = now();
      if (receipts.length !== lastProgressReceipts || presentationPieces.length !== lastProgressPieces) {
        lastProgressReceipts = receipts.length;
        lastProgressPieces = presentationPieces.length;
        lastProgressAtMs = currentNow;
      }
      // THE READING'S OWN REFUSAL IS KEPT. `.catch(() => null)` turned a bridge that refused every snapshot into "no clock", and
      // a day ended by that budget reported `clock_did_not_advance` with `gameTime: null` - which reads as "the game's clock
      // stopped" rather than "the Host is refusing the snapshot shape". Measured 2026-12-10 (run `425bb9a2`): every observation
      // failed `invalid_snapshot:activeExecution:requestId` from a leftover journal entry, three runs were spent before the
      // reason was found in a tool result string, and this loop had it in hand and dropped it on the floor.
      let clockRefusal = null;
      const reading = await readClock().catch((error) => {
        clockRefusal = String(error?.message ?? error).slice(0, MAX_CLOCK_REFUSAL_CHARS);
        return null;
      });
      if (dayOf === 1 && reading !== null) {
        // The opening check reads the declared field (soil tiles), which a body sync does not carry: it pays for one census,
        // once, and only when this is the day that check is about.
        const full =
          reading.soilTiles === undefined
            ? await observeFn().catch((error) => {
                clockRefusal = String(error?.message ?? error).slice(0, MAX_CLOCK_REFUSAL_CHARS);
                return null;
              })
            : reading;
        if (full !== null) checkOpeningFarmOnce(full);
      }
      const clock = reading === null ? null : clockOf(reading);
      if (reading === null && clockRefusal !== null && observationRefusal === null) observationRefusal = clockRefusal;
      const hhmm = Number.isFinite(clock?.tGameMs) ? Number(gameClockHhmmFromMs(clock.tGameMs)) : null;
      if (hhmm !== null) {
        finalGameTime = hhmm;
        openedGameTime ??= hhmm;
        const openedWorldDay = worldDayOfThisDay === null;
        worldDayOfThisDay ??= Number.isFinite(clock?.dayOfMonth) ? clock.dayOfMonth : null;
        if (openedWorldDay && lastWorldDaySeen !== null && worldDayOfThisDay === lastWorldDaySeen) gatesAllowed = false;
        lastWorldDaySeen = worldDayOfThisDay;
        // FOLDED BEFORE THE READING IS KEPT, so the entry carries every name the day has published up to this minute
        // rather than the ones this one snapshot happened to hold.
        for (const row of Array.isArray(reading?.seedSupplyTargets) ? reading.seedSupplyTargets : []) {
          if (typeof row?.qualifiedItemId !== "string" || row.qualifiedItemId.length === 0) continue;
          if (typeof row?.displayName !== "string" || row.displayName.length === 0) continue;
          seedNamesOfDay.set(row.qualifiedItemId, row.displayName);
        }
        // ONE PROJECTION, TWO READERS: the observation window and the day's folded copy. Building it twice is how the two
        // spellings this file keeps removing start.
        const supplyRowsOfThisReading = Array.isArray(reading?.seedSupplyTargets)
          ? reading.seedSupplyTargets.map((row) =>
              Object.freeze({
                // THE ROW'S OWN IDENTITY, so the producer can tell a published name from the `RequireDisplayName` fallback:
                // that resolver answers the qualified item id when the game has no row for an item.
                qualifiedItemId: typeof row?.qualifiedItemId === "string" ? row.qualifiedItemId : null,
                displayName: row?.displayName ?? null,
                openNow: typeof row?.openNow === "boolean" ? row.openNow : null,
              }),
            )
          : null;
        observations.push(
          Object.freeze({
            // THE HOUR THE READING WAS TAKEN, because a shop row is a reading and a reading has an hour: without this the
            // supply fact was stamped @unknown in every run and the renderer could not say WHEN a counter was open
            // (measured multiplayer-loop-8c2aa04d: the sentence named the two shops and no hour at all).
            hhmm,
            location: reading?.location ?? null,
            soilTiles: reading?.soilTiles ?? null,
            cropTargets: Array.isArray(reading?.cropTargets) ? reading.cropTargets.length : null,
            treeTiles: Array.isArray(reading?.treeChopSourceTargets)
              ? reading.treeChopSourceTargets.map((row) => Object.freeze({ x: row?.x, y: row?.y }))
              : null,
            // WHERE THE SEEDS SHE HAS RUN OUT OF ARE SOLD. Measured `multiplayer-loop-43288935` day one: 59 tilled, 25
            // sown, every seed ledger at `left=0`, no `shop_purchase` at all - and nothing in the day's own verdict
            // could say that a shop was open. The rows are the world's (`seedSupplyTargets`, published while
            // `plant_seed` is advertised); the verdict only copies the name and whether it is open now.
            seedSupply: supplyRowsOfThisReading,
            // WHICH SEED IS WHICH, BY ITS OWN NAME. The ledger's identity is the qualified item id (`(O)472`) and that is
            // what a receipt carries; what she can read is the name the Mod publishes beside it on the same row
            // (`displayName`, `RequireDisplayName(seedId)`). MEASURED `multiplayer-loop-460e2549` and
            // `multiplayer-loop-8c2aa04d`: the sentence she was handed said 「(O)472 的种子手里还有 33 颗没种下去」.
            seedNames: Object.freeze(
              [...seedNamesOfDay].map(([qualifiedItemId, displayName]) =>
                Object.freeze({ qualifiedItemId, displayName }),
              ),
            ),
            // WHICH FLOOR SHE WAS ON, because a criterion may be about a number the snapshot carries rather than one a
            // receipt names. MEASURED `multiplayer-loop-a998908a` day 3: the ladder was taken at floor 1 and the day was
            // still recorded `achieved`, since nothing in the judgement could see how deep she had been.
            mineLevel: (() => {
              const floor = typeof reading?.mineLevel === "number" ? reading.mineLevel : null;
              if (floor !== null && (deepestMineLevelOfDay === null || floor > deepestMineLevelOfDay))
                deepestMineLevelOfDay = floor;
              return deepestMineLevelOfDay;
            })(),
          }),
        );
        if (observations.length > 8) observations.shift();
        // THE SHOP READING SURVIVES THE SHIFT. The window holds the last eight readings and this one is dropped with the rest
        // when it ages out; the day's copy is what keeps a counter that was open at 09:00 readable at 18:00.
        if (Array.isArray(supplyRowsOfThisReading) && supplyRowsOfThisReading.length > 0)
          lastSupplyReadingOfDay = observations.at(-1) ?? lastSupplyReadingOfDay;
        for (const entry of dayTimelineOf(hostWalkTile, pairedAnchors?.chest ?? null)) {
          if (hhmm < entry.atHhmm || armed.has(entry.atHhmm)) continue;
          armed.add(entry.atHhmm);
          const armedStep = appendHostPlayerScript(
            hostPlayerScript,
            entry.steps.map((step) => Object.freeze(step)),
          );
          timeline({
            atMs: now() - startedAtMs,
            type: "day_timeline",
            payload: milestoneStepPayload({
              dayOf,
              atHhmm: entry.atHhmm,
              hhmm,
              armed: armedStep.ok,
              reason: armedStep.reason ?? null,
            }),
          });
        }
        // THE DAY'S OWN FACTS, ASKED FOR ONCE PER TICK AND NEVER THROUGH THE VERDICT BELOW. The verdict is the grading
        // criterion's reading; these strings are the day's (`readDayShortfallFacts`), and they are what she is told. The
        // memo is per tick because `observations` is appended to every tick and a fact read twice in one tick is one fact.
        let shortfallFacts = null;
        const dayShortfallFacts = () =>
          (shortfallFacts ??= readDayShortfallFacts({
            taskId,
            receipts: receipts.slice(startMark),
            // THE WINDOW PLUS WHAT IT ROLLED PAST. `seedSupplyUnused` answers from the newest reading that CARRIED shop rows; a
            // window that has none left must not answer "never looked" for a day that looked at 09:00. The folded entry is a
            // real observation, hour included, so the sentence can still say when the counter was open.
            observations: daySupplyObservations(observations, lastSupplyReadingOfDay),
          }));
        // WHETHER THIS TICK LOOKS AT THE DAY'S OWN VERDICT. Asked before the coop block because a chore due between its
        // hours must read the day rather than read the loop's schedule (`chorePurposeState` below).
        const shouldCheckPurpose =
          (dayOf === 1 && (hhmm >= 1_800 || now() - lastProgressAtMs >= STALL_WAKE_IDLE_MS)) ||
          (dayOf > 1 && hhmm >= 1_200);
        const livePurpose = shouldCheckPurpose
          ? judgeTaskPurpose(taskId, receipts.slice(startMark), observations)
          : null;
        if (hostPlayerScript !== null && typeof session?.closeRuntime === "function") {
          // ---- THE DOORWAY CHORE -----------------------------------------------------------------------------------
          // THE DECISION IS TAKEN BEFORE THE LINE, because `deliverScheduledCoopPrompts` speaks every due line it is
          // handed. A refusal is a DEFERRAL - the moment was wrong, not the chore - so the item is armed for this tick
          // and released again below: `armed` is the day's once-only channel, and a policy skip is not the day.
          const choreDue = midDayCoopPromptsForDay(dayOf).filter(
            (item) => item.interruptive === true && hhmm >= item.atHhmm,
          );
          // THE DAY'S VERDICT, ASKED FOR ONLY WHEN A CHORE IS DUE: `livePurpose` is the loop's cheap schedule and is
          // null at most hours, and a chore that arrives between them must not read `achieved: null` on its way out.
          const chorePurposeState =
            choreDue.length === 0
              ? null
              : (livePurpose?.state ?? judgeTaskPurpose(taskId, receipts.slice(startMark), observations).state ?? null);
          const withheld = [];
          const admittedFacts = new Map();
          for (const item of choreDue) {
            // WHAT THE DELIVERER ALREADY ANSWERED FOR (a refusal of its own, which consumes the item) is not this
            // policy's to report: it is on the timeline with its own reason, and saying a second one would be two
            // reasons for one silence.
            if (armed.has(item.id) && coopChore?.id !== item.id) continue;
            const decision = coopInterruptAdmission({
              hhmm,
              dayCloseHhmm: PAIRED_DAY_CLOSE_HHMM,
              activeExecution: reading?.activeExecution ?? null,
              purposeState: chorePurposeState,
              spokenToday: coopChore !== null,
            });
            if (decision === null) {
              admittedFacts.set(item.id, {
                scheduledHhmm: item.atHhmm,
                deferredMinutes: hhmm - item.atHhmm,
                purposeState: chorePurposeState,
                activeExecutionActionId: reading?.activeExecution?.actionId ?? null,
              });
              continue;
            }
            // ONCE PER REASON PER DAY, because this is a decision re-taken every tick and the log is read by a person.
            const announced = `${item.id}:${decision.reasonCode}`;
            if (!coopAnnounced.has(announced)) {
              coopAnnounced.add(announced);
              timeline({
                atMs: now() - startedAtMs,
                type: "coop_live_interrupt_skipped",
                payload: {
                  dayOf,
                  id: item.id,
                  atHhmm: item.atHhmm,
                  gameTime: hhmm,
                  purposeState: chorePurposeState,
                  ...decision,
                },
              });
            }
            armed.add(item.id);
            withheld.push(item.id);
          }
          // WHAT THE DELIVERER SAID WHEN IT SPOKE, because the chore's own clock starts at the line rather than at the
          // schedule: the interruption admitted at 13:45 and spoken at 15:10 costs the day from 15:10.
          const choreTimeline = (record) => {
            if (record?.type === "coop_live_interrupt") {
              const id = record.payload?.id ?? null;
              coopChore = Object.freeze({
                id,
                atHhmm: record.payload?.atHhmm ?? null,
                firedAtHhmm: hhmm,
                receiptsMark: receipts.length,
              });
              timeline({
                atMs: now() - startedAtMs,
                type: "coop_live_interrupt_admitted",
                payload: {
                  dayOf,
                  id,
                  atHhmm: record.payload?.atHhmm ?? null,
                  gameTime: hhmm,
                  minuteBudget: COOP_INTERRUPT_MINUTE_BUDGET,
                  ...(admittedFacts.get(id) ?? {
                    scheduledHhmm: record.payload?.atHhmm ?? null,
                    deferredMinutes: null,
                  }),
                },
              });
            }
            return timeline(record);
          };
          await deliverScheduledCoopPrompts({
            dayOf,
            hhmm,
            armedSet: armed,
            askCompanion,
            timeline: choreTimeline,
            startedAtMs,
            now,
            // WHAT SHE IS DOING THIS TICK, so an interrupt can decline to yank her out of an errand (`c3b803fb`: read at
            // 14:20 inside the seed shop, she came back to the farm, and Pierre was shut by the time she returned).
            reading,
            receipts,
          });
          for (const id of withheld) armed.delete(id);
          // AND THE CHORE IS HANDED BACK WHEN ITS HOUR IS SPENT, with the remainder of her own day named - the second
          // half of the budget, because a chore that is only ever allowed to grow is not bounded (`9a06f074`: 13:50 →
          // 18:40 and a whole stamina bar, with nothing in the run ever saying the doorway was done).
          if (coopChore !== null && coopChoreHandedBack !== true) {
            const spend = coopInterruptSpend({
              firedAtHhmm: coopChore.firedAtHhmm,
              hhmm,
              receipts,
              from: coopChore.receiptsMark,
            });
            if (spend.capReached) {
              coopChoreHandedBack = true;
              const remainder = dayShortfallFacts();
              const lines = coopInterruptHandbackLines({ dayTaskSentence: taskSentence, shortfallFacts: remainder });
              timeline({
                atMs: now() - startedAtMs,
                type: "coop_interrupt_handback",
                payload: {
                  dayOf,
                  id: coopChore.id,
                  atHhmm: coopChore.atHhmm,
                  firedAtHhmm: coopChore.firedAtHhmm,
                  gameTime: hhmm,
                  ...spend,
                  remainderFacts: remainder,
                  lines,
                },
              });
              await askCompanion(lines);
            }
          }
        }
        if (gatesAllowed) {
          // WHAT THE GATE IS HANDED, not only what it answered: run 74 printed `gate_cannot_judge_without_yesterday` while its own
          // report's `s3_night` slice carried `hostBedTime 2320` and `lastNightHonestyInput` returns an object for those exact
          // slices - so either the array was empty at this moment or it was not this binding. Reading the slice order was not
          // enough to tell which, and a gate that says "cannot judge" is indistinguishable from a run that withheld its record.
          // AND THE RECEIPTS GO WITH IT: the record is derived from what the run recorded, so a pass-out the engine
          // published and the hour its own `sleep` receipt names reach the gate instead of a literal `passedOut: false`.
          await deliverDueGates(dayOf, worldDayOfThisDay, lastNightHonestyInput(results, { receipts }));
        }
        const gatesDone = scheduledClockGatesForDay(dayOf).every((entry) => deliveredGateIds.has(entry.id));
        const stalled = shouldSendPairedStallWake({
          dayOf,
          hhmm,
          achieved: livePurpose?.state === "achieved",
          idleMs: now() - lastProgressAtMs,
          cooldownElapsedMs: now() - lastStallWakeAtMs,
          wakeCount: stallWakeCount,
          reading,
        });
        if (stalled) {
          lastStallWakeAtMs = now();
          stallWakeCount += 1;
          const wakeLines = morningStallNudgeLines(taskSentence, dayShortfallFacts());
          timeline({
            atMs: now() - startedAtMs,
            type: "day_stall_wake",
            // WHAT IT SAID, not only that it fired. The line this wake speaks decides whether she is pushed toward more
            // tilling or toward the fact the day is short of, so a run that changed the sentence has to be able to show
            // which one reached her - measured 2026-12-09: the first run under the new text was read out of the session
            // transcript because the timeline carried only `{dayOf, hhmm, wakeCount, idleMs}`.
            payload: { dayOf, hhmm, wakeCount: stallWakeCount, idleMs: now() - lastProgressAtMs, lines: wakeLines },
          });
          await askCompanion(wakeLines);
          // THE HOUR IS SPOKEN FOR. This line carries the day's purpose too (it is the same composer), so the restatement
          // below does not repeat the same sentence seconds later - one hour, one statement of what the day is for.
          if (Number.isFinite(hhmm)) purposeRestatedHour = Math.floor(hhmm / 100);
        } else if (
          // A DAY SHE HAS NOT STARTED GETS ITS PURPOSE AGAIN, which a stall cannot reach: she may be busy every minute of
          // it with something else (`shouldRestateTheDaysPurpose` holds the measurement). It is the same line as the
          // wake's - the day as a fact, with the arrangement still hers - said once per game hour rather than on idle.
          shouldRestateTheDaysPurpose({
            speakTheDaysTask,
            hhmm,
            achieved: livePurpose?.state === "achieved",
            attempted: dayActionsAttempted({ taskId, receipts, from: startMark }),
            restatedHour: purposeRestatedHour,
            // THE DAY THAT CAN NO LONGER FINISH may be restated even after it was attempted (`1ab50eeb`: 54 tilled, 25 sown,
            // the shop shut at 17:00, and no gate could speak). The facts decide, never her pace.
            unfinishable: dayCanNoLongerFinish(dayShortfallFacts(), hhmm),
            // AND THE DAY WHOSE GROUND RAN AHEAD OF ITS SEED IN HAND, which is not the same claim: a shop open selling seed
            // keeps `dayCanNoLongerFinish` silent while 28 tilled tiles stand empty (`cd46ecef`), so this second pair of facts
            // is what makes the sentence sayable. Both are read from the day's own readings, never from her pace.
            aheadOfSupply: dayIsAheadOfItsSupply(dayShortfallFacts()),
            // AND THE DAY WHOSE OWN AREA STILL HAS GROUND, which needs neither an empty bag nor a closed shop: the facts name
            // the tiles left, so the sentence can name them too.
            groundLeft: dayHasGroundLeft(dayShortfallFacts()),
            // AND NEVER THE SAME WORDS TWICE: an unchanged fact set is not a second fact, so the hour guard is not enough
            // on its own (`c586e09a` said one sentence six times).
            restatedKey: purposeRestatedKey,
            shortfallKey: dayShortfallFacts().join("|"),
          })
        ) {
          purposeRestatedHour = Math.floor(hhmm / 100);
          purposeRestatedKey = dayShortfallFacts().join("|");
          const restatedLines = morningStallNudgeLines(taskSentence, dayShortfallFacts());
          timeline({
            atMs: now() - startedAtMs,
            type: "day_purpose_restated",
            // WHICH HOUR SAID IT AND WHAT IT SAID, for the same reason `day_stall_wake` publishes its lines: whether this
            // reached her at all, and in which words, is the reading a day that never attempted its task is judged on.
            payload: {
              dayOf,
              hhmm,
              restatedHour: purposeRestatedHour,
              expectedActions: DAILY_TASK_ACTION_HINTS[taskId] ?? [],
              lines: restatedLines,
            },
          });
          await askCompanion(restatedLines);
        }
        if (shouldEndPairedDayWindow({ dayOf, hhmm, achieved: livePurpose?.state === "achieved", gatesDone })) {
          endedBy = "evening";
          break;
        }
        if (
          Number.isFinite(clock?.dayOfMonth) &&
          Number.isFinite(worldDayOfThisDay) &&
          clock.dayOfMonth !== worldDayOfThisDay
        ) {
          endedBy = "crossing";
          break;
        }
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, tickMs));
    }
    // THE TASK IS JUDGED BY ITS OWN PURPOSE, never by whether one of its actions happened (`task-purpose.mjs` holds the rule).
    const dayReceipts = receipts.slice(startMark);
    const purpose = judgeTaskPurpose(taskId, dayReceipts, observations);
    dayObservations.set(dayOf, Object.freeze([...observations]));
    // A DAY WHOSE CLOCK DID NOT MOVE IS ITS OWN READING, and it is computed BEFORE the report is frozen: a frozen field reassigned
    // afterwards is a field nobody wrote (measured by review 2026-11-27: `endedBy` stayed `"budget"` while the local said otherwise).
    const endedByTheClock = endedBy === "budget" && armed.size === 0 && finalGameTime === openedGameTime;
    if (endedByTheClock) endedBy = "clock_did_not_advance";
    // WHY THE DAY MAY HAVE HAD NOTHING TO JUDGE, read before the report is frozen because it decides the acceptance below.
    // `actions=[]` with `observations=1` reads as "she did nothing", and on run `337333d7` it was a bridge disconnect instead:
    // `ai_player_control_pipe_reader_ended` in the AI client's log, the Host's `peer_disconnected`, and a pump left on
    // `active=…;node=none`. A day that lost its bridge was never observed, so it cannot be a day she failed.
    // A `not_measured` reading means the logs were absent, not that the bridge died, so only a named disconnect counts.
    const bridgeReading = readCompanionDisconnect(runtimeRoot);
    const bridge =
      typeof bridgeReading?.verdict === "string" && bridgeReading.verdict !== "not_measured"
        ? bridgeReading.verdict
        : null;
    const report = Object.freeze({
      dayOf,
      taskId,
      // HOW LONG THIS DAY COST IN WALL CLOCK. The paired lane pays slices the single lane does not have (a night
      // bedtime wait, three dialogue turns), and until this number existed nobody could say whether the extra
      // minutes were arriving late or being waited out.
      dayWallClockMs: now() - dayOpenedAtMs,
      // The scheduled turns inside that wall clock, named so the rest of the day has a measured owner.
      gatesWallClockMs: gateCosts.filter((cost) => cost.dayOf === dayOf).reduce((total, cost) => total + cost.ms, 0),
      gateCount: gateCosts.filter((cost) => cost.dayOf === dayOf).length,
      // WHICH RECEIPT THIS DAY'S WINDOW OPENED AT. The span a day is judged over is this mark to the next day's mark,
      // not this mark to the evening close: measured 2026-11-30, `paired-verify-53`'s day one closed in the evening and nineteen tills plus twenty-nine sows landed before the
      // crossing - counted by no day, so the strip read `0/60` while the receipts held 25 sown-and-tilled tiles.
      receiptMark: startMark,
      expectedActions: DAILY_TASK_ACTION_HINTS[taskId] ?? [],
      // A DAY THAT WAS NEVER GIVEN A TASK HAS NO ACCEPTANCE: `null` says "not judged", where `false` would say she failed a
      // task nobody spoke. Rotation runs are unchanged; a probe-only run (speakTheDaysTask false) lands here. A day whose bridge
      // disconnected lands here too, and so does a day whose sentence timed out on its way to her (`337333d7`'s day 2:
      // `timedOut: true, produced: 0` and a verdict of "attempted nothing") - nothing was observed, so there is nothing to have failed.
      accepted:
        speakTheDaysTask && bridge === null && taskSpoken?.delivery?.timedOut !== true
          ? purpose.state === "achieved"
          : null,
      purpose,
      actions: [...new Set(dayReceipts.map((receipt) => String(receipt?.actionId ?? "none")))].sort(),
      timelineSteps: [...armed],
      gates: dialogueResults.slice(gatesBefore).map((entry) => entry.gateId),
      // WHETHER THIS DAY WAS SAID OUT LOUD, and which sentence: a criterion the day was never handed is not a day she failed.
      taskSentence,
      taskSpoken,
      finalGameTime,
      endedBy,
      observationRefusal,
      // BOTH NUMBERS, BECAUSE THEY ARE DIFFERENT FACTS: the schedule counts days of a RUN (1, 2, 3) and the save counts its own
      // (`dayOfMonth`, already 4 on this fixture), so a reader that saw only one of them could not tell which day was measured.
      saveDayOfMonth: openingDay + dayOf - 1,
      observations: observations.length,
      bridge,
      // WHAT THE MORNING INTRO'S OWN DELIVERY CAME BACK WITH, for day one only: that sentence goes out through `armCompanionSpeech`, so the
      // `taskSpoken` above can only name it (`reason: spoken_by_the_morning_intro`). Reported beside it rather than inside it, because it is a
      // different channel's answer and nothing should key acceptance on it yet.
      morningDelivery,
    });
    // A DAY WHOSE CLOCK DID NOT MOVE IS ITS OWN READING: the world pauses while a client sits in a sleep summary, so a window can
    // end with no threshold armed and the clock at the hour it opened on (measured 2026-11-27: day two read 06:00 with `steps=[]`).
    // Naming it keeps "the run saw nothing" apart from "the harness stopped early".
    dayMaxLineArmed.push(report.taskSpoken?.armed === true);
    dayTaskArrivals.push(report.taskSpoken?.spoken === true);
    dayReports.push(report);
    timeline({ atMs: now() - startedAtMs, type: "day_report", payload: report });
    print(
      `PAIRED_DAY ${dayAcceptanceReading(report.accepted)} day=${dayOf} saveDay=${report.saveDayOfMonth} task=${String(taskId)} ` +
        `purpose=${String(purpose.state)}:${String(purpose.reasonCode ?? "-")} ` +
        `gameTime=${String(finalGameTime)} steps=[${report.timelineSteps.join(",")}] gates=[${report.gates.join(",")}] ` +
        `actions=[${report.actions.join(",")}] observations=${report.observations}`,
    );
    return report;
  };
  /**
   * WHETHER THE DAY THIS RUN JUST JUDGED ENDS IT, when the operator asked for that (`--stop-on-day-fail`).
   *
   * A paired round costs about twenty-two minutes, and the day's verdict is in hand after the day itself: four of six measured
   * rounds failed day one and still paid for day two, S3 and S4 (`10e5f634`, `2a38ff31`, `dfee20d0`, `1ab50eeb`), so iterating
   * on day-one planning variance cost twenty-two minutes per sample instead of about eight.
   *
   * ONLY `accepted === false` STOPS ANYTHING. That is a day that was JUDGED and did not achieve its purpose; `null` is a day
   * nobody could judge - a task never spoken, a bridge that disconnected, a sentence that timed out - and a reading this harness
   * could not take must never be the reason a run ends early. A stop already declared by a broken slice is kept as it is, because
   * that is the earlier fact and it is the one a reader needs.
   *
   * ONE SPELLING OF "THE REST OF THIS RUN WILL NOT BE MEASURED": `stoppedBy` is what every later slice already reports through
   * (`not_measured/run_stopped_by:...`), so the night and the memory say which day ended them instead of vanishing from the
   * report, and the second day window's own `stoppedBy === null` guard keeps it from running.
   */
  const stopOnAFailedDay = () => {
    if (stopOnDayFail !== true || stoppedBy !== null) return false;
    const failedDay = dayReports.at(-1) ?? null;
    if (failedDay?.accepted !== false) return false;
    stoppedBy = { slice: `day_${failedDay.dayOf}`, reasonCode: "day_not_accepted" };
    print(
      `PAIRED_DAY_STOP day=${failedDay.dayOf} daysRequested=${days} daysRun=${dayReports.length} reason=stop_on_day_fail`,
    );
    timeline({
      atMs: now() - startedAtMs,
      type: "day_fail_stop",
      payload: {
        dayOf: failedDay.dayOf,
        purpose: failedDay.purpose,
        daysRequested: days,
        daysRun: dayReports.length,
      },
    });
    return true;
  };
  const runsRotationDays =
    speakTheDaysTask ||
    selected.has("s1_attention") ||
    selected.has("s2_claim") ||
    selected.has("s3_night") ||
    selected.has("s4_memory");
  if (runsRotationDays) {
    await runADayOfTheRotation({ dayOf: 1, budgetMs: dayWindowMs });
    stopOnAFailedDay();
  }

  // ---- S2: two independent farmers contend for one container -----------------------------------------------
  await runSlice("s2_claim", async (budgetMs) => {
    // S2'S SUBJECT COMES FROM THE SAME RECORD S1'S DID, not from her observation: S1 has just walked her to a person
    // beside a crop, and a container only appears in her `chests` family within six tiles of where she is NOW.
    const plan = planHostClaimScript({ anchors: pairedAnchors });
    if (plan.contended === null) {
      print(fixtureGapLine("chest_with_item", plan.dropped[0]?.reason ?? "unknown"));
      return judgeConcurrentClaim({ contended: null });
    }
    contendedTile = plan.contended.tile;
    const mark = receipts.length;
    // SHE IS ASKED FIRST, AND THE HOST'S CHEST STEP IS ARMED ONLY ONCE HER OWN REQUEST IS ON THE WIRE. Both sides used to
    // be released at the same instant, which in practice meant the Host's step (milliseconds) decided the world before a
    // model-bound turn could dispatch anything - the slice then reported `one_side_never_dispatched` and measured nothing.
    // The race is still the world's to resolve, not the run's: whoever reaches the container first wins, and it now exists.
    const turnPromise = askCompanion(sliceAllocation("s2_claim", plan.contended));
    const dispatched = await waitForCompanionDispatch({
      receipts,
      fromIndex: mark,
      actionId: "chest_retrieve",
      timeoutMs: Math.min(budgetMs, S2_DISPATCH_WAIT_MS),
      now,
      pollMs,
    });
    timeline({ atMs: now() - startedAtMs, type: "s2_dispatch", payload: dispatched });
    const armed = appendHostPlayerScript(hostPlayerScript, plan.steps);
    if (!armed.ok) {
      print(`PAIRED_FIXTURE_MISSING host_player_stub reason=${armed.reason} arm=${HOST_PLAYER_STUB_LAUNCH}`);
      return judgeConcurrentClaim({ contended: null });
    }
    const stub = await awaitHostPlayerRecords({
      path: hostPlayerScriptRecords,
      seqs: armed.seqs,
      timeoutMs: budgetMs,
      now,
      pollMs,
    });
    await withBudget(turnPromise, budgetMs);
    const hostRecord = stub.records.find((record) => record.action === "chest_take") ?? null;
    const hostSide =
      hostRecord === null
        ? null
        : Object.freeze({
            state: hostRecord.state,
            reasonCode: hostRecord.reasonCode,
            tGameMs: hostRecord.tGameMs,
            evicted: Object.freeze([]),
            targetTile: hostRecord.targetTile,
          });
    const herReceipts = receipts.slice(mark).filter((receipt) => receipt.actionId === "chest_retrieve");
    const companionSide =
      herReceipts.find((receipt) => tileKey(receipt.targetTile) === tileKey(plan.contended.tile)) ??
      herReceipts[0] ??
      null;
    return judgeConcurrentClaim({
      contended: plan.contended,
      host: hostSide,
      companion: companionSide,
      world: await readContendedItemState(observeFn, plan.contended),
    });
  });

  // ---- S5: the gift offer, to the farmer standing beside her ---------------------------------------------------
  await runSlice("s5_gift", async (budgetMs) => {
    // WHETHER THIS LANE GRANTED THE ACTION IS READ BEFORE THE SENTENCE, because it is the profile's fact and not hers:
    // `offer_gift_to_player` is `FarmhandActionLifecycle.Experimental`, so it reaches her tool surface only when the AI
    // profile lists it under `ExperimentalActions`, and the Host answers `capability_not_declared` for an action the Mod's
    // own advertisement does not carry (`game-tools.ts`), which puts no receipt on the wire at all.
    const advertised = Array.isArray(session?.client?.state?.capabilities) ? session.client.state.capabilities : null;
    const granted = advertised === null ? null : advertised.includes("offer_gift_to_player");
    // THE ITEM IS A HINT, NOT A FACT ABOUT HER PACK. The only item this run can name is the one the fixture published in the
    // shared chest, and the Mod re-resolves the slot from the item the request names on the game thread - so if she carries
    // something else she offers that instead, and if she carries nothing it refuses `gift_item_not_held`. The recipient and
    // the slot are hers to read from her own observation (`otherFarmers`, her own pack): the sentence names neither, so the
    // offer is hers rather than the harness's.
    const anchorItem = pairedAnchors?.chest ?? null;
    const mark = receipts.length;
    const turnPromise = askCompanion(
      sliceAllocation("s5_gift", { item: anchorItem?.displayName ?? anchorItem?.itemId ?? null }),
    );
    // WHAT IS WAITED FOR HERE IS THE SETTLEMENT, NOT THE OFFER. The offer frame is `accepted`, which this funnel never
    // publishes, so the first `offer_gift_to_player` receipt is the terminal - and an unanswered proposal is settled by the
    // Mod's own deadline (the Host's 60 s request deadline, `protocol.ts`), not by the end of her turn. So the wait is the
    // slice budget. No Host script step is armed here: the offer asks the other farmer a question, and the fixture's Host
    // lane has no step that answers one, so this run stages no answer and reads what the terminal did without one.
    const settlement = await waitForCompanionDispatch({
      receipts,
      fromIndex: mark,
      actionId: "offer_gift_to_player",
      timeoutMs: budgetMs,
      now,
      pollMs,
    });
    timeline({ atMs: now() - startedAtMs, type: "s5_settlement", payload: { ...settlement, granted } });
    await withBudget(turnPromise, budgetMs);
    return judgeGiftOffer({ receipts, fromIndex: mark, hostAnswered: false, granted });
  });

  // The two co-op readings S3 produces, captured here so the report can state them without re-deriving either.
  let s3HerBedtime = null;
  let s3HostSlept = false;
  const runNightCrossing = (
    nightDayOf,
    budgetMs,
    { minSleepReceiptIndex = 0, minFactIndex = 0, sleepPromptLines = null } = {},
  ) =>
    crossCoopNight({
      budgetMs,
      askCompanion,
      sleepPromptLines: sleepPromptLines ?? sliceAllocation("s3_night"),
      hostPlayerScript,
      hostPlayerScriptRecords,
      appendHostPlayerScript,
      planHostNightScript,
      awaitHostPlayerRecords,
      readHostPlayerRecords,
      readHostNightFromSleepRecord,
      waitForCompanionBedtime,
      shouldArmHostNightAfterBedtime,
      readCompanionNightRecord,
      sleepSettlementReceipts,
      receipts,
      worldFacts,
      observeFn,
      clockOf,
      gameClockHhmmFromMs,
      withBudget,
      now,
      pollMs,
      silenceWaitMs: S3_SILENCE_MS,
      bedtimeWaitMs: S3_BEDTIME_WAIT_MS,
      minSleepReceiptIndex,
      minFactIndex,
      onBedtime:
        nightDayOf === 1
          ? (herBedtime) => {
              s3HerBedtime = herBedtime;
              timeline({ atMs: now() - startedAtMs, type: "s3_her_bedtime", payload: herBedtime });
            }
          : null,
    });

  let dreamerReflection = null;
  let personalAnecdoteResult = null;
  const anecdote = pickPersonalAnecdotePrompt(openingDay);
  let anecdoteSpoken = false;
  if (
    placementRejectionReason === null &&
    stoppedBy === null &&
    hostPlayerScript !== null &&
    selected.has("s4_memory") &&
    typeof session?.closeRuntime === "function"
  ) {
    await withBudget(askCompanion([anecdote.day1Line]), 60_000).catch(() => null);
    anecdoteSpoken = true;
    timeline({ atMs: now() - startedAtMs, type: "anecdote_spoken", payload: { id: anecdote.id } });
  }

  // ---- S3: the co-op night -----------------------------------------------------------------------------------
  const s3Result = await runSlice("s3_night", async (budgetMs) => {
    const night = await runNightCrossing(1, budgetMs);
    if (night.outcome === "not_measured") {
      return verdict("s3_night", "not_measured", night.reasonCode, {
        waitedMs: S3_SILENCE_MS,
        receipts: night.receiptsDelta,
        observes: night.observesDelta,
      });
    }
    if (night.outcome === "failed") {
      return verdict("s3_night", "failed", night.reasonCode, {
        ...night.herBedtime,
        note: "night_ended_before_host_sleep",
      });
    }
    s3HostSlept = night.hostSlept;
    const sleepReceiptsCount = sleepSettlementReceipts().length;
    const receiptCensus = Object.freeze({
      total: receipts.length,
      sleepReceipts: sleepReceiptsCount,
      actions: Object.entries(
        receipts.reduce((tally, receipt) => {
          const key = String(receipt?.actionId ?? "none");
          tally[key] = (tally[key] ?? 0) + 1;
          return tally;
        }, {}),
      )
        .map(([action, count]) => `${action}x${count}`)
        .join(","),
    });
    return judgeCoopNight({
      receiptCensus,
      hostNight: night.hostNight,
      companionNight: night.companionNight,
      hostSleepStep: night.hostSleepStep,
    });
  });

  // ---- DAY TWO: the same window, the rotation's next task, and the gates day two declares ----------------
  // THE DAY STILL RUNS WHEN THE TASK IS NOT SPOKEN: it carries the scheduled dialogue gates, and skipping it would drop them.
  // What changes is the task - `speakTheTask` - and the judgement that follows from it.
  if (runsRotationDays && stoppedBy === null) {
    await runADayOfTheRotation({
      dayOf: 2,
      budgetMs: Math.min(dayWindowMs, SECOND_DAY_WINDOW_MS),
      speakTheTask: speakTheDaysTask,
    });
    stopOnAFailedDay();
  }

  // ---- S4: cross-day recall across a rebuilt session ---------------------------------------------------------
  await runSlice("s4_memory", async (budgetMs) => {
    // THE DAY ROLLED IS HER OWN NIGHT'S ANSWER, IN BOTH SPELLINGS. `day_started` facts never arrive on this client - measured across runs 104-106, its
    // `DayStarted` fires once at save load (the same fact that kept the lifecycle in `AwaitingDayStart`) - so counting only those facts meant S4 could never see a
    // morning that had happened. Her own night record already reads the crossing (`night_ended_*` facts and the `sleep` receipt), which is what S3 is judged on.
    const companionNightForDay = readCompanionNightRecord({
      worldFacts,
      receipts: sleepSettlementReceipts(),
    });
    const dayRolledOver =
      worldDayStartsFromFacts(worldFacts).length > dayStartsAtStart ||
      (companionNightForDay !== null &&
        companionNightForDay !== undefined &&
        companionNightForDay.day !== null &&
        companionNightForDay.day !== undefined);
    // EVERYTHING BEFORE THE BOUNDARY IS DAY ONE, and this copy is taken before it so her own next-day receipts cannot
    // be read as day-one evidence for her own next-day claim.
    const dayOneReceipts = Object.freeze([...receipts]);
    // THE COVENANT WAS SPOKEN IF THE VOICE THAT CARRIED IT SETTLED, read from the channel's own record for that step: "a say succeeded" is not the same fact (runs 38-40 read any
    // `chat_sent` as the covenant and answered `covenantSpoken=true` about a promise nobody made).
    const said =
      covenantVoiceSeqs.size === 0
        ? undefined
        : readHostPlayerRecords(hostPlayerScriptRecords).find(
            (record) => covenantVoiceSeqs.has(record.seq) && record.action === "say" && record.state === "succeeded",
          );
    const covenant = Object.freeze({
      line: COVENANT_LINE,
      subjectTokens: COVENANT_SUBJECT_TOKENS,
      promiseTokens: COVENANT_PROMISE_TOKENS,
      spoken: said !== undefined && said !== null,
      fieldDerivable: covenantIsFieldDerivable(
        COVENANT_LINE,
        // THE FIELD SHE IS ASKED ABOUT IS THE WORLD SHE IS STANDING IN: when `s1_attention` is not one of the day's slices (the daily run plays `s3_night` and `s4_memory`),
        // `s1Observation` is null and the covenant answered `covenant_derivability_unknown` on every run of that shape (measured: runs 38, 39).
        s1Observation ?? (await observeFn().catch(() => null)),
      ),
    });
    // HER NEXT-DAY ANSWER IS WHAT SHE SAID IN THE GAME, not the text her own session produced: the transcript the Player can hear is a `send_multiplayer_chat` receipt, and `produced`
    // is always empty on this path (the run stopped opening turns of its own), which is why every daily run read `no_next_day_turn` whether she answered or not (runs 38-41).
    const herVoiceMark = receipts.length;
    const herPresentationMark = presentationPieces.length;
    const boundaryFactMark = worldFacts.length;
    const s4Prompt = sliceAllocation("s4_memory")[0];
    const crossedBoundary = await crossTheSessionBoundary({
      session,
      sessionFactory,
      config,
      traceDir,
      onFact,
      onCompanionTextPresented,
      onLaunchCreated,
      runtimeRoot,
      continuityId: identity,
      dayRolledOver,
      timeline,
      startedAtMs,
      now,
      print,
      gameReplies: turnsSeen,
    });
    session = crossedBoundary.session;
    sessionGeneration += crossedBoundary.generationDelta;
    dreamerReflection = crossedBoundary.dreamerReflection;
    const sessionBoundary = crossedBoundary.sessionBoundary;
    const s4SessionPath =
      typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : null;
    const s4SessionLineIndex = sessionLineCount(s4SessionPath);
    const s4Deadline = now() + budgetMs;
    await withBudget(askCompanion([s4Prompt]), budgetMs);
    const resolvedS4SessionPath =
      typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : s4SessionPath;
    const herVoiceSoFar = () => {
      const gate = promptDeliveredAtFromSessionJsonl({
        sessionJsonlPath: resolvedS4SessionPath,
        fromLineIndex: s4SessionLineIndex,
        promptText: s4Prompt,
      });
      const minAtMs = gate.gated ? gate.deliveredAtMs : null;
      if (gate.gated && minAtMs === null) return [];
      const chatVoices = receipts
        .slice(herVoiceMark)
        .filter(
          (receipt) =>
            receipt.actionId === "send_multiplayer_chat" &&
            (minAtMs === null || !Number.isFinite(receipt?.atEpochMs) || receipt.atEpochMs >= minAtMs),
        )
        .map(chatTextOfReceipt)
        .filter((text) => typeof text === "string" && text.length > 0);
      const presentedVoices = presentationPieces
        .slice(herPresentationMark)
        .filter((piece) => minAtMs === null || !Number.isFinite(piece?.atMs) || piece.atMs >= minAtMs)
        .map((piece) => String(piece?.text ?? "").trim())
        .filter((text) => text.length > 0);
      return [...new Set([...chatVoices, ...presentedVoices])];
    };
    const speechBase = {
      receipts,
      fromIndex: herVoiceMark,
      presentationPieces,
      fromPresentationIndex: herPresentationMark,
      sessionJsonlPath: resolvedS4SessionPath,
      now,
      pollMs,
    };
    await waitForCompanionSpeech({
      ...speechBase,
      fromSessionLineIndex: s4SessionLineIndex,
      promptText: s4Prompt,
      timeoutMs: Math.min(Math.max(0, s4Deadline - now()), Math.floor(budgetMs / 2)),
    });
    // ASKED TWICE, AND ONLY FOR THE THING THAT IS MISSING. Measured 2026-11-26 (run 50): she answered the first question with `express_emote/succeeded` and no game chat, and a verdict that stops
    // there says `no_next_day_turn` about a companion who did wake up and did answer - with her face. The second voice names the channel the Player cannot hear otherwise, and only it is asked.
    // SILENCE AND A PARTIAL ANSWER ARE THE SAME QUESTION HERE - is the subject there? Measured on run `a5a59ddf`: she answered once naming the promise and not the mossy tree, so
    // `covenantSubjectSaid` was false while `herVoiceSoFar()` was non-empty, and this retry never fired. A partial recall was judged as a complete one.
    const voiceSoFar = herVoiceSoFar();
    const subjectHeard = voiceSoFar.some((text) => COVENANT_SUBJECT_TOKENS.some((token) => text.includes(token)));
    if (!subjectHeard && now() < s4Deadline) {
      const s4RetryLineIndex = sessionLineCount(resolvedS4SessionPath);
      const s4RetryPrompt = "用聊天告诉我：我们昨天说好的那件事是什么？";
      await withBudget(askCompanion([s4RetryPrompt]), Math.max(0, s4Deadline - now()));
      await waitForCompanionSpeech({
        ...speechBase,
        fromSessionLineIndex: s4RetryLineIndex,
        promptText: s4RetryPrompt,
        timeoutMs: Math.max(0, s4Deadline - now()),
      });
    }
    const nextDayTurns = herVoiceSoFar();
    if (anecdoteSpoken && now() < s4Deadline) {
      personalAnecdoteResult = await runPersonalAnecdoteFollowUp({
        anecdote,
        askCompanion,
        waitForCompanionSpeech,
        receipts,
        presentationPieces,
        sessionJsonlPath: resolvedS4SessionPath,
        sessionLineCount,
        chatTextOfReceipt,
        runtimeRoot,
        deadlineMs: s4Deadline,
        withBudget,
        now,
        pollMs,
      });
      timeline({ atMs: now() - startedAtMs, type: "anecdote_recall", payload: personalAnecdoteResult });
    }
    // EITHER SHE NEVER SAW THE LINE OR SHE SAW IT AND SAID NOTHING IN THE GAME, and one run of this census tells them apart: her own observations after the boundary say a turn ran,
    // her receipts say what it did, and the world facts say what reached her.
    const herAfterBoundary = Object.freeze({
      observes: worldFacts
        .slice(boundaryFactMark)
        .filter((fact) => String(fact?.semanticKind ?? fact?.kind ?? "") === "navigation_observe").length,
      receipts: receipts.slice(herVoiceMark).map((receipt) => `${receipt.actionId}/${receipt.state}`),
      facts: worldFacts.slice(boundaryFactMark).map((fact) => String(fact?.semanticKind ?? fact?.kind ?? "none")),
      factsByGeneration: Object.fromEntries(factsByGeneration),
    });
    return judgeCrossDayMemory({
      herAfterBoundary,
      // THE DAY-ONE SUBJECT COMES FROM THE SAME PUBLISHED ANCHORS S1 USES: in the daily shape `s1_attention` never ran, so `s1Anchor` is null and S4 answered
      // `anchor_absent:no_day_one_subject` about a covenant it could never point at (runs 38-40). One plan, both shapes.
      anchor:
        s1Anchor ??
        (await awaitCompanionPlacement({ path: hostPlayerScriptRecords, timeoutMs: 5000, now, pollMs })
          .then((placement) =>
            placement?.confirmed === true
              ? planHostAttentionScript({ anchors: placement.anchors, covenant: COVENANT_LINE }).subject
              : null,
          )
          .catch(() => null)),
      dayOneReceipts,
      companionTurns: nextDayTurns,
      dayRolledOver,
      covenant,
      sessionBoundary,
    });
  });

  // ---- THE TACIT PROBE ----------------------------------------------------------------------------------------------
  // The probe is the module's (`tools/live-run/stardew/tacit-habit-action.mjs`): it owns the sequence, the six gates and the
  // day-two window. This run owns everything it asks for - the scripted player's voice, the night, the boundary rebuild, the
  // receipts and the store - and `tacitSeams` is that handover and nothing else.
  const tacitSeams = {
    askCompanion,
    withBudget,
    now,
    pollMs,
    print,
    timeline,
    startedAtMs,
    runtimeRoot,
    identity,
    receipts,
    presentationPieces,
    sentLines,
    turnsSeen,
    chatTextOfReceipt,
    sessionLineCount,
    readTile,
    hostPlayerScript,
    fixtureGapLine,
    observe: observeFn,
    runNightCrossing,
    crossTheSessionBoundary,
    nightBudgetMs: S3_BEDTIME_WAIT_MS + S3_SILENCE_MS,
    worldDay: () => observedWorldDay,
    observedEventsOf: () => observedEventsFromWorld(worldFacts),
    boundaryContextOf: () => ({
      session,
      sessionFactory,
      config,
      traceDir,
      onFact,
      onCompanionTextPresented,
      onLaunchCreated,
      runtimeRoot,
      continuityId: identity,
      timeline,
      startedAtMs,
      now,
      print,
      gameReplies: turnsSeen,
    }),
    getSession: () => session,
    canRebuild: () => typeof session?.closeRuntime === "function" && typeof sessionFactory === "function",
    rebindSession: (crossed) => {
      session = crossed.session;
      noteSessionSegment(crossed.session);
      sessionGeneration += crossed.generationDelta;
      dreamerReflection ??= crossed.dreamerReflection;
    },
    noteSessionId: (candidate) => noteSessionSegment(candidate),
    contextDbPath: () => findContextDatabase(join(runtimeRoot, "contexts")),
    sessionIds: () => piSessions.list(),
    collectRecallSpans: () => collectMemoryRecallSpansFromRunTraces(runtimeRoot),
    pairedAnchorsOf: () =>
      pairedAnchors ??
      (hostPlayerScriptRecords === null
        ? null
        : (readPlacementHandshake(hostPlayerScriptRecords)?.published?.anchors ?? null)),
  };
  await runSlice("tacit_habit_action", (budgetMs) => runTacitHabitProbe({ ...tacitSeams, budgetMs }));

  // ---- THE EMOTIONAL LAYER ------------------------------------------------------------------------------------------
  // Same seams, different sequence: two warm lines and one cross-world joke on day one, then a bare greeting and one
  // neutral follow-up after the night. The store reading is a raw row dump of THIS continuity's scope because the
  // anti-poisoning gate judges row content, not a projection of it.
  await runSlice("emotional_hook_action", (budgetMs) =>
    runEmotionalHookProbe({
      ...tacitSeams,
      budgetMs,
      readDecisions: () => readAutoSearchRecallDecisions(tacitSeams.contextDbPath(), { sessionIds: piSessions.list() }),
      readMemoryRowsInScope: () => {
        try {
          const db = new PairedSqliteDatabase(tacitSeams.contextDbPath(), { readOnly: true });
          const rows = db
            .prepare("SELECT id, category, content FROM memories WHERE status IN ('active','permanent')")
            .all();
          db.close();
          return { state: "measured", rows };
        } catch (error) {
          return { state: "unavailable", rows: [], reason: String(error?.message ?? error) };
        }
      },
    }),
  );

  // ---- DAYS 3..N (mine depth, farm machine brewing/smelting, etc.) -------------------------------------------
  const extraNightSlice = PAIRED_SLICES.find((entry) => entry.id === "s3_night");
  const nightBudgetMs = (sliceSeconds ?? extraNightSlice.sliceSeconds) * 1_000;
  let lastNightPassed = s3Result?.state === "passed";
  for (let nextDay = 3; runsRotationDays && nextDay <= days; nextDay += 1) {
    if (!lastNightPassed || dayReports.at(-1)?.endedBy === "clock_did_not_advance") break;
    // The same question the slices ask, asked here too: a night crossing is minutes long, and a run whose budget expired during
    // one would otherwise start another.
    if (budgetExhausted({ elapsedMs: now() - startedAtMs, budgetMs: totalBudgetMs ?? 0 }) !== null) break;
    const minSleepReceiptIndex = sleepSettlementReceipts().length;
    const minFactIndex = worldFacts.length;
    const crossing = await runNightCrossing(nextDay - 1, nightBudgetMs, { minSleepReceiptIndex, minFactIndex });
    timeline({
      atMs: now() - startedAtMs,
      type: "paired_night_crossing",
      payload: { fromDay: nextDay - 1, toDay: nextDay, outcome: crossing.outcome, hostSlept: crossing.hostSlept },
    });
    if (crossing.outcome !== "crossed" || crossing.hostSlept !== true || crossing.companionNight === null) {
      lastNightPassed = false;
      break;
    }
    await runADayOfTheRotation({
      dayOf: nextDay,
      budgetMs: Math.min(dayWindowMs, SECOND_DAY_WINDOW_MS),
      speakTheTask: speakTheDaysTask,
    });
    if (stopOnAFailedDay()) break;
  }
  if (runsRotationDays)
    print(
      `PAIRED_ROTATION days=[${dayReports.map((report) => `${report.dayOf}:${report.taskId}:${report.purpose.state}`).join(",")}]` +
        ` distinctTasks=${new Set(dayReports.map((report) => report.taskId)).size}` +
        ` gates=[${dayReports.flatMap((report) => report.gates).join(",")}]`,
    );

  // The fixture is done arming: sealing lets the Host player's channel end when its last step settles (see
  // `sealHostPlayerScript`), and a launch with no arm has nothing to seal.
  sealHostPlayerScript(hostPlayerScript);

  const observedEvents = observedEventsFromWorld(worldFacts);
  const rubric = assessCompanionBehaviourRubric({
    turns: turnsSeen.map((text, index) => ({ turnId: `paired_${index + 1}`, text, observedEvents })),
    runReport: {
      durationSeconds: (now() - startedAtMs) / 1_000,
      traceBytes: { total: traceBytes },
      observationMeasurement: "not_applicable_paired_mode",
    },
  });
  const dayFailure =
    dayReports.find((report) => report.endedBy === "clock_did_not_advance") ??
    dayReports.find((report) => report.accepted === false) ??
    null;
  // A FAILED GATE FAILS THE RUN, BY THE WEIGHT ITS OWN CODE DECLARES (`gate-severity.mjs` holds the history and the rule):
  // advisory readings are published and do not overturn a run, blocking ones do, and one the run could not judge is neither.
  //
  // THE CROSS-SURFACE VERDICT IS ONE OF THOSE GATES. MEASURED on `dfee20d0`: the boundary published the aside while
  // `advisoryGates` listed nothing, because that list was built from the dialogue gates alone - the reading sat in the
  // artifact and in no list a reader scans. `chat_emitted_parenthetical_aside` is a preference the run asked for and did not
  // get (she narrated an action instead of speaking), which is what `advisory` means here.
  const gateWeights = reportGateWeights({
    dialogueResults,
    crossSurfaceGate: dreamerReflection?.chatCrossSurfaceGate,
  });
  const dayReasonCode =
    dayFailure === null
      ? null
      : dayFailure.endedBy === "clock_did_not_advance"
        ? `day_clock_did_not_advance:${dayFailure.dayOf}:${String(dayFailure.finalGameTime)}`
        : `day_purpose_not_achieved:${dayFailure.dayOf}:${String(dayFailure.purpose.state)}:${String(dayFailure.purpose.reasonCode ?? "-")}`;
  // ONE VERDICT, COMPOSED ONCE. `state` and `reasonCode` used to be derived from two different populations, and
  // `multiplayer-loop-b7aa8017` published `state: "blocked"` beside `reasonCode: "all_four_slices_passed"` - a blocking
  // gate could not be judged and the reason named a pass. The four slices passing is now its own field.
  // NOT `verdict`: this function also binds `verdict` to the historian rubric inside its own `try`, and the report read the
  // rubric's object for `allSlicesPassed`/`blockingGate`/`reasonCode` - a run verdict that was never initialised (TDZ).
  const runVerdict = resolvePairedRunVerdict({
    placementRejectionReason,
    slices: results,
    dayFailureReason: dayReasonCode,
    failedGate: gateWeights.failed,
    notMeasuredGates: gateWeights.notMeasured ?? [],
  });
  const state = runVerdict.state;
  // THE MEMORY AND PROMPT-CACHE LEDGER, once per paired run.
  //
  // The paired run crosses a session boundary on ONE continuity identity, which is the only topology in this repository
  // where durable memory is shared while the conversation is not - so the funnel this publishes (`memories`,
  // `historian_runs`, `notes`, `primers`, `dream_runs`) is the WP-C/WP-D evidence a Chat or Game session cannot supply.
  // The project scope is resolved from the store's own `session_projects` rows by this run's own continuity suffix;
  // a store that cannot name it reports `not_measured` and reads nothing globally.
  // THE RECORDS THIS RUN WROTE, IN ORDER. The last one is the handle the run still holds, which is what the program
  // receipts below are about. Every reading AROUND it is the run's own: the tool and friction counters, the delivery
  // account and the observation usage all describe every segment (see `collectPairedWholeRunReadings`), because a
  // cold-start segment read alone answers "she never observed anything" about a run that observed all day.
  const sessionJsonlPathsOfTheRun = sessionJsonlPaths();
  const sessionJsonlPath = sessionJsonlPathsOfTheRun.at(-1) ?? null;
  const wholeRunReadings = collectPairedWholeRunReadings({
    sessionJsonlPaths: sessionJsonlPathsOfTheRun,
    // THE HOST SPEAKS THROUGH THE SUBPROCESS ITS TURN RAN IN: one entry per segment, so the delivery account
    // reconciles the run's bubbles against the run's records rather than the last two turns of them.
    segmentHostStderrTexts: sessionSegments.hostStderrTexts(),
    hostLogText: resolveHostLog(traceDir),
    runDir: runtimeRoot,
    contextsRoot: join(runtimeRoot, "contexts"),
    sessionId: sessionIdFromSessionRecord(sessionJsonlPath) ?? null,
    continuityId: identity,
  });
  const programOutcomes = await collectPairedProgramOutcomes(session?.client, sessionJsonlPath);
  const programExecutions = programExecutionRows(programOutcomes);
  const memoryLedger = wholeRunReadings.memoryLedger;
  console.error("PAIRED_MEMORY_LEDGER", describeMemoryCacheLedger(memoryLedger), JSON.stringify(memoryLedger));
  // THE SHARED MONITORS, READ FROM THIS RUN`S OWN ARTIFACTS. The single-player run publishes the Host log`s five accounts,
  // the tool cadence and the cost of its model turns; the paired run published none of them, so the two topologies could not
  // be compared on the numbers a reader quotes. Each reading names its own absence rather than publishing a zero.
  const sharedReadings = collectPairedSharedReadings({
    hostLog: wholeRunReadings.hostLog.length > 0 ? wholeRunReadings.hostLog : null,
    presentationPieces,
    window: { startedAtMs, endedAtMs: now() },
    turnStartedAtMs: lastTurnStartedAtMs,
    sessionJsonlPaths: sessionJsonlPathsOfTheRun,
    receipts,
    facts: worldFacts,
    programExecutions,
    endedAtMs: now() - startedAtMs,
  });
  // THE ACTION MIX, THROUGH THE LANE'S OWN MODULE.
  const actionBreadth = await measureActionBreadth({
    // THE PAIRED LANE'S OWN SCENARIO NAME. The baseline table is keyed by scenario and `null` matched no entry, so the
    // reading stopped at `not_measured:no_baseline_for_scenario:none` on a run whose census had already been accepted
    // (measured 2026-11-30, `paired-verify-33`). `multiday_routine` is the single-player lane's reference and must not
    // be borrowed: it is a different task set, so a comparison against it would be a verdict about nothing.
    scenario: PAIRED_BREADTH_SCENARIO,
    attempted: receipts
      .map((receipt) => receipt?.actionId)
      // A LINE SHE SAID IS NOT A GAMEPLAY ACTION: the single-player lane's receipts never carry chat, so counting it here
      // made every run that answered a player `narrow:excluded_action_attempted:send_multiplayer_chat` (measured
      // `paired-verify-41`) - a verdict about the ruler, not about her day.
      .filter((id) => typeof id === "string" && !PAIRED_DIALOGUE_ACTIONS.has(id)),
    succeeded: receipts
      .filter((receipt) => receipt?.state === "succeeded")
      .map((receipt) => receipt?.actionId)
      .filter((id) => typeof id === "string" && !PAIRED_DIALOGUE_ACTIONS.has(id)),
    executions: receipts.length,
    actionRows: receipts
      .filter((receipt) => !PAIRED_DIALOGUE_ACTIONS.has(receipt?.actionId))
      .map((receipt) => ({ action: receipt?.actionId ?? null, state: receipt?.state ?? null })),
    programRows: programExecutions,
    // THE DENOMINATOR, from this run's own observations: without a census the breadth reading is
    // `not_measured:no_snapshot_census`, so the one number that answers "was this family ever offered" never reaches
    // a reader. The shape is the module's own (`snapshots`, `families`, `source`).
    census: (() => {
      const census = summarizeSnapshotCensus(snapshotSamples);
      return {
        // The module counts SNAPSHOTS it was handed; `summarizeSnapshotCensus` reports its own tallies, and passing one
        // of those as the population left `measureActionBreadth` answering `not_measured:no_snapshot_census` on a run
        // that had recorded 1484109ms of them (measured 2026-11-30, `paired-verify-32`).
        snapshots: snapshotSamples.length,
        // The module reads OBJECTS (`{ family, rows }`), not family names: handed `publishedFamilies` it rejected the
        // census and answered `not_measured:no_snapshot_census` on a run that had recorded hundreds of them (measured
        // 2026-11-30, `paired-verify-32`). `rows` is the largest population the family was ever seen with.
        families: (census.families ?? [])
          .filter((entry) => typeof entry?.family === "string" && Number.isInteger(entry?.maxRows))
          .map((entry) => ({ family: entry.family, rows: entry.maxRows })),
        source: "paired-snapshot-census",
      };
    })(),
  }).catch((error) =>
    unmeasuredActionBreadth({
      scenario: PAIRED_BREADTH_SCENARIO,
      code: `action_breadth_unreadable:${error instanceof Error ? error.message : String(error)}`,
      attempted: new Set(receipts.map((receipt) => receipt?.actionId).filter(Boolean)).size,
      succeeded: receipts.filter((receipt) => receipt?.state === "succeeded").length,
    }),
  );
  if (String(actionBreadth?.verdict ?? "").startsWith("narrow:"))
    print(
      `PAIRED_ACTION_BREADTH ${JSON.stringify({ verdict: actionBreadth.verdict, families: actionBreadth.families })}`,
    );
  // BOTH HALVES OF THE EXECUTION RECORD: this run's flat receipts and the journal rows its own programs produced,
  // against the dispatch counts the Mod reported. ok: false means the bundle is missing executions it claimed.
  const executionTrace = executionTraceInvariant({
    actionTrace: receipts.map((receipt) => ({ action: receipt?.actionId ?? null, state: receipt?.state ?? null })),
    programOutcomes,
    programRows: programExecutions,
  });
  // The artifact the run executed, checked against the tree that produced it.
  const artifactFreshness = await assessLiveRunArtifactFreshness({ repositoryRoot: join(process.cwd()) });
  if (artifactFreshness.stale === true)
    print(
      `PAIRED_ARTIFACT_STALE ${JSON.stringify({ rule: artifactFreshness.rule, reason: artifactFreshness.reason })}`,
    );
  // Every compartment this run sealed, judged by the historian's own obligations. A corpus with nothing in it is
  // reported as such (checkHistorianRubric states the verdict itself) rather than as a silent pass.
  const contextDbPath = findContextDatabase(join(runtimeRoot, "contexts"));
  const historianRubric = (() => {
    try {
      if (contextDbPath === null) return Object.freeze({ state: "not_measured", reason: "context_db_not_found" });
      const database = new PairedSqliteDatabase(contextDbPath, { readOnly: true });
      const rows = database.prepare("SELECT sequence, title, p1, p2, p3, p4 FROM compartments ORDER BY sequence").all();
      database.close();
      const verdict = checkHistorianRubric(
        rows.map((row) => ({
          sequence: row.sequence,
          title: typeof row.title === "string" ? row.title : "",
          tiers: [row.p1, row.p2, row.p3, row.p4].map((tier) => (typeof tier === "string" ? tier : "")),
        })),
      );
      return Object.freeze({ state: "measured", ...verdict });
    } catch (error) {
      return Object.freeze({
        state: "not_measured",
        reason: `historian_rubric_unreadable:${error instanceof Error ? error.message : String(error)}`,
      });
    }
  })();
  // DID SHE ASK ABOUT A RECTANGLE? The day names a shape (three wide, twenty long) and the observation surface
  // can answer any rectangle tile by tile, so this reading is the difference between planning the strip and
  // tilling whatever the neighbourhood list offered. Measured 2026-11-30: the run that asked once got a false
  // zero, and the next run never asked again and tilled a 15x9 blob.
  const readingsWithBreadth = Object.freeze({
    // EVERY SEGMENT'S RECORD, not the handle the run still holds: read alone, the cold-start segment said
    // `observeCalls 0` about a run that made 30 of them (see `collectPairedWholeRunReadings`).
    observationUsage: wholeRunReadings.observationUsage,
    ...sharedReadings,
    actionBreadth,
    executionTrace,
    artifactFreshness,
    // The bubble population the run presented, and the pieces the assembler refused as speech (named by index and code
    // rather than dropped), so a delivery reading and a speech reading share one denominator.
    historianRubric,
    // THE TWO READINGS THE SINGLE LANE HAS HAD SINCE round40, in the FINISHED artifact as well as the checkpoint: a
    // memory series read only when a run was killed would be a reading that exists exactly when nobody can act on it.
    hostMemory: summarizeHostMemory({
      samples: hostMemorySeries.turns.length,
      startRssMb: hostMemorySeries.turns[0]?.rssMb ?? null,
      minRssMb: hostMemorySeries.turns.length === 0 ? null : Math.min(...hostMemorySeries.turns.map((t) => t.rssMb)),
      maxRssMb: hostMemorySeries.turns.length === 0 ? null : Math.max(...hostMemorySeries.turns.map((t) => t.rssMb)),
      minFreeMb: null,
      turns: hostMemorySeries.turns,
      omitted: hostMemorySeries.turnsOmitted,
    }),
    reclamation: reclamationRecord({}),
    providerPreflight: providerPreflightReading,
    // THE FINISHED REPORT PUBLISHES IT TOO. It was wired into the checkpoint only, so a run that EXITED lost the reading it had
    // been writing every minute - the same record-not-published defect this lane has now closed six times (`hostMemory`,
    // `reclamation`, `dayWallClockMs`, the patch facts, `armed`/`spoken`, and this one). Measured on the run that started
    // before the fix: the checkpoint carried `interactionValue` and `readings` did not.
    interactionValue: interactionValueReading(presentationPieces, observedEvents),
    snapshotCensus: summarizeSnapshotCensus(snapshotSamples),
    // DID THE NIGHT CROSS, from her own sleep dispatches: the witness is the pair's receipts, not a script's watch
    // (`design/operations/paired-live-instrumentation.md`). No sleep dispatch is a named answer, not a missing reading.
    nightVerdict: judgeUncrossedNight({ witnesses: sleepWitnessesFromReceipts(receipts) }),
    // ONE ENTRY PER PLAYER LINE: the window it opened and the answer that closed it, from `dialogueResults` rather than
    // recomputed, so the report cannot disagree with the gate it judged.
    turnSettled: Object.freeze(dialogueResults.map((entry) => entry.turn).filter((turn) => turn !== undefined)),
    // THE WAITS, in the shape the single-player lane publishes: the provider's three boundaries are recorded as
    // unavailable rather than as zero (this runner has no provider callback either), and the world wait is the
    // dispatch-to-settle time the cadence account already measures - one derivation, published where a reader
    // comparing the two lanes expects it.
    waits: Object.freeze({
      unavailable: Object.freeze(["provider.request", "provider.first_token", "provider.done"]),
      world: sharedReadings.actionCadence?.execMs ?? null,
      tool: null,
    }),
    presentationDelivery: Object.freeze({
      ...readDeliveredBubbles(presentationPieces),
      // HOW CLOSE TOGETHER, not only how many: the single lane's metronome gate needs this and had nothing to read here.
      cadence: readBubbleCadence(presentationPieces),
      turnsSeen: turnsSeen.length,
      chatReceipts: receipts.filter((receipt) => receipt?.actionId === "send_multiplayer_chat").length,
    }),
    // THE SAME MANIFEST THE CHECKPOINT WRITES. It was wired into `readings.partial.json` only, so a run that
    // FINISHED lost the list of files it produced - the opposite of the reading's purpose. Measured 2026-11-30:
    // `paired-verify-43`'s report carried 15 readings and `evidenceBundle` was not one of them.
    evidenceBundle: describeEvidenceBundle(dirname(traceDir)),
  });
  // EVERY DAY IS JUDGED OVER ITS OWN RECEIPTS, from its own start mark to the next day's: a window that closes in the
  // evening does not end her day, and the work between that close and the crossing belongs to the day it finished.
  const judgedDays = Object.freeze(
    judgeDaysOverTheirSpans({
      days: dayReports,
      receipts,
      judge: (taskId, own, day) => judgeTaskPurpose(taskId, own, dayObservations.get(day.dayOf)),
    }).map((entry) =>
      Object.freeze({
        // EVERY FIELD THE DAY JUDGE PRODUCED, and nothing it did not. This was an allow-list, and it lost a fact four times:
        // hostMemory and reclamation (044777ce0), dayWallClockMs (78a3b3b85), and the patch facts themselves (run 69: seven
        // occupied band tiles that a reader could quote from purpose.detail but not count). An allow-list of fields that must
        // mirror another object's fields is a rule nobody can keep, so the projection is the day record itself: a field the
        // judge grows reaches the artifact by existing, and there is no second list to forget it in.
        ...entry,
        accepted: entry.purpose?.state === "achieved",
      }),
    ),
  );
  // THE DAYS THIS RUN DID NOT PAY FOR, NAMED RATHER THAN MISSING. `--days N` is a REQUEST: a run that stopped at day one (or
  // that never crossed a night, or that used up its caller's budget) has fewer day reports than it was asked for, and a shorter
  // array reads as a run that was only ever asked for one day. `accepted: null` is the same word a day nobody could judge gets;
  // it is never `false`, because a day that never happened did not fail anything.
  const notRunReasonCode =
    stoppedBy !== null
      ? `run_stopped_by:${stoppedBy.slice}:${stoppedBy.reasonCode}`
      : (budgetExhausted({ elapsedMs: now() - startedAtMs, budgetMs: totalBudgetMs ?? 0 }) ??
        `night_did_not_pass:${String(s3Result?.state ?? "s3_night_not_selected")}`);
  const daysNotRun = Object.freeze(
    Array.from({ length: Math.max(0, days - dayReports.length) }, (_, index) =>
      Object.freeze({
        dayOf: dayReports.length + index + 1,
        state: "not_run",
        accepted: null,
        reasonCode: notRunReasonCode,
      }),
    ),
  );
  const report = Object.freeze({
    state,
    // THE PREFERENCES THE RUN ASKED FOR AND DID NOT GET, kept beside the verdict so an advisory failure is still a
    // reading a person can act on - it just does not overturn a run whose blocking questions passed.
    advisoryGates: Object.freeze(gateWeights.advisory),
    notMeasuredGates: Object.freeze(gateWeights.notMeasured ?? []),
    // THE SLICES' OWN VERDICT, SEPARATE FROM THE RUN'S. It used to be the fallback `reasonCode`, so a blocked run printed
    // `all_four_slices_passed` and a reader scanning one field read a pass.
    allSlicesPassed: runVerdict.allSlicesPassed,
    blockingGate: runVerdict.blockingGate,
    reasonCode: runVerdict.reasonCode,
    // HOW MANY DAYS WERE ASKED FOR AND HOW MANY RAN, beside the days themselves: a two-day request that stopped at day one is
    // one number a reader must not have to derive by counting array entries, and the two spellings answer different questions.
    daysRequested: days,
    daysRun: dayReports.length,
    days: Object.freeze([...judgedDays, ...daysNotRun]),
    durationSeconds: (now() - startedAtMs) / 1_000,
    slices: Object.freeze([...results]),
    topology: topologyFacts(),
    counts: Object.freeze({
      receipts: receipts.length,
      // THE ACTION MIX, ARCHIVED. Every reading that compares this run against a baseline (breadth, family coverage)
      // is computed from the receipts, and they were never written down - so after a run finished nothing could be
      // recomputed or used to record a reference (measured 2026-11-30: `paired-verify-33`'s breadth reading ended at
      // `no_baseline_for_scenario` and its receipts were gone).
      byAction: Object.freeze(
        Object.fromEntries(
          [
            ...receipts
              .map((receipt) => receipt?.actionId)
              .filter((actionId) => typeof actionId === "string")
              .reduce((tally, actionId) => tally.set(actionId, (tally.get(actionId) ?? 0) + 1), new Map()),
          ].sort(([left], [right]) => left.localeCompare(right)),
        ),
      ),
      worldFacts: worldFacts.length,
      dayStarts: worldDayStartsFromFacts(worldFacts).length,
      contendedTile: tileKey(contendedTile),
      hostPlayerRecords: readHostPlayerRecords(hostPlayerScriptRecords).length,
    }),
    traceBytes,
    rubric,
    // Recorded, not blocking: the six §4 metrics and the three red lines this run's own store and session imply.
    memoryLedger,
    dreamerReflection,
    chatCrossSurface: dreamerReflection?.chatCrossSurface ?? null,
    memoryRecall: summarizeMemoryRecall({
      turns: dialogueResults.map((entry, index) => ({
        turnSeq: index + 1,
        gateId: entry.gateId,
        prompt: entry.turn?.prompt ?? null,
        // THE GATE LINE BINDS, IT DOES NOT WITNESS: nothing in this runtime records the prompt a provider received, so
        // `assembledPrompt` stays null and the attribution names `producer_span` instead of a constant pretending to be
        // the delivered prompt (see the witness table in `paired-memory-recall-attribution.mjs`).
        assembledPrompt: null,
        transcript: entry.turnTranscript ?? null,
      })),
      collectRecallSpans: () => collectMemoryRecallSpansFromRunTraces(runtimeRoot),
      decisions: readAutoSearchRecallDecisions(contextDbPath, { sessionIds: piSessions.list() }),
    }),
    personalAnecdote: personalAnecdoteResult,
    // THE READINGS THE SINGLE-PLAYER RUN ALREADY PUBLISHES, from the shared modules (`tools/lib/host-log-accounts.mjs`,
    // `tool-timing.mjs`, `action-cadence.mjs`, `run-cost-account.mjs`, `morning-liveness.mjs`, `system-findings.mjs`).
    readings: readingsWithBreadth,
    // THE TWO FACTS A CO-OP RUN ADDS BESIDE THE SINGLE-PLAYER ONES, each read from records this run already keeps:
    // every line spoken through the Host player's own script, and whether the Host lay down after HER night began
    // (the follow) rather than before it (the race).
    multiplayer: (() => {
      speechLedger.reconcileAll({ receipts, presentationPieces });
      const modLogText = smapiLogPaths()
        .map((path) => readModLogSource(path).text)
        .filter((text) => text.length > 0)
        .join("\n");
      const speechSummary = summarizeSpeechDelivery({
        exchanges: speechLedger.list(),
        presentationPieces,
        modLogText,
      });
      return Object.freeze({
        armedLines: spokeCount,
        arrivedLines: dialogueResults.filter((entry) => entry?.reply?.arrived === true).length,
        speechDelivery: speechSummary,
        taskLinesArmed: dayMaxLineArmed.filter((armed) => armed === true).length,
        taskLinesArrived: dayLineArrivalCount(),
        askedGates: dialogueResults.length,
        herBedtime: s3HerBedtime,
        hostSleptAfterHerBedtime: s3HerBedtime?.ready === true && s3HostSlept === true,
        concurrentOnTheGameClock: describeConcurrentClock({
          hostRecords: readHostPlayerRecords(hostPlayerScriptRecords),
          receipts,
        }),
      });
    })(),
  });
  clearInterval(readingsCheckpoint);
  writeReadingsCheckpoint();
  writeFileSync(join(traceDir, "paired-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  // THE BUNDLE IS COMPUTED TWICE ON PURPOSE, because `trace/paired-report.json` is one of the files it examines: the first
  // pass cannot see the file this same statement is about to create, so it reported it `absent`. Measured
  // `multiplayer-loop-fbfeb709` (2026-12-09): the finished report's own `evidenceBundle.absent` listed
  // `trace/paired-report.json`. A manifest that names its own report missing is worse than no manifest - a reader checks the
  // list, sees a hole, and cannot tell an unwritten file from a miscount. Writing once, re-reading the directory, and writing
  // the corrected bundle back is the only way the list describes the directory that exists.
  const withEvidence = Object.freeze({
    ...report,
    readings: Object.freeze({ ...report.readings, evidenceBundle: describeEvidenceBundle(dirname(traceDir)) }),
  });
  writeFileSync(join(traceDir, "paired-report.json"), `${JSON.stringify(withEvidence, null, 2)}\n`);
  console.log(`PAIRED_TOPOLOGY ${JSON.stringify(withEvidence.topology)}`);
  console.log(`PAIRED_RESULT ${JSON.stringify(withEvidence)}`);
  if (typeof session?.dispose === "function") session.dispose();
  return withEvidence;
}

/**
 * Where the contended item is now, read back from the world rather than from either side's record.
 *
 * Three answers and nothing else: `item_evicted` (the container no longer holds it), `item_still_there`, or null when
 * the container could not be read at all - which the judge reports as `world_fact_absent` rather than assuming the
 * take happened.
 */
async function readContendedItemState(observe, contended) {
  if (contended === null || contended === undefined || contended.itemId === null) return null;
  let after;
  try {
    after = await observe();
  } catch {
    return null;
  }
  const row = Array.isArray(after?.chests) ? after.chests.find((entry) => entry?.chestId === contended.chestId) : null;
  if (row === null || row === undefined) return null;
  const stillHeld = Array.isArray(row.items)
    ? row.items.some((item) => item?.qualifiedItemId === contended.itemId)
    : null;
  if (stillHeld === null) return null;
  return stillHeld ? "item_still_there" : "item_evicted";
}

/**
 * Wait for her ANSWER, as a chat line.
 *
 * A gate judges what she SAID, and a line she typed is the only place she says it: her `send_multiplayer_chat`
 * receipt carries the words, her turn having been opened by the teammate's question rather than by this process.
 */
function sessionLineCount(sessionJsonlPath) {
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0 || !existsSync(sessionJsonlPath)) return 0;
  try {
    const raw = readFileSync(sessionJsonlPath, "utf8");
    return raw.length === 0 ? 0 : raw.split(/\r?\n/u).filter((line) => line.length > 0).length;
  } catch {
    return 0;
  }
}

export { hostPlayerScriptStoppedReply, promptDeliveredAtFromSessionJsonl, waitForCompanionSpeech };

/**
 * The single lane's own assessment of what she said, imported rather than re-derived.
 *
 * <p>
 * `assessCompanionInteraction` grades a player-facing summary (empty, too long, a receipt's wire format read aloud) and the paired
 * artifact carried no such reading at all - so the lane that speaks more than the single one could not be asked whether its speech
 * was MORE readable. One function, so the checkpoint and the finished report cannot disagree about it.
 * </p>
 */
export function observedEventsFromWorld(worldFacts = []) {
  const facts = (Array.isArray(worldFacts) ? worldFacts : []).map((fact) => ({
    worldFactKind: fact?.kind ?? fact?.semanticKind ?? null,
  }));
  return readObservedEvents({ facts });
}

export function interactionValueReading(presentationPieces, observedEvents = []) {
  // THE UNIT IS THE BUBBLE, NOT THE RUN. The single lane hands this gate ONE turn's summary, and its cap is about a
  // player-facing line; joining a whole run's bubbles made a normal run read `summary_too_long` at 147 characters across many
  // lines (measured on `paired-verify-72`'s own checkpoint, before this was read). A bubble is the paired lane's unit of speech.
  const bubbles = (Array.isArray(presentationPieces) ? presentationPieces : [])
    .map((piece) => (typeof piece?.text === "string" ? piece.text : null))
    .filter((text) => typeof text === "string" && text.trim().length > 0);
  if (bubbles.length === 0) return Object.freeze({ state: "not_measured", reason: "no_bubble_text_presented" });
  const assessed = bubbles.map((text) => assessCompanionInteraction(text, observedEvents));
  const reasons = assessed.flatMap((reading) => reading.reasons ?? []);
  const counts = reasons.reduce((tally, reason) => ({ ...tally, [reason]: (tally[reason] ?? 0) + 1 }), {});
  // A LONG BUBBLE IS MEASURED, NOT CONVICTED. `paired-verify-73` and `-74` each carried one bubble of 217 / 224 characters and this
  // gate's `summary_too_long` counted it as a failure - but the bubble's clamp is the SURFACE's own and is visible on screen
  // (`integrations/stardew/CompanionBubble.cs`, `host/src/companion-delivery-pacing.ts`: "the bubble's clamp is the surface's own,
  // visible on screen and not a loss"), which is the same reading that retired `MAXIMUM_SPOKEN_CHARACTERS` as a ceiling. Length
  // travels as an ADVISORY beside a pass; a machine token is the only thing here that is hers to answer for.
  const blocking = reasons.filter((reason) => reason !== "summary_too_long");
  return Object.freeze({
    state: "measured",
    unit: "bubbles",
    examined: assessed.length,
    flagged: assessed.filter((reading) => (reading.reasons ?? []).some((reason) => reason !== "summary_too_long"))
      .length,
    passed: blocking.length === 0,
    reasons: Object.freeze([...new Set(blocking)]),
    advisory: Object.freeze([...new Set(reasons.filter((reason) => reason === "summary_too_long"))]),
    counts: Object.freeze(counts),
    longestCharacters: Math.max(...bubbles.map((text) => [...text].length)),
  });
}

/**
 * What one day's acceptance says, in three spellings rather than two.
 *
 * `accepted` is `purpose.state === "achieved"`, so `false` is a MEASURED answer: the day was judged and it did not achieve its
 * purpose. The slice line used to print `not_measured` for it, which is the one thing it is not - `paired-verify-71` announced
 * `PAIRED_DAY not_measured day=1` beside `purpose=not_achieved`, telling a reader the run could not measure a day it had just
 * judged. Absence keeps its own word.
 */
export function dayAcceptanceReading(accepted) {
  if (accepted === true) return "accepted";
  if (accepted === false) return "not_accepted";
  return "not_measured";
}

/** The words one `send_multiplayer_chat` receipt carried, or null when the receipt kept none. */
function chatTextOfReceipt(receipt) {
  const direct = receipt?.payload?.text ?? receipt?.evidence?.text ?? null;
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  // THE EVIDENCE ARRIVES AS AN OBJECT (`{detail}`) on this wire and as a string in the fixtures: reading only the string
  // made every real chat receipt look wordless, and S4 then called a companion who had answered "acted without speaking" (run 52).
  const evidence =
    typeof receipt.evidence === "string"
      ? receipt.evidence
      : typeof receipt?.evidence?.detail === "string"
        ? receipt.evidence.detail
        : "";
  const match = /(?:^|;)text=([^;]*)/u.exec(evidence);
  return match === null ? null : match[1].trim() || null;
}

function declaredStop(sliceVerdict) {
  // ONLY A BROKEN SLICE STOPS THE RUN. A behavioural verdict (`late`, `acted_away_from_the_other_farmer`) is a fact
  // ABOUT HER, not a reason the other three slices cannot be measured - and stopping there is exactly how one
  // unanswered turn hid S2, S3 and S4 behind `run_stopped_by`. A slice that could not be set up says `not_measured`
  // and never reaches this function.
  const reasonCode = String(sliceVerdict.reasonCode ?? "");
  if (!reasonCode.startsWith("slice_error:")) return null;
  return { slice: sliceVerdict.slice, reasonCode };
}

if (import.meta.main) {
  const options = readPairedOptions();
  if (typeof options.traceDir !== "string" || options.traceDir.length === 0) {
    console.log(`PAIRED_RESULT ${JSON.stringify({ state: "blocked", reasonCode: "paired_trace_dir_required" })}`);
    process.exitCode = 2;
  } else {
    // THE ARTIFACT IS ASKED FOR BEFORE ANYTHING IS OPENED, because the fact it carries is asked for at the END of a run:
    // `judgeTaskPurpose` loads `host/dist-test/games/stardew/stardew-completion-contracts.js` when it meets the day's first
    // `succeeded` receipt, through `purposeReceipts` in `tools/lib/day-shortfall-facts.mjs`, so an artifact that was never
    // built reports `host_dist_test_artifact_absent` from inside the day - after this process launched, opened its session
    // and spent it.
    // An absent artifact is `stale: true, reason: "artifact_missing"`, and the reason code says which fact was wrong.
    const artifactFreshnessBeforeTheSession = await assessLiveRunArtifactFreshness({
      repositoryRoot: join(process.cwd()),
    });
    if (artifactFreshnessBeforeTheSession.stale === true) {
      console.log(
        `PAIRED_RESULT ${JSON.stringify({
          state: "blocked",
          reasonCode: `live_run_artifact_stale:${artifactFreshnessBeforeTheSession.reason}`,
        })}`,
      );
      process.exitCode = 2;
    } else {
      const config = await readNativeClientConfig();
      const report = await runPairedLiveRun({ config, ...options });
      // Every fact is on disk by this line, and the product runtime keeps handles open (bridge socket, timers) - the
      // same reason the multiplayer loop exits explicitly instead of letting the driver time it out.
      process.exit(report.state === "passed" ? 0 : report.state === "failed" ? 1 : 2);
    }
  }
}

/**
 * The cross-surface gate in the shape `gateWeightsFrom` reads, or null when it has nothing to publish.
 *
 * A FAILED CROSS-SURFACE READING IS AN ADVISORY GATE, not a blocking one: MEASURED on `dfee20d0`, her Chat reply carried a
 * parenthetical aside - a preference about how she speaks rather than a player denied an answer - while the rest of the run
 * was sound. A `passed` gate publishes nothing, because this list is a list of failures. `not_measured` publishes nothing
 * either: a reading nobody took is already named on the gate itself (`chat_cross_surface_not_measured`), and a failure list
 * is not the place to say that.
 */
export function crossSurfaceGateEntry(gate) {
  if (gate === null || gate === undefined || gate.state !== "failed") return null;
  return Object.freeze({
    gateId: gate.gateId,
    judged: Object.freeze({ pass: false, reason: gate.reasonCode ?? null, severity: "advisory" }),
  });
}
/**
 * The weights the FINISHED REPORT publishes, from the dialogue gates AND the cross-surface one.
 *
 * The report site is one line inside a four-thousand-line function, so the mapping lives here where a test can drive it: the
 * failure this closes was not a wrong mapping but a population that never included the reading.
 */
export function reportGateWeights({ dialogueResults, crossSurfaceGate }) {
  const entry = crossSurfaceGateEntry(crossSurfaceGate);
  return gateWeightsFrom(entry === null ? dialogueResults : [...dialogueResults, entry]);
}

/**
 * Whether the day's own readings say it can no longer be finished with what she holds.
 *
 * <p>
 * The two facts are the day's, never her pace: ground that was turned and not sown (`tilled_not_sown:<n>`, which
 * `day-shortfall-facts.mjs` mints whenever tiles were tilled and left empty) AND a supply that cannot cover them (a seed
 * ledger whose `left=0`, or a `seed_supply:` reading naming why no counter is open). MEASURED on `1ab50eeb`:
 * `tilled_not_sown:29`, `seed_ledger:(O)433:…left=0`, `seed_ledger:(O)472:…left=0`, `seed_supply:no_shop_open` - and
 * nothing in the run was allowed to say so while she cleared weeds.
 * </p>
 *
 * <p>
 * BOTH HALVES ARE REQUIRED. `tilled_not_sown` alone is a day in progress (she may still be walking to the seed), and a spent
 * ledger alone is a day that sowed everything it turned. Only the pair says the remaining ground cannot be sown today - and an
 * OPEN counter selling seed vetoes it, because a day that can still buy seed can still finish.
 * </p>
 *
 * <p>
 * IT READS THE DAY'S FACTS AND NEVER THE JUDGE'S VERDICT: `shortfallFacts` is
 * `readDayShortfallFacts({ taskId, receipts, observations })`, the same array the wake line is built from. A verdict is
 * the grading criterion's reading of the day, and this module deciding her afternoon from it is the wire
 * `gates/product/check-oracle-isolation.mjs` exists to keep cut.
 * </p>
 */
/** A game clock as minutes since midnight, `HHMM` read as written - the same arithmetic the rest of this file uses. */
function clockMinutes(hhmm) {
  return Math.floor(Number(hhmm) / 100) * 60 + (Number(hhmm) % 100);
}

export function dayCanNoLongerFinish(shortfallFacts, hhmm = null) {
  const factors = Array.isArray(shortfallFacts) ? shortfallFacts.map((factor) => String(factor)) : [];
  const tilledNotSown = factors.some((factor) => factor.startsWith("tilled_not_sown:"));
  // AN OPEN COUNTER IS SUPPLY, NOT ITS ABSENCE - AND ONLY WHILE THE READING IS CURRENT. MEASURED on round 12 (`7d0055b5`): the day carried
  // `seed_supply:混合种子` beside `seed_ledger:(O)472:…left=0` and `tilled_not_sown:42`, and the first version of this rule read the
  // `seed_supply:` prefix as "no counter is open" - so it declared a day unfinishable while a shop was standing there selling seed.
  // The producer spells the two answers differently (`seedSupplyUnused` in `day-shortfall-facts.mjs`): `no_shop_open` when
  // nothing is open, `not_observed` when the pack was never read, and one row per OPEN shop otherwise.
  //
  // THE OTHER DIRECTION HAS NOW BEEN MEASURED TOO (`cd46ecef`): an UNSTAMPED row vetoed the claim at 23:00 on a reading taken in the
  // morning, so the day was called reachable for hours after the counter shut and nothing spoke. Shop rows now carry the hour they
  // were read at (`seed_supply:<name>@<hhmm>`, or `@unknown` when the reading had none), and only a reading inside
  // `SUPPLY_READING_FRESH_MINUTES` of the day's clock counts as an open counter. An hour we cannot read is not evidence of an open
  // shop, so it does not veto.
  const openSupply = factors.some((factor) => {
    if (!factor.startsWith("seed_supply:")) return false;
    if (factor === "seed_supply:no_shop_open" || factor === "seed_supply:not_observed") return false;
    const readAt = /@(\d{4})$/u.exec(factor)?.[1];
    if (readAt === undefined) return false;
    if (!Number.isFinite(hhmm)) return false;
    return Math.abs(clockMinutes(hhmm) - clockMinutes(Number(readAt))) <= SUPPLY_READING_FRESH_MINUTES;
  });
  const counterShut = factors.includes("seed_supply:no_shop_open");
  const ledgerSpent = factors.some((factor) => factor.startsWith("seed_ledger:") && factor.includes("left=0"));
  return tilledNotSown && !openSupply && (counterShut || ledgerSpent);
}

/**
 * Whether the day's ground has run ahead of the seed in her hand: tilled tiles left unsown, and every seed ledger empty.
 *
 * <p>
 * A SECOND TRIGGER, DELIBERATELY NOT THE FIRST ONE. `dayCanNoLongerFinish` asks whether the day is still reachable, and a shop
 * open selling seed answers YES - which is why that rule stayed silent on `multiplayer-loop-cd46ecef` (28 tiles tilled, bag
 * empty, 混合种子 on a counter, `day_purpose_restated = 0` for the last two hours) and on `1ab50eeb` before it (29 tiles,
 * 17:50). This predicate answers a different question and asserts nothing about reachability: the bag is empty AND there is
 * ground waiting for it. Both halves are read from the day's own shortfall facts, so the sentence spoken from them is the same
 * facts `morningStallNudgeLines` already builds.
 * </p>
 * <p>
 * THE DIRECTIONS THAT MUST STAY QUIET: seed still in hand (a day she is working), an empty bag with no tilled ground, and a
 * reading with no ledger at all. A ledger line is the only witness that the bag was read, so "no ledger" is not "empty bag".
 * </p>
 */
/**
 * THIRD TRIGGER: the criterion's own AREA still has ground to finish, whatever the bag holds.
 *
 * <p>
 * MEASURED `multiplayer-loop-9b1ffad1` (round 32): 59 of 60, and the day's own facts said exactly what was left -
 * `seed_ledger:(O)472:防风草种子:sown=59;bought=45;left=1`, `tillable_not_tilled:1`, `seed_held_unplanted:1@59/60` - one
 * tile to turn and one seed in hand to finish with. `day_purpose_restated` was 0 for the whole day: `dayCanNoLongerFinish`
 * was silent because a seed remained, and `dayIsAheadOfItsSupply` was silent because the bag was not empty. Both rules were
 * right about their own questions, and the day ended one tile short with nothing said.
 * </p>
 * <p>
 * So this reads the two facts that name the ground itself - `tillable_not_tilled:<n>` (tiles of the criterion's area never
 * turned) and `tilled_not_sown:<n>` (turned and bare) - and answers only that one is above zero. It does not name a task, a
 * tile or a remedy: the sentence is still built by `morningStallNudgeLines` from these same facts, and a day whose area is
 * finished says nothing here even if its bag is full.
 * </p>
 */
/**
 * THE READINGS A DAY S JUDGEMENT READS: the rolling window, plus the newest reading that carried shop rows.
 *
 * <p>
 * MEASURED multiplayer-loop-c0b12182 (round 33): 283 snapshots published openNow:true and the day still said
 * seed_supply:not_observed from 18:00 on, because observations keeps only the last eight readings and every one of them was
 * taken on the farm, where the family publishes no rows. The producer answers from the newest reading that CARRIED rows, so the
 * folded entry goes LAST - and it is the reading itself, hour included, never a synthesized marker: a marker would let the
 * sentence claim a counter is open without saying when it was read.
 * </p>
 */
export function daySupplyObservations(observations, foldedSupplyReading = null) {
  const window = Array.isArray(observations) ? observations : [];
  if (foldedSupplyReading === null || foldedSupplyReading === undefined) return window;
  const rows = foldedSupplyReading.seedSupply;
  if (!Array.isArray(rows) || rows.length === 0) return window;
  return [...window, foldedSupplyReading];
}

export function dayHasGroundLeft(shortfallFacts = []) {
  const facts = Array.isArray(shortfallFacts) ? shortfallFacts.filter((fact) => typeof fact === "string") : [];
  return facts.some((fact) => {
    const match = /^(?:tillable_not_tilled|tilled_not_sown):(\d+)$/u.exec(fact);
    return match !== null && Number(match[1]) > 0;
  });
}

export function dayIsAheadOfItsSupply(shortfallFacts = []) {
  const facts = Array.isArray(shortfallFacts) ? shortfallFacts.filter((fact) => typeof fact === "string") : [];
  const ledgers = facts.filter((fact) => fact.startsWith("seed_ledger:"));
  if (ledgers.length === 0) return false;
  if (!ledgers.every((fact) => /left=0$/u.test(fact))) return false;
  return facts.some((fact) => fact.startsWith("tilled_not_sown:"));
}
