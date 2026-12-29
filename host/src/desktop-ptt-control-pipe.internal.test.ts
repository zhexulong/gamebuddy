import assert from "node:assert/strict";
import { connect, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  createDesktopPttControlArbiter,
  createDesktopPttControlPipePath,
  encodePttControlFrame,
  MAX_PTT_FRAME_BYTES,
  parsePttControlFrame,
  PTT_CONTROL_FRAME_SCHEMA,
  PTT_CONTROL_PROTOCOL_VERSION,
  PTT_TYPING_COOLDOWN_MS,
  startDesktopPttControlPipeServer,
  type DesktopPttControlArbiterOutcome,
  type DesktopPttControlFrameHandler,
  type PttControlFrame,
  type PttFrameRejection,
} from "./desktop-ptt-control-pipe.internal.js";

const START_1500 =
  '{"schema":"gamebuddy-desktop-ptt-control/v1","protocolVersion":1,"type":"ptt_start","triggeredAtMs":1500}\n';
const STOP_1650 =
  '{"schema":"gamebuddy-desktop-ptt-control/v1","protocolVersion":1,"type":"ptt_stop","triggeredAtMs":1650}\n';
const TYPING_TRUE_1700 =
  '{"schema":"gamebuddy-desktop-ptt-control/v1","protocolVersion":1,"type":"typing_state","webEditingFocused":true,"heartbeatAtMs":1700}\n';
const TYPING_FALSE_1800 =
  '{"schema":"gamebuddy-desktop-ptt-control/v1","protocolVersion":1,"type":"typing_state","webEditingFocused":false,"heartbeatAtMs":1800}\n';

function requireWindowsNamedPipe(t: TestContext): boolean {
  if (process.platform === "win32") return true;
  t.skip(
    "the real Windows named pipe control surface cannot be constructed on a POSIX host; CI's windows-latest `pnpm test` job is where it runs.",
  );
  return false;
}

function startFrame(triggeredAtMs: number): PttControlFrame {
  return Object.freeze({
    schema: PTT_CONTROL_FRAME_SCHEMA,
    protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
    type: "ptt_start",
    triggeredAtMs,
  });
}

function stopFrame(triggeredAtMs: number): PttControlFrame {
  return Object.freeze({
    schema: PTT_CONTROL_FRAME_SCHEMA,
    protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
    type: "ptt_stop",
    triggeredAtMs,
  });
}

function typingFrame(webEditingFocused: boolean, heartbeatAtMs: number): PttControlFrame {
  return Object.freeze({
    schema: PTT_CONTROL_FRAME_SCHEMA,
    protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
    type: "typing_state",
    webEditingFocused,
    heartbeatAtMs,
  });
}

function rejectionOf(raw: Buffer | string): PttFrameRejection {
  const parsed = parsePttControlFrame(raw);
  if (parsed.ok) assert.fail("frame must be rejected");
  return parsed.reason;
}

function outcomeReason(outcome: DesktopPttControlArbiterOutcome): string {
  if (outcome.accepted) assert.fail("outcome must be rejected");
  return outcome.reason;
}

function pttFrameText(
  type: string,
  tail: string,
  options: Readonly<{ schema?: string; protocolVersion?: string }> = {},
): string {
  const schema = options.schema ?? `"${PTT_CONTROL_FRAME_SCHEMA}"`;
  const protocolVersion = options.protocolVersion ?? "1";
  return `{"schema":${schema},"protocolVersion":${protocolVersion},"type":"${type}"${tail}}\n`;
}

async function openPipeClient(pipePath: string): Promise<Socket> {
  return await new Promise<Socket>((resolveClient, rejectClient) => {
    const socket = connect(pipePath);
    const timer = setTimeout(() => {
      socket.destroy();
      rejectClient(new Error("ptt_pipe_connect_timeout"));
    }, 5_000);
    const onError = (error: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      rejectClient(error);
    };
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.on("error", () => undefined);
      resolveClient(socket);
    });
    socket.once("error", onError);
  });
}

async function waitUntil(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("ptt_wait_timeout");
    await delay(5);
  }
}

async function waitForClose(socket: Socket, timeoutMs = 5_000): Promise<void> {
  if (socket.destroyed) return;
  await new Promise<void>((resolveClose, rejectClose) => {
    const timer = setTimeout(() => rejectClose(new Error("ptt_pipe_close_timeout")), timeoutMs);
    socket.once("close", () => {
      clearTimeout(timer);
      resolveClose();
    });
  });
}

