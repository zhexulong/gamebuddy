import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  createGameRuntimeBindingFromReceiptBackedLaunch,
  type GameRuntimeBinding,
} from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.js";
import {
  type GameRuntimeBindingExecution,
  reserveGameRuntimeMaterialization,
  withConsumedBindingExecution,
} from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.internal.js";
import { createHostGameRuntimeMaterializer } from "./continuity-semantic-game-runtime-materializer.js";
import { createGameNoteSaveScope } from "./game-note-save-scope.js";
import { observeMaterializedProductionRuntimeForTest } from "./continuity-semantic-game-runtime-materializer.test-support.js";
import { loadHostDeploymentManifest } from "../../../deployment-manifest.js";
import { canonicalTestRoot } from "../../../test-support/canonical-test-root.test-support.js";
import type { IntegrationLaunchHandle } from "../../../integration-launcher.js";
import {
  createStardewIntegrationLaunchHandleFromAuthenticatedBridge,
  STARDEW_INTEGRATION_LAUNCHER,
} from "../stardew-integration-launcher.js";
import { LocalStardewBridgeClient } from "../../../games/stardew/local-stardew-bridge.js";
import type { BridgeMessage, Scope } from "../../../games/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "../../../games/stardew/stardew-game-integration-adapter.js";

const token = "farmhand_bridge_token_0123456789";
const generation = "ai-generation-live-note-scope";
const continuityId = "continuity_live_note_scope";

function frame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

const DEFAULT_REGISTRATIONS = Object.freeze([
  {
    actionId: "move_to_tile",
    familyId: "movement_navigation",
    identityVersion: 1,
    lifecycle: "published",
    kind: "execution",
  },
]);

async function withHelloAck<T>(sequence: number, operation: (pipeName: string) => Promise<T>): Promise<T> {
  const capabilities = ["move_to_tile"];
  const pipeName = `gamebuddy_live_note_scope_${process.pid}_${Date.now()}_${sequence}`;
  let peer: Socket | undefined;
  const server = createServer((socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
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
              messageId: "mod_hello_live_note_scope",
              type: "hello_ack",
              payload: {
                sessionId: "session_live_note_scope",
                capabilities,
                catalogRevision: 1,
                policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
                enabledActionIds: capabilities,
                presentationLocale: "en-US",
                registrations: DEFAULT_REGISTRATIONS,
                runtimeRole: "farmhand_client",
                launchGeneration: generation,
              },
            }),
          );
        } else if (request.type === "observe_request") {
          socket.write(
            frame({
              ...request,
              messageId: "mod_snapshot_live_note_scope",
              type: "snapshot",
              payload: {
                revision: 1,
                location: "Farm",
                discoveryRadius: 6,
                tile: { x: 5, y: 8 },
                stamina: 250,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities,
                catalogRevision: 1,
                enabledActionIds: capabilities,
                presentationLocale: "en-US",
                weather: "sunny",
                timeOfDay: 600,
                dayOfMonth: sequence === 1 ? 3 : 7,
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
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("pipe_listen_timeout")), 5_000);
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => {
      clearTimeout(timer);
      resolve();
    });
  });
  try {
    return await operation(pipeName);
  } finally {
    peer?.destroy();
    await closeServer(server);
  }
}

async function receiptBackedBinding(
  launch: IntegrationLaunchHandle,
  manifestPath: string,
  expectedWorld: Readonly<{ saveId: string; worldId: string }>,
): Promise<GameRuntimeBinding> {
  return createGameRuntimeBindingFromReceiptBackedLaunch(
    Object.freeze({
      manifest: await loadHostDeploymentManifest(manifestPath),
      launcher: STARDEW_INTEGRATION_LAUNCHER,
      launch,
      expectedWorld: Object.freeze({ saveId: expectedWorld.saveId, worldId: expectedWorld.worldId }),
    }),
  );
}

