import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

export const PLAYER_LAUNCHED_PROTOCOL_VERSION = 1 as const;
export const PLAYER_LAUNCHED_SESSION_MAX_LINE_BYTES = 16 * 1024;
/** @public */
export const PLAYER_LAUNCHED_MANIFEST_LIFETIME_MS = 120_000;
export const PLAYER_LAUNCHED_SESSION_MATERIAL_LIFETIME_MS = 5 * 60_000;

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;
const MOD_VERSION = /^[A-Za-z0-9._-]{1,64}$/;

export type PlayerLaunchedSetupStatus = Readonly<{
  ready: boolean;
  missing: readonly string[];
  companion: Readonly<{
    id: string;
    farmhandName: string;
    favoriteThing: string;
    integrationVersion: string;
  }> | null;
}>;

export type PlayerLaunchedAiClientMaterial = Readonly<{
  sessionId: string;
  sessionDirectory: string;
  sessionToken: string;
  launchGeneration: string;
  companionId: string;
  farmhandName: string;
  favoriteThing: string;
  integrationVersion: string;
  saveId: string;
  worldId: string;
  playerId: string;
}>;

export type PlayerLaunchedCompanionTarget = Readonly<{
  readSetupStatus(): Promise<PlayerLaunchedSetupStatus>;
  startAiClient(
    material: PlayerLaunchedAiClientMaterial,
  ): Promise<Readonly<{ ok: true } | { ok: false; reasonCode: string }>>;
  stopAiClient(sessionId: string, reason: "player_disarmed" | "replaced" | "expired" | "service_closed"): Promise<void>;
  isSessionLive?(sessionId: string): boolean;
}>;

export type PlayerLaunchedConnectionHello = Readonly<{
  type: "hello";
  protocolVersion: 1;
  integrationId: "stardew";
  modVersion: string;
}>;

export type PlayerLaunchedRequestSession = Readonly<{
  type: "request_session";
  challenge: string;
  requestId: string;
  integrationId: "stardew";
  saveId: string;
  worldId: string;
  playerId: string;
  modVersion: string;
  confirmed: true;
}>;

export type PlayerLaunchedEndSession = Readonly<{
  type: "end_session";
  challenge: string;
  requestId: string;
  sessionId: string;
  reasonCode: "player_disarmed" | "player_stop";
}>;

export type PlayerLaunchedClientMessage =
  | PlayerLaunchedConnectionHello
  | PlayerLaunchedRequestSession
  | PlayerLaunchedEndSession;

export type PlayerLaunchedServiceReply =
  | Readonly<{
      ok: true;
      type: "challenge";
      protocolVersion: 1;
      serviceInstanceId: string;
      challenge: string;
      setup: PlayerLaunchedSetupStatus;
    }>
  | Readonly<{
      ok: true;
      type: "session";
      requestId: string;
      sessionId: string;
      sessionDirectory: string;
      sessionToken: string;
      launchGeneration: string;
      companionId: string;
      farmhandName: string;
      integrationVersion: string;
      expiresAtUnixMs: number;
    }>
  | Readonly<{ ok: true; type: "ended"; requestId: string; sessionId: string }>
  | Readonly<{ ok: false; code: string; missing?: readonly string[] }>;

export class PlayerLaunchedProtocolError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "PlayerLaunchedProtocolError";
  }
}

/** Strictly validates one complete NDJSON record. */
export function decodePlayerLaunchedClientMessage(line: string): PlayerLaunchedClientMessage {
  if (typeof line !== "string" || Buffer.byteLength(line, "utf8") > PLAYER_LAUNCHED_SESSION_MAX_LINE_BYTES)
    throw new PlayerLaunchedProtocolError("player_launched_line_too_large");
  if (line.includes("\n") || line.includes("\r")) throw new PlayerLaunchedProtocolError("invalid_player_launched_json");
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new PlayerLaunchedProtocolError("invalid_player_launched_json");
  }
  return validateClientMessage(value);
}

