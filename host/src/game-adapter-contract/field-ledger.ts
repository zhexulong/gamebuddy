export type GameAdapterFieldParty = "host" | "adapter" | "both";

export type GameAdapterFieldLedgerEntry = Readonly<{
  producer: GameAdapterFieldParty;
  consumers: readonly ("host" | "adapter")[];
  behavior: string;
  tests: readonly string[];
}>;

type FieldGroup = Readonly<{
  fields: readonly string[];
  producer: GameAdapterFieldParty;
  consumers: readonly ("host" | "adapter")[];
  behavior: string;
  tests: readonly string[];
}>;

const GROUPS: readonly FieldGroup[] = [
  {
    fields: [
      "protocol",
      "type",
      "requestId",
      "replyTo",
      "payload",
      "sessionId",
      "install",
      "session",
      "action",
      "observation",
      "speech",
      "settings",
      "presentation",
    ],
    producer: "both",
    consumers: ["host", "adapter"],
    behavior: "closed transport envelope, correlation and session binding on frames in both directions",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "core message schemas reject extra fields, wrong protocol and missing bound fields",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
  {
    fields: ["integrationId", "saveId", "worldId", "playerId", "gameVersion", "modVersion"],
    producer: "adapter",
    consumers: ["host"],
    behavior: "exact player-confirmed session claim bound to one durable world tuple",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "core message schemas reject extra fields, wrong protocol and missing bound fields",
    ],
  },
  {
    fields: [
      "adapterId",
      "limits",
      "kind",
      "parameters",
      "queryId",
      "actionId",
      "actionVersion",
      "catalogRevision",
      "actionIdempotencyKey",
      "programContext",
      "programId",
      "nodeId",
      "stopEpoch",
      "deliveryId",
      "code",
      "detail",
    ],
    producer: "both",
    consumers: ["host", "adapter"],
    behavior: "fields both sides originate or echo across correlated request/receipt and declaration flows",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "action and stop receipts accept exactly the generated terminal state vocabulary",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
  {
    fields: [
      "adapterVersion",
      "protocolVersion",
      "capabilities",
      "observationKinds",
      "result",
      "seq",
      "actions",
      "id",
      "version",
      "title",
      "description",
      "inputSchema",
      "resultSchema",
      "policyTags",
      "maxConcurrentActions",
      "maxInputBytes",
    ],
    producer: "adapter",
    consumers: ["host"],
    behavior: "adapter-originated identity, declarations, catalog and adapter limits sent to Host",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "adapter declarations enforce the supported closed schema subset",
      "catalog.publish payload and adapter hello observation kinds use the same closed subset",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
  {
    fields: ["negotiatedCapabilities", "maxActionArgsBytes", "maxSpeechChars"],
    producer: "host",
    consumers: ["adapter"],
    behavior: "Host-selected capability negotiation and legal limits for the adapter",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "core schema and exported vocabulary contain no game-specific names or extra capability",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
  {
    fields: ["arguments", "deadlineMs", "minWorldRevision", "cursor", "reason", "text", "locale", "mode"],
    producer: "host",
    consumers: ["adapter"],
    behavior: "Host-issued execution, STOP, observation query and speech delivery requests",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "observation query/result and speech delivery keep protocol-only envelopes",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
  {
    fields: [
      "status",
      "resolvedArguments",
      "evidence",
      "postcondition",
      "satisfied",
      "worldRevision",
      "observedAt",
      "data",
      "rendered",
      "nextCursor",
      "hasMore",
      "deliveredChars",
      "reasonCode",
      "renderedAs",
    ],
    producer: "adapter",
    consumers: ["host"],
    behavior: "adapter terminal receipts and observation/speech facts reported back to Host",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "action and stop receipts accept exactly the generated terminal state vocabulary",
      "observation query/result and speech delivery keep protocol-only envelopes",
      "message direction and field ledger ownership agree for every closed schema",
    ],
  },
];

export const GAME_ADAPTER_FIELD_LEDGER: Readonly<Record<string, GameAdapterFieldLedgerEntry>> = Object.freeze(
  Object.fromEntries(
    GROUPS.flatMap((group) =>
      group.fields.map((field) => [
        field,
        Object.freeze({
          producer: group.producer,
          consumers: group.consumers,
          behavior: group.behavior,
          tests: group.tests,
        }),
      ]),
    ),
  ),
);
