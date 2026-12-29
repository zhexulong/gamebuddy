import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import {
  type ComposedTavernProfile,
  TAVERN_BROWSER_API_V1,
  TavernBrowserContractV1,
  type TavernBrowserNavigationItemIdV1,
  TavernBrowserValidatorsV1,
  type TavernProblemV1,
  type RegenerateMessageCommandV1,
  type SwipeSelectCommandV1,
  type TavernStateSnapshotV1,
  projectSnapshotDraftV1,
  sameOrderedValues,
} from "./tavern/browser-contract/index.js";
import { isValidChatMessagesPageV1, parseChatMessagesPageQuery } from "./tavern/chat-messages-page.js";
import { isValidChatMessagesSearchV1, parseChatMessagesSearchQuery } from "./tavern/chat-messages-search.js";
import type { ChatEventStream, ResyncReason } from "./tavern/chat-event-stream.js";
import type { ChatPipelineService } from "./tavern/chat-pipeline-service.js";
import { projectMemoryStateV1 } from "./tavern/memory-management/memory-state-projection.js";
import type { ReferencePipelineStateFacade } from "./tavern/reference-pipeline-state.js";
// One derived definition of the player-content body ceiling, shared with the delegated dispatcher:
// a second copy of this number is how the two dispatch paths ended up disagreeing about the same
// request. The loopback bind address is shared for the same reason: it is the listener's, and
// deliberately not configurable.
import {
  closeListenerAfterDrain,
  isBrowserSameOriginRead,
  isExactLoopbackHost,
  isSameOrigin,
  LOOPBACK_HOST,
  MAX_TAVERN_MESSAGE_BODY_BYTES,
} from "./reference-pipeline-dialogue-web.core.js";
import {
  admitBrokerMutation,
  createRenewalBootstrapToken,
  DEFAULT_PREVIOUS_SESSION_GRACE_MS,
  type RenewalBootstrapToken,
} from "./session-broker-auth.js";

const BROWSER_TTL_MS = 2 * 60 * 60_000;
const MAX_BOOTSTRAP_BODY_BYTES = 4 * 1024;
const REFERENCE_PROFILE_ID = "gamebuddy.chat-core.reference-pipeline";
const REFERENCE_RELEASE_TIER = "chat_core";
const REFERENCE_ROUTE_IDS = [
  "bootstrap",
  "state.read",
  "draft.read",
  "chat.submit",
  "chat.cancel",
  "chat.submission_status",
  "events",
] as const;
const REFERENCE_OPERATION_IDS = ["chat.submit", "chat.cancel"] as const;
const REFERENCE_NAVIGATION_ITEM_IDS = ["chat"] as const;
const bootstrapRequestValidator = Compile(
  (TavernBrowserContractV1.routes.find((route) => route.routeId === "bootstrap")! as { request: TSchema }).request,
);
// Precompiled request validators for every other request route that is handled
// here. Compiling TypeBox schemas on a per-request basis runs V8 codegen on the
// hot path; compiling once at module scope instead is cheap and stable.
//
// The routes below are asserted at module load by the route table used in the
// request handlers, so a missing route surfaces as an immediate startup crash
// rather than a runtime 400.
const submitMessageRequestValidator = Compile(
  (TavernBrowserContractV1.routes.find((route) => route.routeId === "chat.submit") as { request: TSchema }).request,
);
const cancelTurnRequestValidator = Compile(
  (TavernBrowserContractV1.routes.find((route) => route.routeId === "chat.cancel") as { request: TSchema }).request,
);
const submissionStatusRequestValidator = Compile(
  (TavernBrowserContractV1.routes.find((route) => route.routeId === "chat.submission_status") as { request: TSchema })
    .request,
);

