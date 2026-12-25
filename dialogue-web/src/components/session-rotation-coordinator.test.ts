import assert from "node:assert/strict";
import test from "node:test";
import {
  ComposedReferenceGameProblemError,
  ComposedReferenceGameProtocolError,
} from "../composed-reference-game-browser-api";
import {
  SessionRenewalFailedError,
  createSessionRotationCoordinator,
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

test("10 concurrent auth/session failures trigger exactly 1 refreshRoot call", async () => {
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

test("late concurrent failure from stale epoch reuses rotated tokens without a second refresh", async () => {
  let refreshes = 0;
  const firstStarted = deferred<void>();
  const releaseLate = deferred<void>();
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  const first = coordinator.execute(async (ctx) => {
    firstStarted.resolve();
    if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
    return ctx.tokens.chatCsrfToken;
  });
  const late = coordinator.execute(async (ctx) => {
    await releaseLate.promise;
    if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("csrf_failed", 403);
    return ctx.tokens.chatCsrfToken;
  });

  await firstStarted.promise;
  assert.equal(await first, TOKENS_V2.chatCsrfToken);
  releaseLate.resolve();
  assert.equal(await late, TOKENS_V2.chatCsrfToken);
  assert.equal(refreshes, 1);
});

test("mismatched_composed_session recovers; other protocol errors pass through", async () => {
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  const recovered = await coordinator.execute(async (ctx) => {
    if (ctx.attempt === 0) throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
    return ctx.tokens;
  });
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

test("401/403 rewrites x-csrf-token with fresh token and preserves original idempotency-key", async () => {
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
      csrf: "stale-caller-csrf",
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

test("csrfScope platform populates x-csrf-token with platformCsrfToken", async () => {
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
    { csrfScope: "platform" },
  );
  assert.deepEqual(headers, [TOKENS_V1.platformCsrfToken, TOKENS_V2.platformCsrfToken]);
});

test("second consecutive auth failure after refresh throws SessionRenewalFailedError without looping", async () => {
  let refreshes = 0;
  let attempts = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => ((refreshes += 1), TOKENS_V2),
  });

  await assert.rejects(
    coordinator.execute(async () => {
      attempts += 1;
      throw new ComposedReferenceGameProblemError("csrf_failed", 403, "req-final", "session_expired");
    }),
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

test("refreshRoot rejection fails closed for all concurrent waiters without retrying", async () => {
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

test("incomplete tokens from refreshRoot throw SessionRenewalFailedError(missing_tokens)", async () => {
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

test("subsequent failure after a clean rotation starts a fresh rotation cycle", async () => {
  const issued = [TOKENS_V2, TOKENS_V3];
  let refreshes = 0;
  const coordinator = createSessionRotationCoordinator({
    initialTokens: TOKENS_V1,
    refreshRoot: async () => issued[refreshes++]!,
  });

  const first = await coordinator.execute(async (ctx) => {
    if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
    return ctx.tokens.chatCsrfToken;
  });
  const second = await coordinator.execute(async (ctx) => {
    if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
    return ctx.tokens.chatCsrfToken;
  });
  assert.equal(first, TOKENS_V2.chatCsrfToken);
  assert.equal(second, TOKENS_V3.chatCsrfToken);
  assert.equal(refreshes, 2);
});

test("non-auth errors (400, 404, 500) pass through and retry 500 is not masked as renewal failure", async () => {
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
    coordinator.execute(async (ctx) => {
      if (ctx.attempt === 0) throw new ComposedReferenceGameProblemError("unauthorized", 401);
      throw new ComposedReferenceGameProblemError("state_unavailable", 500, "req-500-retry");
    }),
    (err: unknown) => err instanceof ComposedReferenceGameProblemError && err.status === 500,
  );
  assert.equal(refreshes, 1);
});
