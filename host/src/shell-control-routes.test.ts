import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import test from "node:test";
import {
  handleShellControlRequest,
  matchShellControlAction,
  SHELL_ACTIONS,
  type ShellAction,
  type ShellControlHandlerOptions,
  type ShellControlPort,
} from "./shell-control-routes.js";

type TestSession = Readonly<{ csrf: string }>;
type RequestHeaders = Readonly<Record<string, string | undefined>>;
type DispatchCall = Readonly<{
  action: ShellAction;
  context: Readonly<{ idempotencyKey?: string }>;
}>;

const SESSION_COOKIE = "gb_shell_session";
const SESSION_TOKEN = "shell-session-token";
const CSRF_TOKEN = "shell-csrf-token";
const SESSION: TestSession = Object.freeze({ csrf: CSRF_TOKEN });
const ATTACHED_MESSAGE =
  "后台服务当前由另一个 GameBuddy 实例运行。请先从托盘图标右键退出该实例（或关闭对应启动窗口），再尝试退出或更新。";

function hasSessionCookie(cookieHeader: string | undefined): boolean {
  if (cookieHeader === undefined) return false;
  return cookieHeader.split(";").some((part) => part.trim() === `${SESSION_COOKIE}=${SESSION_TOKEN}`);
}

function testAuthenticate(request: IncomingMessage, _origin: string): TestSession | null {
  return hasSessionCookie(request.headers.cookie) ? SESSION : null;
}

function shellHeaders(origin: string, overrides: RequestHeaders = {}): Record<string, string> {
  const merged: RequestHeaders = {
    origin,
    "sec-fetch-site": "same-origin",
    cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
    "x-csrf-token": CSRF_TOKEN,
    ...overrides,
  };
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(merged)) {
    if (value !== undefined) headers[name] = value;
  }
  return headers;
}

async function fetchShell(
  origin: string,
  path: string,
  options: Readonly<{
    method?: string;
    headers?: RequestHeaders;
    body?: string;
  }> = {},
): Promise<Response> {
  const init: RequestInit = {
    method: options.method ?? "POST",
    headers: shellHeaders(origin, options.headers),
  };
  if (options.body !== undefined) init.body = options.body;
  return fetch(`${origin}${path}`, init);
}

type RawHttpResponse = Readonly<{
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: string;
}>;