export type ReferencePipelineDialogueWebOptions = Readonly<{
  referenceStateFacade?: ReferencePipelineStateFacade;
  pipelineService?: ChatPipelineService;
  eventStream?: ChatEventStream;
  profile?: ComposedTavernProfile;
  bootstrapToken?: string;
  /** Deterministic clock seam for the rotation grace window and bounded renewal TTLs. */
  now?: () => number;
  readonly [key: string]: unknown;
}>;
export type ReferencePipelineDialogueWebServer = Readonly<{
  origin: string;
  closeAllConnections(): void;
  close(): Promise<void>;
}>;
export type ReferencePipelineDialogueWebRequestHandler = Readonly<{
  handle(request: IncomingMessage, response: ServerResponse, origin: string): void;
  /**
   * Mints a short-TTL, single-use renewal bootstrap token for the internal Host control seam. It is
   * never published over HTTP; the launcher redeems it through the ordinary bootstrap route.
   */
  issueRenewalBootstrapToken(options?: Readonly<{ ttlMs?: number }>): string;
  /** Rejects future API work and drains facade reads already admitted. */
  close(): Promise<void>;
}>;
type BrowserSession = Readonly<{
  bearer: string;
  csrf: string;
  expiresAtMs: number;
}>;
type ProblemCode = TavernProblemV1["code"] | "payload_too_large";

/**
 * Creates the closed P3 API dispatcher for a listener which already owns the
 * exact loopback origin.  It has no static-shell knowledge and never binds a
 * second port, so a later composer can retain one browser origin.
 */
