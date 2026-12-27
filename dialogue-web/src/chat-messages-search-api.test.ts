import assert from "node:assert/strict";
import test from "node:test";
import { chatTranscriptRevisionKey, searchChatMessages } from "./chat-messages-search-api";
import { chatSearchStatusText, currentChatSearchResults } from "./components/ChatSearchBar";
import { messages } from "./i18n";
import { TavernProblemError, TavernProtocolError } from "./reference-pipeline-api";

const REQUEST_ID = "A".repeat(43);

function problem(
  codes: Readonly<{ code: string; status: number; title: string; retryable: boolean }>,
  requestId = REQUEST_ID,
) {
  return {
    type: `urn:gamebuddy:tavern:${codes.code}`,
    title: codes.title,
    status: codes.status,
    code: codes.code,
    requestId,
    retryable: codes.retryable,
  };
}

void test("searchChatMessages throws a structured problem error carrying the server code", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify(problem({ code: "chat_not_found", status: 404, title: "chat not found", retryable: false })),
        { status: 404, headers: { "content-type": "application/problem+json" } },
      );
    await assert.rejects(searchChatMessages("B".repeat(43), "hello"), (error: unknown) => {
      assert.ok(error instanceof TavernProblemError);
      assert.equal(error.code, "chat_not_found");
      assert.equal(error.status, 404);
      assert.equal(error.requestId, REQUEST_ID);
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

void test("searchChatMessages refuses a non-conforming failure body without echoing it", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: "chat_not_found", raw: "secret body" }), {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      });
    await assert.rejects(searchChatMessages("B".repeat(43), "hello"), (error: unknown) => {
      assert.ok(error instanceof TavernProtocolError);
      assert.equal(error.message.includes("secret body"), false);
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

void test("ChatSearchBar displays the structured problem sentence instead of a bare failure", () => {
  const labels = messages("en");
  const error = new TavernProblemError(
    problem({ code: "chat_not_found", status: 404, title: "chat not found", retryable: false }),
  );
  const text = chatSearchStatusText(error, null, 0, labels);
  assert.equal(text, labels.problemNoSuchItemDetail);
  assert.notEqual(text, labels.failure);
  assert.equal(chatSearchStatusText(new Error("opaque"), null, 0, labels), labels.failure);
  assert.equal(chatSearchStatusText(new Error("opaque"), null, 0, messages("zh-CN")), messages("zh-CN").failure);
});

void test("transcript revision signal invalidates stale search results on delete, rewind, and regenerate", () => {
  const base = [
    { handle: "h1", revision: 1 },
    { handle: "h2", revision: 3 },
    { handle: "h3", revision: 5 },
  ];
  const baseKey = chatTranscriptRevisionKey(base);
  assert.equal(chatTranscriptRevisionKey(base.map((message) => ({ ...message }))), baseKey);

  const deletedFirst = base.slice(1);
  const rewound = base.slice(0, 2);
  const regeneratedMiddle = base.map((message, index) => (index === 1 ? { ...message, revision: 4 } : message));
  assert.notEqual(chatTranscriptRevisionKey(deletedFirst), baseKey);
  assert.notEqual(chatTranscriptRevisionKey(rewound), baseKey);
  assert.notEqual(chatTranscriptRevisionKey(regeneratedMiddle), baseKey);

  const response = {
    apiVersion: 1 as const,
    chatHandle: "chat",
    query: "q",
    totalMatches: 1,
    truncated: false,
    hits: [{ handle: "h2", order: 1, role: "companion" as const, snippet: "q", matchStart: 0, matchLength: 1 }],
  };
  const stored = { response, transcriptRevision: baseKey };
  assert.equal(currentChatSearchResults(stored, "chat", "q", baseKey), response);
  assert.equal(currentChatSearchResults(stored, "chat", "q", chatTranscriptRevisionKey(rewound)), null);
  assert.equal(currentChatSearchResults(stored, "other-chat", "q", baseKey), null);
});
