import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createRenewalBootstrapToken,
  DEFAULT_PREVIOUS_SESSION_GRACE_MS,
  hasAdmissibleSecFetchSite,
  isExactOrigin,
  isSameOriginMutation,
  isSameOriginRead,
  type RenewalBootstrapToken,
} from "./session-broker-auth.js";
import {
  COMPOSED_PLATFORM_ROUTES_V1,
  ComposedReferenceGameBrowserValidatorsV1,
  type ComposedPlatformPreferenceV1,
  type ComposedReferenceGameBrowserProfile,
  isComposedReferenceGameBrowserProfile,
} from "./composed-browser-contract/index.js";
import {
  TavernBrowserValidatorsV1,
  type TavernAppearancePreferenceCommandV1,
  type TavernAppearancePreferenceV1,
  type TavernStateSnapshotV1,
  type TavernUiLanguagePreferenceCommandV1,
  type TavernUiLanguagePreferenceV1,
} from "./tavern/browser-contract/index.js";
import {
  GameBrowserValidatorsV1,
  type GameBrowserStateV1,
  type GameDiscoveryReadResultV1,
  type GameDiscoveryConfirmCommandV1,
  type GameDiscoveryMutationResultV1,
  type GameSettingsCapabilityV1,
  type GAME_BROWSER_OPERATION_IDS_V1,
  type GameEventV1,
} from "./game-browser-contract/index.js";
import type { GameEventStream, GameResyncReason } from "./game-browser/game-event-stream.js";
import { discoverInstalledExtensions, type DiscoveredExtension } from "./extensions/extension-loader.js";
import { handleShellControlRequest, type ShellControlPort } from "./shell-control-routes.js";

export type ComposedReferenceGameBrowserReadContext = Readonly<{
  csrfToken: string;
  browserSessionExpiresAtMs: number;
}>;

/**
 * The platform seam: the player's page-level preferences as this Host stores them, plus whether it holds the
 * connection directory at all.
 *
 * `read` is what the root's `platform` member and both reads are projected from; the two writes take the wire
 * command verbatim, so the revision a caller CASes on is the one the record holds and there is no second spelling
 * of it here. A write that finds a stale revision throws, and the throw is bounded into the route's own refusal -
 * the caller learns the write was refused, and its re-read of `read` is the authority on what the record says now.
 */
export type ComposedReferenceGameBrowserPlatformSeam = Readonly<{
  read(): Promise<ComposedPlatformPreferenceV1>;
  updateAppearance(command: TavernAppearancePreferenceCommandV1): Promise<ComposedPlatformPreferenceV1>;
  updateLocale(command: TavernUiLanguagePreferenceCommandV1): Promise<ComposedPlatformPreferenceV1>;
  connection: "available" | "unavailable";
}>;

export type ComposedReferenceGameBrowserRequestHandlerOptions = Readonly<{
  profile: ComposedReferenceGameBrowserProfile;
  bootstrapToken: string;
  /** Deterministic clock seam for the session rotation grace window and bounded renewal TTLs. */
  now?: () => number;
  readChat: (context: ComposedReferenceGameBrowserReadContext) => Promise<TavernStateSnapshotV1>;
  readGame?: (context: ComposedReferenceGameBrowserReadContext) => Promise<GameBrowserStateV1>;
  /**
   * The platform's own seam: the two page-level preferences this Host owns, and whether it has a connection
   * directory at all.
   *
   * It is deliberately not one of the halves' seams. The halves are projections of two producers, either of
   * which may be missing - that is what makes them peers - while the session, the appearance and the interface
   * language belong to the page. Reading them out of whichever half happened to be readable is what made a
   * mount with no Chat unable to authenticate anything: its management peers took `chat.csrfToken`, and there
   * was no Chat to take it from. Absent, this Host publishes no `platform` member and serves no
   * `/api/platform/v1/*` route - a mount that owes no page-level facts, rather than one that answers them
   * empty.
   */
  platform?: ComposedReferenceGameBrowserPlatformSeam;
  /**
   * The Game surface's own push channel, when this Host holds one.
   *
   * It is a separate stream from the Chat channel's on purpose: Game frames carry no Chat selection generation,
   * the route is admitted on this broker's own session rather than a mounted Chat lease, and a Chat failure must
   * not take the Game panel down. `/game` stays the authority and the recovery path - this route only ends a wait
   * that would otherwise be spent re-reading an identical projection.
   *
   * Absent, the route answers `not_found` exactly as any other unmounted route does: a mount that holds no stream
   * publishes no stream, rather than an empty one that looks alive.
   */
  gameEventStream?: GameEventStream;
  gameDiscovery?: Readonly<{
    read(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<GameDiscoveryReadResultV1>;
    confirm(
      admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
      command: GameDiscoveryConfirmCommandV1,
    ): Promise<GameDiscoveryMutationResultV1>;
    retry(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<GameDiscoveryReadResultV1>;
    cancel(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<GameDiscoveryMutationResultV1>;
    manualPicker(
      admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    ): Promise<GameDiscoveryMutationResultV1>;
  }>;
  /**
   * The player's own mod settings: the action consent and the co-op night floor.
   *
   * Mounted as a pair - the profile declares both operations or neither, so a route set
   * can never advertise a save with no read behind it. Nothing else about the Mod's config
   * is reachable: the fixture fields, the bridge credentials and the operator's
   * provisioning block are not this surface's to show.
   */
  gameSettings?: GameSettingsCapabilityV1;
  /**
   * The directory extension manifests are discovered under. Absent means this
   * mount publishes no extensions route configuration: the route still answers
   * `configured: false` with empty arrays rather than inventing an empty root.
   */
  extensionsRoot?: string;
  /** The Host-owned shell lifecycle port that serves `/api/shell/v1/*`. */
  shellControlPort?: ShellControlPort;
}>;

/**
 * The seams one presentation owner supplies to the composed reference-game browser surface: the admission issuer
 * binding plus the discovered-installation and player-settings operations the composed handler exposes.
 */
export type ComposedReferenceGameBrowserLifecycleActivationBindingSink = Readonly<{
  bindBrowserAdmissionIssuer(issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer): void;
  gameDiscovery?: NonNullable<ComposedReferenceGameBrowserRequestHandlerOptions["gameDiscovery"]>;
  readPlayerSettings?(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<unknown>;
  updatePlayerSettings?(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: unknown,
  ): Promise<unknown>;
}>;

type BrowserSession = Readonly<{
  bearerToken: string;
  csrfToken: string;
  lifecycleSessionId: string;
  expiresAtMs: number;
}>;

type LifecycleActivationFacts = Readonly<{
  browserSessionId: string;
  expiresAtMs: number;
}>;

type JsonObject = Record<string, unknown>;

const BOOTSTRAP_PATH = "/api/composed-reference-game/v1/bootstrap";
const SESSION_RENEW_PATH = "/api/composed-reference-game/v1/session/renew";
const STATE_PATH = "/api/composed-reference-game/v1/state";
const GAME_PATH = "/api/composed-reference-game/v1/game";
const GAME_EVENTS_PATH = "/api/composed-reference-game/v1/events";
const EXTENSIONS_PATH = "/api/composed-reference-game/v1/extensions";
const DISCOVERY_PATH = `${GAME_PATH}/installation/discovery`;
const DISCOVERY_CONFIRM_PATH = `${DISCOVERY_PATH}/confirm`;
const DISCOVERY_RETRY_PATH = `${DISCOVERY_PATH}/retry`;
const DISCOVERY_CANCEL_PATH = `${DISCOVERY_PATH}/cancel`;
const DISCOVERY_PICKER_PATH = `${DISCOVERY_PATH}/manual-picker`;
// source-expiry: wave3-settings-extension-split
const COMPAT_SETTINGS_OPERATION_IDS = ["game.stardew.settings.read", "game.stardew.settings.update"] as const;
// source-expiry: wave3-settings-extension-split
const COMPAT_SETTINGS_ROUTE_PATH = "/api/composed-reference-game/v1/game/stardew/settings";
const SESSION_COOKIE_NAME = "gb_composed_reference_game_session";
const SESSION_DURATION_MS = 7_200_000;
const MAX_BOOTSTRAP_BODY_BYTES = 4_096;
const BOOTSTRAP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

/**
 * The bounded, non-secret reason a composed *bootstrap* refusal fired.
 *
 * The bootstrap route is the one refusal a launch cannot see any other way: it is
 * the first request the page makes, it happens before any session exists, and - by
 * design - every one of its failure modes answers the same `unauthorized`, so the
 * launch said only "it did not open". Naming the branch on the response is additive
 * to the problem DTO rather than a change to it, so every code and status stays
 * exactly what it was and the client keeps classifying a bootstrap 401 as the
 * expired session it actually is.
 *
 * It is not the body's `cause` under another name. The body carries a bounded
 * producer code, which the browser client validates and words (`composedRootProblem`
 * below); this header is the raw branch report, and it is the only channel for the
 * refusals whose bodies stay closed on purpose - an origin guard, a token shape, a
 * token match, a consumed one-shot token are not producer codes the page could
 * classify. The launcher-side diagnostics and the live-run fixtures read it without
 * parsing the problem DTO. Where both channels carry the same fact, they are written
 * from one expression.
 *
 * The value never names, contains or is derived from the token, so a caller cannot
 * learn a valid token from it - not even the branch that says "yours was not this
 * server's".
 */
const BOOTSTRAP_CAUSE_HEADER = "x-gamebuddy-bootstrap-cause";

const INVALID_PROFILE_ERROR = "Invalid composed reference game browser profile.";
const INVALID_BOOTSTRAP_TOKEN_ERROR = "Invalid composed reference game browser bootstrap token.";
const INVALID_GAME_READER_ERROR = "Invalid composed reference game browser game reader configuration.";

class ControlledStateError extends Error {
  /**
   * The bounded, non-secret refusal this projection failed on, when it names one.
   * A producer failure keeps the producer's own bounded code, so the projection that
   * broke is distinguishable from every other one; anything that is not a bounded
   * code is never projected.
   */
  public readonly refusalCode: string | undefined;

  public constructor(refusalCode?: string) {
    super("Composed reference game browser state is invalid.");
    this.refusalCode = refusalCode;
  }
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactOwnKeys(value: JsonObject, keys: readonly string[]): boolean {
  const ownKeys = Object.keys(value);
  return ownKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isExactJsonContentType(contentType: string | undefined): boolean {
  return contentType === "application/json";
}

function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function parseSingleCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined) {
    return undefined;
  }

  let value: string | undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) {
      continue;
    }

    const cookieName = part.slice(0, separator).trim();
    if (cookieName !== name) {
      continue;
    }

    if (value !== undefined) {
      return undefined;
    }
    value = part.slice(separator + 1).trim();
  }

  return value;
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function sendProblem(response: ServerResponse, statusCode: number, code: string, cause?: string): void {
  sendJson(response, statusCode, cause === undefined ? { code } : { code, cause });
}

/**
 * The bootstrap refusal: exactly the problem DTO every other refusal sends, plus the
 * one additive fact the browser client's closed vocabulary cannot carry - which cause
 * fired. The body is unchanged, so nothing classifies differently; the bounded cause
 * is readable from the response by whoever has to diagnose the launch.
 */
function sendBootstrapProblem(response: ServerResponse, statusCode: number, code: string, cause: string): void {
  sendJson(response, statusCode, { code }, { [BOOTSTRAP_CAUSE_HEADER]: cause });
}

/**
 * The one body the composed root answers when it could not be assembled at all.
 *
 * Two routes read that root - the bootstrap that mints the session, and the
 * authenticated `/state` a page asks without one - and both answered a bare `409
 * state_unavailable` when the read threw. Neither half's own producer reaches this
 * body any more: a half that cannot be read is answered by leaving its member out
 * (`readChatHalf`/`readGameHalf`), which is what keeps one surface's fault from
 * refusing the other's document. What is left here is this Host failing to assemble a
 * document it just validated both halves of, so the cause is the broker's own name.
 */
function composedRootProblem(error: unknown): Readonly<{ code: "state_unavailable"; cause: string }> {
  return {
    code: "state_unavailable",
    cause:
      error instanceof ControlledStateError && error.refusalCode !== undefined
        ? error.refusalCode
        : "composed_root_projection_failed",
  };
}

/** Small fixed depth, so a cyclic or pathologically nested `cause` chain cannot make this walk unbounded. */
const MAX_LIFECYCLE_CAUSE_DEPTH = 6;

const BOUNDED_PRODUCER_CODE_PATTERN = /^[a-z][a-z0-9_]{0,95}$/;

/**
 * The first bounded code a refusal names, walking its `cause` chain outward-in and, when the chain names none,
 * falling back to the refusal's own message if that is bounded too.
 *
 * `isBounded` is the vocabulary the caller may project. The depth limit, the direction of the walk and the fallback
 * are properties of the chain rather than of the words on it, so there is one walk and each caller supplies only the
 * vocabulary - two walks would be two chances to disagree about which message is a code.
 */
function firstBoundedCode(error: unknown, isBounded: (message: string) => boolean): string | undefined {
  let current: unknown = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; depth < MAX_LIFECYCLE_CAUSE_DEPTH; depth += 1) {
    if (!(current instanceof Error)) break;
    if (isBounded(current.message)) return current.message;
    current = current.cause;
  }
  return error instanceof Error && isBounded(error.message) ? error.message : undefined;
}

/**
 * The bounded cause a refusal may carry. It is projected only where the composed code is itself generic -
 * `game_unavailable` / `state_unavailable` - i.e. only where the code alone does not tell the faults apart. A refusal
 * that already names its fault keeps exactly the body it had.
 */
function projectedLifecycleCause(error: unknown, code: string): string | undefined {
  if (code !== "game_unavailable" && code !== "state_unavailable") return undefined;
  return firstBoundedCode(error, (message) => BOUNDED_PRODUCER_CODE_PATTERN.test(message));
}

function sendLifecycleProblem(response: ServerResponse, statusCode: number, error: unknown, code: string): void {
  sendProblem(response, statusCode, code, projectedLifecycleCause(error, code));
}

async function readBody(request: IncomingMessage, maximumBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > maximumBytes) {
      throw new ControlledStateError();
    }
    chunks.push(bytes);
  }

  return Buffer.concat(chunks, totalBytes);
}

