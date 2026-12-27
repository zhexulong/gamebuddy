import assert from "node:assert/strict";
import test from "node:test";
import {
  type ComposedReferenceGameBrowserRootV1,
  createComposedReferenceGameBrowserApi,
  validateComposedReferenceGameRoot,
} from "../composed-reference-game-browser-api";
import type { ReferencePipelineApi } from "../reference-pipeline-api";
import { createReferencePipelineSession, pendingSubmission } from "../reference-pipeline-session";
import type { ReadyView } from "./composed-reference-game-view";
import {
  createSessionCoordinatedComposedApi,
  createSessionCoordinatedFetch,
  createSessionCoordinatedManagementPipelineApi,
  createSessionCoordinatedReferencePipelineApi,
} from "./session-coordinated-clients";
import {
  SessionRenewalFailedError,
  createSessionRotationCoordinator,
  type SessionTokens,
} from "./session-rotation-coordinator";
import { applyRenewedSessionToView } from "./use-composed-bootstrap";

const OLD_TOKEN = "A".repeat(43);
const NEW_TOKEN = `${"B".repeat(42)}A`;
const OLD_PLATFORM_TOKEN = `${"C".repeat(42)}A`;
const OLD_CHAT_TOKEN = `${"D".repeat(42)}A`;
const NEW_PLATFORM_TOKEN = `${"E".repeat(42)}A`;
const NEW_CHAT_TOKEN = `${"F".repeat(42)}A`;
const KEY = "A".repeat(22);
const MESSAGE_HANDLE = `${"C".repeat(42)}A`;
const FORKED_HANDLE = `${"D".repeat(42)}A`;

