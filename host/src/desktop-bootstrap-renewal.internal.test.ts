import assert from "node:assert/strict";
import { connect } from "node:net";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildDesktopHostDiscoveryRecord,
  composeDesktopBootstrapRenewalAcceptedFrame,
  composeDesktopBootstrapRenewalRefusedFrame,
  createDesktopBootstrapRenewalPipePath,
  DESKTOP_BOOTSTRAP_RENEWAL_HEARTBEAT_MS,
  DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES,
  DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES,
  DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA,
  DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA,
  DESKTOP_HOST_DISCOVERY_FILE,
  DESKTOP_HOST_DISCOVERY_KEYS,
  DESKTOP_HOST_DISCOVERY_PROTOCOL_VERSION,
  DESKTOP_HOST_DISCOVERY_SCHEMA,
  DESKTOP_HOST_DISCOVERY_TTL_MS,
  parseDesktopBootstrapRenewalLaunchOrigin,
  parseDesktopBootstrapRenewalRequestFrame,
  startDesktopBootstrapRenewal,
  verifyDesktopBootstrapRenewalCreationTime,
  type DesktopBootstrapRenewal,
  type DesktopHostDiscoveryRecordInput,
} from "./desktop-bootstrap-renewal.internal.js";

const validRequestId = "renewal-request-000000000001";
const launchUrl = "http://127.0.0.1:45231/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789";
const responseKeys = Object.freeze(["schema", "protocolVersion", "requestId", "status", "launchUrl"]);
const refusedKeys = Object.freeze(["schema", "protocolVersion", "requestId", "status", "code"]);
const forbiddenWrappedCode = /^[a-z][a-z0-9_-]{0,63}$/;

function requestFrame(
  requestId: string,
  overrides: Readonly<{ schema?: unknown; protocolVersion?: unknown }> = {},
): Buffer {
  const schema = Object.prototype.hasOwnProperty.call(overrides, "schema")
    ? overrides.schema
    : DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA;
  const protocolVersion = Object.prototype.hasOwnProperty.call(overrides, "protocolVersion")
    ? overrides.protocolVersion
    : 1;
  return Buffer.from(
    `${JSON.stringify({
      schema,
      protocolVersion,
      requestId,
    })}\n`,
    "utf8",
  );
}

function validDiscoveryInput(
  overrides: Partial<DesktopHostDiscoveryRecordInput> = {},
): DesktopHostDiscoveryRecordInput {
  return {
    root: "C:\\Users\\player\\AppData\\Local\\GameBuddy\\data",
    pid: 4242,
    creationTime: "133801234567890123",
    executablePath:
      "C:\\Users\\player\\AppData\\Local\\Programs\\GameBuddy\\generations\\g-abc-1-0123456789abcdef0123456789abcdef\\runtime\\node.exe",
    port: 51234,
    launchGeneration: "g-abc-1-0123456789abcdef0123456789abcdef",
    handoffControlPipe: "\\\\.\\pipe\\gamebuddy-renewal-0123456789abcdef0123456789abcdef",
    recordedAtUnixMs: 1_700_000_000_000,
    ...overrides,
  };
}

function exchange(pipePath: string, payload: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolveExchange, rejectExchange) => {
    const socket = connect(pipePath);
    const timer = setTimeout(() => {
      socket.destroy();
      rejectExchange(new Error(`renewal_exchange_timeout:${pipePath}`));
    }, 5_000);
    let received = Buffer.alloc(0);
    let settled = false;
    const settle = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error === undefined) resolveExchange(received);
      else rejectExchange(error);
    };
    socket.on("connect", () => {
      socket.write(payload);
    });
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.includes(10)) settle();
    });
    socket.on("end", () => settle());
    socket.on("close", () => settle());
    socket.on("error", (error) => {
      if (received.includes(10)) settle();
      else settle(error);
    });
  });
}

function parseResponse(frame: Buffer): Record<string, unknown> {
  assert.equal(frame.length <= DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES, true);
  assert.equal(frame[frame.length - 1], 10);
  assert.equal(frame.subarray(0, -1).includes(10), false);
  return JSON.parse(frame.toString("utf8").slice(0, -1)) as Record<string, unknown>;
}

