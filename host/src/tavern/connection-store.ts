import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { hostDiagnosticErrorFields, recordHostDiagnostic } from "../bootstrap/wire/desktop-diagnostic-log.internal.js";
import { atomicWriteFile, withPathLock } from "../path-lock.js";
import { readStrictJsonFile } from "../strict-json-reader.js";
import type { CompanionThinkingLevel } from "../model-thinking-levels.generated.js";
import { COMPANION_THINKING_LEVELS } from "../model-thinking-levels.generated.js";
import { PLAYER_MODEL_ID_PATTERN } from "../runtime-identity.js";
import {
  TAVERN_MODEL_LISTING_LIMIT,
  TavernConnectionReadinessV1Schema,
  type TavernConnectionReadinessV1,
} from "./browser-contract/index.js";
import {
  acceptsPlayerModel,
  catalogModel,
  catalogProvider,
  isAllowedThinkingLevel,
  isTavernPiApi,
  type TavernCatalogProvider,
  type TavernPiApi,
} from "./provider-catalog.js";

/**
 * Durable player connection records and the write-only credential store for
 * the Tavern management surface (design/28 §5.2).
 *
 * Three files, three roles, one owner:
 *
 * - `<agentDir>/tavern-connections.json` holds the records and the single
 *   active selection. It never holds a credential: a record keeps only the
 *   opaque `connectionId`, the catalog provider id, the player's own base URL
 *   and model id, the thinking level, and the last probe outcome.
 * - `<agentDir>/auth.json` is the embedded Pi runtime's own credential store,
 *   keyed by `piProviderId` because that is the key Pi resolves a credential
 *   under. It is one slot per provider, not one per connection.
 * - `<agentDir>/tavern-connection-keys.json` is the Host-owned per-connection
 *   key store, keyed by `connectionId`. It exists because the two stores answer
 *   two different questions: Pi asks "what key authenticates this provider",
 *   and this surface asks "what key did the player enter for this connection".
 *   Two escape-hatch connections to the SAME provider share one Pi provider id,
 *   so writing both keys into `auth.json` would let the second create silently
 *   overwrite the first and leave the first connection probing with the
 *   second's credential. The per-connection file is what makes multi-connection
 *   support correct; it is not a duplicate of Pi's store and cannot be merged
 *   back into it.
 *
 * Both files hold a long-lived plaintext credential for a local single-user
 * agent, so neither may ever be carried by an exportable artifact
 * (`tools/check-credential-export-isolation.mjs` derives both from this module
 * and fails a copy/archive module that could include either).
 *
 * Every mutation runs under the connection document's path lock, so the
 * GameBuddy-owned writers serialize; the credential file is replaced by an
 * atomic rename and keeps every unrelated provider entry Pi stored.
 */

/**
 * The readiness a stored record holds. The wire contract declares the four values; this store derives the
 * type from that declaration rather than restating the union, so the record a probe writes and the row a
 * panel reads cannot disagree about what a readiness is.
 */
export type TavernConnectionReadiness = TavernConnectionReadinessV1;

/**
 * Closed, audit-safe probe outcome. It is the exact vocabulary a player notice
 * may render; no raw provider error, status text, header or body is ever
 * carried out of the probe.
 */
export type TavernConnectionProbeFailure =
  | "invalid_endpoint"
  | "not_configured"
  | "unauthorized"
  | "not_found"
  | "rate_limited"
  | "endpoint_error"
  | "unreachable"
  | "timeout"
  | "invalid_response";

/**
 * The endpoint's own model listing, as the last probe published it: bounded and sanitised by the
 * probe, null when that probe read none. It is a player-readable fact about the endpoint, never a
 * claim that any of these models will answer.
 */
export type TavernConnectionProbeModelIds = readonly string[] | null;

export type TavernConnectionProbeResult =
  | Readonly<{ outcome: "ready"; modelIds: readonly string[] }>
  | Readonly<{ outcome: "failed"; failure: TavernConnectionProbeFailure; modelIds: TavernConnectionProbeModelIds }>;