const TOKENS_V1: SessionTokens = Object.freeze({
  platformCsrfToken: OLD_TOKEN,
  chatCsrfToken: OLD_TOKEN,
});
const TOKENS_V2: SessionTokens = Object.freeze({
  platformCsrfToken: NEW_TOKEN,
  chatCsrfToken: NEW_TOKEN,
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pathOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function chatSnapshot(token = OLD_TOKEN, expiresAtMs = 1000) {
  return {
    apiVersion: 1 as const,
    build: { browserContract: "tavern_browser_api/v1" as const, profileId: "gamebuddy.chat-core.reference-pipeline" },
    csrfToken: token,
    browserSession: { expiresAtMs },
    operations: [
      {
        operationId: "chat.submit" as const,
        labelKey: "tavern.operation.submit",
        availability: "available" as const,
        routeId: "chat.submit",
      },
    ],
    navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
    selection: { chatHandle: MESSAGE_HANDLE, generation: 1, stateRevision: token },
    chat: {
      companion: { name: "Mira", handle: `DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA` },
      title: "Exact Chat",
      transcript: [],
      draft: { revision: 0, present: false },
      turn: null,
      worldInfo: null,
    },
    memory: { readAvailable: false, mutationAvailable: false, projectionRevision: null },
    eventStream: null,
  };
}

function gameSnapshot(token = OLD_TOKEN, expiresAtMs = 1000) {
  return {
    apiVersion: 1 as const,
    build: { browserContract: "game_browser_api/v1" as const, profileId: "gamebuddy.game.preview" },
    csrfToken: token,
    browserSession: { expiresAtMs },
    game: {
      prerequisites: { status: "unknown" as const, detectedGame: null },
      instance: { status: "none" as const, gameTitle: null, generation: 0 },
      compatibility: { status: "unchecked" as const, message: null },
      attachment: { status: "none" as const, generation: 0 },
      connectionStatus: "none" as const,
      actionAuthority: "unavailable" as const,
      role: null,
      companionName: null,
      selectedWorld: null,
      selectedSave: null,
      capabilitySummary: { status: "not_measured" as const, reason: "no_attached_runtime" },
      latestOutcome: "none" as const,
    },
  };
}

function composedRoot(token = OLD_TOKEN, expiresAtMs = 1000): ComposedReferenceGameBrowserRootV1 {
  return validateComposedReferenceGameRoot({
    apiVersion: 1,
    build: {
      browserContract: "composed_reference_game_browser_api/v1",
      profileId: "gamebuddy.composed.reference-game",
    },
    platform: {
      apiVersion: 1,
      csrfToken: token,
      browserSession: { expiresAtMs },
      preference: { revision: 1, appearance: "system", locale: "en" },
      connection: "available",
    },
    chat: chatSnapshot(token, expiresAtMs),
    game: gameSnapshot(token, expiresAtMs),
  });
}

function readyView(root = composedRoot()): ReadyView {
  const pending = pendingSubmission(KEY, root.chat!, 0);
  const session = createReferencePipelineSession(root.chat!).withPending(pending);
  return Object.freeze({
    kind: "ready",
    root,
    session,
    draft: null,
    locale: "en",
    chatProblem: null,
  });
}

type SubmitCommand = Parameters<ReferencePipelineApi["submit"]>[0];

function submitCommand(): SubmitCommand {
  return {
    apiVersion: 1,
    selectionGeneration: 1,
    text: "Synthetic player request",
    locale: "en",
    expectedDraftRevision: 0,
  };
}

function submitResult() {
  return {
    apiVersion: 1,
    disposition: "accepted",
    message: {
      handle: MESSAGE_HANDLE,
      role: "player",
      text: "Synthetic player request",
      locale: "en",
      order: 1,
      revision: 1,
    },
    turn: { handle: MESSAGE_HANDLE, state: "queued", projectionRevision: 1, canCancel: false },
  };
}

function problemResponse(code: string, status: number): Response {
  return jsonResponse(
    {
      type: "about:blank",
      title: "Refused",
      status,
      code,
      requestId: OLD_TOKEN,
      retryable: false,
    },
    status,
  );
}

void test("applyRenewedSessionToView renews every root token and expiry while preserving a pending submission", () => {
  const current = readyView();
  const pending = current.session?.pending ?? null;
  assert.notEqual(pending, null);

  const renewed = applyRenewedSessionToView(current, NEW_TOKEN, 2000);
  assert.equal(renewed.kind, "ready");
  if (renewed.kind !== "ready") return;
  assert.equal(renewed.root.platform?.csrfToken, NEW_TOKEN);
  assert.equal(renewed.root.chat?.csrfToken, NEW_TOKEN);
  assert.equal(renewed.root.game?.csrfToken, NEW_TOKEN);
  assert.equal(renewed.root.platform?.browserSession.expiresAtMs, 2000);
  assert.equal(renewed.root.chat?.browserSession.expiresAtMs, 2000);
  assert.equal(renewed.root.game?.browserSession.expiresAtMs, 2000);
  assert.deepEqual(renewed.session?.pending, pending);
  assert.equal(renewed.session?.snapshot.csrfToken, NEW_TOKEN);
  assert.equal(renewed.session?.snapshot.browserSession.expiresAtMs, 2000);

  assert.equal(current.root.platform?.csrfToken, OLD_TOKEN);
  assert.deepEqual(current.session?.pending, pending);
});

void test("applyRenewedSessionToView fails closed when the renewed snapshot no longer matches the pending session identity", () => {
  const current = readyView();
  const mismatchedRoot: ComposedReferenceGameBrowserRootV1 = Object.freeze({
    ...current.root,
    chat: Object.freeze({
      ...current.root.chat!,
      selection: Object.freeze({ ...current.root.chat!.selection!, generation: 2 }),
    }),
  });
  const mismatched: ReadyView = { ...current, root: mismatchedRoot };
  const pending = current.session?.pending ?? null;
  assert.throws(
    () => applyRenewedSessionToView(mismatched, NEW_TOKEN, 2000),
    (error: unknown) => error instanceof SessionRenewalFailedError && error.reason === "retry_failed",
  );
  assert.deepEqual(current.session?.pending, pending);
  assert.equal(current.root.platform?.csrfToken, OLD_TOKEN);
});

void test("readGameState mismatched_composed_session triggers one composedApi.readState refresh and succeeds on retry", async () => {
  let readStateCalls = 0;
  let gameCalls = 0;
  const transport = async (input: RequestInfo | URL): Promise<Response> => {
    const path = pathOf(input);
    if (path === "/api/composed-reference-game/v1/bootstrap") return jsonResponse(composedRoot(OLD_TOKEN, 1000));
    if (path === "/api/composed-reference-game/v1/state") {
      readStateCalls += 1;
      return jsonResponse(composedRoot(NEW_TOKEN, 2000));
    }
    if (path === "/api/composed-reference-game/v1/game") {
      gameCalls += 1;
      return jsonResponse(gameSnapshot(NEW_TOKEN, 2000));
    }
    throw new Error(`unexpected path ${path}`);
  };
  const raw = createComposedReferenceGameBrowserApi(transport as typeof fetch);
  await raw.bootstrap(OLD_TOKEN);

  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => {
      refreshes += 1;
      const root = await raw.readState();
      return Object.freeze({
        platformCsrfToken: root.platform!.csrfToken,
        chatCsrfToken: root.chat!.csrfToken,
      });
    },
  });
  const api = createSessionCoordinatedComposedApi(raw, coordinator);

  const results = await Promise.all(Array.from({ length: 10 }, () => api.readGameState()));

  assert.equal(refreshes, 1);
  assert.equal(readStateCalls, 1);
  assert.equal(gameCalls, 20);
  for (const result of results) {
    assert.equal(result.csrfToken, NEW_TOKEN);
    assert.equal(result.game.connectionStatus, "none");
  }
  assert.deepEqual(coordinator.getTokens(), Object.freeze({ platformCsrfToken: NEW_TOKEN, chatCsrfToken: NEW_TOKEN }));
});

