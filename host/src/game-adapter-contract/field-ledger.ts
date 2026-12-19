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
    fields: ["protocol", "type", "requestId", "replyTo", "payload", "sessionId"],
    producer: "both",
    consumers: ["host", "adapter"],
    behavior: "closed transport envelope, correlation and session binding",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "core message schemas reject extra fields, wrong protocol and missing bound fields",
    ],
  },
  {
    fields: [
      "adapterId",
      "adapterVersion",
      "protocolVersion",
      "capabilities",
      "negotiatedCapabilities",
      "observationKinds",
      "kind",
      "parameters",
      "result",
      "limits",
    ],
    producer: "adapter",
    consumers: ["host"],
    behavior: "capability and declared-kind negotiation with bounded limits",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "adapter declarations enforce the supported closed schema subset",
      "core schema and exported vocabulary contain no game-specific names or extra capability",
    ],
  },
  {
    fields: [
      "install",
      "session",
      "action",
      "observation",
      "speech",
      "settings",
      "presentation",
      "maxActionArgsBytes",
      "maxSpeechChars",
      "maxConcurrentActions",
      "maxInputBytes",
    ],
    producer: "both",
    consumers: ["host", "adapter"],
    behavior: "versioned capability/module selection and declared numeric limits",
    tests: ["core schema and exported vocabulary contain no game-specific names or extra capability"],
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
    fields: ["code", "detail"],
    producer: "both",
    consumers: ["host", "adapter"],
    behavior: "closed failure code and bounded diagnostic detail; never a terminal action state",
    tests: ["unknown message types fail closed with no fallback"],
  },
  {
    fields: [
      "seq",
      "catalogRevision",
      "actions",
      "id",
      "version",
      "title",
      "description",
      "inputSchema",
      "resultSchema",
      "policyTags",
    ],
    producer: "adapter",
    consumers: ["host"],
    behavior: "bounded action catalog and adapter-owned input/result schemas",
    tests: ["adapter declarations enforce the supported closed schema subset"],
  },
  {
    fields: [
      "actionId",
      "actionVersion",
      "arguments",
      "actionIdempotencyKey",
      "programContext",
      "programId",
      "nodeId",
      "deadlineMs",
      "stopEpoch",
    ],
    producer: "host",
    consumers: ["adapter"],
    behavior: "single-node action execution request, idempotency and Host program scheduling context",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "action and stop receipts accept exactly the generated terminal state vocabulary",
    ],
  },
  {
    fields: ["status", "resolvedArguments", "evidence", "postcondition", "satisfied", "worldRevision"],
    producer: "adapter",
    consumers: ["host"],
    behavior: "action receipt terminal state, resolved execution facts, evidence and postcondition",
    tests: [
      "core message schemas accept the closed happy-path frames",
      "action and stop receipts accept exactly the generated terminal state vocabulary",
    ],
  },
  {
    fields: ["reason"],
    producer: "host",
    consumers: ["adapter"],
    behavior: "bounded STOP reason carried to the game-safe settlement point",
    tests: ["action and stop receipts accept exactly the generated terminal state vocabulary"],
  },
  {
    fields: ["queryId", "minWorldRevision"],
    producer: "host",
    consumers: ["adapter"],
    behavior: "pull observation query identity and freshness floor",
    tests: ["observation query/result and speech delivery keep protocol-only envelopes"],
  },
  {
    fields: ["observedAt", "data", "rendered", "nextCursor", "hasMore"],
    producer: "adapter",
    consumers: ["host"],
    behavior: "bounded pull observation result with revision, opaque data and limited rendered world text",
    tests: ["observation query/result and speech delivery keep protocol-only envelopes"],
  },
  {
    fields: ["deliveryId", "text", "locale", "mode"],
    producer: "host",
    consumers: ["adapter"],
    behavior: "speech delivery request with Host-owned timing and content",
    tests: ["observation query/result and speech delivery keep protocol-only envelopes"],
  },
  {
    fields: ["deliveredChars", "reasonCode", "renderedAs"],
    producer: "adapter",
    consumers: ["host"],
    behavior: "honest delivered/truncated/refused/failed receipt from game rendering",
    tests: ["observation query/result and speech delivery keep protocol-only envelopes"],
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