export type TavernConnectionRecord = Readonly<{
  /** Opaque write handle; never rendered as ordinary UI text. */
  connectionId: string;
  providerId: string;
  /** Player-supplied endpoint fact (escape hatch only); null for catalog endpoints. */
  baseUrl: string | null;
  /** Player-supplied API shape fact (escape hatch only); null when the entry pins it. */
  apiShape: TavernPiApi | null;
  modelId: string;
  thinkingLevel: CompanionThinkingLevel;
  readiness: TavernConnectionReadiness;
  failure: TavernConnectionProbeFailure | null;
  /** The endpoint's own model listing from the last probe, or null when it read none. */
  modelIds: TavernConnectionProbeModelIds;
  /**
   * Whether this connection needs a credential. Stated by the player for a self-hosted endpoint and
   * always true for a curated provider; it is what lets a keyless record exist without making
   * "no key" mean "no probe": the probe reads this same fact.
   */
  apiKeyRequired: boolean;
  lastCheckedAtMs: number | null;
}>;

export type TavernConnectionDocument = Readonly<{
  revision: number;
  activeConnectionId: string | null;
  connections: readonly TavernConnectionRecord[];
}>;

export type TavernConnectionDraftInput = Readonly<{
  providerId: string;
  apiKey: string | null;
  baseUrl: string | null;
  apiShape: string | null;
  modelId: string | null;
  /**
   * The player's stated credential requirement, for an entry that declares it. Absent/null means
   * they stated nothing, and a credential is then required - never silently optional.
   */
  apiKeyRequired?: boolean | null;
}>;

/** One connection-store mutation: the next document plus its credential side effect. */
type TavernConnectionMutation = Readonly<{
  document: TavernConnectionDocument;
  /** Provider-store entry to write, when this mutation submitted a credential. */
  credentials?: Readonly<{ piProviderId: string; apiKey: string }>;
  /** Per-connection key to write, when this mutation submitted a credential. */
  connectionKey?: Readonly<{ connectionId: string; apiKey: string }>;
  /** Provider-store entry to drop, when this mutation removed the last connection that owned its slot. */
  removeCredential?: Readonly<{ piProviderId: string; connectionId: string }>;
  /** Per-connection key to drop, when this mutation removed a connection. */
  removeConnectionKey?: string;
}>;

export class TavernConnectionRevisionConflict extends Error {
  constructor() {
    super("tavern_connection_revision_conflict");
  }
}

export class TavernConnectionInputError extends Error {
  constructor(readonly reason: TavernConnectionInputReason) {
    super(reason);
  }
}

export type TavernConnectionInputReason =
  | "provider_unknown"
  | "api_key_required"
  | "api_key_not_accepted"
  | "base_url_required"
  | "base_url_not_accepted"
  | "invalid_base_url"
  | "api_shape_required"
  | "api_shape_not_accepted"
  | "invalid_api_shape"
  | "model_not_allowed"
  | "invalid_model_id"
  | "thinking_level_not_allowed"
  | "not_found"
  | "not_ready"
  | "active_connection_cannot_be_removed"
  | "connection_limit_reached";

const SCHEMA_VERSION = 1;
const CONNECTION_DOCUMENT_FILE = "tavern-connections.json";
const CONNECTION_KEYS_FILE = "tavern-connection-keys.json";
const AUTH_FILE = "auth.json";
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_CONNECTIONS = 16;
const MAX_API_KEY_LENGTH = 4096;
const MAX_BASE_URL_LENGTH = 512;

export function connectionDocumentPath(agentDir: string): string {
  return join(agentDir, CONNECTION_DOCUMENT_FILE);
}
export function connectionAuthPath(agentDir: string): string {
  return join(agentDir, AUTH_FILE);
}
export function connectionKeysPath(agentDir: string): string {
  return join(agentDir, CONNECTION_KEYS_FILE);
}

/**
 * Bounded player-supplied endpoint. Only an absolute http(s) URL without
 * credentials or fragment is accepted; the trailing slash is dropped so one
 * endpoint has exactly one spelling. A query string is refused by default — a
 * catalog endpoint is Host-owned and never carries one — and admitted only for
 * the escape hatch, whose endpoint (an Azure-style `?api-version=…` route, say)
 * may require it.
 */
