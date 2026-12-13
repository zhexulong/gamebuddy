import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  OBSERVATION_LOOK,
  type ObservationLook,
  type ObserveAsker,
  type Snapshot,
} from "../../../games/stardew/bridge/protocol.js";
import type { GameConnection } from "../../../game-connection.js";
import { readSourceShape } from "../../../test-support/source-shape.test-support.js";
import { PLAN_ENTRY_CENSUS_REUSE_MS, readPlanEntrySnapshot } from "./continuity-semantic-game-runtime-materializer.js";

/** The repository's `host/` root: four directories above this file, in the source tree and in the compiled artifact. */
const hostRoot = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * A PLAN IS WRITTEN AGAINST THE WORLD AS IT IS NOW, so `stardew_plan_work` buys one observation at entry.
 *
 * <p>
 * THE DEFECT. The compile read whatever snapshot the connection's state held - the event pump's aged look, or the last
 * manual `stardew_observe` - so a companion that had just cleared a batch of trees wrote its next plan against the
 * PRE-clear world and missed exactly the tiles it had emptied (`2a38ff31`, three tree tiles; `7d0055b5` and `dfee20d0`
 * the same shape). The cache was never this tool's to trust, and `stardew_look_up` came first in the same measurement
 * (`3d7fea8d5`): a question about the world now buys the observation it asks about.
 * </p>
 *
 * <p>
 * WHAT THIS FILE PINS. One observation at entry, through the same door `stardew_observe` uses and billed to the model
 * because she asked; the snapshot the compile then reads is the one that observation admitted, not the cache; a
 * connection with no observation route degrades exactly as before; and a refresh that FAILED is not served as the
 * world - it refuses by name, because compiling against the cache is the defect itself.
 * </p>
 */

/** A world, in the one field this file varies. */
function world(revision: number): Snapshot {
  return {
    revision,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 45, y: 9 },
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  } as unknown as Snapshot;
}

/**
 * A connection shaped like the bridge's: `state.snapshot` is the cache the receive path admits observations into,
 * `state.latestReceipt` is the body's last recorded action, and `observe` is the Mod's own route. `calls` is what the
 * entry refresh is measured by.
 */
type PlanEntryState = { connected: boolean; latestReceipt: { revision: number } | null; snapshot: Snapshot };
type PlanEntryCalls = { count: number; look: string[]; asker: string[] };

function connectionOf(
  cached: Snapshot,
  admitted: Snapshot | null,
  calls: PlanEntryCalls,
): Readonly<{ connection: GameConnection; state: PlanEntryState }> {
  const state: PlanEntryState = { connected: true, snapshot: cached, latestReceipt: null };
  const connection = {
    scope: { integrationId: "stardew" },
    module: {} as never,
    state,
    // THE PRODUCTION RECEIVE PATH IN ONE LINE: the observation is admitted into the connection state, which is exactly
    // what `local-stardew-bridge.ts` does when the Mod answers. A refresh whose result nobody reads is not a refresh.
    observe: async (look: ObservationLook, asker: ObserveAsker) => {
      calls.count += 1;
      calls.look.push(look);
      calls.asker.push(asker);
      if (admitted === null) throw new Error("bridge_disconnected");
      state.snapshot = admitted;
      return admitted;
    },
  } as unknown as GameConnection;
  return Object.freeze({ connection, state });
}

test("a plan compiles against the world its own entry observation left, not the cache", async () => {
  const calls = { count: 0, look: [] as string[], asker: [] as string[] };
  const entry = await readPlanEntrySnapshot(connectionOf(world(7), world(11), calls).connection);
  assert.equal(calls.count, 1, "one observation at entry, not one per node and not one per answer");
  assert.deepEqual(calls.look, [OBSERVATION_LOOK.full], "the census, which is what `stardew_observe` asks for");
  assert.deepEqual(calls.asker, ["model"], "she asked the question, so the bill names her and not the launcher");
  assert.equal(
    entry.snapshot?.revision,
    11,
    "the reading the compiler gets is the one the observation admitted; serving revision 7 is the defect this replaces",
  );
  assert.equal(entry.census?.revision, 11, "and the census remembers the revision its rows were cut at");
});

test("a connection with no observation route degrades exactly as it did before", async () => {
  const cached = world(7);
  const connection = { scope: { integrationId: "stardew" }, module: {} as never, state: { snapshot: cached } };
  const entry = await readPlanEntrySnapshot(connection as unknown as GameConnection);
  assert.equal(
    entry.snapshot,
    cached,
    "a route this adapter does not publish is not a failure: the cache is all there is",
  );
});

test("a failed entry observation is not the cache: it refuses by name and nothing is compiled", async () => {
  const calls = { count: 0, look: [] as string[], asker: [] as string[] };
  await assert.rejects(
    readPlanEntrySnapshot(connectionOf(world(7), null, calls).connection),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "plan_entry_observation_failed:bridge_disconnected",
        "the reason rides in the code, so the caller reads WHY rather than a bare refusal",
      );
      return true;
    },
    "a refresh that failed must not leave the cached world to be compiled against (`g43cross`: three timeouts served as today)",
  );
  assert.equal(calls.count, 1, "the refusal comes from the one attempt at entry, not from a retry loop");
});