export function validateClientMessage(value: unknown): PlayerLaunchedClientMessage {
  if (!isRecord(value) || typeof value.type !== "string")
    throw new PlayerLaunchedProtocolError("invalid_player_launched_message");
  switch (value.type) {
    case "hello":
      assertExactKeys(value, ["type", "protocolVersion", "integrationId", "modVersion"]);
      if (
        value.protocolVersion !== PLAYER_LAUNCHED_PROTOCOL_VERSION ||
        value.integrationId !== "stardew" ||
        typeof value.modVersion !== "string" ||
        !MOD_VERSION.test(value.modVersion)
      )
        throw new PlayerLaunchedProtocolError("invalid_player_launched_hello");
      return Object.freeze({
        type: "hello",
        protocolVersion: PLAYER_LAUNCHED_PROTOCOL_VERSION,
        integrationId: "stardew",
        modVersion: value.modVersion,
      });
    case "request_session":
      assertExactKeys(value, [
        "type",
        "challenge",
        "requestId",
        "integrationId",
        "saveId",
        "worldId",
        "playerId",
        "modVersion",
        "confirmed",
      ]);
      if (
        value.integrationId !== "stardew" ||
        typeof value.challenge !== "string" ||
        !TOKEN.test(value.challenge) ||
        typeof value.requestId !== "string" ||
        !IDENTIFIER.test(value.requestId) ||
        typeof value.saveId !== "string" ||
        !IDENTIFIER.test(value.saveId) ||
        typeof value.worldId !== "string" ||
        !IDENTIFIER.test(value.worldId) ||
        typeof value.playerId !== "string" ||
        !IDENTIFIER.test(value.playerId) ||
        typeof value.modVersion !== "string" ||
        !MOD_VERSION.test(value.modVersion) ||
        value.confirmed !== true
      )
        throw new PlayerLaunchedProtocolError("invalid_player_launched_request_session");
      return Object.freeze({
        type: "request_session",
        challenge: value.challenge,
        requestId: value.requestId,
        integrationId: "stardew",
        saveId: value.saveId,
        worldId: value.worldId,
        playerId: value.playerId,
        modVersion: value.modVersion,
        confirmed: true,
      });
    case "end_session":
      assertExactKeys(value, ["type", "challenge", "requestId", "sessionId", "reasonCode"]);
      if (
        typeof value.challenge !== "string" ||
        !TOKEN.test(value.challenge) ||
        typeof value.requestId !== "string" ||
        !IDENTIFIER.test(value.requestId) ||
        typeof value.sessionId !== "string" ||
        !IDENTIFIER.test(value.sessionId) ||
        (value.reasonCode !== "player_disarmed" && value.reasonCode !== "player_stop")
      )
        throw new PlayerLaunchedProtocolError("invalid_player_launched_end_session");
      return Object.freeze({
        type: "end_session",
        challenge: value.challenge,
        requestId: value.requestId,
        sessionId: value.sessionId,
        reasonCode: value.reasonCode,
      });
    default:
      throw new PlayerLaunchedProtocolError("invalid_player_launched_message");
  }
}

type ChallengeState = { challenge: string; used: boolean; modVersion: string };
type ActiveSession = {
  sessionId: string;
  tupleKey: string;
  sessionDirectory: string;
  sessionToken: string;
  launchGeneration: string;
  companionId: string;
  farmhandName: string;
  integrationVersion: string;
  expiresAtUnixMs: number;
};

export type PlayerLaunchedCompanionServiceOptions = Readonly<{
  sessionRoot: string;
  target: PlayerLaunchedCompanionTarget;
  nowMs?: () => number;
  tokenFactory?: () => string;
  launchGenerationFactory?: () => string;
  sessionIdFactory?: () => string;
}>;

/**
 * Owns the authenticated local session handshake and one-time session material
 * for a player-launched Stardew world. It never scans processes or selects a
 * world: the Mod's authenticated declaration is the only world candidate. A
 * confirmed request replaces the tuple's previous material and stops its AI
 * client before the next generation is issued.
 */
export class PlayerLaunchedCompanionSessionService {
  public readonly serviceInstanceId: string;
  readonly #sessionRoot: string;
  readonly #target: PlayerLaunchedCompanionTarget;
  readonly #nowMs: () => number;
  readonly #tokenFactory: () => string;
  readonly #launchGenerationFactory: () => string;
  readonly #sessionIdFactory: () => string;
  readonly #challenges = new Map<string, ChallengeState>();
  readonly #activeBySessionId = new Map<string, ActiveSession>();
  readonly #activeByTuple = new Map<string, ActiveSession>();
  readonly #timer: ReturnType<typeof setInterval>;
  #closed = false;
  #queue: Promise<unknown> = Promise.resolve();

