import assert from "node:assert/strict";
import test from "node:test";
import {
  CompanionEventPump,
  describeWorldChange,
  FACT_PRODUCER,
  FACT_TURN_CONSEQUENCE,
  IDLE_INTENTION_DEFERRALS,
  IDLE_INTENTION_GAP_MS,
  IDLE_INTENTION_SEMANTIC_KIND,
  IDLE_INTENTION_WINDOW,
  MEASURED_TURN_CADENCE_MS,
  type PendingBatch,
  TURN_OPENING,
  type WorldFact,
} from "./event-pump.js";
import type { InFlightProgrammeReading } from "./program-status-wait.js";

/**
 * `a_quiet_stretch_belongs_to_her:<deferral>` - the ONE wake in this product that no event asked for.
 *
 * <p>
 * THE GAP IT CLOSES, in the product's own terms: `SALIENT_WAKE_KINDS` names what the world can say, so a companion nobody is
 * talking to and no `BodyProgram` is running for has NO moment in which she could decide to go and fish, sit down, or tidy
 * something. Every turn exists for a fact, and a day with no facts is a day she spends `idle`. The free-time fact is that
 * moment, and these cases are what keeps it from becoming the other thing a periodic wake can be: `round45`'s five
 * consecutive narrated turns while her body stood still.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE DEFERRAL TABLE. Every state the reading refuses to wake in is driven here by name, so a condition
 * added to `#idleIntentionDeferral` without a case is a member of the table that no test drives - and the printed count at
 * the end says how many were examined.
 * </p>
 */

type Sink = Readonly<{ deliver(batch: PendingBatch): Promise<void> }>;

