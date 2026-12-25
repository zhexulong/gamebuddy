import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import {
  type ActionExecutePayload,
  type ActionReceiptPayload,
  FAKE_ADAPTER_ACTIONS,
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_CATALOG_LIMITS,
  FAKE_ADAPTER_GAME_VERSION,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_LIMITS,
  FAKE_ADAPTER_OBSERVATION_KINDS,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_VERSION,
  FAKE_ADAPTER_WORLD_ID,
  type GameAdapterWireMessage,
  type GameAdapterWireMessageOf,
  PROBE_ACTION_IDS,
  PROBE_OBSERVATION_KIND,
  PROBE_RESOLVED_TARGET,
  type SideEffectRecord,
} from "./adapter-conformance-fixture.js";
import { validateAdapterCatalogPublish } from "./adapter-schema.js";
import { GAME_ADAPTER_PROTOCOL, GAME_ADAPTER_PROTOCOL_VERSION, validateGameAdapterMessage } from "./contract.js";

type WelcomeMessage = GameAdapterWireMessageOf<"welcome">;
type SessionBindMessage = GameAdapterWireMessageOf<"session.bind">;
type ActionExecuteMessage = GameAdapterWireMessageOf<"action.execute">;
type SessionStopMessage = GameAdapterWireMessageOf<"session.stop">;
type ObservationQueryMessage = GameAdapterWireMessageOf<"observation.query">;
type SpeechDeliverMessage = GameAdapterWireMessageOf<"speech.deliver">;
type ObservationResultPayload = GameAdapterWireMessageOf<"observation.result">["payload"];
type SpeechDeliveredPayload = GameAdapterWireMessageOf<"speech.delivered">["payload"];

function requireJournalPath(value: string | undefined): string {
  if (typeof value !== "string" || value.length === 0) {
    process.stderr.write("fake_adapter_journal_path_missing\n");
    process.exit(1);
  }
  return value;
}

const journalPath = requireJournalPath(process.argv[2]);

const OBSERVATION_CELLS = Object.freeze(["a1", "a2", "c1", "c2", "c3"]);
const CURSOR_PREFIX = "cursor_";

let sequence = 0;
let helloRequestId: string | undefined;
let claimRequestId: string | undefined;
let boundSessionId: string | undefined;
let negotiatedCapabilities = new Set<string>();
const declaredObservationKinds = new Set<string>(FAKE_ADAPTER_OBSERVATION_KINDS.map((entry) => entry.kind));
let speechLimitChars = FAKE_ADAPTER_LIMITS.maxSpeechChars;
let worldRevision = 10;
let catalogRevision: number | undefined;
let catalogSequence = 0;
let observationSequence = 0;
type PendingAction = Readonly<{
  message: ActionExecuteMessage;
  behavior: "stall" | "late_receipt";
}>;
type CachedReceipt = Readonly<{
  receipt: ActionReceiptPayload;
  actionId: string;
  actionVersion: number;
  catalogRevision: number;
  arguments: ActionExecutePayload["arguments"];
  programContext: ActionExecutePayload["programContext"];
}>;
let pendingAction: PendingAction | undefined;
const receiptsByKey = new Map<string, CachedReceipt>();
const publishedActions = new Map<string, Set<number>>();

function nextEventId(): string {
  sequence += 1;
  return `evt_${sequence}`;
}

function frameBase(type: string): Record<string, unknown> {
  return { protocol: GAME_ADAPTER_PROTOCOL, type, requestId: nextEventId() };
}

