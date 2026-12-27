import {
  type ComposedReferenceGameBrowserApi,
  type ComposedReferenceGameBrowserRootV1,
  ComposedReferenceGameProblemError,
} from "../composed-reference-game-browser-api";
import {
  createManagementPipelineApi,
  type ManagementOperationObservation,
  type ManagementPipelineApi,
} from "../management-pipeline-api";
import { createReferencePipelineApi, type ReferencePipelineApi } from "../reference-pipeline-api";
import {
  isDefaultSessionRotationError,
  type SessionCsrfScope,
  type SessionRotationCoordinator,
  type SessionTokens,
} from "./session-rotation-coordinator";

type FetchLike = typeof fetch;
type HeadersRecord = Record<string, string>;

export function sessionTokensFromComposedRoot(root: ComposedReferenceGameBrowserRootV1): SessionTokens | null {
  const platform = root.platform?.csrfToken ?? root.chat?.csrfToken ?? root.game?.csrfToken;
  const chat = root.chat?.csrfToken ?? root.game?.csrfToken ?? root.platform?.csrfToken;
  if (typeof platform !== "string" || platform.trim().length === 0) return null;
  if (typeof chat !== "string" || chat.trim().length === 0) return null;
  return Object.freeze({ platformCsrfToken: platform, chatCsrfToken: chat });
}

function adoptRootTokens(coordinator: SessionRotationCoordinator, root: ComposedReferenceGameBrowserRootV1): void {
  const tokens = sessionTokensFromComposedRoot(root);
  if (tokens === null) return;
  const current = coordinator.getTokens();
  if (
    current !== null &&
    current.platformCsrfToken === tokens.platformCsrfToken &&
    current.chatCsrfToken === tokens.chatCsrfToken
  ) {
    return;
  }
  coordinator.setTokens(tokens);
}

function headersRecord(headers: HeadersInit | undefined): HeadersRecord {
  if (headers === undefined) return {};
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const record: HeadersRecord = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...(headers as HeadersRecord) };
}

function findHeader(headers: HeadersRecord, targetLower: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLower) return value;
  }
  return undefined;
}

function csrfScopeForPath(path: string): SessionCsrfScope {
  if (
    path.startsWith("/api/platform/") ||
    path.startsWith("/api/shell/") ||
    path.startsWith("/api/composed-reference-game/v1/platform")
  ) {
    return "platform";
  }
  return "chat";
}

function requestPath(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestMethod(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const method = init?.method ?? (typeof input === "string" || input instanceof URL ? "GET" : input.method);
  return method.toUpperCase();
}

async function rotationProblemFromResponse(response: Response): Promise<ComposedReferenceGameProblemError | null> {
  if (response.status !== 401 && response.status !== 403) return null;
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const code = typeof record.code === "string" ? record.code : response.status === 401 ? "unauthorized" : null;
  if (!isDefaultSessionRotationError({ status: response.status, code })) return null;
  const requestId = typeof record.requestId === "string" && record.requestId.length > 0 ? record.requestId : null;
  const cause =
    typeof record.cause === "string" ? record.cause : typeof record.causeCode === "string" ? record.causeCode : null;
  return new ComposedReferenceGameProblemError(code ?? "unauthorized", response.status, requestId, cause);
}

export function createSessionCoordinatedFetch(
  coordinator: SessionRotationCoordinator,
  fetchLike: FetchLike = fetch,
): FetchLike {
  return async (input, init) => {
    const path = requestPath(input);
    if (path === "/api/tavern/v1/bootstrap") return fetchLike(input, init);
    const originalHeaders = headersRecord(init?.headers);
    const idempotencyKey = findHeader(originalHeaders, "idempotency-key");
    const carriesCsrf = findHeader(originalHeaders, "x-csrf-token") !== undefined;
    const method = requestMethod(input, init);
    const csrfScope = csrfScopeForPath(path);
    return coordinator.execute(
      async (context) => {
        const headers = carriesCsrf ? context.headers : originalHeaders;
        const response = await fetchLike(input, {
          ...init,
          method,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
        });
        const problem = await rotationProblemFromResponse(response);
        if (problem !== null) throw problem;
        return response;
      },
      {
        csrfScope,
        headers: originalHeaders,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        safeToRetry: true,
      },
    );
  };
}

export function createSessionCoordinatedReferencePipelineApi(
  coordinator: SessionRotationCoordinator,
  fetchLike: FetchLike = fetch,
): ReferencePipelineApi {
  return createReferencePipelineApi(createSessionCoordinatedFetch(coordinator, fetchLike));
}

export function createSessionCoordinatedManagementPipelineApi(
  coordinator: SessionRotationCoordinator,
  onOperation?: (observation: ManagementOperationObservation) => void,
  fetchLike: FetchLike = fetch,
): ManagementPipelineApi {
  return createManagementPipelineApi(createSessionCoordinatedFetch(coordinator, fetchLike), onOperation);
}

export function createSessionCoordinatedComposedApi(
  raw: ComposedReferenceGameBrowserApi,
  coordinator: SessionRotationCoordinator,
): ComposedReferenceGameBrowserApi {
  function retry<T>(operation: () => Promise<T>): Promise<T> {
    return coordinator.execute(async () => operation(), { csrfScope: "chat", safeToRetry: true });
  }
  return Object.freeze({
    async bootstrap(bootstrapToken: string): Promise<ComposedReferenceGameBrowserRootV1> {
      const root = await raw.bootstrap(bootstrapToken);
      adoptRootTokens(coordinator, root);
      return root;
    },
    async readState(): Promise<ComposedReferenceGameBrowserRootV1> {
      const root = await raw.readState();
      adoptRootTokens(coordinator, root);
      return root;
    },
    async renewSession() {
      const renewed = await raw.renewSession();
      const tokens = Object.freeze({
        platformCsrfToken: renewed.csrfToken,
        chatCsrfToken: renewed.csrfToken,
      });
      const current = coordinator.getTokens();
      if (
        current === null ||
        current.platformCsrfToken !== tokens.platformCsrfToken ||
        current.chatCsrfToken !== tokens.chatCsrfToken
      ) {
        coordinator.setTokens(tokens);
      }
      return renewed;
    },
    readGameState: () => retry(() => raw.readGameState()),
    readExtensions: () => retry(() => raw.readExtensions()),
    readStardewPlayerSettings: () => retry(() => raw.readStardewPlayerSettings()),
    saveStardewPlayerSettings: (request) => retry(() => raw.saveStardewPlayerSettings(request)),
    readStardewInstallationDiscovery: () => retry(() => raw.readStardewInstallationDiscovery()),
    confirmStardewInstallation: (candidateId) => retry(() => raw.confirmStardewInstallation(candidateId)),
    retryStardewInstallationDiscovery: () => retry(() => raw.retryStardewInstallationDiscovery()),
    cancelStardewInstallationDiscovery: () => retry(() => raw.cancelStardewInstallationDiscovery()),
    openStardewInstallationPicker: () => retry(() => raw.openStardewInstallationPicker()),
    openGameEvents: (options) => raw.openGameEvents(options),
  });
}
