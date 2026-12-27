import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GameSurfaceApiError } from "../game-surface-api";
import { messages } from "../i18n";
import {
  ShellMaintenanceSection,
  classifyShellMaintenanceError,
  runShellMaintenanceAction,
  shellMaintenanceMessageParts,
  shellMaintenanceNoticeState,
  shellMaintenanceNoticeText,
} from "./ShellMaintenanceSection";
import { SessionRenewalFailedError, createSessionRotationCoordinator } from "./session-rotation-coordinator";

const TOKENS = Object.freeze({ platformCsrfToken: "platform-v1", chatCsrfToken: "chat-v1" });

function coordinatorFor() {
  return createSessionRotationCoordinator({
    initialTokens: TOKENS,
    refreshRoot: async () => {
      throw new Error("refresh should not run on a healthy attempt");
    },
  });
}

function fetchReturning(status: number, body: unknown): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(headers["x-csrf-token"], TOKENS.platformCsrfToken);
    assert.equal(typeof headers["idempotency-key"], "string");
    assert.ok((headers["idempotency-key"] ?? "").length > 0);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

void test("shell maintenance message parts linkify only GameBuddy GitHub URLs", () => {
  const parts = shellMaintenanceMessageParts(
    "A new version is ready: https://github.com/zhexulong/gamebuddy/releases/tag/v1.2.3. Open it.",
  );
  assert.deepEqual(parts, [
    { kind: "text", text: "A new version is ready: " },
    {
      kind: "link",
      text: "https://github.com/zhexulong/gamebuddy/releases/tag/v1.2.3",
      url: "https://github.com/zhexulong/gamebuddy/releases/tag/v1.2.3",
    },
    { kind: "text", text: ". Open it." },
  ]);
  assert.deepEqual(shellMaintenanceMessageParts("See https://example.com/other for details."), [
    { kind: "text", text: "See https://example.com/other for details." },
  ]);
});

void test("shell maintenance errors are classified by status, code, and network shape", () => {
  assert.equal(
    classifyShellMaintenanceError(new GameSurfaceApiError("shell_control_unavailable", 503)).state,
    "unavailable",
  );
  assert.equal(
    classifyShellMaintenanceError(new GameSurfaceApiError("shell_action_not_found", 404)).state,
    "not_served",
  );
  assert.equal(
    classifyShellMaintenanceError(new GameSurfaceApiError("attached_external_host_active", 409)).state,
    "attached_external_host_active",
  );
  assert.equal(classifyShellMaintenanceError(new TypeError("Failed to fetch")).state, "network");
  assert.equal(
    classifyShellMaintenanceError(new SessionRenewalFailedError("network_error", { causeCode: "network_error" })).state,
    "network",
  );
  assert.equal(classifyShellMaintenanceError(new GameSurfaceApiError("conflict", 409)).state, "failed");
});

void test("check-update surfaces returned message and release link, and 409 returns the attached outcome", async () => {
  const labels = messages("en");
  const update = await runShellMaintenanceAction("check-update", coordinatorFor(), labels, {
    fetchLike: fetchReturning(200, {
      ok: true,
      action: "check-update",
      status: "completed",
      message: "New version: https://github.com/zhexulong/gamebuddy/releases/tag/v2.0.0",
    }),
  });
  assert.equal(update.kind, "result");
  assert.equal(update.message, "New version: https://github.com/zhexulong/gamebuddy/releases/tag/v2.0.0");
  assert.equal(shellMaintenanceNoticeState(update), "completed");
  assert.equal(shellMaintenanceNoticeText(update, labels), update.message);

  const attached = await runShellMaintenanceAction("check-update", coordinatorFor(), labels, {
    fetchLike: fetchReturning(409, {
      ok: false,
      code: "attached_external_host_active",
      status: "attached_external_host_active",
    }),
  });
  assert.equal(attached.kind, "attached_external_host_active");
  assert.equal(shellMaintenanceNoticeState(attached), "attached_external_host_active");
  assert.equal(shellMaintenanceNoticeText(attached, labels), labels.shellMaintenanceAttachedExternalHost);
});

void test("open-diagnostics reports accepted and completed outcomes honestly", async () => {
  const labels = messages("en");
  const accepted = await runShellMaintenanceAction("open-diagnostics", coordinatorFor(), labels, {
    fetchLike: fetchReturning(202, { ok: true, action: "open-diagnostics", status: "accepted" }),
  });
  assert.equal(accepted.kind, "result");
  assert.equal(accepted.message, labels.shellMaintenanceDiagnosticsRequested);

  const completed = await runShellMaintenanceAction("open-diagnostics", coordinatorFor(), labels, {
    fetchLike: fetchReturning(200, { ok: true, action: "open-diagnostics", status: "completed" }),
  });
  assert.equal(completed.kind, "result");
  assert.equal(completed.message, labels.shellMaintenanceDiagnosticsOpened);
});

void test("503, 404, and network failures become named error states with player sentences", async () => {
  const labels = messages("en");
  const unavailable = await runShellMaintenanceAction("check-update", coordinatorFor(), labels, {
    fetchLike: fetchReturning(503, { ok: false, code: "shell_control_unavailable" }),
  });
  assert.equal(unavailable.kind, "error");
  assert.equal(unavailable.failure.state, "unavailable");
  assert.equal(unavailable.failure.status, 503);
  assert.equal(shellMaintenanceNoticeState(unavailable), "error_unavailable");
  assert.equal(shellMaintenanceNoticeText(unavailable, labels), labels.shellMaintenanceUnavailable);

  const missing = await runShellMaintenanceAction("open-diagnostics", coordinatorFor(), labels, {
    fetchLike: fetchReturning(404, { ok: false, code: "shell_action_not_found" }),
  });
  assert.equal(missing.kind, "error");
  assert.equal(missing.failure.state, "not_served");
  assert.equal(shellMaintenanceNoticeState(missing), "error_not_served");
  assert.equal(shellMaintenanceNoticeText(missing, labels), labels.shellMaintenanceNotFound);

  const network = await runShellMaintenanceAction("open-diagnostics", coordinatorFor(), labels, {
    fetchLike: (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch,
  });
  assert.equal(network.kind, "error");
  assert.equal(network.failure.state, "network");
  assert.equal(shellMaintenanceNoticeState(network), "error_network");
  assert.equal(shellMaintenanceNoticeText(network, labels), labels.shellMaintenanceNetwork);
});

void test("ShellMaintenanceSection renders a compact section with both quiet controls", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    const html = renderToStaticMarkup(
      <ShellMaintenanceSection coordinator={coordinatorFor()} labels={labels} />,
    ).replace(/&amp;/gu, "&");
    assert.match(html, /data-shell-maintenance/u);
    assert.ok(html.includes(labels.shellMaintenanceTitle));
    assert.ok(html.includes(labels.shellMaintenanceHint));
    assert.ok(html.includes(labels.shellMaintenanceCheckUpdate));
    assert.ok(html.includes(labels.shellMaintenanceOpenDiagnostics));
  }
});
