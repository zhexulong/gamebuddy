import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/**
 * The bounded lifetime of a broker-minted renewal bootstrap token when the caller names none.
 * It is short on purpose: the token is handed back only to the internal Host control seam and
 * redeemed immediately by the launcher on the same loopback listener.
 */
export const DEFAULT_RENEWAL_BOOTSTRAP_TOKEN_TTL_MS = 60_000;
/** The ceiling any caller-named renewal TTL is clamped to. */
export const MAX_RENEWAL_BOOTSTRAP_TOKEN_TTL_MS = 120_000;
/** How long a rotated-out session keeps answering read-only requests and established SSE streams. */
export const DEFAULT_PREVIOUS_SESSION_GRACE_MS = 30_000;

export type RenewalBootstrapToken = Readonly<{
  token: string;
  expiresAtMs: number;
}>;

/** Resolves the bounded TTL of one renewal bootstrap token; a non-positive or non-finite value is refused. */
export function resolveRenewalBootstrapTokenTtlMs(ttlMs: number | undefined): number {
  if (ttlMs === undefined) {
    return DEFAULT_RENEWAL_BOOTSTRAP_TOKEN_TTL_MS;
  }
  if (!Number.isFinite(ttlMs) || ttlMs < 1) {
    throw new RangeError("session_broker_renewal_ttl_invalid");
  }
  return Math.min(Math.floor(ttlMs), MAX_RENEWAL_BOOTSTRAP_TOKEN_TTL_MS);
}

/** Mints one cryptographically random renewal bootstrap token, separate from the launch token. */
export function createRenewalBootstrapToken(nowMs: number, ttlMs?: number): RenewalBootstrapToken {
  return Object.freeze({
    token: randomBytes(32).toString("base64url"),
    expiresAtMs: nowMs + resolveRenewalBootstrapTokenTtlMs(ttlMs),
  });
}

/**
 * Fetch Metadata is the browser's own statement of who started the request. When the header is
 * present, only `same-origin` is admissible: `same-site` is what another loopback port sends,
 * and `cross-site` / `none` are never a same-origin browser call. When the header is absent, the
 * caller's exact `Origin` check is the authority (older/in-process clients omit it).
 */
export function hasAdmissibleSecFetchSite(request: IncomingMessage): boolean {
  const site = request.headers["sec-fetch-site"];
  if (site === undefined) {
    return true;
  }
  return site === "same-origin";
}

/** Exact loopback origin match on the `Origin` header; never a prefix or hostname-only comparison. */
export function isExactOrigin(request: IncomingMessage, origin: string): boolean {
  return request.headers.origin === origin;
}

export type BrokerMutationAdmission<TSession> =
  | Readonly<{ ok: true; session: TSession }>
  | Readonly<{
      ok: false;
      status: 400 | 401 | 403;
      code: "unauthorized" | "invalid_request" | "csrf_failed";
    }>;

/**
 * The admission preamble every state-changing broker route shares: no query string, exact
 * same-origin, a live broker session, and that session's exact CSRF token in `x-csrf-token`.
 */
export function admitBrokerMutation<TSession>(
  request: IncomingMessage,
  url: URL,
  origin: string,
  authenticate: (request: IncomingMessage, origin: string) => TSession | null,
  csrfOf: (session: TSession) => string,
): BrokerMutationAdmission<TSession> {
  if (url.search !== "" || !isSameOriginMutation(request, origin)) {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  const session = authenticate(request, origin);
  if (session === null) {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  const submitted = request.headers["x-csrf-token"];
  if (typeof submitted !== "string") {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  if (!tokensEqual(submitted, csrfOf(session))) {
    return { ok: false, status: 403, code: "csrf_failed" };
  }
  return { ok: true, session };
}

function tokensEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A state-changing / bootstrap request: exact Origin plus, when the browser states it, an exact
 * `Sec-Fetch-Site: same-origin`. A cross-port loopback page (`same-site`) is refused here.
 */
export function isSameOriginMutation(request: IncomingMessage, origin: string): boolean {
  return isExactOrigin(request, origin) && hasAdmissibleSecFetchSite(request);
}

/**
 * A read request: exact Origin when present, otherwise an origin-less browser same-origin Fetch
 * Metadata request; whenever `Sec-Fetch-Site` is present it must be `same-origin`.
 */
export function isSameOriginRead(request: IncomingMessage, origin: string): boolean {
  if (!hasAdmissibleSecFetchSite(request)) {
    return false;
  }
  const requestOrigin = request.headers.origin;
  if (requestOrigin !== undefined) {
    return requestOrigin === origin;
  }
  return request.headers["sec-fetch-site"] === "same-origin";
}

/** Shared narrow object-record guard for host session and bridge framing checks. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