void test("submit retries 403 csrf_failed with the fresh coordinator token and the original idempotency-key", async () => {
  const calls: Array<{ path: string; method: string; headers: Record<string, string> }> = [];
  const transport = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ path: pathOf(input), method: init?.method ?? "GET", headers });
    if (calls.length === 1) return problemResponse("csrf_failed", 403);
    return jsonResponse(submitResult(), 202);
  };
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => {
      refreshes += 1;
      return TOKENS_V2;
    },
  });
  const api = createSessionCoordinatedReferencePipelineApi(coordinator, transport as typeof fetch);

  const result = await api.submit(submitCommand(), { csrfToken: OLD_TOKEN, idempotencyKey: KEY });

  assert.deepEqual(result, submitResult());
  assert.equal(refreshes, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["x-csrf-token"], OLD_TOKEN);
  assert.equal(calls[0].headers["idempotency-key"], KEY);
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.equal(calls[1].path, "/api/tavern/v1/messages");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["x-csrf-token"], NEW_TOKEN);
  assert.equal(calls[1].headers["idempotency-key"], KEY);
});

void test("management forkChat mutation retries 403 csrf_failed with fresh token and preserved idempotency-key", async () => {
  const calls: Array<{ path: string; method: string; headers: Record<string, string> }> = [];
  const transport = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ path: pathOf(input), method: init?.method ?? "GET", headers });
    if (calls.length === 1) return problemResponse("csrf_failed", 403);
    return jsonResponse({
      apiVersion: 1,
      chat: {
        handle: FORKED_HANDLE,
        title: null,
        status: "active",
        managementRevision: 1,
        isSelected: false,
        updatedAtMs: 1_760_000_000_000,
        preview: "Evening to you.",
      },
    });
  };
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => {
      refreshes += 1;
      return TOKENS_V2;
    },
  });
  const api = createSessionCoordinatedManagementPipelineApi(coordinator, undefined, transport as typeof fetch);

  const result = await api.forkChat(
    { apiVersion: 1, selectionGeneration: 1, messageHandle: MESSAGE_HANDLE },
    { csrfToken: OLD_TOKEN, idempotencyKey: KEY },
  );

  assert.equal(result.chat.handle, FORKED_HANDLE);
  assert.equal(refreshes, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/api/tavern/v1/chats/fork");
  assert.equal(calls[0].headers["x-csrf-token"], OLD_TOKEN);
  assert.equal(calls[0].headers["idempotency-key"], KEY);
  assert.equal(calls[1].path, "/api/tavern/v1/chats/fork");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["x-csrf-token"], NEW_TOKEN);
  assert.equal(calls[1].headers["idempotency-key"], KEY);
});

void test("10 concurrent platform and chat failures share exactly one refresh and scope each retry token", async () => {
  const oldTokens: SessionTokens = {
    platformCsrfToken: OLD_PLATFORM_TOKEN,
    chatCsrfToken: OLD_CHAT_TOKEN,
  };
  const newTokens: SessionTokens = {
    platformCsrfToken: NEW_PLATFORM_TOKEN,
    chatCsrfToken: NEW_CHAT_TOKEN,
  };
  const gate = deferred<SessionTokens>();
  let refreshes = 0;
  const started = deferred<void>();
  const refreshStarted = deferred<void>();
  let firstAttempts = 0;
  let refreshed = false;
  const calls: Array<{ path: string; csrf: string | undefined }> = [];
  const transport = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = pathOf(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ path, csrf: headers["x-csrf-token"] });
    if (!refreshed) {
      firstAttempts += 1;
      if (firstAttempts === 10) started.resolve();
      return problemResponse("csrf_failed", 403);
    }
    return jsonResponse({ ok: true });
  };
  const coordinator = createSessionRotationCoordinator({
    initialTokens: oldTokens,
    refreshRoot: () => {
      refreshes += 1;
      refreshStarted.resolve();
      return gate.promise;
    },
  });
  const coordinatedFetch = createSessionCoordinatedFetch(coordinator, transport as typeof fetch);

  const tasks = Array.from({ length: 10 }, (_, index) =>
    coordinatedFetch(index % 2 === 0 ? "/api/platform/v1/appearance" : "/api/tavern/v1/messages", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": "stale-caller-token" },
    }),
  );
  await started.promise;
  await refreshStarted.promise;
  assert.equal(refreshes, 1);
  refreshed = true;
  gate.resolve(newTokens);
  const responses = await Promise.all(tasks);
  assert.equal(refreshes, 1);
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal(calls.length, 20);

  const platformCalls = calls.filter((call) => call.path === "/api/platform/v1/appearance");
  const chatCalls = calls.filter((call) => call.path === "/api/tavern/v1/messages");
  assert.equal(platformCalls.length, 10);
  assert.equal(chatCalls.length, 10);
  assert.equal(platformCalls.filter((call) => call.csrf === OLD_PLATFORM_TOKEN).length, 5);
  assert.equal(platformCalls.filter((call) => call.csrf === NEW_PLATFORM_TOKEN).length, 5);
  assert.equal(chatCalls.filter((call) => call.csrf === OLD_CHAT_TOKEN).length, 5);
  assert.equal(chatCalls.filter((call) => call.csrf === NEW_CHAT_TOKEN).length, 5);
});
