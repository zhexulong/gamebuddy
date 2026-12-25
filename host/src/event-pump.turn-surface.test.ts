import assert from "node:assert/strict";
import test from "node:test";
import {
  CompanionEventPump,
  FACT_PRODUCER,
  FACT_TURN_CONSEQUENCE,
  HELD_WORLD_DECLARATIONS,
  type HeldWorldDeclaration,
  NOT_OWED,
  type PendingBatch,
  PUMP_MINTED_WAKE_KINDS,
  SALIENT_WAKE_KINDS,
  TURN_OPENING,
  type WorldFact,
} from "./event-pump.js";
import { PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND } from "./program-settlement-digest.js";

/**
 * THE WAKE GATE: a turn opens only for a fact she may be woken FOR, and every decision fact that wakes nobody is CARRIED
 * into the next turn that does.
 *
 * <p>
 * THE QUESTION THIS FILE ASKS CHANGED ON 2026-12-07, AND THAT IS THE POINT. It used to ask whether the player's surface
 * could SHOW her answer: a fact off a seven-word presentation white-list opened no turn, and `round66` measured what the
 * other half of that rule cost - `turns opened 40 · bubbles delivered 30 · lost 12
 * {no_presentation_lease: 12}`. A turn that exists and speaks has to reach the player, so the surface question is gone;
 * what survives is the question a provider turn must actually be paid for, and the pump owns it
 * (`design/fact-authority.md` §3): is this fact one she may be WOKEN for - the world's own salient kind
 * (`SALIENT_WAKE_KINDS`), the pump's own mint (`PUMP_MINTED_WAKE_KINDS`), or a world that declares it will not move
 * (`heldWorldOf`)?
 * </p>
 * <p>
 * THE PROPERTY STILL HAS TWO DIRECTIONS, asserted together because either alone can be satisfied by moving the defect:
 * </p>
 * <ul>
 *   <li>OPENED ⇒ COUNTED. Every turn this pump hands a sink is counted under the opener that bought it, so the account and
 *       the batch cannot disagree about why she was woken.</li>
 *   <li>NOT OPENED ⇒ CARRIED. Every decision fact that wakes nobody is still owed to her: the call answers
 *       `not_owed {no_wake_kind {shape: n}}`, the ticket names the fact, `carriedInto` resolves to the batch that consumed
 *       it, and the fact is IN that batch - so she reads the outcome at the next turn that something else opens. 事件守恒.</li>
 * </ul>
 * <p>
 * THE POPULATION IS DERIVED FROM THE CLASSIFICATION. `FACT_TURN_CONSEQUENCE` is built from `EXECUTION_STATES`, the held and
 * wake tables and `SETTLED_PROGRAM_OUTCOMES`, and the wake half from `SALIENT_WAKE_KINDS` and `PUMP_MINTED_WAKE_KINDS`, so
 * a receipt state, a wake kind or a settlement outcome added to any of those appears here without this file changing. The
 * failure names the member that drifted.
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

/** One of the world's own salient kinds: the Mod's HUD line, a clock mark, a settlement. */
function salientFact(kind: string, sourceEventId = `fact_${kind}`): WorldFact {
  return {
    source: "stardew_mod",
    kind: "world_fact",
    eventId: `event_${kind}`,
    sourceEventId,
    correlationId: `fact_${kind}`,
    revision: 1,
    occurredAtMs: 5,
    semanticKind: kind,
    payload: { kind },
  };
}

/**
 * A world fact whose kind wakes nobody.
 *
 * `modal_presented` is not chosen for convenience: `round66` published eight of them and `SALIENT_WAKE_KINDS` does not
 * name it, so it is the measured shape of "the world said something and nothing about it is worth a turn" - unless it also
 * declares the world is waiting, which the case below drives.
 */
function wakelessWorldFact(): WorldFact {
  return salientFact("modal_presented");
}

/**
 * A world fact that DECLARES the world is waiting on it, one per declaration.
 *
 * The population is `HELD_WORLD_DECLARATIONS`, not a list written here: a declaration added to that table is driven below
 * without this file changing, and the payload is the shape the Mod publishes (`ModalPresentedPayload`), so what is driven
 * is what a real mount sends.
 */
function heldWorldFact(declaration: HeldWorldDeclaration): WorldFact {
  return {
    source: "stardew_mod",
    kind: "world_fact",
    eventId: `modal_${declaration}`,
    sourceEventId: `modal_${declaration}`,
    correlationId: `modal_${declaration}`,
    revision: 1,
    occurredAtMs: 5,
    semanticKind: "modal_presented",
    payload: { kind: "modal_presented", modalType: "DialogueBox", [declaration]: true },
  };
}

