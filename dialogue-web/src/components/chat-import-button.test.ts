import assert from "node:assert/strict";
import test from "node:test";
import { importChatFile } from "../chat-import-api";
import { messages } from "../i18n";
import { TavernProblemError, TavernProtocolError } from "../reference-pipeline-api";
import { buildChatImportNotice } from "./ChatImportButton";

const REQUEST_ID = "A".repeat(43);

void test("multi-file import notice names each failed file and its reason", () => {
  const labels = messages("en");
  const notice = buildChatImportNotice(
    {
      total: 3,
      ok: 1,
      messages: 5,
      skipped: 0,
      failed: 2,
      failures: [
        { file: "broken.jsonl", reason: labels.problemRequestRejectedDetail },
        { file: "too-big.jsonl", reason: labels.problemRequestRejectedDetail },
      ],
      refreshFailed: false,
    },
    labels,
  );
  assert.equal(notice.kind, "success");
  assert.match(notice.text, /broken\.jsonl/u);
  assert.match(notice.text, /too-big\.jsonl/u);
  assert.ok(notice.text.includes(labels.problemRequestRejectedDetail));
  assert.ok(notice.text.includes(labels.chatsImportBatchFailedFiles.replace("{{failures}}", "").trim()));
});

void test("post-import reread failure is surfaced on the notice instead of swallowed", () => {
  const labels = messages("en");
  const notice = buildChatImportNotice(
    {
      total: 1,
      ok: 1,
      messages: 2,
      skipped: 0,
      failed: 0,
      failures: [],
      refreshFailed: true,
    },
    labels,
  );
  assert.equal(notice.kind, "failure");
  assert.ok(notice.text.includes(labels.chatsImportSuccess.replace("{{count}}", "2")));
  assert.ok(notice.text.includes(labels.chatsImportRefreshFailed));
});

void test("importChatFile surfaces a validated RFC problem error with its code", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "urn:gamebuddy:tavern:invalid_request",
          title: "invalid request",
          status: 400,
          code: "invalid_request",
          requestId: REQUEST_ID,
          retryable: false,
        }),
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    await assert.rejects(
      importChatFile({ jsonl: "{}" }, { csrfToken: "csrf", idempotencyKey: "idem" }),
      (error: unknown) => {
        assert.ok(error instanceof TavernProblemError);
        assert.equal(error.code, "invalid_request");
        assert.equal(error.status, 400);
        return true;
      },
    );
  } finally {
    globalThis.fetch = original;
  }
});

void test("importChatFile refuses a non-JSON failure body as a protocol error", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response("<html>bad gateway</html>", { status: 503, headers: { "content-type": "text/html" } });
    await assert.rejects(
      importChatFile({ jsonl: "{}" }, { csrfToken: "csrf", idempotencyKey: "idem" }),
      (error: unknown) => error instanceof TavernProtocolError,
    );
  } finally {
    globalThis.fetch = original;
  }
});
