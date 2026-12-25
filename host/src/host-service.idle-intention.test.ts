import assert from "node:assert/strict";
import test from "node:test";

import { CompanionLoop } from "./companion-loop.js";
import { createIdleIntentionFact } from "./event-pump-contracts.js";
import { composeFactBrief } from "./fact-brief.js";
import {
  type CompanionEventPump,
  FACT_PRODUCER,
  IDLE_INTENTION_GAP_MS,
  IDLE_INTENTION_SEMANTIC_KIND,
} from "./event-pump.js";
import { CompanionHostService } from "./host-service.js";

/**
 * `a_quiet_day_belongs_to_her:host` - the DRIVER of the one wake no event asks for.
 *
 * <p>
 * THE GAP: `SALIENT_WAKE_KINDS` names what the world can say, so nothing in the product gives a companion a moment of her
 * own. Measured in the design's own terms: a player who is busy and no `BodyProgram` running means no facts, and no facts
 * means no turn, for as long as it lasts. This layer is where that moment is created - the pump says how long the silence
 * has to last (`idleIntention`), and `#armIdleIntention` arms ONE timer for it.
 * </p>
 *
 * <p>
 * WHAT THESE CASES PIN, and each is a way a periodic wake goes wrong: it must open exactly one turn; that turn may deliver
 * NO text (`silent_terminator:due`, which is the difference between a life and a speaking schedule); it must not be
 * re-armed by its own settlement (the next offer waits for the next game hour); and `close` must leave no timer behind.
 * </p>
 */

const BASE_MS = 1_700_000_000_000;

/** Enough microtask turns for one `flushSoon` (which awaits a promise and then a delivery) to finish. */
async function settle(): Promise<void> {
  for (let index = 0; index < 16; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function eventHarness() {
  let factListener: ((fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) => void) | undefined;
  return {
    events: {
      onFact(next: (fact: never) => void) {
        factListener = next as unknown as (fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) => void;
        return () => {
          factListener = undefined;
        };
      },
      onLifecycle() {
        return () => undefined;
      },
    },
    emit(fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) {
      factListener?.(fact);
    },
  };
}

/**
 * A Pi session whose answers this test writes.
 *
 * `speak: false` is the case that matters: the turn ends with an assistant message that carries no text at all, which is
 * exactly what a companion who read her own free time and chose to go and fish would produce.
 */
function scriptedSession() {
  const listeners = new Set<(event: unknown) => void>();
  const prompts: string[] = [];
  const emit = (event: unknown): void => {
    for (const listener of [...listeners]) listener(event);
  };
  let held: Promise<void> | undefined;
  let release: (() => void) | undefined;
  return {
    prompts,
    /** Make the next answer wait until `unhold()`, which is one turn in flight. */
    holdNext() {
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    unhold() {
      release?.();
      release = undefined;
      held = undefined;
    },
    session: {
      subscribe(listener: (event: unknown) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async sendUserMessage(batch: string) {
        prompts.push(batch);
        if (held !== undefined) await held;
        emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: batch }] } });
        emit({ type: "message_start", message: { role: "assistant", content: [], provider: "cpa-oai" } });
        emit({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "我到了。" }], stopReason: "stop" },
        });
        emit({ type: "agent_settled", aborted: false });
      },
      async abort() {},
      clearQueue() {},
      async waitForIdle() {},
    },
  };
}

/** A real Mod snapshot: an idle body at 09:00 on the farm. */
function snapshotFact(revision: number) {
  return {
    source: "stardew_mod",
    kind: "snapshot" as const,
    eventId: `snapshot_${String(revision)}`,
    occurredAtMs: BASE_MS,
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
    },
  };
}