/** A node's terminal receipt: its own kind wakes nobody, because the programme's settlement is the one answer it is owed. */
function terminalReceipt(state: string): WorldFact {
  return {
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: `receipt_${state}`,
    correlationId: `receipt_${state}`,
    revision: 1,
    occurredAtMs: 5,
    executionId: `exec_${state}`,
    requestId: `request_${state}`,
    payload: {
      actionId: "harvest_crop",
      state,
      reasonCode: "crop_harvested",
      revision: 1,
      evidence: null,
      origin: { kind: "programme", programId: "plan_1", nodeId: "n001" },
    },
  };
}

function semanticEvent(kind: string): WorldFact {
  return {
    source: "stardew_mod",
    kind: "semantic_event",
    eventId: `semantic_${kind}`,
    correlationId: `semantic_${kind}`,
    revision: 1,
    occurredAtMs: 5,
    payload: { kind, revision: 1, reasonCode: "body_trace" },
  };
}

/** The settled-plan digest, in the one shape `settledProgramOutcome` reads: a total and the Mod's own node counts. */
function settlement(outcome: string): WorldFact {
  const won = outcome === "succeeded";
  return {
    source: "host_game_session",
    kind: "world_fact",
    eventId: "program_settled_plan_1",
    sourceEventId: "program_settled_plan_1",
    correlationId: "program_settled_plan_1",
    revision: 0,
    occurredAtMs: 5,
    semanticKind: PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND,
    payload: {
      kind: PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND,
      programId: "plan_1",
      settledAtMs: 4,
      total: 1,
      counts: won ? { succeeded: 1 } : { rejected: 1 },
      ok: won,
      reason: won ? null : "#0 harvest_crop:rejected",
      summary: won ? "1/1 完成" : "0/1 完成",
      nodes: [],
      omitted: 0,
    },
  };
}

function lifecycleFact(): WorldFact {
  return {
    source: "host_transport",
    kind: "lifecycle",
    eventId: "lifecycle_adapter_offline",
    correlationId: "lifecycle_adapter_offline",
    revision: 1,
    occurredAtMs: 5,
    payload: { kind: "disconnected" },
  };
}

/** One fact per shape the classification calls a `decision`, in the pump's own shape spelling (`factTurnShape`). */
function factOfShape(shape: string): WorldFact {
  if (shape.startsWith("receipt:")) return terminalReceipt(shape.slice("receipt:".length));
  if (shape.startsWith("semantic:")) return semanticEvent(shape.slice("semantic:".length));
  if (shape.startsWith("settled:")) return settlement(shape.slice("settled:".length));
  if (shape === "lifecycle") return lifecycleFact();
  return wakelessWorldFact();
}

/**
 * Every case this gate drives: one per `decision` shape, every world kind the pump lets wake her, and every wake the pump
 * mints itself.
 *
 * `world_fact` is one shape for every world fact that is not the settlement digest, so it covers both ends of the wake
 * question and a sample of one end would let the other pass by absence. The waking end is derived from
 * `SALIENT_WAKE_KINDS`; the pump-minted half is `PUMP_MINTED_WAKE_KINDS`, which is in this population because a wake that
 * stopped opening its turn has to fail here by name rather than quietly join the carried bucket.
 */
function decisionCases(): readonly Readonly<{ label: string; fact: WorldFact; wake: boolean }>[] {
  const shapes = Object.entries(FACT_TURN_CONSEQUENCE)
    .filter(([, consequence]) => consequence === "decision")
    .map(([shape]) => shape);
  const cases: Readonly<{ label: string; fact: WorldFact; wake: boolean }>[] = shapes.map((shape) =>
    Object.freeze({ label: shape, fact: factOfShape(shape), wake: false }),
  );
  for (const kind of Object.keys(SALIENT_WAKE_KINDS))
    if (kind !== PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND)
      cases.push(Object.freeze({ label: `world_fact:${kind}`, fact: salientFact(kind), wake: false }));
  for (const kind of Object.keys(PUMP_MINTED_WAKE_KINDS))
    cases.push(Object.freeze({ label: `due:${kind}`, fact: salientFact(kind), wake: true }));
  return Object.freeze(cases);
}

