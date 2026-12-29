import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { get, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";
import {
  CONSENT_REVOCATION_ENDPOINT_FILE,
  CONSENT_REVOCATION_ENDPOINT_SCHEMA,
  CONSENT_REVOCATION_EVENT_SCHEMA,
  CONSENT_REVOCATION_TOKEN_ENV,
  CONSENT_REVOCATION_TOKEN_HEADER,
  startDesktopConsentRevocationStream,
  type DesktopConsentRevocationEvent,
  type DesktopConsentRevocationStream,
} from "./desktop-consent-revocation-stream.internal.js";
import {
  PlayerPreferenceStore,
  playerPreferencePath,
  VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
  VOICE_MIC_DISCLOSURE_VERSION,
} from "./settings/player-preference-store.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const TOKEN = "0123456789abcdef".repeat(4);

async function temporaryRoot(): Promise<string> {
  const root = process.platform === "win32" ? process.env.LOCALAPPDATA : tmpdir();
  if (typeof root !== "string" || root.length === 0) throw new Error("test_local_app_data_unavailable");
  return realpath(root);
}

async function withRevocationFixture(
  run: (
    fixture: Readonly<{ root: string; operationalRoot: string; runtimeRoot: string; preferencePath: string }>,
  ) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(await temporaryRoot(), "gamebuddy-consent-revocation-"));
  const operationalRoot = join(root, "operational");
  const runtimeRoot = join(root, "runtime");
  const preferencePath = playerPreferencePath(runtimeRoot);
  try {
    await run({ root, operationalRoot, runtimeRoot, preferencePath });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

type SseClient = Readonly<{
  statusCode: number | undefined;
  headers: IncomingHttpHeaders;
  events: DesktopConsentRevocationEvent[];
  heartbeatCount(): number;
  waitForEvents(count: number, timeoutMs?: number): Promise<void>;
  waitForHeartbeat(timeoutMs?: number): Promise<void>;
  destroy(): void;
}>;

function openSse(port: number, path: string, token: string): Promise<SseClient> {
  return new Promise((resolveClient, rejectClient) => {
    const request = get(
      { host: "127.0.0.1", port, path, headers: { [CONSENT_REVOCATION_TOKEN_HEADER]: token } },
      (response) => {
        let pending = "";
        let heartbeats = 0;
        const events: DesktopConsentRevocationEvent[] = [];
        const waiters: Array<() => void> = [];
        const notify = (): void => {
          for (const waiter of waiters.splice(0)) waiter();
        };
        const client: SseClient = {
          statusCode: response.statusCode,
          headers: response.headers,
          events,
          heartbeatCount: () => heartbeats,
          async waitForEvents(count, timeoutMs = 3_000) {
            const deadline = Date.now() + timeoutMs;
            while (events.length < count) {
              if (Date.now() > deadline) throw new Error("sse_events_timeout");
              await new Promise<void>((resolveWait) => {
                waiters.push(resolveWait);
                setTimeout(resolveWait, 20);
              });
            }
          },
          async waitForHeartbeat(timeoutMs = 3_000) {
            const deadline = Date.now() + timeoutMs;
            while (heartbeats === 0) {
              if (Date.now() > deadline) throw new Error("sse_heartbeat_timeout");
              await new Promise<void>((resolveWait) => {
                waiters.push(resolveWait);
                setTimeout(resolveWait, 20);
              });
            }
          },
          destroy() {
            response.destroy();
          },
        };
        response.on("data", (chunk: Buffer) => {
          pending += chunk.toString("utf8");
          for (;;) {
            const boundary = pending.indexOf("\n\n");
            if (boundary < 0) break;
            const block = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            if (block.trim() === ": heartbeat") {
              heartbeats += 1;
              notify();
              continue;
            }
            const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
            if (dataLine !== undefined) {
              events.push(JSON.parse(dataLine.slice(6)) as DesktopConsentRevocationEvent);
              notify();
            }
          }
        });
        response.on("error", () => undefined);
        resolveClient(client);
      },
    );
    request.on("error", rejectClient);
  });
}

function plainRequest(
  port: number,
  path: string,
  options: Readonly<{ method?: string; headers?: Record<string, string> }> = {},
): Promise<Readonly<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>> {
  return new Promise((resolveResponse, rejectResponse) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers ?? {} },
      (response) => {
        let body = "";
        response.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        response.on("end", () => resolveResponse({ status: response.statusCode, headers: response.headers, body }));
      },
    );
    request.on("error", rejectResponse);
    request.end();
  });
}

