import { ComposedReferenceGameProtocolError } from "../composed-reference-game-browser-api";

export type SessionTokens = Readonly<{
  platformCsrfToken: string;
  chatCsrfToken: string;
}>;

export type SessionCsrfScope = "chat" | "platform";

export type SessionRenewalFailureReason =
  | "refresh_failed"
  | "retry_failed"
  | "missing_tokens"
  | "unsafe_to_retry"
  | "network_error";

export class SessionRenewalFailedError extends Error {
  readonly kind = "session_renewal_failed" as const;
  readonly reason: SessionRenewalFailureReason;
  readonly causeCode: string | null;
  readonly requestId: string | null;

  constructor(
    reason: SessionRenewalFailureReason,
    options: Readonly<{
      message?: string;
      causeCode?: string | null;
      requestId?: string | null;
      cause?: unknown;
    }> = {},
  ) {
    super(options.message ?? `session renewal failed (${reason})`, { cause: options.cause });
    this.name = "SessionRenewalFailedError";
    this.reason = reason;
    this.causeCode = options.causeCode ?? null;
    this.requestId = options.requestId ?? null;
  }
}

export type SessionRotationRequestOptions = Readonly<{
  csrfScope?: SessionCsrfScope;
  csrfToken?: string;
  idempotencyKey?: string;
  safeToRetry?: boolean;
  signal?: AbortSignal;
  headers?: Readonly<Record<string, string>>;
}>;

export type SessionRotationAttemptContext = Readonly<{
  attempt: 0 | 1;
  tokens: SessionTokens;
  idempotencyKey?: string;
  headers: Readonly<Record<string, string>>;
}>;

export type SessionRotationCoordinatorOptions = Readonly<{
  initialTokens?: SessionTokens | null;
  refreshRoot: () => Promise<SessionTokens>;
  isSessionRotationError?: (error: unknown) => boolean;
}>;

export type SessionRotationCoordinator = Readonly<{
  getTokens(): SessionTokens | null;
  setTokens(tokens: SessionTokens): void;
  refreshSession(): Promise<SessionTokens>;
  execute<T>(
    operation: (context: SessionRotationAttemptContext) => Promise<T>,
    options?: SessionRotationRequestOptions,
  ): Promise<T>;
}>;

const CSRF_HEADER_LOWER = "x-csrf-token";
const IDEMPOTENCY_HEADER_LOWER = "idempotency-key";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(error: unknown, field: string): string | null {
  if (!isRecord(error)) return null;
  const value = error[field];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function extractDiagnostics(error: unknown): Readonly<{ causeCode: string | null; requestId: string | null }> {
  const causeCode =
    readStringField(error, "causeCode") ?? readStringField(error, "code") ?? readStringField(error, "reason");
  const requestId = readStringField(error, "requestId");
  return Object.freeze({ causeCode, requestId });
}

function findHeaderValue(headers: Readonly<Record<string, string>>, targetLower: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLower) return value;
  }
  return undefined;
}

function validateTokens(tokens: SessionTokens, cause?: unknown): SessionTokens {
  if (
    typeof tokens.platformCsrfToken !== "string" ||
    tokens.platformCsrfToken.trim().length === 0 ||
    typeof tokens.chatCsrfToken !== "string" ||
    tokens.chatCsrfToken.trim().length === 0
  ) {
    throw new SessionRenewalFailedError("missing_tokens", {
      message: "session refresh returned incomplete CSRF tokens",
      causeCode: "missing_tokens",
      cause,
    });
  }
  return Object.freeze({
    platformCsrfToken: tokens.platformCsrfToken,
    chatCsrfToken: tokens.chatCsrfToken,
  });
}

function selectToken(tokens: SessionTokens, scope: SessionCsrfScope): string {
  return scope === "platform" ? tokens.platformCsrfToken : tokens.chatCsrfToken;
}

/**
 * Rewrites `x-csrf-token` (deduplicating any casing variant) while preserving
 * the caller's original `idempotency-key` verbatim.
 */
