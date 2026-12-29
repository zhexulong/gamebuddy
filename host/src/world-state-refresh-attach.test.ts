/**
 * GATE `world_state_refresh_port_attached`: the pump the Game composition builds can refresh a stale reading, and what it
 * asks for is the integration's own observation route.
 *
 * <p>
 * MEASURED 2026-11-10 (`round45`): the world reading froze at `revision 352` for the run's last fifty turns while the clock
 * walked through two pass-outs, and nothing acted on it - being told the picture was old WAS the entire repair, because in
 * a narration loop that is what she does not act on. The pump's own behaviour is pinned in `world-state-refresh.test.ts`
 * with a stub port; what that file cannot read is whether the COMPOSITION installs one, and the pump belongs to the loop
 * `createHostGameRuntimeMaterializer` builds, which nothing the materialized runtime returns carries.
 * </p>
 *
 * <p>
 * So the reading is taken through the one constructor that composition uses (`createGameCompanionLoop`): the loop it
 * returns already holds the pump, and `worldStateRefresh.attached` is the pump's own answer rather than a second spelling
 * of the wiring. Deleting the port from that constructor reds this file by name
 * (`world_state_refresh_port_not_attached`), which is the assertion a source text cannot give.
 * </p>
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createGameCompanionLoop } from "./extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js";
import {
  FACT_PRODUCER,
  type CompanionEventPump,
  WORLD_STATE_REFRESH_ATTEMPTS,
  WORLD_STATE_REFRESH_REFUSED_SEMANTIC_KIND,
  type WorldFact,
} from "./event-pump.js";
import { worldStateStaleThreshold } from "./fact-brief.js";
import type { GameConnection } from "./game-connection.js";
import {
  OBSERVATION_LOOK,
  type ObservationLook,
  type ObserveAsker,
  type Snapshot,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * The world as the Mod admitted it, at `revision`, with the clock following that number.
 *
 * The clock is not decoration: a reading is identified by its CONTENT (`readingContentIdentity`), and a revision is the
 * Mod's action echo - so two readings that differ only in that number are ONE reading, and a crossing built on them would
 * spend one budget while the test believed it had three. A later observation of a later world is a later clock.
 */
function reading(revision: number): Snapshot {
  return {
    revision,
    location: "FarmHouse",
    tile: { x: 9, y: 9 },
    stamina: 270,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 3,
    enabledActionIds: [],
    presentationLocale: "zh-CN",
    exhausted: false,
    timeOfDay: 600 + (revision % 600),
    dayOfMonth: 6,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    currentTool: "(T)Axe",
    currentToolSlot: 0,
    toolSlots: [],
    inventoryItemFacts: [],
    cropTargets: [],
  } as unknown as Snapshot;
}

function snapshotFact(revision: number): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    kind: "snapshot" as const,
    eventId: `snapshot_${String(revision)}`,
    correlationId: `observe_${String(revision)}`,
    revision,
    payload: reading(revision) as never,
  });
}

/**
 * A fact the world published that says nothing about where the world IS: a modal opening.
 *
 * The population a spent refresh budget must NOT be earned back by: a turn the world opened without moving, which is what
 * separates "the bound is per world statement" from "the bound is per flush" (`AUTO_OBSERVE_REARM`).
 */
function silentFact(index: number): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    kind: "semantic_event" as const,
    eventId: `modal_presented_${String(index)}`,
    correlationId: `modal_presented_${String(index)}`,
    revision: 500,
    observedTick: index,
    payload: Object.freeze({ kind: "modal_presented", index }),
  });
}

/**
 * One delivered turn, admitted the way the Host admits it: the fact, then whatever the pump minted for it.
 *
 * `say` is the person's own words, and it is what makes the first turn DELIVER: a snapshot alone opens nothing
 * (`TURN_OPENING`: a reading is standing state), so a fixture that never speaks ages nothing and would prove nothing about
 * the cure.
 */
async function deliverTurn(pump: CompanionEventPump, fact: WorldFact, say = false): Promise<void> {
  pump.enqueueFact(fact, FACT_PRODUCER.worldStateRefreshRefused);
  if (say)
    pump.enqueuePlayerInput({
      source: "player_text",
      inputId: `player_input_attach_${String(fact.revision)}`,
      text: "我到了。",
      locale: "zh-CN",
      timestampMs: 1_790_000_000_000,
    });
  const stale = pump.takeWorldStateStaleFact();
  if (stale !== undefined) pump.enqueueFact(stale, FACT_PRODUCER.worldStateRefreshRefused);
  await pump.flush({
    async deliver() {
      return undefined;
    },
  });
}