async function withRenewalRoot<T>(
  name: string,
  run: (root: Readonly<{ base: string; operationalRoot: string; dataRoot: string }>) => Promise<T>,
): Promise<T> {
  const base = await mkdtemp(join(await realpath(tmpdir()), name));
  const operationalRoot = join(base, "GameBuddy", "operational");
  const dataRoot = join(base, "GameBuddy", "data");
  await mkdir(operationalRoot, { recursive: true });
  await mkdir(dataRoot, { recursive: true });
  try {
    return await run({ base, operationalRoot, dataRoot });
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function startFixture(
  root: Readonly<{ operationalRoot: string; dataRoot: string }>,
  options: Readonly<{
    issueRenewalBootstrapToken: (tokenOptions?: Readonly<{ ttlMs?: number }>) => string;
    heartbeatIntervalMs?: number;
    rateLimitMs?: number;
  }>,
): Promise<DesktopBootstrapRenewal> {
  return await startDesktopBootstrapRenewal({
    operationalRoot: root.operationalRoot,
    dataRoot: root.dataRoot,
    executablePath: process.execPath,
    launchGeneration: "g-renewal-1-0123456789abcdef0123456789abcdef",
    launchUrl,
    issueRenewalBootstrapToken: options.issueRenewalBootstrapToken,
    ...(options.heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
    ...(options.rateLimitMs === undefined ? {} : { rateLimitMs: options.rateLimitMs }),
  });
}

test("renewal pipe path uses the bounded gamebuddy-renewal prefix with crypto hex", () => {
  assert.equal(
    /^\\\\\.\\pipe\\gamebuddy-renewal-[a-f0-9]{16,64}$/u.test(createDesktopBootstrapRenewalPipePath()),
    true,
  );
  assert.equal(/^\\\\\.\\pipe\\[A-Za-z0-9._-]{1,200}$/.test(createDesktopBootstrapRenewalPipePath()), true);
  const first = createDesktopBootstrapRenewalPipePath();
  const second = createDesktopBootstrapRenewalPipePath();
  assert.notEqual(first, second);
  assert.equal(first.startsWith("\\\\.\\pipe\\gamebuddy-renewal-"), true);
  assert.equal(
    createDesktopBootstrapRenewalPipePath("0123456789abcdef"),
    "\\\\.\\pipe\\gamebuddy-renewal-0123456789abcdef",
  );
  assert.throws(() => createDesktopBootstrapRenewalPipePath("not-hex"));
});

test("host discovery record carries the exact 11 canonical keys and schema values", () => {
  const input = validDiscoveryInput();
  const raw = buildDesktopHostDiscoveryRecord(input);
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), [
    "schema",
    "owner",
    "root",
    "pid",
    "creationTime",
    "executablePath",
    "port",
    "launchGeneration",
    "protocolVersion",
    "handoffControlPipe",
    "recordedAtUnixMs",
  ]);
  assert.deepEqual([...DESKTOP_HOST_DISCOVERY_KEYS], Object.keys(parsed));
  assert.equal(DESKTOP_HOST_DISCOVERY_KEYS.length, 11);
  assert.equal(parsed.schema, DESKTOP_HOST_DISCOVERY_SCHEMA);
  assert.equal(parsed.owner, "spawned");
  assert.equal(parsed.root, input.root);
  assert.equal(parsed.pid, 4242);
  assert.equal(parsed.executablePath, input.executablePath);
  assert.equal(parsed.port, 51234);
  assert.equal(parsed.launchGeneration, input.launchGeneration);
  assert.equal(parsed.protocolVersion, DESKTOP_HOST_DISCOVERY_PROTOCOL_VERSION);
  assert.equal(parsed.handoffControlPipe, input.handoffControlPipe);
  assert.equal(parsed.recordedAtUnixMs, input.recordedAtUnixMs);
  assert.equal(raw.includes(`"creationTime":${input.creationTime},`), true);
  assert.equal(raw.includes(input.creationTime), true);
  assert.equal(raw.endsWith("\n"), true);
  assert.equal(DESKTOP_HOST_DISCOVERY_TTL_MS, 30_000);
  assert.equal(DESKTOP_BOOTSTRAP_RENEWAL_HEARTBEAT_MS < DESKTOP_HOST_DISCOVERY_TTL_MS, true);
});

test("host discovery record rejects invalid u64 creation time, paths, identifiers and pipe names", () => {
  for (const creationTime of ["0", "01", "-1", "1.5", "abc", "18446744073709551616"]) {
    assert.throws(
      () => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ creationTime })),
      /creation_time_invalid/,
    );
  }
  for (const root of ["GameBuddy\\data", "", " C:\\data", "C:\\data\u0000"]) {
    assert.throws(() => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ root })), /root_invalid/);
  }
  for (const executablePath of ["node.exe", "", "C:/Users/player/node.exe\u0000"]) {
    assert.throws(
      () => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ executablePath })),
      /executable_path_invalid/,
    );
  }
  for (const launchGeneration of ["", "bad generation", "x".repeat(129), "g.with.dot"]) {
    assert.throws(
      () => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ launchGeneration })),
      /launch_generation_invalid/,
    );
  }
  for (const handoffControlPipe of ["", "\\\\.\\pipe\\", "\\\\.\\pipe\\bad pipe", `\\\\.\\pipe\\${"x".repeat(201)}`]) {
    assert.throws(
      () => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ handoffControlPipe })),
      /handoff_control_pipe_invalid/,
    );
  }
  for (const pid of [0, -1, 1.5, 0x1_0000_0000]) {
    assert.throws(() => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ pid })), /pid_invalid/);
  }
  for (const port of [0, -1, 1.5, 65_536]) {
    assert.throws(() => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ port })), /port_invalid/);
  }
  for (const recordedAtUnixMs of [-1, 1.5, 1e20]) {
    assert.throws(
      () => buildDesktopHostDiscoveryRecord(validDiscoveryInput({ recordedAtUnixMs })),
      /recorded_at_invalid/,
    );
  }
});

