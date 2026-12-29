import assert from "node:assert/strict";
import test from "node:test";
import {
  clearClientDiagnostics,
  formatClientDiagnosticsText,
  getClientDiagnostics,
  installGlobalErrorCapture,
  recordClientDiagnostic,
} from "./client-diagnostics";

void test("client diagnostics ring buffer caps at 50 and evicts oldest", () => {
  clearClientDiagnostics();
  for (let index = 0; index < 55; index += 1) {
    recordClientDiagnostic({ atMs: index, source: "test", code: `code_${index}` });
  }
  const stored = getClientDiagnostics();
  assert.equal(stored.length, 50);
  assert.equal(stored[0]?.code, "code_5");
  assert.equal(stored[0]?.atMs, 5);
  assert.equal(stored.at(-1)?.code, "code_54");
  clearClientDiagnostics();
  assert.equal(getClientDiagnostics().length, 0);
});

void test("client diagnostics redact secrets and query strings, omit unknown fields, and cap summary", () => {
  clearClientDiagnostics();
  const extraFields = { text: "player chat text", draft: "draft body", apiKey: "sk-live-secret" };
  const entry = {
    atMs: 100,
    source: "voice_providers",
    code: "voice_providers_read_failed",
    causeCode: "runtime_unavailable",
    requestId: "req-1",
    status: 503,
    ...extraFields,
    summary:
      `Authorization: Bearer top-secret-token gsk_abc123 sk-proj-secret mimo_secret ` +
      `https://example.test/v1?api_key=secret-value&x=1 ${"z".repeat(300)}`,
  };
  recordClientDiagnostic(entry);
  const [stored] = getClientDiagnostics();
  assert.ok(stored);
  assert.equal(stored.atMs, 100);
  assert.equal(stored.source, "voice_providers");
  assert.equal(stored.code, "voice_providers_read_failed");
  assert.equal(stored.causeCode, "runtime_unavailable");
  assert.equal(stored.requestId, "req-1");
  assert.equal(stored.status, 503);
  assert.ok(stored.summary !== undefined);
  assert.ok(stored.summary.length <= 200);
  for (const secret of [
    "top-secret-token",
    "gsk_abc123",
    "sk-proj-secret",
    "mimo_secret",
    "secret-value",
    "player chat text",
    "draft body",
    "sk-live-secret",
  ]) {
    assert.equal(stored.summary.includes(secret), false, `summary leaked ${secret}`);
  }
  assert.deepEqual(Object.keys(stored).sort(), [
    "atMs",
    "causeCode",
    "code",
    "requestId",
    "source",
    "status",
    "summary",
  ]);
  assert.equal("text" in stored, false);
  assert.equal("draft" in stored, false);
  assert.equal("apiKey" in stored, false);
  clearClientDiagnostics();
});

void test("formatClientDiagnosticsText is copy-friendly plain text with no secrets", () => {
  clearClientDiagnostics();
  assert.equal(formatClientDiagnosticsText(), "");
  recordClientDiagnostic({
    atMs: 1_700_000_000_000,
    source: "voice_providers",
    code: "voice_providers_read_failed",
    causeCode: "runtime_unavailable",
    requestId: "req-1",
    status: 503,
    summary: "upstream failed Bearer secret-token",
  });
  const text = formatClientDiagnosticsText();
  assert.match(text, /voice_providers/);
  assert.match(text, /voice_providers_read_failed/);
  assert.match(text, /cause=runtime_unavailable/);
  assert.match(text, /requestId=req-1/);
  assert.match(text, /status=503/);
  assert.match(text, /summary=upstream failed/);
  assert.equal(text.includes("secret-token"), false);
  assert.equal(text.includes("\n"), false);
  clearClientDiagnostics();
});

void test("installGlobalErrorCapture records errors and rejections, redacts secrets, and tears down", () => {
  clearClientDiagnostics();
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = {
    addEventListener(type, listener) {
      if (typeof listener !== "function") return;
      const set = listeners.get(type) ?? new Set();
      set.add(listener as (event: Event) => void);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      if (typeof listener !== "function") return;
      listeners.get(type)?.delete(listener as (event: Event) => void);
    },
  };
  const emit = (type: string, event: Record<string, unknown>): void => {
    for (const listener of listeners.get(type) ?? []) listener(event as unknown as Event);
  };
  const teardown = installGlobalErrorCapture(target);
  assert.equal(listeners.get("error")?.size, 1);
  assert.equal(listeners.get("unhandledrejection")?.size, 1);
  emit("error", {
    message: "boom",
    filename: "app.js",
    lineno: 10,
    colno: 2,
    error: {
      name: "TypeError",
      message: "boom Bearer secret",
      code: "err_code",
      requestId: "req-err",
      status: 500,
    },
  });
  emit("unhandledrejection", { reason: { name: "Error", message: "rejected gsk_hidden" } });
  const stored = getClientDiagnostics();
  assert.equal(stored.length, 2);
  assert.equal(stored[0]?.code, "uncaught_error");
  assert.equal(stored[0]?.causeCode, "err_code");
  assert.equal(stored[0]?.requestId, "req-err");
  assert.equal(stored[0]?.status, 500);
  assert.ok(stored[0]?.summary?.includes("TypeError: boom"));
  assert.ok(stored[0]?.summary?.includes("app.js:10:2"));
  assert.equal(stored[0]?.summary?.includes("secret"), false);
  assert.equal(stored[1]?.code, "unhandled_rejection");
  assert.ok(stored[1]?.summary?.includes("rejected"));
  assert.equal(stored[1]?.summary?.includes("gsk_"), false);
  teardown();
  teardown();
  assert.equal(listeners.get("error")?.size, 0);
  assert.equal(listeners.get("unhandledrejection")?.size, 0);
  emit("error", { message: "after teardown" });
  assert.equal(getClientDiagnostics().length, 2);
  assert.doesNotThrow(() => installGlobalErrorCapture(undefined)());
  assert.doesNotThrow(() => installGlobalErrorCapture(null)());
  clearClientDiagnostics();
});
