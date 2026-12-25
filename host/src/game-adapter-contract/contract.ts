import { type Static, Type } from "typebox";
import { Compile, type Validator } from "typebox/compile";

import { MAX_MESSAGE_BYTES } from "../bridge-protocol/frame.js";
import { TERMINAL_EXECUTION_STATES, type TerminalExecutionState } from "../terminal-execution-states.generated.js";

export const GAME_ADAPTER_PROTOCOL = "gamebuddy.adapter/v1" as const;
export const GAME_ADAPTER_PROTOCOL_VERSION = 1 as const;
export const GAME_ADAPTER_MAX_FRAME_BYTES = MAX_MESSAGE_BYTES;

export const GAME_ADAPTER_CAPABILITIES = Object.freeze([
  "install",
  "session",
  "action",
  "observation",
  "speech",
  "settings",
  "presentation",
] as const);
export type GameAdapterCapability = (typeof GAME_ADAPTER_CAPABILITIES)[number];

const Protocol = Type.Literal(GAME_ADAPTER_PROTOCOL);
const RequestId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_.:-]+$" });
const SessionId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_.:-]+$" });
const OpaqueId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_.:-]+$" });
const ActionId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-z][a-z0-9_.-]*$" });
const QueryKind = Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" });
const IsoTimestamp = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{1,9})?Z$",
});
const NonNegativeInt = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const PositiveInt = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const JsonObject = Type.Record(Type.String(), Type.Unknown());
const JsonValue = Type.Unknown();
const CapabilityVersion = Type.Literal(1);

const CapabilitySet = Type.Object(
  {
    install: Type.Optional(CapabilityVersion),
    session: Type.Optional(CapabilityVersion),
    action: Type.Optional(CapabilityVersion),
    observation: Type.Optional(CapabilityVersion),
    speech: Type.Optional(CapabilityVersion),
    settings: Type.Optional(CapabilityVersion),
    presentation: Type.Optional(CapabilityVersion),
  },
  { additionalProperties: false },
);

const AdapterLimits = Type.Object(
  {
    maxActionArgsBytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    maxSpeechChars: Type.Integer({ minimum: 1, maximum: 32_768 }),
  },
  { additionalProperties: false },
);

const ObservationKind = Type.Object(
  {
    kind: QueryKind,
    parameters: JsonObject,
    result: JsonObject,
  },
  { additionalProperties: false },
);

const ActionDescriptor = Type.Object(
  {
    id: ActionId,
    version: PositiveInt,
    title: Type.String({ minLength: 1, maxLength: 200 }),
    description: Type.String({ minLength: 1, maxLength: 2000 }),
    inputSchema: JsonObject,
    resultSchema: JsonObject,
    policyTags: Type.Array(Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" }), {
      maxItems: 16,
    }),
  },
  { additionalProperties: false },
);

const ProgramContext = Type.Object(
  {
    programId: OpaqueId,
    nodeId: OpaqueId,
  },
  { additionalProperties: false },
);

const Postcondition = Type.Object(
  {
    satisfied: Type.Boolean(),
  },
  { additionalProperties: false },
);