test("renewal launch origin accepts only the strict loopback composed profile URL", () => {
  assert.deepEqual(parseDesktopBootstrapRenewalLaunchOrigin(launchUrl), {
    origin: "http://127.0.0.1:45231",
    port: 45231,
  });
  for (const candidate of [
    "http://127.0.0.1:80/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
    "http://127.0.0.1:0/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
    "http://127.0.0.1:65536/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
    "http://127.0.0.1:45231/#profile=other&boot=launch-bootstrap-token-0123456789",
    "http://127.0.0.1:45231/#profile=composed-reference-game&boot=short",
    "http://127.0.0.2:45231/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
    "https://127.0.0.1:45231/#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
    "http://127.0.0.1:45231/?x=1#profile=composed-reference-game&boot=launch-bootstrap-token-0123456789",
  ]) {
    assert.equal(parseDesktopBootstrapRenewalLaunchOrigin(candidate), undefined, candidate);
  }
});

test("renewal request frame parser accepts the exact frame and refuses every malformed shape", () => {
  assert.deepEqual(parseDesktopBootstrapRenewalRequestFrame(requestFrame(validRequestId)), {
    ok: true,
    requestId: validRequestId,
  });
  const oversized = Buffer.alloc(DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES + 1, 0x20);
  oversized[oversized.length - 1] = 10;
  assert.deepEqual(parseDesktopBootstrapRenewalRequestFrame(oversized), {
    ok: false,
    requestId: "",
    code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameOversize,
  });
  assert.deepEqual(
    parseDesktopBootstrapRenewalRequestFrame(Buffer.from(requestFrame(validRequestId).subarray(0, -1))),
    {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameMissingTerminator,
    },
  );
  assert.deepEqual(
    parseDesktopBootstrapRenewalRequestFrame(Buffer.concat([requestFrame(validRequestId), Buffer.from("\n")])),
    {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameEmbeddedLf,
    },
  );
  assert.deepEqual(
    parseDesktopBootstrapRenewalRequestFrame(
      Buffer.from(`${requestFrame(validRequestId).toString("utf8").slice(0, -1)}\r\n`),
    ),
    {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameControlCharacter,
    },
  );
  assert.deepEqual(
    parseDesktopBootstrapRenewalRequestFrame(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), requestFrame(validRequestId)]),
    ),
    {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameBom,
    },
  );
  assert.deepEqual(parseDesktopBootstrapRenewalRequestFrame(Buffer.from([0xff, 0xfe, 0x0a])), {
    ok: false,
    requestId: "",
    code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameInvalidUtf8,
  });
  assert.deepEqual(parseDesktopBootstrapRenewalRequestFrame(Buffer.from("not-json\n")), {
    ok: false,
    requestId: "",
    code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameInvalidJson,
  });
  const extraKey = Buffer.from(
    `${JSON.stringify({ schema: DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA, protocolVersion: 1, requestId: validRequestId, extra: 1 })}\n`,
  );
  assert.equal(parseDesktopBootstrapRenewalRequestFrame(extraKey).ok, false);
  assert.equal(
    (parseDesktopBootstrapRenewalRequestFrame(extraKey) as { code: string }).code,
    DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestShapeInvalid,
  );
  const reordered = Buffer.from(
    `${JSON.stringify({ protocolVersion: 1, schema: DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA, requestId: validRequestId })}\n`,
  );
  assert.equal(
    (parseDesktopBootstrapRenewalRequestFrame(reordered) as { code: string }).code,
    DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestShapeInvalid,
  );
  assert.equal(parseDesktopBootstrapRenewalRequestFrame(requestFrame(validRequestId, { schema: "wrong" })).ok, false);
  assert.equal(
    (parseDesktopBootstrapRenewalRequestFrame(requestFrame(validRequestId, { schema: "wrong" })) as { code: string })
      .code,
    DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.schemaMismatch,
  );
  for (const protocolVersion of [2, "1", null]) {
    const parsed = parseDesktopBootstrapRenewalRequestFrame(requestFrame(validRequestId, { protocolVersion }));
    assert.equal(parsed.ok, false);
    assert.equal((parsed as { code: string }).code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.protocolVersionUnsupported);
  }
  for (const requestId of ["short", "x".repeat(65), "bad request id 000001", "bad/request/id/000001"]) {
    const parsed = parseDesktopBootstrapRenewalRequestFrame(requestFrame(requestId));
    assert.equal(parsed.ok, false);
    assert.equal((parsed as { code: string }).code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid);
  }
  const duplicate = Buffer.from(
    `{"schema":"${DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA}","schema":"${DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA}","protocolVersion":1,"requestId":"${validRequestId}"}\n`,
  );
  assert.equal(parseDesktopBootstrapRenewalRequestFrame(duplicate).ok, false);
});