export function createReferencePipelineDialogueWebRequestHandler(
  options: ReferencePipelineDialogueWebOptions,
): ReferencePipelineDialogueWebRequestHandler {
  if (options.profile === undefined || options.bootstrapToken === undefined)
    throw new Error("reference_pipeline_composition_unavailable");
  const referenceStateFacade = options.referenceStateFacade;
  const pipelineService = options.pipelineService;
  const eventStream = options.eventStream;
  const profile = options.profile;
  const bootstrapToken = options.bootstrapToken;
  if (referenceStateFacade === undefined || pipelineService === undefined)
    throw new Error("reference_pipeline_composition_unavailable");
  assertReferenceProfile(profile);
  if (profile.routeIds.includes("events") !== (eventStream !== undefined))
    throw new Error("reference_pipeline_event_stream_unavailable");
  if (!isOpaqueHandle(bootstrapToken)) throw new Error("reference_pipeline_bootstrap_token_invalid");

  let browser: BrowserSession | undefined;
  let previousBrowser: BrowserSession | undefined;
  let previousBrowserGraceExpiresAtMs = 0;
  let bootstrapUsed = false;
  let bootstrapPending = false;
  let renewalBootstrapToken: RenewalBootstrapToken | undefined;
  let consumedRenewalBootstrapToken: string | undefined;
  let closed = false;
  const readNow = (): number => (options.now === undefined ? Date.now() : options.now());
  const currentPreviousBrowser = (): BrowserSession | undefined => {
    if (previousBrowser === undefined) {
      return undefined;
    }
    const nowMs = readNow();
    if (previousBrowserGraceExpiresAtMs <= nowMs || previousBrowser.expiresAtMs <= nowMs) {
      previousBrowser = undefined;
      previousBrowserGraceExpiresAtMs = 0;
      return undefined;
    }
    return previousBrowser;
  };
  const authenticate = (request: IncomingMessage, origin: string): BrowserSession | null => {
    if (!isBrowserSameOriginRead(request, origin)) {
      return null;
    }
    const bearer = cookie(request.headers.cookie, "gb_tavern_session");
    if (bearer === undefined) {
      return null;
    }
    const nowMs = readNow();
    if (browser !== undefined && browser.expiresAtMs > nowMs && tokensEqual(bearer, browser.bearer)) {
      return browser;
    }
    if (request.method === "GET") {
      const previous = currentPreviousBrowser();
      if (previous !== undefined && tokensEqual(bearer, previous.bearer)) {
        return previous;
      }
    }
    return null;
  };
  const issueRenewalBootstrapToken = (renewalOptions?: Readonly<{ ttlMs?: number }>): string => {
    if (closed) {
      throw new Error("reference_pipeline_closed");
    }
    const minted = createRenewalBootstrapToken(readNow(), renewalOptions?.ttlMs);
    renewalBootstrapToken = minted;
    return minted.token;
  };
  const presentsPreviousSessionCookie = (request: IncomingMessage): boolean => {
    const bearer = cookie(request.headers.cookie, "gb_tavern_session");
    if (bearer === undefined) {
      return false;
    }
    const previous = currentPreviousBrowser();
    return previous !== undefined && tokensEqual(bearer, previous.bearer);
  };
  const activeDispatches = new Set<Promise<void>>();
  const activeStreams = new Set<() => void>();
  const dispatch = async (request: IncomingMessage, response: ServerResponse, origin: string): Promise<void> => {
    setSecurityHeaders(response);
    const port = new URL(origin).port;
    if (new URL(origin).protocol !== "http:" || !/^\d+$/.test(port) || !isExactLoopbackHost(request, Number(port)))
      return sendProblem(response, 421, "invalid_request");
    if (closed) return sendProblem(response, 503, "chat_service_closed");
    const url = new URL(request.url ?? "/", origin);
    if (
      request.method !== "GET" &&
      url.pathname !== "/api/tavern/v1/bootstrap" &&
      presentsPreviousSessionCookie(request)
    ) {
      return sendProblem(response, 401, "unauthorized");
    }
    try {
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/bootstrap") {
        if (url.search !== "") return sendProblem(response, 400, "invalid_request");
        if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
        const body = await readJsonBody(request, MAX_BOOTSTRAP_BODY_BYTES);
        if (!bootstrapRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const bootstrap = body as Readonly<{ bootstrapToken: string }>;
        const nowMs = readNow();
        const renewal = renewalBootstrapToken;
        let exchangeKind: "renewal" | "initial";
        if (renewal !== undefined && tokensEqual(bootstrap.bootstrapToken, renewal.token)) {
          if (renewal.expiresAtMs <= nowMs) return sendProblem(response, 401, "unauthorized");
          exchangeKind = "renewal";
        } else if (
          consumedRenewalBootstrapToken !== undefined &&
          tokensEqual(bootstrap.bootstrapToken, consumedRenewalBootstrapToken)
        ) {
          return sendProblem(response, 401, "unauthorized");
        } else if (bootstrapUsed || !tokensEqual(bootstrap.bootstrapToken, bootstrapToken)) {
          return sendProblem(response, 401, "unauthorized");
        } else {
          exchangeKind = "initial";
        }
        if (bootstrapPending) return sendProblem(response, 401, "unauthorized");
        bootstrapPending = true;
        try {
          const session = Object.freeze({
            bearer: randomToken(),
            csrf: randomToken(),
            expiresAtMs: nowMs + BROWSER_TTL_MS,
          });
          const snapshot = await readProjectedSnapshot(referenceStateFacade, profile, session);
          if (snapshot === null) return sendProblem(response, 409, "state_reconciliation_required");
          const commitNowMs = readNow();
          if (exchangeKind === "renewal") {
            renewalBootstrapToken = undefined;
            consumedRenewalBootstrapToken = bootstrap.bootstrapToken;
          } else {
            bootstrapUsed = true;
          }
          const rotatedOut = browser;
          browser = session;
          if (rotatedOut !== undefined && rotatedOut.expiresAtMs > commitNowMs) {
            previousBrowser = rotatedOut;
            previousBrowserGraceExpiresAtMs = commitNowMs + DEFAULT_PREVIOUS_SESSION_GRACE_MS;
          }
          response.setHeader("Set-Cookie", `gb_tavern_session=${session.bearer}; HttpOnly; SameSite=Strict; Path=/`);
          sendJson(response, 200, snapshot);
          return;
        } finally {
          bootstrapPending = false;
        }
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/messages") {
        const admitted = admitBrokerMutation(request, url, origin, authenticate, (session) => session.csrf);
        if (!admitted.ok) return sendProblem(response, admitted.status, admitted.code);
        const idempotencyKey = singleHeader(request.headers["idempotency-key"]);
        if (!isIdempotencyKey(idempotencyKey)) return sendProblem(response, 400, "invalid_request");
        const body = await readJsonBody(request, MAX_TAVERN_MESSAGE_BODY_BYTES);
        if (!submitMessageRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const result = await pipelineService.submitAfterResponseCommit(
          body as import("./tavern/browser-contract/index.js").SubmitMessageCommandV1,
          idempotencyKey,
          async (committed) => {
            if (!TavernBrowserValidatorsV1.SubmitResultV1Schema.Check(committed))
              throw new Error("chat_pipeline_service_unavailable");
            await sendJsonAfterFinish(response, 202, committed);
          },
        );
        if (!TavernBrowserValidatorsV1.SubmitResultV1Schema.Check(result))
          throw new Error("chat_pipeline_service_unavailable");
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/messages/swipe") {
        const admitted = admitBrokerMutation(request, url, origin, authenticate, (session) => session.csrf);
        if (!admitted.ok) return sendProblem(response, admitted.status, admitted.code);
        const body = await readJsonBody(request, MAX_BOOTSTRAP_BODY_BYTES);
        if (!TavernBrowserValidatorsV1.SwipeSelectCommandV1Schema.Check(body))
          return sendProblem(response, 400, "invalid_request");
        const result = await pipelineService.selectSwipe!(body as SwipeSelectCommandV1);
        return sendJson(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/messages/regenerate") {
        const admitted = admitBrokerMutation(request, url, origin, authenticate, (session) => session.csrf);
        if (!admitted.ok) return sendProblem(response, admitted.status, admitted.code);
        const idempotencyKey = singleHeader(request.headers["idempotency-key"]);
        if (!isIdempotencyKey(idempotencyKey)) return sendProblem(response, 400, "invalid_request");
        const body = await readJsonBody(request, MAX_BOOTSTRAP_BODY_BYTES);
        if (!TavernBrowserValidatorsV1.RegenerateMessageCommandV1Schema.Check(body))
          return sendProblem(response, 400, "invalid_request");
        const result = await pipelineService.regenerate!(body as RegenerateMessageCommandV1, idempotencyKey);
        return sendJson(response, 202, result);
      }
      if (
        request.method === "POST" &&
        /^\/api\/tavern\/v1\/turns\/[A-Za-z0-9_-]{22,128}\/cancel$/u.test(url.pathname)
      ) {
        const admitted = admitBrokerMutation(request, url, origin, authenticate, (session) => session.csrf);
        if (!admitted.ok) return sendProblem(response, admitted.status, admitted.code);
        const body = await readJsonBody(request, MAX_BOOTSTRAP_BODY_BYTES);
        if (!cancelTurnRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const turnHandle = url.pathname.split("/")[5];
        if (turnHandle === undefined) return sendProblem(response, 400, "invalid_request");
        const turn = await pipelineService.cancel(
          turnHandle,
          body as import("./tavern/browser-contract/index.js").CancelTurnCommandV1,
        );
        if (!TavernBrowserValidatorsV1.BrowserTurnV1Schema.Check(turn))
          throw new Error("chat_pipeline_service_unavailable");
        const disposition =
          turn.state === "cancelled" ? "cancelled" : turn.state === "completed" ? "completion_won" : "already_terminal";
        const result = Object.freeze({ apiVersion: 1 as const, disposition, turn });
        if (!TavernBrowserValidatorsV1.CancelTurnResultV1Schema.Check(result))
          throw new Error("chat_pipeline_service_unavailable");
        return sendJson(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/message-submission-status") {
        if (url.search !== "" || !isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
        if (authenticate(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        const body = await readJsonBody(request, MAX_BOOTSTRAP_BODY_BYTES);
        if (!submissionStatusRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const status = await pipelineService.readSubmissionStatus(
          body as import("./tavern/browser-contract/index.js").MessageSubmissionStatusQueryV1,
        );
        if (!TavernBrowserValidatorsV1.MessageSubmissionStatusV1Schema.Check(status))
          throw new Error("chat_pipeline_service_unavailable");
        return sendJson(response, 200, status);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/events") {
        if (url.searchParams.has("unexpected") || (await hasRequestBody(request)))
          return sendProblem(response, 400, "invalid_request");
        if (!isBrowserSameOriginRead(request, origin) || authenticate(request, origin) === null)
          return sendProblem(response, 401, "unauthorized");
        if (eventStream === undefined) return sendProblem(response, 404, "profile_operation_unavailable");
        const apiVersion = url.searchParams.get("apiVersion");
        if (apiVersion !== "1" || url.searchParams.getAll("apiVersion").length !== 1)
          return sendProblem(response, 400, "invalid_request");
        const queryCursor = url.searchParams.get("cursor");
        if (url.searchParams.getAll("cursor").length > 1) return sendProblem(response, 400, "invalid_request");
        const rawHeaderCursor = request.headers["last-event-id"];
        if (Array.isArray(rawHeaderCursor)) return sendSseResync(response, eventStream, "ambiguous_cursor");
        const headerCursor = singleHeader(rawHeaderCursor);
        const decodedQuery = queryCursor === null ? null : eventStream.decodeCursor(queryCursor);
        const decodedHeader = headerCursor === null ? null : eventStream.decodeCursor(headerCursor);
        if ((queryCursor !== null && decodedQuery === null) || (headerCursor !== null && decodedHeader === null)) {
          return sendSseResync(response, eventStream, "ambiguous_cursor");
        }
        const state = await referenceStateFacade.read();
        if (state.eventStream === null) return sendProblem(response, 409, "stream_resync_required");
        const generation = state.selection.generation;
        const effective = decodedHeader ?? decodedQuery ?? { epoch: eventStream.epoch, sequence: 0 };
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Type": "text/event-stream; charset=utf-8",
          Connection: "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        const connection = eventStream.listen(
          { epoch: effective.epoch, after: effective.sequence, generation },
          (event) => {
            if (!response.destroyed && !response.writableEnded) writeSseEvent(response, event, eventStream);
          },
        );
        if (connection.result.kind === "resync") {
          connection.close();
          return sendSseResync(response, eventStream, connection.result.reason ?? "ambiguous_cursor", generation);
        }
        for (const event of connection.result.events) writeSseEvent(response, event, eventStream);
        // A live subscription has no replay events; flush the response head so
        // the browser observes an open 200 stream before the first publication.
        response.flushHeaders();
        const close = () => {
          connection.close();
          activeStreams.delete(close);
        };
        activeStreams.add(close);
        request.once("aborted", close);
        response.once("close", close);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/state") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        const session = authenticate(request, origin);
        if (session === null) return sendProblem(response, 401, "unauthorized");
        return await sendProjectedSnapshot(response, referenceStateFacade, profile, session);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/draft") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (!authenticate(request, origin)) return sendProblem(response, 401, "unauthorized");
        const draft = await referenceStateFacade.readDraft();
        if (!TavernBrowserValidatorsV1.BrowserDraftV1Schema.Check(draft))
          return sendProblem(response, 409, "state_reconciliation_required");
        return sendJson(response, 200, draft);
      }
      const messagesPageMatch =
        request.method === "GET"
          ? /^\/api\/tavern\/v1\/chats\/([A-Za-z0-9_-]{22,128})\/messages$/u.exec(url.pathname)
          : null;
      if (messagesPageMatch !== null) {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (!isBrowserSameOriginRead(request, origin) || authenticate(request, origin) === null)
          return sendProblem(response, 401, "unauthorized");
        const query = parseChatMessagesPageQuery(url.searchParams);
        if (query === null) return sendProblem(response, 400, "invalid_request");
        if (referenceStateFacade.readMessagesPage === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const page = await referenceStateFacade.readMessagesPage(messagesPageMatch[1]!, query);
        if (page === null) return sendProblem(response, 404, "chat_not_found");
        if (!isValidChatMessagesPageV1(page)) return sendProblem(response, 409, "state_reconciliation_required");
        return sendJson(response, 200, page);
      }
      const messagesSearchMatch =
        request.method === "GET"
          ? /^\/api\/tavern\/v1\/chats\/([A-Za-z0-9_-]{22,128})\/messages\/search$/u.exec(url.pathname)
          : null;
      if (messagesSearchMatch !== null) {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (!isBrowserSameOriginRead(request, origin) || authenticate(request, origin) === null)
          return sendProblem(response, 401, "unauthorized");
        const query = parseChatMessagesSearchQuery(url.searchParams);
        if (query === null) return sendProblem(response, 400, "invalid_request");
        if (referenceStateFacade.searchMessages === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const result = await referenceStateFacade.searchMessages(messagesSearchMatch[1]!, query);
        if (result === null) return sendProblem(response, 404, "chat_not_found");
        if (!isValidChatMessagesSearchV1(result)) return sendProblem(response, 409, "state_reconciliation_required");
        return sendJson(response, 200, result);
      }
      return sendProblem(response, 404, "profile_operation_unavailable");
    } catch (error) {
      const { status, code } = problemFor(error);
      if (!response.writableEnded && !response.destroyed) {
        if (status === 413) {
          response.setHeader("Connection", "close");
          sendProblem(response, status, code);
          const destroySocket = () => {
            request.socket?.destroy();
          };
          if (response.writableFinished) {
            destroySocket();
          } else {
            response.once("finish", destroySocket);
            response.once("close", destroySocket);
          }
          return;
        }
        return sendProblem(response, status, code);
      }
    }
  };
  return Object.freeze({
    handle(request, response, origin) {
      const active = dispatch(request, response, origin);
      activeDispatches.add(active);
      void active.finally(() => activeDispatches.delete(active));
    },
    issueRenewalBootstrapToken,
    async close() {
      closed = true;
      for (const close of [...activeStreams]) close();
      // Closing sockets interrupts transport but cannot prove an already
      // admitted facade read is no longer using the mounted lease. Drain the
      // tracked dispatches before the composer permits lease closure, then
      // drain the service's post-finish claim/start work as well.
      await Promise.allSettled([...activeDispatches]);
      browser = undefined;
      previousBrowser = undefined;
      previousBrowserGraceExpiresAtMs = 0;
      renewalBootstrapToken = undefined;
      consumedRenewalBootstrapToken = undefined;
      await pipelineService.close();
    },
  });
}

/** P3 standalone API listener, retained only for API-level tests and diagnostics. */
export async function startReferencePipelineDialogueWebServer(
  options: ReferencePipelineDialogueWebOptions,
): Promise<ReferencePipelineDialogueWebServer> {
  const handler = createReferencePipelineDialogueWebRequestHandler(options);
  let closed = false;
  const server = createServer((request, response) => {
    const port = (server.address() as { port: number }).port;
    handler.handle(request, response, `http://${LOOPBACK_HOST}:${port}`);
  });
  const port = await listenLoopback(server);
  return Object.freeze({
    origin: `http://${LOOPBACK_HOST}:${port}`,
    closeAllConnections: () => server.closeAllConnections(),
    async close() {
      if (closed) return;
      closed = true;
      await closeListenerAfterDrain(server, [handler.close()]);
    },
  });
}

async function readProjectedSnapshot(
  facade: ReferencePipelineStateFacade,
  profile: ComposedTavernProfile,
  browser: BrowserSession,
): Promise<TavernStateSnapshotV1 | null> {
  const [state, memory] = await Promise.all([facade.read(), projectMemoryStateV1(profile, undefined)]);
  const snapshot: TavernStateSnapshotV1 = {
    apiVersion: 1,
    build: {
      browserContract: TAVERN_BROWSER_API_V1,
      profileId: profile.profileId,
    },
    csrfToken: browser.csrf,
    browserSession: { expiresAtMs: browser.expiresAtMs },
    operations: [...state.operations],
    navigation: profile.navigationItemIds.map(navigationItem),
    selection: state.selection,
    chat: {
      companion: { name: state.companionDisplayName, handle: state.companionHandle },
      title: state.title,
      transcript: [...state.transcript],
      draft: projectSnapshotDraftV1(state.draft),
      turn: state.turn,
      worldInfo: null,
    },
    // The reference Chat profile declares no `memory.read` route, so this mount answers the one
    // named cause instead of a literal (`memory-state-projection.ts`).
    memory: memory.state,
    // Additive optional v1 field; projected only when a Host voice surface is attached.
    ...(state.voice === null ? {} : { voice: state.voice }),
    eventStream: profile.routeIds.includes("events") && state.eventStream !== null ? state.eventStream : null,
  };
  if (!TavernBrowserValidatorsV1.TavernStateSnapshotV1Schema.Check(snapshot)) return null;
  return snapshot;
}

async function sendProjectedSnapshot(
  response: ServerResponse,
  facade: ReferencePipelineStateFacade,
  profile: ComposedTavernProfile,
  browser: BrowserSession,
): Promise<void> {
  const snapshot = await readProjectedSnapshot(facade, profile, browser);
  if (snapshot === null) return sendProblem(response, 409, "state_reconciliation_required");
  return sendJson(response, 200, snapshot);
}

function navigationItem(itemId: TavernBrowserNavigationItemIdV1) {
  if (itemId === "chat")
    return {
      itemId,
      labelKey: "tavern.nav.chat" as const,
      availability: "available" as const,
    };
  return {
    itemId,
    labelKey: "tavern.nav.memory" as const,
    availability: "unavailable" as const,
  };
}

function assertReferenceProfile(profile: ComposedTavernProfile): void {
  if (
    profile.profileId !== REFERENCE_PROFILE_ID ||
    profile.releaseTier !== REFERENCE_RELEASE_TIER ||
    !sameOrderedValues(profile.routeIds, REFERENCE_ROUTE_IDS) ||
    !sameOrderedValues(profile.operationIds, REFERENCE_OPERATION_IDS) ||
    !sameOrderedValues(profile.navigationItemIds, REFERENCE_NAVIGATION_ITEM_IDS)
  )
    throw new Error("reference_pipeline_profile_operation_unavailable");
}

function problemFor(error: unknown): Readonly<{ status: number; code: ProblemCode }> {
  const message = error instanceof Error ? error.message : "";
  if (message === "payload_too_large") return { status: 413, code: "payload_too_large" };
  if (message === "invalid_request") return { status: 400, code: "invalid_request" };
  if (message === "turn_busy") return { status: 409, code: "turn_busy" };
  if (message === "idempotency_conflict") return { status: 409, code: "idempotency_conflict" };
  if (message === "chat_draft_revision_conflict") return { status: 409, code: "draft_conflict" };
  if (message === "chat_pipeline_service_selection_conflict") return { status: 409, code: "selection_conflict" };
  // The three ways the Chat service refuses a request that reached a live process, each its own name.
  // They were one code (`runtime_unavailable`) until the r16 live run answered a send with it and no
  // layer could say which of the three had fired: the surface offered "try again in a moment" for a
  // service that was closing, and for a message that was already committed.
  if (message === "chat_pipeline_service_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (message === "chat_pipeline_service_closed") return { status: 503, code: "chat_service_closed" };
  // The durable message was committed and the 202 could not be delivered on its socket, so its turn
  // never started - nothing about the service is unavailable, and a read shows the committed row.
  if (message === "chat_pipeline_service_commit_rejected")
    return { status: 409, code: "state_reconciliation_required" };
  if (/storage|sqlite|eio|enoent/i.test(message)) return { status: 503, code: "storage_unavailable" };
  if (/runtime|lease|mount/i.test(message)) return { status: 503, code: "runtime_unavailable" };
  return { status: 409, code: "state_reconciliation_required" };
}

async function listenLoopback(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen({ host: LOOPBACK_HOST, port: 0 }, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== LOOPBACK_HOST)
    throw new Error("dialogue_loopback_bind_failed");
  return address.port;
}
async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] ?? "")) throw new Error("invalid_request");
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined && !/^\d+$/u.test(contentLength)) throw new Error("invalid_request");
  if (contentLength !== undefined && Number(contentLength) > maxBytes) {
    request.resume();
    setImmediate(() => request.socket?.destroy());
    throw new Error("payload_too_large");
  }
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((bytes += part.length) > maxBytes) {
      request.resume();
      setImmediate(() => request.socket?.destroy());
      throw new Error("payload_too_large");
    }
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new Error("invalid_request");
  }
}

async function hasRequestBody(request: IncomingMessage): Promise<boolean> {
  const contentLength = request.headers["content-length"];
  const transferEncoding = request.headers["transfer-encoding"];
  if (contentLength === undefined && transferEncoding === undefined) return false;
  let hasBody = contentLength !== undefined && contentLength !== "0";
  if (!hasBody && transferEncoding === undefined) return false;
  for await (const chunk of request) {
    if ((Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)) > 0) hasBody = true;
  }
  return hasBody;
}
function sendProblem(response: ServerResponse, status: number, code: ProblemCode): void {
  const problem = {
    type: `urn:gamebuddy:tavern:${code}`,
    title: code.replaceAll("_", " "),
    status,
    code,
    requestId: randomToken(),
    retryable: code === "storage_unavailable" || code === "runtime_unavailable",
  };
  if (code !== "payload_too_large" && !TavernBrowserValidatorsV1.TavernProblemV1Schema.Check(problem))
    throw new Error("invalid_problem");
  response.writeHead(status, {
    "Content-Type": "application/problem+json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(status === 413 ? { Connection: "close" } : {}),
  });
  response.end(JSON.stringify(problem));
}
export function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; connect-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cache-Control", "no-store");
}
function writeSseEvent(
  response: ServerResponse,
  event: import("./tavern/browser-contract/index.js").BrowserEventV1,
  stream: ChatEventStream,
): void {
  const id = stream.encodeCursor({ epoch: event.epoch, sequence: event.sequence });
  response.write(`id: ${id}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`);
}

function sendSseResync(response: ServerResponse, stream: ChatEventStream, reason: ResyncReason, generation = 1): void {
  if (!response.headersSent) {
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
  }
  writeSseEvent(response, stream.resync(reason, generation), stream);
  response.end();
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function sendJsonAfterFinish(response: ServerResponse, status: number, body: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      response.off("finish", onFinish);
      response.off("error", onError);
      response.off("close", onClose);
    };
    const onFinish = () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve();
      }
    };
    const onError = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("response_commit_failed"));
      }
    };
    const onClose = () => {
      if (!settled && !response.writableFinished) {
        settled = true;
        cleanup();
        reject(new Error("response_commit_failed"));
      }
    };
    response.once("finish", onFinish);
    response.once("error", onError);
    response.once("close", onClose);
    try {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(body));
    } catch {
      onError();
    }
  });
}

function singleHeader(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function isIdempotencyKey(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9_-]{22}$/u.test(value);
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
function isOpaqueHandle(value: string): boolean {
  return /^[A-Za-z0-9_-]{22,128}$/.test(value);
}
function tokensEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function cookie(header: string | undefined, name: string): string | undefined {
  return header
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
