import type { Static } from "typebox";

import type { TerminalExecutionState } from "../terminal-execution-states.generated.js";
import type { GameAdapterSchemas } from "./contract.js";

type SchemaMap = typeof GameAdapterSchemas;
type SchemaStatic<K extends keyof SchemaMap> = Static<SchemaMap[K]>;

type CorrectTerminalStatus<M> = M extends { type: "action.receipt" | "stop.settled"; payload: infer P }
  ? Omit<M, "payload"> & { payload: Omit<P, "status"> & { status: TerminalExecutionState } }
  : M;

/**
 * The closed wire union derived from every exported schema. `GameAdapterMessage` in protocol.ts collapses to
 * `never` because `Type.Union(Object.values(...))` loses the schema tuple, and `ActionReceipt`/`StopSettled`
 * statuses collapse to `never` because `Type.Union(TERMINAL_EXECUTION_STATES.map(...))` does too. The
 * conformance fixture restores those two status fields from the same generated terminal-state vocabulary.
 */
export type GameAdapterWireMessage = {
  [K in keyof SchemaMap]: CorrectTerminalStatus<SchemaStatic<K>>;
}[keyof SchemaMap];

export type GameAdapterWireMessageOf<T extends GameAdapterWireMessage["type"]> = Extract<
  GameAdapterWireMessage,
  { type: T }
>;

export type ActionExecutePayload = GameAdapterWireMessageOf<"action.execute">["payload"];
export type ActionReceiptPayload = GameAdapterWireMessageOf<"action.receipt">["payload"];
export type CatalogPublishPayload = GameAdapterWireMessageOf<"catalog.publish">["payload"];
export type ObservationQueryPayload = GameAdapterWireMessageOf<"observation.query">["payload"];
/** @public */
export type ObservationPayload = GameAdapterWireMessageOf<"observation">["payload"];
/** @public */
/** @public */
export type ObservationResultPayload = GameAdapterWireMessageOf<"observation.result">["payload"];
export type SpeechDeliverPayload = GameAdapterWireMessageOf<"speech.deliver">["payload"];
/** @public */
export type SpeechDeliveredPayload = GameAdapterWireMessageOf<"speech.delivered">["payload"];
export type StopSettledPayload = GameAdapterWireMessageOf<"stop.settled">["payload"];
export type HelloPayload = GameAdapterWireMessageOf<"hello">["payload"];
export type WelcomePayload = GameAdapterWireMessageOf<"welcome">["payload"];

export const FAKE_ADAPTER_ID = "probe_adapter";
export const FAKE_ADAPTER_VERSION = "0.1.0";
export const FAKE_ADAPTER_SAVE_ID = "save-conformance-1";
export const FAKE_ADAPTER_WORLD_ID = "world-conformance-1";
export const FAKE_ADAPTER_PLAYER_ID = "player-conformance-1";
export const FAKE_ADAPTER_GAME_VERSION = "1.0.0";
export const FAKE_ADAPTER_SESSION_ID = "ses_conformance_1";
export const FAKE_ADAPTER_CAPABILITIES = Object.freeze({
  session: 1,
  action: 1,
  observation: 1,
  speech: 1,
} as const);
export const FAKE_ADAPTER_LIMITS: WelcomePayload["limits"] = Object.freeze({
  maxActionArgsBytes: 65_536,
  maxSpeechChars: 12,
});
export const FAKE_ADAPTER_CATALOG_LIMITS: CatalogPublishPayload["limits"] = Object.freeze({
  maxConcurrentActions: 1, // policy-anchor: host/src/game-adapter-contract/contract.ts maxConcurrentActions
  maxInputBytes: 65_536,
});

export const PROBE_ACTION_IDS = Object.freeze({
  move: "probe_move",
  resolve: "probe_resolve",
  fail: "probe_fail",
  stall: "probe_stall",
  uncertain: "probe_uncertain",
  lateReceipt: "probe_late_receipt",
  republish: "probe_republish_catalog",
  emitObservation: "probe_emit_observation",
  emitInvalidObservation: "probe_emit_invalid_observation",
  crash: "probe_crash",
} as const);

export const PROBE_OBSERVATION_KIND = "probe_cells";
export const PROBE_RESOLVED_TARGET = "resolved:north_tile";

type ObservationKindDeclaration = HelloPayload["observationKinds"][number];
type ActionDescriptorDeclaration = CatalogPublishPayload["actions"][number];

export const FAKE_ADAPTER_OBSERVATION_KINDS: readonly ObservationKindDeclaration[] = [
  {
    kind: PROBE_OBSERVATION_KIND,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 4 },
      },
    },
    result: {
      type: "object",
      additionalProperties: false,
      required: ["cells"],
      properties: {
        cells: { type: "array", items: { type: "string", minLength: 1, maxLength: 32 }, maxItems: 4 },
      },
    },
  },
];

export const FAKE_ADAPTER_ACTIONS: readonly ActionDescriptorDeclaration[] = [
  {
    id: PROBE_ACTION_IDS.move,
    version: 1,
    title: "Move actor",
    description: "Records one bounded world side effect.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["to"],
      properties: { to: { type: "string", minLength: 1, maxLength: 64 } },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { to: { type: "string" } },
    },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.resolve,
    version: 1,
    title: "Resolve target at execution",
    description: "Resolves an execution-time argument from live world state.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { target: { type: "string", resolvedAtExecution: true } },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { target: { type: "string" } },
    },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.fail,
    version: 1,
    title: "Fail action",
    description: "Terminates without a native side effect.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.stall,
    version: 1,
    title: "Stall until stop",
    description: "Keeps the action in flight until a STOP settles it.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.uncertain,
    version: 1,
    title: "Uncertain action",
    description: "Returns an uncertain terminal state that must never be retried automatically.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.lateReceipt,
    version: 1,
    title: "Late receipt action",
    description: "Keeps the action in flight until STOP settles, then reports its receipt after stop.settled.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: ["world_mutation"],
  },
  {
    id: PROBE_ACTION_IDS.republish,
    version: 1,
    title: "Republish catalog revision",
    description: "Publishes the next catalog revision while keeping the scheduled revision on the action receipt.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { catalogRevision: { type: "integer", minimum: 1 } },
    },
    policyTags: [],
  },
  {
    id: PROBE_ACTION_IDS.emitObservation,
    version: 1,
    title: "Emit an observation event",
    description: "Pushes one session-bound observation event before returning its receipt.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: [],
  },
  {
    id: PROBE_ACTION_IDS.emitInvalidObservation,
    version: 1,
    title: "Emit invalid observation event",
    description: "Pushes observation data that violates the declared result schema for Host refusal testing.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: [],
  },
  {
    id: PROBE_ACTION_IDS.crash,
    version: 1,
    title: "Crash action",
    description: "Records one side effect then terminates the adapter process before writing any receipt.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: ["world_mutation"],
  },
];

export type SideEffectRecord = Readonly<{
  actionId: string;
  actionIdempotencyKey: string;
  arguments: Record<string, unknown>;
}>;