export function normalizePlayerBaseUrl(value: unknown, allowQuery = false): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_BASE_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hash !== "") return null;
  if (url.search !== "" && !allowQuery) return null;
  if (url.hostname === "") return null;
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}${url.search}`;
}

export class TavernConnectionStore {
  constructor(private readonly agentDir: string) {}

  get documentPath(): string {
    return connectionDocumentPath(this.agentDir);
  }

  async read(): Promise<TavernConnectionDocument> {
    return await this.load();
  }

  /** Creates one draft record and writes its credential into the Pi provider store. */
  async create(input: TavernConnectionDraftInput): Promise<TavernConnectionDocument> {
    const provider = catalogProvider(input.providerId);
    if (provider === null) throw new TavernConnectionInputError("provider_unknown");
    const baseUrl = this.resolveBaseUrl(provider, input.baseUrl);
    const apiShape = this.resolveApiShape(provider, input.apiShape);
    const modelId = this.resolveModelId(provider, input.modelId);
    const credential = this.resolveCredential(provider, input.apiKey, input.apiKeyRequired ?? null);
    return await this.mutate((current) => {
      if (current.connections.length >= MAX_CONNECTIONS)
        throw new TavernConnectionInputError("connection_limit_reached");
      const connectionId = randomBytes(32).toString("base64url");
      const record: TavernConnectionRecord = Object.freeze({
        connectionId,
        providerId: provider.providerId,
        baseUrl,
        apiShape,
        modelId,
        // The level the named model declares for itself; a model we never listed has no declared
        // vocabulary of its own, so the runtime's own default applies rather than a curated guess.
        thinkingLevel: catalogModel(provider, modelId)?.defaultThinkingLevel ?? "high",
        readiness: "configured",
        failure: null,
        modelIds: null,
        apiKeyRequired: credential.apiKeyRequired,
        lastCheckedAtMs: null,
      });
      return {
        document: { ...current, connections: [...current.connections, record] },
        ...(credential.apiKey === null
          ? {}
          : {
              // Pi's provider store keeps its single provider-key slot; the
              // per-connection key file keeps every connection's own key so two
              // escape-hatch records for the same provider do not overwrite
              // each other's credential (design/28 §5.3: each player-supplied
              // endpoint has its own credential).
              connectionKey: { connectionId, apiKey: credential.apiKey },
              credentials: { piProviderId: provider.piProviderId, apiKey: credential.apiKey },
            }),
      };
    });
  }

  /**
   * Records one probe outcome for an existing connection, together with the listing that probe
   * published. One rule, no merging: the record's `modelIds` is what the LAST probe read, so a
   * probe that read none leaves null rather than a stale list the player would read as current.
   */
  async recordProbe(connectionId: string, result: TavernConnectionProbeResult): Promise<TavernConnectionDocument> {
    return await this.mutate((current) => {
      const record = requireConnection(current, connectionId);
      const next: TavernConnectionRecord = Object.freeze({
        ...record,
        readiness: result.outcome === "ready" ? "ready" : "failed",
        failure: result.outcome === "ready" ? null : result.failure,
        modelIds: result.modelIds,
        lastCheckedAtMs: Date.now(),
      });
      return { document: replaceConnection(current, next) };
    });
  }

  /**
   * Selects the model/thinking level for one record. A catalog model is checked against its own
   * declared levels; a model the player typed is bounded only by the model id ceiling, because
   * whether the endpoint serves it is the probe's answer, not this store's.
   *
   * The invariant this leaves standing is the one the probe protects: a record can never BE `ready`
   * while naming a model the endpoint did not offer, so a typed id that the endpoint does not serve
   * fails `not_found` and the record can never be activated. A changed model still withdraws
   * readiness until it is probed again.
   */
  async selectModel(
    connectionId: string,
    expectedRevision: number,
    modelId: string,
    thinkingLevel: CompanionThinkingLevel,
  ): Promise<TavernConnectionDocument> {
    return await this.mutate((current) => {
      const record = requireConnection(current, connectionId);
      const provider = catalogProvider(record.providerId);
      if (provider === null) throw new TavernConnectionInputError("provider_unknown");
      const model = catalogModel(provider, modelId);
      if (model === null) {
        if (!acceptsPlayerModel(provider) || !PLAYER_MODEL_ID_PATTERN.test(modelId))
          throw new TavernConnectionInputError("model_not_allowed");
        if (!isDurableThinkingLevel(thinkingLevel)) throw new TavernConnectionInputError("thinking_level_not_allowed");
        return {
          document: replaceConnection(
            current,
            Object.freeze({ ...record, modelId, thinkingLevel, readiness: "configured", failure: null }),
          ),
        };
      }
      if (!isAllowedThinkingLevel(model, thinkingLevel))
        throw new TavernConnectionInputError("thinking_level_not_allowed");
      // The previous probe proved the previous model answered; a different
      // model may not answer at all, so readiness is withdrawn until the new
      // selection is probed.
      const changed = record.modelId !== modelId || record.thinkingLevel !== thinkingLevel;
      return {
        document: replaceConnection(
          current,
          Object.freeze({
            ...record,
            modelId,
            thinkingLevel,
            ...(changed ? { readiness: "configured" as const, failure: null } : {}),
          }),
        ),
      };
    }, expectedRevision);
  }

  async activate(connectionId: string, expectedRevision: number): Promise<TavernConnectionDocument> {
    return await this.mutate((current) => {
      const record = requireConnection(current, connectionId);
      if (record.readiness !== "ready") throw new TavernConnectionInputError("not_ready");
      return { document: { ...current, activeConnectionId: connectionId } };
    }, expectedRevision);
  }

  /** Removes an inactive record together with its stored credential. */
  async remove(connectionId: string, expectedRevision: number): Promise<TavernConnectionDocument> {
    return await this.mutate((current) => {
      const record = requireConnection(current, connectionId);
      if (current.activeConnectionId === connectionId)
        throw new TavernConnectionInputError("active_connection_cannot_be_removed");
      const provider = catalogProvider(record.providerId);
      const connections = current.connections.filter((entry) => entry.connectionId !== connectionId);
      const slotSharedBySurvivor =
        provider !== null &&
        connections.some((entry) => catalogProvider(entry.providerId)?.piProviderId === provider.piProviderId);
      return {
        document: { ...current, connections },
        ...(provider === null || provider.environmentVariable !== null
          ? {}
          : {
              ...(slotSharedBySurvivor
                ? {}
                : { removeCredential: { piProviderId: provider.piProviderId, connectionId } }),
              removeConnectionKey: connectionId,
            }),
      };
    }, expectedRevision);
  }

  /** The one active record, or null while no player connection is selected. */
  async active(): Promise<TavernConnectionRecord | null> {
    const document = await this.load();
    return document.connections.find((entry) => entry.connectionId === document.activeConnectionId) ?? null;
  }

  /** The API key or environment credential the probe and activation resolve. */
  async credentialFor(record: TavernConnectionRecord): Promise<string | null> {
    const provider = catalogProvider(record.providerId);
    if (provider === null) return null;
    if (provider.environmentVariable !== null) {
      const value = process.env[provider.environmentVariable];
      return typeof value === "string" && value.length > 0 ? value : null;
    }
    // The per-connection key is the only authority for a stored credential. The
    // Pi provider slot is one key shared by every same-provider connection, so
    // reading it here would hand a connection a sibling's or a foreign key.
    const keys = await this.loadConnectionKeys();
    const ownKey = keys[record.connectionId];
    return typeof ownKey === "string" && ownKey.length > 0 ? ownKey : null;
  }

  private resolveBaseUrl(provider: TavernCatalogProvider, value: string | null): string | null {
    if (provider.baseUrl !== null) {
      if (value !== null) throw new TavernConnectionInputError("base_url_not_accepted");
      return null;
    }
    if (value === null) throw new TavernConnectionInputError("base_url_required");
    const normalized = normalizePlayerBaseUrl(value, provider.escapeHatch);
    if (normalized === null) throw new TavernConnectionInputError("invalid_base_url");
    return normalized;
  }

  /**
   * The API shape the emitted Pi provider entry will carry. A catalog entry
   * pins its own, so a submitted value is refused; the escape hatch has none
   * and requires the player's one exact shape from Pi's adapter set.
   */
  private resolveApiShape(provider: TavernCatalogProvider, value: string | null): TavernPiApi | null {
    if (provider.piApi !== null) {
      if (value !== null) throw new TavernConnectionInputError("api_shape_not_accepted");
      return null;
    }
    if (value === null) throw new TavernConnectionInputError("api_shape_required");
    if (!isTavernPiApi(value)) throw new TavernConnectionInputError("invalid_api_shape");
    return value;
  }

  /**
   * The model this record will name. A provider the player configures must be TOLD one - our curated
   * ids are suggestions, so none of them is ever substituted for a model the player did not name,
   * and the endpoint's own listing (read by the probe) is what settles whether the id exists. Only
   * the operator-managed environment entry, whose model the player does not choose, takes its
   * entry's own first model.
   */
  private resolveModelId(provider: TavernCatalogProvider, value: string | null): string {
    if (acceptsPlayerModel(provider)) {
      if (value === null || !PLAYER_MODEL_ID_PATTERN.test(value))
        throw new TavernConnectionInputError("invalid_model_id");
      return value;
    }
    if (value !== null && catalogModel(provider, value) === null)
      throw new TavernConnectionInputError("model_not_allowed");
    const model = value === null ? provider.allowedPlayerModels[0] : catalogModel(provider, value);
    if (model === null || model === undefined) throw new TavernConnectionInputError("model_not_allowed");
    return model.modelId;
  }

  /**
   * One fact in two halves, because the record and the probe have to agree about it: the credential
   * to use, and whether this connection needs one at all.
   *
   * An endpoint that needs no credential is the case this exists for (a local Ollama/LM Studio/
   * vLLM server). Only an entry that declares `apiKeyRequired` may receive the player's answer, and
   * only their `false` admits a keyless record; every other provider - the curated public ones and
   * the operator-managed environment entry - requires one, so `api_key_required` still fires there.
   */
  private resolveCredential(
    provider: TavernCatalogProvider,
    value: string | null,
    statedRequired: boolean | null,
  ): Readonly<{ apiKey: string | null; apiKeyRequired: boolean }> {
    // An environment-provided credential is never submitted, stored or shown.
    if (provider.environmentVariable !== null) {
      if (value !== null || statedRequired !== null) throw new TavernConnectionInputError("api_key_not_accepted");
      return { apiKey: null, apiKeyRequired: true };
    }
    if (!provider.setupFields.includes("apiKey")) {
      if (value !== null || statedRequired !== null) throw new TavernConnectionInputError("api_key_not_accepted");
      return { apiKey: null, apiKeyRequired: false };
    }
    const apiKeyRequired = provider.setupFields.includes("apiKeyRequired") ? statedRequired !== false : true;
    if (value === null) {
      if (apiKeyRequired) throw new TavernConnectionInputError("api_key_required");
      return { apiKey: null, apiKeyRequired: false };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_API_KEY_LENGTH)
      throw new TavernConnectionInputError("api_key_required");
    if (hasUnpairedUtf16Surrogate(trimmed)) throw new TavernConnectionInputError("api_key_required");
    // A key was supplied, so this connection needs one whatever the player said about the field.
    return { apiKey: trimmed, apiKeyRequired: true };
  }

  private async mutate(
    change: (current: TavernConnectionDocument) => TavernConnectionMutation,
    expectedRevision?: number,
  ): Promise<TavernConnectionDocument> {
    return await withPathLock(this.documentPath, async () => {
      const current = await this.load();
      if (expectedRevision !== undefined && current.revision !== expectedRevision)
        throw new TavernConnectionRevisionConflict();
      const result = change(current);
      const next: TavernConnectionDocument = Object.freeze({ ...result.document, revision: current.revision + 1 });
      const snapshots = {
        document: await snapshotFile(this.documentPath),
        auth: await snapshotFile(connectionAuthPath(this.agentDir)),
        keys: await snapshotFile(connectionKeysPath(this.agentDir)),
      };
      let documentWritten = false;
      try {
        await writeAtomically(this.documentPath, serialize(next));
        documentWritten = true;
        const readBack = await this.load();
        if (JSON.stringify(readBack) !== JSON.stringify(next)) throw new Error("tavern_connection_readback_mismatch");
        if (
          result.credentials !== undefined ||
          result.removeCredential !== undefined ||
          result.connectionKey !== undefined ||
          result.removeConnectionKey !== undefined
        ) {
          await this.updateCredentials(
            result.credentials,
            result.removeCredential,
            result.connectionKey,
            result.removeConnectionKey,
          );
        }
        return readBack;
      } catch (error) {
        if (documentWritten) {
          await restoreFile(this.documentPath, snapshots.document).catch(() => undefined);
          await restoreFile(connectionAuthPath(this.agentDir), snapshots.auth).catch(() => undefined);
          await restoreFile(connectionKeysPath(this.agentDir), snapshots.keys).catch(() => undefined);
        }
        throw error;
      }
    });
  }

  private async updateCredentials(
    write: Readonly<{ piProviderId: string; apiKey: string }> | undefined,
    removeProvider: Readonly<{ piProviderId: string; connectionId: string }> | undefined,
    connectionKey: Readonly<{ connectionId: string; apiKey: string }> | undefined,
    removeConnectionKey: string | undefined,
  ): Promise<void> {
    const credentials = await this.loadCredentials();
    const keys = await this.loadConnectionKeys();
    const next: Record<string, unknown> = { ...credentials };
    let credentialsChanged = false;
    if (
      removeProvider !== undefined &&
      providerSlotMatchesOwnCredential(credentials[removeProvider.piProviderId], keys[removeProvider.connectionId])
    ) {
      delete next[removeProvider.piProviderId];
      credentialsChanged = true;
    }
    if (write !== undefined) {
      next[write.piProviderId] = { type: "api_key", key: write.apiKey };
      credentialsChanged = true;
    }
    if (credentialsChanged) await atomicWriteFile(connectionAuthPath(this.agentDir), JSON.stringify(next, null, 2));
    // The per-connection key file is Host-owned: one entry per connection, so
    // same-provider connections keep their own credential regardless of the
    // Pi provider slot (which is intentionally a single key for the runtime).
    const nextKeys: Record<string, unknown> = { ...keys };
    let keysChanged = false;
    if (removeConnectionKey !== undefined && Object.hasOwn(nextKeys, removeConnectionKey)) {
      delete nextKeys[removeConnectionKey];
      keysChanged = true;
    }
    if (connectionKey !== undefined) {
      nextKeys[connectionKey.connectionId] = connectionKey.apiKey;
      keysChanged = true;
    }
    if (keysChanged) await atomicWriteFile(connectionKeysPath(this.agentDir), JSON.stringify(nextKeys, null, 2));
  }

  private async loadConnectionKeys(): Promise<Record<string, unknown>> {
    try {
      const value = await readStrictJsonFile(connectionKeysPath(this.agentDir));
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("invalid_tavern_connection_keys");
      return value as Record<string, unknown>;
    } catch (error) {
      if (isNotFound(error)) return {};
      recordHostDiagnostic({
        level: "error",
        component: "tavern_connection_store",
        event: "keys_load_failed",
        code: "invalid_tavern_connection_keys",
        ...hostDiagnosticErrorFields(error),
      });
      throw new Error("invalid_tavern_connection_keys");
    }
  }

  private async loadCredentials(): Promise<Record<string, unknown>> {
    try {
      const value = await readStrictJsonFile(connectionAuthPath(this.agentDir));
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("invalid_tavern_auth_store");
      // The file is Pi's; entries this surface does not own are preserved verbatim.
      return value as Record<string, unknown>;
    } catch (error) {
      if (isNotFound(error)) return {};
      recordHostDiagnostic({
        level: "error",
        component: "tavern_connection_store",
        event: "auth_load_failed",
        code: "invalid_tavern_auth_store",
        ...hostDiagnosticErrorFields(error),
      });
      throw new Error("invalid_tavern_auth_store");
    }
  }

  private async load(): Promise<TavernConnectionDocument> {
    try {
      return validateDocument(await readStrictJsonFile(this.documentPath));
    } catch (error) {
      if (isNotFound(error)) return EMPTY_DOCUMENT;
      recordHostDiagnostic({
        level: "error",
        component: "tavern_connection_store",
        event: "load_failed",
        code: "invalid_tavern_connection_store",
        ...hostDiagnosticErrorFields(error),
      });
      throw new Error("invalid_tavern_connection_store");
    }
  }
}

const EMPTY_DOCUMENT: TavernConnectionDocument = Object.freeze({
  revision: 0,
  activeConnectionId: null,
  connections: Object.freeze([]),
});

function requireConnection(document: TavernConnectionDocument, connectionId: string): TavernConnectionRecord {
  const record = document.connections.find((entry) => entry.connectionId === connectionId);
  if (record === undefined) throw new TavernConnectionInputError("not_found");
  return record;
}

function replaceConnection(
  document: TavernConnectionDocument,
  record: TavernConnectionRecord,
): TavernConnectionDocument {
  return {
    ...document,
    connections: document.connections.map((entry) => (entry.connectionId === record.connectionId ? record : entry)),
  };
}

function serialize(document: TavernConnectionDocument): string {
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    revision: document.revision,
    activeConnectionId: document.activeConnectionId,
    connections: document.connections.map((entry) => ({
      connectionId: entry.connectionId,
      providerId: entry.providerId,
      baseUrl: entry.baseUrl,
      apiShape: entry.apiShape,
      modelId: entry.modelId,
      thinkingLevel: entry.thinkingLevel,
      readiness: entry.readiness,
      failure: entry.failure,
      modelIds: entry.modelIds,
      apiKeyRequired: entry.apiKeyRequired,
      lastCheckedAtMs: entry.lastCheckedAtMs,
    })),
  });
}

const READINESS: ReadonlySet<string> = new Set(TavernConnectionReadinessV1Schema.anyOf.map((arm) => arm.const));
const PROBE_FAILURES: ReadonlySet<string> = new Set([
  "invalid_endpoint",
  "not_configured",
  "unauthorized",
  "not_found",
  "rate_limited",
  "endpoint_error",
  "unreachable",
  "timeout",
  "invalid_response",
]);

function validateDocument(value: unknown): TavernConnectionDocument {
  if (
    !record(value) ||
    value.schemaVersion !== SCHEMA_VERSION ||
    !isRevision(value.revision) ||
    (value.activeConnectionId !== null && !isConnectionId(value.activeConnectionId)) ||
    !Array.isArray(value.connections) ||
    value.connections.length > MAX_CONNECTIONS ||
    !hasExactKeys(value, ["schemaVersion", "revision", "activeConnectionId", "connections"])
  )
    throw new Error("invalid_tavern_connection_store");
  const connections = value.connections.map(validateRecord);
  const seen = new Set(connections.map((entry) => entry.connectionId));
  if (seen.size !== connections.length) throw new Error("invalid_tavern_connection_store");
  const activeConnectionId = value.activeConnectionId as string | null;
  // The active selection must name a record that exists; a dangling selection
  // is a corrupted document, never a silently empty active connection.
  if (activeConnectionId !== null && !seen.has(activeConnectionId)) throw new Error("invalid_tavern_connection_store");
  return Object.freeze({ revision: value.revision, activeConnectionId, connections: Object.freeze(connections) });
}

function validateRecord(value: unknown): TavernConnectionRecord {
  if (
    !record(value) ||
    !isConnectionId(value.connectionId) ||
    typeof value.providerId !== "string" ||
    catalogProvider(value.providerId) === null ||
    (value.baseUrl !== null && typeof value.baseUrl !== "string") ||
    (value.apiShape !== null && typeof value.apiShape !== "string") ||
    typeof value.modelId !== "string" ||
    value.modelId.length === 0 ||
    value.modelId.length > 128 ||
    typeof value.thinkingLevel !== "string" ||
    !isDurableThinkingLevel(value.thinkingLevel) ||
    typeof value.readiness !== "string" ||
    !READINESS.has(value.readiness) ||
    (value.failure !== null && (typeof value.failure !== "string" || !PROBE_FAILURES.has(value.failure))) ||
    !isPublishedModelIds(value.modelIds) ||
    typeof value.apiKeyRequired !== "boolean" ||
    !isTimestampOrNull(value.lastCheckedAtMs) ||
    !hasExactKeys(value, [
      "connectionId",
      "providerId",
      "baseUrl",
      "apiShape",
      "modelId",
      "thinkingLevel",
      "readiness",
      "failure",
      "modelIds",
      "apiKeyRequired",
      "lastCheckedAtMs",
    ])
  )
    throw new Error("invalid_tavern_connection_store");
  const provider = catalogProvider(value.providerId as string)!;
  // A record's endpoint, API shape and model must still match its catalog
  // entry: a record may never smuggle an endpoint or an API shape the catalog
  // did not authorize. Only the escape hatch carries a player-supplied URL, and
  // only there is a query string a legitimate part of that URL.
  if ((provider.baseUrl === null) !== (value.baseUrl !== null)) throw new Error("invalid_tavern_connection_store");
  if (value.baseUrl !== null && normalizePlayerBaseUrl(value.baseUrl, provider.escapeHatch) !== value.baseUrl)
    throw new Error("invalid_tavern_connection_store");
  if (provider.piApi !== null) {
    if (value.apiShape !== null) throw new Error("invalid_tavern_connection_store");
  } else if (!isTavernPiApi(value.apiShape)) {
    throw new Error("invalid_tavern_connection_store");
  }
  if (!provider.allowedPlayerModels.some((model) => model.modelId === value.modelId)) {
    if (!acceptsPlayerModel(provider) || !PLAYER_MODEL_ID_PATTERN.test(value.modelId as string))
      throw new Error("invalid_tavern_connection_store");
  }
  const recordValue = value as unknown as TavernConnectionRecord;
  if (recordValue.readiness === "ready" && recordValue.failure !== null)
    throw new Error("invalid_tavern_connection_store");
  if (recordValue.readiness === "failed" && recordValue.failure === null)
    throw new Error("invalid_tavern_connection_store");
  // The credential requirement is the player's answer for the one entry that declares it, and a
  // required true elsewhere: a durable record may not claim a curated provider needs no key.
  if (!provider.setupFields.includes("apiKeyRequired") && recordValue.apiKeyRequired !== true)
    throw new Error("invalid_tavern_connection_store");
  return Object.freeze({
    connectionId: recordValue.connectionId,
    providerId: recordValue.providerId,
    baseUrl: recordValue.baseUrl,
    apiShape: recordValue.apiShape,
    modelId: recordValue.modelId,
    thinkingLevel: recordValue.thinkingLevel,
    readiness: recordValue.readiness,
    failure: recordValue.failure,
    modelIds: recordValue.modelIds === null ? null : Object.freeze([...recordValue.modelIds]),
    apiKeyRequired: recordValue.apiKeyRequired,
    lastCheckedAtMs: recordValue.lastCheckedAtMs,
  });
}

/**
 * The published listing as it is durable: absent, or ids this product would accept as a model id,
 * bounded by the same ceiling the wire publishes them under.
 */
function isPublishedModelIds(value: unknown): value is TavernConnectionProbeModelIds {
  if (value === null) return true;
  return (
    Array.isArray(value) &&
    value.length <= TAVERN_MODEL_LISTING_LIMIT &&
    value.every((id) => typeof id === "string" && PLAYER_MODEL_ID_PATTERN.test(id))
  );
}

/**
 * The one authority for a durable thinking level: the vocabulary the embedded runtime itself accepts
 * (`COMPANION_THINKING_LEVELS`), imported rather than restated. Both the write path and the read path
 * call this, so no level can be writable and unreadable at once. Restating it as a shorter set here
 * is exactly what made `off`/`minimal` legal on write and fatal on read: one selection left a
 * document every later read, mutation and delete threw `invalid_tavern_connection_store` on.
 *
 * The gate is the runtime's vocabulary, not the selected model's declared levels. A record's model is
 * the player's choice and may be retyped at any time, so narrowing the gate to the model would refuse
 * this store's own output and orphan the record; a level a model does not advertise is still a level
 * the runtime accepts, and the runtime clamps it there.
 */
function isDurableThinkingLevel(value: string): value is CompanionThinkingLevel {
  return (COMPANION_THINKING_LEVELS as readonly string[]).includes(value);
}

function isConnectionId(value: unknown): value is string {
  return typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
}
function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isTimestampOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}
function hasUnpairedUtf16Surrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
async function writeAtomically(path: string, content: string): Promise<void> {
  await atomicWriteFile(path, content);
}

type FileSnapshot = Readonly<{ existed: boolean; content: string }>;

async function snapshotFile(path: string): Promise<FileSnapshot> {
  try {
    return { existed: true, content: await readFile(path, "utf8") };
  } catch (error) {
    if (isNotFound(error)) return { existed: false, content: "" };
    throw error;
  }
}

async function restoreFile(path: string, snapshot: FileSnapshot): Promise<void> {
  try {
    if (snapshot.existed) await writeAtomically(path, snapshot.content);
    else await rm(path, { force: true });
  } catch (error) {
    recordHostDiagnostic({
      level: "error",
      component: "tavern_connection_store",
      event: "rollback_failed",
      code: "rollback_failed",
      ...hostDiagnosticErrorFields(error),
    });
    throw error;
  }
}

function providerSlotMatchesOwnCredential(slot: unknown, ownKey: unknown): boolean {
  if (typeof ownKey !== "string" || ownKey.length === 0) return false;
  if (typeof slot !== "object" || slot === null || Array.isArray(slot)) return false;
  const entry = slot as { readonly type?: unknown; readonly key?: unknown };
  return entry.type === "api_key" && entry.key === ownKey;
}
