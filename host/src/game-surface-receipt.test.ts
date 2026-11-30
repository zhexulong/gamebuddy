import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
  planProgramId,
  planSettlementNote,
} from "./body-program-script.js";
import {
  planExecutionPhase,
  planStateNote,
  planWorkAnswer,
} from "./continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js";
import { MAX_GAME_SNAPSHOT_PROJECTION_BYTES } from "./snapshot-projection.js";
import { LOOKUP_SUBJECTS, MY_WORK_NODE_BUCKETS } from "./game-lookup.js";
import { settledProgramAnswer, MAX_SETTLED_FAILURE_CHARS } from "./program-settlement-digest.js";
import { type PlanAnswerNode, planBatchAnswer } from "./program-status-wait.js";
import {
  BODY_PROGRAM_NODE_STATE_VERDICTS,
  type Snapshot,
  validateBodyProgramStatusResult,
} from "./protocol.js";
import { boundObservedSnapshot } from "./stardew-observation-budget.js";
import { readSourceShape } from "./test-support/source-shape.test-support.js";

/**
 * `a_receipt_reads_like_the_harness_it_runs_in:<site>`.
 *
 * <p>
 * THE PRODUCT OWNER'S OWN WORDS: *"body-program receipts should follow pi-aft - ideally almost exactly the same, only a
 * few words swapped."* The harness's receipts say `Applied 1 edit to src/foo.ts` and `Error: oldString not found in x.ts`
 * - one line, what happened, to what, and how much, and nothing else. The plan tool used to answer with a paragraph: *"3
 * nodes, and the settlement arrives as its own message - a fact - once the last node reaches a terminal state, the same
 * answer comes back until then, and `stardew_action_program_status` `waitMs` only holds a turn until that moment."* It
 * answered a question nobody asked, described the delivery of a message instead of the outcome of the call, and told her
 * to stop and wait. A settled plan then reported `2 of 3 done, 1 rejected`: a count with no name under it, so "which
 * seed on which tile, and what did the game say" lived only in twenty rows nobody was handed.
 * </p>
 *
 * <p>
 * THE POPULATION IS DERIVED, NOT LISTED. Every node state the wire declares (`BODY_PROGRAM_NODE_STATES`) is driven through
 * the settlement reader the status tool answers from (`planBatchAnswer` -> `settledProgramAnswer`), so a state added on
 * the game side is examined here without anyone editing this frame; the accepted answer is produced by the product's own
 * `planSettlementNote`; and the long plan (a failure past the row bound) is derived from `MAX_SETTLED_DIGEST_NODES`.
 * </p>
 *
 * <p>
 * THE THREE PROPERTIES, one per answer: it states what happened and to what and how much (its head names the population
 * and its target, and every step that did not do what it was told is named under it), it is ONE LINE, and it contains no
 * sentence about a message, a turn, or a wait. The verdict line is `answers examined A · one-line O · names-failures F ·
 * tells-her-to-wait W`; `W > 0` fails naming the answer and the sentence, and a zero population is blocked, never green.
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT EXAMINE, stated rather than implied: the observation tools' answers (`stardew_observe`,
 * `stardew_look_up`, the world map) are JSON of the world with no sentence this Host authored, and the world book's are
 * JSON of the book, so the class this gate covers - a sentence about a future message - cannot appear in them. The two
 * answers that DO carry Host prose about a plan are the accepted answer and the settled ledger, and both are here.
 * `plan-wired-below` asserts the two are still the answers the mounted tools return, so this gate cannot pass because
 * its subject left the surface.
 * </p>
 */

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const materializerPath =
  "continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts";
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

/** What a receipt may never say: a sentence about the future, about a message, about a turn, or about waiting. */
const TELLS_HER_TO_WAIT =
  /\b(?:messages?|facts?|turns?|waitMs|wait|waits|waiting|polls?|polling|later|soon|arrives?|arriving|until|eventually|comes back)\b/iu;

/** One step that did not do what it was told, as the answer's own rows state it - what a receipt must NAME. */
type NotDone = Readonly<{ actionId: string; reasonCode: string }>;

/** One answer the Game surface writes, and the failures it is owed. */
type Receipt = Readonly<{
  /** `<tool>:<what the answer is>` - the name a failure prints. */
  site: string;
  /** The text the model reads. */
  text: string;
  /** The steps that did not do what they were told, taken from the rows the answer was composed over. */
  notDone: readonly NotDone[];
  /** The failures the answer itself names. */
  named: readonly string[];
}>;

/** The sentences of one line of text, so a paragraph is countable and not a matter of taste. */
function sentencesOf(text: string): readonly string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

/** The sentence that tells her about a future message, a turn or a wait, or `null` when the answer has none. */
export function tellsHerToWait(text: string): string | null {
  return sentencesOf(text).find((sentence) => TELLS_HER_TO_WAIT.test(sentence)) ?? null;
}

/** The failure a receipt owes and does not name, or `null` when every one of them is on it. */
function unnamedFailure(receipt: Receipt): string | null {
  if (receipt.named.length !== receipt.notDone.length)
    return (
      `${String(receipt.named.length)} of ${String(receipt.notDone.length)} named, ` +
      "so a step that did not happen is only a number"
    );
  for (const step of receipt.notDone) {
    const named = receipt.named.some(
      (line) => line.includes(step.actionId) && (step.reasonCode === "" || line.includes(step.reasonCode)),
    );
    if (!named) return `${step.actionId}:${step.reasonCode === "" ? "no_code" : step.reasonCode} is not named`;
  }
  return null;
}

/**
 * How long one line of a receipt may be.
 *
 * The bound is the digest's own (`MAX_SETTLED_FAILURE_CHARS`, the widest single line the product composes: an action, a
 * tile and a reason). A line past it is not a receipt any more - it is the paragraph this gate was written for (258
 * characters about a message that would arrive), which is exactly what has to be red here.
 */
const MAX_RECEIPT_LINE_CHARS = MAX_SETTLED_FAILURE_CHARS;

/** One line, in the harness's register: no field of the answer is a paragraph. */
function isOneLine(text: string): boolean {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .every((line) => line.length <= MAX_RECEIPT_LINE_CHARS && sentencesOf(line).length === 1);
}

/** A plan node as the compiler writes it: the action, and the tile its arguments name. */
function planNode(position: number, actionId = "till_soil", x = 60, y = 18): PlanAnswerNode {
  return {
    nodeId: `n${String(position).padStart(2, "0")}`,
    actionId,
    arguments: {
      x: { type: "integer", canonicalValue: String(x) },
      y: { type: "integer", canonicalValue: String(y) },
    },
  };
}

/** One journal row: the Mod's own state, and the code it refuses or fails under. */
type JournalRow = Readonly<{
  nodeId: string;
  state: string;
  rejectionCode?: string;
  failureCode?: string;
  recoveryDiagnostic?: string;
}>;

/**
 * The reason a row of a given state carries, in the field the Mod writes it in.
 *
 * `rejectionCode` and `failureCode` are two fields for one question (`plan-status-wait.ts` reads both), so a state is
 * given the code its own layer would write rather than one code for all of them.
 */
function rowReason(state: string): Readonly<{ rejectionCode?: string; failureCode?: string }> {
  if (state === "rejected") return { rejectionCode: "seed_not_owned_in_slot" };
  if (state === "failed") return { failureCode: "no_native_path" };
  return {};
}

/** The settled answer for a plan whose middle step is in `state`, read through the reader the status tool answers from. */
function settledReceipt(state: string): Receipt {
  const compiled = [planNode(0), planNode(1, "plant_seed", 61, 19), planNode(2, "water_crop", 62, 20)];
  const rows: JournalRow[] = compiled.map((node, index) => ({
    nodeId: node.nodeId,
    state: index === 1 ? state : "succeeded",
    ...(index === 1 ? rowReason(state) : {}),
  }));
  return settledFrom("plan_receipt", state, compiled, rows);
}