test("renewal response frames are exact ordered strict JSON with bounded refusal codes", () => {
  const token = "renewal-token-000000000000000000000001";
  const acceptedUrl = `http://127.0.0.1:45231/#profile=composed-reference-game&boot=${token}`;
  const accepted = composeDesktopBootstrapRenewalAcceptedFrame(validRequestId, acceptedUrl).toString("utf8");
  assert.equal(
    accepted,
    `{"schema":"${DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA}","protocolVersion":1,"requestId":"${validRequestId}","status":"accepted","launchUrl":"${acceptedUrl}"}\n`,
  );
  assert.deepEqual(Object.keys(JSON.parse(accepted) as Record<string, unknown>), [...responseKeys]);
  const refused = composeDesktopBootstrapRenewalRefusedFrame(
    validRequestId,
    DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid,
  ).toString("utf8");
  assert.equal(
    refused,
    `{"schema":"${DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA}","protocolVersion":1,"requestId":"${validRequestId}","status":"refused","code":"${DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid}"}\n`,
  );
  assert.deepEqual(Object.keys(JSON.parse(refused) as Record<string, unknown>), [...refusedKeys]);
  assert.equal(forbiddenWrappedCode.test(DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid), true);
  for (const code of Object.values(DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES)) {
    assert.equal(forbiddenWrappedCode.test(code), true, code);
    const fallback = parseResponse(composeDesktopBootstrapRenewalRefusedFrame(validRequestId, code));
    assert.equal(fallback.status, "refused");
    assert.equal(fallback.code, code);
  }
  const unsafeCode = parseResponse(composeDesktopBootstrapRenewalRefusedFrame(validRequestId, "Bad Code"));
  assert.equal(unsafeCode.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.refusedInvalid);
  assert.throws(() => composeDesktopBootstrapRenewalAcceptedFrame("short", acceptedUrl));
  assert.throws(() =>
    composeDesktopBootstrapRenewalAcceptedFrame(validRequestId, "http://127.0.0.1:45231/#profile=wrong&boot=x"),
  );
});

