import assert from "node:assert/strict";
import test from "node:test";
import { CompanionLoop, NO_NATIVE_PRESENTER } from "./companion-loop.js";
import {
  FACT_PRODUCER,
  FACT_TURN_CONSEQUENCE,
  HELD_WORLD_DECLARATIONS,
  type HeldWorldDeclaration,
  NOT_OWED,
  SALIENT_WAKE_KINDS,
  type WorldFact,
} from "./event-pump.js";
import { HELD_WORLD_ZH } from "./fact-brief.js";
import { PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND } from "./program-settlement-digest.js";

/**
 * SPEECH SHE PRODUCED IS SPEECH THE PLAYER SAW.
 *
 * <p>
 * MEASURED 2026-11-17 (`round66`): `turns opened 40 · bubbles delivered 30 · lost 12 {no_presentation_lease: 12}` - twelve
 * turns were opened, paid for, and their words were thrown away because the fact that opened them was not on a
 * presentation white-list. `2026-12-07` the owner retired that gate: a turn the pump legitimately opened and the model
 * answered with player-facing text is DELIVERED, and the presentation lineage is bound to the turn's own `batchId`
 * instead of to a token minted out of a fact.
 * </p>
 * <p>
 * So this file states the property at the seam where it was broken: for every decision shape the classification declares,
 * the turn either REACHES THE PLAYER (one bubble, nothing withheld) or it is never opened at all - and when it is not
 * opened the account says which shape raised no wake. There is no third state in which the provider is asked for words
 * nobody will see, which is the state `round66` counted twelve times.
 * </p>
 * <p>
 * THE POPULATION IS DERIVED. The decision half is `FACT_TURN_CONSEQUENCE` (built from `EXECUTION_STATES`, the held and wake
 * tables and `SETTLED_PROGRAM_OUTCOMES`), plus the world's own salient wake kinds (`SALIENT_WAKE_KINDS`), plus the player's
 * word - not a list written here.
 * </p>
 */

type SessionEvent = { type: string; message?: unknown; assistantMessageEvent?: unknown };

const SPOKEN = "我把这块地收拾了。";

/** A Pi session that keeps the batch it was handed and answers it with one text part. */
function speakingSession(received: string[]) {
  const listeners = new Set<(event: SessionEvent) => void>();
  const emit = (event: SessionEvent) => {
    for (const listener of [...listeners]) listener(event);
  };
  return {
    async sendUserMessage(batch: string) {
      received.push(batch);
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: batch }] } });
      // The shape Pi's own stream has: the assistant message starts, its text arrives as a delta, and the final content
      // lands at `message_end`. The projection reads the COMMITTED text, so a session that only emitted the end event
      // would answer `nothing_to_say` and this gate would be measuring the fixture instead of the product.
      const snapshot = { id: "assistant_turn", role: "assistant", content: [], stopReason: "pending" };
      emit({ type: "message_start", message: snapshot });
      emit({
        type: "message_update",
        message: snapshot,
        assistantMessageEvent: { type: "text_start", contentIndex: 0, partial: snapshot },
      });
      emit({
        type: "message_update",
        message: snapshot,
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: SPOKEN, partial: snapshot },
      });
      emit({
        type: "message_end",
        message: {
          id: "assistant_turn",
          role: "assistant",
          content: [{ type: "text", text: SPOKEN }],
          stopReason: "stop",
        },
      });
      emit({ type: "agent_settled" });
    },
    async abort() {},
    clearQueue() {},
    async waitForIdle() {},
    subscribe(next: (event: SessionEvent) => void) {
      listeners.add(next);
      return () => {
        listeners.delete(next);
      };
    },
  };
}

/**
 * One flush of the real loop: what the model read, and the loop's own delivery record when a turn was delivered at all.
 *
 * `delivered: false` is a STATE, not a failure: the pump answered `not_owed` because the fact's own kind raises no wake,
 * and the fact waits for a turn that something else opens.
 */
