import type {
  EmbeddingStatus,
  GenericActionAuthority,
  GenericGameSurfaceStateV1,
  GenericGameSurfaceStatus,
  ShellOwnership,
} from "./components/GenericGameSurfaceCard";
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

  constructor(
    code: string,
    status: number,
    options: Readonly<{ requestId?: string | null; causeCode?: string | null }> = {},
  ) {
    super(`game surface request failed (${code}, HTTP ${status})`);
    this.name = "GameSurfaceApiError";
    this.code = code;
    this.status = status;
    this.requestId = options.requestId ?? null;
    this.causeCode = options.causeCode ?? null;
  }
}

export type GameSurfaceRequestOptions = Readonly<{
  coordinator: SessionRotationCoordinator;
  fetchLike?: typeof fetch;
  idempotencyKey?: string;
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
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

async function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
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
  if (value.hasSettings !== undefined && typeof value.hasSettings !== "boolean") {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (value.shellOwnership !== undefined && !hasKey(SHELL_OWNERSHIP_MAP, value.shellOwnership)) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  if (value.embeddingStatus !== undefined && !hasKey(EMBEDDING_STATUS_MAP, value.embeddingStatus)) {
    throw new GameSurfaceApiError("invalid_game_surface_state", 502);
  }
  return Object.freeze({
    integrationId: value.integrationId,
    displayName: value.displayName,
    status: value.status,
    actionAuthority: value.actionAuthority,
    capabilities: Object.freeze([...value.capabilities]),
    latestOutcome: value.latestOutcome,
    ...(value.hasSettings !== undefined ? { hasSettings: value.hasSettings } : {}),
    ...(value.shellOwnership !== undefined ? { shellOwnership: value.shellOwnership } : {}),
    ...(value.embeddingStatus !== undefined ? { embeddingStatus: value.embeddingStatus } : {}),
  });
}

function toProblemError(response: Response, body: unknown): GameSurfaceApiError {
  const record = isRecord(body) ? body : {};
  const code = readOptionalString(record, "code") ?? `http_${response.status}`;
  const causeCode = readOptionalString(record, "cause") ?? readOptionalString(record, "causeCode");
  const requestId = readOptionalString(record, "requestId") ?? response.headers.get("x-request-id");
  return new GameSurfaceApiError(code, response.status, { requestId, causeCode });
}

function buildAttachedExternalHostResult(action: ShellAction, body: unknown, response: Response): ShellActionResultV1 {
  const record = isRecord(body) ? body : {};
  return Object.freeze({
    action,
    outcome: "attached_external_host_active",
    externalHostRunning: true,
    code: "attached_external_host_active",
    requestId: readOptionalString(record, "requestId") ?? response.headers.get("x-request-id"),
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
      const response = await transport(url, { method: "GET", credentials: "same-origin" });
      const body = await readJsonSafely(response);
      if (!response.ok) throw toProblemError(response, body);
      return validateGenericGameSurfaceState(body);
    },
    { csrfScope: "platform" },
  );
}

/**
 * Invokes a parameterless shell lifecycle action (`POST /api/shell/v1/{action}`)
 * using the platform CSRF token and preserving any caller `idempotencyKey`.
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
  return options.coordinator.execute(
    async (ctx) => {
      const response = await transport(path, {
        method: "POST",
        credentials: "same-origin",
        headers: ctx.headers,
      });
      const body = await readJsonSafely(response);
      const record = isRecord(body) ? body : {};
      const statusOrCode = readOptionalString(record, "code") ?? readOptionalString(record, "status");
      if (statusOrCode === "attached_external_host_active") {
        return buildAttachedExternalHostResult(action, body, response);
      }
      if (!response.ok) throw toProblemError(response, body);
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
      idempotencyKey: options.idempotencyKey,
    },
  );
}
