import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanionEventPump,
  FACT_PRODUCER,
  FACT_TURN_CONSEQUENCE,
  factTurnConsequence,
  IN_FLIGHT_RECEIPT_PROGRESS_STATES,
  MAX_NAMED_UNATTRIBUTED_EXECUTIONS,
  type PendingBatch,
  PUMP_MINTED_WAKE_KINDS,
  SALIENT_WAKE_KINDS,
  TURN_OPENING,
  NOT_OWED,
  turnAccountLine,
  type WorldFact,
} from "./event-pump.js";
import {
  EXECUTION_STATES,
  newEnvelope,
  type Scope,
  validateBridgeMessage,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * `receipt_without_its_programme:<execution>:<kind>` - a receipt was filed by something other than the programme its
 * own execution belongs to.
 *
 * <p>
 * THE DEFECT THIS EXISTS FOR, measured three times in a row. `execution_receipt` carries an `executionId` and nothing
 * about the programme or node the execution belongs to (`protocol.ts`, `ExecutionReceipt`), so the Host has to guess what
 * a receipt IS. It guessed with "is anything named right now" (`event-pump.ts#programmeNamed`), and when that guess was
 * wrong the turn account said so and nothing else: `round57` `turns opened 66 {adapter_ingress: 57}`, `round59` `88
 * {adapter_ingress: 79}`, `round62` `82 {adapter_ingress: 82}` against 224 programme dispatches. Each fix moved the
 * guess; `SETTLING_GRACE_MS` (commit `14d8afbb`) made it a TEN-SECOND WINDOW and said so in its own comment - "inside it
 * a `succeeded` receipt is filed as a step even if its programme was not the one that stopped". Time standing in for
 * causality is the defect, not the fix.
 * </p>
 *
 * <p>
 * THE PROPERTY, AND WHY IT IS THIS ONE. The Mod's journal already knows which programme node every execution belongs to
 * (`integrations/stardew/src/Core/BodyPrograms/BodyProgramModels.cs#NodeExecutionBinding`), so the fact can SAY it. Once
 * it does, the pump's filing is a function of the fact alone: no ledger reading, no clock, no window. This gate drives
 * every receipt state over five ledger readings and two clocks and requires one answer - so a filing that moves with a
 * timer, or with which OTHER programme happens to be in flight, is red by name.
 * </p>
 *
 * <p>
 * THE POPULATION IS EVERY RECEIPT THE MOD EMITS, which is `EXECUTION_STATES` (the protocol's own list, and the list
 * `validateReceipt` refuses a state outside of) cross the provenance members the wire declares. A semantic event that
 * restates a finished step would carry the same provenance from the same journal lookup, so any kind declared in
 * `IN_FLIGHT_RECEIPT_PROGRESS_STATES` is in the population for the same reason - and that table is empty by ruling, so
 * today the population is the receipts alone.
 * </p>
 *
 * {@link receiptWithoutItsProgrammeGate} is a function of recorded readings rather than of the pump, so the falsifier can
 * hand it the reading the tree actually produced - the direction that matters, because a gate that can only be turned red
 * by breaking the code it just wrote proves nothing about the defect it was written for.
 */

/** How the Mod's journal says one execution is owned. The object the wire carries and the pump reads. */
export type WireOrigin = Readonly<{ kind: string; programId?: string; nodeId?: string }>;

/** The programme the execution under test belongs to. */
const PROGRAMME: WireOrigin = Object.freeze({ kind: "programme", programId: "plan_cauli", nodeId: "n002" });
const STANDALONE: WireOrigin = Object.freeze({ kind: "standalone" });
const UNATTRIBUTED: WireOrigin = Object.freeze({ kind: "unattributed" });

/** The provenance members the wire declares, derived from them rather than listed at the drive. */
function provenancePopulation(): readonly WireOrigin[] {
  return [PROGRAMME, STANDALONE, UNATTRIBUTED];
}

function receiptFact(state: string, executionId: string, origin: WireOrigin | undefined): WorldFact {
  return {
    source: "stardew_mod",
    kind: "execution_receipt",
    correlationId: executionId,
    executionId,
    requestId: `request_${executionId}`,
    revision: 3,
    payload: {
      actionId: "harvest_crop",
      state,
      reasonCode: `reason_${state}`,
      revision: 3,
      ...(origin === undefined ? {} : { origin }),
    },
  };
}

/** The Mod's body trace: the same step, stated a second way, with the same provenance from the same lookup. */
function traceFact(kind: string, executionId: string, origin: WireOrigin | undefined): WorldFact {
  return {
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: executionId,
    executionId,
    revision: 3,
    payload: {
      kind,
      revision: 3,
      reasonCode: "body_trace",
      activeExecution: null,
      ...(origin === undefined
        ? {}
        : {
            bodyTrace: {
              category: kind,
              executionId,
              requestId: `request_${executionId}`,
              tick: 12,
              revision: 3,
              origin,
            },
          }),
    },
  };
}

/** One fact the gate files, and the shape the classification answers for it. */
type ReceiptCase = Readonly<{ shape: string; executionId: string; fact: WorldFact; origin: WireOrigin | undefined }>;

/**
 * Every receipt the Mod emits, cross every provenance it can carry.
 *
 * A fact with NO provenance at all is examined too: today the wire lets one through, and the pump then guesses. After the
 * change `validateReceipt` refuses it at the bridge, so this member asserts the protocol half of the same property.
 */
function receiptPopulation(): readonly ReceiptCase[] {
  const cases: ReceiptCase[] = [];
  for (const state of EXECUTION_STATES)
    for (const origin of [...provenancePopulation(), undefined])
      cases.push(
        Object.freeze({
          shape: `receipt:${state}`,
          executionId: `exec_${state}_${origin?.kind ?? "unstated"}`,
          fact: receiptFact(state, `exec_${state}_${origin?.kind ?? "unstated"}`, origin),
          origin,
        }),
      );
  for (const kind of Object.keys(IN_FLIGHT_RECEIPT_PROGRESS_STATES))
    for (const origin of [...provenancePopulation(), undefined])
      cases.push(
        Object.freeze({
          shape: `semantic:${kind}`,
          executionId: `exec_${kind}_${origin?.kind ?? "unstated"}`,
          fact: traceFact(kind, `exec_${kind}_${origin?.kind ?? "unstated"}`, origin),
          origin,
        }),
      );
  return cases;
}

// ---------------------------------------------------------------------------------------------------------------
// The ledgers: what the pump could guess from, if it were still guessing.
// ---------------------------------------------------------------------------------------------------------------

const BASE_MS = 1_700_000_000_000;

/**
 * THE FIVE LEDGER READINGS THIS GATE USED TO VARY ARE GONE with the pump's in-flight port (`<in-flight>` was its only
 * consumer). `receipt_filed_as_another_programmes_step` was defined over them - "what if a DIFFERENT programme were the
 * one in flight" - so it died with its subject: the pump can no longer be handed a reading at all.
 *
 * What survives is driven here: the same fact, at two instants, through the one pump. That is still the property
 * `receipt_filed_by_time` asks (a clock must not stand in for causality), with its quantifier shrunk from five readings to
 * two instants because there is nothing else to vary.
 */

/** What one drive of the pump did with one fact. */
type Filing = Readonly<{ opened: number; reason: string | undefined }>;

function recorder(): { batches: PendingBatch[]; sink: { deliver(batch: PendingBatch): Promise<void> } } {
  const batches: PendingBatch[] = [];
  return {
    batches,
    sink: {
      async deliver(batch) {
        batches.push(batch);
      },
    },
  };
}

async function filingOf(fact: WorldFact): Promise<Filing> {
  const pump = new CompanionEventPump();
  pump.enqueueFact(fact, FACT_PRODUCER.adapterIngress);
  await pump.flush({
    async deliver() {
      return undefined;
    },
  });
  return Object.freeze({ opened: pump.turnAccount.opened, reason: pump.turnAccount.lastDecision?.reason });
}

/**
 * Whether the pump may be woken for this fact: its own mint, or one of the world's salient kinds. The ONE reading, asked of
 * the declarations the pump asks, so a kind added to either is judged here without this file changing.
 */
function wakes(fact: WorldFact): boolean {
  const kind = fact.semanticKind;
  return (
    fact.kind === "world_fact" && kind !== undefined && (kind in SALIENT_WAKE_KINDS || kind in PUMP_MINTED_WAKE_KINDS)
  );
}

/** One receipt, filed at two instants: the only variation left once the pump lost its in-flight reading. */
type CaseReadings = Readonly<{
  shape: string;
  executionId: string;
  origin: WireOrigin | undefined;
  /** The pump's classification of the shape: the consequence the fact owes her when nothing else speaks. */
  consequence: string | undefined;
  /**
   * Whether this fact may WAKE her - the pump's own mint, or one of the world's salient kinds (`SALIENT_WAKE_KINDS`), which
   * is the shared reading and not a second copy of the pump's rule. A receipt is neither: its own kind wakes nobody, and the
   * answer to an execution is its programme's settlement.
   */
  wakes: boolean;
  /** The filing of this fact, and the same fact filed again a moment later: TIME must not change the answer. */
  filing: Filing;
  filedLater: Filing;
}>;

async function readEveryCase(): Promise<readonly CaseReadings[]> {
  const readings: CaseReadings[] = [];
  for (const entry of receiptPopulation()) {
    readings.push(
      Object.freeze({
        shape: entry.shape,
        executionId: entry.executionId,
        origin: entry.origin,
        consequence: FACT_TURN_CONSEQUENCE[entry.shape],
        wakes: wakes(entry.fact),
        filing: await filingOf(entry.fact),
        filedLater: await filingOf(entry.fact),
      }),
    );
  }
  return readings;
}

// ---------------------------------------------------------------------------------------------------------------
// The verdict.
// ---------------------------------------------------------------------------------------------------------------

/**
 * What the origin says the filing must be, or `undefined` when the fact does not state a cause the wire can carry.
 *
 * Derived from the classification, so a state added to `EXECUTION_STATES` or a kind added to
 * `IN_FLIGHT_RECEIPT_PROGRESS_STATES` is judged by the same three lines rather than by a fourth hand-written rule.
 */
function expectedFiling(reading: CaseReadings): Readonly<{ opened: number; reason: string }> | undefined {
  if (reading.consequence === "progress") return Object.freeze({ opened: 0, reason: NOT_OWED.progress });
  if (reading.consequence === "decision") {
    // THE WAKE IS PART OF THE ANSWER. A decision fact opens its turn only where its OWN KIND may wake her; no receipt shape
    // is one of those, so its filing is `no_wake_kind` and the fact is carried into the next turn something else opens.
    // This asks the shared declarations rather than restating the pump's rule, so the two cannot drift.
    return reading.wakes
      ? Object.freeze({ opened: 1, reason: TURN_OPENING.worldFact })
      : Object.freeze({ opened: 0, reason: NOT_OWED.noWakeKind });
  }
  // NOTHING IS FILED AGAINST ANOTHER OBJECT'S LIVENESS ANY MORE (`IN_FLIGHT_RECEIPT_PROGRESS_STATES` is empty by ruling),
  // and this gate does not assume it: a shape that came back would be UNCLASSIFIED here and red by name, rather than
  // silently agreeing with the pump about a rule nobody can state from the fact alone. That is the same direction the
  // pump's own `decision` default takes - the cost is a red gate, never a lost outcome.
  return undefined;
}

export type ProvenanceGate = Readonly<{
  receiptsExamined: number;
  carryAProgramme: number;
  standalone: number;
  /** Receipts filed differently at the two instants: TIME standing in for causality. Must be 0. */
  filedByTime: number;
  violations: readonly string[];
  blocked: string | null;
}>;

/**
 * The verdict over the readings, with zero population BLOCKED rather than green.
 *
 * Three defects, three tokens, because they are fixed by different layers: a receipt whose own programme was not honoured
 * (`receipt_without_its_programme`), a lone outcome the change silenced (`standalone_outcome_swallowed`), and a filing
 * that moved with the clock (`receipt_filed_by_time`). The fourth - a receipt filed as ANOTHER programme's step - is
 * deleted with its subject: the only way to state it was to hand the pump a different in-flight reading, and the port
 * that accepted one went with `<in-flight>`.
 */
export function receiptWithoutItsProgrammeGate(readings: readonly CaseReadings[]): ProvenanceGate {
  if (readings.length === 0)
    return Object.freeze({
      receiptsExamined: 0,
      carryAProgramme: 0,
      standalone: 0,
      filedByTime: 0,
      violations: Object.freeze([]),
      blocked: "zero_population:no_receipt_was_examined",
    });
  const violations: string[] = [];
  let carryAProgramme = 0;
  let standalone = 0;
  let filedByTime = 0;
  for (const reading of readings) {
    const expected = expectedFiling(reading);
    const shape = `${reading.executionId}:${reading.shape}`;
    if (reading.origin?.kind === "programme") carryAProgramme += 1;
    if (reading.origin?.kind === "standalone") standalone += 1;
    if (expected === undefined) {
      // A shape the classification does not state a consequence for is a defect of the table, not of this gate.
      violations.push(`unclassified_receipt_shape:${shape}`);
      continue;
    }
    if (reading.filing.opened !== expected.opened || reading.filing.reason !== expected.reason)
      violations.push(
        `${RECEIPT_WITHOUT_ITS_PROGRAMME}:${shape}:${String(reading.filing.opened)}:${String(reading.filing.reason)}`,
      );
    // The step's own provenance, in the direction the window got wrong. A lone outcome must still be DELIVERED: filing it
    // as progress hides the only fact that says the execution happened, because progress is a state the next turn may state
    // and a carried fact is one the next turn will state. `no_wake_kind` is the second kind and the carry ticket proves
    // it; anything else on a standalone outcome is the token below.
    if (
      reading.consequence === "decision" &&
      reading.origin?.kind === "standalone" &&
      (reading.filing.reason === NOT_OWED.progress || reading.filing.reason === NOT_OWED.inFlightProgress)
    )
      violations.push(`standalone_outcome_swallowed:${shape}:${String(reading.filing.reason)}`);
    // TIME: the same fact, filed at two instants. The reading a receipt used to be filed against is gone with the port, so
    // the only variation left is the moment it is driven at - which is exactly what this token asks about.
    if (reading.filing.opened !== reading.filedLater.opened || reading.filing.reason !== reading.filedLater.reason) {
      filedByTime += 1;
      violations.push(
        `receipt_filed_by_time:${shape}:${String(reading.filing.reason)}->${String(reading.filedLater.reason)}`,
      );
    }
  }
  return Object.freeze({
    receiptsExamined: readings.length,
    carryAProgramme,
    standalone,
    filedByTime,
    violations: Object.freeze(violations),
    blocked: null,
  });
}

const RECEIPT_WITHOUT_ITS_PROGRAMME = "receipt_without_its_programme";

// ---------------------------------------------------------------------------------------------------------------
// The protocol half: a receipt with no provenance never reaches the pump.
// ---------------------------------------------------------------------------------------------------------------

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};
const nowMs = BASE_MS;