type FlushReading = Readonly<{
  delivered: boolean;
  text: string;
  toldCannotSpeak: boolean;
  bubbles: number;
  withheld: string | undefined;
  carried: readonly string[];
  noWakeKindShapes: Readonly<Record<string, number>>;
}>;

/**
 * The loop as the Game composition builds it, or as a reduced adapter does.
 *
 * `presenter: false` is the composition that never installs a Game presentation surface - the one case where a turn the
 * pump legitimately opened still has nowhere to put its bubble.
 */
function loopOf(received: string[], options: Readonly<{ presenter: boolean }>) {
  return new CompanionLoop(
    speakingSession(received) as never,
    options.presenter
      ? { beginPlayerBatch() {}, endBatch() {}, async presentNativeAssistantContent() {} }
      : { beginPlayerBatch() {}, endBatch() {} },
  );
}

async function flushOf(
  fact: WorldFact | undefined,
  playerSource: string | undefined,
  presenter = true,
): Promise<FlushReading> {
  const received: string[] = [];
  const loop = loopOf(received, { presenter });
  const stderrWrite = process.stderr.write;
  let printed = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    printed += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    if (playerSource !== undefined) {
      loop.pump.enqueuePlayerInput({
        source: "player_text",
        inputId: "input_gate",
        eventId: playerSource,
        text: "去把菜收了",
        locale: "zh-CN",
        timestampMs: 1,
      });
    } else if (fact !== undefined) {
      loop.pump.enqueueFact(fact, FACT_PRODUCER.adapterIngress);
    }
    await loop.flush();
  } finally {
    process.stderr.write = stderrWrite;
  }
  const noWakeKindShapes = { ...loop.pump.turnAccount.noWakeKind };
  const line = printed.split("\n").find((entry) => entry.startsWith("NATIVE_COMPANION_TURN_DELIVERY "));
  if (line === undefined) {
    assert.deepEqual(
      received,
      [],
      `a turn that printed no delivery record must not have reached the model: ${printed}`,
    );
    return Object.freeze({
      delivered: false,
      text: "",
      toldCannotSpeak: false,
      bubbles: 0,
      withheld: undefined,
      carried: [],
      noWakeKindShapes,
    });
  }
  const record = JSON.parse(line.slice("NATIVE_COMPANION_TURN_DELIVERY ".length)) as Record<string, unknown>;
  // THE RETIRED VOCABULARY MUST NOT COME BACK. The record used to carry `lease:{admitted}`: whether the fact that opened
  // the turn was on a presentation white-list. That decision no longer exists, and a field that can only ever be `true` is
  // the decoration this unit deleted.
  assert.equal("lease" in record, false, "the turn-delivery record no longer reports a presentation lease");
  assert.equal(received.length, 1, `a delivered turn reaches the model exactly once, got ${String(received.length)}`);
  const text = received[0] ?? "";
  return Object.freeze({
    delivered: true,
    text,
    toldCannotSpeak: text.includes("<speech-surface>"),
    bubbles: record.bubbles as number,
    withheld: record.withheld as string | undefined,
    carried: record.carried as readonly string[],
    noWakeKindShapes,
  });
}