function rawHttp(
  port: number,
  options: Readonly<{
    method: string;
    path: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
  }>,
): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined && headers["content-length"] === undefined) {
      headers["content-length"] = String(Buffer.byteLength(options.body));
    }
    const request = httpRequest(
      { host: "127.0.0.1", port, method: options.method, path: options.path, headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.on("error", reject);
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}

async function startShellServer(
  owner: ShellControlPort["owner"],
  dispatch: ShellControlPort["dispatch"],
  authenticate: ShellControlHandlerOptions<TestSession>["authenticate"] = testAuthenticate,
) {
  let options: ShellControlHandlerOptions<TestSession> | undefined;
  const server = createServer((request, response) => {
    const current = options;
    if (current === undefined) {
      response.writeHead(503);
      response.end();
      return;
    }
    void handleShellControlRequest(request, response, current)
      .then((handled) => {
        if (!handled) {
          response.writeHead(418, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ handled: false }));
        }
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server_listen_timeout")), 5_000);
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  options = {
    origin,
    port: { owner, dispatch },
    authenticate,
    csrfOf: (session) => session.csrf,
  };
  return {
    origin,
    port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function assertFetchShellHeaders(response: Response): void {
  assert.equal(response.headers.get("cache-control"), "no-store");
  for (const name of response.headers.keys()) {
    assert.ok(!name.toLowerCase().startsWith("access-control-"), `unexpected CORS header: ${name}`);
  }
}

function assertRawShellHeaders(response: RawHttpResponse): void {
  assert.equal(response.headers["cache-control"], "no-store");
  for (const name of Object.keys(response.headers)) {
    assert.ok(!name.toLowerCase().startsWith("access-control-"), `unexpected CORS header: ${name}`);
  }
}

function recordingDispatch(
  calls: DispatchCall[],
  result: (action: ShellAction) => Promise<Readonly<{ status: "accepted" | "completed"; message?: string }>>,
): ShellControlPort["dispatch"] {
  return async (action, context) => {
    calls.push({ action, context });
    return result(action);
  };
}

test("shell action allowlist matches only exact action paths", () => {
  assert.deepEqual([...SHELL_ACTIONS], ["quit", "check-update", "open-diagnostics"]);
  for (const action of SHELL_ACTIONS) {
    assert.equal(matchShellControlAction(`/api/shell/v1/${action}`), action);
  }
  const rejected = [
    "/api/shell/v1/../../etc",
    "/api/shell/v1/quit/extra",
    "/api/shell/v1/exec",
    "/api/shell/v1/quit?path=C:\\foo",
    "/api/shell/v1/quit%2Fextra",
    "/api/shell/v1/%71uit",
    "/api/shell/v1/",
    "/api/shell/v1/check-update/",
    "/api/shell/v1/open-diagnostics/../quit",
    "/api/shell/v2/quit",
  ];
  for (const pathname of rejected) {
    assert.equal(matchShellControlAction(pathname), undefined, pathname);
  }
});

test("non-shell paths return false and are left unhandled", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  for (const path of ["/api/composed-reference-game/v1/game", "/api/shell/v2/quit", "/api/shell/v1"]) {
    const response = await fetchShell(server.origin, path);
    assert.equal(response.status, 418, path);
    assert.deepEqual(await response.json(), { handled: false }, path);
  }
  assert.equal(calls.length, 0);
});

test("non-POST methods return 405 with Allow: POST", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  for (const method of ["GET", "PUT", "DELETE"]) {
    const response = await fetchShell(server.origin, "/api/shell/v1/quit", { method });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get("allow"), "POST", method);
    assertFetchShellHeaders(response);
    assert.deepEqual(await response.json(), { ok: false, code: "method_not_allowed" });
  }
  assert.equal(calls.length, 0);
});

test("unknown actions and traversal or encoded paths return 404 shell_action_not_found", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  const headers = shellHeaders(server.origin);

  const unknown = await fetchShell(server.origin, "/api/shell/v1/exec");
  assert.equal(unknown.status, 404);
  assertFetchShellHeaders(unknown);
  assert.deepEqual(await unknown.json(), { ok: false, code: "shell_action_not_found" });

  for (const path of ["/api/shell/v1/../../etc", "/api/shell/v1/quit/extra", "/api/shell/v1/quit%2Fextra"]) {
    const raw = await rawHttp(server.port, { method: "POST", path, headers });
    assert.equal(raw.status, 404, path);
    assertRawShellHeaders(raw);
    assert.deepEqual(JSON.parse(raw.body), { ok: false, code: "shell_action_not_found" }, path);
  }
  assert.equal(calls.length, 0);
});

test("query strings are rejected with 400 shell_action_unexpected_parameters", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  const raw = await rawHttp(server.port, {
    method: "POST",
    path: "/api/shell/v1/quit?path=C:\\foo",
    headers: shellHeaders(server.origin),
  });
  assert.equal(raw.status, 400);
  assertRawShellHeaders(raw);
  assert.deepEqual(JSON.parse(raw.body), { ok: false, code: "shell_action_unexpected_parameters" });
  assert.equal(calls.length, 0);
});

test("cross-port same-site and mismatched Origin requests are blocked", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  const cases: RequestHeaders[] = [
    { origin: "http://127.0.0.1:9999", "sec-fetch-site": "same-site" },
    { origin: "http://127.0.0.1:9999", "sec-fetch-site": "same-origin" },
    { "sec-fetch-site": "same-site" },
    { origin: undefined },
    { "sec-fetch-site": "cross-site" },
  ];
  for (const headers of cases) {
    const response = await fetchShell(server.origin, "/api/shell/v1/quit", { headers });
    assert.equal(response.status, 401, JSON.stringify(headers));
    assertFetchShellHeaders(response);
    assert.deepEqual(await response.json(), { ok: false, code: "unauthorized" });
  }
  assert.equal(calls.length, 0);
});

test("a wrong Host header is rejected as DNS rebinding", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  const raw = await rawHttp(server.port, {
    method: "POST",
    path: "/api/shell/v1/quit",
    headers: { ...shellHeaders(server.origin), host: "evil.example:9999" },
  });
  assert.equal(raw.status, 401);
  assertRawShellHeaders(raw);
  assert.deepEqual(JSON.parse(raw.body), { ok: false, code: "unauthorized" });
  assert.equal(calls.length, 0);
});

test("missing session cookie and missing or wrong CSRF tokens are rejected", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());

  const missingCookie = await fetchShell(server.origin, "/api/shell/v1/quit", { headers: { cookie: undefined } });
  assert.equal(missingCookie.status, 401);
  assertFetchShellHeaders(missingCookie);
  assert.deepEqual(await missingCookie.json(), { ok: false, code: "unauthorized" });

  const wrongCookie = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { cookie: `${SESSION_COOKIE}=wrong` },
  });
  assert.equal(wrongCookie.status, 401);
  assert.deepEqual(await wrongCookie.json(), { ok: false, code: "unauthorized" });

  const missingCsrf = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { "x-csrf-token": undefined },
  });
  assert.equal(missingCsrf.status, 400);
  assertFetchShellHeaders(missingCsrf);
  assert.deepEqual(await missingCsrf.json(), { ok: false, code: "invalid_request" });

  const wrongCsrf = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { "x-csrf-token": "wrong-csrf" },
  });
  assert.equal(wrongCsrf.status, 403);
  assertFetchShellHeaders(wrongCsrf);
  assert.deepEqual(await wrongCsrf.json(), { ok: false, code: "csrf_failed" });

  assert.equal(calls.length, 0);
});