function receiptEnvelope(payload: Readonly<Record<string, unknown>>): unknown {
  return newEnvelope("execution_receipt", scope, payload, "receipt_provenance_01", nowMs);
}

function baseReceiptPayload(): Record<string, unknown> {
  return {
    executionId: "execution_01",
    requestId: "request_01",
    actionId: "harvest_crop",
    state: "succeeded",
    reasonCode: "crop_harvested",
    revision: 5,
    evidence: { detail: "tile=60,10" },
  };
}

/**
 * `receipt_without_its_programme:<execution>:<kind>` over the WIRE: the bridge refuses a receipt that does not say whose
 * execution it is, so the pump is never handed one it would have to guess about.
 *
 * The population is every provenance the wire declares: each must round-trip, and the malformed shapes must be refused by
 * name. Today `validateReceipt` has no `origin` key at all, so a receipt arrives with nothing and the guess is the only
 * option left - which is the first assertion below, failing.
 */
test("receipt_without_its_programme: a receipt states its own programme, and the wire refuses one that does not", () => {
  // RED ON THE TREE BEFORE THIS CHANGE, and the first assertion is the one that was red: a receipt with NO provenance was
  // a well-formed receipt, so every Host decision about it was a guess. It is now refused at the bridge, which is what
  // makes `factExecutionOrigin` a reading rather than a nullable field somebody might resolve by time.
  assert.equal(
    validateBridgeMessage(receiptEnvelope(baseReceiptPayload()), scope, nowMs),
    "invalid_receipt",
    "a receipt that does not say whose execution it is must not cross the bridge at all",
  );
  assert.equal(
    validateBridgeMessage(
      receiptEnvelope({
        ...baseReceiptPayload(),
        origin: { kind: "programme", programId: "plan_cauli", nodeId: "n002" },
      }),
      scope,
      nowMs,
    ),
    null,
    "a receipt that names its programme node is a well-formed receipt",
  );
  assert.equal(
    validateBridgeMessage(receiptEnvelope({ ...baseReceiptPayload(), origin: { kind: "standalone" } }), scope, nowMs),
    null,
    "and so is one that says it has no programme: standalone is stated, not inferred from an absence",
  );
  assert.equal(
    validateBridgeMessage(receiptEnvelope({ ...baseReceiptPayload(), origin: { kind: "unattributed" } }), scope, nowMs),
    null,
    "nor is a journal that cannot answer a malformed frame: that defect is named, not rejected into silence",
  );
  // Malformed provenance is refused, one case per way a tagged union can be wrong.
  for (const [label, origin] of [
    ["programme_without_node", { kind: "programme", programId: "plan_cauli" }],
    ["programme_without_programme", { kind: "programme", nodeId: "n002" }],
    ["standalone_carrying_a_name", { kind: "standalone", programId: "plan_cauli", nodeId: "n002" }],
    ["unattributed_carrying_a_name", { kind: "unattributed", programId: "plan_cauli" }],
    ["unknown_kind", { kind: "programme_maybe" }],
    ["not_an_object", "standalone"],
  ] as const)
    assert.equal(
      validateBridgeMessage(receiptEnvelope({ ...baseReceiptPayload(), origin }), scope, nowMs),
      "invalid_receipt",
      `an origin that is ${label} must be refused by name, not resolved by the reader`,
    );
});