  public constructor(options: PlayerLaunchedCompanionServiceOptions) {
    this.serviceInstanceId = randomUUID().replaceAll("-", "");
    this.#sessionRoot = options.sessionRoot;
    this.#target = options.target;
    this.#nowMs = options.nowMs ?? Date.now;
    this.#tokenFactory = options.tokenFactory ?? (() => randomBytes(24).toString("hex"));
    this.#launchGenerationFactory = options.launchGenerationFactory ?? (() => `pl_${randomUUID().replaceAll("-", "")}`);
    this.#sessionIdFactory = options.sessionIdFactory ?? (() => randomUUID().replaceAll("-", ""));
    this.#timer = setInterval(() => void this.sweepExpired(), 1_000);
    this.#timer.unref?.();
  }

  /** One-time challenge per connection; every later request must present it. */
  public async handleLine(connectionId: string, line: string): Promise<PlayerLaunchedServiceReply> {
    if (this.#closed) return Object.freeze({ ok: false, code: "service_closed" });
    if (!IDENTIFIER.test(connectionId)) return Object.freeze({ ok: false, code: "invalid_connection" });
    let message: PlayerLaunchedClientMessage;
    try {
      message = decodePlayerLaunchedClientMessage(line);
    } catch {
      return Object.freeze({ ok: false, code: "invalid_request" });
    }
    if (message.type === "hello") return this.#handleHello(connectionId, message);
    return this.#serialized(async () => {
      if (this.#closed) return Object.freeze({ ok: false, code: "service_closed" });
      const state = this.#challenges.get(connectionId);
      if (state === undefined || state.used || state.challenge !== message.challenge)
        return Object.freeze({ ok: false, code: "challenge_invalid" });
      state.used = true;
      return message.type === "request_session" ? this.#handleRequestSession(message) : this.#handleEndSession(message);
    });
  }

