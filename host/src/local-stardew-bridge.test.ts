import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import test from "node:test";

import { LocalStardewBridgeClient, normalizeDisconnectReasonCode } from "./extensions/stardew/local-stardew-bridge.js";
import type { BridgeMessage, Scope } from "./extensions/stardew/bridge/protocol.js";
import { OBSERVATION_LOOK } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";

const testAdapter = STARDEW_GAME_INTEGRATION_ADAPTER;

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "farmhand_01",
  companionId: "companion_01",
};
const token = "phase2_test_token_1234";

/**
 * Validateable Mock Mod policy identity required by hello_ack and catalog_update
 * wire fixtures since the authenticated hello_ack projection (bb5e3d6). The
 * value must be a 32-char lowercase hex string like production Mods publish.
 */
const mockPolicyIdentity = Object.freeze({ value: "a".repeat(32), capabilityRevision: 1 });

function frame(value: unknown): Buffer {
  return rawFrame(JSON.stringify(value));
}

function rawFrame(json: string): Buffer {
  const payload = Buffer.from(json, "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise, reject) =>
    server.close((error) => (error === undefined ? resolvePromise() : reject(error))),
  );
}

/**
 * How long a fact the product owes may take before the test fails instead of waiting for the runner's budget.
 *
 * Every await in this file on a promise a bridge listener settles goes through this. Measured 2026-11-12: one such
 * await - `onConnectionFact` for a duplicate-key frame the product had stopped refusing - hung alone at ~0% CPU until
 * the suite's 600 s budget killed it, and reported nothing about which fact never arrived.
 * `tools/check-test-await-deadlines.mjs` requires the race on this whole population.
 */
const FACT_DEADLINE_MS = 5_000;
function factWithinDeadline<T>(pending: Promise<T>, factName: string): Promise<T> {
  return Promise.race([
    pending,
    new Promise<never>((_resolvePromise, rejectPromise) => {
      setTimeout(() => rejectPromise(new Error(`${factName}_timeout`)), FACT_DEADLINE_MS).unref();
    }),
  ]);
}

/** A validated world_fact frame for inbound fact-listener coverage. */
function worldFactFrame(eventId: string): Buffer {
  return frame({
    protocolVersion: 1,
    messageId: eventId,
    correlationId: eventId,
    timestampMs: Date.now(),
    scope,
    type: "world_fact",
    payload: {
      eventId,
      sourceEventId: eventId,
      kind: "day_started",
      observedTick: 100,
      gameTime: "0600",
      revision: 1,
      deduplicationKey: eventId,
      payload: { day: 1 },
    },
  });
}