// ---------------------------------------------------------------------------------------------------------------
// The gate, and its two directions.
// ---------------------------------------------------------------------------------------------------------------

test("receipt_without_its_programme: no receipt is filed by the clock or by somebody else's flight", async () => {
  const gate = receiptWithoutItsProgrammeGate(await readEveryCase());

  assert.equal(gate.blocked, null, `the gate measured nothing: ${String(gate.blocked)}`);
  assert.ok(gate.receiptsExamined > 0, "zero population is blocked, never green");
  // Printed because "0 violations" over an unstated population agrees with itself, and because these numbers are the
  // reading a run's log cannot give: how many receipts carry a cause at all.
  console.log(
    `receipt_without_its_programme: receipts examined ${String(gate.receiptsExamined)} · carry a programme ${String(gate.carryAProgramme)} · standalone ${String(gate.standalone)} · filed by time ${String(gate.filedByTime)}`,
  );
  assert.equal(gate.filedByTime, 0, "a receipt filed differently at a second instant is a receipt filed by time");
  assert.deepEqual(gate.violations, [], "every receipt is filed by its own execution's provenance and nothing else");
});

test("receipt_without_its_programme: the gate is red on the ordering the tree produced before the field existed", () => {
  // THE FALSIFIER, in the direction that matters: the same `succeeded` receipt, the same execution, filed at two instants.
  // The two filings are the pair the old window produced - silent while something was thought to be in flight, spoken once
  // it was not - and a filing that moves between them is a receipt filed by time. Each defect is named by its own token,
  // so this asserts the LIST rather than a count: a count cannot say which rule fired.
  const recorded = receiptWithoutItsProgrammeGate([
    {
      shape: "receipt:succeeded",
      executionId: "exec_round62_tail",
      origin: PROGRAMME,
      consequence: FACT_TURN_CONSEQUENCE["receipt:succeeded"],
      wakes: false,
      filing: { opened: 0, reason: NOT_OWED.progress },
      filedLater: { opened: 1, reason: TURN_OPENING.worldFact },
    },
  ]);

  assert.equal(recorded.filedByTime, 1, "one receipt filed by the clock is one too many");
  assert.deepEqual(
    recorded.violations,
    [
      `${RECEIPT_WITHOUT_ITS_PROGRAMME}:exec_round62_tail:receipt:succeeded:0:${NOT_OWED.progress}`,
      `receipt_filed_by_time:exec_round62_tail:receipt:succeeded:${NOT_OWED.progress}->${TURN_OPENING.worldFact}`,
    ],
    "the two drives disagree, the filing disagrees with the classification, and both are named with the execution and the shape",
  );
});