function worldFactOf(kind: string, sourceEventId = `fact_${kind}`): WorldFact {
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

/** One fact a kind declares the world is waiting on, in the payload field that says so. */
function heldFact(declaration: HeldWorldDeclaration): WorldFact {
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

function receiptOf(state: string): WorldFact {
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

function semanticEventOf(kind: string): WorldFact {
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

function settlementOf(outcome: string): WorldFact {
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

function factOfShape(shape: string): WorldFact {
  if (shape.startsWith("receipt:")) return receiptOf(shape.slice("receipt:".length));
  if (shape.startsWith("semantic:")) return semanticEventOf(shape.slice("semantic:".length));
  if (shape.startsWith("settled:")) return settlementOf(shape.slice("settled:".length));
  if (shape === "lifecycle") return lifecycleFact();
  return worldFactOf("modal_presented");
}

/** One case per decision shape, plus every world kind the pump lets wake her (see the pump-side gate). */
function decisionCases(): readonly Readonly<{ label: string; fact: WorldFact }>[] {
  const shapes = Object.entries(FACT_TURN_CONSEQUENCE)
    .filter(([, consequence]) => consequence === "decision")
    .map(([shape]) => shape);
  const cases = shapes.map((shape) => Object.freeze({ label: shape, fact: factOfShape(shape) }));
  for (const kind of Object.keys(SALIENT_WAKE_KINDS))
    if (kind !== PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND)
      cases.push(Object.freeze({ label: `world_fact:${kind}`, fact: worldFactOf(kind) }));
  return Object.freeze(cases);
}

test("every_decision_shape_either_reaches_the_player_or_is_carried", async () => {
  const cases = decisionCases();
  assert.ok(cases.length > 0, "turns examined 0: the classification declares no decision shape");
  assert.ok(Object.keys(SALIENT_WAKE_KINDS).length > 0, "turns examined 0: no world kind may wake her");

  const delivered: string[] = [];
  const carried: string[] = [];
  const violations: string[] = [];

  // The player's own words are the other opener, and they are not a fact kind at all.
  for (const { label, fact } of [
    ...cases,
    Object.freeze({ label: "player_input", fact: undefined as WorldFact | undefined }),
  ]) {
    const reading = await flushOf(fact, fact === undefined ? "player_source_gate" : undefined);
    if (!reading.delivered) {
      const shapes = Object.keys(reading.noWakeKindShapes);
      if (fact !== undefined && shapes.length > 0) carried.push(`${label} {${shapes.join(", ")}}`);
      else violations.push(`${label}: no turn, and nothing was accounted for`);
      continue;
    }
    delivered.push(label);
    if (reading.toldCannotSpeak) violations.push(`${label}: told its words would not be shown`);
    if (reading.bubbles !== 1) violations.push(`${label}: committed ${String(reading.bubbles)} bubbles`);
    if (reading.withheld !== undefined)
      violations.push(`${label}: withheld ${reading.withheld} (carried ${JSON.stringify(reading.carried)})`);
  }

  const tally = `turns examined ${String(cases.length + 1)} · delivered ${String(delivered.length)} · carried ${String(carried.length)} · violations ${String(violations.length)}`;
  assert.ok(delivered.length > 0, `${tally}: no case reached the model, so the delivered half proves nothing`);
  assert.ok(carried.length > 0, `${tally}: no case was carried, so the carried half proves nothing`);
  assert.deepEqual(violations, [], `${tally}: these turns asked the provider for words nobody was ever shown`);
});

test("unleased_turns_do_not_inject_speech_surface_block_outside_authority", async () => {
  const received: string[] = [];
  const loop = loopOf(received, { presenter: true });
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "input_without_source",
    text: "你在做什么？",
    locale: "zh-CN",
    timestampMs: 1,
  });
  await loop.flush();
  assert.equal(
    received.length,
    1,
    "a person's word still opens a turn: it is not a fact and no wake rule holds it back",
  );
  assert.equal(
    (received[0] ?? "").includes("<speech-surface>"),
    false,
    "companion-loop must not inject unauthorized <speech-surface> blocks into model turns",
  );
});

/**
 * THE FALSIFIER: a kind the world may wake her for reaches the player, and a shape that raises no wake is the one that does
 * not. The difference is the KIND, so this reads the pump rather than a constant this file also wrote.
 */
test("a_salient_fact_reaches_the_player_and_a_wakeless_receipt_is_carried", async () => {
  const reading = await flushOf(worldFactOf("time_milestone"), undefined);
  assert.equal(reading.delivered, true, "a salient world kind opens its turn");
  assert.equal(reading.bubbles, 1, "and her answer is one bubble the player reads");
  assert.equal(reading.withheld, undefined, "nothing about that turn is withheld");
  assert.deepEqual(reading.noWakeKindShapes, {}, "and nothing was refused");

  const refused = await flushOf(receiptOf("succeeded"), undefined);
  assert.equal(refused.delivered, false, "a programme node's receipt buys no turn of its own");
  assert.deepEqual(refused.noWakeKindShapes, { "receipt:succeeded": 1 }, "and the account says which shape and why");
  assert.equal(NOT_OWED.noWakeKind, "no_wake_kind", "the reason this test reads is the one the account prints");
});

/**
 * THE COMPOSITION THAT INSTALLED NO PRESENTER: the one turn that still ends with a named bubble nobody saw.
 *
 * <p>
 * A PRODUCTION Game composition installs one before ingress opens, so this is the reduced-adapter case - and it is the
 * only remaining population of the loop's own withheld name, which is why it is driven here
 * (`native-companion-turn-delivery.test.ts` names this suite as the one that covers it).
 * </p>
 */
test("a_turn_with_no_presenter_names_itself", async () => {
  const reading = await flushOf(worldFactOf("time_milestone"), undefined, false);
  assert.equal(reading.delivered, true, "the turn still exists: the model was asked and it answered");
  assert.equal(reading.bubbles, 0, "and no bubble was committed, because there was nowhere to commit one");
  assert.equal(
    reading.withheld,
    NO_NATIVE_PRESENTER,
    "the turn names the missing presenter instead of reading as silence",
  );
});

/**
 * THE HELD WORLD, MEASURED: a menu that stopped the clock opens its turn, states what is blocking, and - unlike before
 * 2026-12-07 - its words are DELIVERED rather than withheld for want of a lease.
 *
 * <p>
 * `round76` spent 610 seconds with a `DialogueBox` on the screen and no turn at all; the exception that fixed it then had
 * to pay for the turn's words with `no_presentation_lease`, so the answer to a menu the player was staring at was text
 * nobody saw. Every declaration is driven, so a declaration added to `HELD_WORLD_DECLARATIONS` is covered here without this
 * file changing.
 * </p>
 */
test("a_held_world_is_answered_and_its_words_reach_the_player", async () => {
  assert.ok(HELD_WORLD_DECLARATIONS.length > 0, "declarations examined 0: nothing can hold a world");
  const delivered: string[] = [];
  const findings: string[] = [];
  for (const declaration of HELD_WORLD_DECLARATIONS) {
    const reading = await flushOf(heldFact(declaration), undefined);
    if (!reading.delivered) {
      findings.push(
        `${declaration}: a held world opened no turn at all, which is the defect this exception exists for`,
      );
      continue;
    }
    delivered.push(declaration);
    if (reading.toldCannotSpeak)
      findings.push(`${declaration}: unauthorized <speech-surface> injection appeared in delivered turn`);
    if (reading.bubbles !== 1)
      findings.push(`${declaration}: committed ${String(reading.bubbles)} bubbles for text the model produced`);
    if (reading.withheld !== undefined) findings.push(`${declaration}: the bubble is withheld as ${reading.withheld}`);
    if (!reading.text.includes(HELD_WORLD_ZH[declaration]))
      findings.push(`${declaration}: the turn does not state what is blocking in the words the prompt has for it`);
    if (!reading.text.includes("DialogueBox"))
      findings.push(`${declaration}: the turn does not name the modal that is holding the world`);
  }
  assert.deepEqual(
    findings,
    [],
    `declarations examined ${String(HELD_WORLD_DECLARATIONS.length)}: ${findings.join("; ")}`,
  );
  assert.equal(
    delivered.length,
    HELD_WORLD_DECLARATIONS.length,
    `declarations examined ${String(HELD_WORLD_DECLARATIONS.length)} · delivered ${String(delivered.length)}`,
  );
});