test("ptt control frames round trip all three exact wire frames byte for byte", () => {
  assert.equal(PTT_CONTROL_FRAME_SCHEMA, "gamebuddy-desktop-ptt-control/v1");
  assert.equal(MAX_PTT_FRAME_BYTES, 1_024);
  assert.equal(PTT_TYPING_COOLDOWN_MS, 400);
  const cases: Array<[PttControlFrame, string]> = [
    [startFrame(1500), START_1500],
    [stopFrame(1650), STOP_1650],
    [typingFrame(true, 1700), TYPING_TRUE_1700],
    [typingFrame(false, 1800), TYPING_FALSE_1800],
  ];
  for (const [frame, wire] of cases) {
    assert.equal(encodePttControlFrame(frame).equals(Buffer.from(wire, "utf8")), true);
    const fromBuffer = parsePttControlFrame(Buffer.from(wire, "utf8"));
    assert.equal(fromBuffer.ok, true);
    if (fromBuffer.ok) assert.deepEqual(fromBuffer.frame, frame);
    const fromString = parsePttControlFrame(wire);
    assert.equal(fromString.ok, true);
    if (fromString.ok) assert.deepEqual(fromString.frame, frame);
  }
});

test("ptt decoder rejects renewal schema, key drift, duplicates and malformed wire framing", () => {
  assert.equal(
    rejectionOf(
      '{"schema":"gamebuddy-desktop-bootstrap-renewal/v1","protocolVersion":1,"requestId":"renew-0123456789abcdef"}\n',
    ),
    "schema_mismatch",
  );
  assert.equal(
    rejectionOf('{"schema":1,"protocolVersion":1,"type":"ptt_start","triggeredAtMs":1500}\n'),
    "schema_mismatch",
  );
  const extra = START_1500.replace("}", ',"unknown":true}');
  assert.equal(rejectionOf(extra), "wrong_shape");
  const reordered = START_1500.replace(
    '"protocolVersion":1,"type":"ptt_start"',
    '"type":"ptt_start","protocolVersion":1',
  );
  assert.equal(rejectionOf(reordered), "wrong_shape");
  const duplicateSchema =
    '{"schema":"gamebuddy-desktop-ptt-control/v1","schema":"gamebuddy-desktop-ptt-control/v1","protocolVersion":1,"type":"ptt_start","triggeredAtMs":1500}\n';
  assert.equal(rejectionOf(duplicateSchema), "wrong_shape");
  const duplicateTriggered = START_1500.replace('"triggeredAtMs":1500}', '"triggeredAtMs":1500,"triggeredAtMs":1500}');
  assert.equal(rejectionOf(duplicateTriggered), "wrong_shape");
  const duplicateType = START_1500.replace('"type":"ptt_start",', '"type":"ptt_start","type":"ptt_start",');
  assert.equal(rejectionOf(duplicateType), "wrong_shape");
  const reorderedTyping = TYPING_TRUE_1700.replace(
    '"webEditingFocused":true,"heartbeatAtMs":1700',
    '"heartbeatAtMs":1700,"webEditingFocused":true',
  );
  assert.equal(rejectionOf(reorderedTyping), "wrong_shape");
  assert.equal(rejectionOf(TYPING_TRUE_1700.replace("true", 'true,"extra":1')), "wrong_shape");
  assert.equal(rejectionOf(TYPING_TRUE_1700.replace("true", "1")), "field_invalid");
  assert.equal(rejectionOf(TYPING_TRUE_1700.replace("1700", "-1")), "field_invalid");

  const crlf = START_1500.replace("\n", "\r\n");
  assert.equal(rejectionOf(crlf), "control_character");
  const nul = Buffer.from(START_1500, "utf8");
  nul[1] = 0;
  assert.equal(rejectionOf(nul), "control_character");
  const embeddedLf = Buffer.from(START_1500, "utf8");
  embeddedLf[1] = 10;
  assert.equal(rejectionOf(embeddedLf), "embedded_lf");
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(START_1500, "utf8")]);
  assert.equal(rejectionOf(bom), "bom");
  assert.equal(rejectionOf(Buffer.from([0xff, 0xfe, 0x0a])), "invalid_utf8");
  assert.equal(rejectionOf(START_1500.slice(0, -1)), "missing_terminator");
  assert.equal(rejectionOf("not json\n"), "invalid_json");
  assert.equal(rejectionOf('{"schema":\n'), "invalid_json");
  assert.equal(rejectionOf(`${START_1500.slice(0, -1)} trailing\n`), "invalid_json");
  assert.equal(rejectionOf("[]\n"), "wrong_shape");
  assert.equal(rejectionOf('["x"]\n'), "wrong_shape");
  assert.equal(rejectionOf("{}\n"), "wrong_shape");
  assert.equal(rejectionOf(Buffer.from("\n")), "frame_size");
  assert.equal(rejectionOf(""), "frame_size");
  const oversized = Buffer.alloc(MAX_PTT_FRAME_BYTES + 1, 0x20);
  oversized[oversized.length - 1] = 10;
  assert.equal(rejectionOf(oversized), "frame_size");
  const base = START_1500.slice(0, -1);
  const exactBoundary = Buffer.from(
    `${base}${" ".repeat(MAX_PTT_FRAME_BYTES - Buffer.byteLength(base) - 1)}\n`,
    "utf8",
  );
  assert.equal(exactBoundary.length, MAX_PTT_FRAME_BYTES);
  const boundaryParsed = parsePttControlFrame(exactBoundary);
  assert.equal(boundaryParsed.ok, true);
  if (boundaryParsed.ok) assert.deepEqual(boundaryParsed.frame, startFrame(1500));
  const overBoundary = Buffer.from(`${base}${" ".repeat(MAX_PTT_FRAME_BYTES - Buffer.byteLength(base))}\n`, "utf8");
  assert.equal(rejectionOf(overBoundary), "frame_size");
});

