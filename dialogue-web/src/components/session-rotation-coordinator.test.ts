import assert from "node:assert/strict";
import test from "node:test";
import {
  ComposedReferenceGameProblemError,
  ComposedReferenceGameProtocolError,
} from "../composed-reference-game-browser-api";
import { GameSurfaceApiError, performShellAction, readGenericGameSurface } from "../game-surface-api.js";
import {
  SessionRenewalFailedError,
  createSessionRotationCoordinator,
  isDefaultSessionRotationError,
  rewriteCsrfHeader,
  type SessionTokens,
} from "./session-rotation-coordinator";

const TOKENS_V1: SessionTokens = Object.freeze({ platformCsrfToken: "platform-v1", chatCsrfToken: "chat-v1" });
const TOKENS_V2: SessionTokens = Object.freeze({ platformCsrfToken: "platform-v2", chatCsrfToken: "chat-v2" });
const TOKENS_V3: SessionTokens = Object.freeze({ platformCsrfToken: "platform-v3", chatCsrfToken: "chat-v3" });
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

void test("10 concurrent auth/session failures trigger exactly 1 refreshRoot call", async () => {
  const gate = deferred<SessionTokens>();
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: () => ((refreshes += 1), gate.promise),
  });

  const tasks = Array.from({ length: 10 }, (_, i) =>
    coordinator.execute(
      async (ctx) => {
        if (ctx.attempt === 0) {
          if (i % 3 === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401, `req-${i}`);
          if (i % 3 === 1) throw new ComposedReferenceGameProblemError("csrf_failed", 403, `req-${i}`);
          throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
        }
        return `${i}:${ctx.tokens.chatCsrfToken}:${ctx.headers["x-csrf-token"]}`;
      },
      { idempotencyKey: `idem-${i}` },
    ),
  );

  await Promise.resolve();
  await Promise.resolve();
  assert.equal(refreshes, 1);

  gate.resolve(TOKENS_V2);
  const results = await Promise.all(tasks);
  assert.equal(refreshes, 1);
  assert.deepEqual(
    results,
    Array.from({ length: 10 }, (_, i) => `${i}:chat-v2:chat-v2`),
  );
  assert.deepEqual(coordinator.getTokens(), TOKENS_V2);
});

void test("late concurrent failure from stale epoch reuses rotated tokens without a second refresh", async () => {
  let refreshes = 0;
  const firstStarted = deferred<void>();
  const releaseLate = deferred<void>();
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  const first = coordinator.execute(
    async (ctx) => {
      firstStarted.resolve();
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
      return ctx.tokens.chatCsrfToken;
    },
    { safeToRetry: true },
  );
  const late = coordinator.execute(
    async (ctx) => {
      await releaseLate.promise;
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("csrf_failed", 403);
      return ctx.tokens.chatCsrfToken;
    },
    { safeToRetry: true },
  );

  await firstStarted.promise;
  assert.equal(await first, TOKENS_V2.chatCsrfToken);
  releaseLate.resolve();
  assert.equal(await late, TOKENS_V2.chatCsrfToken);
  assert.equal(refreshes, 1);
});

void test("mismatched_composed_session recovers; other protocol errors pass through", async () => {
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  const recovered = await coordinator.execute(
    async (ctx) => {
      if (ctx.attempt === 0) throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
      return ctx.tokens;
    },
    { safeToRetry: true },
  );
  assert.equal(refreshes, 1);
  assert.deepEqual(recovered, TOKENS_V2);

  await assert.rejects(
    coordinator.execute(async () => {
      throw new ComposedReferenceGameProtocolError("invalid_composed_root");
    }),
    (err: unknown) => err instanceof ComposedReferenceGameProtocolError && err.reason === "invalid_composed_root",
  );
  assert.equal(refreshes, 1);
});