test("local Stardew bridge sends typed observe_scene requests only for Mod-published read-only capability", async () => {
  const pipeName = `gamebuddy_observe_scene_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let requestType: string | null = null;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "scene_hello",
              type: "hello_ack",
              payload: {
                sessionId: "scene_session",
                capabilities: ["observe_scene"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "observe_scene",
                    familyId: "world_perception",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "read_only",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          socket.write(
            frame({
              ...request,
              messageId: "scene_snapshot",
              type: "snapshot",
              correlationId: "scene_snapshot",
              payload: {
                revision: 1,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 1, y: 1 },
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: ["observe_scene"],
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                activeExecution: null,
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
              },
            }),
          );
        } else if (request.type === "observe_scene_request") {
          requestType = request.type;
          socket.write(
            frame({
              ...request,
              messageId: "scene_result",
              type: "observe_scene_result",
              payload: {
                observationId: "observation_01",
                currentLocation: "Farm",
                currentRegion: "outdoor",
                affordances: [
                  {
                    ref: "sr1_AAAAAAAAAAAAAAAA",
                    kind: "chest",
                    name: "Chest",
                    distance: 1,
                    direction: "East",
                    actionHint: null,
                  },
                ],
                summary: "A chest is nearby.",
                partial: false,
                truncatedReason: null,
                ground: null,
              },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    // `connect()` resolves as soon as the hello_ack is authenticated; the
    // fixture's snapshot is a second frame on the same pipe. The read-only gate
    // below requires an ADMITTED snapshot bound to the published catalog
    // revision, so wait for it instead of racing the transport.
    for (let attempt = 0; attempt < 20 && client.state.snapshot === null; attempt++)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    assert.equal(client.state.snapshot?.revision, 1);
    const result = await client.observeScene();
    assert.equal(requestType, "observe_scene_request");
    assert.equal(result.observationId, "observation_01");
    assert.equal(result.affordances[0]?.ref, "sr1_AAAAAAAAAAAAAAAA");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

/**
 * THE RECTANGLES A SESSION HAS READ ARE THE ONES A PLAN LOOPS, and this is the only place that fact is pinned against the
 * real bridge rather than a hand-built record.
 *
 * <p>
 * `snapshot.observed` (the plan's iterable view of the tiles she asked about) is bound from `state.tileWorkspace`, which
 * `tileArea` fills through `retainTileRead` + `retainTileReads`. Nothing else exercises that wiring: the plan suite feeds
 * the retention directly, so a bridge that stopped recording - or recorded a refusal as if it were a reading - would
 * leave every historical assertion green while `observed` stayed empty forever. Measured 2026-12-01: this path had no
 * test at all, and until the workspace existed the second read also erased the first.
 * </p>
 */
test("every answered rectangle is kept, and a refusal is not a read", async () => {
  const pipeName = `gamebuddy_tile_read_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let requests = 0;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "tile_read_hello",
              type: "hello_ack",
              payload: {
                sessionId: "tile_read_session",
                capabilities: ["observe_scene"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                // The wire refuses a hello with an empty registration list; the rectangle route itself is not
                // capability-gated, so one read-only row is enough to authenticate.
                registrations: [
                  {
                    actionId: "observe_scene",
                    familyId: "world_perception",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "read_only",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          socket.write(
            frame({
              ...request,
              messageId: "tile_read_snapshot",
              type: "snapshot",
              correlationId: "tile_read_snapshot",
              payload: {
                revision: 7,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 62, y: 18 },
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: ["observe_scene"],
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                activeExecution: null,
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
              },
            }),
          );
        } else if (request.type === "tile_area_request") {
          requests += 1;
          // 1st: a two-tile strip. 2nd: the Mod's own refusal. 3rd: one different tile. The answer is ONE PAGE of the
          // wire's own shape (a grid of cells and the page that says which slice it is), which is what the client
          // assembles before the retention sees rows - the paging loop itself is the bridge's to prove.
          const answered = requests !== 2;
          const tiles = requests === 1 ? 2 : 1;
          socket.write(
            frame({
              ...request,
              messageId: `tile_read_${String(requests)}`,
              type: "tile_area_result",
              payload: answered
                ? {
                    status: "answered",
                    detail: null,
                    x: 62,
                    y: requests === 1 ? 18 : 19,
                    // page.total === w * h, and the page carries every tile it read.
                    w: tiles,
                    h: 1,
                    location: "Farm",
                    revision: 7,
                    areaLimit: 1024,
                    omitted: 0,
                    page: { start: 0, total: tiles, hasMore: false, cursor: null },
                    grid: {
                      cellWidth: 1,
                      cells: "A".repeat(tiles),
                      legend: [
                        {
                          tillable: true,
                          occupant: "none",
                          occupantKind: "none",
                          hoed: false,
                          watered: false,
                          crop: false,
                          passable: true,
                          surface: "soil",
                          treeSpecies: null,
                          treeGrowthStage: null,
                          treeMoss: null,
                          treeStump: null,
                          treeTapped: null,
                          toolBlock: null,
                        },
                      ],
                      details: [],
                      points: null,
                    },
                  }
                : {
                    status: "area_too_large",
                    detail: "inspect_tiles_area_too_large:1024:33x32",
                    x: 0,
                    y: 0,
                    w: 33,
                    h: 32,
                    // a refusal describes no location: the wire requires null, not the map it never read.
                    location: null,
                    revision: 7,
                    areaLimit: 1024,
                    omitted: 0,
                    page: { start: 0, total: 0, hasMore: false, cursor: null },
                    grid: null,
                  },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    for (let attempt = 0; attempt < 20 && client.state.snapshot === null; attempt++)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    // Read through a call: an assertion on the property narrows it for the rest of the test, and the later reads are
    // the ones under test.
    const workspace = () => client.state.tileWorkspace;
    const tileRectangle = (index: number) => workspace()?.maps[0]?.rectangles[index] ?? null;
    assert.equal(workspace(), undefined, "a session that read no rectangle holds none");
    const first = await client.tileArea({ x: 62, y: 18, w: 3, h: 1 });
    assert.equal(first.status, "answered");
    assert.equal(tileRectangle(0)?.rows.length, 2, "the answered rectangle is kept whole");
    assert.equal(tileRectangle(0)?.reads, 1, "and it is the session's first read");
    assert.ok((tileRectangle(0)?.atMs ?? 0) > 0, "the answer carries when it arrived");
    assert.equal(workspace()?.maps[0]?.location, "Farm", "kept under the map the Mod named");
    await client.tileArea({ x: 0, y: 0, w: 33, h: 32 });
    assert.equal(workspace()?.reads, 1, "a refusal is not a reading");
    assert.equal(tileRectangle(0)?.rows.length, 2, "and it does not erase the rectangle that was read");
    await client.tileArea({ x: 62, y: 19, w: 1, h: 1 });
    assert.equal(workspace()?.reads, 2, "the session's count is carried forward, not recomputed");
    assert.deepEqual(
      tileRectangle(0)?.rows.map((row) => [row.x, row.y]),
      [[62, 19]],
      "the newer rectangle is the map's first reading",
    );
    assert.deepEqual(
      tileRectangle(1)?.rows.map((row) => [row.x, row.y]),
      [
        [62, 18],
        [63, 18],
      ],
      "and the rectangle she read before it is still here: reading the doorway did not erase the strip",
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge keeps the newest snapshot revision from a delayed response", async () => {
  const pipeName = `gamebuddy_phase2_monotonic_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let snapshotsWritten: (() => void) | undefined;
  const written = new Promise<void>((resolvePromise) => {
    snapshotsWritten = resolvePromise;
  });
  const server = createServer((socket: Socket) => {
    peer = socket;
    socket.once("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.subarray(4).toString("utf8")) as BridgeMessage;
      socket.write(
        frame({
          ...request,
          messageId: "mod_hello_01",
          type: "hello_ack",
          payload: {
            sessionId: "session_01",
            capabilities: ["inspect_self"],
            catalogRevision: 1,
            policyIdentity: mockPolicyIdentity,
            enabledActionIds: [],
            presentationLocale: "en-US",
            registrations: [
              {
                actionId: "move_to_tile",
                familyId: "movement_navigation",
                identityVersion: 1,
                lifecycle: "published",
                kind: "execution",
              },
            ],
            runtimeRole: "native_local_fixture",
            launchGeneration: null,
          },
        }),
      );
      socket.write(
        frame({
          ...request,
          messageId: "snapshot_new",
          type: "snapshot",
          correlationId: "snapshot_new",
          payload: {
            revision: 8,
            location: "Farm",
            discoveryRadius: 6,
            tile: { x: 5, y: 8 },
            stamina: 250,
            exhausted: false,
            health: 100,
            actionable: true,
            capabilities: ["inspect_self"],
            catalogRevision: 1,
            enabledActionIds: [],
            presentationLocale: "en-US",
            timeOfDay: 600,
            dayOfMonth: 1,
            seasonIndex: 0,
            year: 1,
            activeExecution: null,
          },
        }),
      );
      socket.write(
        frame({
          ...request,
          messageId: "snapshot_old",
          type: "snapshot",
          correlationId: "snapshot_old",
          payload: {
            revision: 7,
            location: "Farm",
            discoveryRadius: 6,
            tile: { x: 4, y: 8 },
            stamina: 250,
            exhausted: false,
            health: 100,
            actionable: true,
            capabilities: ["inspect_self"],
            catalogRevision: 1,
            enabledActionIds: [],
            presentationLocale: "en-US",
            timeOfDay: 600,
            dayOfMonth: 1,
            seasonIndex: 0,
            year: 1,
            activeExecution: null,
          },
        }),
        () => snapshotsWritten?.(),
      );
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    await written;
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
    assert.equal(client.state.snapshot?.revision, 8);
    assert.equal(client.state.catalogRevision, 1);
    assert.deepEqual(client.state.enabledActionIds, []);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge advances the admitted snapshot revision on an unsolicited execution receipt", async () => {
  const pipeName = `gamebuddy_execution_receipt_revision_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  // A frame this probe cannot read is a request the bridge is waiting on and the test never answers, so the failure is
  // recorded here and asserted empty beside the case's own readings. The `catch {}` this replaces ignored it, which is
  // how a reply table that stopped matching the wire reported as a quiet bridge.
  const unreadableFrames: string[] = [];
  const server = createServer((socket: Socket) => {
    peer = socket;
    socket.once("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.subarray(4).toString("utf8")) as BridgeMessage;
      socket.write(
        frame({
          ...request,
          messageId: "mod_hello_01",
          type: "hello_ack",
          payload: {
            sessionId: "session_01",
            capabilities: ["inspect_self"],
            catalogRevision: 1,
            policyIdentity: mockPolicyIdentity,
            enabledActionIds: [],
            presentationLocale: "en-US",
            registrations: [
              {
                actionId: "navigate_to_destination",
                familyId: "world_navigation",
                identityVersion: 1,
                lifecycle: "published",
                kind: "execution",
              },
            ],
            runtimeRole: "native_local_fixture",
            launchGeneration: null,
          },
        }),
      );
      const replies = new Map<string, (message: BridgeMessage) => void>();
      let executionCount = 0;
      replies.set("execution_request", (message) => {
        executionCount += 1;
        socket.write(
          frame({
            ...message,
            messageId: "mod_receipt_01",
            type: "execution_receipt",
            correlationId: message.correlationId,
            payload: {
              requestId: "request_receipt_01",
              executionId: "execution_receipt_01",
              actionId: "navigate_to_destination",
              state: "succeeded",
              reasonCode: "navigation_completed",
              revision: 9,
              evidence: { detail: "location=Farm;destination=Bus Stop" },
              origin: { kind: "programme", programId: "plan_fixture_01", nodeId: "n01" } as const,
              observation: null,
            },
          }),
        );
      });
      replies.set("observe_request", (message) => {
        // After the execution receipt advanced the revision, the Mod serves a
        // fresh snapshot at that same revision with the real new location;
        // the placeholder must not reject it.
        const revision = executionCount > 0 ? 9 : 7;
        socket.write(
          frame({
            ...message,
            messageId: "snapshot_base",
            type: "snapshot",
            correlationId: message.correlationId,
            payload: {
              revision,
              location: revision === 9 ? "BusStop" : "Farm",
              tile: revision === 9 ? { x: 11, y: 23 } : { x: 64, y: 15 },
              discoveryRadius: 6,
              stamina: 250,
              exhausted: false,
              health: 100,
              actionable: true,
              capabilities: ["inspect_self"],
              catalogRevision: 1,
              enabledActionIds: [],
              presentationLocale: "en-US",
              timeOfDay: 600,
              dayOfMonth: 1,
              seasonIndex: 0,
              year: 1,
              activeExecution: null,
            },
          }),
        );
      });
      socket.on("data", (nextChunk: Buffer) => {
        try {
          const message = JSON.parse(nextChunk.subarray(4).toString("utf8")) as BridgeMessage;
          const responder = replies.get(message.type);
          if (responder !== undefined) responder(message);
        } catch (error) {
          unreadableFrames.push(`${String((error as Error).message)}:${nextChunk.length}_bytes`);
        }
      });
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    await client.observe(OBSERVATION_LOOK.full, "model");
    assert.equal(client.state.snapshot?.revision, 7);
    // Driving a native action yields an unsolicited terminal receipt with a
    // fresh Mod revision; the admitted snapshot revision must advance so a
    // subsequent presentation request can bind executions.Revision.
    await client.execute({
      requestId: "request_receipt_01",
      idempotencyKey: "idempotency_receipt_01",
      action: "navigate_to_destination",
      args: { destination: { kind: "label", label: "Bus Stop" } },
      expectedRevision: 7,
      deadlineMs: Date.now() + 30_000,
    });
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
    assert.equal(client.state.snapshot?.revision, 9);
    assert.equal(client.state.latestReceipt?.reasonCode, "navigation_completed");
    // A fresh solicited observe at the placeholder revision carries the real
    // post-action world (BusStop); it must replace the stale placeholder
    // fields so the Agent never sees the pre-action location again.
    const fresh = await client.observe(OBSERVATION_LOOK.full, "model");
    assert.equal(fresh.revision, 9);
    assert.equal(client.state.snapshot?.revision, 9);
    assert.equal(client.state.snapshot?.location, "BusStop");
    assert.deepEqual(unreadableFrames, [], "every frame the bridge sent this probe was readable");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge admits a repeat solicited snapshot at the same revision", async () => {
  // A live world moves while the companion does not. `revision` is the action
  // transaction version, so it does not advance when time passes, a villager
  // walks, or a Pet wanders. A solicited observe therefore legitimately returns
  // the same revision with DIFFERENT world fields, and refusing it would leave
  // the caller stuck on a projection the world has already left -- unable to see
  // that a moving target had settled, because no newer revision exists to chase.
  //
  // This asserts the observation channel is a read, not a write: the second frame
  // carries a new location at an unchanged revision and must be admitted.
  const pipeName = `gamebuddy_observe_same_revision_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    let observes = 0;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "same_revision_hello",
              type: "hello_ack",
              payload: {
                sessionId: "session_01",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "observe_request") {
          observes++;
          // Same revision, different place: the world moved, the transaction did not.
          socket.write(
            frame({
              ...request,
              messageId: `observe_same_revision_${observes}`,
              type: "snapshot",
              payload: {
                revision: 7,
                location: "Farm",
                discoveryRadius: 6,
                tile: observes === 1 ? { x: 0, y: 0 } : { x: 5, y: 9 },
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: [],
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                activeExecution: null,
              },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const first = await client.observe(OBSERVATION_LOOK.full, "model");
    assert.deepEqual(first.tile, { x: 0, y: 0 });
    const second = await client.observe(OBSERVATION_LOOK.full, "model");
    assert.deepEqual(
      second.tile,
      { x: 5, y: 9 },
      "a same-revision solicited snapshot must be admitted so the caller can see the world move",
    );
    assert.equal(second.revision, 7);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge refuses a solicited snapshot whose catalogRevision was never published", async () => {
  const pipeName = `gamebuddy_observe_stale_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "observe_stale_hello",
              type: "hello_ack",
              payload: {
                sessionId: "session_01",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "observe_request") {
          // The snapshot claims a catalogRevision this generation never published,
          // so admission must reject it and observe() must never resolve it.
          socket.write(
            frame({
              ...request,
              messageId: "observe_stale_snapshot",
              type: "snapshot",
              payload: {
                revision: 1,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 0, y: 0 },
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: [],
                catalogRevision: 2,
                enabledActionIds: [],
                presentationLocale: "en-US",
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                activeExecution: null,
              },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    await assert.rejects(client.observe(OBSERVATION_LOOK.full, "model"), /observe_snapshot_not_admitted/);
    // The stale payload was never admitted and never surfaced, so the bridge stays usable.
    assert.equal(client.state.snapshot, null);
    assert.equal(client.state.connected, true);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge coalesces catalog refreshes and rejects stale authority", async () => {
  const pipeName = `gamebuddy_catalog_refresh_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let observeRequests = 0;
  let firstObserveRequest!: () => void;
  const firstObserveRequestSeen = new Promise<void>((resolvePromise) => {
    firstObserveRequest = resolvePromise;
  });
  const observeResponses: Array<() => void> = [];
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "catalog_hello",
              type: "hello_ack",
              payload: {
                sessionId: "catalog_session",
                capabilities: ["inspect_self"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type === "observe_request") {
          observeRequests++;
          if (observeRequests === 1) firstObserveRequest();
          // Both solicited snapshots bind the one published catalog revision;
          // `catalog_update` never mints a new one (see the case below).
          const snapshotRevision = observeRequests === 1 ? 20 : 21;
          observeResponses.push(() =>
            socket.write(
              frame({
                ...request,
                messageId: `catalog_snapshot_${snapshotRevision}`,
                type: "snapshot",
                payload: {
                  revision: snapshotRevision,
                  location: "Farm",
                  discoveryRadius: 6,
                  tile: { x: 5, y: 8 },
                  stamina: 250,
                  exhausted: false,
                  health: 100,
                  actionable: true,
                  capabilities: ["inspect_self"],
                  catalogRevision: 1,
                  enabledActionIds: ["move_to_tile"],
                  presentationLocale: "en-US",
                  timeOfDay: 600,
                  dayOfMonth: 1,
                  seasonIndex: 0,
                  year: 1,
                  activeExecution: null,
                },
              }),
            ),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const catalogRevision = () => client.state.catalogRevision;
    const capabilityRevision = () => client.state.policyIdentity?.capabilityRevision;
    const snapshotRevision = () => client.state.snapshot?.revision;
    // A catalog update REPUBLISHES the same catalogRevision with a strictly newer
    // policy identity. The Mod's `FarmhandActionSurfacePublication.CatalogRevision`
    // is the constant 1 and `BridgeSession.TryCreateCatalogUpdate` sends it, while
    // the live publication is versioned by `policyIdentity.capabilityRevision`.
    const catalogUpdate = (identityValue: string, revision: number) =>
      peer?.write(
        frame({
          protocolVersion: 1,
          messageId: `catalog_update_${revision}`,
          correlationId: `catalog_update_${revision}`,
          timestampMs: Date.now(),
          scope,
          type: "catalog_update",
          payload: {
            catalogRevision: 1,
            policyIdentity: { value: identityValue, capabilityRevision: revision },
            enabledActionIds: ["move_to_tile"],
          },
        }),
      );

    catalogUpdate("b".repeat(32), 2);
    for (let attempt = 0; attempt < 20 && capabilityRevision() !== 2; attempt++)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    assert.equal(client.state.snapshot, null);
    assert.equal(catalogRevision(), 1);
    assert.equal(capabilityRevision(), 2);
    await firstObserveRequestSeen;
    assert.equal(observeRequests, 1);
    const refresh1 = client.refreshAfterCatalogUpdate();
    const refresh2 = client.refreshAfterCatalogUpdate();
    assert.strictEqual(refresh1, refresh2);

    // A second publication of the same catalog revision supersedes the first
    // while its refresh is still in flight: the refresh must chase the newer
    // publication instead of settling on the superseded payload.
    catalogUpdate("c".repeat(32), 3);
    for (let attempt = 0; attempt < 20 && capabilityRevision() !== 3; attempt++)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    assert.equal(catalogRevision(), 1);
    assert.equal(capabilityRevision(), 3);
    assert.equal(observeRequests, 1);
    observeResponses[0]?.();
    for (let attempt = 0; attempt < 20 && observeRequests < 2; attempt++)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    assert.equal(observeRequests, 2);
    observeResponses[1]?.();
    const snapshot = await refresh1;
    assert.equal(snapshot.catalogRevision, 1);
    assert.equal(snapshotRevision(), 21);

    peer?.write(
      frame({
        protocolVersion: 1,
        messageId: "catalog_snapshot_stale",
        correlationId: "catalog_snapshot_stale",
        timestampMs: Date.now(),
        scope,
        type: "snapshot",
        payload: {
          revision: 22,
          location: "Farm",
          discoveryRadius: 6,
          tile: { x: 1, y: 1 },
          stamina: 1,
          exhausted: false,
          health: 1,
          actionable: true,
          capabilities: ["inspect_self"],
          catalogRevision: 2,
          enabledActionIds: ["move_to_tile"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          activeExecution: null,
        },
      }),
    );
    await new Promise<void>((resolvePromise) => setImmediate(resolvePromise));
    assert.equal(snapshotRevision(), 21);

    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    // Replaying the exact publication already accepted is stale authority.
    catalogUpdate("c".repeat(32), 3);
    assert.deepEqual(await factWithinDeadline(disconnected, "connection_fact"), {
      state: "disconnected",
      reasonCode: "invalid_catalog_update_authority",
    });
  } finally {
    peer?.destroy();
    await close(server);
  }
});

/**
 * A duplicate key used to close the bridge, and the frame it closed on is now admitted instead.
 *
 * The receive path parses with plain `JSON.parse` since 39588596: `parseStrictBridgeJson` decoded every inbound frame's
 * bytes twice to refuse a repeated object key (measured on one frame: 0.0283 ms vs 0.0031 ms median, ~9x), and the Mod's
 * own serializer - `BridgeProtocol.TrySerialize`, System.Text.Json over typed records - cannot emit one. The refusal
 * still exists as a development-side check, in `host/src/strict-bridge-json.ts`: the wire-parity tools parse the frames
 * the C# exporter actually emitted through it (`stardew-{snapshot,execution-receipt,navigation}-wire-parity.test.ts`,
 * `integrations/stardew/action-development/src/wire-parity.mjs`) and `host/src/strict-bridge-json.test.ts` asserts it
 * directly. Nothing on the wire closes with it, so what this test pins is the product's answer: the frame is ADMITTED,
 * `JSON.parse` collapses the duplicate to its last value, and the lifecycle schema then judges that value.
 */
test("a duplicate-key inbound frame is admitted with its last value, not refused as malformed JSON", async () => {
  const pipeName = `gamebuddy_duplicate_key_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendDuplicateInbound: (() => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    socket.once("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.subarray(4).toString("utf8")) as BridgeMessage;
      socket.write(
        frame({
          ...request,
          messageId: "mod_hello_duplicate_key",
          type: "hello_ack",
          payload: {
            sessionId: "session_duplicate_key",
            capabilities: [],
            catalogRevision: 1,
            policyIdentity: mockPolicyIdentity,
            enabledActionIds: [],
            presentationLocale: "en-US",
            registrations: [
              {
                actionId: "move_to_tile",
                familyId: "movement_navigation",
                identityVersion: 1,
                lifecycle: "published",
                kind: "execution",
              },
            ],
            runtimeRole: "native_local_fixture",
            launchGeneration: null,
          },
        }),
      );
    });
    sendDuplicateInbound = () =>
      socket.write(
        rawFrame(
          `{"protocolVersion":1,"messageId":"duplicate_key_01","correlationId":"duplicate_key_01","timestampMs":${Date.now()},"scope":{"integrationId":"stardew","saveId":"save_01","worldId":"world_01","playerId":"farmhand_01","companionId":"companion_01"},"type":"lifecycle","payload":{"state":"connected","state":"disconnected","reasonCode":"duplicate_key"}}`,
        ),
      );
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const admitted = new Promise<Extract<BridgeMessage, { type: "lifecycle" }>>((resolvePromise) => {
      client.onFact((fact) => {
        if (fact.type === "lifecycle") resolvePromise(fact);
      });
    });
    const connectionFacts: Readonly<{ state: string; reasonCode: string }>[] = [];
    client.onConnectionFact((fact) => connectionFacts.push(fact));
    assert.ok(sendDuplicateInbound !== undefined);
    sendDuplicateInbound();
    // `state` is written twice; the admitted fact carries the second one, because that is the value JSON.parse kept.
    assert.deepEqual((await factWithinDeadline(admitted, "lifecycle_fact")).payload, {
      state: "disconnected",
      reasonCode: "duplicate_key",
    });
    // The consequence, observed rather than assumed: a refusal is a close, and no close happened. The reason code the
    // bridge holds is the frame's own last value, not the `malformed_inbound_json` the old assertion pinned.
    assert.deepEqual(connectionFacts, []);
    assert.equal(client.state.latestReasonCode, "duplicate_key");
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge forwards a validated player_input semantic event", async () => {
  const pipeName = `gamebuddy_player_control_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendInbound: ((message: unknown) => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        socket.write(
          frame(
            request.type === "hello"
              ? {
                  ...request,
                  messageId: "mod_hello_player_control",
                  type: "hello_ack",
                  payload: {
                    sessionId: "session_player_control",
                    capabilities: [],
                    catalogRevision: 1,
                    policyIdentity: mockPolicyIdentity,
                    enabledActionIds: [],
                    presentationLocale: "zh-CN",
                    registrations: [
                      {
                        actionId: "move_to_tile",
                        familyId: "movement_navigation",
                        identityVersion: 1,
                        lifecycle: "published",
                        kind: "execution",
                      },
                    ],
                    runtimeRole: "native_local_fixture",
                    launchGeneration: null,
                  },
                }
              : {
                  ...request,
                  messageId: "mod_snapshot_player_control",
                  type: "snapshot",
                  payload: {
                    revision: 7,
                    location: "Farm",
                    discoveryRadius: 6,
                    tile: { x: 4, y: 8 },
                    stamina: 250,
                    exhausted: false,
                    health: 100,
                    actionable: true,
                    capabilities: [],
                    presentationLocale: "zh-CN",
                    timeOfDay: 600,
                    dayOfMonth: 1,
                    seasonIndex: 0,
                    year: 1,
                    activeExecution: null,
                  },
                },
          ),
        );
      }
    });
    sendInbound = (message) => socket.write(frame(message));
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const received = new Promise<Extract<BridgeMessage, { type: "semantic_event" }>>((resolvePromise) => {
      client.onFact((fact) => {
        if (fact.type === "semantic_event") resolvePromise(fact);
      });
    });
    const diagnostics: Readonly<{ stage: string; reasonCode: string }>[] = [];
    client.onDiagnostic((diagnostic) => diagnostics.push(diagnostic));
    assert.ok(sendInbound !== undefined);
    sendInbound({
      protocolVersion: 1,
      messageId: "player_event_01",
      correlationId: "player_control_01",
      timestampMs: Date.now(),
      scope,
      type: "semantic_event",
      payload: {
        kind: "player_input",
        revision: 7,
        activeExecution: null,
        reasonCode: "player_control",
        playerControl: {
          kind: "player_input",
          controlId: "control_01",
          sourceEventId: "source_01",
          text: "synthetic native player input",
          locale: "zh-CN",
          issuerPlayerId: "host_01",
        },
      },
    });
    const fact = await factWithinDeadline(received, "player_input_fact");
    assert.equal(fact.payload.kind, "player_input");
    assert.equal(fact.payload.playerControl?.sourceEventId, "source_01");
    assert.deepEqual(diagnostics, [
      { stage: "pipe_bytes_received", reasonCode: "observed" },
      { stage: "pipe_frame_header_accepted", reasonCode: "observed" },
      { stage: "pipe_frame_payload_complete", reasonCode: "observed" },
      { stage: "native_chat_bridge_inbound_frame_received", reasonCode: "received" },
      { stage: "native_chat_bridge_player_control_validated", reasonCode: "accepted" },
      { stage: "pipe_frame_dispatched", reasonCode: "observed" },
    ]);
    assert.equal(client.state.connected, true);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge reports a fixed diagnostic then closes on rejected player control", async () => {
  const pipeName = `gamebuddy_player_control_reject_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendInbound: ((message: unknown) => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        socket.write(
          frame({
            ...request,
            messageId: "mod_hello_player_control_reject",
            type: "hello_ack",
            payload: {
              sessionId: "session_player_control_reject",
              capabilities: [],
              catalogRevision: 1,
              policyIdentity: mockPolicyIdentity,
              enabledActionIds: [],
              presentationLocale: "zh-CN",
              registrations: [
                {
                  actionId: "move_to_tile",
                  familyId: "movement_navigation",
                  identityVersion: 1,
                  lifecycle: "published",
                  kind: "execution",
                },
              ],
              runtimeRole: "native_local_fixture",
              launchGeneration: null,
            },
          }),
        );
      }
    });
    sendInbound = (message) => socket.write(frame(message));
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const diagnostics: Readonly<{ stage: string; reasonCode: string }>[] = [];
    let resolveRejectedDiagnostic: ((value: Readonly<{ stage: string; reasonCode: string }>) => void) | undefined;
    const rejectedDiagnostic = new Promise<Readonly<{ stage: string; reasonCode: string }>>((resolvePromise) => {
      resolveRejectedDiagnostic = resolvePromise;
    });
    client.onDiagnostic((diagnostic) => {
      diagnostics.push(diagnostic);
      if (diagnostic.stage === "native_chat_bridge_inbound_rejected") resolveRejectedDiagnostic?.(diagnostic);
    });
    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    let facts = 0;
    client.onFact(() => facts++);
    assert.ok(sendInbound !== undefined);
    sendInbound({
      protocolVersion: 1,
      messageId: "player_event_reject_01",
      correlationId: "player_control_reject_01",
      timestampMs: Date.now(),
      scope,
      type: "semantic_event",
      payload: {
        kind: "player_input",
        revision: 7,
        activeExecution: null,
        reasonCode: "player_control",
        playerControl: {
          kind: "player_input",
          controlId: "control_reject_01",
          sourceEventId: "source_reject_01",
          text: "synthetic native player input",
          locale: "zh-CN",
          // Missing issuerPlayerId must remain a fail-closed shape rejection.
        },
      },
    });
    assert.deepEqual(await rejectedDiagnostic, {
      stage: "native_chat_bridge_inbound_rejected",
      reasonCode: "malformed_player_control",
    });
    // The rejection closes the transport from inside the message handler, and
    // `NamedPipeTransport.close()` drains its frameStage listeners (37105add), so
    // no trailing `pipe_frame_dispatched` stage can reach a listener here. The
    // frame WAS dispatched: the fixed rejection diagnostic above is its result.
    assert.deepEqual(diagnostics, [
      { stage: "pipe_bytes_received", reasonCode: "observed" },
      { stage: "pipe_frame_header_accepted", reasonCode: "observed" },
      { stage: "pipe_frame_payload_complete", reasonCode: "observed" },
      { stage: "native_chat_bridge_inbound_frame_received", reasonCode: "received" },
      { stage: "native_chat_bridge_inbound_rejected", reasonCode: "malformed_player_control" },
      // The refused frame is named as itself, not only by the close that follows: the externally visible rejection
      // taxonomy stays narrow (`malformed_player_control`), while the frame's own stage and type are what a reader needs
      // to find the sender.
      { stage: "bridge_frame_refused", reasonCode: "bridge_frame_refused:semantic_event:invalid_semantic_event" },
    ]);
    assert.equal((await factWithinDeadline(disconnected, "connection_fact")).reasonCode, "invalid_semantic_event");
    assert.equal(facts, 0);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge delivers one exact-correlated terminal receipt across the actual named-pipe boundary", async () => {
  // This Node named-pipe peer is protocol-shaped test infrastructure only. It
  // proves neither C# LocalPipeBridge/coordinator outbound completion nor native
  // action, authorization, game-thread, postcondition, backpressure,
  // disconnect-recovery, or live-closure behavior.
  const pipeName = `gamebuddy_execution_receipt_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let receivedExecutionRequest: Extract<BridgeMessage, { type: "execution_request" }> | undefined;
  let terminalReceiptsWritten = 0;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_execution_receipt",
              type: "hello_ack",
              payload: {
                sessionId: "session_execution_receipt",
                capabilities: ["move_to_tile"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: ["move_to_tile"],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type !== "execution_request") continue;
        receivedExecutionRequest = request;
        // The REAL Mod's frame sequence for one execution, byte-identical on both channels: the fact funnel pushes the
        // receipt correlated to its own requestId (`ExecutionManager.AddTrace` -> `ModEntry.PublishReceipt` ->
        // `BridgeSession.TryCreateReceiptEvent`), and the dispatch answers the request correlated to this envelope
        // (`BridgeSession.TryExecute`). Measured 2026-11-09: counting both made one execution look like two terminals.
        const receiptPayload = {
          executionId: "execution_receipt_01",
          requestId: request.payload.requestId,
          actionId: request.payload.action,
          state: "succeeded" as const,
          reasonCode: "completed",
          revision: 7,
          evidence: { fixture: "protocol_shaped_named_pipe_peer" },
          origin: { kind: "programme", programId: "plan_pipe_01", nodeId: "n01" } as const,
        };
        terminalReceiptsWritten += 2;
        socket.write(
          frame({
            protocolVersion: 1,
            messageId: "mod_execution_receipt_fact_01",
            correlationId: request.payload.requestId,
            timestampMs: Date.now(),
            scope,
            type: "execution_receipt",
            payload: receiptPayload,
          }),
        );
        socket.write(
          frame({
            protocolVersion: 1,
            messageId: "mod_execution_receipt_answer_01",
            correlationId: request.correlationId,
            timestampMs: Date.now(),
            scope,
            type: "execution_receipt",
            payload: receiptPayload,
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const facts: Extract<BridgeMessage, { type: "execution_receipt" }>[] = [];
    let diagnostics = 0;
    let closes = 0;
    client.onFact((fact) => {
      if (fact.type === "execution_receipt") facts.push(fact);
    });
    client.onDiagnostic((diagnostic) => {
      if (diagnostic.stage === "native_chat_bridge_inbound_rejected") diagnostics++;
    });
    client.onConnectionFact(() => closes++);

    const receipt = await client.execute({
      requestId: "request_receipt_01",
      idempotencyKey: "idempotency_receipt_01",
      action: "move_to_tile",
      args: { x: 4, y: 8 },
      expectedRevision: 7,
      deadlineMs: Date.now() + 10_000,
    });

    assert.equal(terminalReceiptsWritten, 2, "the peer wrote the fact and the answer, exactly as the Mod does");
    assert.equal(receivedExecutionRequest?.protocolVersion, 1);
    assert.deepEqual(receivedExecutionRequest?.scope, scope);
    assert.equal(receivedExecutionRequest?.payload.requestId, "request_receipt_01");
    assert.equal(receivedExecutionRequest?.payload.idempotencyKey, "idempotency_receipt_01");
    assert.equal(receivedExecutionRequest?.payload.action, "move_to_tile");
    assert.deepEqual(receivedExecutionRequest?.payload.args, { x: 4, y: 8 });
    assert.equal(receivedExecutionRequest?.payload.expectedRevision, 7);
    assert.ok((receivedExecutionRequest?.payload.deadlineMs ?? 0) > Date.now());
    assert.equal(receipt.requestId, "request_receipt_01");
    assert.equal(receipt.executionId, "execution_receipt_01");
    assert.equal(receipt.state, "succeeded");
    // ONE EXECUTION, ONE TERMINAL: the pushed fact is the fact-stream delivery, and the answer that carried the same
    // bytes to this caller is an answer. Counting it again made a live `feed_animal` report two
    // `succeeded/hay_placed_in_trough` terminals for one execution.
    assert.equal(facts.length, 1, "a receipt answering a pending request is an answer, not a fact");
    assert.equal(facts[0]?.correlationId, "request_receipt_01", "the fact is the push, correlated to its requestId");
    assert.equal(facts[0]?.payload.requestId, receipt.requestId);
    assert.equal(facts[0]?.payload.executionId, receipt.executionId);
    assert.deepEqual(facts[0]?.payload, receipt);
    assert.equal(diagnostics, 0);
    assert.equal(closes, 0);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge delivers an unsolicited terminal receipt as a fact", async () => {
  // The other half of the same classification: a terminal the Mod produces WITHOUT anyone waiting for it - a held
  // park resolving, a body settling ticks after its dispatch answered, a lifecycle transition - reaches fact
  // listeners exactly once. Suppressing receipts by shape or by "already saw its execution" would blind this
  // channel; the only thing excluded is a frame that answers a request this client is currently waiting on.
  const pipeName = `gamebuddy_unsolicited_receipt_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type !== "hello") continue;
        socket.write(
          frame({
            ...request,
            messageId: "mod_hello_unsolicited_receipt",
            type: "hello_ack",
            payload: {
              sessionId: "session_unsolicited_receipt",
              capabilities: ["move_to_tile"],
              catalogRevision: 1,
              policyIdentity: mockPolicyIdentity,
              enabledActionIds: ["move_to_tile"],
              presentationLocale: "en-US",
              registrations: [
                {
                  actionId: "move_to_tile",
                  familyId: "movement_navigation",
                  identityVersion: 1,
                  lifecycle: "published",
                  kind: "execution",
                },
              ],
              runtimeRole: "native_local_fixture",
              launchGeneration: null,
            },
          }),
        );
        socket.write(
          frame({
            protocolVersion: 1,
            messageId: "mod_execution_receipt_unsolicited_01",
            correlationId: "request_parked_expiry_01",
            timestampMs: Date.now(),
            scope,
            type: "execution_receipt",
            payload: {
              executionId: "execution_parked_expiry_01",
              requestId: "request_parked_expiry_01",
              actionId: "move_to_tile",
              state: "rejected",
              reasonCode: "waiting_for_body:body_owned_by_activity",
              revision: 9,
              evidence: { detail: "held_ms=1840" },
              origin: { kind: "programme", programId: "plan_fixture_01", nodeId: "n01" } as const,
            },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const facts: Extract<BridgeMessage, { type: "execution_receipt" }>[] = [];
    client.onFact((fact) => {
      if (fact.type === "execution_receipt") facts.push(fact);
    });
    for (let attempt = 0; attempt < 200 && facts.length === 0; attempt++) {
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.equal(facts.length, 1, "a receipt nobody asked for is a fact, and it arrives exactly once");
    assert.equal(facts[0]?.payload.executionId, "execution_parked_expiry_01");
    assert.equal(facts[0]?.payload.reasonCode, "waiting_for_body:body_owned_by_activity");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge delivers an exact-correlated system notice receipt", async () => {
  const pipeName = `gamebuddy_system_notice_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let receivedNotice: Extract<BridgeMessage, { type: "system_notice_request" }> | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_system_notice",
              type: "hello_ack",
              payload: {
                sessionId: "session_system_notice",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type !== "system_notice_request") continue;
        receivedNotice = request;
        socket.write(
          frame({
            protocolVersion: 1,
            messageId: "mod_system_notice_receipt",
            correlationId: request.correlationId,
            timestampMs: Date.now(),
            scope,
            type: "system_notice_receipt",
            payload: { noticeId: request.payload.noticeId, revision: 19 },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    await client.presentSystemNotice({
      noticeId: "stop_notice_01",
      key: "system.stop.active_turn_cancelled",
      text: "Generation stopped.",
      locale: "en-US",
    });
    assert.deepEqual(receivedNotice?.payload, {
      noticeId: "stop_notice_01",
      key: "system.stop.active_turn_cancelled",
      text: "Generation stopped.",
      locale: "en-US",
    });
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge pushes the action policy as one frame and reports whether a world is there to tell", async () => {
  const pipeName = `gamebuddy_action_policy_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const received: BridgeMessage["type"][] = [];
  const pushed: Extract<BridgeMessage, { type: "farmhand_action_policy_request" }>[] = [];
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        received.push(request.type);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_action_policy",
              type: "hello_ack",
              payload: {
                sessionId: "session_action_policy",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        // No reply. The Mod's answer to a policy push is the `catalog_update` it already publishes when its
        // capability moves, and awaiting a second correlated receipt would be two spellings of one answer.
        if (request.type === "farmhand_action_policy_request") pushed.push(request);
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    assert.equal(
      client.pushActionPolicy({ deniedActions: ["water_crop"], deniedActionFamilies: ["crops"] }),
      true,
      "an authenticated, connected bridge is a world that can be told",
    );
    for (let waited = 0; waited < 2_000 && pushed.length === 0; waited += 5)
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
    assert.deepEqual(pushed[0]?.payload, { deniedActions: ["water_crop"], deniedActionFamilies: ["crops"] });
    assert.equal(pushed[0]?.scope.companionId, scope.companionId, "the frame is scoped to this exact bridge");
    // The push is one message, not a request the client then polls: nothing else was written for it.
    assert.deepEqual(received, ["hello", "farmhand_action_policy_request"]);
    client.close();
    assert.equal(
      client.pushActionPolicy({ deniedActions: [], deniedActionFamilies: [] }),
      false,
      "a closed pipe is a state rather than a throw: the durable record already carries the change to the next world load",
    );
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("one-way pushes surface a connected transport failure instead of reporting no world", async () => {
  const pipeName = `gamebuddy_one_way_push_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_one_way",
              type: "hello_ack",
              payload: {
                sessionId: "session_one_way",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const transport = client.transport;
    const send = transport.send;
    transport.send = () => {
      throw new Error("transport_write_failed");
    };
    const policy = { deniedActions: [], deniedActionFamilies: [] };
    const hooks = { hooks: [] };
    const status = { statusId: "status_01", sequence: 1, state: "idle" as const, reasonKey: "" as const, ttlMs: 1000 };
    assert.throws(() => client.pushActionPolicy(policy), /transport_write_failed/);
    assert.throws(() => client.pushBehaviourHooks(hooks), /transport_write_failed/);
    assert.throws(() => client.pushCompanionStatus(status), /transport_write_failed/);
    transport.send = send;
    client.close();
    assert.equal(client.pushActionPolicy(policy), false);
    assert.equal(client.pushBehaviourHooks(hooks), false);
    assert.equal(client.pushCompanionStatus(status), false);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge authenticates and observes Mod-declared capabilities", async () => {
  const pipeName = `gamebuddy_phase2_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        const response =
          request.type === "hello"
            ? {
                ...request,
                messageId: "mod_hello_01",
                type: "hello_ack",
                payload: {
                  sessionId: "session_01",
                  capabilities: ["move_to_tile"],
                  catalogRevision: 1,
                  policyIdentity: mockPolicyIdentity,
                  enabledActionIds: ["move_to_tile"],
                  presentationLocale: "en-US",
                  registrations: [
                    {
                      actionId: "move_to_tile",
                      familyId: "movement_navigation",
                      identityVersion: 1,
                      lifecycle: "published",
                      kind: "execution",
                    },
                  ],
                  runtimeRole: "native_local_fixture",
                  launchGeneration: null,
                },
              }
            : {
                ...request,
                messageId: "mod_snapshot_01",
                type: "snapshot",
                payload: {
                  revision: 7,
                  location: "Farm",
                  discoveryRadius: 6,
                  tile: { x: 4, y: 8 },
                  stamina: 250,
                  exhausted: false,
                  health: 100,
                  actionable: true,
                  capabilities: ["move_to_tile"],
                  catalogRevision: 1,
                  enabledActionIds: ["move_to_tile"],
                  presentationLocale: "en-US",
                  timeOfDay: 600,
                  dayOfMonth: 1,
                  seasonIndex: 0,
                  year: 1,
                  activeExecution: null,
                },
              };
        socket.write(frame(response));
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    assert.equal(client.state.authenticated, true);
    assert.deepEqual(client.state.capabilities, ["move_to_tile"]);
    const snapshot = await client.observe(OBSERVATION_LOOK.full, "model");
    assert.equal(snapshot.revision, 7);
    assert.deepEqual(snapshot.tile, { x: 4, y: 8 });
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge sends the typed cancel identity tuple for every cancel_request frame", async () => {
  const pipeName = `gamebuddy_cancel_identity_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const cancelPayloads: Extract<BridgeMessage, { type: "cancel_request" }>["payload"][] = [];
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_cancel_identity",
              type: "hello_ack",
              payload: {
                sessionId: "session_cancel_identity",
                capabilities: ["move_to_tile"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: ["move_to_tile"],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type !== "cancel_request") continue;
        cancelPayloads.push(request.payload);
        socket.write(
          frame({
            protocolVersion: 1,
            messageId: "mod_cancel_receipt_01",
            correlationId: request.correlationId,
            timestampMs: Date.now(),
            scope,
            type: "execution_receipt",
            payload: {
              executionId: request.payload.executionId,
              requestId: request.payload.requestId,
              actionId: "move_to_tile",
              state: "cancelled",
              reasonCode: "stop_requested",
              revision: 5,
              evidence: null,
              origin: { kind: "programme", programId: "plan_fixture_01", nodeId: "n01" } as const,
            },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const first = await client.cancel("cancel_request_01", "cancel_execution_01", "stop_requested");

    const replay = await client.cancel("cancel_request_01", "cancel_execution_01", "stop_requested");
    const other = await client.cancel("cancel_request_02", "cancel_execution_02", "stop_requested");
    assert.equal(cancelPayloads.length, 3);
    const [firstCancel, secondCancel, thirdCancel] = cancelPayloads;
    assert.ok(
      firstCancel !== undefined && secondCancel !== undefined && thirdCancel !== undefined,
      "three cancel payloads must have been sent",
    );
    // One stable cancelId per request; cancelEpoch strictly increases per attempt.
    assert.equal(firstCancel.cancelId, secondCancel.cancelId);
    assert.equal(firstCancel.cancelEpoch, 1);
    assert.equal(secondCancel.cancelEpoch, 2);
    assert.notEqual(thirdCancel.cancelId, firstCancel.cancelId);
    assert.equal(thirdCancel.cancelEpoch, 1);
    for (const payload of cancelPayloads) {
      assert.equal(
        payload.requestId,
        payload.executionId === "cancel_execution_01" ? "cancel_request_01" : "cancel_request_02",
      );
      assert.match(payload.cancelId, /^[A-Za-z0-9_-]{1,128}$/);
      assert.ok(Number.isSafeInteger(payload.cancelEpoch) && payload.cancelEpoch >= 1);
      assert.equal(payload.reasonCode, "stop_requested");
    }
    assert.equal(first.state, "cancelled");
    assert.equal(replay.state, "cancelled");
    assert.equal(other.state, "cancelled");
    assert.equal(client.state.latestReceipt?.executionId, "cancel_execution_02");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

async function withNavigationBridge(
  name: string,
  onNavigation: (
    socket: Socket,
    request: Extract<BridgeMessage, { type: "navigation_read_request" | "destination_index_request" }>,
  ) => void,
  run: (client: LocalStardewBridgeClient, peer: Socket) => Promise<void>,
): Promise<void> {
  const pipeName = `gamebuddy_navigation_${name}_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: `hello_${name}`,
              type: "hello_ack",
              payload: {
                sessionId: `session_${name}`,
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "find_destination",
                    familyId: "world_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "read_only",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "navigation_read_request" || request.type === "destination_index_request")
          onNavigation(socket, request);
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    assert.ok(peer !== undefined);
    await run(client, peer);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
}

test("navigationRead forwards inspect_world_map and answers find_destination from the published index", async () => {
  const received: string[] = [];
  await withNavigationBridge(
    "success",
    (socket, request) => {
      received.push(request.type);
      if (request.type === "destination_index_request") {
        socket.write(
          frame({
            ...request,
            messageId: "destination_index_success",
            type: "destination_index_result",
            payload: {
              status: "index",
              reason: "destination_index_published",
              generation: "a".repeat(64),
              destinations: [
                {
                  label: "Farm",
                  contextLabel: null,
                  fallbackLabel: null,
                  aliases: [],
                  relatedNpcs: [],
                  serviceTerms: [],
                  ref: `dr1_${"A".repeat(21)}A`,
                },
              ],
            },
          }),
        );
        return;
      }
      socket.write(
        frame({
          ...request,
          messageId: "nav_result_success",
          type: "navigation_read_result",
          payload: {
            status: "succeeded",
            reason: "world_map_observed",
            entries: [],
            nextCursor: null,
            candidates: null,
            destination: null,
            unlockState: null,
          },
        }),
      );
    },
    async (client) => {
      const before = client.state;
      let facts = 0;
      client.onFact(() => facts++);

      const map = await client.navigationRead({ operation: "inspect_world_map", args: {} });
      assert.equal(map.status, "succeeded");
      assert.deepEqual(received, ["navigation_read_request"]);

      // The search never reaches the wire: the Mod publishes names, the Host matches them, and the request the peer sees
      // is the publication rather than a second, differently-ranked answer from the game thread.
      received.length = 0;
      const search = await client.navigationRead({ operation: "find_destination", args: { query: "Farm" } });
      assert.deepEqual(received, ["destination_index_request"]);
      assert.equal(search.status, "resolved");
      assert.deepEqual(search.destination, { kind: "label", label: "Farm", ref: null });

      assert.equal(facts, 0);
      assert.equal(client.state.snapshot, before.snapshot);
      assert.equal(client.state.latestReceipt, before.latestReceipt);
      assert.deepEqual(client.state.enabledActionIds, before.enabledActionIds);
    },
  );
});

test("a publication the Mod could not complete is the same named refusal a Mod-side wrong answer was", async () => {
  await withNavigationBridge(
    "blocked",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "destination_index_blocked",
          type: "destination_index_result",
          payload: { status: "blocked", reason: "destination_index_too_large", generation: null, destinations: null },
        }),
      );
    },
    async (client) => {
      // A partial directory would answer "no such place" for places it holds, so the refusal is thrown as the same
      // `bridge_rejected:<reason>` shape every Mod-side refusal has always had - the model sees a refused read, not an
      // empty world.
      await assert.rejects(
        client.navigationRead({ operation: "find_destination", args: { query: "Farm" } }),
        /bridge_rejected:destination_index_too_large/,
      );
    },
  );
});

test("navigationRead rejects a wrong correlated response type without admitting its state", async () => {
  await withNavigationBridge(
    "wrong_type",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "nav_wrong_snapshot",
          type: "snapshot",
          payload: {
            revision: 99,
            location: "Farm",
            discoveryRadius: 6,
            tile: { x: 1, y: 1 },
            stamina: 1,
            exhausted: false,
            health: 1,
            actionable: true,
            capabilities: [],
            catalogRevision: 1,
            enabledActionIds: [],
            presentationLocale: "en-US",
            timeOfDay: 600,
            dayOfMonth: 1,
            seasonIndex: 0,
            year: 1,
            activeExecution: null,
          },
        }),
      );
    },
    async (client) => {
      await assert.rejects(
        client.navigationRead({ operation: "inspect_world_map", args: {} }),
        /unexpected_navigation_read_response/,
      );
      assert.equal(client.state.snapshot, null);
      assert.equal(client.state.latestReceipt, null);
    },
  );
});

test("navigationRead rejects a wrong correlated receipt without mutating receipt state", async () => {
  await withNavigationBridge(
    "wrong_receipt",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "nav_wrong_receipt",
          type: "execution_receipt",
          payload: {
            executionId: "wrong_execution",
            requestId: "wrong_request",
            actionId: "move_to_tile",
            state: "succeeded",
            reasonCode: "completed",
            revision: 1,
            evidence: {},
            origin: { kind: "programme", programId: "plan_fixture_01", nodeId: "n01" } as const,
          },
        }),
      );
    },
    async (client) => {
      await assert.rejects(
        client.navigationRead({ operation: "inspect_world_map", args: {} }),
        /unexpected_navigation_read_response/,
      );
      assert.equal(client.state.latestReceipt, null);
    },
  );
});

test("local bridge rejects an inbound navigation_read_request", async () => {
  await withNavigationBridge(
    "inbound",
    () => undefined,
    async (client, peer) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      peer.write(
        frame({
          protocolVersion: 1,
          messageId: "inbound_nav",
          correlationId: "inbound_nav",
          timestampMs: Date.now(),
          scope,
          type: "navigation_read_request",
          payload: { operation: "inspect_world_map", args: {} },
        }),
      );
      assert.equal(
        (await factWithinDeadline(disconnected, "connection_fact")).reasonCode,
        "unexpected_inbound_request",
      );
    },
  );
});

async function withBodyProgramBridge(
  name: string,
  respond: (socket: Socket, request: Extract<BridgeMessage, { type: "program_events" }>) => void,
  run: (client: LocalStardewBridgeClient) => Promise<void>,
): Promise<void> {
  const pipeName = `gamebuddy_body_program_${name}_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < length + 4) return;
        const request = JSON.parse(buffer.subarray(4, length + 4).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(length + 4);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: `body_program_hello_${name}`,
              type: "hello_ack",
              payload: {
                sessionId: `body_program_session_${name}`,
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "program_events") {
          respond(socket, request);
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
  );
  try {
    await run(await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter));
  } finally {
    peer?.destroy();
    await close(server);
  }
}

/**
 * A reply that outlives its own request's deadline.
 *
 * The client's default request deadline is 5 s (`LocalStardewBridgeClient.request`), so this has to be longer than
 * that before the peer speaks: the whole point is a peer whose answer arrives AFTER the client stopped waiting.
 */
const LATE_REPLY_AFTER_DEADLINE_MS = 5_500;
const LATE_REPLY_SETTLE_MS = 1_000;

/**
 * A body-program answer to a request this client STOPPED WAITING FOR must not close the attachment.
 *
 * Measured round65: a `program_status` request passed its 5 s deadline while the game thread was busy, the Mod's answer
 * arrived with the next flush, `receive` found no pending correlation, and the WHOLE bridge closed on
 * `body_program_protocol_invalid:unsolicited:got=program_status_result;pending=none`. The game ran for another twenty
 * minutes with nothing able to reach it and nothing able to make it reachable (`PROVIDER_RETRY` 0, `reconnect` 0).
 * Our own deadline is not the peer's violation, and the snapshot channel already states this exact rule
 * (`acceptSnapshot`: "never let a stale payload ... tear down the bridge").
 */
test("a body program reply that arrives after the request's own deadline does not close the attachment", async () => {
  await withBodyProgramBridge(
    "late_reply_after_deadline",
    (socket, request) => {
      setTimeout(() => {
        if (socket.destroyed) return;
        socket.write(
          frame({
            ...request,
            messageId: "body_program_late_reply",
            type: "program_events_result",
            payload: {
              programId: request.payload.programId,
              code: "found",
              events: [],
              nextCursor: request.payload.cursor,
              highWater: request.payload.cursor,
            },
          }),
        );
      }, LATE_REPLY_AFTER_DEADLINE_MS).unref();
    },
    async (client) => {
      const connectionFacts: string[] = [];
      const diagnostics: string[] = [];
      client.onConnectionFact((fact) => connectionFacts.push(`${fact.state}:${fact.reasonCode}`));
      client.onDiagnostic((diagnostic) => diagnostics.push(diagnostic.reasonCode));
      // The client gives up first: this is the ONLY reason the peer's answer will have nothing to match.
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 4 }),
        /bridge_response_timeout/u,
      );
      await new Promise((resolvePromise) => setTimeout(resolvePromise, LATE_REPLY_SETTLE_MS));
      assert.deepEqual(connectionFacts, [], "the client's own deadline must not cost the attachment");
      assert.equal(client.state.connected, true);
      assert.ok(
        diagnostics.includes("bridge_late_reply_dropped:program_events_result"),
        `the late reply is NAMED rather than silently swallowed: ${diagnostics.join(",")}`,
      );
      client.close();
    },
  );
});

/**
 * The falsifier for the guard above: forgetting a request is NOT the same as never having asked it.
 *
 * A body-program result correlated to something this client never sent is still the protocol violation the close exists
 * for - the peer answering a question nobody asked is how a foreign or replayed frame enters. If the deadline record
 * above were widened into "drop every unmatched body-program result", this case would go green and the guard would have
 * lost its force.
 */
test("a body program result for a correlation this client never sent still closes the attachment", async () => {
  await withBodyProgramBridge(
    "never_sent_correlation",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_never_asked",
          correlationId: "correlation_never_asked",
          type: "program_events_result",
          payload: {
            programId: request.payload.programId,
            code: "found",
            events: [],
            nextCursor: request.payload.cursor,
            highWater: request.payload.cursor,
          },
        }),
      );
    },
    async (client) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      await assert.rejects(client.programEvents({ programId: "program_01", cursor: 0, pageSize: 4 }));
      const closed = await factWithinDeadline(disconnected, "connection_fact");
      assert.equal(closed.state, "disconnected");
      assert.equal(
        closed.reasonCode,
        "body_program_protocol_invalid:unsolicited:got=program_events_result;pending=none",
        "a frame answering nothing we ever asked stays fatal, and stays named",
      );
      assert.equal(client.state.connected, false);
    },
  );
});

test("body program closes the named pipe for a structurally valid wrong correlated response", async () => {
  await withBodyProgramBridge(
    "wrong_correlated_response",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_wrong_type",
          type: "program_status_result",
          payload: { programId: request.payload.programId, status: "accepted", catalogRevision: 1 },
        }),
      );
    },
    async (client) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 }),
        /body_program_protocol_invalid/,
      );
      const closed = await factWithinDeadline(disconnected, "connection_fact");
      assert.equal(closed.state, "disconnected");
      // Three invariants can legitimately fire on this fixture (frame validation, the header/event rule, the cursor
      // rule); what the case is for is that the bridge closes AND says which one broke. Pinning one sentence made the
      // suite fail the moment the frame validator started naming its fault first.
      assert.match(
        closed.reasonCode,
        /^body_program_protocol_invalid:.+$/u,
        `the close names the invariant that broke: ${closed.reasonCode}`,
      );
      assert.equal(client.state.connected, false);
    },
  );
});

test("body program closes the named pipe for a wrong correlated programId", async () => {
  await withBodyProgramBridge(
    "wrong_program_id",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_wrong_program",
          type: "program_events_result",
          payload: {
            programId: "foreign_program",
            code: "found",
            nextCursor: 1,
            highWater: 1,
            events: [
              {
                cursor: 1,
                programId: "foreign_program",
                kind: "accepted",
                catalogRevision: 1,
                nodeId: null,
                nodeAttempt: null,
                atMs: 1200,
              },
            ],
          },
        }),
      );
    },
    async (client) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 }),
        /body_program_protocol_invalid/,
      );
      assert.deepEqual(await factWithinDeadline(disconnected, "connection_fact"), {
        state: "disconnected",
        reasonCode:
          "body_program_protocol_invalid:program_events:expected=program_events_result;got=program_events_result;requested=program_01;returned=foreign_program",
      });
      assert.equal(client.state.connected, false);
    },
  );
});

test("body program closes the named pipe when events exceed the requested page size", async () => {
  await withBodyProgramBridge(
    "page_size",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_excess_events",
          type: "program_events_result",
          payload: {
            programId: request.payload.programId,
            code: "found",
            nextCursor: 2,
            highWater: 2,
            events: [
              {
                cursor: 1,
                programId: request.payload.programId,
                kind: "accepted",
                catalogRevision: 1,
                nodeId: null,
                nodeAttempt: null,
                atMs: 1200,
              },
              {
                cursor: 2,
                programId: request.payload.programId,
                kind: "running",
                catalogRevision: 1,
                nodeId: null,
                nodeAttempt: null,
                atMs: 1200,
              },
            ],
          },
        }),
      );
    },
    async (client) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 }),
        /body_program_protocol_invalid/,
      );
      const closed = await factWithinDeadline(disconnected, "connection_fact");
      assert.equal(closed.state, "disconnected");
      // Three invariants can legitimately fire on this fixture (frame validation, the header/event rule, the cursor
      // rule); what the case is for is that the bridge closes AND says which one broke. Pinning one sentence made the
      // suite fail the moment the frame validator started naming its fault first.
      assert.match(
        closed.reasonCode,
        /^body_program_protocol_invalid:.+$/u,
        `the close names the invariant that broke: ${closed.reasonCode}`,
      );
      assert.equal(client.state.connected, false);
    },
  );
});

test("body program accepts a legitimate empty events page above the event high-water", async () => {
  await withBodyProgramBridge(
    "empty_page_above_highwater",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_empty_page",
          type: "program_events_result",
          payload: {
            programId: request.payload.programId,
            code: "found",
            events: [],
            nextCursor: request.payload.cursor,
            highWater: request.payload.cursor - 5,
          },
        }),
      );
    },
    async (client) => {
      const result = await client.programEvents({ programId: "program_01", cursor: 100, pageSize: 32 });
      assert.deepEqual(result, { programId: "program_01", code: "found", events: [], nextCursor: 100, highWater: 95 });
      assert.equal(client.state.connected, true);
      client.close();
    },
  );
});

test("body program still closes for a non-empty page whose high-water is below the requested cursor", async () => {
  await withBodyProgramBridge(
    "nonempty_below_highwater",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_nonempty_below",
          type: "program_events_result",
          payload: {
            programId: request.payload.programId,
            code: "found",
            nextCursor: 101,
            highWater: 100,
            events: [
              {
                cursor: 101,
                programId: request.payload.programId,
                kind: "accepted",
                catalogRevision: 1,
                nodeId: null,
                nodeAttempt: null,
                atMs: 1200,
              },
            ],
          },
        }),
      );
    },
    async (client) => {
      const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
        client.onConnectionFact(resolvePromise),
      );
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 100, pageSize: 1 }),
        /body_program_protocol_invalid/,
      );
      const closed = await factWithinDeadline(disconnected, "connection_fact");
      assert.equal(closed.state, "disconnected");
      // Three invariants can legitimately fire on this fixture (frame validation, the header/event rule, the cursor
      // rule); what the case is for is that the bridge closes AND says which one broke. Pinning one sentence made the
      // suite fail the moment the frame validator started naming its fault first.
      assert.match(
        closed.reasonCode,
        /^body_program_protocol_invalid:.+$/u,
        `the close names the invariant that broke: ${closed.reasonCode}`,
      );
      assert.equal(client.state.connected, false);
    },
  );
});

test("a refused frame is a named fact before it is the close that follows", async () => {
  // Measured round46: the Mod sent one frame carrying `partially_succeeded`, the validator refused it, and the pipe
  // closed. The refusal left no trace of its own - only the close - so the turn it killed an instant later read
  // `turn_ended_by_transport_loss:...` with no frame attached and the cause had to be reconstructed by hand from the
  // Mod's log. Closing on a protocol violation stays the policy; the frame is named before it happens.
  await withBodyProgramBridge(
    "refused_frame_named",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_refused_state",
          type: "program_events_result",
          payload: {
            programId: request.payload.programId,
            code: "found",
            nextCursor: request.payload.cursor,
            highWater: request.payload.cursor,
            events: [],
            // The shape round46's frame carried: a field the Host's exact-key schema does not declare.
            refusalDetail: "postcondition_unmet",
          },
        }),
      );
    },
    async (client) => {
      // Both facts are published SYNCHRONOUSLY inside the inbound handler, before the pending request is even rejected -
      // so after the rejection settles, the order they were seen in is the whole answer.
      const sequence: { stage: string; reasonCode: string }[] = [];
      let closedReasonCode: string | null = null;
      client.onDiagnostic((diagnostic) => sequence.push(diagnostic));
      client.onConnectionFact((fact) => {
        closedReasonCode = fact.reasonCode;
      });
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 }),
        /body_program_protocol_invalid/u,
      );
      const refusal = sequence.find((diagnostic) => diagnostic.stage === "bridge_frame_refused");
      assert.equal(refusal?.reasonCode, "bridge_frame_refused:program_events_result:invalid_body_program_result");
      assert.equal(sequence.at(-1)?.stage, "bridge_frame_refused", "the refusal is the last fact before the close");
      // The policy is unchanged: the transport still closes, and the close still names its own invariant.
      assert.match(String(closedReasonCode), /^body_program_protocol_invalid:/u);
    },
  );
});

test("a refused frame is named by a bounded kind, never by the text the frame carried", async () => {
  // The kind is the frame's own declared type, and a type the protocol does not declare is `unknown`: the fact must not
  // echo whatever the peer put in that field, or the run's account grows with a peer's vocabulary instead of the
  // protocol's.
  await withBodyProgramBridge(
    "refused_frame_unknown_kind",
    (socket, request) => {
      socket.write(
        frame({
          ...request,
          messageId: "body_program_unknown_kind",
          type: "a_type_the_protocol_never_declared",
          payload: {},
        }),
      );
    },
    async (client) => {
      const refusals: string[] = [];
      client.onDiagnostic((diagnostic) => {
        if (diagnostic.stage === "bridge_frame_refused") refusals.push(diagnostic.reasonCode);
      });
      await assert.rejects(
        client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 }),
        /body_program_protocol_invalid/u,
      );
      assert.deepEqual(refusals, ["bridge_frame_refused:unknown:unknown_message_type"]);
    },
  );
});

test("body program requests forward exact authenticated messages and retain modeled rejections", async () => {
  const pipeName = `gamebuddy_body_program_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const requests: BridgeMessage[] = [];
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < length + 4) return;
        const request = JSON.parse(buffer.subarray(4, length + 4).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(length + 4);
        requests.push(request);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "body_program_hello",
              type: "hello_ack",
              payload: {
                sessionId: "body_program_session",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        const bodyProgramRequest = request as Readonly<{
          type: "program_submit" | "program_status" | "program_events";
          payload: Readonly<{ programId: string; cursor?: number }>;
        }>;
        const nextCursor = (bodyProgramRequest.payload.cursor ?? 0) + 1;
        const payload =
          bodyProgramRequest.type === "program_status"
            ? {
                code: "found",
                snapshot: {
                  programId: bodyProgramRequest.payload.programId,
                  state: "active",
                  catalogRevision: 1,
                  stopEpoch: 0,
                  eventHighWater: 0,
                  nodes: [],
                },
                programs: null,
                programCount: 1,
              }
            : bodyProgramRequest.type === "program_events"
              ? {
                  programId: bodyProgramRequest.payload.programId,
                  code: "found",
                  nextCursor,
                  highWater: nextCursor,
                  events: [
                    {
                      cursor: nextCursor,
                      programId: bodyProgramRequest.payload.programId,
                      kind: "accepted",
                      catalogRevision: 1,
                      nodeId: null,
                      nodeAttempt: null,
                      atMs: 1200,
                    },
                  ],
                }
              : {
                  code: "rejected",
                  verification: { accepted: false, catalogRevision: 1, diagnostics: [] },
                  snapshot: null,
                };
        const type =
          request.type === "program_submit"
            ? "program_submit_result"
            : request.type === "program_status"
              ? "program_status_result"
              : "program_events_result";
        socket.write(frame({ ...request, messageId: `body_program_${type}`, type, payload }));
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const candidate = {
      programId: "program_01",
      nodes: [{ nodeId: "node_01", actionId: "move_to_tile", arguments: {}, dependsOn: [], bindings: {} }],
    } as const;
    assert.equal((await client.programSubmit(candidate)).code, "rejected");
    assert.equal((await client.programStatus({ programId: "program_01" })).snapshot?.catalogRevision, 1);
    assert.equal((await client.programEvents({ programId: "program_01", cursor: 0, pageSize: 1 })).nextCursor, 1);
    assert.deepEqual(
      requests.slice(1).map((request) => request.type),
      ["program_submit", "program_status", "program_events"],
    );
    for (const request of requests.slice(1)) assert.deepEqual(request.scope, scope);
    client.close();
    await assert.rejects(client.programStatus({ programId: "program_01" }), /bridge_not_authenticated/);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge fails closed when a fact listener throws event_pump_event_overflow", async () => {
  const pipeName = `gamebuddy_listener_overflow_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendInbound: (() => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type !== "hello") continue;
        socket.write(
          frame({
            ...request,
            messageId: "mod_hello_listener_overflow",
            type: "hello_ack",
            payload: {
              sessionId: "session_listener_overflow",
              capabilities: [],
              catalogRevision: 1,
              policyIdentity: mockPolicyIdentity,
              enabledActionIds: [],
              presentationLocale: "en-US",
              registrations: [
                {
                  actionId: "move_to_tile",
                  familyId: "movement_navigation",
                  identityVersion: 1,
                  lifecycle: "published",
                  kind: "execution",
                },
              ],
              runtimeRole: "native_local_fixture",
              launchGeneration: null,
            },
          }),
        );
        // Both frames in one buffer: the follow-up frame is parsed by the
        // transport in the same data event after the first one fails closed,
        // so the generation guard must drop it before any listener.
        sendInbound = () =>
          socket.write(Buffer.concat([worldFactFrame("fact_overflow_01"), worldFactFrame("fact_overflow_02")]));
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    let listenerInvocations = 0;
    client.onFact(() => {
      listenerInvocations++;
      throw new Error("event_pump_event_overflow");
    });
    assert.ok(sendInbound !== undefined);
    sendInbound();
    const published = await factWithinDeadline(disconnected, "connection_fact");
    assert.equal(published.state, "disconnected");
    // An overflow keeps its own leading code - it is a load condition the pump owns, not an arbitrary listener bug - and
    // it names the fact the same way every other listener failure does, so the two cannot be told apart only by a
    // reader who already knows which wrapper ran.
    assert.deepEqual(namedFactReason(published.reasonCode), {
      failure: "event_pump_event_overflow",
      factKind: "day_started",
      factId: "fact_overflow_01",
      error: "",
    });
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
    assert.equal(listenerInvocations, 1);
    assert.equal(client.state.connected, false);
    assert.equal(client.state.authenticated, false);
    assert.equal(client.state.latestReasonCode, published.reasonCode);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("a Mod error frame settles the pending request with the Mod own reason code", async () => {
  // The Mod names a refusal in an error frame; that frame is the typed response to the request it refuses, so the
  // caller must receive it as `bridge_rejected:<reasonCode>` right away - the contract every other route uses and
  // the tag `game-tools`' authoritative-rejection check keys on. It must never wait out its own deadline, and it
  // must never arrive as an opaque bare reason code: `isAuthoritativeRejection` would not recognise it, and a
  // refusal the Mod returned BEFORE any write would be turned into a recovery obligation.
  const pipeName = `gamebuddy_error_frame_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_error_frame",
              type: "hello_ack",
              payload: {
                sessionId: "session_error_frame",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        socket.write(
          frame({
            ...request,
            messageId: "mod_error_frame",
            type: "error",
            payload: { reasonCode: "action_not_available" },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    await assert.rejects(
      () =>
        client.execute({
          requestId: "req_error_frame",
          idempotencyKey: "idem_error_frame",
          action: "move_to_tile",
          args: { x: 1, y: 1 },
          expectedRevision: client.state.snapshot?.revision ?? 1,
          deadlineMs: Date.now() + 30_000,
        }),
      (error: Error) => error.message === "bridge_rejected:action_not_available",
      "the caller must receive the Mod own reason as a typed refusal, not its own deadline",
    );
    // The frame is still recorded for observation, and it is NOT a receipt.
    assert.equal(client.state.latestReasonCode, "action_not_available");
    assert.equal(client.state.latestReceipt, null);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Stardew bridge maps an arbitrary fact listener exception to a reason that names the fact", async () => {
  const pipeName = `gamebuddy_listener_failed_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendInbound: (() => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type !== "hello") continue;
        socket.write(
          frame({
            ...request,
            messageId: "mod_hello_listener_failed",
            type: "hello_ack",
            payload: {
              sessionId: "session_listener_failed",
              capabilities: [],
              catalogRevision: 1,
              policyIdentity: mockPolicyIdentity,
              enabledActionIds: [],
              presentationLocale: "en-US",
              registrations: [
                {
                  actionId: "move_to_tile",
                  familyId: "movement_navigation",
                  identityVersion: 1,
                  lifecycle: "published",
                  kind: "execution",
                },
              ],
              runtimeRole: "native_local_fixture",
              launchGeneration: null,
            },
          }),
        );
        sendInbound = () => socket.write(worldFactFrame("fact_failed_01"));
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    let throwingInvocations = 0;
    let laterListenerInvocations = 0;
    client.onFact(() => {
      throwingInvocations++;
      throw new Error("arbitrary_listener_failure");
    });
    client.onFact(() => laterListenerInvocations++);
    assert.ok(sendInbound !== undefined);
    sendInbound();
    // The exception never escaped receive(): the run stays alive, the thrower
    // ran once, and dispatch aborted before the later listener saw the fact.
    const published = await factWithinDeadline(disconnected, "connection_fact");
    assert.equal(published.state, "disconnected");
    // WHICH fact was in flight when it threw, WHICH id the Mod minted for it, and the error's own token. A reason that
    // says only `fact_listener_failed` is the spelling that made round66's drop unattributable: the artifact named the
    // wrapper and nothing the wrapper was holding.
    assert.deepEqual(namedFactReason(published.reasonCode), {
      failure: "fact_listener_failed",
      factKind: "day_started",
      factId: "fact_failed_01",
      error: "Error:arbitrary_listener_failure",
    });
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
    assert.equal(throwingInvocations, 1);
    assert.equal(laterListenerInvocations, 0);
    assert.equal(client.state.connected, false);
    assert.equal(client.state.latestReasonCode, published.reasonCode);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("a listener that rejects a replayed terminal receipt publishes a reason naming the receipt and the rejection", async () => {
  // round66's own disconnect, replayed: `execution_receipt_replay_rejected:terminal_state_rewritten` was thrown by the
  // terminal-receipt fold while an `execution_receipt` fact was being delivered, and the run published the bare
  // `fact_listener_failed` - so the artifact could not say whether a projection, the pump or a receipt had thrown.
  const pipeName = `gamebuddy_listener_replay_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let sendInbound: (() => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type !== "hello") continue;
        socket.write(
          frame({
            ...request,
            messageId: "mod_hello_listener_replay",
            type: "hello_ack",
            payload: {
              sessionId: "session_listener_replay",
              capabilities: [],
              catalogRevision: 1,
              policyIdentity: mockPolicyIdentity,
              enabledActionIds: [],
              presentationLocale: "en-US",
              registrations: [
                {
                  actionId: "move_to_tile",
                  familyId: "movement_navigation",
                  identityVersion: 1,
                  lifecycle: "published",
                  kind: "execution",
                },
              ],
              runtimeRole: "native_local_fixture",
              launchGeneration: null,
            },
          }),
        );
        sendInbound = () => socket.write(terminalReceiptFrame("request_replay_01", "execution_replay_01"));
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    client.onFact((fact) => {
      if (fact.type !== "execution_receipt") return;
      throw new Error("execution_receipt_replay_rejected:terminal_state_rewritten");
    });
    assert.ok(sendInbound !== undefined);
    sendInbound();
    const published = await factWithinDeadline(disconnected, "connection_fact");
    assert.deepEqual(namedFactReason(published.reasonCode), {
      failure: "fact_listener_failed",
      factKind: "execution_receipt",
      factId: "execution_replay_01",
      error: "Error:execution_receipt_replay_rejected:terminal_state_rewritten",
    });
  } finally {
    peer?.destroy();
    await close(server);
  }
});

/**
 * One published disconnect reason, read back as the four things it has to say.
 *
 * The assertion is on the FIELDS rather than on one literal string, because the literal is today's spelling of a
 * property: a reason that separates into a failure, a fact kind, a fact id and an error token answers "which listener
 * failed and why", and a test that pinned the whole line would go green on any re-spelling that kept the shape.
 */
function namedFactReason(reasonCode: string): Readonly<{
  failure: string;
  factKind: string;
  factId: string;
  error: string;
}> {
  const [failure, factKind, factId, ...error] = reasonCode.split(":");
  return { failure: failure ?? "", factKind: factKind ?? "", factId: factId ?? "", error: error.join(":") };
}

/** A terminal execution_receipt fact the Mod pushes for an execution this client never dispatched. */
function terminalReceiptFrame(requestId: string, executionId: string): Buffer {
  return frame({
    protocolVersion: 1,
    messageId: "mod_execution_receipt_replay_01",
    correlationId: requestId,
    timestampMs: Date.now(),
    scope,
    type: "execution_receipt",
    payload: {
      executionId,
      requestId,
      actionId: "move_to_tile",
      state: "succeeded",
      reasonCode: "completed",
      revision: 7,
      evidence: { fixture: "terminal_receipt_replay" },
      origin: { kind: "programme", programId: "plan_replay_01", nodeId: "n01" },
    },
  });
}

test("a pending observe rejects through the normal close path when a fact listener fails", async () => {
  const pipeName = `gamebuddy_listener_pending_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_hello_listener_pending",
              type: "hello_ack",
              payload: {
                sessionId: "session_listener_pending",
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "observe_request") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_snapshot_listener_pending",
              type: "snapshot",
              payload: {
                revision: 1,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 0, y: 0 },
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: [],
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                activeExecution: null,
              },
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const disconnected = new Promise<Readonly<{ state: string; reasonCode: string }>>((resolvePromise) =>
      client.onConnectionFact(resolvePromise),
    );
    client.onFact(() => {
      throw new Error("arbitrary_listener_failure");
    });
    // The admitted snapshot would satisfy the pending observe, but the thrown
    // listener rejects it through the standard close cleanup instead of
    // resolving it or leaking it to the bridge_response_timeout.
    const observe = client.observe(OBSERVATION_LOOK.full, "model");
    await assert.rejects(observe, /bridge_disconnected:fact_listener_failed/);
    // The close that rejects it names the fact that was in flight too, so "the observe failed" and "why the observe
    // failed" are one reading rather than two.
    const named = namedFactReason((await factWithinDeadline(disconnected, "connection_fact")).reasonCode);
    assert.equal(named.failure, "fact_listener_failed");
    assert.equal(named.factKind, "snapshot");
    assert.equal(named.error, "Error:arbitrary_listener_failure");
    // A snapshot is not a world fact, so its only identity is the correlation the request was issued under.
    assert.ok(named.factId.length > 0, "the failed fact's own id travels in the reason");
    assert.equal(client.state.connected, false);
    assert.equal(client.state.snapshot, null);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("a bridge drop with no reason is published with an explicit code", () => {
  // Measured 2026-10-06: the two-process preview's every attempt reported a bare
  // `bridge_disconnected`, because the transport can close without a reason and the
  // publisher interpolated it verbatim - so the run's only failure named nothing and
  // could not be attributed at all. Non-empty reasons must still pass through
  // unchanged: this normalizes a gap, it does not relabel real reasons.
  assert.equal(normalizeDisconnectReasonCode("invalid_snapshot"), "invalid_snapshot");
  assert.equal(normalizeDisconnectReasonCode("fact_listener_failed"), "fact_listener_failed");
  assert.equal(normalizeDisconnectReasonCode(undefined), "transport_closed_without_reason");
  assert.equal(normalizeDisconnectReasonCode(null), "transport_closed_without_reason");
  assert.equal(normalizeDisconnectReasonCode(""), "transport_closed_without_reason");
  assert.equal(normalizeDisconnectReasonCode("   "), "transport_closed_without_reason");
});

/**
 * A pipe whose Mod answers ONE `program_status` request with the node rows a caller hands it.
 *
 * The frame is otherwise the authenticated fixture the rest of this file uses, so what a case varies is the node row and
 * nothing else - which is what makes the two arms below a statement about the row's schema rather than about the pipe.
 */
async function withStatusNodes(
  name: string,
  nodes: readonly Readonly<Record<string, unknown>>[],
  run: (client: LocalStardewBridgeClient) => Promise<void>,
): Promise<void> {
  const pipeName = `gamebuddy_status_nodes_${name}_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: `status_nodes_hello_${name}`,
              type: "hello_ack",
              payload: {
                sessionId: `status_nodes_session_${name}`,
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type !== "program_status") continue;
        socket.write(
          frame({
            ...request,
            messageId: `status_nodes_result_${name}`,
            type: "program_status_result",
            payload: {
              code: "found",
              snapshot: {
                programId: (request.payload as Readonly<{ programId: string }>).programId,
                state: "succeeded",
                catalogRevision: 1,
                stopEpoch: 0,
                eventHighWater: 12,
                nodes,
              },
              programs: null,
              programCount: 1,
            },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
  );
  try {
    await run(await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter));
  } finally {
    peer?.destroy();
    await close(server);
  }
}

/** The aggregate a `for_each` node proves a pass with, in the producer's own shape. */
const BATCH_ROW_TABLE = JSON.stringify({
  state: "partially_succeeded",
  succeeded: 1,
  failed: 0,
  refused: 1,
  left_alone: 0,
  not_matched: 0,
  deferred: 0,
  omitted: 0,
  healed: 0,
  rowsOmitted: 0,
  rows: [
    { x: 61, y: 18, action: "till_soil", state: "succeeded", reasonCode: null, healed: null },
    { x: 62, y: 18, action: "till_soil", state: "refused", reasonCode: "no_safe_clear", healed: null },
  ],
});
const BATCH_VERDICT = "for_each_pass:partially_succeeded:decided=2:succeeded=1:failed=0:refused=1";

/**
 * The transport stays OPEN for a batch node's own row table.
 *
 * This is the boundary the whole field depends on: `hasExactKeysOrOptional` in `protocol.ts` refuses a key it does not
 * declare, and `local-stardew-bridge.ts` answers a refused body-program frame by CLOSING the pipe
 * (`body_program_protocol_invalid:…`). So a Mod that publishes `evidence`/`postconditionVerification` without the Host's
 * validator admitting them does not lose the field - it kills the connection, and the turn that was in flight with it.
 * The assertion is therefore that the frame RESOLVES and the client is still connected, not that a parse returned an
 * object.
 */
test("a status frame carrying a batch node's row table is accepted, and the pipe stays open", async () => {
  await withStatusNodes(
    "proof",
    [
      {
        nodeId: "n02",
        actionId: "for_each",
        state: "partially_succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
        evidence: BATCH_ROW_TABLE,
        postconditionVerification: BATCH_VERDICT,
      },
    ],
    async (client) => {
      const result = await client.programStatus({ programId: "program_01" });
      const node = result.snapshot?.nodes[0];
      assert.equal(node?.evidence, BATCH_ROW_TABLE, "the table arrives byte for byte");
      assert.equal(node?.postconditionVerification, BATCH_VERDICT, "and so does the pass's own verdict line");
      assert.equal(client.state.connected, true, "the frame is one the Mod really sends, so nothing closes");
      client.close();
    },
  );
});

/**
 * The widening did not become a widening of everything: one key the protocol does not declare, and the pipe still closes.
 *
 * `rowTable` is deliberately a plausible name rather than a nonsense one - the point is that a field is admitted by
 * DECLARATION, never by looking like the ones beside it.
 */
test("a status frame carrying an undeclared node key still closes the pipe", async () => {
  await withStatusNodes(
    "undeclared_key",
    [
      {
        nodeId: "n02",
        actionId: "for_each",
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
        rowTable: BATCH_ROW_TABLE,
      },
    ],
    async (client) => {
      let closedReasonCode: string | null = null;
      client.onConnectionFact((fact) => {
        closedReasonCode = fact.reasonCode;
      });
      await assert.rejects(client.programStatus({ programId: "program_01" }), /body_program_protocol_invalid/u);
      assert.match(String(closedReasonCode), /^body_program_protocol_invalid:/u);
      assert.equal(client.state.connected, false);
    },
  );
});

/**
 * A node that proved nothing may not present proof: `evidence` on a `failed` node is refused, exactly as ADR-006 refuses
 * `Evidence` on a failed node in the journal. Admitting the key on every state would have made the wire the one place the
 * two statements could both be made about one tuple.
 */
test("a status frame carrying a row table on a failed node closes the pipe", async () => {
  await withStatusNodes(
    "proof_on_failure",
    [
      {
        nodeId: "n02",
        actionId: "for_each",
        state: "failed",
        nodeAttempt: 1,
        admissionAttempt: 1,
        failureCode: "no_rule_matched",
        evidence: BATCH_ROW_TABLE,
        postconditionVerification: BATCH_VERDICT,
      },
    ],
    async (client) => {
      let closedReasonCode: string | null = null;
      client.onConnectionFact((fact) => {
        closedReasonCode = fact.reasonCode;
      });
      await assert.rejects(client.programStatus({ programId: "program_01" }), /body_program_protocol_invalid/u);
      assert.match(String(closedReasonCode), /^body_program_protocol_invalid:/u);
      assert.equal(client.state.connected, false);
    },
  );
});

test("light observe sends knownSpatialRevision and merges snapshot_delta onto base spatial rows without stale carryover", async () => {
  const pipeName = `gamebuddy_snapshot_delta_${process.pid}_${Date.now()}`;
  const observedRequests: BridgeMessage[] = [];
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    socket.on("error", () => undefined);
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        observedRequests.push(request);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "delta_hello_ack",
              type: "hello_ack",
              payload: {
                sessionId: "delta_session",
                capabilities: ["till_soil", "inspect_world_map"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: ["till_soil"],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "till_soil",
                    familyId: "farm_soil",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
          continue;
        }
        if (request.type !== "observe_request") continue;
        const payload = request.payload as { light?: boolean; knownSpatialRevision?: number };
        if (payload.knownSpatialRevision === undefined) {
          socket.write(
            frame({
              ...request,
              messageId: "full_snap_7",
              type: "snapshot",
              payload: {
                revision: 7,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 10, y: 12 },
                stamina: 270,
                exhausted: false,
                health: 100,
                currentTool: "(T)Hoe",
                currentToolSlot: 0,
                currentToolSlotItem: "(T)Hoe",
                actionable: true,
                capabilities: ["till_soil", "inspect_world_map"],
                catalogRevision: 1,
                enabledActionIds: ["till_soil"],
                presentationLocale: "en-US",
                activeExecution: {
                  executionId: "exec_1",
                  requestId: "req_1",
                  action: "till_soil",
                  state: "running",
                  reasonCode: "accepted",
                  evidence: null,
                },
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                weather: "sunny",
                soilTiles: [
                  { x: 11, y: 12, surface: "dirt", surfaceOwner: null, blockX: 11, blockY: 12, blockW: 1, blockH: 1 },
                ],
                money: 500,
              },
            }),
          );
        } else {
          // Return snapshot_delta with currentTool and activeExecution OMITTED (null in C#) -> must clear on merge.
          socket.write(
            frame({
              ...request,
              messageId: "delta_snap_10",
              type: "snapshot_delta",
              payload: {
                revision: 10,
                spatialRevision: payload.knownSpatialRevision,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 11, y: 12 },
                stamina: 268,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: ["till_soil", "inspect_world_map"],
                catalogRevision: 1,
                enabledActionIds: ["till_soil"],
                presentationLocale: "en-US",
                timeOfDay: 610,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                weather: "sunny",
                money: 500,
              },
            }),
          );
        }
      }
    });
  });
  await factWithinDeadline(
    new Promise<void>((resolvePromise, reject) =>
      server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
    ),
    "delta_server_listen",
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const factSnapshots: number[] = [];
    client.onFact((fact) => {
      if (fact.type === "snapshot") factSnapshots.push(fact.payload.revision);
    });
    // First light observe has no full base yet -> sends no knownSpatialRevision and receives full snapshot rev 7.
    const first = await client.observe(OBSERVATION_LOOK.light, "launcher");
    assert.equal(first.revision, 7);
    assert.equal((observedRequests[1]!.payload as { knownSpatialRevision?: number }).knownSpatialRevision, undefined);
    assert.equal(first.soilTiles?.length, 1);
    assert.equal(first.currentTool, "(T)Hoe");

    // Advance snapshot.revision via unsolicited receipt (like post-action revision bump): knownSpatialRevision MUST stay 7!
    peer!.write(
      frame({
        protocolVersion: 1,
        messageId: "receipt_rev_8",
        correlationId: "receipt_rev_8",
        timestampMs: Date.now(),
        scope,
        type: "execution_receipt",
        payload: {
          requestId: "req_1",
          executionId: "exec_1",
          actionId: "till_soil",
          state: "succeeded",
          reasonCode: "ok",
          revision: 8,
          evidence: { detail: "tilled" },
          origin: { kind: "standalone" },
          observation: null,
        },
      }),
    );

    const deltaMerged = await client.observe(OBSERVATION_LOOK.light, "launcher");
    assert.equal((observedRequests[2]!.payload as { knownSpatialRevision?: number }).knownSpatialRevision, 7);
    assert.equal(deltaMerged.revision, 10);
    assert.deepEqual(deltaMerged.tile, { x: 11, y: 12 });
    assert.equal(deltaMerged.timeOfDay, 610);
    assert.equal(deltaMerged.soilTiles?.length, 1, "reused spatial rows from full base rev 7 must survive delta merge");
    assert.equal(deltaMerged.currentTool, undefined, "null/omitted tool in delta must not retain stale base value");
    assert.equal(deltaMerged.activeExecution, undefined, "null/omitted execution in delta must clear completed action");
    assert.deepEqual(factSnapshots, [7, 10], "fact listeners receive standard snapshot facts after delta merge");

    // Unsolicited snapshot_delta must close the bridge fail-closed.
    const disconnected = factWithinDeadline(
      new Promise<string>((resolvePromise) => {
        client.onConnectionFact((fact) => {
          if (fact.state === "disconnected") resolvePromise(fact.reasonCode);
        });
      }),
      "unsolicited_delta_close",
    );
    peer!.write(
      frame({
        protocolVersion: 1,
        messageId: "unsolicited_delta",
        correlationId: "unsolicited_corr",
        timestampMs: Date.now(),
        scope,
        type: "snapshot_delta",
        payload: {
          revision: 11,
          spatialRevision: 7,
          location: "Farm",
          discoveryRadius: 6,
          tile: { x: 11, y: 12 },
          stamina: 268,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["till_soil", "inspect_world_map"],
          catalogRevision: 1,
          enabledActionIds: ["till_soil"],
          presentationLocale: "en-US",
          timeOfDay: 610,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
        },
      }),
    );
    assert.equal(await disconnected, "unexpected_snapshot_delta");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("a late snapshot_delta for a timed-out observe_request is dropped by name instead of closing the bridge", async () => {
  const pipeName = `gamebuddy_late_delta_${process.pid}_${Date.now()}`;
  let peer: Socket | undefined;
  let observeCalls = 0;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < length + 4) return;
        const request = JSON.parse(buffer.subarray(4, length + 4).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(length + 4);
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: "late_delta_hello",
              type: "hello_ack",
              payload: {
                sessionId: "late_delta_session",
                capabilities: ["till_soil"],
                catalogRevision: 1,
                policyIdentity: mockPolicyIdentity,
                enabledActionIds: ["till_soil"],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "till_soil",
                    familyId: "farm_soil",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        } else if (request.type === "observe_request") {
          observeCalls += 1;
          if (observeCalls === 1) {
            socket.write(
              frame({
                ...request,
                messageId: "late_delta_base_snap",
                type: "snapshot",
                payload: {
                  revision: 1,
                  location: "Farm",
                  discoveryRadius: 6,
                  tile: { x: 10, y: 12 },
                  stamina: 270,
                  exhausted: false,
                  health: 100,
                  actionable: true,
                  capabilities: ["till_soil"],
                  catalogRevision: 1,
                  enabledActionIds: ["till_soil"],
                  presentationLocale: "en-US",
                  timeOfDay: 600,
                  dayOfMonth: 1,
                  seasonIndex: 0,
                  year: 1,
                  weather: "sunny",
                  money: 500,
                },
              }),
            );
          } else {
            setTimeout(() => {
              if (socket.destroyed) return;
              socket.write(
                frame({
                  ...request,
                  messageId: "late_delta_delayed",
                  type: "snapshot_delta",
                  payload: {
                    revision: 2,
                    spatialRevision: 1,
                    location: "Farm",
                    discoveryRadius: 6,
                    tile: { x: 10, y: 12 },
                    stamina: 269,
                    exhausted: false,
                    health: 100,
                    actionable: true,
                    capabilities: ["till_soil"],
                    catalogRevision: 1,
                    enabledActionIds: ["till_soil"],
                    presentationLocale: "en-US",
                    timeOfDay: 610,
                    dayOfMonth: 1,
                    seasonIndex: 0,
                    year: 1,
                    weather: "sunny",
                    money: 500,
                  },
                }),
              );
            }, LATE_REPLY_AFTER_DEADLINE_MS).unref();
          }
        }
      }
    });
  });
  await factWithinDeadline(
    new Promise<void>((resolvePromise, reject) =>
      server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
    ),
    "late_delta_listen",
  );
  try {
    const client = await LocalStardewBridgeClient.connect(scope, pipeName, token, testAdapter);
    const connectionFacts: string[] = [];
    const diagnostics: string[] = [];
    client.onConnectionFact((fact) => connectionFacts.push(`${fact.state}:${fact.reasonCode}`));
    client.onDiagnostic((diagnostic) => diagnostics.push(diagnostic.reasonCode));

    await client.observe(OBSERVATION_LOOK.light, "launcher");
    await assert.rejects(client.observe(OBSERVATION_LOOK.light, "launcher"), /bridge_response_timeout/u);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, LATE_REPLY_SETTLE_MS));
    assert.deepEqual(connectionFacts, [], "a late snapshot_delta after timeout must not close the bridge");
    assert.equal(client.state.connected, true);
    assert.ok(
      diagnostics.includes("bridge_late_reply_dropped:snapshot_delta"),
      `expected late snapshot_delta diagnostic, got: ${diagnostics.join(",")}`,
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});
