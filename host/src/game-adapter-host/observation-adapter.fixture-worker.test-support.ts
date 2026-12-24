import { createInterface } from "node:readline";

import {
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_OBSERVATION_KINDS,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_VERSION,
  FAKE_ADAPTER_WORLD_ID,
  PROBE_OBSERVATION_KIND,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import {
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
} from "../game-adapter-contract/contract.js";

const mode = process.argv[2] ?? "observation";

function write(frame: unknown): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

if (mode === "early_exit") process.exit(7);

const helloRequestId = "evt_hello_1";
const claimRequestId = "evt_claim_1";

if (mode !== "silent") {
  write({
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "hello",
    requestId: helloRequestId,
    payload: {
      adapterId: mode === "wrong_adapter" ? "other_adapter" : FAKE_ADAPTER_ID,
      adapterVersion: FAKE_ADAPTER_VERSION,
      protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
      capabilities:
        mode === "capability_missing"
          ? { observation: 1 }
          : mode === "session_only"
            ? { session: 1 }
            : FAKE_ADAPTER_CAPABILITIES,
      observationKinds: mode === "session_only" ? [] : FAKE_ADAPTER_OBSERVATION_KINDS,
    },
  });
}

function observation(sessionId: string, seq: number, cells: readonly unknown[]): void {
  write({
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "observation",
    requestId: `evt_observation_${String(seq)}`,
    sessionId,
    seq,
    payload: {
      kind: PROBE_OBSERVATION_KIND,
      worldRevision: 10,
      observedAt: "2026-12-20T00:00:00Z",
      data: { cells },
      rendered: "world event: event-a",
    },
  });
}

function emitAfterBind(sessionId: string): void {
  if (mode === "bad_json") {
    process.stdout.write("{not-json\n");
    return;
  }
  if (mode === "oversized") {
    process.stdout.write(`${"x".repeat(GAME_ADAPTER_MAX_FRAME_BYTES + 1)}\n`);
    return;
  }
  if (mode === "wrong_direction") {
    write({
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "session.bind",
      requestId: "host_wrong_direction",
      replyTo: claimRequestId,
      payload: { sessionId },
    });
    return;
  }
  if (mode === "error_frame") {
    write({
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "error",
      requestId: "evt_error_1",
      replyTo: "host_1",
      payload: { code: "fixture_refused", detail: "fixture refused" },
    });
    return;
  }
  if (mode === "invalid_data") {
    observation(sessionId, 1, [7]);
    return;
  }
  if (mode === "duplicate_seq") {
    observation(sessionId, 1, ["event-a"]);
    observation(sessionId, 1, ["event-b"]);
    return;
  }
  if (mode === "observation") {
    observation(sessionId, 1, ["event-a"]);
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let frame: Record<string, unknown>;
  try {
    frame = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const replyTo = frame.replyTo;
  const payload = frame.payload as Record<string, unknown> | undefined;
  if (frame.type === "welcome" && replyTo === helloRequestId) {
    write({
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "session.claim",
      requestId: claimRequestId,
      payload: {
        integrationId: FAKE_ADAPTER_ID,
        saveId: mode === "bad_claim" ? "wrong_save" : FAKE_ADAPTER_SAVE_ID,
        worldId: FAKE_ADAPTER_WORLD_ID,
        playerId: FAKE_ADAPTER_PLAYER_ID,
        gameVersion: "1.6.15",
        modVersion: "1.0.0",
      },
    });
    return;
  }
  if (frame.type === "session.bind" && replyTo === claimRequestId && payload !== undefined) {
    const sessionId = payload.sessionId;
    if (typeof sessionId !== "string") return;
    emitAfterBind(sessionId);
  }
});
process.stdin.resume();