void test("401/403 rewrites x-csrf-token with fresh token and preserves original idempotency-key", async () => {
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => TOKENS_V2,
  });
  const seen: Array<{ attempt: 0 | 1; csrf: string; idem: string | undefined; keys: string[] }> = [];

  const originalKey = "AbCdEfGhIjKlMnOpQrStUv";
  const result = await coordinator.execute(
    async (ctx) => {
      seen.push({
        attempt: ctx.attempt,
        csrf: ctx.headers["x-csrf-token"],
        idem: ctx.headers["idempotency-key"],
        keys: Object.keys(ctx.headers).map((k) => k.toLowerCase()),
      });
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("csrf_failed", 403, "req-403");
      return { ok: true, idempotencyKey: ctx.idempotencyKey, csrf: ctx.tokens.chatCsrfToken };
    },
    {
      csrfToken: "stale-caller-csrf",
      idempotencyKey: originalKey,
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": "stale-header-csrf",
        "Idempotency-Key": originalKey,
      },
    },
  );

  assert.deepEqual(result, { ok: true, idempotencyKey: originalKey, csrf: TOKENS_V2.chatCsrfToken });
  assert.deepEqual(seen, [
    {
      attempt: 0,
      csrf: TOKENS_V1.chatCsrfToken,
      idem: originalKey,
      keys: ["content-type", "x-csrf-token", "idempotency-key"],
    },
    {
      attempt: 1,
      csrf: TOKENS_V2.chatCsrfToken,
      idem: originalKey,
      keys: ["content-type", "x-csrf-token", "idempotency-key"],
    },
  ]);
  assert.deepEqual(rewriteCsrfHeader({ "X-CSRF-Token": "old", "Idempotency-Key": "keep-me" }, "fresh"), {
    "x-csrf-token": "fresh",
    "idempotency-key": "keep-me",
  });
});

void test("attempt 0 prefers the coordinator's current token for the invoked scope over a stale caller token", async () => {
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });
  const seen: string[] = [];
  await coordinator.execute(
    async (ctx) => {
      seen.push(ctx.headers["x-csrf-token"]);
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("csrf_failed", 403);
    },
    { csrfScope: "platform", csrfToken: "stale-caller-csrf", safeToRetry: true },
  );
  assert.deepEqual(seen, [TOKENS_V1.platformCsrfToken, TOKENS_V2.platformCsrfToken]);
  assert.equal(refreshes, 1);
});

void test("csrfScope platform populates x-csrf-token with platformCsrfToken", async () => {
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => TOKENS_V2,
  });
  const headers: string[] = [];
  await coordinator.execute(
    async (ctx) => {
      headers.push(ctx.headers["x-csrf-token"]);
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
    },
    { csrfScope: "platform", safeToRetry: true },
  );
  assert.deepEqual(headers, [TOKENS_V1.platformCsrfToken, TOKENS_V2.platformCsrfToken]);
});

void test("second consecutive auth failure after refresh throws SessionRenewalFailedError without looping", async () => {
  let refreshes = 0;
  let attempts = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  await assert.rejects(
    coordinator.execute(
      async () => {
        attempts += 1;
        throw new ComposedReferenceGameProblemError("csrf_failed", 403, "req-final", "session_expired");
      },
      { safeToRetry: true },
    ),
    (err: unknown) => {
      assert.ok(err instanceof SessionRenewalFailedError);
      assert.equal(err.kind, "session_renewal_failed");
      assert.equal(err.reason, "retry_failed");
      assert.equal(err.causeCode, "session_expired");
      assert.equal(err.requestId, "req-final");
      return true;
    },
  );
  assert.equal(refreshes, 1);
  assert.equal(attempts, 2);
});

void test("refreshRoot rejection fails closed for all concurrent waiters without retrying", async () => {
  const gate = deferred<SessionTokens>();
  let refreshes = 0;
  let retried = false;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: () => ((refreshes += 1), gate.promise),
  });

  const waiters = [0, 1, 2].map(() =>
    coordinator.execute(async (ctx) => {
      if (ctx.attempt === 1) retried = true;
      throw new ComposedReferenceGameProblemError("unauthorized", 401);
    }),
  );
  await Promise.resolve();
  gate.reject(new ComposedReferenceGameProblemError("state_unavailable", 503, "req-refresh"));

  const outcomes = await Promise.allSettled(waiters);
  assert.equal(refreshes, 1);
  assert.equal(retried, false);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.ok(outcome.reason instanceof SessionRenewalFailedError);
    assert.equal(outcome.reason.reason, "refresh_failed");
    assert.equal(outcome.reason.requestId, "req-refresh");
  }
});

void test("incomplete tokens from refreshRoot throw SessionRenewalFailedError(missing_tokens)", async () => {
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ({ platformCsrfToken: "ok", chatCsrfToken: "  " }),
  });
  await assert.rejects(
    coordinator.execute(async () => {
      throw new ComposedReferenceGameProblemError("unauthorized", 401);
    }),
    (err: unknown) => err instanceof SessionRenewalFailedError && err.reason === "missing_tokens",
  );
});