test("a_turn_is_opened_where_a_fact_wakes_her", async () => {
  const cases = decisionCases();
  assert.ok(cases.length > 0, "consequences examined 0: the classification declares no decision shape");
  assert.ok(
    Object.keys(SALIENT_WAKE_KINDS).length > 0,
    "consequences examined 0: no world kind may wake her, so this gate agrees with itself",
  );

  const opened: string[] = [];
  const carried: string[] = [];
  const wakes: string[] = [];
  const held: string[] = [];

  for (const { label, fact, wake } of cases) {
    const pump = new CompanionEventPump();
    const turns = recorder();
    pump.enqueueFact(fact, FACT_PRODUCER.adapterIngress);
    const flushed = await pump.flush(turns.sink);

    if (flushed.kind === "opened") {
      assert.notEqual(turns.batches[0], undefined, `${label}: an opened turn must be a delivery`);
      const expected = wake ? TURN_OPENING.due : TURN_OPENING.worldFact;
      assert.equal(
        pump.turnAccount.byReason[expected],
        1,
        `${label}: a turn that opens must be counted under the opener that bought it`,
      );
      if (wake) wakes.push(label);
      else opened.push(label);
      continue;
    }

    assert.equal(
      flushed.kind,
      "not_owed",
      `${label}: a fact either opens a turn or is answered not-owed (${flushed.kind})`,
    );
    assert.ok(flushed.kind === "not_owed");
    assert.equal(flushed.reason, NOT_OWED.noWakeKind, `${label}: the answer names the wake, not a re-statement`);
    assert.equal(turns.batches.length, 0, `${label}: no batch is composed for a call that owes no turn`);
    const account = pump.turnAccount;
    assert.equal(
      account.notOwed[NOT_OWED.noWakeKind],
      1,
      `${label}: the refusal is counted once, under its own reason`,
    );
    assert.deepEqual(
      account.noWakeKind,
      { [label === "world_fact" ? "world_fact:modal_presented" : label]: 1 },
      `${label}: and the braces name the SHAPE whose kind wakes nobody`,
    );
    carried.push(label);

    // THE CARRY IS PROVED BY ARRIVAL, not by the ticket's existence: the next turn some OTHER fact opens consumes the exact
    // fact, exactly once, and the ticket resolves to that batch.
    const ticket = flushed.carry;
    assert.ok(ticket.facts.length > 0, `${label}: the answer must carry a ticket naming the fact it declined`);
    assert.equal(pump.carriedInto(ticket), undefined, `${label}: \`undefined\` is the state that says "not yet"`);
    pump.enqueueFact(salientFact("time_milestone"), FACT_PRODUCER.adapterIngress);
    const next = await pump.flush(turns.sink);
    assert.equal(next.kind, "opened", `${label}: the next waking fact must open the turn the carried fact waits for`);
    const batch = turns.batches.at(-1)!;
    assert.equal(
      pump.carriedInto(ticket),
      batch.batchId,
      `${label}: the ticket resolves to the batch that consumed it`,
    );
    const declined = batch.facts.filter((entry) => entry.semanticKind !== "time_milestone");
    assert.equal(
      declined.length,
      1,
      `${label}: the declined fact travels exactly once, in the batch that wakes her next`,
    );
    assert.equal(pump.turnAccount.carry.held, 0, `${label}: and nothing is left waiting`);
  }

  // THE WORLD-LOCK, DRIVEN RATHER THAN ASSUMED. A fact that declares the world is waiting on it opens its turn even though
  // its own kind wakes nobody, and the account counts it under the declaration that bought it. `round76` is the run this
  // population is measured from: a `DialogueBox` with `isQuestion: true, blocksTimePass: true` and 610 seconds in which no
  // turn opened at all.
  for (const declaration of HELD_WORLD_DECLARATIONS) {
    const pump = new CompanionEventPump();
    const turns = recorder();
    pump.enqueueFact(heldWorldFact(declaration), FACT_PRODUCER.adapterIngress);
    const flushed = await pump.flush(turns.sink);
    const label = `held-world:${declaration}`;
    assert.equal(flushed.kind, "opened", `${label}: a world that has stopped must be answerable (${flushed.kind})`);
    assert.notEqual(turns.batches[0], undefined, `${label}: an opened turn must be a delivery`);
    const account = pump.turnAccount;
    assert.equal(
      account.heldWorld.byDeclaration[declaration],
      1,
      `${label}: and the turn is counted under its own declaration`,
    );
    assert.equal(
      account.noWakeKind["world_fact:modal_presented"],
      undefined,
      `${label}: a held world is not a wake refusal, whatever its shape is called`,
    );
    held.push(label);
  }

  const tally = `consequences examined ${String(cases.length)} · opened ${String(opened.length)} · wake ${String(wakes.length)} · carried ${String(carried.length)} · held-world ${String(held.length)}`;
  assert.equal(
    held.length,
    HELD_WORLD_DECLARATIONS.length,
    `${tally}: a declaration that holds the world must open its turn - the exception is declared, so it is measured`,
  );
  assert.equal(
    wakes.length,
    Object.keys(PUMP_MINTED_WAKE_KINDS).length,
    `${tally}: a declared wake must open its turn - it is the look, not the line, and waiting is how a stall goes unanswered`,
  );
  assert.ok(
    opened.length > 0,
    `${tally}: no salient kind opened a turn, so the opened half of this gate proves nothing`,
  );
  assert.ok(carried.length > 0, `${tally}: no shape was carried, so the carried half of this gate proves nothing`);
});