/**
 * How many turns of one held reading the fixtures drive: enough to reach its first stale notice, and enough to reach the
 * last of the `WORLD_STATE_REFRESH_ATTEMPTS` budgets.
 *
 * Both derived from the thresholds the block itself uses (`worldStateStaleThreshold`), so a bound that gains or loses a
 * probe does not have to be found here. The `+ 1` is the turn in which the age is read: a delivery's `ageTurns` counts the
 * deliveries BEFORE the turn that reads it.
 */
const FIRST_STALE_TURN = worldStateStaleThreshold(0) + 1;
const LAST_PROBE_TURN = worldStateStaleThreshold(WORLD_STATE_REFRESH_ATTEMPTS - 1) + 1;

/** A refusal is published from a promise continuation, so it lands after the turn that produced it. */
const drained = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the pump the composition builds reports its stale-refresh port attached, and asks the integration's own route", async () => {
  const asked: unknown[] = [];
  const published: WorldFact[] = [];
  const connection = {
    observe(): Promise<unknown> {
      asked.push(this);
      return Promise.resolve(Object.freeze({}));
    },
  };
  const loop = createGameCompanionLoop({
    session: {} as never,
    connection: connection as unknown as GameConnection,
    publish: (fact) => {
      published.push(fact);
    },
    // This reading is about the refresh port; the environment record has its own gate
    // (`event-pump.environment-facts-record.test.ts`).
    environmentFactsRecord: () => {},
  });
  assert.equal(
    loop.pump.worldStateRefresh.attached,
    true,
    "world_state_refresh_port_not_attached: the loop the Game composition drives came without a port, so every stale " +
      "reading it states is answered by silence - the 601 s of `round45`",
  );
  assert.equal(
    loop.pump.worldStateRefresh.probes,
    0,
    "attaching asks nothing: the first question belongs to a turn about to be composed from an aged reading",
  );

  // One aged reading, read from its first aged turn: the held observation, then turns the world did not move in.
  await deliverTurn(loop.pump, snapshotFact(352), true);
  for (let turn = 1; turn <= FIRST_STALE_TURN; turn += 1) await deliverTurn(loop.pump, silentFact(turn));
  await drained();

  assert.equal(
    asked.length,
    WORLD_STATE_REFRESH_ATTEMPTS,
    `the aged turns of one reading ask the integration, at most ${String(WORLD_STATE_REFRESH_ATTEMPTS)} times: ` +
      `${String(asked.length)} call(s) observed`,
  );
  assert.equal(
    asked[0],
    connection,
    "the observation must be the connection's OWN route - the one `stardew_observe` calls - not a copy of it",
  );
  assert.deepEqual(published, [], "an observation the integration served is its own answer: nothing is reported here");
});

test("the look the pump asks for arrives at the integration's own route, as a body sync", async () => {
  // THE FORWARDING IS LOAD-BEARING, not a comment. `WorldStateRefreshPort.observe` now takes `OBSERVATION_LOOK`, and
  // TypeScript accepts a zero-argument adapter where a one-argument port is expected - so an adapter that forgot to forward
  // would type-check, pass every other test in this file, and quietly turn every ambient look back into a full census
  // (measured `multiplayer-loop-a87fcb34`, 2026-12-07: 3254 `observe_request` spans, 196.4 s of game main thread, for 27
  // model looks). The fake connection is the only place that can see the argument arrive, so it records it.
  const looks: ObservationLook[] = [];
  const connection = {
    observe(look: ObservationLook): Promise<unknown> {
      looks.push(look);
      return Promise.resolve(Object.freeze({}));
    },
  };
  const loop = createGameCompanionLoop({
    session: {} as never,
    connection: connection as unknown as GameConnection,
    publish: () => {},
    environmentFactsRecord: () => {},
  });
  await deliverTurn(loop.pump, snapshotFact(352), true);
  for (let turn = 1; turn <= FIRST_STALE_TURN; turn += 1) await deliverTurn(loop.pump, silentFact(turn));
  await drained();

  const asks = loop.pump.worldStateRefresh.probes;
  assert.ok(asks > 0, "the window must reach at least one ask, or there is nothing to read here");
  assert.deepEqual(
    looks,
    Array.from({ length: asks }, () => OBSERVATION_LOOK.light),
    `every look this pump takes is a body sync: asked [${looks.join(", ")}] over ${String(asks)} probe(s)`,
  );
});

