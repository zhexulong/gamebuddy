import type { Static } from "typebox";
import { isWorldFactSourceLabel, type WorldFact } from "../event-pump-contracts.js";
import {
  type GameAdapterSchemas,
  validateAdapterData,
  validateAdapterObservationKinds,
  validateGameAdapterMessage,
} from "../game-adapter-contract/index.js";

export const ADAPTER_OBSERVATION_SEMANTIC_KIND = "adapter_observation" as const;

export type AdapterObservationRefusalCode =
  | "host_closed"
  | "integration_admission_closed"
  | "run_terminated"
  | "stale_world_revision"
  | "event_pump_overflow";

export class GameAdapterObservationStaleError extends Error {
  public constructor(
    public readonly staleWorldRevision: number,
    public readonly lastAcceptedWorldRevision: number,
  ) {
    super(
      `adapter_observation_stale_world_revision:${String(staleWorldRevision)}<${String(lastAcceptedWorldRevision)}`,
    );
    this.name = "GameAdapterObservationStaleError";
  }
}

export type AdapterObservationIngressResult =
  | Readonly<{ accepted: true; fact: WorldFact }>
  | Readonly<{ accepted: false; reasonCode: AdapterObservationRefusalCode }>;

type HelloFrame = Static<typeof GameAdapterSchemas.Hello>;
type SessionBindFrame = Static<typeof GameAdapterSchemas.SessionBind>;
type ObservationFrame = Static<typeof GameAdapterSchemas.Observation>;

/**
 * The Host's admission door for one Contract-speaking adapter's observation stream.
 *
 * <p>
 * It holds only what the Contract declares: the `hello` adapter identity and observation-kind result schemas, and the
 * `session.bind` session id the Host issued. Every frame, result schema and data value is validated through the
 * Contract's own validators, so the Contract stays the single authority for the wire shape while this seam owns the
 * Host's admission policy: capability declared, source label legal for a fact, session bound, sequence monotonic, kind
 * declared, data valid against that declaration, and worldRevision not below the last accepted one.
 * </p>
 *
 * <p>
 * A valid observation whose `worldRevision` is strictly below the last accepted revision is a stale display/context
 * update: the frame is refused as `GameAdapterObservationStaleError` (never accepted as fact), but its sequence is
 * consumed and it is counted, so a later replay of the same seq is still refused by sequence monotonicity and the
 * Adapter keeps a live session instead of losing it over one late observation.
 * </p>
 */
export class GameAdapterObservationAdmission {
  readonly #adapterId: string;
  readonly #sessionId: string;
  readonly #observationKinds: ReadonlyMap<string, Record<string, unknown>>;
  #lastSeq = 0;
  #lastAcceptedWorldRevision: number | undefined;
  #staleObservations = 0;

  private constructor(
    adapterId: string,
    sessionId: string,
    observationKinds: ReadonlyMap<string, Record<string, unknown>>,
  ) {
    this.#adapterId = adapterId;
    this.#sessionId = sessionId;
    this.#observationKinds = observationKinds;
  }

  static fromHandshake(input: Readonly<{ hello: unknown; sessionBind: unknown }>): GameAdapterObservationAdmission {
    const helloValidation = validateGameAdapterMessage(input.hello);
    if (!helloValidation.ok) {
      throw new Error(`adapter_observation_hello_invalid:${helloValidation.reasons.join(",")}`);
    }
    if (helloValidation.type !== "hello") throw new Error("adapter_observation_hello_invalid:not_hello");
    const hello = input.hello as HelloFrame;
    if (!isWorldFactSourceLabel(hello.payload.adapterId)) {
      throw new Error(`adapter_observation_source_invalid:${hello.payload.adapterId}`);
    }
    const observationDeclared = hello.payload.capabilities.observation === 1;
    if (!observationDeclared && hello.payload.observationKinds.length > 0) {
      throw new Error("adapter_observation_capability_not_declared");
    }
    const kindIssues = validateAdapterObservationKinds(hello.payload.observationKinds);
    if (kindIssues.length > 0) {
      throw new Error(
        `adapter_observation_kinds_invalid:${kindIssues
          .slice(0, 4)
          .map((issue) => `${issue.path}:${issue.code}`)
          .join(",")}`,
      );
    }
    const bindValidation = validateGameAdapterMessage(input.sessionBind);
    if (!bindValidation.ok) {
      throw new Error(`adapter_observation_session_bind_invalid:${bindValidation.reasons.join(",")}`);
    }
    if (bindValidation.type !== "session.bind") {
      throw new Error("adapter_observation_session_bind_invalid:not_session_bind");
    }
    const sessionBind = input.sessionBind as SessionBindFrame;
    const kinds = new Map<string, Record<string, unknown>>();
    for (const declaration of hello.payload.observationKinds) kinds.set(declaration.kind, declaration.result);
    return new GameAdapterObservationAdmission(hello.payload.adapterId, sessionBind.payload.sessionId, kinds);
  }