test("ptt decoder validates protocol version, frame type and u64 timestamp fields", () => {
  for (const version of ["2", "-1", "1.0", "1e0", '"1"', "null", "true", "18446744073709551616"]) {
    assert.equal(
      rejectionOf(pttFrameText("ptt_start", ',"triggeredAtMs":1500', { protocolVersion: version })),
      "protocol_version_unsupported",
    );
  }
  assert.equal(rejectionOf(START_1500.replace('"type":"ptt_start"', '"type":"ptt_resume"')), "frame_type_unsupported");
  assert.equal(rejectionOf(START_1500.replace('"type":"ptt_start"', '"type":1')), "wrong_shape");
  assert.equal(rejectionOf(pttFrameText("ptt_start", "")), "wrong_shape");
  assert.equal(rejectionOf(pttFrameText("typing_state", ',"webEditingFocused":true')), "wrong_shape");
  for (const timestamp of ["-1", "-0", "1.5", "1e3", '"1500"', "true", "null", "{}", "[]", "18446744073709551616"]) {
    assert.equal(rejectionOf(pttFrameText("ptt_start", `,"triggeredAtMs":${timestamp}`)), "field_invalid", timestamp);
    assert.equal(rejectionOf(pttFrameText("ptt_stop", `,"triggeredAtMs":${timestamp}`)), "field_invalid", timestamp);
    assert.equal(
      rejectionOf(pttFrameText("typing_state", `,"webEditingFocused":false,"heartbeatAtMs":${timestamp}`)),
      "field_invalid",
      timestamp,
    );
  }
  const maxU64 = parsePttControlFrame(pttFrameText("ptt_start", ',"triggeredAtMs":18446744073709551615'));
  assert.equal(maxU64.ok, true);
  const zero = parsePttControlFrame(pttFrameText("ptt_stop", ',"triggeredAtMs":0'));
  assert.equal(zero.ok, true);
  if (zero.ok) assert.deepEqual(zero.frame, stopFrame(0));
  const escaped = parsePttControlFrame(
    '{"\\u0073chema":"gamebuddy-desktop-ptt-control\\/v1","protocolVersion":1,"type":"ptt_start","triggeredAtMs":1500}\n',
  );
  assert.equal(escaped.ok, true);
  if (escaped.ok) assert.deepEqual(escaped.frame, startFrame(1500));
  assert.equal(parsePttControlFrame(`  ${START_1500.slice(0, -1)}\t\n`).ok, true);
});