function recorder(): Readonly<{ batches: PendingBatch[]; sink: Sink }> {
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

/** A pump whose clock the case moves, so "how long has it been quiet" is a measurement and not a sleep. */
function clock(): Readonly<{ now: () => number; advance: (ms: number) => void }> {
  let at = 1_700_000_000_000;
  return {
    now: () => at,
    advance: (ms) => {
      at += ms;
    },
  };
}

/** No plan: the journal says nothing is running, which is the state a free stretch is about. */
const NO_PLAN: InFlightProgrammeReading = Object.freeze({ programmes: Object.freeze([]), omittedProgrammes: 0 });

/** A plan with nodes left: its settlement is a presentable answer, so her own time is not what she is waiting for. */
const RUNNING_PLAN: InFlightProgrammeReading = Object.freeze({
  programmes: Object.freeze([
    {
      programId: "plan_cut_weeds",
      total: 3,
      settled: 1,
      remaining: 2,
      readAgeMs: 400,
      nodes: [],
      omitted: 0,
      unsettledTiles: [],
    },
  ]),
  omittedProgrammes: 0,
});

/** A real Mod snapshot payload, read off the wire contract (`protocol.ts`'s `Snapshot`). */
function snapshotFact(revision: number, overrides: Readonly<Record<string, unknown>> = {}): WorldFact {
  return {
    source: "stardew_mod",
    kind: "snapshot",
    eventId: `snapshot_${String(revision)}`,
    occurredAtMs: 1_000 + revision,
    correlationId: `snapshot_${String(revision)}`,
    revision,
    payload: {
      revision,
      presentationLocale: "zh-CN",
      timeOfDay: 900,
      dayOfMonth: 4,
      seasonIndex: 0,
      year: 1,
      weather: "sunny",
      location: "Farm",
      actorDispositionKind: "idle",
      ...overrides,
    },
  };
}

/** An execution the Mod has admitted and not ended: her body is in the world, so the stretch is not free. */
function runningReceipt(): WorldFact {
  return {
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: "receipt_running_1",
    correlationId: "receipt_running_1",
    revision: 1,
    occurredAtMs: 5,
    executionId: "exec_running_1",
    requestId: "request_running_1",
    payload: {
      actionId: "fish_here",
      state: "accepted",
      reasonCode: "accepted",
      revision: 1,
      evidence: null,
    },
  };
}

/** A world fact that wakes nobody by itself: a pending fact is already the reason for the next turn. */
function quietWorldFact(kind: string): WorldFact {
  return {
    source: "stardew_mod",
    kind: "world_fact",
    eventId: `event_${kind}`,
    sourceEventId: `event_${kind}`,
    correlationId: `fact_${kind}`,
    revision: 1,
    occurredAtMs: 5,
    semanticKind: kind,
    payload: { kind },
  };
}

function harness(readInFlight: () => InFlightProgrammeReading = () => NO_PLAN) {
  const runClock = clock();
  const pump = new CompanionEventPump(readInFlight, runClock.now);
  return { pump, runClock };
}

test("a_free_stretch_is_measured_from_the_last_fact_and_offered_when_it_has_passed", async () => {
  const { pump, runClock } = harness();
  assert.equal(
    pump.idleIntention.deferred,
    IDLE_INTENTION_DEFERRALS.noReading,
    "with no reading the Host cannot say the clock, the place or whether her body is free",
  );
  assert.equal(pump.idleIntention.dueInMs, undefined, "and nothing is on offer until it can");
  assert.equal(pump.takeIdleIntentionFact(), undefined, "a mint is never produced by a deferral");

  pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
  assert.equal(pump.idleIntention.deferred, undefined, "an idle body at 09:00 with nothing queued is a free stretch");
  assert.equal(pump.idleIntention.quietMs, 0, "and it is measured from the reading that just arrived");
  assert.equal(
    pump.idleIntention.dueInMs,
    IDLE_INTENTION_GAP_MS,
    "the wait is the product's own gap, not a number this test chose",
  );

  runClock.advance(IDLE_INTENTION_GAP_MS - 1);
  assert.equal(pump.idleIntention.dueInMs, 1, "one millisecond short is still a wait");
  assert.equal(pump.takeIdleIntentionFact(), undefined, "and it mints nothing");

  runClock.advance(1);
  assert.equal(pump.idleIntention.dueInMs, 0, "at the gap the wait is over");
  const fact = pump.takeIdleIntentionFact();
  assert.notEqual(fact, undefined, "and the fact exists");
  assert.equal(fact?.kind, "world_fact", "it rides the world_fact lane so `isDueFact` can open its turn");
  assert.equal(fact?.semanticKind, IDLE_INTENTION_SEMANTIC_KIND);
  assert.equal(fact?.payload.timeOfDay, 900, "and it states the clock the stretch belongs to");
  assert.equal(pump.idleIntention.asked, 1, "the mint is counted where it happens");
});

test("a_free_stretch_is_never_offered_while_something_is_in_the_way:<deferral>", async (t) => {
  const examined: string[] = [];

  // THE READING BEFORE ANY OBSERVATION: the Host cannot say the clock, the place, or whether her body is free, so it offers
  // nothing. Driven here rather than in the table below because its arrangement is the absence of one.
  {
    const runClock = clock();
    const pump = new CompanionEventPump(() => NO_PLAN, runClock.now);
    runClock.advance(IDLE_INTENTION_GAP_MS * 2);
    assert.equal(pump.idleIntention.deferred, IDLE_INTENTION_DEFERRALS.noReading);
    assert.equal(pump.takeIdleIntentionFact(), undefined, "a reading this Host does not have mints nothing");
    examined.push(IDLE_INTENTION_DEFERRALS.noReading);
  }

  const cases: readonly Readonly<{
    deferral: string;
    arrange: (pump: CompanionEventPump, runClock: { advance: (ms: number) => void }) => void;
  }>[] = [
    {
      deferral: IDLE_INTENTION_DEFERRALS.actorBusy,
      arrange: (pump) =>
        pump.enqueueFact(snapshotFact(1, { actorDispositionKind: "modal" }), FACT_PRODUCER.adapterIngress),
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.nightWindow,
      arrange: (pump) => pump.enqueueFact(snapshotFact(1, { timeOfDay: 2_250 }), FACT_PRODUCER.adapterIngress),
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.playerWaiting,
      arrange: (pump) => {
        pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
        pump.enqueuePlayerInput({
          source: "player_text",
          inputId: "input_1",
          text: "在吗",
          locale: "zh-CN",
          timestampMs: 5,
        });
      },
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.bodyBusy,
      arrange: (pump) => {
        pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
        pump.enqueueFact(runningReceipt(), FACT_PRODUCER.adapterIngress);
      },
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.planRunning,
      arrange: (pump) => pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress),
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.factsPending,
      arrange: (pump) => {
        pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
        pump.enqueueFact(quietWorldFact("npc_dialogue_presented"), FACT_PRODUCER.adapterIngress);
      },
    },
    {
      deferral: IDLE_INTENTION_DEFERRALS.quietMode,
      arrange: (pump) => {
        pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
        pump.setProactivenessLevel("quiet");
      },
    },
  ];

  for (const entry of cases) {
    const runClock = clock();
    const pump = new CompanionEventPump(
      entry.deferral === IDLE_INTENTION_DEFERRALS.planRunning ? () => RUNNING_PLAN : () => NO_PLAN,
      runClock.now,
    );
    entry.arrange(pump, runClock);
    runClock.advance(IDLE_INTENTION_GAP_MS * 2);
    assert.equal(
      pump.idleIntention.deferred,
      entry.deferral,
      `${entry.deferral}: the reading must name the state that is in the way rather than going quiet`,
    );
    assert.equal(pump.idleIntention.dueInMs, undefined, `${entry.deferral}: and nothing is scheduled while it lasts`);
    assert.equal(pump.takeIdleIntentionFact(), undefined, `${entry.deferral}: a deferral mints nothing`);
    examined.push(entry.deferral);
  }

  // The population is the table: a deferral with no case here is a state no gate drives.
  const undeclared = Object.values(IDLE_INTENTION_DEFERRALS).filter(
    (deferral) => deferral !== IDLE_INTENTION_DEFERRALS.alreadyAsked && !examined.includes(deferral),
  );
  assert.deepEqual(undeclared, [], "a deferral the reading can answer with must be driven by a case");
  t.diagnostic(
    `deferrals examined ${String(examined.length)} · asked ${String(IDLE_INTENTION_DEFERRALS.alreadyAsked)}`,
  );
});