  public endConnection(connectionId: string): void {
    this.#challenges.delete(connectionId);
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    await this.#serialized(async () => {
      for (const session of [...this.#activeBySessionId.values()]) {
        await this.#stopAndRemove(session, "service_closed");
      }
      this.#challenges.clear();
    });
  }

  public async sweepExpired(): Promise<void> {
    if (this.#closed) return;
    await this.#serialized(async () => {
      if (this.#closed) return;
      const now = this.#nowMs();
      for (const session of [...this.#activeBySessionId.values()]) {
        if (session.expiresAtUnixMs > now) continue;
        if (this.#target.isSessionLive?.(session.sessionId) === true) continue;
        await this.#stopAndRemove(session, "expired");
      }
    });
  }

  async #handleHello(connectionId: string, hello: PlayerLaunchedConnectionHello): Promise<PlayerLaunchedServiceReply> {
    if (this.#challenges.has(connectionId)) return Object.freeze({ ok: false, code: "hello_already_received" });
    if (hello.protocolVersion !== PLAYER_LAUNCHED_PROTOCOL_VERSION)
      return Object.freeze({ ok: false, code: "protocol_mismatch" });
    let setup: PlayerLaunchedSetupStatus;
    try {
      setup = await this.#target.readSetupStatus();
    } catch {
      return Object.freeze({ ok: false, code: "setup_status_unavailable" });
    }
    if (!validSetupStatus(setup)) return Object.freeze({ ok: false, code: "setup_status_invalid" });
    const challenge = this.#tokenFactory();
    if (!TOKEN.test(challenge)) return Object.freeze({ ok: false, code: "challenge_unavailable" });
    this.#challenges.set(connectionId, { challenge, used: false, modVersion: hello.modVersion });
    return Object.freeze({
      ok: true,
      type: "challenge",
      protocolVersion: PLAYER_LAUNCHED_PROTOCOL_VERSION,
      serviceInstanceId: this.serviceInstanceId,
      challenge,
      setup,
    });
  }

  async #handleRequestSession(message: PlayerLaunchedRequestSession): Promise<PlayerLaunchedServiceReply> {
    const setup = await this.#target.readSetupStatus().catch(() => null);
    if (setup === null || !validSetupStatus(setup))
      return Object.freeze({ ok: false, code: "setup_status_unavailable" });
    if (!setup.ready || setup.companion === null)
      return Object.freeze({
        ok: false,
        code: "setup_required",
        missing: Object.freeze([...setup.missing]),
      });
    if (!IDENTIFIER.test(setup.companion.id) || setup.companion.integrationVersion.length === 0)
      return Object.freeze({ ok: false, code: "companion_invalid" });
    const tupleKey = JSON.stringify(["stardew", message.saveId, message.worldId, message.playerId]);
    const active = this.#activeByTuple.get(tupleKey);
    if (active !== undefined) await this.#stopAndRemove(active, "replaced");

    const sessionId = this.#sessionIdFactory();
    if (!IDENTIFIER.test(sessionId)) return Object.freeze({ ok: false, code: "session_id_unavailable" });
    const sessionToken = this.#tokenFactory();
    const launchGeneration = this.#launchGenerationFactory();
    if (!TOKEN.test(sessionToken)) return Object.freeze({ ok: false, code: "session_token_unavailable" });
    if (!IDENTIFIER.test(launchGeneration)) return Object.freeze({ ok: false, code: "launch_generation_unavailable" });
    const sessionDirectory = join(this.#sessionRoot, "sessions", sessionId);
    const material: PlayerLaunchedAiClientMaterial = Object.freeze({
      sessionId,
      sessionDirectory,
      sessionToken,
      launchGeneration,
      companionId: setup.companion.id,
      farmhandName: setup.companion.farmhandName,
      favoriteThing: setup.companion.favoriteThing,
      integrationVersion: setup.companion.integrationVersion,
      saveId: message.saveId,
      worldId: message.worldId,
      playerId: message.playerId,
    });
    try {
      await mkdir(sessionDirectory, { recursive: true });
    } catch {
      return Object.freeze({ ok: false, code: "session_material_unavailable" });
    }
    let started: Readonly<{ ok: true } | { ok: false; reasonCode: string }>;
    try {
      started = await this.#target.startAiClient(material);
    } catch {
      started = { ok: false, reasonCode: "ai_client_start_failed" };
    }
    if (!started.ok) {
      await rm(sessionDirectory, { recursive: true, force: true }).catch(() => undefined);
      return Object.freeze({ ok: false, code: boundedCode(started.reasonCode, "ai_client_start_failed") });
    }
    const session: ActiveSession = {
      sessionId,
      tupleKey,
      sessionDirectory,
      sessionToken,
      launchGeneration,
      companionId: setup.companion.id,
      farmhandName: setup.companion.farmhandName,
      integrationVersion: setup.companion.integrationVersion,
      expiresAtUnixMs: this.#nowMs() + PLAYER_LAUNCHED_SESSION_MATERIAL_LIFETIME_MS,
    };
    this.#activeBySessionId.set(sessionId, session);
    this.#activeByTuple.set(tupleKey, session);
    return Object.freeze({
      ok: true,
      type: "session",
      requestId: message.requestId,
      sessionId,
      sessionDirectory,
      sessionToken,
      launchGeneration,
      companionId: session.companionId,
      farmhandName: session.farmhandName,
      integrationVersion: session.integrationVersion,
      expiresAtUnixMs: session.expiresAtUnixMs,
    });
  }

  async #handleEndSession(message: PlayerLaunchedEndSession): Promise<PlayerLaunchedServiceReply> {
    const session = this.#activeBySessionId.get(message.sessionId);
    if (session === undefined) return Object.freeze({ ok: false, code: "session_not_active" });
    await this.#stopAndRemove(session, "player_disarmed");
    return Object.freeze({ ok: true, type: "ended", requestId: message.requestId, sessionId: message.sessionId });
  }

  async #stopAndRemove(
    session: ActiveSession,
    reason: "player_disarmed" | "replaced" | "expired" | "service_closed",
  ): Promise<void> {
    this.#activeBySessionId.delete(session.sessionId);
    if (this.#activeByTuple.get(session.tupleKey)?.sessionId === session.sessionId)
      this.#activeByTuple.delete(session.tupleKey);
    try {
      await this.#target.stopAiClient(session.sessionId, reason);
    } finally {
      await rm(session.sessionDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(operation, operation);
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function validSetupStatus(value: unknown): value is PlayerLaunchedSetupStatus {
  if (
    !isRecord(value) ||
    typeof value.ready !== "boolean" ||
    !Array.isArray(value.missing) ||
    value.missing.some((entry) => typeof entry !== "string")
  )
    return false;
  if (value.companion === null) return value.ready === false || value.missing.length > 0;
  if (!isRecord(value.companion)) return false;
  const companion = value.companion;
  return (
    typeof companion.id === "string" &&
    typeof companion.farmhandName === "string" &&
    companion.farmhandName.length >= 1 &&
    companion.farmhandName.length <= 64 &&
    typeof companion.favoriteThing === "string" &&
    companion.favoriteThing.length >= 1 &&
    companion.favoriteThing.length <= 64 &&
    typeof companion.integrationVersion === "string" &&
    companion.integrationVersion.length >= 1 &&
    companion.integrationVersion.length <= 32
  );
}

function boundedCode(value: string, fallback: string): string {
  return /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index]))
    throw new PlayerLaunchedProtocolError("invalid_player_launched_message");
}