test("packaged windows native helper supplies a positive u64 process creation time", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows native helper contract");
  const creationTime = await verifyDesktopBootstrapRenewalCreationTime(process.pid);
  assert.match(creationTime, /^[1-9][0-9]{0,19}$/u);
  assert.equal(BigInt(creationTime) <= 18_446_744_073_709_551_615n, true);
});

test("real named pipe renewal round trip accepts fresh tokens with the exact discovery schema", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows named pipe renewal");
  await withRenewalRoot("gamebuddy-renewal-roundtrip-", async (root) => {
    const tokens = ["renewal-token-000000000000000000000001", "renewal-token-000000000000000000000002"];
    let issued = 0;
    const handle = await startFixture(root, {
      issueRenewalBootstrapToken: () => tokens[issued++]!,
      rateLimitMs: 0,
      heartbeatIntervalMs: 50,
    });
    try {
      assert.equal(handle.discoveryPath, join(root.operationalRoot, DESKTOP_HOST_DISCOVERY_FILE));
      assert.equal(/^\\\\\.\\pipe\\gamebuddy-renewal-[a-f0-9]{16,64}$/.test(handle.pipePath), true);
      const discoveryText = await readFile(handle.discoveryPath, "utf8");
      const discovery = JSON.parse(discoveryText) as Record<string, unknown>;
      assert.deepEqual(Object.keys(discovery), [...DESKTOP_HOST_DISCOVERY_KEYS]);
      assert.equal(discovery.schema, DESKTOP_HOST_DISCOVERY_SCHEMA);
      assert.equal(discovery.owner, "spawned");
      assert.equal(discovery.root, root.dataRoot);
      assert.equal(discovery.pid, process.pid);
      assert.equal(typeof discovery.creationTime, "number");
      assert.equal((discovery.creationTime as number) > 0, true);
      assert.equal(discovery.executablePath, process.execPath);
      assert.equal(discovery.port, 45231);
      assert.equal(discovery.launchGeneration, "g-renewal-1-0123456789abcdef0123456789abcdef");
      assert.equal(discovery.protocolVersion, 1);
      assert.equal(discovery.handoffControlPipe, handle.pipePath);
      assert.equal(typeof discovery.recordedAtUnixMs, "number");
      assert.equal(Date.now() - (discovery.recordedAtUnixMs as number) < DESKTOP_HOST_DISCOVERY_TTL_MS, true);

      const first = parseResponse(await exchange(handle.pipePath, requestFrame(validRequestId)));
      assert.deepEqual(Object.keys(first), [...responseKeys]);
      assert.equal(first.schema, DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA);
      assert.equal(first.protocolVersion, 1);
      assert.equal(first.requestId, validRequestId);
      assert.equal(first.status, "accepted");
      assert.equal(first.launchUrl, `http://127.0.0.1:45231/#profile=composed-reference-game&boot=${tokens[0]}`);
      assert.notEqual(tokens[0], "launch-bootstrap-token-0123456789");

      const secondRequestId = "renewal-request-000000000002";
      const second = parseResponse(await exchange(handle.pipePath, requestFrame(secondRequestId)));
      assert.deepEqual(Object.keys(second), [...responseKeys]);
      assert.equal(second.requestId, secondRequestId);
      assert.equal(second.status, "accepted");
      assert.equal(second.launchUrl, `http://127.0.0.1:45231/#profile=composed-reference-game&boot=${tokens[1]}`);
      assert.notEqual(tokens[1], tokens[0]);

      const refused = parseResponse(await exchange(handle.pipePath, requestFrame("short")));
      assert.deepEqual(Object.keys(refused), [...refusedKeys]);
      assert.equal(refused.status, "refused");
      assert.equal(refused.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid);
      assert.equal(refused.requestId, "short");
      assert.equal(forbiddenWrappedCode.test(refused.code as string), true);

      const trailing = parseResponse(
        await exchange(handle.pipePath, Buffer.concat([requestFrame(validRequestId), Buffer.from("extra")])),
      );
      assert.equal(trailing.status, "refused");
      assert.equal(trailing.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameTrailingData);

      const oversize = parseResponse(
        await exchange(handle.pipePath, Buffer.alloc(DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES + 1, 0x61)),
      );
      assert.equal(oversize.status, "refused");
      assert.equal(oversize.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameOversize);
    } finally {
      await handle.close();
      await handle.close();
    }
    assert.equal(existsSync(handle.discoveryPath), false);
    assert.deepEqual(await readdir(root.operationalRoot), []);
  });
});