test("receipt_without_its_programme: a lone outcome silenced while a programme runs is red too", () => {
  // The other direction, which "fewer turns" alone can never detect: an execution no programme owns is the only fact that
  // will ever say it happened, so it must open its turn whatever else is in flight.
  const swallowed = receiptWithoutItsProgrammeGate([
    {
      shape: "receipt:partially_succeeded",
      executionId: "exec_lone_action",
      origin: STANDALONE,
      consequence: FACT_TURN_CONSEQUENCE["receipt:partially_succeeded"],
      wakes: false,
      filing: { opened: 0, reason: NOT_OWED.progress },
      filedLater: { opened: 0, reason: NOT_OWED.progress },
    },
  ]);
  assert.ok(
    swallowed.violations.includes(
      `standalone_outcome_swallowed:exec_lone_action:receipt:partially_succeeded:${NOT_OWED.progress}`,
    ),
    `a lone outcome that never spoke must be named, got ${JSON.stringify(swallowed.violations)}`,
  );
  assert.equal(swallowed.filedByTime, 0, "and it is not a time defect: both drives filed it the same way");
  assert.equal(swallowed.standalone, 1, "and the printed population must count the standalone receipt it examined");
});

test("receipt_without_its_programme: zero population is blocked, never green", () => {
  const empty = receiptWithoutItsProgrammeGate([]);
  assert.equal(empty.blocked, "zero_population:no_receipt_was_examined");
  assert.deepEqual(empty.violations, []);
  assert.equal(empty.receiptsExamined, 0);
  assert.equal(empty.filedByTime, 0);
});