test("the asker the pump asked with arrives unaltered, so the bill can name the pump and not the launcher", async () => {
  // THE ASKER IS THE PUMP'S, forwarded unchanged. The adapter in the materializer is the one place that could overwrite it -
  // and did: it passed the literal `"launcher"` where the pump's own word belongs, so every `pump_aged` / `pump_opening`
  // refresh was billed to the process that started the run. MEASURED 2026-12-09: the observe bill could not separate the
  // ambient pump from the launcher, which is exactly the attribution `OBSERVE_ASKERS` exists for. The fake connection is the
  // only place that can see the word arrive, so it records it.
  const askers: ObserveAsker[] = [];
  const connection = {
    observe(_look: ObservationLook, asker: ObserveAsker): Promise<unknown> {
      askers.push(asker);
      return Promise.resolve(Object.freeze({}));
    },
  };
  const loop = createGameCompanionLoop({
    session: {} as never,
    connection: connection as unknown as GameConnection,
    publish: () => {},
    environmentFactsRecord: () => {},
  });
  await deliverTurn(loop.pump, snapshotFact(352), true);
  for (let turn = 1; turn <= FIRST_STALE_TURN; turn += 1) await deliverTurn(loop.pump, silentFact(turn));
  await drained();

  const asks = loop.pump.worldStateRefresh.probes;
  assert.ok(asks > 0, "the window must reach at least one ask, or there is nothing to read here");
  assert.equal(
    askers.length,
    asks,
    `every ask the pump made reached the integration: ${String(askers.length)} of ${String(asks)}`,
  );
  assert.deepEqual(
    askers,
    Array.from({ length: asks }, () => "pump_aged"),
    `an aged reading is the pump's ask and says so: asked [${askers.join(", ")}]`,
  );
});

test("a connection with no observation route is refused by name rather than answered with silence", async () => {
  // The composition runs over whatever `execution.connection` it was given, and a connection that is not the Stardew
  // bridge has no `observe`. That is a route the pump cannot use, which must be SAID rather than skipped.
  const published: WorldFact[] = [];
  const loop = createGameCompanionLoop({
    session: {} as never,
    connection: {} as GameConnection,
    publish: (fact) => {
      published.push(fact);
    },
    environmentFactsRecord: () => {},
  });
  await deliverTurn(loop.pump, snapshotFact(352), true);
  for (let turn = 1; turn <= LAST_PROBE_TURN; turn += 1) await deliverTurn(loop.pump, silentFact(turn));
  await drained();

  assert.equal(published.length, 1, "one crossing, one statement");
  assert.equal(published[0]?.semanticKind, WORLD_STATE_REFRESH_REFUSED_SEMANTIC_KIND);
  assert.equal(
    published[0]?.payload.code,
    "world_state_refresh_refused:world_state_observation_route_unavailable",
    "the reason names the missing route, so a dead bridge and a mis-wired composition are different readings",
  );
});

test("one crossed reading spends its bounded probes and is refused once; the next crossing re-arms", async () => {
  // The bound the run depends on. A bridge that refuses every observation cannot be turned into a spin by a world that
  // does not move: the probe is re-armed by the READING, so each crossing spends `WORLD_STATE_REFRESH_ATTEMPTS` and says one
  // refusal naming the revision it could not replace. Every turn here is one the world opened without moving, so the second
  // re-arm signal (`AUTO_OBSERVE_REARM.worldMoved`) is never present and the reading's own budget is the whole allowance.
  const refusals: WorldFact[] = [];
  const loop = createGameCompanionLoop({
    session: {} as never,
    connection: {
      observe(): Promise<unknown> {
        return Promise.reject(new Error("bridge_not_authenticated"));
      },
    } as unknown as GameConnection,
    publish: (fact) => {
      refusals.push(fact);
    },
    environmentFactsRecord: () => {},
  });
  const readings = [352, 400, 448];
  for (const [index, revision] of readings.entries()) {
    await deliverTurn(loop.pump, snapshotFact(revision), index === 0);
    for (let turn = 1; turn <= LAST_PROBE_TURN; turn += 1)
      await deliverTurn(loop.pump, silentFact(index * 100 + turn), true);
    await drained();
  }

  assert.equal(
    refusals.length,
    readings.length,
    `one refusal per crossed reading: ${String(readings.length)} crossings of a bridge that never answers are ` +
      `${String(readings.length)} statements, not one per probe`,
  );
  assert.deepEqual(
    refusals.map((fact) => fact.revision),
    readings,
    "a refusal names the reading it could not replace, and a new reading is a new question",
  );
  for (const fact of refusals)
    assert.equal(
      fact.payload.code,
      "world_state_refresh_refused:bridge_not_authenticated",
      "the reason is the route's own words, not a Host paraphrase of them",
    );
  assert.equal(
    loop.pump.worldStateRefresh.probes,
    readings.length * WORLD_STATE_REFRESH_ATTEMPTS,
    `each crossed reading spends its own ${String(WORLD_STATE_REFRESH_ATTEMPTS)} probes: the bound re-arms on the ` +
      "reading, not on the turn",
  );
  assert.equal(
    loop.pump.worldStateRefresh.refusals,
    readings.length,
    "and one refusal per crossed reading, so a world that never moves cannot become a stream of them",
  );
});