function enterPermit(execution: GameRuntimeBindingExecution, sequence: number) {
  return Object.freeze({
    principal: execution.principal,
    operationId: "operation_live_note_scope",
    requestId: "request_live_note_scope",
    kind: "enter" as const,
    gameSessionId: `game_session_live_note_scope_${sequence}`,
    world: execution.world,
    bindingDigest: execution.bindingFacts.bindingDigest,
    owner: execution.bindingFacts.owner,
    deadlineAtMs: Date.now() + 30_000,
    expected: Object.freeze({ partitionRevision: 1, gameRevision: 0, leaseRevision: 0, fenceEpoch: 1 }),
    payloadDigest: "a".repeat(64),
    fenceToken: "fence_live_note_scope",
    prepared: Object.freeze({ partitionRevision: 2, gameRevision: 0, leaseRevision: 1, fenceEpoch: 2 }),
  });
}

function saveScope(saveId: string, worldId: string): Scope {
  return Object.freeze({
    integrationId: "stardew",
    saveId,
    worldId,
    playerId: "farmhand_live_note_scope",
    companionId: "companion_live_note_scope",
  });
}

async function writeRuntimeRootManifest(root: string): Promise<string> {
  const runtimeRoot = join(root, "runtime");
  await mkdir(runtimeRoot, { recursive: true });
  const manifestPath = join(root, "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({
        continuityId,
        companionId: "companion_live_note_scope",
        playerId: "player_live_note_scope",
      }),
      bootstrapOperationId: "bootstrap_live_note_scope",
      authorityGeneration: 1,
    }),
  );
  return manifestPath;
}