function idleIntentionFactLinePrefix(): string {
  const idleBrief = composeFactBrief({
    inputs: [],
    snapshot: undefined,
    locale: "zh-CN",
    events: [
      createIdleIntentionFact({
        eventId: "idle_ref",
        revision: 1,
        occurredAtMs: 0,
        timeOfDay: 900,
        quietMs: 1,
        gapMs: 1,
        asked: 1,
      }),
    ],
  });
  const prefix = (idleBrief.split("\n").find((line) => line.startsWith("- ")) ?? "").replace(/\s+·.*$/u, "");
  assert.ok(prefix.length > 2, `idle_intention brief rendered no fact line: ${idleBrief}`);
  return prefix;
}

function host() {
  const adapter = eventHarness();
  const scripted = scriptedSession();
  const loop = new CompanionLoop(scripted.session as never);
  const service = new CompanionHostService(loop, adapter.events as never);
  // ATTACH FIRST: the arrival turn is minted at the attach boundary (cceptInitialFacts), and this harness drives the
  // same sequence a real mount does.
  service.acceptInitialFacts([]);
  return { adapter, scripted, loop, service };
}

test("a_quiet_day_belongs_to_her:host - one turn is offered, it may be silent, and the next waits for the next hour", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  try {
    // The arrival turn: a first snapshot with a clock is what the Host says "I am here" on, and it settles immediately.
    adapter.emit(snapshotFact(1));
    await settle();
    assert.equal(scripted.prompts.length, 1, "the arrival is the one turn attach owes");

    // FROM HERE NOTHING HAPPENS. The pump measures the silence from the last fact and reports how much longer it has to last.
    const waiting = loop.pump.idleIntention;
    assert.equal(
      waiting.deferred,
      undefined,
      `an idle body at 09:00 with nothing queued is a free stretch (${waiting.deferred}) pendingCount=${String(loop.pump.pendingCount)} prompts=${String(scripted.prompts.length)} delivery=${JSON.stringify(loop.lastTurnDelivery)}`,
    );
    assert.equal(waiting.dueInMs, IDLE_INTENTION_GAP_MS, "and the Host arms its one timer from the pump's own reading");
    assert.deepEqual(
      service.idleIntentionWait,
      { armed: true, armedForMs: IDLE_INTENTION_GAP_MS, dueInMs: IDLE_INTENTION_GAP_MS },
      "the timer is armed exactly once, for the wait the pump reported",
    );

    t.mock.timers.tick(IDLE_INTENTION_GAP_MS);
    await settle();
    assert.equal(
      scripted.prompts.length,
      2,
      `the silence must be answered by exactly one turn (${String(scripted.prompts.length)}) reading=${JSON.stringify(loop.pump.idleIntention)} armed=${JSON.stringify(service.idleIntentionWait)}`,
    );
    assert.ok(
      (scripted.prompts[1] ?? "").includes(idleIntentionFactLinePrefix()),
      `and that turn states the free-time window rather than a backlog fact: ${scripted.prompts[1] ?? ""}`,
    );
    assert.equal(
      loop.pump.idleIntention.asked,
      1,
      "one free-time fact was minted, by the pump, through the same admission door as every Host-minted fact",
    );
    assert.equal(
      loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.idleIntention],
      1,
      "and the account attributes the turn to the free-time producer, so a run can count these separately",
    );

    // THE ANSWER WAS SILENCE. A turn with no assistant text and no tool call is answered by the provider-empty path, which is
    // a named ending rather than a delivery - so what this asserts is that no bubble was owed and none was invented.
    const delivery = loop.lastTurnDelivery;
    assert.notEqual(delivery, undefined, "the turn published its own delivery record");
    assert.equal(delivery?.delivered, 0, `a free stretch may deliver nothing (${JSON.stringify(delivery)})`);

    // THE NEXT OFFER IS ANOTHER HOUR: the settlement re-armed nothing, because the pump answers `already_asked` and
    // `#armIdleIntention` arms nothing for a deferral.
    assert.equal(loop.pump.idleIntention.deferred, "already_asked");
    t.mock.timers.tick(IDLE_INTENTION_GAP_MS * 4);
    await settle();
    assert.equal(
      scripted.prompts.length,
      2,
      `the timer must not become a schedule: ${String(scripted.prompts.length)} turns after four more gaps`,
    );
  } finally {
    service.close();
  }
});