test("a_free_stretch_is_offered_once_per_game_hour, not once per timer", async () => {
  const { pump, runClock } = harness();
  pump.enqueueFact(snapshotFact(1, { timeOfDay: 900 }), FACT_PRODUCER.adapterIngress);
  runClock.advance(IDLE_INTENTION_GAP_MS);
  assert.notEqual(pump.takeIdleIntentionFact(), undefined, "the first offer of the hour");

  // THE NEXT ONE IS ANOTHER HOUR, even though the clock says the silence is as long again: what bounds a periodic wake is
  // not only "it is quiet" but "the day moved". A companion who reads the fact and chooses to keep standing still has not
  // asked to be asked again.
  runClock.advance(IDLE_INTENTION_GAP_MS);
  pump.enqueueFact(snapshotFact(2, { timeOfDay: 950 }), FACT_PRODUCER.adapterIngress);
  runClock.advance(IDLE_INTENTION_GAP_MS);
  assert.equal(
    pump.idleIntention.deferred,
    IDLE_INTENTION_DEFERRALS.alreadyAsked,
    "09:50 is still the hour already asked",
  );
  assert.equal(pump.takeIdleIntentionFact(), undefined);

  pump.enqueueFact(snapshotFact(3, { timeOfDay: 1_005 }), FACT_PRODUCER.adapterIngress);
  runClock.advance(IDLE_INTENTION_GAP_MS);
  assert.notEqual(pump.takeIdleIntentionFact(), undefined, "the next game hour offers the next stretch");
  assert.equal(pump.idleIntention.asked, 2);
});

test("the_quiet_stretch_wakes_her_and_the_turn_may_deliver_nothing", async () => {
  const { pump, runClock } = harness();
  pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
  runClock.advance(IDLE_INTENTION_GAP_MS);
  const fact = pump.takeIdleIntentionFact();
  assert.notEqual(fact, undefined);
  // THE MINT TRAVELS THE ONE ADMISSION DOOR, as every Host-minted fact does.
  pump.enqueueFact(fact!, FACT_PRODUCER.idleIntention);

  const turns = recorder();
  const flushed = await pump.flush(turns.sink);
  assert.equal(flushed.kind, "opened", `a due wake must open a turn (${flushed.kind})`);
  assert.ok(flushed.kind === "opened");
  assert.equal(
    flushed.opener,
    TURN_OPENING.due,
    "and it is the `due` opener, which is what the loop's silent-terminator gate keys on",
  );
  assert.notEqual(TURN_OPENING.due, TURN_OPENING.playerInput, "a player-opened turn owes words; this one does not");
  const batch = turns.batches.at(-1);
  assert.equal(batch?.opener, TURN_OPENING.due);
  assert.ok(batch?.facts.some((carried) => carried.semanticKind === IDLE_INTENTION_SEMANTIC_KIND));
  // THE LINE STATES THE ABSENCE AND AN OPTION, and it may not become an order to speak: the sentence the model reads is the
  // fact's own meaning (`fact-brief.ts`), and the whole point of this wake is that it can be answered with silence.
  assert.match(batch?.text ?? "", /没人等你回话/u, `the turn must say her time is her own: ${batch?.text ?? ""}`);
  assert.match(batch?.text ?? "", /也不必报备/u, "and that she owes nobody a report");
  assert.doesNotMatch(
    batch?.text ?? "",
    /(必须|一定要)(说|讲|汇报)/u,
    "a free stretch may never be an obligation to speak - that is round45's defect at a new schedule",
  );
});

test("the_free_time_fact_claims_no_world_change_and_is_classified_by_its_own_table", async () => {
  const { pump, runClock } = harness();
  pump.enqueueFact(snapshotFact(1), FACT_PRODUCER.adapterIngress);
  runClock.advance(IDLE_INTENTION_GAP_MS);
  const fact = pump.takeIdleIntentionFact();
  assert.notEqual(fact, undefined);
  assert.equal(
    describeWorldChange(fact!, undefined),
    undefined,
    "an intention describes the absence of events: it must not re-arm the stale-reading measurement",
  );
  assert.equal(
    FACT_TURN_CONSEQUENCE[`semantic:${IDLE_INTENTION_SEMANTIC_KIND}`],
    "decision",
    "the classification is derived from the wake table, not from a second list",
  );
  // THE BOUNDS ARE THE DESIGN. A gap no longer than one delivered turn would be a turn every turn; a window that admitted
  // the night would send her off to do something of her own while the day was ending.
  assert.ok(IDLE_INTENTION_GAP_MS > MEASURED_TURN_CADENCE_MS, "a free stretch is longer than one delivered turn");
  assert.ok(
    IDLE_INTENTION_GAP_MS <= MEASURED_TURN_CADENCE_MS * 2,
    "a free stretch fits ordinary 10-minute co-play rather than forcing ~3 minutes of silence",
  );
  assert.ok(IDLE_INTENTION_WINDOW.latest <= 2_200, "and the offer stops at the night curve");
  assert.ok(IDLE_INTENTION_WINDOW.earliest >= 600, "and it does not start before the day does");
});
