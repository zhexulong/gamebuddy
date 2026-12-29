import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";

import {
  playerPreferencePath,
  PlayerPreferenceStore,
  type PlayerPreference,
  type PlayerPreferenceRevisionListener,
} from "./settings/player-preference-store.js";

export const CONSENT_REVOCATION_EVENT_SCHEMA = "gamebuddy-desktop-consent-revocation/v1";
export const CONSENT_REVOCATION_ENDPOINT_SCHEMA = "gamebuddy-desktop-consent-revocation-endpoint/v1";
export const CONSENT_REVOCATION_ENDPOINT_FILE = "consent-revocation-endpoint.json";
export const CONSENT_REVOCATION_TOKEN_HEADER = "x-gamebuddy-revocation-token";
export const CONSENT_REVOCATION_TOKEN_ENV = "GAMEBUDDY_DESKTOP_REVOCATION_TOKEN";
export const CONSENT_REVOCATION_TOKEN_PATTERN = /^[a-f0-9]{32,128}$/;
export const CONSENT_REVOCATION_HEARTBEAT_INTERVAL_MS = 5_000;
export const CONSENT_REVOCATION_HEARTBEAT_FRAME = ": heartbeat\n\n";

export type DesktopConsentRevocationEvent = Readonly<{
  schema: typeof CONSENT_REVOCATION_EVENT_SCHEMA;
  revision: number;
  cloudTtsConsent: "undecided" | "accepted" | "revoked";
  cloudTtsDisclosureVersion: string | null;
  micConsent: "undecided" | "accepted" | "revoked";
  micDisclosureVersion: string | null;
  issuedAtMs: number;
}>;

export type DesktopConsentRevocationEndpointRecord = Readonly<{
  schema: typeof CONSENT_REVOCATION_ENDPOINT_SCHEMA;
  pid: number;
  port: number;
  recordedAtUnixMs: number;
}>;

export type DesktopConsentRevocationStreamOptions = Readonly<{
  operationalRoot: string;
  runtimeRoot?: string;
  preferencePath?: string;
  token?: string;
  heartbeatIntervalMs?: number;
  now?: () => number;
}>;

export type DesktopConsentRevocationStream = Readonly<{
  port: number;
  endpointPath: string;
  close(): Promise<void>;
}>;

export function isValidDesktopConsentRevocationToken(value: unknown): value is string {
  return typeof value === "string" && CONSENT_REVOCATION_TOKEN_PATTERN.test(value);
}

export function projectDesktopConsentRevocationEvent(
  preference: PlayerPreference,
  issuedAtMs: number = Date.now(),
): DesktopConsentRevocationEvent {
  return Object.freeze({
    schema: CONSENT_REVOCATION_EVENT_SCHEMA,
    revision: preference.revision,
    cloudTtsConsent: preference.consent,
    cloudTtsDisclosureVersion: preference.disclosureVersion,
    micConsent: preference.micConsent ?? "undecided",
    micDisclosureVersion: preference.micDisclosureVersion ?? null,
    issuedAtMs,
  });
}

