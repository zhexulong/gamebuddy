import type {
  EmbeddingStatus,
  GenericActionAuthority,
  GenericGameSurfaceStateV1,
  GenericGameSurfaceStatus,
  ShellOwnership,
} from "./game-surface-types.js";
import type { SessionRotationCoordinator } from "./components/session-rotation-coordinator";

export const DEFAULT_GENERIC_GAME_SURFACE_PATH = "/api/composed-reference-game/v1/game";
export const SHELL_ACTIONS = ["quit", "check-update", "open-diagnostics"] as const;
export type ShellAction = (typeof SHELL_ACTIONS)[number];

export type ShellActionResultV1 =
  | Readonly<{
      action: ShellAction;
      outcome: "accepted" | "completed";
      status: string;
      message?: string;
    }>
  | Readonly<{
      action: ShellAction;
      outcome: "attached_external_host_active";
      externalHostRunning: true;
      code: "attached_external_host_active";
      requestId: string | null;
    }>;

export class GameSurfaceApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string | null;
  readonly causeCode: string | null;
  readonly contentType: string | null;

  constructor(
    code: string,
    status: number,
    options: Readonly<{
      requestId?: string | null;
      causeCode?: string | null;
      contentType?: string | null;
      message?: string;
    }> = {},
  ) {
    super(options.message ?? `game surface request failed (${code}, HTTP ${status})`);
    this.name = "GameSurfaceApiError";
    this.code = code;
    this.status = status;
    this.requestId = options.requestId ?? null;
    this.causeCode = options.causeCode ?? null;
    this.contentType = options.contentType ?? null;
  }
}