test("ptt arbiter rejects overlapping starts and tolerates idle stops", async () => {
  const started: number[] = [];
  const stopped: number[] = [];
  let nowMs = 10_000;
  const arbiter = createDesktopPttControlArbiter({
    onStart: (event) => {
      started.push(event.triggeredAtMs);
    },
    onStop: (event) => {
      stopped.push(event.triggeredAtMs);
    },
    now: () => nowMs,
  });
  const idleStop = await arbiter.handleFrame(stopFrame(900));
  assert.equal(idleStop.accepted, false);
  assert.equal(idleStop.type, "ptt_stop");
  assert.equal(outcomeReason(idleStop), "ignored_not_active");
  assert.deepEqual(stopped, []);
  const first = await arbiter.handleFrame(startFrame(100));
  assert.equal(first.accepted, true);
  assert.equal(first.type, "ptt_start");
  assert.equal(arbiter.state().active, true);
  const overlap = await arbiter.handleFrame(startFrame(150));
  assert.equal(overlap.accepted, false);
  assert.equal(overlap.type, "ptt_start");
  assert.equal(outcomeReason(overlap), "ptt_already_active");
  assert.deepEqual(started, [100]);
  const stoppedOutcome = await arbiter.handleFrame(stopFrame(200));
  assert.equal(stoppedOutcome.accepted, true);
  assert.equal(stoppedOutcome.type, "ptt_stop");
  assert.equal(arbiter.state().active, false);
  const secondStop = await arbiter.handleFrame(stopFrame(250));
  assert.equal(secondStop.accepted, false);
  assert.equal(outcomeReason(secondStop), "ignored_not_active");
  assert.deepEqual(started, [100]);
  assert.deepEqual(stopped, [200]);
  nowMs = 20_000;
  const restarted = await arbiter.handleFrame(startFrame(300));
  assert.equal(restarted.accepted, true);
  assert.deepEqual(started, [100, 300]);
});

test("ptt arbiter suppresses editing and typing cooldown and fails open after a stale heartbeat", async () => {
  const started: number[] = [];
  const typing: Array<Readonly<{ webEditingFocused: boolean; heartbeatAtMs: number }>> = [];
  let nowMs = 1_000;
  const arbiter = createDesktopPttControlArbiter({
    onStart: (event) => {
      started.push(event.triggeredAtMs);
    },
    onTypingState: (event) => {
      typing.push(event);
    },
    now: () => nowMs,
  });
  const initial = await arbiter.handleFrame(startFrame(900));
  assert.equal(initial.accepted, true);
  await arbiter.handleFrame(stopFrame(950));
  assert.deepEqual(started, [900]);

  const focusOutcome = await arbiter.handleFrame(typingFrame(true, 1_000));
  assert.equal(focusOutcome.accepted, true);
  assert.deepEqual(typing, [{ webEditingFocused: true, heartbeatAtMs: 1_000 }]);
  assert.deepEqual(arbiter.state(), { active: false, webEditingFocused: true, lastHeartbeatAtMs: 1_000 });
  nowMs = 1_000;
  assert.equal(outcomeReason(await arbiter.handleFrame(startFrame(1_000))), "suppressed_web_editing");
  nowMs = 1_399;
  assert.equal(outcomeReason(await arbiter.handleFrame(startFrame(1_399))), "suppressed_web_editing");
  assert.deepEqual(started, [900]);
  nowMs = 1_400;
  const failOpen = await arbiter.handleFrame(startFrame(1_400));
  assert.equal(failOpen.accepted, true, "stale heartbeat must fail open for global game PTT");
  assert.deepEqual(started, [900, 1_400]);
  await arbiter.handleFrame(stopFrame(1_450));

  nowMs = 2_000;
  await arbiter.handleFrame(typingFrame(false, 2_000));
  nowMs = 2_399;
  assert.equal(outcomeReason(await arbiter.handleFrame(startFrame(2_399))), "suppressed_typing_cooldown");
  nowMs = 2_400;
  const cooldownExpired = await arbiter.handleFrame(startFrame(2_400));
  assert.equal(cooldownExpired.accepted, true);
  assert.deepEqual(started, [900, 1_400, 2_400]);
  assert.deepEqual(typing, [
    { webEditingFocused: true, heartbeatAtMs: 1_000 },
    { webEditingFocused: false, heartbeatAtMs: 2_000 },
  ]);
});

test("ptt arbiter serializes concurrent overlapping starts behind one async callback queue", async () => {
  const started: number[] = [];
  let releaseFirst: (() => void) | undefined;
  const firstGate = new Promise<void>((resolveGate) => {
    releaseFirst = resolveGate;
  });
  const arbiter = createDesktopPttControlArbiter({
    onStart: async (event) => {
      started.push(event.triggeredAtMs);
      if (event.triggeredAtMs === 1) await firstGate;
    },
    now: () => 0,
  });
  const firstPromise = arbiter.handleFrame(startFrame(1));
  const secondPromise = arbiter.handleFrame(startFrame(2));
  await delay(10);
  assert.deepEqual(started, [1]);
  assert.equal(arbiter.state().active, true);
  assert.equal(typeof releaseFirst, "function");
  releaseFirst?.();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);
  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.equal(outcomeReason(second), "ptt_already_active");
  assert.deepEqual(started, [1]);
});