function writeFrame(frame: Record<string, unknown>): void {
  const validation = validateGameAdapterMessage(frame);
  if (!validation.ok) {
    throw new Error(`fake_adapter_outgoing_frame_invalid:${validation.reasons.join(",")}`);
  }
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function sendError(replyTo: string, code: string, detail: string): void {
  writeFrame({
    ...frameBase("error"),
    replyTo,
    payload: { code, detail },
  });
}

function recordSideEffect(record: SideEffectRecord): void {
  appendFileSync(journalPath, `${JSON.stringify(record)}\n`);
}

function cacheReceipt(payload: ActionExecutePayload, receipt: ActionReceiptPayload): void {
  receiptsByKey.set(payload.actionIdempotencyKey, {
    receipt: structuredClone(receipt),
    actionId: payload.actionId,
    actionVersion: payload.actionVersion,
    catalogRevision: payload.catalogRevision,
    arguments: structuredClone(payload.arguments),
    programContext: payload.programContext === undefined ? undefined : structuredClone(payload.programContext),
  });
}

function matchesCachedBinding(cached: CachedReceipt, payload: ActionExecutePayload): boolean {
  return (
    cached.actionId === payload.actionId &&
    cached.actionVersion === payload.actionVersion &&
    cached.catalogRevision === payload.catalogRevision &&
    isDeepStrictEqual(cached.programContext, payload.programContext) &&
    isDeepStrictEqual(cached.arguments, payload.arguments)
  );
}

function sendReceipt(replyTo: string, payload: ActionReceiptPayload): void {
  writeFrame({
    ...frameBase("action.receipt"),
    replyTo,
    payload: structuredClone(payload),
  });
}

function announceHello(): void {
  const requestId = nextEventId();
  helloRequestId = requestId;
  writeFrame({
    ...frameBase("hello"),
    requestId,
    payload: {
      adapterId: FAKE_ADAPTER_ID,
      adapterVersion: FAKE_ADAPTER_VERSION,
      protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
      capabilities: FAKE_ADAPTER_CAPABILITIES,
      observationKinds: [...FAKE_ADAPTER_OBSERVATION_KINDS],
    },
  });
}

function announceClaim(): void {
  const requestId = nextEventId();
  claimRequestId = requestId;
  writeFrame({
    ...frameBase("session.claim"),
    requestId,
    payload: {
      integrationId: FAKE_ADAPTER_ID,
      saveId: FAKE_ADAPTER_SAVE_ID,
      worldId: FAKE_ADAPTER_WORLD_ID,
      playerId: FAKE_ADAPTER_PLAYER_ID,
      gameVersion: FAKE_ADAPTER_GAME_VERSION,
      modVersion: FAKE_ADAPTER_VERSION,
    },
  });
}

function publishCatalog(nextRevision: number): number {
  if (boundSessionId === undefined) throw new Error("fake_adapter_catalog_without_bound_session");
  const payload = {
    catalogRevision: nextRevision,
    actions: [...FAKE_ADAPTER_ACTIONS],
    limits: FAKE_ADAPTER_CATALOG_LIMITS,
  };
  const issues = validateAdapterCatalogPublish(payload);
  if (issues.length > 0) {
    throw new Error(`fake_adapter_catalog_declaration_invalid:${issues.map((entry) => entry.code).join(",")}`);
  }
  publishedActions.clear();
  for (const action of payload.actions) {
    const versions = publishedActions.get(action.id) ?? new Set<number>();
    versions.add(action.version);
    publishedActions.set(action.id, versions);
  }
  catalogSequence += 1;
  catalogRevision = nextRevision;
  writeFrame({
    ...frameBase("catalog.publish"),
    sessionId: boundSessionId,
    seq: catalogSequence,
    payload,
  });
  return nextRevision;
}

function bindSession(message: SessionBindMessage): void {
  if (message.replyTo !== claimRequestId) throw new Error("fake_adapter_bind_reply_to_mismatch");
  if (boundSessionId !== undefined) throw new Error("fake_adapter_session_already_bound");
  boundSessionId = message.payload.sessionId;
  publishCatalog(1);
}

function acceptWelcome(message: WelcomeMessage): void {
  if (message.replyTo !== helloRequestId) throw new Error("fake_adapter_welcome_reply_to_mismatch");
  if (message.payload.adapterId !== FAKE_ADAPTER_ID) throw new Error("fake_adapter_welcome_identity_mismatch");
  negotiatedCapabilities = new Set(Object.keys(message.payload.negotiatedCapabilities));
  speechLimitChars = message.payload.limits.maxSpeechChars;
  announceClaim();
}

function hasNegotiated(capability: string): boolean {
  return negotiatedCapabilities.has(capability);
}

function handleActionExecute(message: ActionExecuteMessage): void {
  if (!hasNegotiated("action")) {
    sendError(message.requestId, "unsupported_capability", "action capability was not negotiated");
    return;
  }
  if (boundSessionId === undefined || message.sessionId !== boundSessionId) {
    sendError(message.requestId, "invalid_state", "action.execute requires the bound session");
    return;
  }
  const payload = message.payload;
  if (catalogRevision === undefined || payload.catalogRevision !== catalogRevision) {
    sendError(
      message.requestId,
      "catalog_revision_mismatch",
      `action.execute catalogRevision ${payload.catalogRevision} does not match published catalogRevision ${catalogRevision ?? "none"}`,
    );
    return;
  }
  const cached = receiptsByKey.get(payload.actionIdempotencyKey);
  if (cached !== undefined) {
    if (!matchesCachedBinding(cached, payload)) {
      sendError(
        message.requestId,
        "idempotency_key_conflict",
        "actionIdempotencyKey was already used for a different action binding",
      );
      return;
    }
    sendReceipt(message.requestId, cached.receipt);
    return;
  }
  const versions = publishedActions.get(payload.actionId);
  if (versions === undefined || !versions.has(payload.actionVersion)) {
    sendError(
      message.requestId,
      "action_version_unavailable",
      `action ${payload.actionId}@${payload.actionVersion} is not declared in the published catalog`,
    );
    return;
  }
  if (payload.actionId === PROBE_ACTION_IDS.republish) {
    const nextRevision = publishCatalog(catalogRevision + 1);
    const receipt: ActionReceiptPayload = {
      actionId: payload.actionId,
      actionVersion: payload.actionVersion,
      catalogRevision: payload.catalogRevision,
      actionIdempotencyKey: payload.actionIdempotencyKey,
      ...(payload.programContext !== undefined ? { programContext: payload.programContext } : {}),
      status: "succeeded",
      result: { catalogRevision: nextRevision },
      evidence: { nativeEvent: "probe_republish_catalog" },
      postcondition: { satisfied: true },
      worldRevision,
    };
    cacheReceipt(payload, receipt);
    sendReceipt(message.requestId, receipt);
    return;
  }
  if (payload.actionId === PROBE_ACTION_IDS.stall || payload.actionId === PROBE_ACTION_IDS.lateReceipt) {
    if (pendingAction !== undefined) {
      sendError(message.requestId, "invalid_state", "a probe action is already in flight");
      return;
    }
    pendingAction = {
      message,
      behavior: payload.actionId === PROBE_ACTION_IDS.stall ? "stall" : "late_receipt",
    };
    return;
  }
  if (payload.actionId === PROBE_ACTION_IDS.emitObservation) {
    if (boundSessionId === undefined) {
      sendError(message.requestId, "invalid_state", "observation event requires the bound session");
      return;
    }
    observationSequence += 1;
    writeFrame({
      ...frameBase("observation"),
      requestId: nextEventId(),
      sessionId: boundSessionId,
      seq: observationSequence,
      payload: {
        kind: PROBE_OBSERVATION_KIND,
        worldRevision,
        observedAt: "2026-12-20T00:00:00Z",
        data: { cells: ["event-a"] },
        rendered: "world event: event-a",
      },
    });
  }
  if (payload.actionId === PROBE_ACTION_IDS.emitInvalidObservation) {
    if (boundSessionId !== undefined) {
      writeFrame({
        ...frameBase("observation"),
        requestId: nextEventId(),
        sessionId: boundSessionId,
        seq: observationSequence + 1,
        payload: {
          kind: PROBE_OBSERVATION_KIND,
          worldRevision,
          observedAt: "2026-12-20T00:00:00Z",
          data: { cells: "not-an-array" },
        },
      });
    }
  }
  if (payload.actionId === PROBE_ACTION_IDS.crash) {
    recordSideEffect({
      actionId: payload.actionId,
      actionIdempotencyKey: payload.actionIdempotencyKey,
      arguments: payload.arguments,
    });
    worldRevision += 1;
    process.exit(86);
  }
  const receipt: ActionReceiptPayload = buildReceiptForAction(payload);
  cacheReceipt(payload, receipt);
  sendReceipt(message.requestId, receipt);
}

function buildReceiptForAction(payload: ActionExecutePayload): ActionReceiptPayload {
  const base = {
    actionId: payload.actionId,
    actionVersion: payload.actionVersion,
    catalogRevision: payload.catalogRevision,
    actionIdempotencyKey: payload.actionIdempotencyKey,
    ...(payload.programContext !== undefined ? { programContext: payload.programContext } : {}),
  };
  if (payload.actionId === PROBE_ACTION_IDS.move) {
    const destination = payload.arguments.to;
    if (typeof destination !== "string") {
      return {
        ...base,
        status: "rejected",
        code: "invalid_arguments",
        postcondition: { satisfied: false },
        worldRevision,
      };
    }
    recordSideEffect({
      actionId: payload.actionId,
      actionIdempotencyKey: payload.actionIdempotencyKey,
      arguments: payload.arguments,
    });
    worldRevision += 1;
    return {
      ...base,
      status: "succeeded",
      result: { to: destination },
      evidence: { nativeEvent: "probe_probe_move" },
      postcondition: { satisfied: true },
      worldRevision,
    };
  }
  if (payload.actionId === PROBE_ACTION_IDS.resolve) {
    recordSideEffect({
      actionId: payload.actionId,
      actionIdempotencyKey: payload.actionIdempotencyKey,
      arguments: payload.arguments,
    });
    worldRevision += 1;
    return {
      ...base,
      status: "succeeded",
      resolvedArguments: { target: PROBE_RESOLVED_TARGET },
      result: { target: PROBE_RESOLVED_TARGET },
      evidence: { nativeEvent: "probe_probe_resolve" },
      postcondition: { satisfied: true },
      worldRevision,
    };
  }
  if (payload.actionId === PROBE_ACTION_IDS.fail) {
    return {
      ...base,
      status: "failed",
      code: "probe_action_failed",
      evidence: { nativeEvent: "probe_probe_fail" },
      postcondition: { satisfied: false },
      worldRevision,
    };
  }
  if (payload.actionId === PROBE_ACTION_IDS.emitObservation) {
    return {
      ...base,
      status: "succeeded",
      evidence: { nativeEvent: "probe_emit_observation" },
      postcondition: { satisfied: true },
      worldRevision,
    };
  }
  if (payload.actionId === PROBE_ACTION_IDS.uncertain) {
    return {
      ...base,
      status: "uncertain",
      code: "probe_action_uncertain",
      postcondition: { satisfied: false },
      worldRevision,
    };
  }
  return {
    ...base,
    status: "rejected",
    code: "action_not_supported",
    postcondition: { satisfied: false },
    worldRevision,
  };
}

function handleSessionStop(message: SessionStopMessage): void {
  const stopSettled = {
    ...frameBase("stop.settled"),
    replyTo: message.requestId,
    payload: { stopEpoch: message.payload.stopEpoch, status: "cancelled" },
  };
  receiptsByKey.clear();
  const pending = pendingAction;
  pendingAction = undefined;
  if (pending === undefined) {
    writeFrame(stopSettled);
    return;
  }
  const payload = pending.message.payload;
  const receipt: ActionReceiptPayload = {
    actionId: payload.actionId,
    actionVersion: payload.actionVersion,
    catalogRevision: payload.catalogRevision,
    actionIdempotencyKey: payload.actionIdempotencyKey,
    ...(payload.programContext !== undefined ? { programContext: payload.programContext } : {}),
    status: "cancelled",
    code: "stopped_before_effect",
    postcondition: { satisfied: false },
    worldRevision,
  };
  cacheReceipt(payload, receipt);
  if (pending.behavior === "stall") {
    sendReceipt(pending.message.requestId, receipt);
    writeFrame(stopSettled);
    return;
  }
  writeFrame(stopSettled);
  setImmediate(() => sendReceipt(pending.message.requestId, receipt));
}

function handleObservationQuery(message: ObservationQueryMessage): void {
  if (!hasNegotiated("observation")) {
    sendError(message.requestId, "unsupported_capability", "observation capability was not negotiated");
    return;
  }
  if (boundSessionId === undefined || message.sessionId !== boundSessionId) {
    sendError(message.requestId, "invalid_state", "observation.query requires the bound session");
    return;
  }
  const { queryId, kind, parameters, cursor, minWorldRevision } = message.payload;
  if (!declaredObservationKinds.has(kind)) {
    sendError(message.requestId, "observation_kind_unsupported", "observation kind was not declared");
    return;
  }
  if (minWorldRevision !== undefined && minWorldRevision > worldRevision) {
    sendError(message.requestId, "stale_observation", "current world revision is below the freshness floor");
    return;
  }
  const rawLimit = parameters.limit ?? 2;
  if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 4) {
    sendError(message.requestId, "invalid_observation_parameters", "limit must be an integer between 1 and 4");
    return;
  }
  let offset = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || !cursor.startsWith(CURSOR_PREFIX)) {
      sendError(message.requestId, "invalid_cursor", "observation cursor is not recognized");
      return;
    }
    const parsedOffset = Number(cursor.slice(CURSOR_PREFIX.length));
    if (!Number.isSafeInteger(parsedOffset) || parsedOffset <= 0 || parsedOffset >= OBSERVATION_CELLS.length) {
      sendError(message.requestId, "invalid_cursor", "observation cursor is not recognized");
      return;
    }
    offset = parsedOffset;
  }
  const cells = OBSERVATION_CELLS.slice(offset, offset + rawLimit);
  const nextOffset = offset + cells.length;
  const hasMore = nextOffset < OBSERVATION_CELLS.length;
  const result: ObservationResultPayload = {
    queryId,
    kind,
    worldRevision,
    observedAt: "2026-12-20T00:00:00.000Z",
    data: { cells },
    rendered: `world observation: ${cells.join(",")}`,
    ...(hasMore ? { nextCursor: `${CURSOR_PREFIX}${nextOffset}`, hasMore: true } : { hasMore: false }),
  };
  writeFrame({
    ...frameBase("observation.result"),
    replyTo: message.requestId,
    payload: result,
  });
}