export type GameSurfaceRequestOptions = Readonly<{
  coordinator: SessionRotationCoordinator;
  fetchLike?: typeof fetch;
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;

export type ReadGenericGameSurfaceOptions = GameSurfaceRequestOptions &
  Readonly<{
    path?: string;
    integrationId?: string;
  }>;

const SURFACE_STATUS_MAP: Readonly<Record<GenericGameSurfaceStatus, true>> = Object.freeze({
  connected: true,
  idle: true,
  active: true,
  stopping: true,
  disconnected: true,
  setup_required: true,
  attached_external_host_active: true,
});

const ACTION_AUTHORITY_MAP: Readonly<Record<GenericActionAuthority, true>> = Object.freeze({
  available: true,
  paused: true,
  read_only: true,
  unavailable: true,
  external_host: true,
});

const SHELL_OWNERSHIP_MAP: Readonly<Record<ShellOwnership, true>> = Object.freeze({
  spawned: true,
  attached: true,
});

const EMBEDDING_STATUS_MAP: Readonly<Record<EmbeddingStatus, true>> = Object.freeze({
  ready: true,
  degraded: true,
  disabled: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasKey<K extends string>(map: Readonly<Record<K, true>>, value: unknown): value is K {
  return typeof value === "string" && Object.hasOwn(map, value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readTrimmedHeader(response: Response, name: string): string | null {
  const value = response.headers.get(name);
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type ParsedJsonBody = Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false; contentType: string | null }>;

async function readJsonBody(response: Response): Promise<ParsedJsonBody> {
  const contentType = readTrimmedHeader(response, "content-type");
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false, contentType };
  }
}

function invalidJsonError(response: Response, contentType: string | null): GameSurfaceApiError {
  const label = contentType ?? "unknown";
  return new GameSurfaceApiError("invalid_json_response", response.status, {
    requestId: readTrimmedHeader(response, "x-request-id"),
    contentType,
    message: `game surface request returned non-JSON response (HTTP ${response.status}, content-type: ${label})`,
  });
}

function validateGenericGameSurfaceState(value: unknown): GenericGameSurfaceStateV1 {
  if (!isRecord(value)) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (
    typeof value.integrationId !== "string" ||
    value.integrationId.trim().length === 0 ||
    typeof value.displayName !== "string" ||
    value.displayName.trim().length === 0 ||
    !hasKey(SURFACE_STATUS_MAP, value.status) ||
    !hasKey(ACTION_AUTHORITY_MAP, value.actionAuthority) ||
    !Array.isArray(value.capabilities) ||
    !value.capabilities.every((entry): entry is string => typeof entry === "string") ||
    (value.latestOutcome !== null && typeof value.latestOutcome !== "string")
  ) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (value.hasSettings !== undefined && value.hasSettings !== null && typeof value.hasSettings !== "boolean") {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (
    value.shellOwnership !== undefined &&
    value.shellOwnership !== null &&
    !hasKey(SHELL_OWNERSHIP_MAP, value.shellOwnership)
  ) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (
    value.embeddingStatus !== undefined &&
    value.embeddingStatus !== null &&
    !hasKey(EMBEDDING_STATUS_MAP, value.embeddingStatus)
  ) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  return Object.freeze({
    integrationId: value.integrationId,
    displayName: value.displayName,
    status: value.status,
    actionAuthority: value.actionAuthority,
    capabilities: Object.freeze([...new Set(value.capabilities)]),
    latestOutcome: value.latestOutcome,
    ...(value.hasSettings !== undefined && value.hasSettings !== null ? { hasSettings: value.hasSettings } : {}),
    ...(value.shellOwnership !== undefined && value.shellOwnership !== null
      ? { shellOwnership: value.shellOwnership }
      : {}),
    ...(value.embeddingStatus !== undefined && value.embeddingStatus !== null
      ? { embeddingStatus: value.embeddingStatus }
      : {}),
  });
}

function toProblemError(response: Response, body: unknown): GameSurfaceApiError {
  const record = isRecord(body) ? body : {};
  const code = readOptionalString(record, "code") ?? `http_${response.status}`;
  const causeCode = readOptionalString(record, "cause") ?? readOptionalString(record, "causeCode");
  const requestId = readOptionalString(record, "requestId") ?? readTrimmedHeader(response, "x-request-id");
  return new GameSurfaceApiError(code, response.status, {
    requestId,
    causeCode,
    contentType: readTrimmedHeader(response, "content-type"),
  });
}

function buildAttachedExternalHostResult(action: ShellAction, body: unknown, response: Response): ShellActionResultV1 {
  const record = isRecord(body) ? body : {};
  return Object.freeze({
    action,
    outcome: "attached_external_host_active",
    externalHostRunning: true,
    code: "attached_external_host_active",
    requestId: readOptionalString(record, "requestId") ?? readTrimmedHeader(response, "x-request-id"),
  });
}

export async function readGenericGameSurface(
  options: ReadGenericGameSurfaceOptions,
): Promise<GenericGameSurfaceStateV1> {
  const transport = options.fetchLike ?? fetch;
  const basePath = options.path ?? DEFAULT_GENERIC_GAME_SURFACE_PATH;
  const url =
    options.integrationId !== undefined
      ? `${basePath}?integrationId=${encodeURIComponent(options.integrationId)}`
      : basePath;
  return options.coordinator.execute(
    async () => {
      const response = await transport(url, {
        method: "GET",
        credentials: "same-origin",
        signal: options.signal,
      });
      const parsed = await readJsonBody(response);
      if (!response.ok) throw toProblemError(response, parsed.ok ? parsed.value : null);
      if (!parsed.ok) throw invalidJsonError(response, parsed.contentType);
      return validateGenericGameSurfaceState(parsed.value);
    },
    { csrfScope: "platform", safeToRetry: true, signal: options.signal },
  );
}

/**
 * Invokes a parameterless shell lifecycle action (`POST /api/shell/v1/{action}`)
 * using the platform CSRF token and a stable `idempotencyKey` generated once per
 * call when the caller does not supply one.
 *
 * When the Host reports `attached_external_host_active` (either as a status
 * payload or a refusal), returns an honest discriminated outcome with
 * `externalHostRunning: true` so the shell never implies it stopped an external host.
 */
export async function performShellAction(
  action: ShellAction,
  options: GameSurfaceRequestOptions,
): Promise<ShellActionResultV1> {
  const transport = options.fetchLike ?? fetch;
  const path = `/api/shell/v1/${action}`;
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  return options.coordinator.execute(
    async (ctx) => {
      const response = await transport(path, {
        method: "POST",
        credentials: "same-origin",
        headers: ctx.headers,
        signal: options.signal,
      });
      const parsed = await readJsonBody(response);
      const body = parsed.ok ? parsed.value : null;
      const record = isRecord(body) ? body : {};
      if (
        readOptionalString(record, "status") === "attached_external_host_active" ||
        readOptionalString(record, "code") === "attached_external_host_active"
      ) {
        return buildAttachedExternalHostResult(action, body, response);
      }
      if (!response.ok) throw toProblemError(response, body);
      if (response.status !== 204 && !parsed.ok) throw invalidJsonError(response, parsed.contentType);
      const status = readOptionalString(record, "status") ?? (response.status === 202 ? "accepted" : "completed");
      const message = readOptionalString(record, "message");
      return Object.freeze({
        action,
        outcome: response.status === 202 ? "accepted" : "completed",
        status,
        ...(message !== null ? { message } : {}),
      });
    },
    {
      csrfScope: "platform",
      idempotencyKey,
      signal: options.signal,
    },
  );
}