function parseBootstrapRequest(body: Buffer): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }

  if (
    !isRecord(parsed) ||
    !hasExactOwnKeys(parsed, ["apiVersion", "bootstrapToken"]) ||
    parsed.apiVersion !== 1 ||
    typeof parsed.bootstrapToken !== "string"
  ) {
    return undefined;
  }

  return parsed.bootstrapToken;
}

function isLiteralLoopbackOrigin(origin: URL): boolean {
  return origin.hostname === "127.0.0.1" || origin.hostname === "[::1]";
}

function requestHasExpectedHost(request: IncomingMessage, origin: URL): boolean {
  return request.headers.host === origin.host;
}

function hasEmptyRequestBodyHeaders(request: IncomingMessage): boolean {
  const contentLength = request.headers["content-length"];
  return request.headers["transfer-encoding"] === undefined && (contentLength === undefined || contentLength === "0");
}

function isEmptyQuery(url: URL): boolean {
  return url.search === "";
}

/**
 * True when the query carries nothing but the named parameters, each at most once.
 *
 * A repeated parameter is refused rather than read: `get` would answer the first and `getAll` the rest, which is two
 * different requests wearing one URL. Only the push route passes any name here, and only `cursor`.
 */
function hasOnlyQueryParams(url: URL, allowed: readonly string[]): boolean {
  if (url.search === "") return true;
  const names = [...url.searchParams.keys()];
  return (
    names.length > 0 &&
    names.every((name) => allowed.includes(name)) &&
    new Set(names).size === names.length &&
    names.length === url.searchParams.size
  );
}

function writeGameSseEvent(response: ServerResponse, event: GameEventV1, stream: GameEventStream): void {
  const id = stream.encodeCursor({ epoch: event.epoch, sequence: event.sequence });
  response.write(`id: ${id}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`);
}

/**
 * The one answer a cursor this stream cannot serve gets: a single frame naming why, then the end of the response.
 * It never carries facts, because the caller's projection is not this route's to guess at - the client replaces it
 * from `/game`, the same snapshot every Game command already confirms against.
 */
function sendGameSseResync(response: ServerResponse, stream: GameEventStream, reason: GameResyncReason): void {
  if (!response.headersSent) {
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
  }
  writeGameSseEvent(response, stream.resync(reason), stream);
  response.end();
}

/**
 * Runtime-branded opaque delegated-auth capability minted by the broker. It
 * carries no observable fields: a structural clone (including an
 * `Object.freeze` spread copy) or hand-written fake is not branded and every
 * broker-owned check fails closed before any Tavern operation.
 */
export type ComposedReferenceGameBrowserDelegatedAuthCapability = Readonly<object>;

/**
 * Broker-minted authenticated request context. It is opaque and branded with
 * the live broker session; only the guarded checks and projection below can
 * consume it, and only for requests this broker authenticated.
 */
export type ComposedReferenceGameBrowserAuthContext = Readonly<object>;

/**
 * Fieldless broker-owned capability for authenticating lifecycle activation
 * requests. It reveals no browser or request authority.
 */
export type ComposedReferenceGameBrowserLifecycleActivationIssuer = Readonly<object>;

/**
 * Fieldless, one-shot lifecycle activation admission. Its authority exists
 * only in this module's WeakMap and is bound to the issuing broker session.
 */
export type ComposedReferenceGameBrowserLifecycleActivationAdmission = Readonly<object>;

type DelegatedAuthState = Readonly<{
  /** Reads the broker's live session; an expired session is retired first. */
  currentSession(): BrowserSession | undefined;
  /** Reads the rotated-out session while its read-only grace window holds. */
  previousSession(): BrowserSession | undefined;
}>;

const delegatedAuthCapabilities = new WeakSet<object>();
const delegatedAuthStates = new WeakMap<object, DelegatedAuthState>();
const delegatedAuthContextSessions = new WeakMap<object, BrowserSession>();

type LifecycleActivationIssuerState = Readonly<{
  currentSession(): BrowserSession | undefined;
  previousSession(): BrowserSession | undefined;
  /**
   * The admitted wire shapes this broker publishes, by the one-shot operation each answers as. The route table is the
   * only declaration of them: a wire shape can mint no admission unless a row names it, and the operation a row is
   * admitted under is the row's own kind.
   */
  admissionOperations: ReadonlyMap<string, LifecycleAdmissionOperation>;
}>;

type LifecycleAdmissionOperation =
  | "discovery_read"
  | "discovery_confirm"
  | "discovery_retry"
  | "discovery_cancel"
  | "discovery_picker"
  | "settings_read"
  | "settings_update";