function assertNoCorsHeaders(headers: IncomingHttpHeaders): void {
  for (const key of Object.keys(headers)) {
    assert.equal(key.toLowerCase().startsWith("access-control-"), false, `unexpected CORS header ${key}`);
  }
}

async function startFixtureStream(
  fixture: Readonly<{ operationalRoot: string; runtimeRoot: string }>,
  options: Readonly<{ token?: string; heartbeatIntervalMs?: number; now?: () => number }> = {},
): Promise<DesktopConsentRevocationStream> {
  return await startDesktopConsentRevocationStream({
    operationalRoot: fixture.operationalRoot,
    runtimeRoot: fixture.runtimeRoot,
    token: options.token ?? TOKEN,
    ...(options.heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

test("consent revocation stream authenticates by header only, rejects browser CORS and query tokens, and writes a secret-free endpoint record", async () => {
  await withRevocationFixture(async (fixture) => {
    let clock = 1_234_567;
    const stream = await startFixtureStream(fixture, { now: () => clock, heartbeatIntervalMs: 20 });
    try {
      assert.equal(Number.isInteger(stream.port) && stream.port > 0, true);
      const rawEndpoint = await readFile(stream.endpointPath, "utf8");
      assert.equal(rawEndpoint.includes(TOKEN), false, "endpoint file must never contain the secret token");
      assert.equal(stream.endpointPath, join(fixture.operationalRoot, CONSENT_REVOCATION_ENDPOINT_FILE));
      const endpoint = JSON.parse(rawEndpoint) as Record<string, unknown>;
      assert.deepEqual(Object.keys(endpoint).sort(), ["pid", "port", "recordedAtUnixMs", "schema"]);
      assert.equal(endpoint.schema, CONSENT_REVOCATION_ENDPOINT_SCHEMA);
      assert.equal(endpoint.pid, process.pid);
      assert.equal(endpoint.port, stream.port);
      assert.equal(endpoint.recordedAtUnixMs, clock);

      const missing = await plainRequest(stream.port, "/consent-revocation");
      assert.equal(missing.status, 401);
      assert.equal(missing.headers["cache-control"], "no-store");
      assertNoCorsHeaders(missing.headers);

      const wrong = await plainRequest(stream.port, "/consent-revocation", {
        headers: { [CONSENT_REVOCATION_TOKEN_HEADER]: "a".repeat(64) },
      });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.headers["cache-control"], "no-store");
      assertNoCorsHeaders(wrong.headers);

      const queryToken = await plainRequest(stream.port, `/consent-revocation?token=${encodeURIComponent(TOKEN)}`, {
        headers: { [CONSENT_REVOCATION_TOKEN_HEADER]: TOKEN },
      });
      assert.equal(queryToken.status, 400);
      assertNoCorsHeaders(queryToken.headers);

      const preflight = await plainRequest(stream.port, "/consent-revocation", {
        method: "OPTIONS",
        headers: { Origin: "http://127.0.0.1:9999", "Access-Control-Request-Method": "GET" },
      });
      assert.equal(preflight.status, 405);
      assertNoCorsHeaders(preflight.headers);

      const sse = await openSse(stream.port, "/consent-revocation", TOKEN);
      assert.equal(sse.statusCode, 200);
      assert.match(String(sse.headers["content-type"]), /text\/event-stream/u);
      assert.equal(sse.headers["cache-control"], "no-store");
      assertNoCorsHeaders(sse.headers);
      await sse.waitForEvents(1);
      assert.deepEqual(sse.events[0], {
        schema: CONSENT_REVOCATION_EVENT_SCHEMA,
        revision: 0,
        cloudTtsConsent: "undecided",
        cloudTtsDisclosureVersion: null,
        micConsent: "undecided",
        micDisclosureVersion: null,
        issuedAtMs: clock,
      });
      await sse.waitForHeartbeat();
      assert.ok(sse.heartbeatCount() >= 1);
      sse.destroy();
    } finally {
      await stream.close();
      await stream.close();
    }
    assert.equal(existsSync(stream.endpointPath), false);
  });
});

test("consent revocation stream emits a current snapshot and every subsequent preference revision in order", async () => {
  await withRevocationFixture(async (fixture) => {
    let clock = 5_000;
    const stream = await startFixtureStream(fixture, { now: () => clock, heartbeatIntervalMs: 50 });
    const store = new PlayerPreferenceStore(fixture.preferencePath);
    try {
      const sse = await openSse(stream.port, "/consent-revocation", TOKEN);
      await sse.waitForEvents(1);
      clock = 5_001;
      const acceptedTts = await store.update(0, {
        action: "accept",
        disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
      });
      clock = 5_002;
      const acceptedMic = await store.update(acceptedTts.revision, {
        action: "acceptMicConsent",
        disclosureVersion: VOICE_MIC_DISCLOSURE_VERSION,
      });
      clock = 5_003;
      await store.update(acceptedMic.revision, { action: "revoke" });
      await sse.waitForEvents(4);
      assert.deepEqual(
        sse.events.map((event) => [event.revision, event.cloudTtsConsent, event.micConsent]),
        [
          [0, "undecided", "undecided"],
          [1, "accepted", "undecided"],
          [2, "accepted", "accepted"],
          [3, "revoked", "accepted"],
        ],
      );
      assert.equal(sse.events[1]!.cloudTtsDisclosureVersion, VOICE_CLOUD_TTS_DISCLOSURE_VERSION);
      assert.equal(sse.events[1]!.micDisclosureVersion, null);
      assert.equal(sse.events[2]!.micDisclosureVersion, VOICE_MIC_DISCLOSURE_VERSION);
      assert.equal(sse.events[3]!.cloudTtsDisclosureVersion, VOICE_CLOUD_TTS_DISCLOSURE_VERSION);
      assert.deepEqual(
        sse.events.map((event) => event.issuedAtMs),
        [5_000, 5_001, 5_002, 5_003],
      );
      assert.equal(JSON.stringify(sse.events).includes(TOKEN), false);

      const second = await openSse(stream.port, "/consent-revocation", TOKEN);
      await second.waitForEvents(1);
      assert.equal(second.events[0]!.revision, 3);
      assert.equal(second.events[0]!.cloudTtsConsent, "revoked");
      assert.equal(second.events[0]!.micConsent, "accepted");
      second.destroy();
      sse.destroy();
    } finally {
      await stream.close();
    }
  });
});

test("consent revocation stream token validation fails closed for malformed, missing, and non-hex values", async () => {
  await withRevocationFixture(async (fixture) => {
    for (const token of ["", "abc", "z".repeat(64), "A".repeat(64), "0123456789abcdef"]) {
      await assert.rejects(
        () => startFixtureStream(fixture, { token }),
        /desktop_consent_revocation_token_invalid/u,
        `token ${JSON.stringify(token)} must be refused`,
      );
    }
    const previous = process.env[CONSENT_REVOCATION_TOKEN_ENV];
    try {
      delete process.env[CONSENT_REVOCATION_TOKEN_ENV];
      await assert.rejects(
        () =>
          startDesktopConsentRevocationStream({
            operationalRoot: fixture.operationalRoot,
            runtimeRoot: fixture.runtimeRoot,
          }),
        /desktop_consent_revocation_token_invalid/u,
      );
      process.env[CONSENT_REVOCATION_TOKEN_ENV] = TOKEN;
      const stream = await startDesktopConsentRevocationStream({
        operationalRoot: fixture.operationalRoot,
        runtimeRoot: fixture.runtimeRoot,
      });
      assert.equal(stream.endpointPath, join(fixture.operationalRoot, CONSENT_REVOCATION_ENDPOINT_FILE));
      await stream.close();
    } finally {
      if (previous === undefined) delete process.env[CONSENT_REVOCATION_TOKEN_ENV];
      else process.env[CONSENT_REVOCATION_TOKEN_ENV] = previous;
    }
  });
});