void test("subsequent failure after a clean rotation starts a fresh rotation cycle", async () => {
  const issued = [TOKENS_V2, TOKENS_V3];
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => issued[refreshes++]!,
  });

  const first = await coordinator.execute(
    async (ctx) => {
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
      return ctx.tokens.chatCsrfToken;
    },
    { safeToRetry: true },
  );
  const second = await coordinator.execute(
    async (ctx) => {
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
      return ctx.tokens.chatCsrfToken;
    },
    { safeToRetry: true },
  );
  assert.equal(first, TOKENS_V2.chatCsrfToken);
  assert.equal(second, TOKENS_V3.chatCsrfToken);
  assert.equal(refreshes, 2);
});

void test("non-auth errors (400, 404, 500) pass through and retry 500 is not masked as renewal failure", async () => {
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  for (const status of [400, 404, 500]) {
    await assert.rejects(
      coordinator.execute(async () => {
        throw new ComposedReferenceGameProblemError("invalid_request", status, `req-${status}`);
      }),
      (err: unknown) => err instanceof ComposedReferenceGameProblemError && err.status === status,
    );
  }
  assert.equal(refreshes, 0);

  await assert.rejects(
    coordinator.execute(
      async (ctx) => {
        if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
        throw new ComposedReferenceGameProblemError("state_unavailable", 500, "req-500-retry");
      },
      { safeToRetry: true },
    ),
    (err: unknown) => err instanceof ComposedReferenceGameProblemError && err.status === 500,
  );
  assert.equal(refreshes, 1);
});

void test("business 403 refusals do not trigger renewal while 403 csrf_failed and mismatched_composed_session do", async () => {
  assert.equal(isDefaultSessionRotationError({ status: 403, code: "forbidden" }), false);
  assert.equal(isDefaultSessionRotationError({ status: 403, code: "permission_denied" }), false);
  assert.equal(isDefaultSessionRotationError({ status: 403 }), false);
  assert.equal(isDefaultSessionRotationError({ status: 403, code: "csrf_failed" }), true);
  assert.equal(isDefaultSessionRotationError({ status: 401 }), true);
  assert.equal(isDefaultSessionRotationError({ code: "unauthorized" }), true);
  assert.equal(isDefaultSessionRotationError({ code: "csrf_failed" }), true);
  assert.equal(isDefaultSessionRotationError({ code: "mismatched_composed_session" }), true);

  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });
  await assert.rejects(
    coordinator.execute(async () => {
      throw new ComposedReferenceGameProblemError("forbidden", 403, "req-biz-403");
    }),
    (err: unknown) => err instanceof ComposedReferenceGameProblemError && err.code === "forbidden",
  );
  assert.equal(refreshes, 0);
});

void test("AbortSignal skips refresh and retry without cancelling concurrent waiters", async () => {
  const preAborted = new AbortController();
  preAborted.abort(new DOMException("cancelled early", "AbortError"));
  let refreshes = 0;
  const gate = deferred<SessionTokens>();
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: () => ((refreshes += 1), gate.promise),
  });

  let called = false;
  await assert.rejects(
    coordinator.execute(
      async () => {
        called = true;
      },
      { signal: preAborted.signal, safeToRetry: true },
    ),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
  assert.equal(called, false);
  assert.equal(refreshes, 0);

  const opAbort = new AbortController();
  await assert.rejects(
    coordinator.execute(
      async () => {
        opAbort.abort(new DOMException("aborted in op", "AbortError"));
        throw new ComposedReferenceGameProblemError("unauthorized", 401);
      },
      { signal: opAbort.signal, safeToRetry: true },
    ),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
  assert.equal(refreshes, 0);

  const waitAbort = new AbortController();
  const abortedDuringRefresh = coordinator.execute(
    async () => {
      throw new ComposedReferenceGameProblemError("unauthorized", 401);
    },
    { signal: waitAbort.signal, safeToRetry: true },
  );
  const survivor = coordinator.execute(
    async (ctx) => {
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
      return ctx.tokens.chatCsrfToken;
    },
    { safeToRetry: true },
  );
  await Promise.resolve();
  waitAbort.abort(new DOMException("aborted while refreshing", "AbortError"));
  await assert.rejects(
    abortedDuringRefresh,
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
  gate.resolve(TOKENS_V2);
  assert.equal(await survivor, TOKENS_V2.chatCsrfToken);
  assert.equal(refreshes, 1);
});

void test("missing idempotencyKey and safeToRetry refreshes tokens but refuses replay", async () => {
  let refreshes = 0;
  let attempts = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  await assert.rejects(
    coordinator.execute(async () => {
      attempts += 1;
      throw new ComposedReferenceGameProblemError("csrf_failed", 403, "req-no-replay");
    }),
    (err: unknown) => {
      assert.ok(err instanceof SessionRenewalFailedError);
      assert.equal(err.reason, "unsafe_to_retry");
      assert.equal(err.requestId, "req-no-replay");
      assert.match(err.message, /not replayed/iu);
      return true;
    },
  );
  assert.equal(refreshes, 1);
  assert.equal(attempts, 1);
  assert.deepEqual(coordinator.getTokens(), TOKENS_V2);
});

void test("network TypeError during refresh or operation is distinguished cleanly", async () => {
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => {
      throw new TypeError("Failed to fetch");
    },
  });

  await assert.rejects(
    coordinator.execute(async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    }),
    (err: unknown) => err instanceof TypeError,
  );

  await assert.rejects(
    coordinator.execute(
      async () => {
        throw new ComposedReferenceGameProblemError("unauthorized", 401);
      },
      { safeToRetry: true },
    ),
    (err: unknown) => {
      assert.ok(err instanceof SessionRenewalFailedError);
      assert.equal(err.reason, "network_error");
      assert.equal(err.causeCode, "network_error");
      return true;
    },
  );
});