type LifecycleActivationAdmissionState = {
  readonly issuer: object;
  readonly session: BrowserSession;
  readonly operation: LifecycleAdmissionOperation;
  readonly readOnly: boolean;
  consumed: boolean;
};

const lifecycleActivationIssuers = new WeakMap<object, LifecycleActivationIssuerState>();
const lifecycleActivationAdmissions = new WeakMap<object, LifecycleActivationAdmissionState>();

/**
 * Controlled allow/deny: true only for the exact broker-minted capability
 * object. Used by the internal delegated Tavern factory to reject forged
 * capabilities during construction, before any Tavern operation.
 */
export function isComposedReferenceGameBrowserDelegatedAuthCapability(
  value: unknown,
): value is ComposedReferenceGameBrowserDelegatedAuthCapability {
  return typeof value === "object" && value !== null && delegatedAuthCapabilities.has(value);
}

/**
 * Controlled allow/deny: verifies the request against the broker's own
 * session cookie, origin rules, and expiry. Returns a branded authenticated
 * context when admitted, or null when unauthenticated, forged, or closed.
 * The broker stays the sole session/CSRF owner; no raw session facts leave
 * through this seam.
 */
export function verifyComposedReferenceGameBrowserAuth(
  capability: ComposedReferenceGameBrowserDelegatedAuthCapability,
  request: IncomingMessage,
  origin: string,
): ComposedReferenceGameBrowserAuthContext | null {
  const state = delegatedAuthStates.get(capability);
  if (state === undefined || !isSameOriginRead(request, origin)) {
    return null;
  }

  const bearerToken = parseSingleCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  if (bearerToken === undefined) {
    return null;
  }
  const activeSession = state.currentSession();
  const previousSession = request.method === "GET" ? state.previousSession() : undefined;
  const matchedSession =
    activeSession !== undefined && timingSafeStringEqual(bearerToken, activeSession.bearerToken)
      ? activeSession
      : previousSession !== undefined && timingSafeStringEqual(bearerToken, previousSession.bearerToken)
        ? previousSession
        : undefined;
  if (matchedSession === undefined) {
    return null;
  }

  const context = Object.freeze({});
  delegatedAuthContextSessions.set(context, matchedSession);
  return context;
}

function singleHeaderValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Controlled allow/deny: constant-time CSRF comparison bound to the exact
 * verified broker session. Any other or forged context is denied.
 */
export function checkComposedReferenceGameBrowserAuthCsrf(
  context: ComposedReferenceGameBrowserAuthContext,
  request: IncomingMessage,
): boolean {
  const activeSession = delegatedAuthContextSessions.get(context);
  if (activeSession === undefined) {
    return false;
  }
  const submitted = singleHeaderValue(request.headers["x-csrf-token"]);
  return submitted !== undefined && timingSafeStringEqual(submitted, activeSession.csrfToken);
}

/**
 * Brokers the exact wire-visible projection values for the already-verified
 * request. Only the internal delegated Tavern handler consumes this to render
 * the mounted Chat snapshot body; a forged or foreign context is rejected.
 */
export function composedReferenceGameBrowserAuthProjection(
  context: ComposedReferenceGameBrowserAuthContext,
): Readonly<{ csrfToken: string; browserSessionExpiresAtMs: number }> {
  const activeSession = delegatedAuthContextSessions.get(context);
  if (activeSession === undefined) {
    throw new Error("composed_reference_game_auth_context_invalid");
  }
  return Object.freeze({
    csrfToken: activeSession.csrfToken,
    browserSessionExpiresAtMs: activeSession.expiresAtMs,
  });
}

/**
 * Authenticates a prospective lifecycle activation without dispatching a
 * route. Successful admissions are fieldless, session-bound, and one-shot.
 */
export function issueComposedReferenceGameBrowserLifecycleActivationAdmission(
  issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer,
  request: IncomingMessage,
  origin: string,
): ComposedReferenceGameBrowserLifecycleActivationAdmission | null {
  const issuerState = lifecycleActivationIssuers.get(issuer);
  if (issuerState === undefined) {
    return null;
  }

  let originUrl: URL;
  let requestUrl: URL;
  try {
    originUrl = new URL(origin);
    requestUrl = new URL(request.url ?? "/", originUrl);
  } catch {
    return null;
  }

  if (!isEmptyQuery(requestUrl)) {
    return null;
  }

  const operation = issuerState.admissionOperations.get(routeKey(request.method, requestUrl.pathname));
  if (operation === undefined) {
    return null;
  }

  if (
    originUrl.protocol !== "http:" ||
    !isLiteralLoopbackOrigin(originUrl) ||
    requestUrl.origin !== originUrl.origin ||
    !requestHasExpectedHost(request, originUrl)
  ) {
    return null;
  }
  const readOnly = request.method === "GET";
  if (
    readOnly
      ? !isSameOriginRead(request, origin)
      : !isSameOriginMutation(request, origin) ||
        !isExactJsonContentType(singleHeaderValue(request.headers["content-type"]))
  ) {
    return null;
  }

  const bearerToken = parseSingleCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  if (bearerToken === undefined) {
    return null;
  }
  const submittedCsrf = singleHeaderValue(request.headers["x-csrf-token"]);
  const activeSession = issuerState.currentSession();
  const previousSession = readOnly ? issuerState.previousSession() : undefined;
  const matchedSession =
    activeSession !== undefined &&
    timingSafeStringEqual(bearerToken, activeSession.bearerToken) &&
    (readOnly || (submittedCsrf !== undefined && timingSafeStringEqual(submittedCsrf, activeSession.csrfToken)))
      ? activeSession
      : previousSession !== undefined && timingSafeStringEqual(bearerToken, previousSession.bearerToken)
        ? previousSession
        : undefined;
  if (matchedSession === undefined) {
    return null;
  }

  const admission: ComposedReferenceGameBrowserLifecycleActivationAdmission = Object.freeze({});
  lifecycleActivationAdmissions.set(admission, {
    issuer,
    session: matchedSession,
    operation,
    readOnly,
    consumed: false,
  });
  return admission;
}

/**
 * Consumes an admission exactly once. Consumption is recorded synchronously
 * before the callback starts; the callback receives only the broker-minted
 * lifecycle browser-session identity and absolute expiry.
 */
export function consumeComposedReferenceGameBrowserLifecycleActivationAdmission<T>(
  issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer,
  admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  expectedOperation: LifecycleAdmissionOperation,
  callback: (facts: LifecycleActivationFacts) => T,
): T | undefined {
  const admissionState = lifecycleActivationAdmissions.get(admission);
  if (admissionState === undefined || admissionState.consumed) {
    return undefined;
  }

  const issuerState = lifecycleActivationIssuers.get(issuer);
  const activeSession = issuerState?.currentSession();
  const previousSession = admissionState.readOnly ? issuerState?.previousSession() : undefined;
  const admissibleSession =
    activeSession !== undefined && activeSession === admissionState.session
      ? activeSession
      : previousSession !== undefined && previousSession === admissionState.session
        ? previousSession
        : undefined;
  if (
    admissionState.issuer !== issuer ||
    admissionState.operation !== expectedOperation ||
    admissibleSession === undefined
  ) {
    return undefined;
  }

  // This is the one-shot linearization point, after authority validation but
  // synchronously before user code can run or re-enter.
  admissionState.consumed = true;
  return callback(
    Object.freeze({
      browserSessionId: admissibleSession.lifecycleSessionId,
      expiresAtMs: admissibleSession.expiresAtMs,
    }),
  );
}

/**
 * The wire shape that decides which route answers a request: the HTTP method plus the exact path. A method or path the
 * table does not name is refused by the router itself, so anything it never named is `404 not_found`, exactly as it
 * was.
 */
function routeKey(method: string | undefined, pathname: string): string {
  return `${method ?? ""} ${pathname}`;
}

/** An inbound request, resolved to the route that answers it. */
type RouteRequest = Readonly<{
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  origin: string;
  /** The fieldless issuer this handler minted; an admitted route consumes its own one-shot admission through it. */
  issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer;
}>;

/** One declared inbound kind: the wire shape it answers, and the handler that answers it. */
type ComposedBrowserRoute = Readonly<{
  method: "GET" | "POST" | "PUT";
  path: string;
  handle(request: RouteRequest): Promise<void>;
}>;

/** The inbound kinds that carry no lifecycle admission. */
type SessionRouteKind = "bootstrap" | "session_renew" | "state_read" | "game_read" | "game_events" | "extensions_read";

/** What a route requires of the request body before its seam runs. */
type RouteBody =
  /** The GET projections read no body at all. */
  | Readonly<{ kind: "absent" }>
  /** Exactly zero bytes: the activation command is named by its admission, not by a body. */
  | Readonly<{ kind: "empty" }>
  /** One JSON command, bound by the route's own schema. */
  | Readonly<{ kind: "command"; check(value: unknown): boolean }>
  /** One JSON value as-is, for a capability that validates its own command shape. */
  | Readonly<{ kind: "json" }>;

/** The command a route's seam takes, or the fact that the request was already refused. */
type CommandRead = Readonly<{ ok: true; command: unknown }> | Readonly<{ ok: false }>;

/** How a route answers the result its seam produced. */
type RouteReply =
  /** `204` and no body: the seam's own outcome is the whole answer. */
  | Readonly<{ kind: "empty" }>
  /** `200` and the result, once its own contract accepts it. */
  | Readonly<{ kind: "result"; check(value: unknown): boolean }>
  /** `200` and the result byte for byte, with the length it measured. */
  | Readonly<{ kind: "raw" }>;