export function encodeDesktopConsentRevocationEvent(event: DesktopConsentRevocationEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function constantTimeTokenMatch(submitted: string, expected: string): boolean {
  const left = Buffer.from(submitted, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function writeStatusResponse(response: ServerResponse, status: number): void {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "text/plain; charset=utf-8",
  });
  response.end();
}

type StreamConnection = {
  response: ServerResponse;
  snapshotSent: boolean;
  pending: PlayerPreference | undefined;
  lastSentRevision: number;
};

function safeTimestamp(now: () => number): number {
  const value = now();
  return Number.isSafeInteger(value) && value >= 0 ? value : Date.now();
}

export async function startDesktopConsentRevocationStream(
  options: DesktopConsentRevocationStreamOptions,
): Promise<DesktopConsentRevocationStream> {
  if (
    typeof options.operationalRoot !== "string" ||
    options.operationalRoot.length === 0 ||
    options.operationalRoot.includes("\u0000")
  )
    throw new Error("desktop_consent_revocation_operational_root_invalid");
  const preferencePath =
    options.preferencePath ??
    (options.runtimeRoot === undefined ? undefined : playerPreferencePath(options.runtimeRoot));
  if (typeof preferencePath !== "string" || preferencePath.length === 0 || preferencePath.includes("\u0000"))
    throw new Error("desktop_consent_revocation_preference_path_invalid");
  const token = options.token ?? process.env[CONSENT_REVOCATION_TOKEN_ENV];
  if (!isValidDesktopConsentRevocationToken(token)) throw new Error("desktop_consent_revocation_token_invalid");
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? CONSENT_REVOCATION_HEARTBEAT_INTERVAL_MS;
  if (!Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1)
    throw new Error("desktop_consent_revocation_heartbeat_invalid");
  const now = options.now ?? (() => Date.now());
  const store = new PlayerPreferenceStore(preferencePath);
  const endpointPath = join(options.operationalRoot, CONSENT_REVOCATION_ENDPOINT_FILE);
  const connections = new Set<StreamConnection>();
  let closing = false;

  const writeFrame = (connection: StreamConnection, frame: string): void => {
    if (closing || connection.response.destroyed || connection.response.writableEnded) return;
    connection.response.write(frame);
  };

  const sendPreference = (connection: StreamConnection, preference: PlayerPreference): void => {
    if (preference.revision <= connection.lastSentRevision) return;
    connection.lastSentRevision = preference.revision;
    const event = projectDesktopConsentRevocationEvent(preference, safeTimestamp(now));
    writeFrame(connection, encodeDesktopConsentRevocationEvent(event));
  };

  const onRevisionCommitted: PlayerPreferenceRevisionListener = (preference) => {
    for (const connection of connections) {
      if (!connection.snapshotSent) {
        if (connection.pending === undefined || preference.revision > connection.pending.revision) {
          connection.pending = preference;
        }
        continue;
      }
      sendPreference(connection, preference);
    }
  };
  const unsubscribe = store.subscribeRevision(onRevisionCommitted);

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (closing) {
      writeStatusResponse(response, 503);
      return;
    }
    if (request.method !== "GET") {
      writeStatusResponse(response, 405);
      return;
    }
    if (request.url === undefined) {
      writeStatusResponse(response, 400);
      return;
    }
    let query: string;
    try {
      query = new URL(request.url, "http://127.0.0.1").search;
    } catch {
      writeStatusResponse(response, 400);
      return;
    }
    if (query !== "") {
      writeStatusResponse(response, 400);
      return;
    }
    const submitted = request.headers[CONSENT_REVOCATION_TOKEN_HEADER];
    if (typeof submitted !== "string" || !constantTimeTokenMatch(submitted, token)) {
      writeStatusResponse(response, 401);
      return;
    }
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    response.flushHeaders();
    const connection: StreamConnection = {
      response,
      snapshotSent: false,
      pending: undefined,
      lastSentRevision: -1,
    };
    connections.add(connection);
    const remove = (): void => {
      connections.delete(connection);
    };
    response.once("close", remove);
    request.once("error", remove);
    void store
      .read()
      .then((snapshot) => {
        if (closing || response.destroyed || response.writableEnded) return;
        connection.snapshotSent = true;
        sendPreference(connection, snapshot);
        const pending = connection.pending;
        connection.pending = undefined;
        if (pending !== undefined) sendPreference(connection, pending);
      })
      .catch(() => {
        remove();
        if (!response.destroyed) response.destroy();
      });
  });
  server.on("error", () => undefined);
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 0;
  server.setTimeout(0);

  const heartbeatTimer = setInterval(() => {
    for (const connection of connections) writeFrame(connection, CONSENT_REVOCATION_HEARTBEAT_FRAME);
  }, heartbeatIntervalMs);
  heartbeatTimer.unref();

  const closeTransport = async (): Promise<void> => {
    clearInterval(heartbeatTimer);
    unsubscribe();
    for (const connection of connections) {
      connection.response.destroy();
    }
    connections.clear();
    await new Promise<void>((resolveClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close(() => resolveClose());
      server.closeAllConnections();
    });
  };

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await closeTransport();
    throw new Error("desktop_consent_revocation_listen_address_invalid");
  }
  const port = address.port;
  const record: DesktopConsentRevocationEndpointRecord = Object.freeze({
    schema: CONSENT_REVOCATION_ENDPOINT_SCHEMA,
    pid: process.pid,
    port,
    recordedAtUnixMs: safeTimestamp(now),
  });
  try {
    await mkdir(options.operationalRoot, { recursive: true });
    const temporaryPath = `${endpointPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, endpointPath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    closing = true;
    await closeTransport();
    throw error;
  }

  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    port,
    endpointPath,
    close: () =>
      (closePromise ??= (async () => {
        closing = true;
        await closeTransport();
        await rm(endpointPath, { force: true });
      })()),
  });
}