function handleSpeechDeliver(message: SpeechDeliverMessage): void {
  if (!hasNegotiated("speech")) {
    sendError(message.requestId, "unsupported_capability", "speech capability was not negotiated");
    return;
  }
  if (boundSessionId === undefined || message.sessionId !== boundSessionId) {
    sendError(message.requestId, "invalid_state", "speech.deliver requires the bound session");
    return;
  }
  const { deliveryId, text } = message.payload;
  let delivered: SpeechDeliveredPayload;
  if (text.includes("[refuse]")) {
    delivered = { deliveryId, status: "refused", reasonCode: "speech_refused_by_game" };
  } else if (text.length > speechLimitChars) {
    delivered = { deliveryId, status: "truncated", deliveredChars: speechLimitChars };
  } else {
    delivered = {
      deliveryId,
      status: "delivered",
      deliveredChars: text.length,
      renderedAs: "probe_bubble",
    };
  }
  writeFrame({
    ...frameBase("speech.delivered"),
    replyTo: message.requestId,
    payload: delivered,
  });
}

function handleMessage(message: GameAdapterWireMessage): void {
  if (message.type === "welcome") {
    acceptWelcome(message);
    return;
  }
  if (message.type === "session.bind") {
    bindSession(message);
    return;
  }
  if (message.type === "action.execute") {
    handleActionExecute(message);
    return;
  }
  if (message.type === "session.stop") {
    handleSessionStop(message);
    return;
  }
  if (message.type === "observation.query") {
    handleObservationQuery(message);
    return;
  }
  if (message.type === "speech.deliver") {
    handleSpeechDeliver(message);
    return;
  }
  sendError(message.requestId, "unsupported_capability", "fake adapter does not implement this message");
}

function start(): void {
  process.stderr.write("fake_adapter_started\n");
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", (line) => {
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new Error("fake_adapter_incoming_frame_not_json");
      }
      const validation = validateGameAdapterMessage(parsed);
      if (!validation.ok) {
        throw new Error(`fake_adapter_incoming_frame_invalid:${validation.reasons.join(",")}`);
      }
      handleMessage(parsed as GameAdapterWireMessage);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(`fake_adapter_failed:${detail}\n`);
      process.exitCode = 1;
    }
  });
  announceHello();
}

start();