/**
 * The settled answer for a journal that says NOTHING about a step: the Host's own unreadable row.
 *
 * Derived rather than written down - the row is absent from the journal, so the state the digest reports for it is the
 * digest's own answer, and this frame never spells it.
 */
function settledUnreadableReceipt(): Receipt {
  const compiled = [planNode(0), planNode(1, "plant_seed", 61, 19)];
  return settledFrom("plan_unreadable", "succeeded", compiled, [{ nodeId: "n00", state: "succeeded" }]);
}

/** One settled answer and the rows it was composed over, as the gate's `Receipt`. */
function settledFrom(
  programId: string,
  state: string,
  compiled: readonly PlanAnswerNode[],
  rows: readonly JournalRow[],
): Receipt {
  const answer = settledProgramAnswer(
    planBatchAnswer(compiled, { programId, state, catalogRevision: 3, stopEpoch: 0, nodes: rows }),
  );
  // THE STEPS THIS PLAN DID NOT GET DONE, from the two things the answer was composed over: the nodes the caller wrote
  // and the rows the journal holds. A node the journal does not mention is one the digest answers as unreadable, so it
  // is in this population too - derived from the join, never from a list of states written here.
  const journal = new Map(rows.map((row) => [row.nodeId, row] as const));
  const notDone = compiled.flatMap((node) => {
    const row = journal.get(node.nodeId);
    const settled = row?.state ?? "unreadable";
    if (settled === "succeeded") return [];
    return [Object.freeze({ actionId: node.actionId, reasonCode: row?.rejectionCode ?? row?.failureCode ?? "" })];
  });
  return Object.freeze({
    site: `stardew_action_program_status:settled:${programId}`,
    text: [answer.summary, ...answer.failures].join("\n"),
    notDone: Object.freeze(notDone),
    named: answer.failures,
  });
}

/** A plan longer than the row bound whose LAST step failed: the failure the twenty shown rows cannot carry. */
function settledPastTheRowBoundReceipt(): Receipt {
  const compiled = Array.from({ length: 25 }, (_unused, index) => planNode(index, "harvest_crop"));
  const rows: JournalRow[] = compiled.map((node) => ({ nodeId: node.nodeId, state: "succeeded" }));
  rows[24] = { nodeId: compiled[24]!.nodeId, state: "failed", failureCode: "crop_not_ready" };
  return settledFrom("plan_long", "failed", compiled, rows);
}

/** The accepted plan answer, in both sizes a singular/plural count can be wrong about. */
function acceptedReceipt(nodeCount: number): Receipt {
  return Object.freeze({
    site: `stardew_plan_work:accepted:${String(nodeCount)}_nodes`,
    text: planSettlementNote(nodeCount, "plan_2f9c41ab"),
    notDone: Object.freeze([]),
    named: Object.freeze([]),
  });
}

/** Every answer this gate examines, derived from the wire's own declaration of what a settled node can be. */
function receipts(): readonly Receipt[] {
  // A settlement only exists for a node that STOPPED: the "moving" states are what a running plan looks like, and the
  // digest never renders one. The filter is the declaration's own verdict, so a state added on the game side arrives
  // here with its verdict rather than needing this line edited.
  const stopped = Object.entries(BODY_PROGRAM_NODE_STATE_VERDICTS)
    .filter(([, verdict]) => verdict !== "moving")
    .map(([state]) => state);
  return Object.freeze([
    acceptedReceipt(1),
    acceptedReceipt(16),
    ...stopped.map(settledReceipt),
    settledUnreadableReceipt(),
    settledPastTheRowBoundReceipt(),
  ]);
}

type ReceiptVerdict = Readonly<{
  examined: number;
  oneLine: number;
  namesFailures: number;
  tellsHerToWait: number;
  findings: readonly string[];
  report: string;
}>;

function receiptVerdict(population: readonly Receipt[] = receipts()): ReceiptVerdict {
  const findings: string[] = [];
  let oneLine = 0;
  let namesFailures = 0;
  let waits = 0;
  for (const receipt of population) {
    if (isOneLine(receipt.text)) oneLine += 1;
    else findings.push(`a_receipt_reads_like_the_harness_it_runs_in:${receipt.site} - it is a paragraph`);
    const unnamed = unnamedFailure(receipt);
    if (unnamed === null) namesFailures += 1;
    else findings.push(`a_receipt_reads_like_the_harness_it_runs_in:${receipt.site} - ${unnamed}`);
    const sentence = tellsHerToWait(receipt.text);
    if (sentence === null) continue;
    waits += 1;
    findings.push(`a_receipt_reads_like_the_harness_it_runs_in:${receipt.site} - it tells her to wait: ${sentence}`);
  }
  return Object.freeze({
    examined: population.length,
    oneLine,
    namesFailures,
    tellsHerToWait: waits,
    findings: Object.freeze(findings),
    report: `answers examined ${String(population.length)} · one-line ${String(oneLine)} · names-failures ${String(
      namesFailures,
    )} · tells-her-to-wait ${String(waits)}`,
  });
}

test("a_receipt_reads_like_the_harness_it_runs_in: every plan answer is one line and names what did not happen", () => {
  const verdict = receiptVerdict();
  // A gate whose population is empty agrees with itself: the state union, the bound and the accepted answer are all
  // derived, so a zero here means a derivation broke rather than that there was nothing to check.
  // A gate whose population is empty agrees with itself: every state the wire calls STOPPED is examined, plus the
  // accepted answer, the unreadable row and the plan past the row bound, so a population at the bare state count means a
  // derivation broke rather than that there was nothing to check.
  const stoppedStates = Object.values(BODY_PROGRAM_NODE_STATE_VERDICTS).filter(
    (verdict) => verdict !== "moving",
  ).length;
  assert.ok(verdict.examined > stoppedStates, `blocked: ${verdict.report}`);
  assert.deepEqual(verdict.findings, [], verdict.report);
  assert.equal(verdict.tellsHerToWait, 0, verdict.report);
  assert.equal(verdict.oneLine, verdict.examined, verdict.report);
  assert.equal(verdict.namesFailures, verdict.examined, verdict.report);
  assert.match(verdict.report, /^answers examined \d+ · one-line \d+ · names-failures \d+ · tells-her-to-wait \d+$/u);
});

/**
 * THE RED CASE, KEPT: the paragraph this gate was written for.
 *
 * Verbatim from `planSettlementNote` before this change (`host/src/body-program-script.ts`), which is what the accepted
 * answer said on every plan the surface accepted. It is here as the guard's own falsifier - if the words of this
 * sentence stop making the gate red, the gate has stopped reading the property it claims.
 */
const THE_PARAGRAPH_THIS_REPLACED =
  "3 nodes, and the settlement arrives as its own message - a fact - once the last node reaches a terminal state, the " +
  "same answer comes back until then, and `stardew_action_program_status` `waitMs` only holds a turn until that moment.";

test("the answer that describes a message arriving is RED, naming the sentence", () => {
  const verdict = receiptVerdict([
    Object.freeze({
      site: "stardew_plan_work:accepted:before_this_change",
      text: THE_PARAGRAPH_THIS_REPLACED,
      notDone: Object.freeze([]),
      named: Object.freeze([]),
    }),
  ]);
  assert.equal(verdict.tellsHerToWait, 1, verdict.report);
  assert.equal(verdict.oneLine, 0, "and it was a paragraph, which the one-line count says too");
  assert.deepEqual(verdict.findings, [
    "a_receipt_reads_like_the_harness_it_runs_in:stardew_plan_work:accepted:before_this_change - it is a paragraph",
    `a_receipt_reads_like_the_harness_it_runs_in:stardew_plan_work:accepted:before_this_change - it tells her to wait: ${THE_PARAGRAPH_THIS_REPLACED}`,
  ]);
});