test("real Windows named pipe round trip drives start, overlap, stop, typing_state and closes cleanly", async (t) => {
  if (!requireWindowsNamedPipe(t)) return;
  const started: number[] = [];
  const stopped: number[] = [];
  const typing: Array<Readonly<{ webEditingFocused: boolean; heartbeatAtMs: number }>> = [];
  const outcomes: DesktopPttControlArbiterOutcome[] = [];
  const inner = createDesktopPttControlArbiter({
    onStart: (event) => {
      started.push(event.triggeredAtMs);
    },
    onStop: (event) => {
      stopped.push(event.triggeredAtMs);
    },
    onTypingState: (event) => {
      typing.push(event);
    },
    now: () => 2_000,
  });
  const arbiter: DesktopPttControlFrameHandler = {
    handleFrame: async (frame) => {
      const outcome = await inner.handleFrame(frame);
      outcomes.push(outcome);
      return outcome;
    },
  };
  const handle = await startDesktopPttControlPipeServer({ arbiter, idleTimeoutMs: 5_000, frameTimeoutMs: 5_000 });
  try {
    assert.match(handle.pipePath, /^\\\\\.\\pipe\\gamebuddy-ptt-[a-f0-9]{16,64}$/u);
    assert.equal(handle.pipePath.startsWith("\\\\.\\pipe\\gamebuddy-ptt-"), true);
    const client = await openPipeClient(handle.pipePath);
    const first = encodePttControlFrame(startFrame(1500));
    const overlapping = encodePttControlFrame(startFrame(1600));
    const stop = encodePttControlFrame(stopFrame(1700));
    const typingState = encodePttControlFrame(typingFrame(false, 1800));
    client.write(first.subarray(0, 10));
    await delay(5);
    client.write(Buffer.concat([first.subarray(10), overlapping, stop, typingState]));
    await waitUntil(() => outcomes.length === 4);
    assert.deepEqual(started, [1500]);
    assert.deepEqual(stopped, [1700]);
    assert.deepEqual(typing, [{ webEditingFocused: false, heartbeatAtMs: 1800 }]);
    assert.equal(outcomes[0]?.accepted, true);
    assert.equal(outcomes[1]?.accepted, false);
    assert.equal(outcomeReason(outcomes[1]!), "ptt_already_active");
    assert.equal(outcomes[2]?.accepted, true);
    assert.equal(outcomes[3]?.accepted, true);
    client.end();
    await waitForClose(client);
    const idle = await openPipeClient(handle.pipePath);
    const idleClosed = waitForClose(idle);
    const closePromise = handle.close();
    assert.equal(handle.close(), closePromise);
    await closePromise;
    await idleClosed;
  } finally {
    await handle.close();
  }
});

test("real Windows named pipe rejects malformed frames and oversized partial frames by closing the socket", async (t) => {
  if (!requireWindowsNamedPipe(t)) return;
  const received: PttControlFrame[] = [];
  const handle = await startDesktopPttControlPipeServer({
    arbiter: {
      handleFrame: (frame) => {
        received.push(frame);
        return Object.freeze({ accepted: true as const, type: "ptt_stop" as const, triggeredAtMs: 0 });
      },
    },
    frameTimeoutMs: 5_000,
  });
  try {
    const renewalClient = await openPipeClient(handle.pipePath);
    renewalClient.write(
      '{"schema":"gamebuddy-desktop-bootstrap-renewal/v1","protocolVersion":1,"requestId":"renew-0123456789abcdef"}\n',
    );
    await waitForClose(renewalClient);
    const oversizeClient = await openPipeClient(handle.pipePath);
    oversizeClient.write(Buffer.alloc(MAX_PTT_FRAME_BYTES, 0x61));
    await waitForClose(oversizeClient);
    const validClient = await openPipeClient(handle.pipePath);
    validClient.write(encodePttControlFrame(stopFrame(0)));
    await waitUntil(() => received.length === 1);
    assert.deepEqual(received, [stopFrame(0)]);
    validClient.end();
    await waitForClose(validClient);
  } finally {
    await handle.close();
  }
});

test("ptt pipe path validates bounded hex entropy", () => {
  const first = createDesktopPttControlPipePath();
  const second = createDesktopPttControlPipePath();
  assert.match(first, /^\\\\\.\\pipe\\gamebuddy-ptt-[a-f0-9]{16,64}$/u);
  assert.notEqual(first, second);
  assert.equal(createDesktopPttControlPipePath("0123456789abcdef"), "\\\\.\\pipe\\gamebuddy-ptt-0123456789abcdef");
  assert.throws(() => createDesktopPttControlPipePath("not-hex"));
  assert.throws(() => createDesktopPttControlPipePath("ABCDEF0123456789"));
});
