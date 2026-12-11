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
import { readPlanEntrySnapshot } from "./continuity-semantic-game-runtime-materializer.js";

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
 * A connection shaped like the bridge's: `state.snapshot` is the cache the receive path admits observations into, and
 * `observe` is the Mod's own route. `calls` is what the entry refresh is measured by.
 */
function connectionOf(
  cached: Snapshot,
  admitted: Snapshot | null,
  calls: { count: number; look: string[]; asker: string[] },
): GameConnection {
  const state: { connected: boolean; snapshot: Snapshot } = { connected: true, snapshot: cached };
  return {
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
}

test("a plan compiles against the world its own entry observation left, not the cache", async () => {
  const calls = { count: 0, look: [] as string[], asker: [] as string[] };
  const before = await readPlanEntrySnapshot(connectionOf(world(7), world(11), calls));
  assert.equal(calls.count, 1, "one observation at entry, not one per node and not one per answer");
  assert.deepEqual(calls.look, [OBSERVATION_LOOK.full], "the census, which is what `stardew_observe` asks for");
  assert.deepEqual(calls.asker, ["model"], "she asked the question, so the bill names her and not the launcher");
  assert.equal(
    before?.revision,
    11,
    "the reading the compiler gets is the one the observation admitted; serving revision 7 is the defect this replaces",
  );
});

test("a connection with no observation route degrades exactly as it did before", async () => {
  const cached = world(7);
  const connection = { scope: { integrationId: "stardew" }, module: {} as never, state: { snapshot: cached } };
  const before = await readPlanEntrySnapshot(connection as unknown as GameConnection);
  assert.equal(before, cached, "a route this adapter does not publish is not a failure: the cache is all there is");
});

test("a failed entry observation is not the cache: it refuses by name and nothing is compiled", async () => {
  const calls = { count: 0, look: [] as string[], asker: [] as string[] };
  await assert.rejects(
    readPlanEntrySnapshot(connectionOf(world(7), null, calls)),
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
 * THE WIRING, because the helper is only worth its tests if the tool calls it: a `readPlanEntrySnapshot` nobody reaches
 * is the same cache read under a new name.
 */
test("the plan tool's `before` reading is the entry refresh and nothing else", () => {
  const materializer = join(
    hostRoot,
    "src/composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  );
  const { shape } = readSourceShape(materializer);
  assert.ok(
    shape.includes("const before = await readPlanEntrySnapshot(connection);"),
    "the snapshot the script compiles against must be the one bought at entry: `readLiveSnapshot` is the cache the defect " +
      "measured (`2a38ff31` planned three tree tiles that its own earlier plan had cleared)",
  );
  assert.equal(
    shape.includes("const before = readLiveSnapshot(connection);"),
    false,
    "the cache may not be the compile's reading again: `readLiveSnapshot` beside the answer is the `after` half of the " +
      "diff, which is a reading of now and stays",
  );
});