test("a settled answer that counts a failure without naming it is RED, and the missing step is the one printed", () => {
  const settled = settledReceipt("rejected");
  const verdict = receiptVerdict([
    Object.freeze({ ...settled, site: "stardew_action_program_status:settled:unnamed", named: Object.freeze([]) }),
  ]);
  assert.equal(verdict.namesFailures, 0, verdict.report);
  assert.deepEqual(verdict.findings, [
    "a_receipt_reads_like_the_harness_it_runs_in:stardew_action_program_status:settled:unnamed - 0 of 1 named, so a step that did not happen is only a number",
  ]);
});

test("a settled answer that re-learns to describe the future is RED", () => {
  const settled = settledReceipt("failed");
  const verdict = receiptVerdict([
    Object.freeze({
      ...settled,
      site: "stardew_action_program_status:settled:future",
      text: `${settled.text}\nThe rest arrives as a message.`,
    }),
  ]);
  assert.equal(verdict.tellsHerToWait, 1, verdict.report);
  assert.match(verdict.findings.join("\n"), /it tells her to wait: The rest arrives as a message\./u);
});

/**
 * THE SUBJECT IS STILL ON THE SURFACE.
 *
 * A gate that passes because the answer it watches disappeared is the failure mode it exists to prevent: the accepted
 * answer must still be built by `planWorkAnswer` from the compiler's own program, must still carry `planSettlementNote`,
 * and a stopped programme must still be answered from the ledger the digest minted (`settledProgramAnswer`), not from a
 * second rendering written at the tool. The fields the answer may NOT carry are named too, because "it is bounded" is
 * also a statement about what left it.
 */
test("plan answers are still the ones the mounted tools return", () => {
  const { shape } = readSourceShape(resolve(hostRoot, "src", materializerPath));
  assert.match(shape, /settlementNote: planSettlementNote\(nodeCount, programId\)/u);
  assert.match(shape, /settlement\.settled\(params\.programId\)/u);
  // The tool composes the answer from the compiler's own program and the batch's own rows, in one function, so the size
  // of what the model reads is a property of `planWorkAnswer` and not of a call site's mood.
  assert.match(shape, /planDetails\(\s*planWorkAnswer\(\{ compiled, programId, submitted: code, accepted, answer, beside \}\)/u);
  // WHAT IT SAYS: the acceptance, the program, the state of the compile, the counts over the whole program, the failures
  // with their population, the one next step, and the settlement in the harness's register.
  for (const field of [
    "accepted,",
    "submitted,",
    "planStatus: compiled.status,",
    "programId,",
    "snapshotRevision: compiled.snapshotRevision,",
    "counts,",
    "failures: failures.lines,",
    "failuresCount: failures.total,",
    "failuresOmitted: failures.total - failures.lines.length,",
    "executionPhase: planExecutionPhase(answer.settled, compiled.status),",
    "settled: answer.settled,",
    "remaining: answer.remaining,",
  ])
    assert.ok(shape.includes(field), `the plan answer must state ${field}`);
  assert.match(
    shape,
    /\.\.\.\(failures\.total === 0 \? \{\} : \{ nextStep \}\)/u,
    "exactly one next step, and only when there is a failure to take it from",
  );
  // AND WHAT IT MAY NOT: the node array, the Mod's status snapshot and the observation are three readers' work, reached by
  // the `programId` this answer carries.
  assert.ok(!shape.includes("nodes: answer.nodes,"), "the node array left the answer for `stardew_action_program_status`");
  assert.ok(!shape.includes("status: settled.result,"), "the Mod's status snapshot is a second spelling of those rows");
  assert.ok(!shape.includes("writePlanWorldSnapshot") && !shape.includes("readPlanWorldSnapshot"), "the observation left the answer for `stardew_observe`, reader and all");
  assert.ok(!shape.includes("observationBudget"), "and so did the budget block that observation carried");
  // THE ID IS THE HANDLE, so the reader it names must still be keyed by it.
  assert.match(shape, /const request = \{ programId: params\.programId \};/u);
  assert.match(shape, /toolResult\(\s*tracked\.result,/u);
});

test("in-flight and partial plan state notes are one-line, never tell her to wait, and distinguish execution phases", () => {
  assert.equal(planExecutionPhase(true, "compiled"), "settled_terminal");
  assert.equal(planExecutionPhase(true, "partial"), "settled_partial_with_dropped_steps");
  assert.equal(planExecutionPhase(false, "compiled"), "in_flight_not_done");
  assert.equal(planExecutionPhase(false, "partial"), "in_flight_partial_not_done");

  const nodes = [
    { index: 0, actionId: "ship_item", state: "running" as const },
    { index: 1, actionId: "ship_item", state: "pending" as const },
    { index: 2, actionId: "ship_item", state: "pending" as const },
  ];
  const notes = [
    Object.freeze({
      site: "stardew_plan_work:in_flight",
      text: planStateNote(
        { settled: false, remaining: 3, nodes },
        { status: "compiled" } as Parameters<typeof planStateNote>[1],
      ),
      notDone: Object.freeze([]),
      named: Object.freeze([]),
    }),
    Object.freeze({
      site: "stardew_plan_work:in_flight_partial",
      text: planStateNote(
        { settled: false, remaining: 1, nodes: [nodes[0]!] },
        { status: "partial", droppedCount: 1 } as Parameters<typeof planStateNote>[1],
      ),
      notDone: Object.freeze([]),
      named: Object.freeze([]),
    }),
    Object.freeze({
      site: "stardew_plan_work:settled_partial",
      text: planStateNote(
        { settled: true, remaining: 0, nodes: [nodes[0]!] },
        { status: "partial", droppedCount: 2 } as Parameters<typeof planStateNote>[1],
      ),
      notDone: Object.freeze([]),
      named: Object.freeze([]),
    }),
  ];
  const verdict = receiptVerdict(notes);
  assert.deepEqual(verdict.findings, [], verdict.report);
  assert.equal(verdict.tellsHerToWait, 0, verdict.report);
  assert.equal(verdict.oneLine, 3, verdict.report);
});

/**
 * `a_plan_answer_is_a_bounded_slice:<site>` - the answer to one submission, held to its own ceiling.
 *
 * <p>
 * MEASURED IN RUN 55, from that run's artifacts: `stardew_plan_work` answered 49 submissions with about 2 MB of tool-result
 * text - 46% of a 4,314,999-byte session - in 43 results over 20 KB, the four largest 76, 64, 61 and 56 KB. Every byte of
 * it was the program the caller had just written, echoed back: `nodes[]` with each row's `evidence` and
 * `postconditionVerification` (two fields whose producer bound is 4,096 characters each), the Mod's whole status snapshot
 * beside the same rows again, and a fresh observation of the world. Magic Context then folded that mass and kept a title,
 * so the one thing the run needed to remember - `3 wide by 20 long, 60 tiles` - was gone inside five minutes.
 * </p>
 *
 * <p>
 * THE THREE PROPERTIES, one per question the answer is for. It answers "was this accepted, what settled, what failed and
 * why, what next" and nothing about the program's own shape; every list it does carry states the population it came from;
 * and what it leaves out is still readable by id, because the Mod's journal is keyed by `programId` and
 * `stardew_action_program_status` answers that key verbatim.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE PRODUCER'S. Each case is a script compiled by `compilePlanScript` against the surface's own
 * generated declaration, read by the real `planBatchAnswer` over a journal payload that `validateBodyProgramStatusResult`
 * accepts, and identified by the real `planProgramId`. The cases are the shapes run 55 actually carried: the 3x20 soil
 * patch the plan wrote (60 nodes), a plan inside the recipe's own step count, a plan whose journal rows carry the
 * 4,096-character proof fields, and a plan that bound every reading it could from the submit-moment snapshot.
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT DRIVE, said rather than implied: the tool's own port call. `stardew_action_program_status` answers
 * `port.status({ programId })` unchanged - pinned by "plan answers are still the ones the mounted tools return" below - so
 * the journal payload this file validates IS what that tool returns, and reading it here is reading the same bytes.
 * </p>
 */

const SURFACE = (
  JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as {
    actions: readonly Readonly<{
      actionId: string;
      lifecycle: string;
      kind: string;
      argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[] }>>;
      outputFacts?: Readonly<Record<string, string>>;
    }>[];
  }
).actions;

const PLAN_ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle as Parameters<typeof planActionsFromRegistrations>[0][number]["lifecycle"],
      kind: action.kind as Parameters<typeof planActionsFromRegistrations>[0][number]["kind"],
      ...(action.argumentSchema === undefined
        ? {}
        : { descriptor: { argumentSchema: action.argumentSchema, outputFacts: action.outputFacts ?? {} } }),
    }),
  ),
);