/** How a thrown seam failure becomes a refusal. */
type RouteFailure = Readonly<{ statusCode: number; code(error: unknown): string }>;

/**
 * One lifecycle route: the wire shape it answers, the body shape it requires, what it invokes, how it replies, and how
 * its failure is refused. None of it is per-kind logic - `dispatchLifecycleRoute` is the whole of the fold, which is
 * what keeps a row from growing a branch of its own.
 */
type LifecycleRouteSpec<C> = Readonly<{
  method: "GET" | "POST";
  path: string;
  /** Whether the profile this handler was built for mounts the operation behind the route. */
  mounted: boolean;
  body: RouteBody;
  run(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission, command: C): Promise<unknown>;
  reply: RouteReply;
  failure: RouteFailure;
}>;

/** One platform route's own seams: what it runs, what it answers, and the two wire shapes it binds. */
type PlatformRouteSpec = Readonly<{
  run(command: unknown): Promise<ComposedPlatformPreferenceV1>;
  project(preference: ComposedPlatformPreferenceV1): unknown;
  commandCheck: ((value: unknown) => boolean) | null;
  replyCheck(value: unknown): boolean;
}>;

/**
 * A compiled validator's own `Check`, carried with its receiver: the validator keeps its state on `this`, so a bare
 * method reference in a row would be called on nothing.
 */
function boundCheck(validator: Readonly<{ Check(value: unknown): boolean }>): (value: unknown) => boolean {
  return (value) => validator.Check(value);
}

/**
 * One of the platform member's two page-level preferences, as the wire shape its own route publishes.
 *
 * The record holds both in one revision and each route answers only its own field, so a panel reads the fact it
 * shows rather than a record whose other half it would have to ignore. The revision is the record's: two routes
 * answering the same number are one authority read twice, not two revisions.
 */
function appearancePreferenceOf(preference: ComposedPlatformPreferenceV1): TavernAppearancePreferenceV1 {
  return { revision: preference.revision, appearance: preference.appearance };
}

function localePreferenceOf(preference: ComposedPlatformPreferenceV1): TavernUiLanguagePreferenceV1 {
  return { revision: preference.revision, locale: preference.locale };
}

/**
 * The two refusals every route shares, in the order they have always been answered in: an operation the profile does
 * not mount is `404 not_found` - the route is not published - and a mounted route asked with a query or a body its
 * shape does not carry is `409 malformed_request`. Returns whether it refused.
 */
function refuseRouteRequest(response: ServerResponse, mounted: boolean, wellFormed: boolean): boolean {
  if (mounted && wellFormed) {
    return false;
  }
  sendProblem(response, mounted ? 409 : 404, mounted ? "malformed_request" : "not_found");
  return true;
}

/**
 * A refusal on the bootstrap route names its bounded cause; every refusal on every other route is exactly what it was:
 * the same code, the same status, the same body, and no added header. One helper, because the router refuses an
 * unauthenticated origin before it knows which route the caller meant.
 */
function refuseWithBootstrapCause(context: RouteRequest, statusCode: number, code: string, cause: string): void {
  if (context.url.pathname === BOOTSTRAP_PATH) {
    sendBootstrapProblem(context.response, statusCode, code, cause);
    return;
  }
  sendProblem(context.response, statusCode, code);
}

function sendNoContent(response: ServerResponse): void {
  response.writeHead(204, { "cache-control": "no-store", "content-length": "0" });
  response.end();
}

/**
 * A one-shot admission bound to the live request, or `undefined` after the `401` every route answers a caller who has
 * none with.
 */
function openRouteAdmission(
  context: RouteRequest,
): ComposedReferenceGameBrowserLifecycleActivationAdmission | undefined {
  const admission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
    context.issuer,
    context.request,
    context.origin,
  );
  if (admission !== null) {
    return admission;
  }
  sendProblem(context.response, 401, "unauthorized");
  return undefined;
}

/**
 * The command the route's seam takes, read from the body the route declares. All three refusals here are the same one,
 * as they always were: the body could not be read, is not JSON, or is not the command its own schema binds.
 */
async function readRouteCommand(context: RouteRequest, body: RouteBody): Promise<CommandRead> {
  if (body.kind === "absent") {
    return { ok: true, command: undefined };
  }

  let bytes: Buffer;
  try {
    bytes = await readBody(context.request, body.kind === "empty" ? 0 : MAX_BOOTSTRAP_BODY_BYTES);
  } catch {
    sendProblem(context.response, 409, "malformed_request");
    return { ok: false };
  }

  if (body.kind === "empty") {
    if (bytes.length === 0) {
      return { ok: true, command: undefined };
    }
    sendProblem(context.response, 409, "malformed_request");
    return { ok: false };
  }

  let command: unknown;
  try {
    command = JSON.parse(bytes.toString("utf8"));
  } catch {
    sendProblem(context.response, 409, "malformed_request");
    return { ok: false };
  }

  if (body.kind === "command" && !body.check(command)) {
    sendProblem(context.response, 409, "malformed_request");
    return { ok: false };
  }

  return { ok: true, command };
}

/**
 * The response a result earns. A result its own contract rejects is never sent: the refusal is the generic
 * `state_unavailable` at `409`, which is what every one of these routes already answered a result that named no
 * bounded cause with - the discovery rows by sending it directly, the rest by failing the check before `sendJson`.
 */
function writeRouteReply(response: ServerResponse, reply: RouteReply, result: unknown): void {
  if (reply.kind === "empty") {
    sendNoContent(response);
    return;
  }

  if (reply.kind === "raw") {
    const payload = Buffer.from(JSON.stringify(result), "utf8");
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-type": "application/json",
      "content-length": String(payload.length),
    });
    response.end(payload);
    return;
  }

  if (!reply.check(result)) {
    sendProblem(response, 409, "state_unavailable");
    return;
  }

  sendJson(response, 200, result);
}

/**
 * The fold every lifecycle kind is answered by: its mount check, its one-shot admission, the body shape it declares,
 * its seam, and its declared reply - or the refusal its own mapper names. Nothing below this line knows a kind.
 */
async function dispatchLifecycleRoute<C>(spec: LifecycleRouteSpec<C>, context: RouteRequest): Promise<void> {
  const wellFormed =
    isEmptyQuery(context.url) && (spec.method !== "GET" || hasEmptyRequestBodyHeaders(context.request));
  if (refuseRouteRequest(context.response, spec.mounted, wellFormed)) {
    return;
  }

  const admission = openRouteAdmission(context);
  if (admission === undefined) {
    return;
  }

  const command = await readRouteCommand(context, spec.body);
  if (!command.ok) {
    return;
  }

  try {
    writeRouteReply(context.response, spec.reply, await spec.run(admission, command.command as C));
  } catch (error) {
    sendLifecycleProblem(context.response, spec.failure.statusCode, error, spec.failure.code(error));
  }
}

function lifecycleRoute<C>(spec: LifecycleRouteSpec<C>): ComposedBrowserRoute {
  return { method: spec.method, path: spec.path, handle: (context) => dispatchLifecycleRoute(spec, context) };
}

/**
 * The table as pairs, with the kind each row answers as beside it. The cast is sound by construction: every table it
 * is given is held to `Record<LifecycleAdmissionOperation, …>` by its own `satisfies`, so it can yield no other key.
 */
function routeEntries(
  table: Readonly<Record<LifecycleAdmissionOperation, ComposedBrowserRoute>>,
): readonly (readonly [LifecycleAdmissionOperation, ComposedBrowserRoute])[] {
  return Object.entries(table) as readonly (readonly [LifecycleAdmissionOperation, ComposedBrowserRoute])[];
}

export type ComposedReferenceGameBrowserRequestHandler = Readonly<{
  handle(request: IncomingMessage, response: ServerResponse, origin: string): void;
  /**
   * Broker-minted runtime-branded opaque delegated-auth capability. The
   * broker stays the sole bootstrap/cookie/session/CSRF owner; this opaque
   * handle plus the guarded checks above are the only delegation surface for
   * the composed shell. A forged capability fails before any Tavern operation.
   */
  readonly delegatedAuthCapability: ComposedReferenceGameBrowserDelegatedAuthCapability;
  /** Fieldless capability for an internal lifecycle coordinator. */
  readonly lifecycleActivationIssuer: ComposedReferenceGameBrowserLifecycleActivationIssuer;
  /**
   * Mints a short-TTL, single-use renewal bootstrap token for the internal Host control seam.
   * It is never published over HTTP; the launcher redeems it through the ordinary bootstrap route
   * to rotate bearer/cookie/CSRF and slide the new session's two-hour expiry forward from renewal time.
   */
  issueRenewalBootstrapToken(options?: Readonly<{ ttlMs?: number }>): string;
  close(): Promise<void>;
}>;