test("non-JSON Content-Type with a body is rejected", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());

  const textPlain = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(textPlain.status, 400);
  assertFetchShellHeaders(textPlain);
  assert.deepEqual(await textPlain.json(), { ok: false, code: "shell_action_unexpected_parameters" });

  const missingContentType = await rawHttp(server.port, {
    method: "POST",
    path: "/api/shell/v1/quit",
    headers: shellHeaders(server.origin),
    body: "{}",
  });
  assert.equal(missingContentType.status, 400);
  assertRawShellHeaders(missingContentType);
  assert.deepEqual(JSON.parse(missingContentType.body), { ok: false, code: "shell_action_unexpected_parameters" });
  assert.equal(calls.length, 0);
});

test("unexpected body parameters and oversized bodies are rejected", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());
  const invalidBodies = [
    '{"path":"C:\\\\windows"}',
    '{"cmd":"calc"}',
    "[1]",
    '"quit"',
    "null",
    "42",
    "{not json",
    JSON.stringify({ padding: "x".repeat(600) }),
  ];
  for (const body of invalidBodies) {
    const response = await fetchShell(server.origin, "/api/shell/v1/quit", {
      headers: { "content-type": "application/json" },
      body,
    });
    assert.equal(response.status, 400, body);
    assertFetchShellHeaders(response);
    assert.deepEqual(await response.json(), { ok: false, code: "shell_action_unexpected_parameters" }, body);
  }
  assert.equal(calls.length, 0);
});

test("empty body and {} with application/json are accepted", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => ({ status: "accepted" })),
  );
  t.after(() => server.close());

  const empty = await fetchShell(server.origin, "/api/shell/v1/quit");
  assert.equal(empty.status, 202);
  assertFetchShellHeaders(empty);
  assert.deepEqual(await empty.json(), { ok: true, action: "quit", status: "accepted" });

  const emptyObject = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(emptyObject.status, 202);
  assertFetchShellHeaders(emptyObject);
  assert.deepEqual(await emptyObject.json(), { ok: true, action: "quit", status: "accepted" });

  const charsetObject = await fetchShell(server.origin, "/api/shell/v1/quit", {
    headers: { "content-type": "application/json; charset=utf-8" },
    body: "{}",
  });
  assert.equal(charsetObject.status, 202);

  assert.equal(calls.length, 3);
  assert.deepEqual(
    calls.map((call) => call.action),
    ["quit", "quit", "quit"],
  );
  for (const call of calls) assert.deepEqual(call.context, {});
});

test("attached owner refuses quit and check-update without dispatch and allows open-diagnostics", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "attached",
    recordingDispatch(calls, async () => ({ status: "completed", message: "Diagnostics opened" })),
  );
  t.after(() => server.close());

  for (const action of ["quit", "check-update"] as const) {
    const response = await fetchShell(server.origin, `/api/shell/v1/${action}`);
    assert.equal(response.status, 409, action);
    assertFetchShellHeaders(response);
    assert.deepEqual(await response.json(), {
      ok: false,
      code: "attached_external_host_active",
      status: "attached_external_host_active",
      message: ATTACHED_MESSAGE,
    });
  }
  assert.equal(calls.length, 0);

  const diagnostics = await fetchShell(server.origin, "/api/shell/v1/open-diagnostics");
  assert.equal(diagnostics.status, 200);
  assertFetchShellHeaders(diagnostics);
  assert.deepEqual(await diagnostics.json(), {
    ok: true,
    action: "open-diagnostics",
    status: "completed",
    message: "Diagnostics opened",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.action, "open-diagnostics");
});

test("spawned owner dispatches all actions and preserves idempotency-key", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async (action) => {
      if (action === "check-update") return { status: "completed", message: "Up to date" };
      return { status: "accepted" };
    }),
  );
  t.after(() => server.close());

  const expected = [
    { action: "quit", status: 202, body: { ok: true, action: "quit", status: "accepted" } },
    {
      action: "check-update",
      status: 200,
      body: { ok: true, action: "check-update", status: "completed", message: "Up to date" },
    },
    { action: "open-diagnostics", status: 202, body: { ok: true, action: "open-diagnostics", status: "accepted" } },
  ] as const;

  for (const entry of expected) {
    const response = await fetchShell(server.origin, `/api/shell/v1/${entry.action}`, {
      headers: { "idempotency-key": `idem-${entry.action}` },
    });
    assert.equal(response.status, entry.status, entry.action);
    assertFetchShellHeaders(response);
    assert.deepEqual(await response.json(), entry.body, entry.action);
  }
  assert.deepEqual(
    calls.map((call) => [call.action, call.context.idempotencyKey]),
    [
      ["quit", "idem-quit"],
      ["check-update", "idem-check-update"],
      ["open-diagnostics", "idem-open-diagnostics"],
    ],
  );
});