export function rewriteCsrfHeader(
  headers: Readonly<Record<string, string>> | undefined,
  csrfToken: string,
  idempotencyKey?: string,
): Readonly<Record<string, string>> {
  const source = headers ?? {};
  const preservedIdempotencyKey = idempotencyKey ?? findHeaderValue(source, IDEMPOTENCY_HEADER_LOWER);
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    const lower = key.toLowerCase();
    if (lower === CSRF_HEADER_LOWER || (preservedIdempotencyKey !== undefined && lower === IDEMPOTENCY_HEADER_LOWER)) {
      continue;
    }
    next[key] = value;
  }
  next[CSRF_HEADER_LOWER] = csrfToken;
  if (preservedIdempotencyKey !== undefined) {
    next[IDEMPOTENCY_HEADER_LOWER] = preservedIdempotencyKey;
  }
  return Object.freeze(next);
}

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  return /failed to fetch|network\s*error|load failed|fetch failed|network request failed/iu.test(error.message);
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortReasonOf(signal);
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(abortReasonOf(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReasonOf(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Default predicate matching HTTP 401 auth failures, HTTP 403 specifically
 * with `code: "csrf_failed"`, explicit auth/CSRF/session-mismatch error codes,
 * and local `ComposedReferenceGameProtocolError("mismatched_composed_session")`.
 * Arbitrary business HTTP 403 refusals never trigger session renewal.
 */
export function isDefaultSessionRotationError(error: unknown): boolean {
  if (error instanceof ComposedReferenceGameProtocolError && error.reason === "mismatched_composed_session") {
    return true;
  }
  if (!isRecord(error)) return false;
  const code = readStringField(error, "code");
  if (typeof error.status === "number") {
    if (error.status === 401) return true;
    if (error.status === 403 && code === "csrf_failed") return true;
  }
  return code === "unauthorized" || code === "csrf_failed" || code === "mismatched_composed_session";
}

/**
 * Single-flight coordinator for composed browser session rotation.
 *
 * N concurrent callers hitting an auth/CSRF/session-mismatch error share
 * exactly one `refreshRoot()` call. Each caller retries at most once with the
 * freshly issued tokens, rewriting `x-csrf-token` while preserving its original
 * `idempotency-key`.
 */
export function createSessionRotationCoordinator(
  options: SessionRotationCoordinatorOptions,
): SessionRotationCoordinator {
  const isRotationError = options.isSessionRotationError ?? isDefaultSessionRotationError;
  let currentTokens: SessionTokens | null =
    options.initialTokens === undefined || options.initialTokens === null
      ? null
      : validateTokens(options.initialTokens);
  let rotationEpoch = 0;
  let inFlightRefresh: Promise<SessionTokens> | null = null;

  function runSingleFlightRefresh(observedEpoch: number): Promise<SessionTokens> {
    if (currentTokens !== null && rotationEpoch > observedEpoch) {
      return Promise.resolve(currentTokens);
    }
    if (inFlightRefresh !== null) {
      return inFlightRefresh;
    }
    const refreshPromise = (async (): Promise<SessionTokens> => {
      try {
        const refreshed = await options.refreshRoot();
        const validated = validateTokens(refreshed);
        currentTokens = validated;
        rotationEpoch += 1;
        return validated;
      } catch (error) {
        if (error instanceof SessionRenewalFailedError) throw error;
        if (isNetworkError(error)) {
          throw new SessionRenewalFailedError("network_error", {
            message: "network request failed while refreshing session; check connectivity",
            causeCode: "network_error",
            cause: error,
          });
        }
        const diagnostics = extractDiagnostics(error);
        throw new SessionRenewalFailedError("refresh_failed", {
          causeCode: diagnostics.causeCode,
          requestId: diagnostics.requestId,
          cause: error,
        });
      } finally {
        inFlightRefresh = null;
      }
    })();
    inFlightRefresh = refreshPromise;
    return refreshPromise;
  }

  function buildContext(
    attempt: 0 | 1,
    tokens: SessionTokens,
    requestOptions: SessionRotationRequestOptions,
  ): SessionRotationAttemptContext {
    const scope = requestOptions.csrfScope ?? "chat";
    const idempotencyKey =
      requestOptions.idempotencyKey ??
      (requestOptions.headers !== undefined
        ? findHeaderValue(requestOptions.headers, IDEMPOTENCY_HEADER_LOWER)
        : undefined);
    const coordinatorToken = attempt === 0 && currentTokens !== null ? selectToken(currentTokens, scope) : undefined;
    const csrfToken =
      coordinatorToken ??
      (attempt === 0 && requestOptions.csrfToken !== undefined ? requestOptions.csrfToken : selectToken(tokens, scope));
    return Object.freeze({
      attempt,
      tokens,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      headers: rewriteCsrfHeader(requestOptions.headers, csrfToken, idempotencyKey),
    });
  }

  return Object.freeze({
    getTokens(): SessionTokens | null {
      return currentTokens;
    },
    setTokens(tokens: SessionTokens): void {
      currentTokens = validateTokens(tokens);
      rotationEpoch += 1;
    },
    refreshSession(): Promise<SessionTokens> {
      return runSingleFlightRefresh(rotationEpoch);
    },
    async execute<T>(
      operation: (context: SessionRotationAttemptContext) => Promise<T>,
      requestOptions: SessionRotationRequestOptions = {},
    ): Promise<T> {
      const { signal } = requestOptions;
      throwIfAborted(signal);
      const initialTokens = currentTokens ?? (await awaitWithAbort(runSingleFlightRefresh(rotationEpoch), signal));
      throwIfAborted(signal);
      const startEpoch = rotationEpoch;
      const firstContext = buildContext(0, initialTokens, requestOptions);
      try {
        return await operation(firstContext);
      } catch (firstError) {
        if (signal?.aborted) throw abortReasonOf(signal);
        if (isAbortError(firstError)) throw firstError;
        if (!isRotationError(firstError)) throw firstError;
        const refreshedTokens = await awaitWithAbort(runSingleFlightRefresh(startEpoch), signal);
        throwIfAborted(signal);
        const retryContext = buildContext(1, refreshedTokens, requestOptions);
        const hasIdempotencyKey =
          retryContext.idempotencyKey !== undefined && retryContext.idempotencyKey.trim().length > 0;
        if (!hasIdempotencyKey && requestOptions.safeToRetry !== true) {
          const diagnostics = extractDiagnostics(firstError);
          throw new SessionRenewalFailedError("unsafe_to_retry", {
            message:
              "session refreshed, but the request was not replayed because it lacks an idempotencyKey or safeToRetry: true",
            causeCode: diagnostics.causeCode,
            requestId: diagnostics.requestId,
            cause: firstError,
          });
        }
        try {
          return await operation(retryContext);
        } catch (retryError) {
          if (signal?.aborted) throw abortReasonOf(signal);
          if (isAbortError(retryError)) throw retryError;
          if (!isRotationError(retryError)) throw retryError;
          const diagnostics = extractDiagnostics(retryError);
          throw new SessionRenewalFailedError("retry_failed", {
            causeCode: diagnostics.causeCode,
            requestId: diagnostics.requestId,
            cause: retryError,
          });
        }
      }
    },
  });
}