/**
 * `unattributed_execution:<id>`: the Mod's journal could not say which programme owns an execution.
 *
 * <p>
 * THE RULE THIS PINS IS THE ONE THE WHOLE CHANGE RESTS ON: an unattributed execution is a NAMED DEFECT, not a null the
 * Host resolves for itself. It still owes its turn - the fact is a real outcome and erring toward a turn cannot lose one
 * - and the account says so, in the one line a run's log already carries.
 * </p>
 */
test("unattributed_execution: an execution the journal could not attribute is named, counted, and still reaches her", async () => {
  const pump = new CompanionEventPump();
  const receipt = receiptFact("succeeded", "exec_unattributed", UNATTRIBUTED);
  pump.enqueueFact(receipt, FACT_PRODUCER.adapterIngress);
  const turns = recorder();
  const refused = await pump.flush(turns.sink);

  assert.equal(refused.kind, "not_owed", `a receipt has no surface to speak into (${refused.kind})`);
  assert.equal(
    pump.turnAccount.notOwed[NOT_OWED.noWakeKind],
    1,
    "and the answer is the surface, not a suppression: an execution nobody can attribute is still an outcome she has not been told",
  );
  assert.equal(pump.turnAccount.executionProvenance.facts.unattributed, 1, "and the account counts the defect");
  assert.deepEqual(pump.turnAccount.executionProvenance.unattributedExecutions, ["exec_unattributed"], "and names it");
  assert.match(
    turnAccountLine(pump.turnAccount),
    /unattributed_execution 1 \{exec_unattributed\}/u,
    "the token reaches the line a reader greps, or the defect is invisible in every artifact the run produced",
  );
});