test("a_quiet_day_belongs_to_her:host - a turn still in flight buys no second turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  try {
    // Hold the arrival turn open, so the silence the timer fires into is a silence with a turn already running.
    scripted.holdNext();
    adapter.emit(snapshotFact(1));
    await settle();
    t.mock.timers.tick(IDLE_INTENTION_GAP_MS * 2);
    await settle();
    assert.equal(
      loop.pump.idleIntention.asked,
      0,
      "a turn that never settles means nothing is quiet: the free stretch is measured from real work, not from a timer",
    );
    assert.equal(scripted.prompts.length, 1, "and the only turn is the one still being produced");
    scripted.unhold();
    await settle();
  } finally {
    service.close();
  }
});

test("a_quiet_day_belongs_to_her:host - close leaves no free-time timer behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  adapter.emit(snapshotFact(1));
  await settle();
  assert.equal(loop.pump.idleIntention.dueInMs, IDLE_INTENTION_GAP_MS, "the timer is armed");
  service.close();
  t.mock.timers.tick(IDLE_INTENTION_GAP_MS * 2);
  await settle();
  assert.equal(scripted.prompts.length, 1, "and a closed session mints nothing after it");
});

test("the free-time fact names itself in the batch the model reads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  try {
    adapter.emit(snapshotFact(1));
    await settle();
    t.mock.timers.tick(IDLE_INTENTION_GAP_MS);
    await settle();
    const fact = loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.idleIntention];
    assert.equal(fact, 1);
    assert.ok(
      (scripted.prompts.at(-1) ?? "").includes(idleIntentionFactLinePrefix()),
      "the line states the free-time observation from the single authority table",
    );
    assert.equal(
      IDLE_INTENTION_SEMANTIC_KIND,
      "idle_intention",
      "the kind is stable: run artifacts and the brief's own table are keyed on this spelling",
    );
  } finally {
    service.close();
  }
});

test("a_quiet_day_belongs_to_her:host - pump_aged refresh at MEASURED_TURN_CADENCE_MS does not starve idle_intention", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  let revision = 1;
  let observeCalls = 0;
  loop.pump.attachWorldStateRefresh({
    observe: async (_look, asker) => {
      observeCalls += 1;
      assert.equal(asker, "pump_aged");
      revision += 1;
      const next = snapshotFact(revision);
      adapter.emit({
        ...next,
        occurredAtMs: Date.now(),
        payload: { ...next.payload, timeOfDay: 910 },
      });
    },
    publish: (fact) => service.acceptHostMintedFact(fact, FACT_PRODUCER.worldStateRefreshRefused),
  });
  try {
    adapter.emit(snapshotFact(1));
    await settle();
    assert.equal(scripted.prompts.length, 1);

    // Simulate two passive snapshot/reading polls before IDLE_INTENTION_GAP_MS (unchanged location/actor):
    // neither a pump_aged poll nor an unchanged snapshot restate may starve idle_intention.
    t.mock.timers.tick(30_000);
    adapter.emit(snapshotFact(1));
    await settle();

    // Advance past FIRST_STALE_TURN's cadence + remaining gap so #namedWaitLook / #armReadingLook also runs:
    t.mock.timers.tick(IDLE_INTENTION_GAP_MS - 30_000);
    await settle();

    assert.equal(
      loop.pump.idleIntention.asked,
      1,
      `unchanged snapshot or pump_aged refresh must not reset idle_intention quiet stretch (asked=${String(loop.pump.idleIntention.asked)}, reading=${JSON.stringify(loop.pump.idleIntention)}, observeCalls=${String(observeCalls)})`,
    );
    assert.equal(scripted.prompts.length, 2, "idle_intention turn must still open at IDLE_INTENTION_GAP_MS");
  } finally {
    service.close();
  }
});