export function createComposedReferenceGameBrowserRequestHandler(
  options: ComposedReferenceGameBrowserRequestHandlerOptions,
): ComposedReferenceGameBrowserRequestHandler {
  if (!isComposedReferenceGameBrowserProfile(options.profile)) {
    throw new Error(INVALID_PROFILE_ERROR);
  }
  if (!BOOTSTRAP_TOKEN_PATTERN.test(options.bootstrapToken)) {
    throw new Error(INVALID_BOOTSTRAP_TOKEN_ERROR);
  }
  if (
    (options.profile.gameProfile === null && options.readGame !== undefined) ||
    (options.profile.gameProfile !== null && options.readGame === undefined)
  ) {
    throw new Error(INVALID_GAME_READER_ERROR);
  }
  const discoveryOperationIds: readonly (typeof GAME_BROWSER_OPERATION_IDS_V1)[number][] = [
    "game.installation.discovery.read",
    "game.installation.discovery.confirm",
    "game.installation.discovery.retry",
    "game.installation.discovery.cancel",
    "game.installation.discovery.manual_picker",
  ];
  const discoveryOperationsMounted = discoveryOperationIds.map(
    (id) => options.profile.gameProfile?.operationIds.includes(id) === true,
  );
  const discoveryMounted = discoveryOperationsMounted.some(Boolean);
  const discoveryCallbacksMounted =
    options.gameDiscovery !== undefined &&
    typeof options.gameDiscovery.read === "function" &&
    typeof options.gameDiscovery.confirm === "function" &&
    typeof options.gameDiscovery.retry === "function" &&
    typeof options.gameDiscovery.cancel === "function" &&
    typeof options.gameDiscovery.manualPicker === "function";
  if (
    discoveryMounted !== discoveryCallbacksMounted ||
    discoveryOperationsMounted.some((mounted) => mounted !== discoveryMounted)
  ) {
    throw new Error("Composed reference-game discovery operations are mismounted");
  }
  const settingsOperationIds = options.gameSettings?.operationIds ?? COMPAT_SETTINGS_OPERATION_IDS;
  const settingsRoutePath = options.gameSettings?.routePath ?? COMPAT_SETTINGS_ROUTE_PATH;
  const settingsOperationsMounted = settingsOperationIds.map(
    (id) => (options.profile.gameProfile?.operationIds as readonly string[] | undefined)?.includes(id) === true,
  );
  const settingsMounted = settingsOperationsMounted.some(Boolean);
  const settingsCallbacksMounted =
    options.gameSettings !== undefined &&
    typeof options.gameSettings.read === "function" &&
    typeof options.gameSettings.update === "function" &&
    typeof options.gameSettings.problemCode === "function";
  if (
    settingsMounted !== settingsCallbacksMounted ||
    settingsOperationsMounted.some((mounted) => mounted !== settingsMounted)
  ) {
    throw new Error("Composed reference-game settings operations are mismounted");
  }

  let closed = false;
  let bootstrapConsumed = false;
  let session: BrowserSession | undefined;
  let previousSession: BrowserSession | undefined;
  let previousSessionGraceExpiresAtMs = 0;
  let renewalBootstrapToken: RenewalBootstrapToken | undefined;
  let consumedRenewalBootstrapToken: string | undefined;
  const readNow = (): number => (options.now === undefined ? Date.now() : options.now());
  const dispatches = new Set<Promise<void>>();
  /** Every open Game event connection, so a closed handler stops answering on all of them. */
  const gameEventConnections = new Set<() => void>();

  const delegatedAuthCapability: ComposedReferenceGameBrowserDelegatedAuthCapability = Object.freeze({});
  delegatedAuthCapabilities.add(delegatedAuthCapability);
  const currentSession = (): BrowserSession | undefined => {
    if (closed) {
      return undefined;
    }
    const nowMs = readNow();
    if (session !== undefined && session.expiresAtMs <= nowMs) {
      session = undefined;
    }
    return session;
  };
  const currentPreviousSession = (): BrowserSession | undefined => {
    if (closed || previousSession === undefined) {
      return undefined;
    }
    const nowMs = readNow();
    if (previousSessionGraceExpiresAtMs <= nowMs || previousSession.expiresAtMs <= nowMs) {
      previousSession = undefined;
      previousSessionGraceExpiresAtMs = 0;
      return undefined;
    }
    return previousSession;
  };
  const authenticateShellControl = (request: IncomingMessage, _origin: string): BrowserSession | null => {
    const bearerToken = parseSingleCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (bearerToken === undefined) return null;
    const activeSession = currentSession();
    return activeSession !== undefined && timingSafeStringEqual(bearerToken, activeSession.bearerToken)
      ? activeSession
      : null;
  };
  const issueRenewalBootstrapToken = (renewalOptions?: Readonly<{ ttlMs?: number }>): string => {
    if (closed) {
      throw new Error("composed_reference_game_browser_closed");
    }
    const minted = createRenewalBootstrapToken(readNow(), renewalOptions?.ttlMs);
    renewalBootstrapToken = minted;
    return minted.token;
  };
  delegatedAuthStates.set(delegatedAuthCapability, {
    currentSession,
    previousSession: currentPreviousSession,
  });

  // Registered with its issuer state below, once the route table that decides which wire shapes it may admit exists.
  const lifecycleActivationIssuer: ComposedReferenceGameBrowserLifecycleActivationIssuer = Object.freeze({});

  const createContext = (activeSession: BrowserSession): ComposedReferenceGameBrowserReadContext =>
    Object.freeze({
      csrfToken: activeSession.csrfToken,
      browserSessionExpiresAtMs: activeSession.expiresAtMs,
    });

  /**
   * The Game half of a root this Host holds a Game profile for, or `undefined` when it could not be produced.
   *
   * The two halves of a composed root are two producer seams - `options.readChat` and `options.readGame` - and
   * that is the whole predicate this function rests on: a failure is the Game half's when the Game producer
   * (or the check of what it answered) is what failed, and the Chat half's when the Chat producer is. Nothing
   * here reads a message, a code or any other text the producer may have written; what it names stays the
   * producer's, and `/game` still reports it (`readGameRoute` is the Game half's authority, not this root).
   *
   * `undefined` is therefore a third answer beside a projection and `null`: `null` is a mount whose profile
   * carries no Game at all (`options.readGame === undefined`), and `undefined` is a Game profile whose
   * projection this read did not get a valid answer out of. The root answers those two differently - see the
   * `game` member of `ComposedReferenceGameBrowserRootV1Schema`.
   */
  const readGameHalf = async (
    readGame: NonNullable<ComposedReferenceGameBrowserRequestHandlerOptions["readGame"]>,
    context: ComposedReferenceGameBrowserReadContext,
  ): Promise<GameBrowserStateV1 | undefined> => {
    let game: GameBrowserStateV1;
    try {
      game = await readGame(context);
    } catch {
      return undefined;
    }

    if (
      options.profile.gameProfile === null ||
      !GameBrowserValidatorsV1.GameBrowserStateV1Schema.Check(game) ||
      game.build.profileId !== options.profile.gameProfile.profileId ||
      game.csrfToken !== context.csrfToken ||
      game.browserSession.expiresAtMs !== context.browserSessionExpiresAtMs
    ) {
      return undefined;
    }

    return game;
  };

  /**
   * The Chat half, or `undefined` when this Host could not produce one.
   *
   * The same two checks the Game half makes, on the same seam: the producer threw, or what it answered is not
   * the projection this Host publishes on this session. `undefined` is the answer a Chat-half fault gets, and it
   * costs the conversation, the settings and the memory - the producers that read through this one - and no part
   * of the Game half.
   */
  const readChatHalf = async (
    context: ComposedReferenceGameBrowserReadContext,
  ): Promise<TavernStateSnapshotV1 | undefined> => {
    let chat: TavernStateSnapshotV1;
    try {
      chat = await options.readChat(context);
    } catch {
      return undefined;
    }

    if (
      !TavernBrowserValidatorsV1.TavernStateSnapshotV1Schema.Check(chat) ||
      chat.build.profileId !== options.profile.tavernProfile.profileId ||
      chat.csrfToken !== context.csrfToken ||
      chat.browserSession.expiresAtMs !== context.browserSessionExpiresAtMs
    ) {
      return undefined;
    }

    return chat;
  };

  /**
   * The platform member of this root, or `undefined` when this Host could not publish it.
   *
   * It carries the SESSION's own facts, so it is built here rather than read from a producer: the token, the
   * expiry and the connection's availability are this broker's own, and only the preferences come from a seam.
   * `undefined` is the same answer a half's fault gets and it is answered differently on purpose - a root without
   * a `platform` member is a root the shell can stand over only by saying so, whereas a root without a half is the
   * shell missing one surface. Nothing here is derived from a half, which is the whole point of the member.
   */
  const readPlatformMember = async (context: ComposedReferenceGameBrowserReadContext): Promise<unknown | undefined> => {
    const platform = options.platform;
    if (platform === undefined) {
      return undefined;
    }

    let preference: ComposedPlatformPreferenceV1;
    try {
      preference = await platform.read();
    } catch {
      return undefined;
    }

    const member = {
      apiVersion: 1,
      csrfToken: context.csrfToken,
      browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
      preference,
      connection: platform.connection,
    };

    if (!ComposedReferenceGameBrowserValidatorsV1.ComposedPlatformStateV1Schema.Check(member)) {
      return undefined;
    }

    return member;
  };

  /**
   * One read of the composed root: each half from its own producer, and each half's failure costing that half.
   *
   * A Chat half that cannot be read answers a root with no `chat` member at all, exactly as a Game half that
   * cannot be read answers one with no `game` - the two surfaces are peers, and neither producer is the other's
   * document. That is what keeps the one-time bootstrap credential usable, and the session it minted readable,
   * on a Host whose Chat side is the broken one: the Game surface still mounts and still runs the game.
   *
   * The `platform` member is neither half's: it is read first because it is the session both halves are read
   * under, so a root whose platform could not be projected has no token to act with and the shell says exactly
   * that instead of drawing a surface with nothing behind it.
   */
  const readComposedRoot = async (context: ComposedReferenceGameBrowserReadContext): Promise<unknown> => {
    const platform = await readPlatformMember(context);
    const chat = await readChatHalf(context);
    const game = options.readGame === undefined ? null : await readGameHalf(options.readGame, context);

    const composed = {
      apiVersion: 1,
      build: {
        browserContract: "composed_reference_game_browser_api/v1",
        profileId: "gamebuddy.composed.reference-game",
      },
      ...(platform === undefined ? {} : { platform }),
      ...(chat === undefined ? {} : { chat }),
      ...(game === undefined ? {} : { game }),
    };

    if (!ComposedReferenceGameBrowserValidatorsV1.ComposedReferenceGameBrowserRootV1Schema.Check(composed)) {
      throw new ControlledStateError("composed_root_invalid");
    }

    return composed;
  };

  const readGame = async (context: ComposedReferenceGameBrowserReadContext): Promise<GameBrowserStateV1> => {
    if (options.readGame === undefined || options.profile.gameProfile === null) {
      throw new ControlledStateError();
    }

    let game: GameBrowserStateV1;
    try {
      game = await options.readGame(context);
    } catch {
      throw new ControlledStateError();
    }

    if (
      !GameBrowserValidatorsV1.GameBrowserStateV1Schema.Check(game) ||
      game.build.profileId !== options.profile.gameProfile.profileId ||
      game.csrfToken !== context.csrfToken ||
      game.browserSession.expiresAtMs !== context.browserSessionExpiresAtMs
    ) {
      throw new ControlledStateError();
    }

    return game;
  };

  /**
   * Validates and consumes one submitted bootstrap token (renewal or launch) at `nowMs`. Returns the refusal cause,
   * or undefined once the token has been redeemed.
   */
  const redeemBootstrapToken = (submittedToken: string, nowMs: number): string | undefined => {
    const renewal = renewalBootstrapToken;
    if (renewal !== undefined && timingSafeStringEqual(submittedToken, renewal.token)) {
      if (renewal.expiresAtMs <= nowMs) {
        return "bootstrap_token_expired";
      }
      // Single-use: the candidate is consumed before the projection reads, exactly like the
      // initial launch token; a failed root read never makes a spent renewal token redeemable.
      renewalBootstrapToken = undefined;
      consumedRenewalBootstrapToken = submittedToken;
      return undefined;
    }
    if (
      consumedRenewalBootstrapToken !== undefined &&
      timingSafeStringEqual(submittedToken, consumedRenewalBootstrapToken)
    ) {
      return "bootstrap_token_consumed";
    }
    if (bootstrapConsumed) {
      // The one-shot token was already redeemed. This is what a reload, a second tab or a stale entry looks like, and
      // it is a different situation from a token this server never minted.
      return "bootstrap_token_consumed";
    }
    if (!timingSafeStringEqual(submittedToken, options.bootstrapToken)) {
      // The one refusal that is deliberately reported no further than this: the caller learns its token is not this
      // server's, and nothing at all about the token that is.
      return "bootstrap_token_mismatch";
    }
    bootstrapConsumed = true;
    return undefined;
  };

  /**
   * The bootstrap route: the one refusal a launch cannot see any other way, and the one route that mints the session
   * every other route reads. Each branch names itself on the response, and every code and status is exactly what it
   * was.
   */
  const handleBootstrap = async (context: RouteRequest): Promise<void> => {
    if (!isEmptyQuery(context.url)) {
      refuseWithBootstrapCause(context, 409, "malformed_request", "bootstrap_query_rejected");
      return;
    }
    if (!isExactOrigin(context.request, context.origin)) {
      refuseWithBootstrapCause(context, 401, "unauthorized", "bootstrap_origin_header_mismatch");
      return;
    }
    if (!hasAdmissibleSecFetchSite(context.request)) {
      refuseWithBootstrapCause(context, 401, "unauthorized", "bootstrap_fetch_site_rejected");
      return;
    }
    if (!isExactJsonContentType(context.request.headers["content-type"])) {
      refuseWithBootstrapCause(context, 409, "malformed_request", "bootstrap_content_type_rejected");
      return;
    }

    let body: Buffer;
    try {
      body = await readBody(context.request, MAX_BOOTSTRAP_BODY_BYTES);
    } catch {
      refuseWithBootstrapCause(context, 409, "malformed_request", "bootstrap_body_unreadable");
      return;
    }

    const submittedToken = parseBootstrapRequest(body);
    if (submittedToken === undefined) {
      refuseWithBootstrapCause(context, 401, "unauthorized", "bootstrap_request_malformed");
      return;
    }
    if (!BOOTSTRAP_TOKEN_PATTERN.test(submittedToken)) {
      refuseWithBootstrapCause(context, 401, "unauthorized", "bootstrap_token_shape_invalid");
      return;
    }
    const nowMs = readNow();
    const tokenRefusal = redeemBootstrapToken(submittedToken, nowMs);
    if (tokenRefusal !== undefined) {
      refuseWithBootstrapCause(context, 401, "unauthorized", tokenRefusal);
      return;
    }

    const candidateSession: BrowserSession = {
      bearerToken: randomBytes(32).toString("base64url"),
      csrfToken: randomBytes(32).toString("base64url"),
      lifecycleSessionId: randomBytes(32).toString("base64url"),
      // Each session carries its own two-hour TTL; active renewal slides the expiry forward from now.
      expiresAtMs: nowMs + SESSION_DURATION_MS,
    };

    try {
      const composed = await readComposedRoot(createContext(candidateSession));
      const rotatedOut = currentSession();
      const commitNowMs = readNow();
      session = candidateSession;
      if (rotatedOut !== undefined) {
        previousSession = rotatedOut;
        previousSessionGraceExpiresAtMs = commitNowMs + DEFAULT_PREVIOUS_SESSION_GRACE_MS;
      }
      sendJson(context.response, 200, composed, {
        "set-cookie": `${SESSION_COOKIE_NAME}=${candidateSession.bearerToken}; HttpOnly; SameSite=Strict; Path=/`,
      });
    } catch (error) {
      // The candidate never became a session: the authoritative root projection is what mints one, so a
      // broken producer cannot corrupt an already-active session. The refusal names the projection that
      // broke (or the producer's own bounded code) in the body and the branch on the header, because a
      // bootstrap that consumed its token and then answered a bare `state_unavailable` is exactly the
      // launch that could not be diagnosed.
      const problem = composedRootProblem(error);
      sendJson(context.response, 409, problem, { [BOOTSTRAP_CAUSE_HEADER]: problem.cause });
    }
  };

  /**
   * The authenticated read both session routes share: no query, no request body, a same-origin caller, and this
   * broker's own live session cookie. A session past its expiry is retired here, where it has always been retired.
   */
  const openSessionContext = async (
    context: RouteRequest,
    allowedQuery: readonly string[] = [],
  ): Promise<ComposedReferenceGameBrowserReadContext | undefined> => {
    if (!hasOnlyQueryParams(context.url, allowedQuery) || !hasEmptyRequestBodyHeaders(context.request)) {
      sendProblem(context.response, 409, "malformed_request");
      return undefined;
    }
    if (!isSameOriginRead(context.request, context.origin)) {
      sendProblem(context.response, 401, "unauthorized");
      return undefined;
    }

    let body: Buffer;
    try {
      body = await readBody(context.request, 0);
    } catch {
      sendProblem(context.response, 409, "malformed_request");
      return undefined;
    }
    if (body.length !== 0) {
      sendProblem(context.response, 409, "malformed_request");
      return undefined;
    }

    const bearerToken = parseSingleCookie(context.request.headers.cookie, SESSION_COOKIE_NAME);
    if (bearerToken === undefined) {
      sendProblem(context.response, 401, "unauthorized");
      return undefined;
    }
    const activeSession = currentSession();
    let matchedSession: BrowserSession | undefined;
    if (activeSession !== undefined && timingSafeStringEqual(bearerToken, activeSession.bearerToken)) {
      matchedSession = activeSession;
    } else if (context.request.method === "GET") {
      const previous = currentPreviousSession();
      if (previous !== undefined && timingSafeStringEqual(bearerToken, previous.bearerToken)) {
        matchedSession = previous;
      }
    }
    if (matchedSession === undefined) {
      sendProblem(context.response, 401, "unauthorized");
      return undefined;
    }

    return createContext(matchedSession);
  };

  const readStateRoute = async (context: RouteRequest): Promise<void> => {
    const readContext = await openSessionContext(context);
    if (readContext === undefined) {
      return;
    }
    try {
      sendJson(context.response, 200, await readComposedRoot(readContext));
    } catch (error) {
      sendJson(context.response, 409, composedRootProblem(error));
    }
  };

  /**
   * A discovered extension's safe, read-only projection. Only manifest fields
   * the player may read cross the wire: no entrypoint, homepage, description or
   * other free-form manifest text, and nothing is ever loaded or executed.
   */
  const projectDiscoveredExtension = (extension: DiscoveredExtension) =>
    Object.freeze({
      adapterId: extension.adapterId,
      displayName: extension.displayName,
      version: extension.version,
      capabilities: extension.capabilities,
      permissionSummary: extension.permissionSummary,
      enabled: false as const,
    });

  const readExtensionsRoute = async (context: RouteRequest): Promise<void> => {
    const readContext = await openSessionContext(context);
    if (readContext === undefined) {
      return;
    }
    if (options.extensionsRoot === undefined) {
      sendJson(context.response, 200, {
        apiVersion: 1,
        configured: false,
        extensions: [],
        rejected: [],
      });
      return;
    }
    try {
      const result = await discoverInstalledExtensions(options.extensionsRoot);
      sendJson(context.response, 200, {
        apiVersion: 1,
        configured: true,
        extensions: result.discovered.map(projectDiscoveredExtension),
        rejected: result.rejected,
      });
    } catch {
      sendProblem(context.response, 409, "state_unavailable");
    }
  };

  const readGameRoute = async (context: RouteRequest): Promise<void> => {
    const readContext = await openSessionContext(context);
    if (readContext === undefined) {
      return;
    }
    if (options.readGame === undefined) {
      sendProblem(context.response, 404, "not_found");
      return;
    }
    try {
      sendJson(context.response, 200, await readGame(readContext));
    } catch {
      sendProblem(context.response, 409, "state_unavailable");
    }
  };

  /**
   * The one push route this surface owns.
   *
   * It is admitted exactly like `/game` - same session cookie, same origin, same empty body - and carries exactly
   * one query the snapshot route refuses: the cursor the browser last saw. A cursor this stream cannot serve is
   * not an error: it answers one `game.stream_resync_required` frame and closes, and the client's answer to that
   * is the `/game` snapshot, which is why `/game` stays.
   *
   * The subscription goes through `listen`, so the frame that starts the connection and the frames that follow it
   * arrive in one order: no publication can slip between the replay and the live subscription.
   */
  /**
   * The write admission the platform's two PUTs share: no query, an exact same-origin caller, a JSON body, the
   * broker's own live session cookie, and the CSRF header that session minted. It is the same admission the
   * management dispatcher makes for its own writes - these routes act on the player's page-level preferences, and
   * a cross-origin page that could repaint or relabel the shell is exactly what the header is for.
   */
  const openPlatformWrite = async (context: RouteRequest): Promise<boolean> => {
    if (!isEmptyQuery(context.url)) {
      sendProblem(context.response, 409, "malformed_request");
      return false;
    }
    if (
      !isSameOriginMutation(context.request, context.origin) ||
      !isExactJsonContentType(context.request.headers["content-type"])
    ) {
      sendProblem(context.response, 401, "unauthorized");
      return false;
    }

    const activeSession = currentSession();
    const bearerToken = parseSingleCookie(context.request.headers.cookie, SESSION_COOKIE_NAME);
    const submitted = singleHeaderValue(context.request.headers["x-csrf-token"]);
    if (
      activeSession === undefined ||
      bearerToken === undefined ||
      !timingSafeStringEqual(bearerToken, activeSession.bearerToken) ||
      submitted === undefined ||
      !timingSafeStringEqual(submitted, activeSession.csrfToken)
    ) {
      sendProblem(context.response, 401, "unauthorized");
      return false;
    }

    return true;
  };

  /**
   * One platform route: its mount check, the admission its method takes, the command its row declares, and the
   * projection it answers. Every failure on this family answers the one `state_unavailable` refusal, because none
   * of them is a fault the player caused - a preference store that could not be read or CASed is this Host's.
   */
  const platformRoute = (
    row: (typeof COMPOSED_PLATFORM_ROUTES_V1)[number],
    spec: PlatformRouteSpec,
  ): ComposedBrowserRoute => ({
    method: row.method,
    path: row.path,
    handle: async (context: RouteRequest): Promise<void> => {
      if (options.platform === undefined) {
        sendProblem(context.response, 404, "not_found");
        return;
      }
      if (row.method === "GET") {
        if ((await openSessionContext(context)) === undefined) return;
      } else if (!(await openPlatformWrite(context))) {
        return;
      }

      let command: unknown;
      if (spec.commandCheck !== null) {
        const read = await readRouteCommand(context, { kind: "command", check: spec.commandCheck });
        if (!read.ok) return;
        command = read.command;
      }

      try {
        const preference = await spec.run(command);
        writeRouteReply(context.response, { kind: "result", check: spec.replyCheck }, spec.project(preference));
      } catch {
        sendProblem(context.response, 409, "state_unavailable");
      }
    },
  });

  const readGameEventsRoute = async (context: RouteRequest): Promise<void> => {
    const stream = options.gameEventStream;
    const readContext = await openSessionContext(context, ["cursor"]);
    if (readContext === undefined) return;
    if (stream === undefined) {
      sendProblem(context.response, 404, "not_found");
      return;
    }
    const rawHeaderCursor = context.request.headers["last-event-id"];
    if (Array.isArray(rawHeaderCursor)) {
      sendGameSseResync(context.response, stream, "ambiguous_cursor");
      return;
    }
    const queryCursor = context.url.searchParams.get("cursor");
    // `?? null`, not a bare read: an absent header is `undefined`, and `undefined !== null` would classify every
    // first connection - which carries no header at all - as an unreadable cursor.
    const headerCursor = singleHeaderValue(rawHeaderCursor) ?? null;
    const decodedQuery = queryCursor === null ? null : stream.decodeCursor(queryCursor);
    const decodedHeader = headerCursor === null ? null : stream.decodeCursor(headerCursor);
    if ((queryCursor !== null && decodedQuery === null) || (headerCursor !== null && decodedHeader === null)) {
      sendGameSseResync(context.response, stream, "ambiguous_cursor");
      return;
    }
    // The last id the browser's own transport saw wins over the one the URL still carries: `EventSource` re-sends
    // the original query on every automatic reconnect and moves only the header.
    const effective = decodedHeader ?? decodedQuery ?? { epoch: stream.epoch, sequence: 0 };
    context.response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    const connection = stream.listen({ epoch: effective.epoch, after: effective.sequence }, (event) => {
      if (!context.response.destroyed && !context.response.writableEnded)
        writeGameSseEvent(context.response, event, stream);
    });
    if (connection.result.kind === "resync") {
      connection.close();
      sendGameSseResync(context.response, stream, connection.result.reason ?? "ambiguous_cursor");
      return;
    }
    for (const event of connection.result.events) writeGameSseEvent(context.response, event, stream);
    // A live subscription has no replay events; flush the response head so the browser observes an open 200 stream
    // before the first publication.
    context.response.flushHeaders();
    const close = () => {
      connection.close();
      gameEventConnections.delete(close);
    };
    gameEventConnections.add(close);
    context.request.once("aborted", close);
    context.response.once("close", close);
  };

  /**
   * Every inbound kind this handler answers, as a DECLARATION rather than a ladder of `if (request.url === …)` arms:
   * one row per kind, naming the kind, the wire shape it answers, the shape it requires of the request body, what it
   * invokes, how it replies, and how a thrown seam failure becomes a refusal.
   *
   * `satisfies` holds the table to `LifecycleAdmissionOperation` in both directions - a kind with no row, or a row for
   * a kind the one-shot admission seam does not know, is a compile error rather than a silently unanswerable route -
   * which is why the kinds must not be restated anywhere else, and why those arms must not be restored. The router
   * built from it below is its only other reader: a wire shape is admitted exactly where a row names it.
   *
   * Every `options.gameX!` below is the mount check above: a profile declares an operation exactly when its seam is
   * present, and construction refuses the mismount before this table is built.
   */
  const lifecycleRoutes = {
    discovery_read: lifecycleRoute({
      method: "GET",
      path: DISCOVERY_PATH,
      mounted: options.gameDiscovery !== undefined,
      body: { kind: "absent" },
      run: (admission) => options.gameDiscovery!.read(admission),
      reply: { kind: "result", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryReadResultV1Schema) },
      failure: { statusCode: 503, code: () => "game_unavailable" },
    }),
    discovery_confirm: lifecycleRoute({
      method: "POST",
      path: DISCOVERY_CONFIRM_PATH,
      mounted: options.gameDiscovery !== undefined,
      body: { kind: "command", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryConfirmCommandV1Schema) },
      run: (admission, command: GameDiscoveryConfirmCommandV1) => options.gameDiscovery!.confirm(admission, command),
      reply: { kind: "result", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryMutationResultV1Schema) },
      failure: { statusCode: 503, code: () => "game_unavailable" },
    }),
    // Retry, cancel and the manual picker still bind the closed `{apiVersion}` action body, but their seams take the
    // admission alone: the operation is the row's own, and the admission already names it.
    discovery_retry: lifecycleRoute({
      method: "POST",
      path: DISCOVERY_RETRY_PATH,
      mounted: options.gameDiscovery !== undefined,
      body: { kind: "command", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryActionCommandV1Schema) },
      run: (admission) => options.gameDiscovery!.retry(admission),
      reply: { kind: "result", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryReadResultV1Schema) },
      failure: { statusCode: 503, code: () => "game_unavailable" },
    }),
    discovery_cancel: lifecycleRoute({
      method: "POST",
      path: DISCOVERY_CANCEL_PATH,
      mounted: options.gameDiscovery !== undefined,
      body: { kind: "command", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryActionCommandV1Schema) },
      run: (admission) => options.gameDiscovery!.cancel(admission),
      reply: { kind: "result", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryMutationResultV1Schema) },
      failure: { statusCode: 503, code: () => "game_unavailable" },
    }),
    discovery_picker: lifecycleRoute({
      method: "POST",
      path: DISCOVERY_PICKER_PATH,
      mounted: options.gameDiscovery !== undefined,
      body: { kind: "command", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryActionCommandV1Schema) },
      run: (admission) => options.gameDiscovery!.manualPicker(admission),
      reply: { kind: "result", check: boundCheck(GameBrowserValidatorsV1.GameDiscoveryMutationResultV1Schema) },
      failure: { statusCode: 503, code: () => "game_unavailable" },
    }),
    settings_read: lifecycleRoute({
      method: "GET",
      path: settingsRoutePath,
      mounted: options.gameSettings !== undefined,
      body: { kind: "absent" },
      run: (admission) => options.gameSettings!.read(admission),
      reply: { kind: "result", check: () => true },
      failure: { statusCode: 409, code: (error) => options.gameSettings!.problemCode(error) },
    }),
    settings_update: lifecycleRoute({
      method: "POST",
      path: settingsRoutePath,
      mounted: options.gameSettings !== undefined,
      body: { kind: "json" },
      run: (admission, command: unknown) => options.gameSettings!.update(admission, command),
      reply: { kind: "result", check: () => true },
      failure: { statusCode: 409, code: (error) => options.gameSettings!.problemCode(error) },
    }),
  } satisfies Record<LifecycleAdmissionOperation, ComposedBrowserRoute>;

  const handleSessionRenew = async (context: RouteRequest): Promise<void> => {
    if (!(await openPlatformWrite(context))) {
      return;
    }
    try {
      const body = await readBody(context.request, MAX_BOOTSTRAP_BODY_BYTES);
      const parsed: unknown = body.length === 0 ? { apiVersion: 1 } : JSON.parse(body.toString("utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).length !== 1 ||
        (parsed as Record<string, unknown>).apiVersion !== 1
      ) {
        sendProblem(context.response, 409, "malformed_request");
        return;
      }
    } catch {
      sendProblem(context.response, 409, "malformed_request");
      return;
    }
    const rotatedOut = currentSession();
    if (rotatedOut === undefined) {
      sendProblem(context.response, 401, "unauthorized");
      return;
    }
    const commitNowMs = readNow();
    const candidateSession: BrowserSession = {
      bearerToken: randomBytes(32).toString("base64url"),
      csrfToken: randomBytes(32).toString("base64url"),
      lifecycleSessionId: randomBytes(32).toString("base64url"),
      expiresAtMs: commitNowMs + SESSION_DURATION_MS,
    };
    session = candidateSession;
    previousSession = rotatedOut;
    previousSessionGraceExpiresAtMs = commitNowMs + DEFAULT_PREVIOUS_SESSION_GRACE_MS;
    sendJson(
      context.response,
      200,
      {
        apiVersion: 1,
        csrfToken: candidateSession.csrfToken,
        browserSession: { expiresAtMs: candidateSession.expiresAtMs },
      },
      {
        "set-cookie": `${SESSION_COOKIE_NAME}=${candidateSession.bearerToken}; HttpOnly; SameSite=Strict; Path=/`,
      },
    );
  };

  /** The kinds that carry no lifecycle admission, held to their own union the same way. */
  const sessionRoutes = {
    bootstrap: { method: "POST", path: BOOTSTRAP_PATH, handle: handleBootstrap },
    session_renew: { method: "POST", path: SESSION_RENEW_PATH, handle: handleSessionRenew },
    state_read: { method: "GET", path: STATE_PATH, handle: readStateRoute },
    game_read: { method: "GET", path: GAME_PATH, handle: readGameRoute },
    game_events: { method: "GET", path: GAME_EVENTS_PATH, handle: readGameEventsRoute },
    extensions_read: { method: "GET", path: EXTENSIONS_PATH, handle: readExtensionsRoute },
  } satisfies Record<SessionRouteKind, ComposedBrowserRoute>;

  // One lookup per request, and one admission operation per admitted shape: both are read from the declarations
  // above, so no wire shape can be answered without a row or admitted without one.
  const routes = new Map<string, ComposedBrowserRoute>();
  const admissionOperations = new Map<string, LifecycleAdmissionOperation>();
  for (const [kind, route] of routeEntries(lifecycleRoutes)) {
    const key = routeKey(route.method, route.path);
    routes.set(key, route);
    admissionOperations.set(key, kind);
  }
  for (const route of Object.values(sessionRoutes)) {
    routes.set(routeKey(route.method, route.path), route);
  }
  /**
   * The platform's family, mounted from its own declaration: the wire shapes are the contract's table, and this
   * table supplies the one handler each row names. A declared route with no handler is refused at construction -
   * a path the contract publishes and this handler cannot answer is a route that looks served and is not.
   */
  const platformRouteSpecs: ReadonlyMap<string, PlatformRouteSpec> = new Map<string, PlatformRouteSpec>([
    [
      "appearance:GET",
      {
        run: async (_command: unknown) => options.platform!.read(),
        project: appearancePreferenceOf,
        commandCheck: null,
        replyCheck: boundCheck(TavernBrowserValidatorsV1.TavernAppearancePreferenceV1Schema),
      },
    ],
    [
      "appearance:PUT",
      {
        run: async (command: unknown) =>
          options.platform!.updateAppearance(command as TavernAppearancePreferenceCommandV1),
        project: appearancePreferenceOf,
        commandCheck: boundCheck(TavernBrowserValidatorsV1.TavernAppearancePreferenceCommandV1Schema),
        replyCheck: boundCheck(TavernBrowserValidatorsV1.TavernAppearancePreferenceV1Schema),
      },
    ],
    [
      "locale:GET",
      {
        run: async (_command: unknown) => options.platform!.read(),
        project: localePreferenceOf,
        commandCheck: null,
        replyCheck: boundCheck(TavernBrowserValidatorsV1.TavernUiLanguagePreferenceV1Schema),
      },
    ],
    [
      "locale:PUT",
      {
        run: async (command: unknown) => options.platform!.updateLocale(command as TavernUiLanguagePreferenceCommandV1),
        project: localePreferenceOf,
        commandCheck: boundCheck(TavernBrowserValidatorsV1.TavernUiLanguagePreferenceCommandV1Schema),
        replyCheck: boundCheck(TavernBrowserValidatorsV1.TavernUiLanguagePreferenceV1Schema),
      },
    ],
  ]);
  for (const row of COMPOSED_PLATFORM_ROUTES_V1) {
    const spec = platformRouteSpecs.get(`${row.concern}:${row.method}`);
    if (spec === undefined) {
      throw new Error("composed_platform_route_unhandled");
    }
    const route = platformRoute(row, spec);
    routes.set(routeKey(route.method, route.path), route);
  }
  lifecycleActivationIssuers.set(lifecycleActivationIssuer, {
    currentSession,
    previousSession: currentPreviousSession,
    admissionOperations,
  });

  /** The whole of the routing: the closed gate, the origin guard, and the row the inbound kind resolves to. */
  const dispatch = async (request: IncomingMessage, response: ServerResponse, origin: string): Promise<void> => {
    if (closed) {
      sendProblem(response, 503, "closed");
      return;
    }

    let originUrl: URL;
    let requestUrl: URL;
    try {
      originUrl = new URL(origin);
      requestUrl = new URL(request.url ?? "/", originUrl);
    } catch {
      sendProblem(response, 401, "unauthorized");
      return;
    }

    const context: RouteRequest = { request, response, url: requestUrl, origin, issuer: lifecycleActivationIssuer };

    if (
      originUrl.protocol !== "http:" ||
      !isLiteralLoopbackOrigin(originUrl) ||
      requestUrl.origin !== originUrl.origin ||
      !requestHasExpectedHost(request, originUrl)
    ) {
      refuseWithBootstrapCause(context, 401, "unauthorized", "bootstrap_origin_rejected");
      return;
    }

    // A rotated-out session cookie may never authenticate a mutation on any path, including a
    // method or path the route table does not publish; read routes are where its grace applies.
    if (request.method !== "GET" && requestUrl.pathname !== BOOTSTRAP_PATH) {
      const bearerToken = parseSingleCookie(request.headers.cookie, SESSION_COOKIE_NAME);
      const previous = currentPreviousSession();
      if (
        bearerToken !== undefined &&
        previous !== undefined &&
        timingSafeStringEqual(bearerToken, previous.bearerToken)
      ) {
        sendProblem(response, 401, "unauthorized");
        return;
      }
    }

    const route = routes.get(routeKey(request.method, requestUrl.pathname));
    if (route === undefined) {
      if (
        options.shellControlPort !== undefined &&
        (await handleShellControlRequest(request, response, {
          origin,
          port: options.shellControlPort,
          authenticate: authenticateShellControl,
          csrfOf: (activeSession) => activeSession.csrfToken,
        }))
      )
        return;
      sendProblem(response, 404, "not_found");
      return;
    }

    await route.handle(context);
  };

  return Object.freeze({
    handle(request: IncomingMessage, response: ServerResponse, origin: string): void {
      if (closed) {
        sendProblem(response, 503, "closed");
        return;
      }

      const pending = dispatch(request, response, origin).catch(() => {
        if (!response.headersSent) {
          sendProblem(response, 409, "state_unavailable");
        }
      });
      dispatches.add(pending);
      void pending.finally(() => {
        dispatches.delete(pending);
      });
    },
    delegatedAuthCapability,
    lifecycleActivationIssuer,
    issueRenewalBootstrapToken,
    async close(): Promise<void> {
      closed = true;
      // The push connections hold no session themselves, so they end here rather than when the socket dies: a
      // closed handler stops answering on every stream it opened.
      for (const closeConnection of [...gameEventConnections]) closeConnection();
      await Promise.allSettled([...dispatches]);
      session = undefined;
      previousSession = undefined;
      previousSessionGraceExpiresAtMs = 0;
      renewalBootstrapToken = undefined;
      consumedRenewalBootstrapToken = undefined;
    },
  });
}