test("unattributed_execution: the named list is bounded and DRAINED, and the total still closes", async () => {
  // A stuck journal produces one unattributed execution per action, so a list that grew with the session would be a leak.
  // The bound must not lie about the total, which is why `omitted` is its own counter rather than a shorter list.
  const pump = new CompanionEventPump();
  for (let index = 0; index < MAX_NAMED_UNATTRIBUTED_EXECUTIONS + 3; index += 1) {
    pump.enqueueFact(
      receiptFact("succeeded", `exec_unattributed_${String(index)}`, UNATTRIBUTED),
      FACT_PRODUCER.adapterIngress,
    );
    await pump.flush(recorder().sink);
  }
  const provenance = pump.turnAccount.executionProvenance;
  assert.equal(provenance.facts.unattributed, MAX_NAMED_UNATTRIBUTED_EXECUTIONS + 3, "every fact is counted");
  assert.equal(
    provenance.unattributedExecutions.length,
    MAX_NAMED_UNATTRIBUTED_EXECUTIONS,
    "and only the bound is named",
  );
  assert.equal(provenance.omittedUnattributed, 3, "the rest is counted, not dropped");
});

test("receipt_without_its_programme: a receipt that states NOTHING is filed as an outcome, and counted as unstated", async () => {
  // The shape the wire now refuses. A pump handed one anyway - an old adapter, a fixture, a frame that skipped validation
  // - must not read the absence as "a programme's step": that reading is exactly the guess this field replaced.
  const pump = new CompanionEventPump();
  pump.enqueueFact(receiptFact("succeeded", "exec_unstated", undefined), FACT_PRODUCER.adapterIngress);
  const refused = await pump.flush(recorder().sink);

  assert.equal(refused.kind, "not_owed", `a receipt with no provenance has no surface either (${refused.kind})`);
  assert.equal(
    pump.turnAccount.notOwed[NOT_OWED.noWakeKind],
    1,
    "and it is carried rather than silenced: erring toward a carry cannot lose an outcome",
  );
  assert.equal(
    pump.turnAccount.executionProvenance.facts.unstated,
    1,
    "and the absence is counted rather than assumed",
  );
  assert.equal(pump.turnAccount.executionProvenance.facts.programme, 0, "nothing was invented for it");
});