/**
 * SEVERAL SUBMISSIONS OF ONE TURN'S WORK COST ONE CENSUS, and the reading they all compile against is that census.
 *
 * <p>
 * MEASURED `multiplayer-loop-80299603`: 38 `stardew_plan_work` submissions against 18 `stardew_observe` calls, and the
 * model's census count was 61 - every submission bought a whole census of its own, including the submissions that
 * arrived a moment after another with nothing in between. The question a submission asks is "is the world I am
 * compiling against still the world?", which the reading the LAST submission bought already answers when the body has
 * done nothing since and the held reading is still that census.
 * </p>
 *
 * <p>
 * WHAT MAY NOT BE SKIPPED, and is asserted below: a body that acted since (the receipts are the Mod's own record of
 * that), a reading that moved (the pump admitted a newer world), and a submission that is no longer this turn's (the
 * wall clock says those rows are an older reading of a world the Host has stopped watching). Each of them asks again.
 * </p>
 */
test("three submissions of one turn's work are three readings of one census, not three censuses", async () => {
  const calls: PlanEntryCalls = { count: 0, look: [], asker: [] };
  const fixture = connectionOf(world(7), world(11), calls);
  const first = await readPlanEntrySnapshot(fixture.connection);
  const second = await readPlanEntrySnapshot(fixture.connection, first.census);
  const third = await readPlanEntrySnapshot(fixture.connection, second.census);
  assert.equal(
    calls.count,
    1,
    `three submissions of one turn's work cost one observation, not one each (asked ${String(calls.count)} time(s))`,
  );
  assert.deepEqual(calls.look, [OBSERVATION_LOOK.full], "and the one they read is the census, never a body sync");
  for (const entry of [first, second, third])
    assert.equal(
      entry.snapshot?.revision,
      11,
      "every one of them compiles against the same census, which is the reading the first submission bought",
    );
  assert.equal(third.census?.revision, 11, "and the census stays the one the next submission may read");
});

test("a body that acted since the census is a new question, so the next submission buys the census again", async () => {
  const calls: PlanEntryCalls = { count: 0, look: [], asker: [] };
  const fixture = connectionOf(world(7), world(11), calls);
  const first = await readPlanEntrySnapshot(fixture.connection);
  // THE MOD'S OWN STATEMENT that something was dispatched or received: a receipt's revision is the world's revision as
  // the ledger recorded it, so a receipt newer than the reading says the rows may predate the body's own work.
  fixture.state.latestReceipt = { revision: 12 };
  const second = await readPlanEntrySnapshot(fixture.connection, first.census);
  assert.equal(
    calls.count,
    2,
    "a submission after the body acted re-reads the world: the rows of the last census predate that action (`2a38ff31`)",
  );
  assert.equal(second.snapshot?.revision, 11, "and the reading is still the one that ask admitted");
});

test("a newer reading arrived since, so the census is bought again rather than assumed", async () => {
  const calls: PlanEntryCalls = { count: 0, look: [], asker: [] };
  const fixture = connectionOf(world(7), world(11), calls);
  const first = await readPlanEntrySnapshot(fixture.connection);
  // The pump's own ambient look admitted another world: the held frame is no longer the census's frame, so what the
  // compile would read is a reading this function has no freshness statement about.
  fixture.state.snapshot = world(12);
  await readPlanEntrySnapshot(fixture.connection, first.census);
  assert.equal(calls.count, 2, "a moved reading is a new question, not a reused answer");
});

test("rows from an older turn are not this turn's reading: the reuse is bounded by the wall clock", async () => {
  const calls: PlanEntryCalls = { count: 0, look: [], asker: [] };
  const fixture = connectionOf(world(7), world(11), calls);
  const first = await readPlanEntrySnapshot(fixture.connection);
  assert.ok(first.census !== undefined);
  // A submission separated from its predecessor by more than one turn's tool-call gap (`g43cross`: three 60 s timeouts):
  // the clock turned and another farmhand acted with no receipt to this body, so these rows are no longer this turn's.
  await readPlanEntrySnapshot(fixture.connection, {
    ...first.census,
    atMs: first.census.atMs - PLAN_ENTRY_CENSUS_REUSE_MS - 1,
  });
  assert.equal(calls.count, 2, "an expired census is not a reading of this turn");
});

/**
 * THE WIRING, because the helper is only worth its tests if the tool calls it: a `readPlanEntrySnapshot` nobody reaches
 * is the same cache read under a new name, and a census nobody hands on is a reuse that never happens.
 */
test("the plan tool's `before` reading is the entry refresh, and the census it bought is the next submission's", () => {
  const materializer = join(
    hostRoot,
    "src/composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  );
  const { shape } = readSourceShape(materializer);
  assert.ok(
    shape.includes("const entry = await readPlanEntrySnapshot(connection, planEntryCensus);"),
    "the snapshot the script compiles against must be the one bought at entry: `readLiveSnapshot` is the cache the defect " +
      "measured (`2a38ff31` planned three tree tiles that its own earlier plan had cleared)",
  );
  assert.ok(
    shape.includes("planEntryCensus = entry.census;"),
    "and the census that reading left must be handed to the NEXT submission, or every submission buys its own",
  );
  assert.equal(
    shape.includes("const before = readLiveSnapshot(connection);"),
    false,
    "the cache may not be the compile's reading again: `readLiveSnapshot` beside the answer is the `after` half of the " +
      "diff, which is a reading of now and stays",
  );
});