/** The world a plan reads: the farm, standing at the corner of the patch. Nothing here is a plan's own fact. */
function planSnapshot(overrides: Readonly<Record<string, unknown>> = {}): Snapshot {
  return {
    revision: 52,
    location: "Farm",
    tile: { x: 58, y: 18 },
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: ["till_soil", "plant_seed"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    ...overrides,
  } as unknown as Snapshot;
}

/**
 * The 3x20 patch `plan_35`-shaped work is written for: three tiles wide, twenty long, and nothing already under the Hoe.
 *
 * Derived from two numbers rather than listed, so the plan's own size is the product's statement about it and the row set
 * cannot be short of it: a row the loop does not see is a step no compiler could write.
 */
function soilPatch(width: number, length: number): readonly Readonly<Record<string, unknown>>[] {
  return Array.from({ length: width * length }, (_unused, index) => ({
    x: 58 + (index % width),
    y: 18 + Math.floor(index / width),
    hoeDirt: false,
    blockX: 58,
    blockY: 18,
    blockW: width,
    blockH: length,
  }));
}

/** The loop the recipe teaches, over the family it teaches it over. */
const SOIL_LOOP = "for (const tile of snapshot.soilTiles ?? []) builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });";

/** One journal row for one compiled node: the Mod's own state, and the proof fields it may carry. */
function journalRow(
  node: Readonly<{ nodeId: string; actionId: string }>,
  state: string,
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return { nodeId: node.nodeId, actionId: node.actionId, state, nodeAttempt: 1, admissionAttempt: 1, ...extra };
}

/** A `BodyProgramStatusResult` the wire accepts: the payload `stardew_action_program_status` answers by id. */
type JournalPayload = Readonly<{ code: "found"; snapshot: Readonly<Record<string, unknown>> }>;

function journalFor(
  programId: string,
  state: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): JournalPayload {
  const payload = {
    code: "found",
    snapshot: {
      programId,
      state,
      catalogRevision: 1,
      stopEpoch: 0,
      eventHighWater: rows.length * 4,
      nodes: rows,
    },
    programs: null,
    programCount: 1,
  };
  assert.equal(
    validateBodyProgramStatusResult(payload),
    null,
    `${programId}: the payload this gate reads must be one the wire accepts`,
  );
  return payload as unknown as JournalPayload;
}

/** What one submission answered, and the numbers the three properties are read from. */
type PlanAnswerCase = Readonly<{
  /** `<tool>:<what the plan is>` - the name a failure prints. */
  site: string;
  /** The nodes the submitted program carries, by id, from the compiler's own program. */
  nodeIds: readonly string[];
  /** The bytes of the text the model reads (`planDetails` serialises this object). */
  bytes: number;
  answer: Readonly<Record<string, unknown>>;
  counts: Readonly<Record<string, number>>;
  /** The journal payload the same `programId` answers with: the handle `stardew_action_program_status` reads. */
  journal: JournalPayload;
  /** What the answer was composed FROM, so the falsifier below measures the same program rather than a different one. */
  before: Readonly<Record<string, unknown>>;
}>;

function planAnswerCase(
  site: string,
  options: Readonly<{
    script: string;
    snapshot?: Readonly<Record<string, unknown>>;
    rowOf: (node: Readonly<{ nodeId: string; actionId: string }>, index: number) => Readonly<Record<string, unknown>>;
    state?: string;
    beside?: Readonly<Record<string, unknown>>;
  }>,
): PlanAnswerCase {
  const compiled: CompiledPlan = compilePlanScript(
    { script: options.script },
    { snapshot: planSnapshot(options.snapshot), actions: PLAN_ACTIONS },
  );
  if (compiled.status === "refused") assert.fail(`${site}: the surface refused the script - ${compiled.reasonCode}`);
  const nodes = compiled.program.nodes;
  const programId = planProgramId("plan_answer_gate", compiled.snapshotRevision, nodes);
  const rows = nodes.map((node, index) => options.rowOf(node, index));
  const journal = journalFor(programId, options.state ?? "succeeded", rows);
  const batch = planBatchAnswer(nodes, journal.snapshot);
  const beside = options.beside ?? { waited: false };
  const published = planWorkAnswer({ compiled, programId, submitted: "accepted", accepted: true, answer: batch, beside });
  return Object.freeze({
    site,
    nodeIds: Object.freeze(nodes.map((node) => node.nodeId)),
    bytes: Buffer.byteLength(JSON.stringify(published), "utf8"),
    answer: published,
    counts: (published.counts as Readonly<Record<string, number>> | undefined) ?? EMPTY_COUNTS,
    journal,
    before: planWorkAnswer({
      compiled,
      programId,
      submitted: "accepted",
      accepted: true,
      answer: batch,
      beside: preChangeBeside(batch, journal),
    }),
  });
}

/** The `beside` the held arm passes today: what the wait proved, and nothing about the program. */
const HELD_BESIDE = Object.freeze({
  waited: Object.freeze({
    terminality: "active",
    unreadable: null,
    snapshotChanged: true,
    unsettled: null,
    settled: false,
    waitedMs: 6_000,
  }),
  waitReason: "hold_ceiling",
});

/** The proof fields' producer bound (`MAX_BODY_PROGRAM_PROOF_LENGTH`): the size a journal row really may carry. */
const PROOF_FIELD_CHARS = 4_096;

/** One proof field at that bound, spelled the way the Mod writes one: a table, not a sentence. */
const AT_THE_PROOF_BOUND = `tile=58,18;${"proved_effect;".repeat(PROOF_FIELD_CHARS / 14).slice(0, PROOF_FIELD_CHARS - 11)}`;

/** Every submission this gate examines. */
function planAnswerCases(): readonly PlanAnswerCase[] {
  const allSucceeded = (node: Readonly<{ nodeId: string; actionId: string }>): Readonly<Record<string, unknown>> =>
    journalRow(node, "succeeded");
  return Object.freeze([
    // RUN 55'S OWN SHAPE: the 3x20 patch - sixty tiles, sixty steps, one program.
    planAnswerCase("stardew_plan_work:3x20_soil_patch", {
      script: SOIL_LOOP,
      snapshot: { soilTiles: soilPatch(3, 20) },
      rowOf: allSucceeded,
    }),
    // A plan inside the recipe's own step count, settled: the ordinary answer.
    planAnswerCase("stardew_plan_work:16_nodes_settled", {
      script: SOIL_LOOP,
      snapshot: { soilTiles: soilPatch(2, 8) },
      rowOf: allSucceeded,
    }),
    // THE PROOF FIELDS AT THEIR PRODUCER BOUND, on a plan that stopped short: the two fields the old answer echoed
    // verbatim, at the length the wire really permits (`MAX_BODY_PROGRAM_PROOF_LENGTH`).
    planAnswerCase("stardew_plan_work:proof_fields_at_the_wire_bound", {
      script: SOIL_LOOP,
      snapshot: { soilTiles: soilPatch(2, 8) },
      state: "failed",
      rowOf: (node, index) =>
        journalRow(node, index === 0 ? "partially_succeeded" : "succeeded", {
          ...(index === 0 ? { failureCode: "aggregate_rows_unfit" } : {}),
          evidence: AT_THE_PROOF_BOUND,
          postconditionVerification: AT_THE_PROOF_BOUND,
        }),
    }),
    // EVERY READING THE SNAPSHOT COULD ANSWER, bound for her: sixteen rows, two arguments each.
    planAnswerCase("stardew_plan_work:every_reading_bound", {
      script: "for (const row of snapshot.seedTargets ?? [])\n  builder.plant_seed({ x: row.x, y: row.y, expectedQualifiedItemId: \"(O)472\" });",
      snapshot: {
        seedTargets: Array.from({ length: 16 }, (_unused, index) => ({
          targetId: `seed_${String(index).padStart(16, "0")}`,
          slot: 11,
          x: 60 + index,
          y: 20,
          qualifiedItemId: "(O)472",
        })),
      },
      rowOf: allSucceeded,
    }),
  ]);
}

/** The buckets the counts are read in, from the one table both answers count with. */
const COUNT_BUCKETS: readonly string[] = Object.freeze(MY_WORK_NODE_BUCKETS.map(([bucket]) => bucket));

/** What an answer with no counts at all reads as: the gate then names it instead of throwing on its own subject. */
const EMPTY_COUNTS: Readonly<Record<string, number>> = Object.freeze({});

type PlanAnswerVerdict = Readonly<{
  examined: number;
  withinCeiling: number;
  countsCoverTotal: number;
  listsStatePopulation: number;
  carriesTheProgram: number;
  biggest: number;
  /** The same answers with `nodes[]`, the Mod's status snapshot and the observation put back: the pre-change shape. */
  beforeBytes: readonly number[];
  findings: readonly string[];
  report: string;
}>;

/** The array-valued fields an answer may carry, and the count each of them owes. */
function unpopulatedLists(answer: Readonly<Record<string, unknown>>): string[] {
  const missing: string[] = [];
  for (const [key, value] of Object.entries(answer)) {
    if (!Array.isArray(value)) continue;
    const count = answer[`${key}Count`];
    const omitted = answer[`${key}Omitted`];
    if (typeof count !== "number" || typeof omitted !== "number")
      missing.push(`${key} carries ${String(value.length)} entries and no population (needs ${key}Count + ${key}Omitted)`);
    else if (omitted !== count - value.length)
      missing.push(`${key}: ${String(count)} entries, ${String(value.length)} shown, ${String(omitted)} omitted is not the difference`);
  }
  return missing;
}

function planAnswerVerdict(cases: readonly PlanAnswerCase[] = planAnswerCases()): PlanAnswerVerdict {
  const findings: string[] = [];
  let withinCeiling = 0;
  let countsCoverTotal = 0;
  let listsStatePopulation = 0;
  let carriesTheProgram = 0;
  let biggest = 0;
  const beforeBytes: number[] = [];
  for (const entry of cases) {
    biggest = Math.max(biggest, entry.bytes);
    if (entry.bytes <= MAX_GAME_SNAPSHOT_PROJECTION_BYTES) withinCeiling += 1;
    else
      findings.push(
        `a_plan_answer_is_a_bounded_slice:${entry.site} - ${String(entry.bytes)} bytes over a ${String(
          MAX_GAME_SNAPSHOT_PROJECTION_BYTES,
        )}-byte ceiling`,
      );
    const counted = COUNT_BUCKETS.reduce((total, bucket) => total + (entry.counts[bucket] ?? 0), 0);
    const unreadable = entry.counts.unreadable ?? 0;
    // THE COUNTS COVER THE WHOLE PROGRAM: every submitted node lands in exactly one bucket, or is the Host's own
    // unreadable row, and the total is the program's size whatever the lists were cut to.
    if (counted + unreadable === entry.counts.total && entry.counts.total === entry.nodeIds.length) countsCoverTotal += 1;
    else
      findings.push(
        `a_plan_answer_is_a_bounded_slice:${entry.site} - the buckets count ${String(counted)}+${String(
          unreadable,
        )} of a stated ${String(entry.counts.total)} over a program of ${String(entry.nodeIds.length)} nodes`,
      );
    const unpopulated = unpopulatedLists(entry.answer);
    const failures = entry.answer.failures;
    if (Array.isArray(failures)) {
      const total = entry.answer.failuresCount;
      const omitted = entry.answer.failuresOmitted;
      if (typeof total !== "number" || typeof omitted !== "number" || total !== failures.length + omitted)
        unpopulated.push("failures states no population it was cut from (needs failuresTotal + failuresOmitted)");
      if (failures.length > 0 && typeof entry.answer.noFailures === "string")
        unpopulated.push(`noFailures is stated beside ${String(failures.length)} failures`);
      if (failures.length === 0 && typeof entry.answer.noFailures !== "string")
        unpopulated.push("an empty failure list does not say which zero it is");
      for (const line of failures)
        if (/\(\d+,/u.test(line) && !/shown \d+ of \d+$/u.test(line))
          unpopulated.push(`a failure line names tiles without stating the window it was cut to: ${line}`);
    }
    if (unpopulated.length === 0) listsStatePopulation += 1;
    else findings.push(`a_plan_answer_is_a_bounded_slice:${entry.site} - ${unpopulated.join("; ")}`);
    // THE PROGRAM LEFT THE ANSWER AND DID NOT LEAVE THE BUILDING: no node array, no status snapshot, no observation,
    // and no per-node proof field anywhere in the text.
    const text = JSON.stringify(entry.answer);
    const carried = ["nodes", "status", "world", "scriptSource"].filter((key) => key in entry.answer);
    for (const field of ["evidence", "postconditionVerification", "evicted", "observationBudget"])
      if (text.includes(field)) carried.push(field);
    if (carried.length > 0)
      findings.push(`a_plan_answer_is_a_bounded_slice:${entry.site} - it still carries ${carried.join(", ")}`);
    // And the same facts are on the journal payload the same id answers with, so "moved" is not "lost".
    const journalRows = (entry.journal.snapshot.nodes ?? []) as readonly unknown[];
    const readableById = journalRows.length === entry.counts.total;
    if (!readableById)
      findings.push(
        `a_plan_answer_is_a_bounded_slice:${entry.site} - the journal the id reads holds ${String(
          journalRows.length,
        )} rows against a stated total of ${String(entry.counts.total)}`,
      );
    if (carried.length === 0 && readableById) carriesTheProgram += 1;
    beforeBytes.push(Buffer.byteLength(JSON.stringify(entry.before), "utf8"));
  }
  return Object.freeze({
    examined: cases.length,
    withinCeiling,
    countsCoverTotal,
    listsStatePopulation,
    carriesTheProgram,
    biggest,
    beforeBytes: Object.freeze(beforeBytes),
    findings: Object.freeze(findings),
    report:
      `a_plan_answer_is_a_bounded_slice: answers examined ${String(cases.length)} · ` +
      `within-${String(MAX_GAME_SNAPSHOT_PROJECTION_BYTES)}-bytes ${String(withinCeiling)} · ` +
      `counts-cover-the-program ${String(countsCoverTotal)} · lists-state-population ${String(listsStatePopulation)} · ` +
      `program-readable-by-id ${String(carriesTheProgram)} · biggest ${String(biggest)} bytes · ` +
      `before ${beforeBytes.join("/")} bytes`,
  });
}

/**
 * THE SAME ANSWER AS IT CAME BACK BEFORE THIS CHANGE, on the same program: `nodes[]`, the Mod's whole status snapshot and
 * a fresh bounded observation put back through the production projection's own `beside`.
 *
 * <p>
 * A falsifier, kept the way `THE_PARAGRAPH_THIS_REPLACED` is kept: if "this answer is bounded" stops being falsifiable on
 * run 55's own shape, the ceiling has stopped measuring anything. `boundObservedSnapshot` is the real producer of the
 * observation's bound, so what is added here is the exact block the call site used to spread - and it is kept out of the
 * production projection, which no longer has a field for any of it.
 * </p>
 */
function preChangeBeside(
  batch: ReturnType<typeof planBatchAnswer>,
  journal: JournalPayload,
): Readonly<Record<string, unknown>> {
  return { ...HELD_BESIDE, nodes: batch.nodes, status: journal, ...boundObservedSnapshot(planSnapshot()) };
}

test("a_plan_answer_is_a_bounded_slice: 1 submission = at most 4096 bytes, counts over the whole program, and the program still readable by id", () => {
  const verdict = planAnswerVerdict();
  // A GATE WHOSE POPULATION IS EMPTY AGREES WITH ITSELF: four derived shapes, so zero here is a broken derivation.
  assert.ok(verdict.examined >= 4, `blocked: ${verdict.report}`);
  assert.deepEqual(verdict.findings, [], verdict.report);
  assert.equal(verdict.withinCeiling, verdict.examined, verdict.report);
  assert.equal(verdict.countsCoverTotal, verdict.examined, verdict.report);
  assert.equal(verdict.listsStatePopulation, verdict.examined, verdict.report);
  assert.equal(verdict.carriesTheProgram, verdict.examined, verdict.report);
  assert.match(
    verdict.report,
    /^a_plan_answer_is_a_bounded_slice: answers examined \d+ · within-\d+-bytes \d+ · counts-cover-the-program \d+ · lists-state-population \d+ · program-readable-by-id \d+ · biggest \d+ bytes · before \d+(\/\d+)* bytes$/u,
  );
  process.stdout.write(`\n${verdict.report}\n`);
});

/**
 * THE RED CASE, KEPT: the answer run 55 measured, on this gate's own programs.
 *
 * The falsifier the ceiling needs, in the shape `THE_PARAGRAPH_THIS_REPLACED` keeps for the receipt gate: if putting the
 * program back into the answer stops making the assertion above red, the ceiling has stopped measuring anything. It is the
 * pre-change call site - `nodes[]`, the Mod's status snapshot and a bounded observation spread beside the answer - and it
 * fails by name on the 3x20 patch as well as on the plan whose journal rows carry the 4,096-character proof fields.
 */
test("the plan answer that carried the program back is RED on this gate's own programs", () => {
  const over = planAnswerCases()
    .map((entry) => ({ site: entry.site, before: Buffer.byteLength(JSON.stringify(entry.before), "utf8") }))
    .filter((entry) => entry.before > MAX_GAME_SNAPSHOT_PROJECTION_BYTES);
  assert.ok(
    over.length > 0,
    `blocked: no program here came back over ${String(MAX_GAME_SNAPSHOT_PROJECTION_BYTES)} bytes with its own nodes put back, so the ` +
      "answer this replaced cannot be re-measured on this population",
  );
  for (const entry of over)
    assert.ok(
      entry.before > MAX_GAME_SNAPSHOT_PROJECTION_BYTES,
      `a_plan_answer_is_a_bounded_slice:${entry.site} - the pre-change answer is ${String(entry.before)} bytes against a ` +
        `${String(MAX_GAME_SNAPSHOT_PROJECTION_BYTES)}-byte ceiling, so the assertion above is not vacuous`,
    );
  process.stdout.write(`\npre-change answers: ${over.map((entry) => `${entry.site}=${String(entry.before)}B`).join(" · ")}\n`);
});

/**
 * `a_plan_answer_names_a_handle_that_still_holds_the_program:<site>` - the id the answer states is a handle that opens.
 *
 * <p>
 * THE OTHER HALF OF THE CEILING, and the half a trim breaks in silence. The gate above proves the answer is a bounded
 * slice and that the program is no longer in its text; a future trim that ALSO emptied the reader it points at passes it
 * unchanged, because a bounded answer looks the same whether or not the program behind it can still be read. What is gone
 * then is the only copy. MEASURED in `paired-verify-57`: five plan answers, 16 KB in total, ZERO of them carrying a
 * `nodes` array - `stardew_plan_work` is a receipt and `stardew_action_program_status` is her program (36 KB on the same
 * run, by design: it is the handle).
 * </p>
 *
 * <p>
 * THE PROPERTY IS TWO-SIDED. For every program an answer named, reading the id THE ANSWER STATES - not a variable kept
 * beside it - must answer a payload the wire accepts, and that payload must hold every node of the compiled program at
 * exactly the count `counts.total` stated. A handle counted short leaves her a number and no program; a handle answering a
 * DIFFERENT program pairs real rows with the wrong count, so the node ids are compared and not only how many there are.
 * And an id no program was submitted under must answer nothing, or "the read" is whatever the journal last held.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE GATE ABOVE'S (`planAnswerCases`), so the two halves of one contract cannot drift onto different
 * programs: the 3x20 patch, the plan inside the recipe's step count, the plan whose rows carry the 4,096-character proof
 * fields, and the one that bound every reading the snapshot could answer.
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT DRIVE, said rather than implied: the Mod's journal itself. The payload is built by the reader the
 * answer was composed from (`planBatchAnswer`) and accepted by the wire validator the tool applies to what the Mod
 * answers (`validateBodyProgramStatusResult`), and the tool hands that payload on unchanged - `toolResult(tracked.result,
 * ...)`, pinned by "plan answers are still the ones the mounted tools return" - so what is read here by id is what
 * `stardew_action_program_status { programId }` answers.
 * </p>
 */

const PROGRAM_HANDLE_GATE = "a_plan_answer_names_a_handle_that_still_holds_the_program";

/** The handle, keyed the way the Mod keys its journal: the program id the caller was handed, and what it answers. */
function programJournalById(cases: readonly PlanAnswerCase[]): Map<string, JournalPayload> {
  const journal = new Map<string, JournalPayload>();
  for (const entry of cases) {
    const programId = entry.journal.snapshot.programId;
    assert.equal(typeof programId, "string", `${entry.site}: the journal payload this gate reads states no programId`);
    journal.set(programId as string, entry.journal);
  }
  return journal;
}

/** One read of the handle: the payload that id answers, validated by the wire before any row of it is believed. */
type ProgramRead = Readonly<{
  found: boolean;
  /** What `validateBodyProgramStatusResult` said about the payload, or `null` when the id answered nothing. */
  refusal: string | null;
  nodeIds: readonly string[];
  bytes: number;
}>;

function readProgramById(journal: ReadonlyMap<string, JournalPayload>, programId: string): ProgramRead {
  const payload = journal.get(programId);
  if (payload === undefined) return Object.freeze({ found: false, refusal: null, nodeIds: [], bytes: 0 });
  const refusal = validateBodyProgramStatusResult(payload as unknown as Record<string, unknown>);
  const rows = refusal === null ? ((payload.snapshot.nodes ?? []) as readonly Readonly<Record<string, unknown>>[]) : [];
  return Object.freeze({
    found: true,
    refusal,
    nodeIds: Object.freeze(rows.map((row) => String(row.nodeId))),
    bytes: Buffer.byteLength(JSON.stringify(payload), "utf8"),
  });
}

type ProgramHandleVerdict = Readonly<{
  examined: number;
  heldByTheHandle: number;
  keyedById: boolean;
  /** The bytes the handle answers with, and the bytes the answer to the same program spent. */
  handleBytes: readonly number[];
  answerBytes: readonly number[];
  findings: readonly string[];
  report: string;
}>;

function programHandleVerdict(
  cases: readonly PlanAnswerCase[] = planAnswerCases(),
  journal: ReadonlyMap<string, JournalPayload> = programJournalById(cases),
): ProgramHandleVerdict {
  const findings: string[] = [];
  const handleBytes: number[] = [];
  const answerBytes: number[] = [];
  let heldByTheHandle = 0;
  for (const entry of cases) {
    const programId = entry.answer.programId;
    if (typeof programId !== "string" || programId.length === 0) {
      findings.push(`${PROGRAM_HANDLE_GATE}:${entry.site} - the answer states no programId, so she has no handle to read`);
      continue;
    }
    const read = readProgramById(journal, programId);
    if (!read.found) {
      findings.push(`${PROGRAM_HANDLE_GATE}:${entry.site} - the id the answer states (${programId}) answers nothing`);
      continue;
    }
    if (read.refusal !== null) {
      findings.push(`${PROGRAM_HANDLE_GATE}:${entry.site} - the handle answers a payload the wire refuses: ${read.refusal}`);
      continue;
    }
    if (read.nodeIds.length !== entry.counts.total) {
      findings.push(
        `${PROGRAM_HANDLE_GATE}:${entry.site} - the handle answers ${String(read.nodeIds.length)} nodes against the ` +
          `${String(entry.counts.total)} counts.total the answer stated`,
      );
      continue;
    }
    const missing = entry.nodeIds.filter((nodeId) => !read.nodeIds.includes(nodeId));
    const extra = read.nodeIds.filter((nodeId) => !entry.nodeIds.includes(nodeId));
    if (missing.length > 0 || extra.length > 0) {
      findings.push(
        `${PROGRAM_HANDLE_GATE}:${entry.site} - the handle answers another program: ${missing.join(",") || "no"} of hers ` +
          `missing, ${extra.join(",") || "no"} not hers`,
      );
      continue;
    }
    heldByTheHandle += 1;
    handleBytes.push(read.bytes);
    answerBytes.push(entry.bytes);
  }
  // AN ID NOTHING WAS SUBMITTED UNDER MUST ANSWER NOTHING: otherwise the read is whatever the journal last held, and every
  // assertion above would pass while the id in her hand meant nothing.
  const absent = planProgramId("plan_answer_gate_absent", 0, []);
  const keyedById = !readProgramById(journal, absent).found;
  if (!keyedById) findings.push(`${PROGRAM_HANDLE_GATE}: an id no program was submitted under (${absent}) answered a program`);
  return Object.freeze({
    examined: cases.length,
    heldByTheHandle,
    keyedById,
    handleBytes: Object.freeze(handleBytes),
    answerBytes: Object.freeze(answerBytes),
    findings: Object.freeze(findings),
    report:
      `${PROGRAM_HANDLE_GATE}: programs examined ${String(cases.length)} · ` +
      `held-by-the-handle ${String(heldByTheHandle)} · keyed-by-id ${keyedById ? "yes" : "no"} · ` +
      `handle ${handleBytes.join("/")} bytes · answer ${answerBytes.join("/")} bytes`,
  });
}

test("a_plan_answer_names_a_handle_that_still_holds_the_program: the id the answer states reads back every node, at the count counts.total stated", () => {
  const verdict = programHandleVerdict();
  // The same four derived shapes the ceiling is measured on, so a zero here is a broken derivation and not a quiet tree.
  assert.ok(verdict.examined >= 4, `blocked: ${verdict.report}`);
  assert.deepEqual(verdict.findings, [], verdict.report);
  assert.equal(verdict.heldByTheHandle, verdict.examined, verdict.report);
  assert.ok(verdict.keyedById, verdict.report);
  assert.match(
    verdict.report,
    /^a_plan_answer_names_a_handle_that_still_holds_the_program: programs examined \d+ · held-by-the-handle \d+ · keyed-by-id (?:yes|no) · handle \d+(\/\d+)* bytes · answer \d+(\/\d+)* bytes$/u,
  );
  process.stdout.write(`\n${verdict.report}\n`);
});

/**
 * THE RED CASE, KEPT: the handle trimmed to nothing for the program the answer named.
 *
 * This is the trim the gate above cannot see. The plan answer is untouched and still bounded - it would pass every one of
 * that gate's assertions - while the id it hands over answers an empty node list. The failure it must name is the program,
 * so a reader can tell which submission lost its handle.
 */
test("a handle that answers no nodes for the id the answer states is RED, naming the program", () => {
  const cases = planAnswerCases();
  const biggest = cases.reduce((left, right) => ((right.counts.total ?? 0) > (left.counts.total ?? 0) ? right : left));
  // The same payload, with the rows the handle was holding dropped - accepted by the wire, and empty.
  const emptied = new Map(programJournalById(cases));
  const withheld = emptied.get(String(biggest.answer.programId));
  assert.ok(withheld !== undefined, `blocked: ${biggest.site} is not a key of the journal this test withholds`);
  emptied.set(String(biggest.answer.programId), {
    ...withheld,
    snapshot: { ...withheld.snapshot, nodes: [] },
  });
  const verdict = programHandleVerdict(cases, emptied);
  assert.equal(verdict.heldByTheHandle, cases.length - 1, verdict.report);
  assert.equal(verdict.findings.length, 1, verdict.report);
  assert.ok(
    verdict.findings[0]?.startsWith(`${PROGRAM_HANDLE_GATE}:${biggest.site} - the handle answers 0 nodes`),
    `the failure must name the program whose handle went empty, and what it answered: ${String(verdict.findings[0])}`,
  );
  process.stdout.write(`\n${verdict.findings[0]}\n`);
});

/**
 * `the_work_left_read_is_named_only_where_a_tile_did_not_land:<site>` - the pointer to the one reader that can say how
 * much of a rectangle is left, produced on exactly the arm where that is the open question.
 *
 * <p>
 * THE FACT HAS ONE OWNER AND IT IS NOT THIS ANSWER. The plan answer states counts over the whole program and at most four
 * tiles per failed action; the tiles left with `nodes[]`, and the world is `stardew_observe`'s. The join - her own receipts
 * against the world, tile by tile, for a rectangle she names: worked, already tilled, blocked, not soil, never read, and
 * the shape those make - is produced by `describeWorkRange` and reached only through
 * `stardew_look_up {subject: "my_work", rect}` (`game-work-range.ts`, `game-lookup.ts`). The per-turn world line carries
 * `SoilTiles=<count>` and no rectangle, and `my_work` without a `rect` lists the tiles she worked and never the ones she
 * did not, so nothing else can say it.
 * </p>
 *
 * <p>
 * WHY THE ANSWER POINTS. The tool description is the only thing that tells her the read exists, and it was called ZERO
 * times in runs 53, 54 and 55 - while batches were aimed at a strip whose shape had been folded out of her context. The
 * notice therefore rides the call that makes the question live: a step that NAMED a tile and stopped short of it. That is
 * a handle to what this answer left out, not a second next step - `nextStep` owns the reason code's remedy, this owns the
 * geometry.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE WIRE'S OWN DECLARATION. One arm per node state `BODY_PROGRAM_NODE_STATE_VERDICTS` declares - every
 * state that stopped short must point, every state still moving must not - plus the four arms the declaration cannot
 * enumerate: all tile steps landed, a failure that NAMED no tile (nothing to count), a row the journal never listed (not
 * shown to have stopped), and a batch still running. A state added on the game side arrives here with its verdict instead
 * of needing this frame edited.
 * </p>
 */

/** What one arm answered, and whether the answer owes the pointer. */
type WorkLeftArm = Readonly<{
  /** `<what the plan did>:<the node state or shape>` - the name a failure prints. */
  site: string;
  answer: Readonly<Record<string, unknown>>;
  /** True when some step that named a tile stopped short of it. */
  points: boolean;
}>;

/** The plan answer for one script and one journal, built by the compiler and the batch reader the tool itself uses. */
function workLeftAnswer(
  site: string,
  options: Readonly<{
    script: string;
    snapshot?: Readonly<Record<string, unknown>>;
    rowsOf: (
      nodes: readonly Readonly<{ nodeId: string; actionId: string }>[],
    ) => readonly Readonly<Record<string, unknown>>[];
    state?: string;
  }>,
): Readonly<Record<string, unknown>> {
  const compiled: CompiledPlan = compilePlanScript(
    { script: options.script },
    { snapshot: planSnapshot(options.snapshot), actions: PLAN_ACTIONS },
  );
  if (compiled.status === "refused") assert.fail(`${site}: the surface refused the script - ${compiled.reasonCode}`);
  const nodes = compiled.program.nodes;
  const programId = planProgramId("plan_work_left_gate", compiled.snapshotRevision, nodes);
  const journal = journalFor(programId, options.state ?? "succeeded", options.rowsOf(nodes));
  const batch = planBatchAnswer(nodes, journal.snapshot);
  return planWorkAnswer({ compiled, programId, submitted: "accepted", accepted: true, answer: batch });
}

/** The node states the wire declares, by the verdict it declares for each: no list of states is written here. */
const STOPPED_SHORT_STATES: readonly string[] = Object.freeze(
  Object.entries(BODY_PROGRAM_NODE_STATE_VERDICTS)
    .filter(([, verdict]) => verdict === "stopped_without_success")
    .map(([state]) => state),
);

const MOVING_STATES: readonly string[] = Object.freeze(
  Object.entries(BODY_PROGRAM_NODE_STATE_VERDICTS)
    .filter(([, verdict]) => verdict === "moving")
    .map(([state]) => state),
);

/** Every submission this gate examines. */
function workLeftArms(): readonly WorkLeftArm[] {
  const tilesOnly = { soilTiles: soilPatch(2, 2) };
  /** One tile-bearing plan whose FIRST step is in `state`, every other step succeeded. */
  const firstStepIn = (state: string, points: boolean): WorkLeftArm => ({
    site: `stardew_plan_work:tile_step_${state}`,
    answer: workLeftAnswer(`tile_step_${state}`, {
      script: SOIL_LOOP,
      snapshot: tilesOnly,
      state: MOVING_STATES.includes(state) ? "active" : "succeeded",
      rowsOf: (nodes) =>
        nodes.map((node, index) => journalRow(node, index === 0 ? state : "succeeded")),
    }),
    points,
  });
  return Object.freeze([
    ...STOPPED_SHORT_STATES.map((state) => firstStepIn(state, true)),
    ...MOVING_STATES.map((state) => firstStepIn(state, false)),
    // EVERY TILE STEP LANDED: nothing was left undone, so there is no rectangle to account for.
    {
      site: "stardew_plan_work:every_tile_step_succeeded",
      answer: workLeftAnswer("every_tile_step_succeeded", {
        script: SOIL_LOOP,
        snapshot: tilesOnly,
        rowsOf: (nodes) => nodes.map((node) => journalRow(node, "succeeded")),
      }),
      points: false,
    },
    // A FAILURE THAT NAMED NO TILE, beside a step that did: `equip_tool` addresses a tool, and a rectangle answers nothing
    // about it. The pointer must follow the TILE that did not land, not the failure.
    {
      site: "stardew_plan_work:failure_that_named_no_tile",
      answer: workLeftAnswer("failure_that_named_no_tile", {
        script: "builder.till_soil({ x: 58, y: 18, charge: 0 });\nbuilder.equip_tool({ tool: 'scythe' });",
        state: "failed",
        rowsOf: (nodes) =>
          nodes.map((node, index) =>
            index === 0
              ? journalRow(node, "succeeded")
              : journalRow(node, "failed", { failureCode: "tool_not_held" }),
          ),
      }),
      points: false,
    },
    // A ROW THE JOURNAL NEVER LISTED: the Host's own `unknown`, which has not been shown to have stopped at all.
    {
      site: "stardew_plan_work:row_the_journal_never_listed",
      answer: workLeftAnswer("row_the_journal_never_listed", {
        script: SOIL_LOOP,
        snapshot: tilesOnly,
        rowsOf: (nodes) => nodes.slice(1).map((node) => journalRow(node, "succeeded")),
      }),
      points: false,
    },
  ]);
}

type WorkLeftVerdict = Readonly<{
  examined: number;
  points: number;
  silent: number;
  owed: number;
  findings: readonly string[];
  report: string;
}>;

/** What the pointer must name for a reader to be able to act on it: the tool, the subject and the parameter. */
const WORK_LEFT_READ_NAMES = Object.freeze(["stardew_look_up", "my_work", "rect"]);

function workLeftVerdict(arms: readonly WorkLeftArm[] = workLeftArms()): WorkLeftVerdict {
  const findings: string[] = [];
  const gate = "the_work_left_read_is_named_only_where_a_tile_did_not_land";
  let points = 0;
  let silent = 0;
  let owed = 0;
  for (const arm of arms) {
    if (arm.points) owed += 1;
    const pointer = arm.answer.workLeftRead;
    if (!arm.points) {
      if (pointer === undefined) silent += 1;
      else findings.push(`${gate}:${arm.site} - it names the rectangle read on an answer that had no tile left to count`);
      continue;
    }
    if (typeof pointer !== "string") {
      findings.push(`${gate}:${arm.site} - a step that named a tile did not land, and no read is named`);
      continue;
    }
    const missing = WORK_LEFT_READ_NAMES.filter((name) => !pointer.includes(name));
    if (missing.length > 0) {
      findings.push(`${gate}:${arm.site} - the pointer does not name ${missing.join(", ")}: ${pointer}`);
      continue;
    }
    if (pointer.includes("\n")) {
      findings.push(`${gate}:${arm.site} - the pointer is a paragraph`);
      continue;
    }
    points += 1;
  }
  return Object.freeze({
    examined: arms.length,
    points,
    silent,
    owed,
    findings: Object.freeze(findings),
    report:
      `${gate}: arms examined ${String(arms.length)} · points ${String(points)} · silent ${String(silent)} · ` +
      `owes-the-pointer ${String(owed)}`,
  });
}

test("the_work_left_read_is_named_only_where_a_tile_did_not_land: a tile step that stopped short names the read that counts a rectangle, and nothing else does", () => {
  const verdict = workLeftVerdict();
  // BOTH ZEROES ARE BLOCKERS: four states declare `stopped_without_success` and four declare `moving` today, so either
  // count at zero means the derivation broke rather than that there was nothing to examine.
  assert.ok(verdict.owed > 0 && verdict.examined > verdict.owed, `blocked: ${verdict.report}`);
  assert.deepEqual(verdict.findings, [], verdict.report);
  assert.equal(verdict.points, verdict.owed, verdict.report);
  assert.equal(verdict.silent, verdict.examined - verdict.owed, verdict.report);
  assert.match(
    verdict.report,
    /^the_work_left_read_is_named_only_where_a_tile_did_not_land: arms examined \d+ · points \d+ · silent \d+ · owes-the-pointer \d+$/u,
  );
  // THE POINTER NAMES A SUBJECT THAT EXISTS: the read it sends her to is answered by this vocabulary, not by a name this
  // gate invented.
  assert.ok(LOOKUP_SUBJECTS.includes("my_work"), `the pointer names my_work; the subject table is ${LOOKUP_SUBJECTS.join(", ")}`);
  process.stdout.write(`\n${verdict.report}\n`);
});

test("an answer that counts the tiles that did not land without naming their reader is RED, naming the arm", () => {
  const pointing = workLeftArms().find((arm) => arm.points);
  assert.ok(pointing !== undefined, "blocked: no arm owes the pointer, so this falsifier measures nothing");
  // The pre-change answer, on the same program: every field but the pointer.
  const withoutPointer = Object.fromEntries(
    Object.entries(pointing.answer).filter(([field]) => field !== "workLeftRead"),
  );
  const verdict = workLeftVerdict([Object.freeze({ ...pointing, answer: Object.freeze(withoutPointer) })]);
  assert.equal(verdict.points, 0, verdict.report);
  assert.equal(verdict.owed, 1, verdict.report);
  assert.deepEqual(verdict.findings, [
    `the_work_left_read_is_named_only_where_a_tile_did_not_land:${pointing.site} - a step that named a tile did not land, and no read is named`,
  ]);
});