  get adapterId(): string {
    return this.#adapterId;
  }

  get boundSessionId(): string {
    return this.#sessionId;
  }

  /** How many valid observations were refused because their worldRevision lagged the accepted one. */
  get staleObservations(): number {
    return this.#staleObservations;
  }

  /** The worldRevision of the latest accepted observation, or undefined before the first admission. */
  get lastAcceptedWorldRevision(): number | undefined {
    return this.#lastAcceptedWorldRevision;
  }

  admit(frame: unknown): WorldFact {
    const validation = validateGameAdapterMessage(frame);
    if (!validation.ok) {
      throw new Error(`adapter_observation_frame_invalid:${validation.reasons.join(",")}`);
    }
    if (validation.type !== "observation") {
      throw new Error(`adapter_observation_frame_not_observation:${validation.type}`);
    }
    const observation = frame as ObservationFrame;
    if (observation.sessionId !== this.#sessionId) {
      throw new Error(`adapter_observation_session_mismatch:${observation.sessionId}`);
    }
    if (observation.seq <= this.#lastSeq) {
      throw new Error(`adapter_observation_sequence_not_monotonic:${String(observation.seq)}`);
    }
    const resultSchema = this.#observationKinds.get(observation.payload.kind);
    if (resultSchema === undefined) {
      throw new Error(`adapter_observation_kind_undeclared:${observation.payload.kind}`);
    }
    const dataIssues = validateAdapterData(resultSchema, observation.payload.data, "$.payload.data");
    if (dataIssues.length > 0) {
      throw new Error(
        `adapter_observation_data_invalid:${dataIssues
          .slice(0, 4)
          .map((issue) => `${issue.path}:${issue.code}`)
          .join(",")}`,
      );
    }
    if (
      this.#lastAcceptedWorldRevision !== undefined &&
      observation.payload.worldRevision < this.#lastAcceptedWorldRevision
    ) {
      this.#lastSeq = observation.seq;
      this.#staleObservations += 1;
      throw new GameAdapterObservationStaleError(observation.payload.worldRevision, this.#lastAcceptedWorldRevision);
    }
    const eventId = `${this.#adapterId}:observation:${this.#sessionId}:${String(observation.seq)}`;
    const payload = Object.freeze({
      kind: observation.payload.kind,
      worldRevision: observation.payload.worldRevision,
      observedAt: observation.payload.observedAt,
      data: observation.payload.data,
      ...(observation.payload.rendered === undefined ? {} : { rendered: observation.payload.rendered }),
    });
    const occurredAtMs = Date.parse(observation.payload.observedAt);
    const fact: WorldFact = Object.freeze({
      source: this.#adapterId,
      kind: "world_fact" as const,
      eventId,
      sourceEventId: eventId,
      correlationId: observation.requestId,
      revision: observation.payload.worldRevision,
      ...(Number.isFinite(occurredAtMs) ? { occurredAtMs } : {}),
      semanticKind: ADAPTER_OBSERVATION_SEMANTIC_KIND,
      payload,
    });
    this.#lastSeq = observation.seq;
    this.#lastAcceptedWorldRevision = observation.payload.worldRevision;
    return fact;
  }
}