test("real named pipe renewal refuses cleanly when token issuance throws or rate limits, and refreshes discovery", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows named pipe renewal");
  await withRenewalRoot("gamebuddy-renewal-refusal-", async (root) => {
    let shouldThrow = true;
    const token = "renewal-token-000000000000000000000001";
    const handle = await startFixture(root, {
      issueRenewalBootstrapToken: () => {
        if (shouldThrow) throw new Error("token_issuer_failed");
        return token;
      },
      rateLimitMs: 0,
      heartbeatIntervalMs: 40,
    });
    try {
      const unavailable = parseResponse(await exchange(handle.pipePath, requestFrame(validRequestId)));
      assert.deepEqual(Object.keys(unavailable), [...refusedKeys]);
      assert.equal(unavailable.status, "refused");
      assert.equal(unavailable.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.tokenUnavailable);

      shouldThrow = false;
      const accepted = parseResponse(await exchange(handle.pipePath, requestFrame(validRequestId)));
      assert.equal(accepted.status, "accepted");
      assert.equal(accepted.launchUrl, `http://127.0.0.1:45231/#profile=composed-reference-game&boot=${token}`);

      const initialText = await readFile(handle.discoveryPath, "utf8");
      const initial = JSON.parse(initialText) as { recordedAtUnixMs: number };
      const deadline = Date.now() + 3_000;
      let refreshed = false;
      while (Date.now() < deadline) {
        const text = await readFile(handle.discoveryPath, "utf8");
        const parsed = JSON.parse(text) as Record<string, unknown>;
        assert.deepEqual(Object.keys(parsed), [...DESKTOP_HOST_DISCOVERY_KEYS]);
        if ((parsed.recordedAtUnixMs as number) > initial.recordedAtUnixMs) {
          refreshed = true;
          break;
        }
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
      }
      assert.equal(refreshed, true, "heartbeat must refresh recordedAtUnixMs inside the discovery TTL");
    } finally {
      await handle.close();
    }
    assert.equal(existsSync(handle.discoveryPath), false);
    assert.deepEqual(await readdir(root.operationalRoot), []);
  });

  await withRenewalRoot("gamebuddy-renewal-ratelimit-", async (root) => {
    const handle = await startFixture(root, {
      issueRenewalBootstrapToken: () => "renewal-token-000000000000000000000001",
      rateLimitMs: 500,
    });
    try {
      const first = parseResponse(await exchange(handle.pipePath, requestFrame(validRequestId)));
      assert.equal(first.status, "accepted");
      const second = parseResponse(await exchange(handle.pipePath, requestFrame("renewal-request-000000000002")));
      assert.equal(second.status, "refused");
      assert.equal(second.code, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.rateLimited);
    } finally {
      await handle.close();
    }
  });
});

test("renewal start fails closed without writing discovery when process creation time is unavailable", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows native helper contract");
  await withRenewalRoot("gamebuddy-renewal-unavailable-", async (root) => {
    const previousHelper = process.env.GAMEBUDDY_WIN_HELPER_PATH;
    const previousOverride = process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
    try {
      process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = "1";
      process.env.GAMEBUDDY_WIN_HELPER_PATH = join(root.base, "missing-helper.exe");
      await assert.rejects(
        startFixture(root, {
          issueRenewalBootstrapToken: () => "renewal-token-000000000000000000000001",
          rateLimitMs: 0,
        }),
        /desktop_bootstrap_renewal_creation_time_unavailable/,
      );
      assert.equal(existsSync(join(root.operationalRoot, DESKTOP_HOST_DISCOVERY_FILE)), false);
      assert.deepEqual(await readdir(root.operationalRoot), []);
    } finally {
      if (previousHelper === undefined) delete process.env.GAMEBUDDY_WIN_HELPER_PATH;
      else process.env.GAMEBUDDY_WIN_HELPER_PATH = previousHelper;
      if (previousOverride === undefined) delete process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
      else process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = previousOverride;
    }
  });
});