async function mountAndWriteLiveNote(input: {
  manifestPath: string;
  sequence: number;
  saveId: string;
  worldId: string;
  content: string;
}): Promise<{
  saveId: string | null;
  writtenAtTotalDays: number | null;
  toolResult: string;
  readText: string;
}> {
  const scope = saveScope(input.saveId, input.worldId);
  return await withHelloAck(input.sequence, async (pipeName) => {
    const client = await LocalStardewBridgeClient.connectFarmhand(
      scope,
      pipeName,
      token,
      generation,
      Date.now() + 5_000,
      STARDEW_GAME_INTEGRATION_ADAPTER,
    );
    const launch = await createStardewIntegrationLaunchHandleFromAuthenticatedBridge(
      client,
      Object.freeze({
        playerId: "player_live_note_scope",
        companionId: scope.companionId,
        continuityId,
        saveId: scope.saveId,
        worldId: scope.worldId,
      }),
      { module: STARDEW_GAME_INTEGRATION_ADAPTER },
    );
    const binding = await receiptBackedBinding(launch, input.manifestPath, {
      saveId: input.saveId,
      worldId: input.worldId,
    });
    let materialized:
      | Awaited<ReturnType<ReturnType<typeof createHostGameRuntimeMaterializer>["materializeEnter"]>>
      | undefined;
    try {
      materialized = await binding.executeWithBinding((bindingToken) =>
        withConsumedBindingExecution(bindingToken, (execution) =>
          createHostGameRuntimeMaterializer().materializeEnter(
            reserveGameRuntimeMaterialization(execution),
            enterPermit(execution, input.sequence),
          ),
        ),
      );
      const runtime = observeMaterializedProductionRuntimeForTest(materialized);
      const ctxNote = runtime.session.agent.state.tools.find((tool) => tool.name === "ctx_note");
      assert.ok(ctxNote !== undefined, "ctx_note is mounted on the live Game surface");
      const result = await ctxNote.execute(
        "ctx-note-live-turn",
        { action: "write", content: input.content, note_ids: [] },
        new AbortController().signal,
      );
      const toolResult = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      assert.notEqual(result.isError, true, `live ctx_note write failed: ${toolResult}`);
      const readResult = await ctxNote.execute(
        "ctx-note-live-read",
        { action: "read", note_ids: [] },
        new AbortController().signal,
      );
      const readText = readResult.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      assert.notEqual(readResult.isError, true, `live ctx_note read failed: ${readText}`);
      const databasePath = join(runtime.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db");
      const db = new DatabaseSync(databasePath);
      try {
        const row = db
          .prepare("SELECT save_id, written_at_total_days FROM notes WHERE content = ?")
          .get(input.content) as { save_id: string | null; written_at_total_days: number | null } | undefined;
        assert.ok(row !== undefined, `ctx_note did not persist a note row for: ${toolResult}`);
        return {
          saveId: row.save_id,
          writtenAtTotalDays: row.written_at_total_days,
          toolResult,
          readText,
        };
      } finally {
        db.close();
      }
    } finally {
      await materialized?.close();
      await binding.close();
    }
  });
}

test("Game note save scopes serialize process env, track day facts, and restore on out-of-order disposal", () => {
  const previousSaveId = process.env.GAMEBUDDY_SAVE_ID;
  const previousTotalDays = process.env.GAMEBUDDY_TOTAL_DAYS;
  delete process.env.GAMEBUDDY_SAVE_ID;
  delete process.env.GAMEBUDDY_TOTAL_DAYS;
  try {
    const first = createGameNoteSaveScope({ saveId: "save_scope_a", totalDays: 2 });
    const releaseFirst = first.activate();
    assert.equal(process.env.GAMEBUDDY_SAVE_ID, "save_scope_a");
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, "2");
    first.observeFact({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_started_scope_a",
      sourceEventId: "day_started_scope_a",
      correlationId: "day_started_scope_a",
      revision: 2,
      occurredAtMs: 2,
      semanticKind: "day_started",
      payload: { day: 9 },
    } as never);
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, "9");

    const second = createGameNoteSaveScope({ saveId: "save_scope_b", totalDays: 4 });
    const releaseSecond = second.activate();
    assert.equal(process.env.GAMEBUDDY_SAVE_ID, "save_scope_b");
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, "4");
    first.setTotalDays(10);
    assert.equal(process.env.GAMEBUDDY_SAVE_ID, "save_scope_b");
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, "4");

    releaseFirst();
    assert.equal(process.env.GAMEBUDDY_SAVE_ID, "save_scope_b");
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, "4");
    releaseSecond();
    assert.equal(process.env.GAMEBUDDY_SAVE_ID, undefined);
    assert.equal(process.env.GAMEBUDDY_TOTAL_DAYS, undefined);
  } finally {
    if (previousSaveId === undefined) delete process.env.GAMEBUDDY_SAVE_ID;
    else process.env.GAMEBUDDY_SAVE_ID = previousSaveId;
    if (previousTotalDays === undefined) delete process.env.GAMEBUDDY_TOTAL_DAYS;
    else process.env.GAMEBUDDY_TOTAL_DAYS = previousTotalDays;
  }
});

test("a live Game turn's ctx_note write carries the active saveId and totalDays, and switching saves does not leak", async () => {
  const root = await canonicalTestRoot("gb-live-note-save-scope-");
  try {
    const manifestPath = await writeRuntimeRootManifest(root);
    const first = await mountAndWriteLiveNote({
      manifestPath,
      sequence: 1,
      saveId: "save_live_a",
      worldId: "world_live_a",
      content: "save-a-live-note",
    });
    assert.equal(first.saveId, "save_live_a");
    assert.equal(first.writtenAtTotalDays, 3);
    const second = await mountAndWriteLiveNote({
      manifestPath,
      sequence: 2,
      saveId: "save_live_b",
      worldId: "world_live_b",
      content: "save-b-live-note",
    });
    assert.equal(second.saveId, "save_live_b");
    assert.equal(second.writtenAtTotalDays, 7);
    assert.match(first.readText, /save-a-live-note/u);
    assert.doesNotMatch(first.readText, /save-b-live-note/u);
    assert.match(second.readText, /save-b-live-note/u);
    assert.doesNotMatch(second.readText, /save-a-live-note/u);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