test("a_carried_fact_is_consumed: the plan's settlement is the decision, and it carries the node terminal it answers", async () => {
  const pump = new CompanionEventPump();
  const turns = recorder();
  pump.enqueueFact(terminalReceipt("succeeded"), FACT_PRODUCER.adapterIngress);
  const first = await pump.flush(turns.sink);
  assert.equal(
    first.kind,
    "not_owed",
    `a node's terminal receipt buys no turn of its own - the settlement is the one answer (${first.kind})`,
  );
  assert.ok(first.kind === "not_owed");
  assert.equal(first.reason, NOT_OWED.noWakeKind, "and the answer names the wake its kind cannot raise");
  assert.equal(turns.batches.length, 0, "no batch is composed for a call that owes no turn");
  assert.equal(pump.turnAccount.notOwed[NOT_OWED.noWakeKind], 1, "the refusal is counted");
  assert.deepEqual(
    pump.turnAccount.noWakeKind,
    { "receipt:succeeded": 1 },
    "and the account names the shape whose kind wakes nobody - the reading a fix has to move",
  );

  // THE SETTLEMENT IS THE DECISION and it is a salient wake kind: one answer per program, and the answer a plan is owed.
  pump.enqueueFact(settlement("refused"), FACT_PRODUCER.programSettlement);
  const second = await pump.flush(turns.sink);
  assert.equal(second.kind, "opened", `the settlement's answer must arrive (${second.kind})`);
  const batch = turns.batches[0]!;
  assert.equal(pump.carriedInto(first.carry), batch.batchId, "the node terminal arrives with the settlement's turn");
  assert.ok(
    batch.facts.some((fact) => fact.kind === "execution_receipt"),
    "and that turn CARRIES it, so nothing decided is dropped",
  );
  // ONCE. The windows were emptied by that batch, so the receipt cannot be delivered by a second turn.
  const third = await pump.flush(turns.sink);
  assert.equal(third.kind, "not_owed", `nothing is owed after the settlement's turn (${third.kind})`);
  assert.equal(turns.batches.length, 1, "and no second turn carries the same receipt");
});

/**
 * THE RETIRED PREDICATE DOES NOT COME BACK.
 *
 * <p>
 * The old rule asked whether the fact's `sourceEventId` was an opaque token, because that token WAS the presentation
 * lineage: a `world_fact` published with `{"kind":"time_milestone","sourceEventId":"day:1200"}` opened no turn, and its
 * answer - if a turn had been opened for it - was text nobody ever saw (`round40` lost its answers to settled plans that
 * way). The lineage is now the turn's own `batchId` (`companion-loop.ts#beginPlayerBatch`), so the fact's identity decides
 * nothing: the same kind opens its turn whatever its provenance is spelled like.
 * </p>
 * <p>
 * This is the falsifier for a regression that would re-open the silent-turn class: a pump that once more withheld a turn for
 * a non-opaque fact identity would answer `not_owed` here.
 * </p>
 */
test("the_retired_identity_test_does_not_withhold_a_turn: a salient kind opens whatever its provenance is spelled like", async () => {
  for (const sourceEventId of ["day:1200", "fact_time_milestone", "a".repeat(160)]) {
    const pump = new CompanionEventPump();
    const turns = recorder();
    pump.enqueueFact(salientFact("time_milestone", sourceEventId), FACT_PRODUCER.adapterIngress);
    const flushed = await pump.flush(turns.sink);
    assert.equal(
      flushed.kind,
      "opened",
      `a salient kind must open its turn whatever its \`sourceEventId\` looks like (${sourceEventId.slice(0, 24)})`,
    );
    assert.equal(
      pump.turnAccount.byReason[TURN_OPENING.worldFact],
      1,
      "and the opener is the world fact, not a lease this pump no longer keeps",
    );
  }
});