test("dispatch failure returns 503 without leaking thrown details", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async () => {
      throw new Error("secret C:\\Users\\private\\shell-stack-detail boom");
    }),
  );
  t.after(() => server.close());

  const response = await fetchShell(server.origin, "/api/shell/v1/quit");
  assert.equal(response.status, 503);
  assertFetchShellHeaders(response);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { ok: false, code: "shell_control_unavailable" });
  for (const forbidden of ["secret", "Users", "private", "shell-stack-detail", "boom", "Error"]) {
    assert.ok(!text.includes(forbidden), `response leaked ${forbidden}`);
  }
  assert.equal(calls.length, 1);
});

type ShellActionResult =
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

async function performShellActionContract(
  action: ShellAction,
  options: Readonly<{
    origin: string;
    cookie: string;
    csrfToken: string;
    idempotencyKey?: string;
  }>,
): Promise<ShellActionResult> {
  const headers: Record<string, string> = {
    origin: options.origin,
    "sec-fetch-site": "same-origin",
    cookie: options.cookie,
    "x-csrf-token": options.csrfToken,
  };
  if (options.idempotencyKey !== undefined) headers["idempotency-key"] = options.idempotencyKey;
  const response = await fetch(`${options.origin}/api/shell/v1/${action}`, {
    method: "POST",
    credentials: "same-origin",
    headers,
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const readString = (value: unknown): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value : null;
  const statusOrCode = readString(record.code) ?? readString(record.status);
  if (statusOrCode === "attached_external_host_active") {
    return {
      action,
      outcome: "attached_external_host_active",
      externalHostRunning: true,
      code: "attached_external_host_active",
      requestId: readString(record.requestId) ?? response.headers.get("x-request-id"),
    };
  }
  if (!response.ok) {
    const code = readString(record.code) ?? `http_${response.status}`;
    throw Object.assign(new Error(`game surface request failed (${code}, HTTP ${response.status})`), {
      code,
      status: response.status,
    });
  }
  const status = readString(record.status) ?? (response.status === 202 ? "accepted" : "completed");
  const message = readString(record.message);
  return {
    action,
    outcome: response.status === 202 ? "accepted" : "completed",
    status,
    ...(message !== null ? { message } : {}),
  };
}

test("performShellAction contract wrapper dispatches spawned actions and preserves idempotency key", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "spawned",
    recordingDispatch(calls, async (action) =>
      action === "check-update" ? { status: "completed", message: "Up to date" } : { status: "accepted" },
    ),
  );
  t.after(() => server.close());

  const accepted = await performShellActionContract("quit", {
    origin: server.origin,
    cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
    csrfToken: CSRF_TOKEN,
    idempotencyKey: "idem-e2e-quit",
  });
  assert.deepEqual(accepted, { action: "quit", outcome: "accepted", status: "accepted" });

  const completed = await performShellActionContract("check-update", {
    origin: server.origin,
    cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
    csrfToken: CSRF_TOKEN,
  });
  assert.deepEqual(completed, {
    action: "check-update",
    outcome: "completed",
    status: "completed",
    message: "Up to date",
  });
  assert.equal(calls[0]?.context.idempotencyKey, "idem-e2e-quit");
  assert.equal(calls[1]?.context.idempotencyKey, undefined);
});

test("performShellAction contract wrapper reports attached_external_host_active", async (t) => {
  const calls: DispatchCall[] = [];
  const server = await startShellServer(
    "attached",
    recordingDispatch(calls, async () => ({ status: "completed", message: "Diagnostics opened" })),
  );
  t.after(() => server.close());

  const quit = await performShellActionContract("quit", {
    origin: server.origin,
    cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
    csrfToken: CSRF_TOKEN,
  });
  assert.deepEqual(quit, {
    action: "quit",
    outcome: "attached_external_host_active",
    externalHostRunning: true,
    code: "attached_external_host_active",
    requestId: null,
  });
  assert.equal(calls.length, 0);

  const diagnostics = await performShellActionContract("open-diagnostics", {
    origin: server.origin,
    cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
    csrfToken: CSRF_TOKEN,
  });
  assert.deepEqual(diagnostics, {
    action: "open-diagnostics",
    outcome: "completed",
    status: "completed",
    message: "Diagnostics opened",
  });
  assert.equal(calls.length, 1);
});