test("receipt_without_its_programme: the population is every receipt state the protocol declares, cross every provenance", () => {
  const population = receiptPopulation();
  assert.ok(population.length > 0, "an empty population proves nothing");
  // DERIVED, NOT ASSERTED TRUE. The population used to hold the semantic restatements of a step beside the receipts;
  // that kind table is empty by ruling, so asserting "some non-receipt shape exists" would pin today's emptiness as a
  // premise. What must hold either way is that every kind the pump DECLARES is examined, and that nothing else is.
  const declaredStepKinds = Object.keys(IN_FLIGHT_RECEIPT_PROGRESS_STATES);
  assert.deepEqual(
    declaredStepKinds.filter((kind) => !population.some((entry) => entry.shape === `semantic:${kind}`)),
    [],
    "every semantic kind the pump declares as a suppressed step is in the population, or a fix that covers only receipts leaves half the turns",
  );
  assert.deepEqual(
    [...new Set(population.map((entry) => entry.shape))].filter(
      (shape) => !shape.startsWith("receipt:") && !declaredStepKinds.includes(shape.slice("semantic:".length)),
    ),
    [],
    "and nothing else is examined: the population is the protocol's receipt states plus the pump's own declared kinds",
  );
  assert.deepEqual(
    EXECUTION_STATES.filter((state) => !population.some((entry) => entry.shape === `receipt:${state}`)),
    [],
    "every state the protocol declares for a receipt is examined, so one added later cannot go unfiled",
  );
  assert.deepEqual(
    population.filter((entry) => entry.origin === undefined).length > 0,
    true,
    "a receipt with no provenance is in the population: that is the frame the wire must refuse",
  );
  // The classification must have an answer for every shape examined: a shape it does not state is a defect of the table.
  assert.deepEqual(
    [...new Set(population.map((entry) => entry.shape))].filter((shape) => FACT_TURN_CONSEQUENCE[shape] === undefined),
    [],
    "and every examined shape is one the classification states a consequence for",
  );
  assert.equal(
    factTurnConsequence(population[0]!.fact) === "decision" || factTurnConsequence(population[0]!.fact) === "progress",
    true,
    "the drive files real facts through the real classifier, not payloads it wrote itself",
  );
});