/** One schema per message so each discriminator stays a closed TypeBox object. */
export const GameAdapterSchemas = Object.freeze({
  Hello: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("hello"),
      requestId: RequestId,
      payload: Type.Object(
        {
          adapterId: OpaqueId,
          adapterVersion: Type.String({ minLength: 1, maxLength: 128 }),
          protocolVersion: Type.Literal(GAME_ADAPTER_PROTOCOL_VERSION),
          capabilities: CapabilitySet,
          observationKinds: Type.Array(ObservationKind, { maxItems: 64 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Welcome: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("welcome"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          adapterId: OpaqueId,
          negotiatedCapabilities: CapabilitySet,
          limits: AdapterLimits,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  SessionClaim: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("session.claim"),
      requestId: RequestId,
      payload: Type.Object(
        {
          integrationId: OpaqueId,
          saveId: OpaqueId,
          worldId: OpaqueId,
          playerId: OpaqueId,
          gameVersion: Type.String({ minLength: 1, maxLength: 128 }),
          modVersion: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  SessionBind: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("session.bind"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object({ sessionId: SessionId }, { additionalProperties: false }),
    },
    { additionalProperties: false },
  ),
  SessionReject: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("session.reject"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          code: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" }),
          detail: Type.String({ minLength: 1, maxLength: 512 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  CatalogPublish: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("catalog.publish"),
      requestId: RequestId,
      sessionId: SessionId,
      seq: PositiveInt,
      payload: Type.Object(
        {
          catalogRevision: PositiveInt,
          actions: Type.Array(ActionDescriptor, { maxItems: 256 }),
          limits: Type.Object(
            {
              maxConcurrentActions: Type.Integer({ minimum: 1, maximum: 64 }),
              maxInputBytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  ActionExecute: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("action.execute"),
      requestId: RequestId,
      sessionId: SessionId,
      payload: Type.Object(
        {
          actionId: ActionId,
          actionVersion: PositiveInt,
          catalogRevision: PositiveInt,
          arguments: JsonObject,
          actionIdempotencyKey: OpaqueId,
          programContext: Type.Optional(ProgramContext),
          deadlineMs: PositiveInt,
          stopEpoch: NonNegativeInt,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  ActionReceipt: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("action.receipt"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          actionId: ActionId,
          actionVersion: PositiveInt,
          catalogRevision: PositiveInt,
          actionIdempotencyKey: OpaqueId,
          programContext: Type.Optional(ProgramContext),
          status: TerminalExecutionStateSchema(),
          result: Type.Optional(JsonValue),
          resolvedArguments: Type.Optional(JsonObject),
          evidence: Type.Optional(JsonValue),
          postcondition: Type.Optional(Postcondition),
          worldRevision: NonNegativeInt,
          code: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-z][a-z0-9_]*$" })),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  SessionStop: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("session.stop"),
      requestId: RequestId,
      payload: Type.Object(
        {
          stopEpoch: NonNegativeInt,
          reason: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  StopSettled: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("stop.settled"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          stopEpoch: NonNegativeInt,
          status: TerminalExecutionStateSchema(),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  ObservationQuery: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("observation.query"),
      requestId: RequestId,
      sessionId: SessionId,
      payload: Type.Object(
        {
          queryId: OpaqueId,
          kind: QueryKind,
          parameters: JsonObject,
          cursor: Type.Optional(OpaqueId),
          deadlineMs: Type.Optional(PositiveInt),
          minWorldRevision: Type.Optional(NonNegativeInt),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  ObservationResult: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("observation.result"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          queryId: OpaqueId,
          kind: QueryKind,
          worldRevision: NonNegativeInt,
          observedAt: IsoTimestamp,
          data: JsonValue,
          rendered: Type.Optional(Type.String({ minLength: 1, maxLength: 16_384 })),
          nextCursor: Type.Optional(OpaqueId),
          hasMore: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Observation: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("observation"),
      requestId: RequestId,
      sessionId: SessionId,
      seq: PositiveInt,
      payload: Type.Object(
        {
          kind: QueryKind,
          worldRevision: NonNegativeInt,
          observedAt: IsoTimestamp,
          data: JsonValue,
          rendered: Type.Optional(Type.String({ minLength: 1, maxLength: 16_384 })),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  SpeechDeliver: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("speech.deliver"),
      requestId: RequestId,
      sessionId: SessionId,
      payload: Type.Object(
        {
          deliveryId: OpaqueId,
          text: Type.String({ minLength: 1, maxLength: 32_768 }),
          locale: Type.Optional(Type.String({ minLength: 2, maxLength: 32 })),
          mode: Type.Optional(Type.String({ minLength: 1, maxLength: 32, pattern: "^[a-z][a-z0-9_]*$" })),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  SpeechDelivered: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("speech.delivered"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          deliveryId: OpaqueId,
          status: Type.Union([
            Type.Literal("delivered"),
            Type.Literal("truncated"),
            Type.Literal("refused"),
            Type.Literal("failed"),
          ]),
          deliveredChars: Type.Optional(NonNegativeInt),
          reasonCode: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-z][a-z0-9_]*$" })),
          renderedAs: Type.Optional(Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" })),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Error: Type.Object(
    {
      protocol: Protocol,
      type: Type.Literal("error"),
      requestId: RequestId,
      replyTo: RequestId,
      payload: Type.Object(
        {
          code: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" }),
          detail: Type.String({ minLength: 1, maxLength: 512 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
});

function TerminalExecutionStateSchema() {
  return Type.Union(TERMINAL_EXECUTION_STATES.map((state) => Type.Literal(state)));
}

export const GameAdapterMessageSchema = Type.Union(Object.values(GameAdapterSchemas));
export type GameAdapterMessage = Static<typeof GameAdapterMessageSchema>;

export const GameAdapterValidators: Readonly<Record<keyof typeof GameAdapterSchemas, Validator>> = Object.freeze(
  Object.fromEntries(Object.entries(GameAdapterSchemas).map(([name, schema]) => [name, Compile(schema)])) as Record<
    keyof typeof GameAdapterSchemas,
    Validator
  >,
);

export type GameAdapterMessageDirection = "adapter_to_host" | "host_to_adapter" | "both";

/** Single authority for which side originates each closed message schema. */
export const GAME_ADAPTER_MESSAGE_DIRECTIONS: Readonly<
  Record<keyof typeof GameAdapterSchemas, GameAdapterMessageDirection>
> = Object.freeze({
  Hello: "adapter_to_host",
  Welcome: "host_to_adapter",
  SessionClaim: "adapter_to_host",
  SessionBind: "host_to_adapter",
  SessionReject: "host_to_adapter",
  CatalogPublish: "adapter_to_host",
  ActionExecute: "host_to_adapter",
  ActionReceipt: "adapter_to_host",
  SessionStop: "host_to_adapter",
  StopSettled: "adapter_to_host",
  ObservationQuery: "host_to_adapter",
  ObservationResult: "adapter_to_host",
  Observation: "adapter_to_host",
  SpeechDeliver: "host_to_adapter",
  SpeechDelivered: "adapter_to_host",
  Error: "both",
});

/** Validates one wire message against the closed union and returns the matched message name. */
const GAME_ADAPTER_SCHEMA_NAME_BY_MESSAGE_TYPE: ReadonlyMap<
  GameAdapterMessage["type"],
  keyof typeof GameAdapterSchemas
> = new Map(
  Object.entries(GameAdapterSchemas).map(([name, schema]) => {
    const literal = (schema as unknown as { properties?: { type?: { const?: unknown } } }).properties?.type?.const;
    if (typeof literal !== "string") throw new Error(`game_adapter_schema_type_literal_missing:${name}`);
    return [literal as GameAdapterMessage["type"], name as keyof typeof GameAdapterSchemas] as const;
  }),
);

/** The single authority for whether a closed wire message travels adapter-to-host, host-to-adapter, or either way. */
export function gameAdapterMessageDirection(type: GameAdapterMessage["type"]): GameAdapterMessageDirection {
  const schemaName = GAME_ADAPTER_SCHEMA_NAME_BY_MESSAGE_TYPE.get(type);
  if (schemaName === undefined) throw new Error(`game_adapter_message_type_unknown:${type}`);
  return GAME_ADAPTER_MESSAGE_DIRECTIONS[schemaName];
}

export function validateGameAdapterMessage(
  value: unknown,
): { ok: true; type: GameAdapterMessage["type"] } | { ok: false; reasons: readonly string[] } {
  if (value !== null && typeof value === "object") {
    let bytes: number;
    try {
      bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
    } catch {
      return { ok: false, reasons: ["game_adapter_message_not_json_serializable"] };
    }
    if (bytes > GAME_ADAPTER_MAX_FRAME_BYTES) {
      return { ok: false, reasons: ["game_adapter_message_exceeds_frame_bound"] };
    }
  }
  for (const validator of Object.values(GameAdapterValidators)) {
    if (validator.Check(value)) return { ok: true, type: (value as { type: GameAdapterMessage["type"] }).type };
  }
  return { ok: false, reasons: ["game_adapter_message_matches_no_closed_schema"] };
}

export function terminalExecutionStatesCovered(): readonly TerminalExecutionState[] {
  return TERMINAL_EXECUTION_STATES;
}