void test("game-surface-api hardens retries, attached status precedence, headers, HTML fallback, and dedupe", async () => {
  const seenKeys: string[] = [];
  const seenSignals: Array<AbortSignal | null | undefined> = [];
  const controller = new AbortController();
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => TOKENS_V2,
  });

  const actionResult = await performShellAction("quit", {
    coordinator,
    signal: controller.signal,
    fetchLike: async (_url, init) => {
      seenSignals.push(init?.signal);
      const headers = init?.headers as Record<string, string> | undefined;
      seenKeys.push(headers?.["idempotency-key"] ?? "");
      if (seenKeys.length === 1) {
        return new Response(JSON.stringify({ code: "csrf_failed" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "attached_external_host_active", code: "conflict" }), {
        status: 409,
        headers: { "content-type": "application/json", "x-request-id": "   " },
      });
    },
  });
  assert.equal(seenKeys.length, 2);
  assert.ok(seenKeys[0].length > 0);
  assert.equal(seenKeys[0], seenKeys[1]);
  assert.equal(seenSignals[0], controller.signal);
  assert.equal(actionResult.outcome, "attached_external_host_active");
  if (actionResult.outcome === "attached_external_host_active") {
    assert.equal(actionResult.requestId, null);
  }

  await assert.rejects(
    readGenericGameSurface({
      coordinator,
      fetchLike: async () =>
        new Response("<!doctype html><html>fallback</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "x-request-id": "  req-html  " },
        }),
    }),
    (err: unknown) => {
      assert.ok(err instanceof GameSurfaceApiError);
      assert.equal(err.code, "invalid_json_response");
      assert.equal(err.status, 200);
      assert.equal(err.contentType, "text/html; charset=utf-8");
      assert.equal(err.requestId, "req-html");
      return true;
    },
  );

  const state = await readGenericGameSurface({
    coordinator,
    fetchLike: async () =>
      new Response(
        JSON.stringify({
          integrationId: "demo-sim",
          displayName: "Demo",
          status: "connected",
          actionAuthority: "available",
          capabilities: ["observe", "suggest", "observe"],
          latestOutcome: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  assert.deepEqual(state.capabilities, ["observe", "suggest"]);

  const stateWithNullOptionals = await readGenericGameSurface({
    coordinator,
    fetchLike: async () =>
      new Response(
        JSON.stringify({
          integrationId: "demo-sim",
          displayName: "Demo",
          status: "connected",
          actionAuthority: "available",
          capabilities: ["observe"],
          latestOutcome: null,
          hasSettings: null,
          shellOwnership: null,
          embeddingStatus: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  assert.equal("hasSettings" in stateWithNullOptionals, false);
  assert.equal("shellOwnership" in stateWithNullOptionals, false);
  assert.equal("embeddingStatus" in stateWithNullOptionals, false);
});
